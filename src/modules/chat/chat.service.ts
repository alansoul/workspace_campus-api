/**
 * @file chat.service.ts
 * @description Core business logic for campus chat channels, 1-to-1 DMs, permissions, message hydration, media access control, and presence.
 * @architecture Called by `ChatController`, `ChatGateway`, and Circle modules; persists canonical data in PostgreSQL via `PrismaService`, caches access/conversations via `CacheService`, and syncs read pointers/search to optional MongoDB stores.
 */
import {
  Injectable,
  OnModuleInit,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { CacheService } from '../../common/cache/cache.service.js';
import { ChatReadStateStore } from './chat-read-state.store.js';
import { ChatMessageSearchStore } from './chat-message-search.store.js';
import {
  type EffectivePermissionResolution,
  resolveChannelPermissions,
} from '../circle/circle-permissions.js';

/** Allowed real-time presence statuses supported by Circle and chat clients. */
export const CIRCLE_PRESENCE_STATUSES = [
  'ONLINE',
  'IDLE',
  'DND',
  'INVISIBLE',
  'OFFLINE',
  'IN_CALL',
  'IN_MEETING',
  'FOCUS',
] as const;

/** Union type of valid presence status strings. */
export type CirclePresenceStatus = (typeof CIRCLE_PRESENCE_STATUSES)[number];

/**
 * Coordinates chat channels, direct messages, channel/community permission checks, message CRUD/hydration, file access rules, and user presence.
 */
@Injectable()
export class ChatService implements OnModuleInit {
  /** Bounded map (`filename -> uploaderId`) granting preview access before a newly uploaded file is linked to a message. */
  private readonly pendingUploadOwners = new Map<string, string>();

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly readState?: ChatReadStateStore,
    @Optional() private readonly messageSearch?: ChatMessageSearchStore,
    @Optional() private readonly cache?: CacheService,
  ) {}

  /** Duck-typed so tests that pass other objects as 2nd arg keep working. */
  private advanceReadPointer(userId: string, channelId: string, messageId: string, readAt: Date) {
    const store = this.readState as Partial<ChatReadStateStore> | undefined;
    if (store && typeof store.advance === 'function') {
      store.advance(userId, channelId, readAt, messageId);
    }
    this.invalidateConversationCache(userId);
  }

  /** Syncs a created or edited message into the optional MongoDB full-text search index. */
  private indexMessageForSearch(msg: any): void {
    const searchStore = this.messageSearch as Partial<ChatMessageSearchStore> | undefined;
    if (searchStore && typeof searchStore.indexMessage === 'function' && msg?.id) {
      searchStore.indexMessage(msg);
    }
  }

  /** Updates the MongoDB search projection when a message is soft- or hard-deleted. */
  private markMessageDeletedInSearch(messageId: string, hard: boolean): void {
    const searchStore = this.messageSearch as Partial<ChatMessageSearchStore> | undefined;
    if (searchStore && typeof searchStore.markDeleted === 'function' && messageId) {
      searchStore.markDeleted(messageId, hard);
    }
  }

  /** Evicts cached conversation lists for one user or across all users after message/read changes. */
  invalidateConversationCache(userId?: string): void {
    const cache = this.cache as Partial<CacheService> | undefined;
    if (!cache) return;
    if (userId && typeof cache.del === 'function') {
      void cache.del(`circle:convs:${userId}`);
    } else if (typeof cache.invalidatePrefix === 'function') {
      cache.invalidatePrefix('circle:convs:');
    }
  }

  /** Evicts cached channel-access decisions whenever memberships, roles, or locks change. */
  invalidateChannelAccessCache(channelId?: string): void {
    const cache = this.cache as Partial<CacheService> | undefined;
    if (cache && typeof cache.invalidatePrefix === 'function') {
      cache.invalidatePrefix(channelId ? `chat:access:${channelId}:` : 'chat:access:');
    }
  }

  /** NestJS lifecycle hook: ensures default campus channels (`general`, `announcements`, `random`) exist. */
  async onModuleInit() {
    const defaultChannels = ['general', 'announcements', 'random'];
    for (const name of defaultChannels) {
      const existing = await (this.prisma as any).channel.findFirst({
        where: { name },
      });
      if (!existing) {
        await (this.prisma as any).channel.create({
          data: {
            name,
            description: `The #${name} channel for everyone on campus`,
            createdById: 'system',
            isDirect: false,
          },
        });
      }
    }
  }

  /** Returns standalone (non-DM, non-community) campus channels visible to a user. */
  // 1. Get standard standalone campus channels
  async getUserChannels(userId: string) {
    return (this.prisma as any).channel.findMany({
      where: {
        isDirect: false,
        communityId: null,
        OR: [
          { createdById: 'system' },
          { createdById: userId },
          { members: { some: { userId } } },
        ],
      },
      include: { members: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Returns all 1-to-1 direct message channels for a user enriched with the peer's profile and latest message. */
  // 2. Get direct 1-to-1 conversations for a user
  async getDirectConversations(userId: string) {
    // Step 1: Load all DM channels the user belongs to, along with each channel's most recent message.
    const dmChannels = await (this.prisma as any).channel.findMany({
      where: {
        isDirect: true,
        members: { some: { userId } },
      },
      include: {
        members: true,
        messages: {
          take: 1,
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Step 2: Batch-fetch all peer user profiles in one query to avoid an N+1 query per conversation.
    const peerIds = Array.from(
      new Set(
        dmChannels
          .map((ch: any) => ch.members.find((m: any) => m.userId !== userId)?.userId)
          .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0),
      ),
    );
    const userRepo = (this.prisma as any).user;
    const usersById = new Map<
      string,
      { id: string; fullName?: string | null; username?: string | null; avatarUrl?: string | null }
    >();
    if (peerIds.length > 0 && userRepo?.findMany) {
      const users = await userRepo.findMany({
        where: { id: { in: peerIds } },
        select: { id: true, fullName: true, username: true, avatarUrl: true },
      });
      for (const u of users || []) {
        usersById.set(u.id, u);
      }
    }

    // Step 3: Attach the resolved `friend` display summary to each DM channel.
    return Promise.all(
      dmChannels.map(async (channel: any) => {
        const otherMember = channel.members.find((m: any) => m.userId !== userId);
        let friend: {
          id: string;
          name: string;
          username?: string | null;
          avatarUrl?: string | null;
        } = { id: otherMember?.userId || 'unknown', name: 'Campus Peer' };

        if (otherMember?.userId && userRepo) {
          let userRec = usersById.get(otherMember.userId);
          if (!userRec && !userRepo.findMany && userRepo.findUnique) {
            userRec = await userRepo.findUnique({
              where: { id: otherMember.userId },
              select: { id: true, fullName: true, username: true, avatarUrl: true },
            });
          }
          if (userRec) {
            friend = {
              id: userRec.id,
              name:
                userRec.fullName ||
                (userRec.username ? `@${userRec.username}` : 'Campus Peer'),
              username: userRec.username ?? null,
              avatarUrl: userRec.avatarUrl ?? null,
            };
          }
        }

        return {
          ...channel,
          friend,
        };
      }),
    );
  }

  /** Finds or creates a canonical 1-to-1 direct conversation between the current user and a peer. */
  // 3. Start or return an existing 1-on-1 direct conversation by userId, @username, or optional email
  async startDirectChat(
    currentUserId: string,
    target:
      | string
      | { targetUserId?: string; username?: string; friendEmail?: string },
  ) {
    // Step 1: Normalize peer lookup inputs (accepts raw email string or structured target object).
    const targetObj = typeof target === 'string' ? { friendEmail: target } : target || {};
    const targetUserId = targetObj.targetUserId?.trim();
    const rawUsername = targetObj.username?.trim().replace(/^@+/, '');
    const normalizedEmail = targetObj.friendEmail?.trim().toLowerCase();

    if (!targetUserId && !rawUsername && !normalizedEmail) {
      throw new BadRequestException(
        'Provide targetUserId, username, or friendEmail to start a direct chat.',
      );
    }

    // Step 2: Look up the peer user and reject self-DMs or active block relationships.
    const whereClause = targetUserId
      ? { id: targetUserId }
      : rawUsername
        ? { username: { equals: rawUsername, mode: 'insensitive' } }
        : { email: { equals: normalizedEmail, mode: 'insensitive' } };

    const friend = await (this.prisma as any).user.findFirst({
      where: whereClause,
      select: { id: true, fullName: true, username: true, avatarUrl: true },
    });

    if (!friend) {
      throw new NotFoundException('No registered campus user found for direct chat.');
    }

    if (friend.id === currentUserId) {
      throw new BadRequestException('You cannot create a direct chat with yourself.');
    }

    if (await this.isBlockedBetween(currentUserId, friend.id)) {
      throw new ForbiddenException('Direct messaging is unavailable while a block is active.');
    }

    // Step 3: Sort both user IDs so `dm:<idA>:<idB>` uniquely identifies one shared channel regardless of who initiates.
    const sortedIds = [currentUserId, friend.id].sort();
    const dmName = `dm:${sortedIds.join(':')}`;

    let channel = await (this.prisma as any).channel.findFirst({
      where: { name: dmName },
      include: { members: true },
    });

    const displayName =
      friend.fullName || (friend.username ? `@${friend.username}` : 'Campus Peer');

    // Step 4: Create the DM channel with both participants if it does not yet exist.
    if (!channel) {
      channel = await (this.prisma as any).channel.create({
        data: {
          name: dmName,
          description: `Direct message with ${displayName}`,
          isDirect: true,
          createdById: currentUserId,
          members: {
            create: [
              { userId: currentUserId, role: 'MEMBER' },
              { userId: friend.id, role: 'MEMBER' },
            ],
          },
        },
        include: { members: true },
      });
    }

    return {
      ...channel,
      friend: {
        id: friend.id,
        name: displayName,
        username: friend.username ?? null,
        avatarUrl: friend.avatarUrl ?? null,
      },
    };
  }

  /** Creates a standalone public/custom campus channel with a URL-safe slug and assigns the creator as `ADMIN`. */
  async createChannel(userId: string, name: string, description?: string) {
    const slug = name.toLowerCase().trim().replace(/\s+/g, '-');
    return (this.prisma as any).channel.create({
      data: {
        name: slug,
        description,
        isDirect: false,
        createdById: userId,
        members: {
          create: { userId, role: 'ADMIN' },
        },
      },
      include: { members: true },
    });
  }

  /**
   * Computes a user's effective RBAC permissions for a community channel.
   * Returns `null` for standalone/DM channels (which do not use community role overrides).
   */
  async getEffectiveChannelPermissions(
    channelId: string,
    userId: string,
  ): Promise<EffectivePermissionResolution | null> {
    if (!channelId || !userId || !(this.prisma as any).channel?.findUnique) {
      return null;
    }

    const channel = await (this.prisma as any).channel.findUnique({
      where: { id: channelId },
      include: { members: { where: { userId } } },
    });
    if (!channel) {
      throw new NotFoundException('Channel not found.');
    }
    if (!channel.communityId) {
      return null;
    }

    const communityRepo = (this.prisma as any).community;
    const memberRepo = (this.prisma as any).communityMember;
    const roleRepo = (this.prisma as any).communityRole;
    const overrideRepo = (this.prisma as any).channelRoleOverride;
    const banRepo = (this.prisma as any).communityBan;

    if (!communityRepo?.findUnique || !memberRepo?.findUnique) {
      return null;
    }

    // Step 1: Load community metadata, user's membership/roles, active ban, and channel overrides in parallel.
    const [community, member, ban, allRoles, overrides] = await Promise.all([
      communityRepo.findUnique({
        where: { id: channel.communityId },
        select: { id: true, ownerId: true, isArchived: true },
      }),
      memberRepo.findUnique({
        where: {
          communityId_userId: { communityId: channel.communityId, userId },
        },
        include: { roleAssignments: true },
      }),
      banRepo?.findUnique
        ? banRepo.findUnique({
            where: {
              communityId_userId: { communityId: channel.communityId, userId },
            },
          })
        : null,
      roleRepo?.findMany
        ? roleRepo.findMany({
            where: { communityId: channel.communityId },
            orderBy: { position: 'desc' },
          })
        : [],
      overrideRepo?.findMany
        ? overrideRepo.findMany({ where: { channelId } })
        : [],
    ]);

    if (!community || community.isArchived) {
      throw new NotFoundException('Community not found.');
    }

    // Step 2: Check active bans and non-member access (non-members resolve as denied).
    const now = new Date();
    const isBanned = Boolean(ban && (!ban.expiresAt || new Date(ban.expiresAt) > now));
    const isOwner = community.ownerId === userId;

    if (!member && !isOwner) {
      return resolveChannelPermissions({
        userId,
        communityOwnerId: community.ownerId,
        isBanned: true,
        allRoles: [],
        assignedRoleIds: [],
        overrides: [],
      });
    }

    // Step 3: Evaluate active mute timeout and resolve final permissions across roles and overrides.
    const isMuted = Boolean(
      member?.mutedUntil && new Date(member.mutedUntil) > now,
    );
    const assignedRoleIds = Array.isArray(member?.roleAssignments)
      ? member.roleAssignments.map((r: { roleId: string }) => r.roleId)
      : [];

    return resolveChannelPermissions({
      userId,
      communityOwnerId: community.ownerId,
      isBanned,
      isMuted,
      allRoles: Array.isArray(allRoles) ? allRoles : [],
      assignedRoleIds,
      overrides: Array.isArray(overrides) ? overrides : [],
      channelType: channel.type,
      isChannelLocked: Boolean(channel.isLocked),
    });
  }

  /**
   * Verifies that a user is allowed to view/join a channel, caching positive decisions briefly (20s).
   * Throws `NotFoundException` or `ForbiddenException` when access is missing.
   */
  async assertChannelAccess(channelId: string, userId: string): Promise<void> {
    if (!channelId || !userId) {
      throw new ForbiddenException('Channel access denied.');
    }

    // Step 1: Serve fast cached allow result (20s TTL) to avoid repeating permission queries on rapid socket events.
    const cacheKey = `chat:access:${channelId}:${userId}`;
    const cache = this.cache as Partial<CacheService> | undefined;
    if (cache && typeof cache.get === 'function') {
      const allowed = await cache.get<boolean>(cacheKey);
      if (allowed === true) return;
    }

    const channel = await (this.prisma as any).channel.findUnique({
      where: { id: channelId },
      include: { members: { where: { userId } } },
    });

    if (!channel) {
      throw new NotFoundException('Channel not found.');
    }

    // Step 2: Community channels delegate view/ban authorization to community RBAC permission resolution.
    if (channel.communityId) {
      const resolved = await this.getEffectiveChannelPermissions(channelId, userId);
      if (resolved) {
        if (resolved.isBanned || !resolved.canView) {
          throw new ForbiddenException(
            resolved.isBanned
              ? 'You are banned from this community.'
              : 'You do not have permission to view this channel.',
          );
        }
        if (cache && typeof cache.set === 'function') {
          void cache.set(cacheKey, true, 20);
        }
        return;
      }
    }

    // Step 3: Standalone/DM channels allow system default public channels, the creator, or explicit members.
    const isDefaultPublic = !channel.isDirect && channel.createdById === 'system';
    const isCreator = channel.createdById === userId;
    const isMember =
      Array.isArray(channel.members) &&
      channel.members.some((m: { userId?: string }) => m.userId === userId);

    if (!isDefaultPublic && !isCreator && !isMember) {
      throw new ForbiddenException('You do not have access to this channel.');
    }

    if (cache && typeof cache.set === 'function') {
      void cache.set(cacheKey, true, 20);
    }
  }

  /**
   * Enforces write permissions before posting a message: read access, DM block checks,
   * channel lock / announcement restrictions, and per-user slow-mode rate limits.
   */
  async assertCanSendToChannel(channelId: string, userId: string): Promise<void> {
    // Step 1: Confirm the user can access the channel at all.
    await this.assertChannelAccess(channelId, userId);

    const channel = await (this.prisma as any).channel.findUnique({
      where: { id: channelId },
      include: { members: true },
    });
    if (!channel) return;

    // Step 2: Block sending in 1-to-1 DMs if either participant has blocked the other.
    if (channel.isDirect && Array.isArray(channel.members)) {
      const peer = channel.members.find((m: { userId: string }) => m.userId !== userId);
      if (peer && (await this.isBlockedBetween(userId, peer.userId))) {
        throw new ForbiddenException('You cannot send messages while a block is active.');
      }
    }

    // Step 3: Check community send permissions / channel locks and whether the user can bypass slow mode.
    let canBypassSlowMode = channel.createdById === userId;
    if (channel.communityId) {
      const resolved = await this.getEffectiveChannelPermissions(channelId, userId);
      if (resolved) {
        if (!resolved.canSend) {
          throw new ForbiddenException(
            channel.isLocked
              ? 'This channel is currently locked.'
              : channel.type === 'ANNOUNCEMENT'
                ? 'Only moderators and admins can post in announcement channels.'
                : 'You do not have permission to send messages in this channel.',
          );
        }
        canBypassSlowMode = resolved.isOwner || resolved.isAdmin || resolved.canManageMessages;
      }
    } else if (channel.isLocked && !canBypassSlowMode) {
      throw new ForbiddenException('This channel is currently locked.');
    }

    // Step 4: Enforce slow-mode cooldown based on the sender's most recent non-deleted message.
    if (
      typeof channel.slowModeSeconds === 'number' &&
      channel.slowModeSeconds > 0 &&
      !canBypassSlowMode &&
      (this.prisma as any).chatMessage?.findFirst
    ) {
      const lastMsg = await (this.prisma as any).chatMessage.findFirst({
        where: { channelId, senderId: userId, isDeleted: false },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      if (lastMsg?.createdAt) {
        const elapsedSec = (Date.now() - new Date(lastMsg.createdAt).getTime()) / 1000;
        if (elapsedSec < channel.slowModeSeconds) {
          const remaining = Math.ceil(channel.slowModeSeconds - elapsedSec);
          throw new BadRequestException(
            `Slow mode is active. Please wait ${remaining}s before sending another message.`,
          );
        }
      }
    }
  }

  /** Looks up the parent `channelId` for a thread ID so thread joins can validate channel permissions. */
  async getThreadChannelId(threadId: string): Promise<string | undefined> {
    const repo = (this.prisma as any).chatThread;
    if (!repo?.findUnique || !threadId) return undefined;
    const row = await repo.findUnique({
      where: { id: threadId },
      select: { channelId: true },
    });
    return row?.channelId;
  }

  /** Fetches the latest top-level messages (excluding thread replies) in chronological display order. */
  async getMessages(channelId: string, userId?: string, limit = 50) {
    if (userId) {
      await this.assertChannelAccess(channelId, userId);
    }
    // Newest `limit` messages (keyset order), returned oldest -> newest for display.
    // The previous `orderBy asc, take limit` returned the OLDEST page forever.
    const take = Math.min(Math.max(Number.isFinite(limit) ? Math.floor(limit) : 50, 1), 200);
    const rows = await (this.prisma as any).chatMessage.findMany({
      where: { channelId, threadId: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take,
    });
    return this.hydrateMessages([...rows].reverse(), userId);
  }

  /** Serializes structured message metadata (e.g., location, contact, sticker) with a 16 KB safety cap. */
  private serializeMessageMetadata(metadata?: Record<string, unknown> | null): string | null {
    if (!metadata || typeof metadata !== 'object') return null;
    try {
      const encoded = JSON.stringify(metadata);
      if (encoded.length > 16384) {
        throw new BadRequestException('Message metadata exceeds maximum allowed size.');
      }
      return encoded;
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      return null;
    }
  }

  /** Safely parses stored JSON `metadataJson` back into a plain object, returning `null` if malformed. */
  private parseMessageMetadata(raw?: string | null): Record<string, unknown> | null {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  /** Aggregates poll option vote counts and flags options selected by `viewerId`. */
  formatPollSummary(poll: any, viewerId?: string) {
    if (!poll) return null;
    const votes: Array<{ optionId: string; userId: string }> = Array.isArray(poll.votes)
      ? poll.votes
      : [];
    const countByOption = new Map<string, number>();
    const myVotes = new Set<string>();
    for (const v of votes) {
      countByOption.set(v.optionId, (countByOption.get(v.optionId) ?? 0) + 1);
      if (viewerId && v.userId === viewerId) {
        myVotes.add(v.optionId);
      }
    }
    const options = [...(poll.options || [])]
      .sort((a: any, b: any) => (a.position ?? 0) - (b.position ?? 0))
      .map((opt: any) => ({
        id: opt.id,
        text: opt.text,
        position: opt.position ?? 0,
        voteCount: countByOption.get(opt.id) ?? 0,
        votedByMe: myVotes.has(opt.id),
      }));

    return {
      id: poll.id,
      channelId: poll.channelId,
      messageId: poll.messageId,
      createdById: poll.createdById,
      question: poll.question,
      allowMultiple: Boolean(poll.allowMultiple),
      isClosed: Boolean(poll.isClosed),
      totalVotes: votes.length,
      options,
    };
  }

  /** Formats an in-chat UPI/escrow payment request row and builds its `upi://pay` deep link URI. */
  formatPaymentRequestSummary(row: any) {
    if (!row) return null;
    const amountPaise = Number(row.amountPaise || 0);
    const amountRupees = (amountPaise / 100).toFixed(2);
    const params = new URLSearchParams({
      pa: String(row.upiId || ''),
      pn: String(row.payeeName || 'Northstar Peer'),
      am: amountRupees,
      cu: String(row.currency || 'INR'),
    });
    if (row.note) {
      params.set('tn', String(row.note));
    }
    return {
      id: row.id,
      channelId: row.channelId,
      messageId: row.messageId,
      requesterId: row.requesterId,
      upiId: row.upiId,
      payeeName: row.payeeName,
      amountPaise,
      amountRupees,
      currency: row.currency || 'INR',
      note: row.note ?? null,
      escrowContractId: row.escrowContractId ?? null,
      status: row.status || 'PENDING',
      utrNumber: row.utrNumber ?? null,
      submittedById: row.submittedById ?? null,
      submittedAt: row.submittedAt ?? null,
      verifiedMethod: row.verifiedMethod ?? null,
      gatewayProvider: row.gatewayProvider ?? null,
      gatewayOrderId: row.gatewayOrderId ?? null,
      gatewayPaymentId: row.gatewayPaymentId ?? null,
      paidById: row.paidById ?? null,
      paidAt: row.paidAt ?? null,
      upiUri: `upi://pay?${params.toString()}`,
      createdAt: row.createdAt,
    };
  }

  /** Aggregates event RSVP counts (`GOING`, `MAYBE`, `DECLINED`) and tracks `viewerId`'s response. */
  formatEventCardSummary(row: any, viewerId?: string) {
    if (!row) return null;
    const rsvps: Array<{ userId: string; response: string }> = Array.isArray(row.rsvps)
      ? row.rsvps
      : [];
    let goingCount = 0;
    let maybeCount = 0;
    let declinedCount = 0;
    let myResponse: 'GOING' | 'MAYBE' | 'DECLINED' | null = null;
    for (const r of rsvps) {
      if (r.response === 'GOING') goingCount += 1;
      else if (r.response === 'MAYBE') maybeCount += 1;
      else if (r.response === 'DECLINED') declinedCount += 1;
      if (viewerId && r.userId === viewerId) {
        myResponse = r.response as 'GOING' | 'MAYBE' | 'DECLINED';
      }
    }
    return {
      id: row.id,
      channelId: row.channelId,
      messageId: row.messageId,
      creatorId: row.creatorId,
      title: row.title,
      description: row.description ?? null,
      location: row.location ?? null,
      startsAt: row.startsAt,
      endsAt: row.endsAt ?? null,
      goingCount,
      maybeCount,
      declinedCount,
      totalRsvps: rsvps.length,
      myResponse,
      createdAt: row.createdAt,
    };
  }

  /**
   * Persists a new chat message (text, media, poll, event, payment, etc.) with idempotency and reply validation.
   */
  // Creates text, image, PDF, audio, video, sticker, GIF, location, contact, or poll messages
  async createMessage(data: {
    channelId: string;
    senderId: string;
    senderName: string;
    content: string;
    messageType?: string;
    metadata?: Record<string, unknown> | null;
    clientMessageId?: string;
    forwardedFromId?: string;
    replyToId?: string;
    threadId?: string;
    fileUrl?: string;
    fileType?: string;
    fileName?: string;
    fileSize?: number;
  }) {
    // Step 1: Verify send permission for main-channel posts (thread callers validate thread/channel upstream).
    if ((this.prisma as any).channel?.findUnique && !data.threadId) {
      await this.assertCanSendToChannel(data.channelId, data.senderId);
    }

    // Step 2: Idempotency check — return the existing message if the client retried with the same `clientMessageId`.
    const cleanClientId = data.clientMessageId?.trim() || undefined;
    if (cleanClientId && (this.prisma as any).chatMessage?.findFirst) {
      const existing = await (this.prisma as any).chatMessage.findFirst({
        where: {
          senderId: data.senderId,
          clientMessageId: cleanClientId,
        },
      });
      if (existing) {
        const [hydrated] = await this.hydrateMessages([existing], data.senderId);
        return hydrated;
      }
    }

    // Step 3: Prevent cross-channel reply spoofing by verifying `replyToId` belongs to the same channel.
    if (data.replyToId && (this.prisma as any).chatMessage?.findUnique) {
      const parent = await (this.prisma as any).chatMessage.findUnique({
        where: { id: data.replyToId },
        select: { id: true, channelId: true },
      });
      if (!parent || parent.channelId !== data.channelId) {
        throw new BadRequestException('Replied-to message does not belong to this channel.');
      }
    }

    const metadataJson = this.serializeMessageMetadata(data.metadata);

    // Step 4: Insert the message in PostgreSQL, project to MongoDB search, and invalidate cached conversation summaries.
    const created = await (this.prisma as any).chatMessage.create({
      data: {
        channelId: data.channelId,
        senderId: data.senderId,
        senderName: data.senderName,
        content: data.content,
        ...(data.messageType ? { messageType: data.messageType } : {}),
        ...(metadataJson !== null ? { metadataJson } : {}),
        ...(cleanClientId ? { clientMessageId: cleanClientId } : {}),
        ...(data.forwardedFromId ? { forwardedFromId: data.forwardedFromId } : {}),
        ...(data.replyToId ? { replyToId: data.replyToId } : {}),
        ...(data.threadId ? { threadId: data.threadId } : {}),
        ...(data.fileUrl !== undefined ? { fileUrl: data.fileUrl } : {}),
        ...(data.fileType !== undefined ? { fileType: data.fileType } : {}),
        ...(data.fileName !== undefined ? { fileName: data.fileName } : {}),
        ...(data.fileSize !== undefined ? { fileSize: data.fileSize } : {}),
      },
    });
    this.indexMessageForSearch(created);
    this.invalidateConversationCache();
    const [hydrated] = await this.hydrateMessages([created], data.senderId);
    return hydrated;
  }

  /**
   * Enriches raw message rows in batches with reactions, pins, saved state, read counts, reply previews,
   * poll/payment/event cards, and privacy-filtered sender avatars.
   */
  async hydrateMessages(messages: any[], viewerId?: string): Promise<any[]> {
    if (!Array.isArray(messages) || messages.length === 0) {
      return [];
    }

    const messageIds = messages.map((m) => m.id).filter(Boolean);
    const replyIds = Array.from(
      new Set(messages.map((m) => m.replyToId).filter((id): id is string => Boolean(id))),
    );

    const reactionRepo = (this.prisma as any).messageReaction;
    const pinRepo = (this.prisma as any).pinnedMessage;
    const savedRepo = (this.prisma as any).savedMessage;
    const receiptRepo = (this.prisma as any).messageReadReceipt;
    const pollRepo = (this.prisma as any).chatPoll;
    const paymentRepo = (this.prisma as any).chatPaymentRequest;
    const eventRepo = (this.prisma as any).chatEventCard;
    const userRepo = (this.prisma as any).user;
    const prefRepo = (this.prisma as any).circlePreference;
    const msgRepo = (this.prisma as any).chatMessage;
    const senderIds = Array.from(
      new Set(messages.map((m) => m.senderId).filter((id): id is string => Boolean(id))),
    );
    const pollMessageIds = messages
      .filter((m) => m.messageType === 'POLL' && m.id)
      .map((m) => m.id);
    const paymentMessageIds = messages
      .filter((m) => m.messageType === 'PAYMENT_REQUEST' && m.id)
      .map((m) => m.id);
    const eventMessageIds = messages
      .filter((m) => m.messageType === 'EVENT' && m.id)
      .map((m) => m.id);

    // Step 1: Fetch all relational enrichments in parallel across message IDs and sender IDs (no N+1 loops).
    const [
      reactions,
      pins,
      savedRows,
      receiptRows,
      parentRows,
      pollRows,
      paymentRows,
      eventRows,
      senderUsers,
      senderPrefs,
    ] = await Promise.all([
      reactionRepo?.findMany && messageIds.length > 0
        ? reactionRepo.findMany({ where: { messageId: { in: messageIds } } })
        : [],
      pinRepo?.findMany && messageIds.length > 0
        ? pinRepo.findMany({ where: { messageId: { in: messageIds } } })
        : [],
      savedRepo?.findMany && viewerId && messageIds.length > 0
        ? savedRepo.findMany({
            where: { userId: viewerId, messageId: { in: messageIds } },
            select: { messageId: true },
          })
        : [],
      receiptRepo?.findMany && messageIds.length > 0
        ? receiptRepo.findMany({
            where: { messageId: { in: messageIds } },
            select: { messageId: true, userId: true },
          })
        : [],
      msgRepo?.findMany && replyIds.length > 0
        ? msgRepo.findMany({
            where: { id: { in: replyIds } },
            select: {
              id: true,
              senderId: true,
              senderName: true,
              content: true,
              fileUrl: true,
              fileType: true,
              fileName: true,
              isDeleted: true,
            },
          })
        : [],
      pollRepo?.findMany && pollMessageIds.length > 0
        ? pollRepo.findMany({
            where: { messageId: { in: pollMessageIds } },
            include: {
              options: { orderBy: { position: 'asc' } },
              votes: true,
            },
          })
        : [],
      paymentRepo?.findMany && paymentMessageIds.length > 0
        ? paymentRepo.findMany({
            where: { messageId: { in: paymentMessageIds } },
          })
        : [],
      eventRepo?.findMany && eventMessageIds.length > 0
        ? eventRepo.findMany({
            where: { messageId: { in: eventMessageIds } },
            include: { rsvps: true },
          })
        : [],
      userRepo?.findMany && senderIds.length > 0
        ? userRepo.findMany({
            where: { id: { in: senderIds } },
            select: { id: true, avatarUrl: true },
          })
        : [],
      prefRepo?.findMany && senderIds.length > 0
        ? prefRepo.findMany({
            where: { userId: { in: senderIds } },
            select: { userId: true, profilePhotoVisibility: true },
          })
        : [],
    ]);

    // Step 2: Index fetched reactions, pins, saved status, receipts, and rich cards in O(1) lookup maps.
    const reactionsMap = new Map<
      string,
      Map<string, { emoji: string; count: number; reactedByMe: boolean }>
    >();
    for (const r of reactions) {
      let byEmoji = reactionsMap.get(r.messageId);
      if (!byEmoji) {
        byEmoji = new Map();
        reactionsMap.set(r.messageId, byEmoji);
      }
      const existing = byEmoji.get(r.emoji) ?? {
        emoji: r.emoji,
        count: 0,
        reactedByMe: false,
      };
      existing.count += 1;
      if (viewerId && r.userId === viewerId) {
        existing.reactedByMe = true;
      }
      byEmoji.set(r.emoji, existing);
    }

    const pinByMessageId = new Map<string, string>(
      pins.map((p: { messageId: string; pinnedById: string }) => [p.messageId, p.pinnedById]),
    );
    const savedSet = new Set<string>(
      savedRows.map((s: { messageId: string }) => s.messageId),
    );

    const readsMap = new Map<string, Set<string>>();
    for (const rec of receiptRows) {
      let set = readsMap.get(rec.messageId);
      if (!set) {
        set = new Set();
        readsMap.set(rec.messageId, set);
      }
      set.add(rec.userId);
    }

    const parentMap = new Map<string, any>(parentRows.map((p: any) => [p.id, p]));
    const pollByMessageId = new Map<string, any>(
      (pollRows || []).map((p: any) => [p.messageId, p]),
    );
    const paymentByMessageId = new Map<string, any>(
      (paymentRows || []).map((p: any) => [p.messageId, p]),
    );
    const eventByMessageId = new Map<string, any>(
      (eventRows || []).map((e: any) => [e.messageId, e]),
    );
    const senderAvatarById = new Map<string, string | null>(
      (senderUsers || []).map((u: any) => [u.id, u.avatarUrl ?? null]),
    );
    const photoVisibilityById = new Map<string, string>(
      (senderPrefs || []).map((p: any) => [p.userId, p.profilePhotoVisibility ?? 'EVERYONE']),
    );

    // Step 3: Assemble hydrated message objects and redact sender avatars when `profilePhotoVisibility` is `NOBODY`.
    return messages.map((msg) => {
      const emojiMap = reactionsMap.get(msg.id);
      const readers = readsMap.get(msg.id);
      const pinnedById = pinByMessageId.get(msg.id) ?? null;
      const pollRow = pollByMessageId.get(msg.id);
      const paymentRow = paymentByMessageId.get(msg.id);
      const eventRow = eventByMessageId.get(msg.id);
      const rawSenderAvatar = senderAvatarById.has(msg.senderId)
        ? (senderAvatarById.get(msg.senderId) ?? null)
        : (msg.senderAvatarUrl ?? null);
      const photoVis = photoVisibilityById.get(msg.senderId) ?? 'EVERYONE';
      const senderAvatarUrl =
        !rawSenderAvatar
          ? null
          : viewerId && msg.senderId === viewerId
            ? rawSenderAvatar
            : photoVis === 'NOBODY'
              ? null
              : rawSenderAvatar;
      const metadata =
        msg.metadata && typeof msg.metadata === 'object'
          ? msg.metadata
          : this.parseMessageMetadata(msg.metadataJson);
      return {
        ...msg,
        senderAvatarUrl,
        messageType: msg.messageType || (msg.fileType ? msg.fileType : 'TEXT'),
        metadata,
        poll: pollRow ? this.formatPollSummary(pollRow, viewerId) : null,
        paymentRequest: paymentRow
          ? this.formatPaymentRequestSummary(paymentRow)
          : null,
        eventCard: eventRow
          ? this.formatEventCardSummary(eventRow, viewerId)
          : null,
        replyTo: msg.replyToId ? (parentMap.get(msg.replyToId) ?? null) : null,
        reactionsSummary: emojiMap ? Array.from(emojiMap.values()) : [],
        isPinned: pinnedById !== null,
        pinnedById,
        isSaved: savedSet.has(msg.id),
        readByCount: readers ? readers.size : 0,
      };
    });
  }

  /** Reads a user's Circle privacy settings (`typingIndicatorsEnabled`, `readReceiptsEnabled`), defaulting to enabled. */
  async getCirclePrivacyFlags(userId: string): Promise<{
    typingIndicatorsEnabled: boolean;
    readReceiptsEnabled: boolean;
  }> {
    const repo = (this.prisma as any).circlePreference;
    if (!repo?.findUnique) {
      return { typingIndicatorsEnabled: true, readReceiptsEnabled: true };
    }
    const prefs = await repo.findUnique({
      where: { userId },
      select: { typingIndicatorsEnabled: true, readReceiptsEnabled: true },
    });
    return {
      typingIndicatorsEnabled: prefs?.typingIndicatorsEnabled ?? true,
      readReceiptsEnabled: prefs?.readReceiptsEnabled ?? true,
    };
  }

  /** Advances the user's private read pointer and optionally writes a public `messageReadReceipt`. */
  async recordReadReceipt(
    userId: string,
    channelId: string,
    messageId: string,
  ): Promise<{ recorded: boolean; channelId: string; messageId: string; userId: string; readAt: Date }> {
    await this.assertChannelAccess(channelId, userId);
    const now = new Date();
    // Private read pointer (never shown to peers). Advances even when the user
    // disabled read-receipt ticks, so unread badges always clear.
    this.advanceReadPointer(userId, channelId, messageId, now);
    const flags = await this.getCirclePrivacyFlags(userId);
    if (!flags.readReceiptsEnabled) {
      return { recorded: false, channelId, messageId, userId, readAt: now };
    }

    const repo = (this.prisma as any).messageReadReceipt;
    if (repo?.upsert) {
      await repo.upsert({
        where: { messageId_userId: { messageId, userId } },
        create: { channelId, messageId, userId, readAt: now },
        update: { readAt: now },
      });
    }
    return { recorded: true, channelId, messageId, userId, readAt: now };
  }

  /**
   * Verifies admin powers strictly against the live database record.
   * Never trusts unverified client-supplied role claims.
   */
  private async isUserAdmin(user: { id?: string; sub?: string; email?: string; role?: string }): Promise<boolean> {
    const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    const userId = user?.sub || user?.id;
    if (!userId) return false;

    if ((this.prisma as any).user) {
      const dbUser = await (this.prisma as any).user.findUnique({
        where: { id: userId },
        select: { role: true, email: true, status: true },
      });
      // Why: Suspended/inactive accounts lose admin privileges even if their role column still says ADMIN.
      if (!dbUser || (dbUser.status && dbUser.status !== 'ACTIVE')) return false;
      if (dbUser.role === 'ADMIN' || dbUser.role === 'SUPER_ADMIN' || dbUser.role === 'SUPERADMIN') {
        return true;
      }
      if (adminEmail && dbUser.email?.trim().toLowerCase() === adminEmail) {
        return true;
      }
      return false;
    }

    return false;
  }

  /** Soft-deletes (scrubs content/fileUrl) or permanently deletes a message; permitted for the sender or a verified admin. */
  // DELETE: Users delete their own; Admins delete ANY message
  async deleteMessage(
    messageId: string,
    currentUser: { id?: string; sub?: string; email?: string; role?: string },
    mode: 'SOFT' | 'HARD' = 'SOFT',
  ) {
    const message = await (this.prisma as any).chatMessage.findUnique({
      where: { id: messageId },
    });

    if (!message) {
      throw new NotFoundException('Message not found');
    }

    // Verify ownership or live DB admin privilege before allowing deletion.
    const currentUserId = currentUser.sub || currentUser.id;
    const isOwner = message.senderId === currentUserId;
    const isAdmin = await this.isUserAdmin(currentUser);

    if (!isOwner && !isAdmin) {
      throw new BadRequestException('You do not have permission to delete this message.');
    }

    if (mode === 'SOFT') {
      const replacementText = isAdmin && !isOwner
        ? '🚫 This message was deleted by Admin'
        : '🚫 This message was deleted';

      let updated;
      try {
        // Attempt update with isDeleted + status flags
        updated = await (this.prisma as any).chatMessage.update({
          where: { id: messageId },
          data: {
            content: replacementText,
            isDeleted: true,
            status: 'DELETED',
            fileUrl: null,
          },
        });
      } catch {
        // Fallback update if newer columns do not exist in a test mock
        updated = await (this.prisma as any).chatMessage.update({
          where: { id: messageId },
          data: {
            content: replacementText,
            fileUrl: null,
          },
        });
      }

      this.markMessageDeletedInSearch(messageId, false);
      this.invalidateConversationCache();
      return { success: true, message: updated, isSoftDeleted: true, channelId: message.channelId };
    } else {
      await (this.prisma as any).chatMessage.delete({
        where: { id: messageId },
      });
      this.markMessageDeletedInSearch(messageId, true);
      this.invalidateConversationCache();
      return { success: true, messageId, isSoftDeleted: false, channelId: message.channelId };
    }
  }

  /** Edits a non-deleted message's content for its sender or an admin, then re-indexes it for search. */
  // EDIT: Users edit their own messages; Admins can edit if needed
  async editMessage(
    messageId: string,
    newContent: string,
    currentUser: { id?: string; sub?: string; email?: string; role?: string },
  ) {
    const trimmed = typeof newContent === 'string' ? newContent.trim() : '';
    if (!trimmed) {
      throw new BadRequestException('Edited message content cannot be empty.');
    }

    const message = await (this.prisma as any).chatMessage.findUnique({
      where: { id: messageId },
    });

    if (!message) {
      throw new NotFoundException('Message not found');
    }
    if (message.isDeleted) {
      throw new BadRequestException('Deleted messages cannot be edited.');
    }

    const currentUserId = currentUser.sub || currentUser.id;
    if (!currentUserId) {
      throw new ForbiddenException('Authenticated user required.');
    }

    // Step 1: Verify sender ownership or admin privilege, plus ongoing access to the message's channel.
    const isOwner = message.senderId === currentUserId;
    const isAdmin = await this.isUserAdmin(currentUser);

    if (!isOwner && !isAdmin) {
      throw new ForbiddenException('You can only edit your own messages.');
    }

    if (typeof this.assertChannelAccess === 'function') {
      await this.assertChannelAccess(message.channelId, currentUserId);
    }

    // Step 2: Persist edited text (with minimal fallback if test mock lacks `editedAt`/`status`), then refresh search index.
    let updated;
    try {
      updated = await (this.prisma as any).chatMessage.update({
        where: { id: messageId },
        data: {
          content: trimmed,
          isEdited: true,
          editedAt: new Date(),
          status: 'EDITED',
        },
      });
    } catch {
      updated = await (this.prisma as any).chatMessage.update({
        where: { id: messageId },
        data: {
          content: trimmed,
          isEdited: true,
        },
      });
    }

    this.indexMessageForSearch(updated);
    this.invalidateConversationCache();
    return { success: true, message: updated, channelId: message.channelId };
  }

  /** Stores binary file bytes in PostgreSQL as a cloud-storage fallback (capped at 10 MB). */
  async saveStoredChatFile(input: {
    fileName: string;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    data: Buffer;
    uploadedById?: string;
  }): Promise<boolean> {
    const repo = (this.prisma as any).storedChatFile;
    // Why: Prevent large media blobs from exhausting PostgreSQL row/memory limits.
    if (!repo?.upsert || !input.data || input.data.byteLength > 10 * 1024 * 1024) {
      return false;
    }
    try {
      await repo.upsert({
        where: { fileName: input.fileName },
        create: {
          fileName: input.fileName,
          originalName: input.originalName.slice(0, 250),
          mimeType: input.mimeType.slice(0, 150) || 'application/octet-stream',
          sizeBytes: input.sizeBytes,
          data: input.data,
          uploadedById: input.uploadedById ?? null,
        },
        update: {
          originalName: input.originalName.slice(0, 250),
          mimeType: input.mimeType.slice(0, 150) || 'application/octet-stream',
          sizeBytes: input.sizeBytes,
          data: input.data,
          uploadedById: input.uploadedById ?? null,
        },
      });
      return true;
    } catch {
      return false;
    }
  }

  /** Retrieves a fallback file binary stored in PostgreSQL by its generated filename. */
  async getStoredChatFile(fileName: string): Promise<{
    fileName: string;
    originalName: string;
    mimeType: string;
    sizeBytes: number;
    data: Buffer | Uint8Array;
  } | null> {
    const repo = (this.prisma as any).storedChatFile;
    if (!repo?.findUnique || !fileName) return null;
    try {
      return await repo.findUnique({ where: { fileName } });
    } catch {
      return null;
    }
  }

  /**
   * Resolves a stale legacy `/api/chat/files/gmail-<msgIdPrefix>-...` filename to its
   * repaired cloud/proxy URL from synced Notice, Assignment, Exam, or Practical records.
   */
  async resolveRepairedAcademicAttachmentUrl(
    fileName: string,
    universityId?: string | null,
  ): Promise<string | null> {
    const match = fileName.match(/^gmail-([a-zA-Z0-9]+)-/);
    if (!match) return null;
    const externalPrefix = `gmail-${match[1]}`;
    const where: Record<string, unknown> = {
      externalId: { startsWith: externalPrefix },
      ...(universityId ? { universityId } : {}),
    };

    // Unwrap nested `/api/chat/proxy-file?url=...` links down to the raw external cloud URL.
    const unwrapCloudUrl = (raw?: string | null): string | null => {
      const url = (raw || '').trim();
      if (!url || url.includes('/api/chat/files/') || url.startsWith('data:')) {
        return null;
      }
      if (url.includes('/api/chat/proxy-file')) {
        try {
          const backendBaseUrl = (
            process.env.BACKEND_URL ||
            'https://workspace-campus-api-s0d3.onrender.com'
          ).replace(/\/+$/, '');
          const parsed = new URL(
            url.startsWith('http') ? url : `${backendBaseUrl}${url}`,
          );
          const inner = parsed.searchParams.get('url');
          if (inner && /^https?:\/\//i.test(inner)) return inner;
        } catch {
          return null;
        }
      }
      return /^https?:\/\//i.test(url) ? url : null;
    };

    // Search each synced academic entity table for a matching `gmail-<prefix>` externalId.
    const p = this.prisma as any;
    const tables = ['notice', 'assignment', 'exam', 'practical'];
    for (const tbl of tables) {
      try {
        const row = await p[tbl]?.findFirst?.({
          where,
          select: { attachmentUrl: true },
        });
        const unwrapped = unwrapCloudUrl(row?.attachmentUrl);
        if (unwrapped) return unwrapped;
      } catch {
        // Ignore single-table failure and check next entity
      }
    }
    return null;
  }

  /** Tracks a freshly uploaded file's owner in memory (FIFO-evicted at 5,000 entries) until a message references it. */
  registerPendingUpload(safeName: string, userId: string): void {
    if (!safeName || !userId) return;
    if (this.pendingUploadOwners.size >= 5000) {
      const oldestKey = this.pendingUploadOwners.keys().next().value;
      if (oldestKey) {
        this.pendingUploadOwners.delete(oldestKey);
      }
    }
    this.pendingUploadOwners.set(safeName, userId);
  }

  /** Returns true if either user has blocked the other (bidirectional block check). */
  async isBlockedBetween(userAId: string, userBId: string): Promise<boolean> {
    if (!userAId || !userBId || userAId === userBId) return false;
    const blockedRepo = (this.prisma as any).blockedUser;
    if (!blockedRepo?.findFirst) return false;

    const existing = await blockedRepo.findFirst({
      where: {
        OR: [
          { blockerId: userAId, blockedId: userBId },
          { blockerId: userBId, blockedId: userAId },
        ],
      },
      select: { id: true },
    });
    return Boolean(existing);
  }

  /**
   * Authorizes access to an uploaded file served via `/api/chat/files/:filename` across all Northstar domains
   * (private ID cards, resumes, avatars/banners, university academic media, statuses, and chat attachments).
   */
  async assertFileAccess(safeName: string, userId: string): Promise<void> {
    if (!safeName || !userId) {
      throw new ForbiddenException('File access denied.');
    }

    const pendingOwner = this.pendingUploadOwners.get(safeName);
    const chatMessageRepo = (this.prisma as any).chatMessage;
    const userRepo = (this.prisma as any).user;
    const statusRepo = (this.prisma as any).circleStatusUpdate;
    const studentProfileRepo = (this.prisma as any).studentProfile;

    // Step 1: Protect private university ID card documents strictly (owner + admins only).
    // Protect private university ID card documents strictly (owner + admins only)
    if (studentProfileRepo?.findFirst) {
      const idCardOwner = await studentProfileRepo.findFirst({
        where: {
          OR: [
            { idCardFrontUrl: { endsWith: `/${safeName}` } },
            { idCardFrontUrl: { endsWith: safeName } },
            { idCardBackUrl: { endsWith: `/${safeName}` } },
            { idCardBackUrl: { endsWith: safeName } },
          ],
        },
        select: { userId: true },
      });
      if (idCardOwner) {
        if (idCardOwner.userId === userId) return;
        const viewer = userRepo?.findUnique
          ? await userRepo.findUnique({ where: { id: userId }, select: { role: true } })
          : null;
        if (
          viewer &&
          ['ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR'].includes(viewer.role)
        ) {
          return;
        }
        throw new ForbiddenException('Student identity documents are strictly private.');
      }

      // Step 2: Check student resumes — allow owner or public profiles with downloads enabled.
      const resumeOwner = await studentProfileRepo.findFirst({
        where: {
          OR: [
            { resumeUrl: { endsWith: `/${safeName}` } },
            { resumeUrl: { endsWith: safeName } },
          ],
        },
        select: { userId: true, allowResumeDownload: true, profileVisibility: true },
      });
      if (resumeOwner) {
        if (resumeOwner.userId === userId) return;
        if (
          resumeOwner.allowResumeDownload &&
          resumeOwner.profileVisibility !== 'PRIVATE'
        ) {
          return;
        }
        throw new ForbiddenException('This student resume is private.');
      }
    }

    // Step 3: Allow student profile avatars/banners unless a block exists between viewer and owner.
    // Allow authenticated campus users to view profile photos (DP) and cover banners
    if (studentProfileRepo?.findFirst) {
      const profileMediaOwner = await studentProfileRepo.findFirst({
        where: {
          OR: [
            { avatarUrl: { endsWith: `/${safeName}` } },
            { avatarUrl: { endsWith: safeName } },
            { coverBannerUrl: { endsWith: `/${safeName}` } },
            { coverBannerUrl: { endsWith: safeName } },
          ],
        },
        select: { userId: true },
      });
      if (profileMediaOwner) {
        if (profileMediaOwner.userId === userId) return;
        if (!(await this.isBlockedBetween(userId, profileMediaOwner.userId))) {
          return;
        }
        throw new ForbiddenException('You do not have access to this profile media.');
      }
    }

    // Step 4: Allow peers within the same university to open shared academic & Lost & Found attachments.
    // Allow university workspace peers to open shared Notices, Exams, Practicals, Assignments, Notes, Events, and Lost & Found media
    const universityIdPromise = userRepo?.findUnique
      ? userRepo.findUnique({ where: { id: userId }, select: { universityId: true } })
      : Promise.resolve(null);
    const viewerRecord = await universityIdPromise;
    const viewerUniversityId = viewerRecord?.universityId;
    if (viewerUniversityId) {
      const academicChecks = [
        (this.prisma as any).note?.findFirst?.({
          where: {
            universityId: viewerUniversityId,
            OR: [{ fileUrl: { endsWith: `/${safeName}` } }, { fileUrl: { endsWith: safeName } }],
          },
          select: { id: true },
        }),
        (this.prisma as any).notice?.findFirst?.({
          where: {
            universityId: viewerUniversityId,
            OR: [
              { attachmentUrl: { endsWith: `/${safeName}` } },
              { attachmentUrl: { endsWith: safeName } },
            ],
          },
          select: { id: true },
        }),
        (this.prisma as any).exam?.findFirst?.({
          where: {
            universityId: viewerUniversityId,
            OR: [
              { attachmentUrl: { endsWith: `/${safeName}` } },
              { attachmentUrl: { endsWith: safeName } },
            ],
          },
          select: { id: true },
        }),
        (this.prisma as any).practical?.findFirst?.({
          where: {
            universityId: viewerUniversityId,
            OR: [
              { attachmentUrl: { endsWith: `/${safeName}` } },
              { attachmentUrl: { endsWith: safeName } },
            ],
          },
          select: { id: true },
        }),
        (this.prisma as any).assignment?.findFirst?.({
          where: {
            universityId: viewerUniversityId,
            OR: [
              { attachmentUrl: { endsWith: `/${safeName}` } },
              { attachmentUrl: { endsWith: safeName } },
            ],
          },
          select: { id: true },
        }),
        (this.prisma as any).lostFoundItem?.findFirst?.({
          where: {
            universityId: viewerUniversityId,
            OR: [{ photoUrl: { endsWith: `/${safeName}` } }, { photoUrl: { endsWith: safeName } }],
          },
          select: { id: true },
        }),
      ].filter(Boolean);

      if (academicChecks.length > 0) {
        const matched = await Promise.all(academicChecks);
        if (matched.some(Boolean)) {
          return;
        }
      }
    }

    // Step 5: Allow non-blocked peers to view user avatar DPs and active (unexpired, non-ONLY_ME) status media.
    // Allow authenticated campus users to view profile photos (DP) and active status media
    if (userRepo?.findFirst) {
      const dpOwner = await userRepo.findFirst({
        where: {
          OR: [
            { avatarUrl: { endsWith: `/${safeName}` } },
            { avatarUrl: { endsWith: safeName } },
          ],
        },
        select: { id: true },
      });
      if (dpOwner) {
        if (dpOwner.id === userId) return;
        if (!(await this.isBlockedBetween(userId, dpOwner.id))) {
          return;
        }
        throw new ForbiddenException('You do not have access to this profile photo.');
      }
    }

    if (statusRepo?.findFirst) {
      const statusOwner = await statusRepo.findFirst({
        where: {
          expiresAt: { gt: new Date() },
          OR: [
            { mediaUrl: { endsWith: `/${safeName}` } },
            { mediaUrl: { endsWith: safeName } },
          ],
        },
        select: { userId: true, privacy: true },
      });
      if (statusOwner) {
        if (statusOwner.userId === userId) return;
        if (
          statusOwner.privacy !== 'ONLY_ME' &&
          !(await this.isBlockedBetween(userId, statusOwner.userId))
        ) {
          return;
        }
        throw new ForbiddenException('You do not have access to this status media.');
      }
    }

    // Step 6: Check if the file belongs to a chat message and verify channel membership/access.
    if (chatMessageRepo?.findFirst) {
      const linkedMessage = await chatMessageRepo.findFirst({
        where: {
          OR: [
            { fileUrl: { endsWith: `/${safeName}` } },
            { fileUrl: { endsWith: safeName } },
          ],
        },
        orderBy: { createdAt: 'desc' },
        select: { channelId: true, senderId: true },
      });

      if (linkedMessage) {
        if (linkedMessage.senderId === userId) return;
        await this.assertChannelAccess(linkedMessage.channelId, userId);
        return;
      }
    }

    // Step 7: Check DB-stored upload metadata (allowing same-university `lostfound-` / `academic-` files) and reject other users' pending uploads.
    const storedMetaRepo = (this.prisma as any).storedChatFile;
    if (storedMetaRepo?.findUnique) {
      const storedMeta = await storedMetaRepo.findUnique({
        where: { fileName: safeName },
        select: { uploadedById: true },
      });
      if (storedMeta?.uploadedById) {
        if (storedMeta.uploadedById === userId) return;
        if (
          viewerUniversityId &&
          (safeName.startsWith('lostfound-') || safeName.startsWith('academic-')) &&
          userRepo?.findUnique
        ) {
          const uploader = await userRepo.findUnique({
            where: { id: storedMeta.uploadedById },
            select: { universityId: true },
          });
          if (uploader?.universityId && uploader.universityId === viewerUniversityId) {
            return;
          }
        }
      }
    }

    if (pendingOwner && pendingOwner !== userId) {
      throw new ForbiddenException('You do not have access to this file.');
    }
  }

  /** Fetches the user's current `avatarUrl` for WebSocket presence sync, or `null` if unset. */
  async getUserAvatarUrl(userId: string): Promise<string | null> {
    const userRepo = (this.prisma as any).user;
    if (!userRepo?.findUnique || !userId) return null;
    const u = await userRepo.findUnique({
      where: { id: userId },
      select: { avatarUrl: true },
    });
    return u?.avatarUrl ?? null;
  }

  /** Normalizes arbitrary presence input strings into one of `CIRCLE_PRESENCE_STATUSES`, defaulting to `'ONLINE'`. */
  normalizePresenceStatus(rawStatus?: string | null): CirclePresenceStatus {
    const normalized = rawStatus?.trim().toUpperCase();
    if (
      normalized === 'ONLINE' ||
      normalized === 'IDLE' ||
      normalized === 'DND' ||
      normalized === 'INVISIBLE' ||
      normalized === 'OFFLINE' ||
      normalized === 'IN_CALL' ||
      normalized === 'IN_MEETING' ||
      normalized === 'FOCUS'
    ) {
      return normalized;
    }
    return 'ONLINE';
  }

  /** Reads a user's persisted presence record, returning a default `ONLINE` snapshot when none exists yet. */
  async getPresence(userId: string): Promise<{
    userId: string;
    status: CirclePresenceStatus;
    customText: string | null;
    customEmoji: string | null;
    customStatus: string | null;
    activeSocketCount: number;
    lastSeenAt: Date | null;
  }> {
    const repo = (this.prisma as any).userPresence;
    if (!repo?.findUnique) {
      return {
        userId,
        status: 'ONLINE',
        customText: null,
        customEmoji: null,
        customStatus: null,
        activeSocketCount: 0,
        lastSeenAt: null,
      };
    }
    const record = await repo.findUnique({ where: { userId } });
    if (!record) {
      return {
        userId,
        status: 'ONLINE',
        customText: null,
        customEmoji: null,
        customStatus: null,
        activeSocketCount: 0,
        lastSeenAt: null,
      };
    }
    const text = record.customText ?? null;
    return {
      userId,
      status: this.normalizePresenceStatus(record.status),
      customText: text,
      customEmoji: record.customEmoji ?? null,
      customStatus: text,
      activeSocketCount: record.activeSocketCount ?? 0,
      lastSeenAt: record.lastSeenAt ?? null,
    };
  }

  /**
   * Upserts a user's presence status, custom status text/emoji, and active socket count.
   * Preserves unspecified optional fields (`undefined`) while clearing explicitly blanked strings (`""` / `null`).
   */
  async updatePresence(
    userId: string,
    status?: string,
    customText?: string | null,
    customEmoji?: string | null,
    activeSocketCount?: number,
  ): Promise<{
    userId: string;
    status: CirclePresenceStatus;
    customText: string | null;
    customEmoji: string | null;
    customStatus: string | null;
    activeSocketCount: number;
    lastSeenAt: Date;
  }> {
    // Distinguish `undefined` (leave existing field alone) from empty/null (clear custom status) and enforce max lengths.
    const normalizedStatus = status ? this.normalizePresenceStatus(status) : undefined;
    const trimmedCustom =
      customText === undefined
        ? undefined
        : customText === null || !customText.trim()
          ? null
          : customText.trim().slice(0, 120);
    const trimmedEmoji =
      customEmoji === undefined
        ? undefined
        : customEmoji === null || !customEmoji.trim()
          ? null
          : customEmoji.trim().slice(0, 16);

    const repo = (this.prisma as any).userPresence;
    const now = new Date();
    if (!repo?.upsert) {
      const text = trimmedCustom ?? null;
      return {
        userId,
        status: normalizedStatus ?? 'ONLINE',
        customText: text,
        customEmoji: trimmedEmoji ?? null,
        customStatus: text,
        activeSocketCount: activeSocketCount ?? 0,
        lastSeenAt: now,
      };
    }

    const updated = await repo.upsert({
      where: { userId },
      create: {
        userId,
        status: normalizedStatus ?? 'ONLINE',
        customText: trimmedCustom ?? null,
        customEmoji: trimmedEmoji ?? null,
        activeSocketCount: activeSocketCount ?? 0,
        lastSeenAt: now,
      },
      update: {
        ...(normalizedStatus ? { status: normalizedStatus } : {}),
        ...(trimmedCustom !== undefined ? { customText: trimmedCustom } : {}),
        ...(trimmedEmoji !== undefined ? { customEmoji: trimmedEmoji } : {}),
        ...(activeSocketCount !== undefined ? { activeSocketCount } : {}),
        lastSeenAt: now,
      },
    });

    const text = updated.customText ?? null;
    return {
      userId,
      status: this.normalizePresenceStatus(updated.status),
      customText: text,
      customEmoji: updated.customEmoji ?? null,
      customStatus: text,
      activeSocketCount: updated.activeSocketCount ?? 0,
      lastSeenAt: updated.lastSeenAt ?? now,
    };
  }

  /** Marks a user's socket count as 0 upon disconnect, retaining `INVISIBLE` when `preserveInvisible` is true. */
  async touchOfflinePresence(userId: string, preserveInvisible = false): Promise<void> {
    const repo = (this.prisma as any).userPresence;
    if (!repo?.upsert) return;
    const now = new Date();
    const targetStatus: CirclePresenceStatus = preserveInvisible ? 'INVISIBLE' : 'OFFLINE';
    await repo.upsert({
      where: { userId },
      create: {
        userId,
        status: targetStatus,
        activeSocketCount: 0,
        lastSeenAt: now,
      },
      update: {
        status: targetStatus,
        activeSocketCount: 0,
        lastSeenAt: now,
      },
    });
  }
}