/**
 * @file circle.service.ts
 * @description Core business logic for Circle messaging: user profiles, privacy rules, devices, blocks, conversation lists, unread counts, messages, reactions, pins, drafts, saved items, file/message/user search, and location sharing.
 * @architecture Injected by `CircleController`; coordinates `PrismaService` (PostgreSQL), `ChatService` & `ChatGateway` (shared chat & WebSockets), optional MongoDB stores (`ChatReadStateStore`, `ChatMessageSearchStore`), `CacheService`, `CloudStorageService`, and `location-helper.ts`.
 */
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { CacheService } from '../../common/cache/cache.service.js';
import { CloudStorageService } from '../../common/storage/cloud-storage.service.js';
import { ChatGateway } from '../chat/chat.gateway.js';
import { ChatService } from '../chat/chat.service.js';
import { ChatReadStateStore } from '../chat/chat-read-state.store.js';
import { ChatMessageSearchStore } from '../chat/chat-message-search.store.js';
import {
  RegisterCircleDeviceDto,
  SendCircleMessageDto,
  SendLocationShareDto,
  UpdateCirclePreferencesDto,
  UpdateCircleProfileDto,
  UpdateConversationStateDto,
} from './dto/circle.dto.js';
import {
  detectLocationByIp,
  isValidCoordinatePair,
  normalizeLocationMetadata,
  reverseGeocodeLocation,
  searchLocationsCatalog,
} from './utils/location-helper.js';

/** Unread badges stop counting here ("99+"), which also bounds the SQL work. */
const UNREAD_CAP = 99;
/** Parallelism cap for per-conversation unread queries (small DB pool on free tiers). */
const UNREAD_QUERY_CONCURRENCY = 6;

/**
 * Core Circle application service handling profiles, conversations, messages, search, and location sharing.
 */
@Injectable()
export class CircleService {
  /**
   * Injects core database/chat dependencies along with optional MongoDB, cache, and cloud-storage adapters
   * so Circle degrades gracefully when optional infrastructure is disabled in local/dev setups.
   */
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatService: ChatService,
    private readonly chatGateway: ChatGateway,
    @Optional() private readonly readState?: ChatReadStateStore,
    @Optional() private readonly messageSearch?: ChatMessageSearchStore,
    @Optional() private readonly cache?: CacheService,
    @Optional() private readonly cloudStorage?: CloudStorageService,
  ) {}

  /**
   * Last-read timestamp per conversation. Fast path: ONE Mongo primary-key
   * query. Conversations without a pointer (legacy users) are derived once
   * from per-message receipts via a grouped MAX query, then seeded into Mongo.
   */
  private async resolveLastReadByChannel(
    userId: string,
    channelIds: string[],
  ): Promise<Map<string, number>> {
    const lastRead = new Map<string, number>();
    // Step 1: Fast path via MongoDB per-(user, channel) read-pointer store when configured.
    const store = this.readState as Partial<ChatReadStateStore> | undefined;
    const mongoReady = Boolean(store && typeof store.isEnabled === 'function' && store.isEnabled());

    let pointers: Map<string, Date> | null = null;
    if (mongoReady) {
      pointers = (await store!.getMany!(userId, channelIds)) ?? null;
      for (const [id, d] of pointers ?? []) lastRead.set(id, d.getTime());
    }

    // Step 2: For channels missing a Mongo pointer, fall back to PostgreSQL read receipts.
    const missing = channelIds.filter((id) => !lastRead.has(id));
    if (missing.length === 0) return lastRead;

    const receiptRepo = (this.prisma as any).messageReadReceipt;
    const derived = new Map<string, number>();
    if (receiptRepo?.groupBy) {
      const grouped = await receiptRepo.groupBy({
        by: ['channelId'],
        where: { userId, channelId: { in: missing } },
        _max: { readAt: true },
      });
      for (const row of grouped || []) {
        const at = row?._max?.readAt;
        if (at) derived.set(row.channelId, new Date(at).getTime());
      }
    } else if (receiptRepo?.findMany) {
      const rows = await receiptRepo.findMany({
        where: { userId, channelId: { in: missing } },
        select: { channelId: true, readAt: true },
      });
      for (const rec of rows || []) {
        const ts = new Date(rec.readAt).getTime();
        if (ts > (derived.get(rec.channelId) ?? 0)) derived.set(rec.channelId, ts);
      }
    }

    // Step 3: Merge Postgres-derived timestamps and lazily backfill Mongo so future reads hit the fast path.
    for (const [id, ts] of derived) lastRead.set(id, ts);
    if (pointers && derived.size > 0 && typeof store!.seed === 'function') {
      store!.seed(userId, new Map([...derived].map(([id, ts]) => [id, new Date(ts)])));
    }
    return lastRead;
  }

  /**
   * Per-conversation unread counts (messages from others newer than the read
   * pointer). Conversations whose latest message is already read cost ZERO
   * extra queries; the rest use an indexed, capped query. This replaces the old
   * global "newest 400 messages across all chats" scan, which starved quiet
   * conversations (unread showed 0 whenever a busy channel existed).
   */
  private async computeUnreadByChannel(
    userId: string,
    conversations: Array<{ id: string; lastMessageAt?: Date | string | null }>,
  ): Promise<Map<string, number>> {
    const unread = new Map<string, number>();
    const msgRepo = (this.prisma as any).chatMessage;
    if (conversations.length === 0 || !msgRepo?.findMany) return unread;

    // Step 1: Load the caller's last-read timestamp for each conversation.
    const lastRead = await this.resolveLastReadByChannel(
      userId,
      conversations.map((c) => c.id),
    );

    // Step 2: Skip channels whose latest message predates the user's last-read timestamp.
    const needsCount = conversations.filter((c) => {
      if (!c.lastMessageAt) return true;
      return new Date(c.lastMessageAt).getTime() > (lastRead.get(c.id) ?? 0);
    });

    // Step 3: Query unread messages in bounded concurrent batches (capped at UNREAD_CAP per chat).
    for (let i = 0; i < needsCount.length; i += UNREAD_QUERY_CONCURRENCY) {
      const batch = needsCount.slice(i, i + UNREAD_QUERY_CONCURRENCY);
      const counts = await Promise.all(
        batch.map(async (c) => {
          const since = lastRead.get(c.id) ?? 0;
          const rows = await msgRepo.findMany({
            where: {
              channelId: c.id,
              senderId: { not: userId },
              isDeleted: false,
              threadId: null,
              ...(since > 0 ? { createdAt: { gt: new Date(since) } } : {}),
            },
            select: { id: true },
            orderBy: { createdAt: 'desc' },
            take: UNREAD_CAP,
          });
          return [c.id, Array.isArray(rows) ? rows.length : 0] as const;
        }),
      );
      for (const [id, n] of counts) {
        if (n > 0) unread.set(id, n);
      }
    }
    return unread;
  }

  /**
   * Returns baseline Circle privacy and assistant defaults for users without a persisted preference row.
   */
  private defaultPreferences(userId: string) {
    return {
      userId,
      lastSeenVisibility: 'EVERYONE',
      onlineStatusVisibility: 'EVERYONE',
      readReceiptsEnabled: true,
      typingIndicatorsEnabled: true,
      allowDmFromNonCampus: true,
      aiAssistEnabled: false,
      voiceTranscriptionEnabled: false,
      privateNotificationPreview: false,
      quietHoursStart: null,
      quietHoursEnd: null,
    };
  }

  /**
   * Fetches the user's `circlePreference` row or lazily creates one with default settings.
   */
  async getOrCreatePreferences(userId: string) {
    const repo = (this.prisma as any).circlePreference;
    if (!repo?.findUnique) {
      return this.defaultPreferences(userId);
    }
    const existing = await repo.findUnique({ where: { userId } });
    if (existing) return existing;

    if (!repo.create) {
      return this.defaultPreferences(userId);
    }
    return repo.create({
      data: {
        userId,
        lastSeenVisibility: 'EVERYONE',
        onlineStatusVisibility: 'EVERYONE',
        readReceiptsEnabled: true,
        typingIndicatorsEnabled: true,
        allowDmFromNonCampus: true,
        aiAssistEnabled: false,
        voiceTranscriptionEnabled: false,
        privateNotificationPreview: false,
      },
    });
  }

  /**
   * Loads the signed-in user's full Circle bootstrap state: profile, live presence, preferences, and counts.
   */
  async getMe(userId: string) {
    // Step 1: Load the user's account fields and university affiliation.
    const user = await (this.prisma as any).user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        username: true,
        fullName: true,
        bio: true,
        avatarUrl: true,
        branch: true,
        batch: true,
        role: true,
        status: true,
        universityId: true,
        institutionalEmail: true,
        university: {
          select: { id: true, name: true, shortCode: true },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('User account not found.');
    }

    // Step 2: Fetch persisted presence, preferences, devices, and block list in parallel.
    const [presence, preferences, devices, blockedUsers] = await Promise.all([
      this.chatService.getPresence(userId),
      this.getOrCreatePreferences(userId),
      this.listDevices(userId),
      this.listBlockedUsers(userId),
    ]);

    // Step 3: Overlay in-memory WebSocket presence so active tab status overrides stale DB values.
    const livePresence = this.chatGateway.getLiveStatusForUser?.(userId);

    return {
      user,
      presence: {
        ...presence,
        status: livePresence?.status ?? presence.status,
        customText: livePresence?.customText ?? presence.customText,
        customEmoji: livePresence?.customEmoji ?? presence.customEmoji,
        customStatus: livePresence?.customText ?? presence.customText,
        activeSocketCount: livePresence?.activeSocketCount ?? presence.activeSocketCount,
      },
      preferences,
      stats: {
        activeDeviceCount: devices.length,
        blockedUserCount: blockedUsers.length,
      },
    };
  }

  /**
   * Returns `true` if `userAId` and `userBId` share at least one chat channel (used for `CONTACTS` privacy checks).
   */
  private async hasSharedContactChannel(userAId: string, userBId: string): Promise<boolean> {
    if (userAId === userBId) return true;
    const channelRepo = (this.prisma as any).channel;
    if (!channelRepo?.findFirst) return false;
    const shared = await channelRepo.findFirst({
      where: {
        AND: [
          { members: { some: { userId: userAId } } },
          { members: { some: { userId: userBId } } },
        ],
      },
      select: { id: true },
    });
    return Boolean(shared);
  }

  /**
   * Fetches a peer's public profile with presence, last-seen, and avatar masked by block state and privacy rules.
   */
  async getPublicProfile(viewerId: string, targetUserId: string) {
    // Step 1: Load public profile fields for the target user.
    const user = await (this.prisma as any).user.findUnique({
      where: { id: targetUserId },
      select: {
        id: true,
        username: true,
        fullName: true,
        bio: true,
        avatarUrl: true,
        branch: true,
        batch: true,
        role: true,
        status: true,
        universityId: true,
        university: {
          select: { id: true, name: true, shortCode: true },
        },
      },
    });

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    // Step 2: Gather block flags, target's privacy settings, presence, and shared-channel status in parallel.
    const [blockedByMe, blockedEither, targetPreferences, targetPresence, sharedContact] =
      await Promise.all([
        (this.prisma as any).blockedUser?.findFirst
          ? Boolean(
              await (this.prisma as any).blockedUser.findFirst({
                where: { blockerId: viewerId, blockedId: targetUserId },
                select: { id: true },
              }),
            )
          : false,
        this.chatService.isBlockedBetween(viewerId, targetUserId),
        this.getOrCreatePreferences(targetUserId),
        this.chatService.getPresence(targetUserId),
        this.hasSharedContactChannel(viewerId, targetUserId),
      ]);

    // Step 3: Hide presence and disallow direct messaging if either user has blocked the other.
    const isSelf = viewerId === targetUserId;
    if (blockedEither && !isSelf) {
      return {
        ...user,
        isBlocked: true,
        blockedByMe,
        canDirectMessage: false,
        presence: null,
      };
    }

    // Step 4: Evaluate `EVERYONE` / `CONTACTS` / `NOBODY` visibility rules for presence, last-seen, and avatar.
    const canSeeOnline =
      isSelf ||
      targetPreferences.onlineStatusVisibility === 'EVERYONE' ||
      (targetPreferences.onlineStatusVisibility === 'CONTACTS' && sharedContact);
    const canSeeLastSeen =
      isSelf ||
      targetPreferences.lastSeenVisibility === 'EVERYONE' ||
      (targetPreferences.lastSeenVisibility === 'CONTACTS' && sharedContact);

    const canSeeProfilePhoto =
      isSelf ||
      (targetPreferences.profilePhotoVisibility ?? 'EVERYONE') === 'EVERYONE' ||
      ((targetPreferences.profilePhotoVisibility ?? 'EVERYONE') === 'CONTACTS' &&
        sharedContact);

    // Why: Users in `INVISIBLE` mode appear `OFFLINE` to peers while still seeing their own true state.
    const livePresence = this.chatGateway.getLiveStatusForUser?.(targetUserId);
    const rawStatus = livePresence?.status ?? targetPresence.status;
    const maskedStatus = rawStatus === 'INVISIBLE' && !isSelf ? 'OFFLINE' : rawStatus;

    return {
      ...user,
      avatarUrl: canSeeProfilePhoto ? user.avatarUrl : null,
      isBlocked: false,
      blockedByMe: false,
      canDirectMessage: true,
      presence: {
        status: canSeeOnline ? maskedStatus : 'HIDDEN',
        customText: canSeeOnline ? (livePresence?.customText ?? targetPresence.customText) : null,
        customEmoji: canSeeOnline ? (livePresence?.customEmoji ?? targetPresence.customEmoji) : null,
        lastSeenAt: canSeeLastSeen ? targetPresence.lastSeenAt : null,
      },
    };
  }

  /**
   * Updates the caller's profile fields, materializes base64 avatars to cloud storage, updates presence,
   * and broadcasts avatar/presence changes to live WebSocket clients.
   */
  async updateProfile(userId: string, dto: UpdateCircleProfileDto) {
    // Step 1: Collect modified user fields and validate/upload any updated avatar URL or data URI.
    const userUpdates: Record<string, string | null> = {};
    if (dto.fullName !== undefined) userUpdates.fullName = dto.fullName.trim();
    if (dto.bio !== undefined) userUpdates.bio = dto.bio.trim();
    if (dto.avatarUrl !== undefined) {
      const cleaned = dto.avatarUrl.trim();
      if (!cleaned) {
        userUpdates.avatarUrl = null;
      } else {
        // Why: Allowlist prevents storing unsafe schemes (e.g. `javascript:` or SVG XSS payloads).
        const isSafeUrl =
          cleaned.startsWith('https://') ||
          cleaned.startsWith('http://') ||
          cleaned.startsWith('/chat/files/') ||
          cleaned.startsWith('/api/chat/files/') ||
          cleaned.startsWith('/api/chat/proxy-file') ||
          cleaned.startsWith('data:image/png;base64,') ||
          cleaned.startsWith('data:image/jpeg;base64,') ||
          cleaned.startsWith('data:image/webp;base64,');
        if (!isSafeUrl) {
          throw new BadRequestException('Invalid profile photo URL.');
        }
        // Upload base64 data URIs to object storage when CloudStorageService is enabled.
        const materialized = await this.cloudStorage?.materializeUrlOrUploadDataUri?.(
          cleaned,
          {
            domain: 'profiles',
            subBucket: 'avatars',
            filePrefix: `avatar-${userId.slice(0, 8)}`,
          },
        );
        userUpdates.avatarUrl = materialized || cleaned;
      }
    }

    // Step 2: Persist profile updates and notify connected peers if the avatar changed.
    if (Object.keys(userUpdates).length > 0) {
      await (this.prisma as any).user.update({
        where: { id: userId },
        data: userUpdates,
      });
      if ('avatarUrl' in userUpdates) {
        this.chatGateway.syncUserAvatarBroadcast?.(
          userId,
          (userUpdates.avatarUrl as string | null) ?? null,
        );
      }
    }

    // Step 3: Update persistent presence and broadcast over WebSockets if status/custom text changed.
    if (
      dto.status !== undefined ||
      dto.customText !== undefined ||
      dto.customEmoji !== undefined
    ) {
      const updatedPresence = await this.chatService.updatePresence(
        userId,
        dto.status,
        dto.customText,
        dto.customEmoji,
      );
      await this.chatGateway.syncUserPresenceBroadcast?.(
        userId,
        updatedPresence.status,
        updatedPresence.customText,
        updatedPresence.customEmoji,
      );
    }

    return this.getMe(userId);
  }

  /**
   * Upserts the caller's Circle privacy, read-receipt, AI-assist, and quiet-hours preferences.
   */
  async updatePreferences(userId: string, dto: UpdateCirclePreferencesDto) {
    const updatePayload: Record<string, unknown> = {};
    if (dto.lastSeenVisibility !== undefined) {
      updatePayload.lastSeenVisibility = dto.lastSeenVisibility;
    }
    if (dto.onlineStatusVisibility !== undefined) {
      updatePayload.onlineStatusVisibility = dto.onlineStatusVisibility;
    }
    if (dto.profilePhotoVisibility !== undefined) {
      updatePayload.profilePhotoVisibility = dto.profilePhotoVisibility;
    }
    if (dto.statusVisibility !== undefined) {
      updatePayload.statusVisibility = dto.statusVisibility;
    }
    if (dto.readReceiptsEnabled !== undefined) {
      updatePayload.readReceiptsEnabled = dto.readReceiptsEnabled;
    }
    if (dto.typingIndicatorsEnabled !== undefined) {
      updatePayload.typingIndicatorsEnabled = dto.typingIndicatorsEnabled;
    }
    if (dto.allowDmFromNonCampus !== undefined) {
      updatePayload.allowDmFromNonCampus = dto.allowDmFromNonCampus;
    }
    if (dto.aiAssistEnabled !== undefined) {
      updatePayload.aiAssistEnabled = dto.aiAssistEnabled;
    }
    if (dto.voiceTranscriptionEnabled !== undefined) {
      updatePayload.voiceTranscriptionEnabled = dto.voiceTranscriptionEnabled;
    }
    if (dto.privateNotificationPreview !== undefined) {
      updatePayload.privateNotificationPreview = dto.privateNotificationPreview;
    }
    if (dto.quietHoursStart !== undefined) {
      updatePayload.quietHoursStart = dto.quietHoursStart?.trim() || null;
    }
    if (dto.quietHoursEnd !== undefined) {
      updatePayload.quietHoursEnd = dto.quietHoursEnd?.trim() || null;
    }

    const defaults = this.defaultPreferences(userId);
    return (this.prisma as any).circlePreference.upsert({
      where: { userId },
      create: {
        ...defaults,
        ...updatePayload,
      },
      update: updatePayload,
    });
  }

  /**
   * Lists all non-revoked client devices registered for `userId`, ordered most recently active first.
   */
  async listDevices(userId: string) {
    const repo = (this.prisma as any).userDevice;
    if (!repo?.findMany) return [];
    return repo.findMany({
      where: { userId, isRevoked: false },
      orderBy: { lastActiveAt: 'desc' },
    });
  }

  /**
   * Registers or refreshes a client device (and its push token) keyed by `(userId, deviceKey)`.
   */
  async registerDevice(userId: string, dto: RegisterCircleDeviceDto) {
    const now = new Date();
    return (this.prisma as any).userDevice.upsert({
      where: {
        userId_deviceKey: {
          userId,
          deviceKey: dto.deviceKey.trim(),
        },
      },
      create: {
        userId,
        deviceKey: dto.deviceKey.trim(),
        platform: dto.platform ?? 'WEB',
        deviceName: dto.deviceName.trim(),
        pushToken: dto.pushToken?.trim() || null,
        appVersion: dto.appVersion?.trim() || null,
        isRevoked: false,
        lastActiveAt: now,
      },
      update: {
        platform: dto.platform ?? 'WEB',
        deviceName: dto.deviceName.trim(),
        pushToken: dto.pushToken?.trim() || null,
        appVersion: dto.appVersion?.trim() || null,
        isRevoked: false,
        lastActiveAt: now,
      },
    });
  }

  /**
   * Revokes a registered device after verifying it belongs to `userId`.
   */
  async revokeDevice(userId: string, deviceId: string) {
    const repo = (this.prisma as any).userDevice;
    const device = await repo.findUnique({ where: { id: deviceId } });
    if (!device) {
      throw new NotFoundException('Registered device not found.');
    }
    // Ownership check: prevent users from revoking another user's device.
    if (device.userId !== userId) {
      throw new ForbiddenException('You can only revoke your own devices.');
    }
    return repo.update({
      where: { id: deviceId },
      data: { isRevoked: true },
    });
  }

  /**
   * Returns all users blocked by `userId`, hydrated with basic display info in a single batch query.
   */
  async listBlockedUsers(userId: string) {
    const repo = (this.prisma as any).blockedUser;
    if (!repo?.findMany) return [];
    const blocks = await repo.findMany({
      where: { blockerId: userId },
      orderBy: { createdAt: 'desc' },
    });
    if (!blocks.length || !(this.prisma as any).user?.findMany) {
      return blocks;
    }

    // Batch-load blocked users' names/avatars to avoid N+1 user lookups.
    const targetIds = blocks.map((b: { blockedId: string }) => b.blockedId);
    const users = await (this.prisma as any).user.findMany({
      where: { id: { in: targetIds } },
      select: { id: true, fullName: true, username: true, avatarUrl: true },
    });
    const byId = new Map<string, any>(users.map((u: any) => [u.id, u]));

    return blocks.map((block: any) => {
      const raw = byId.get(block.blockedId);
      return {
        ...block,
        blockedUser: raw
          ? {
              id: raw.id,
              fullName: raw.fullName,
              username: raw.username ?? null,
              avatarUrl: raw.avatarUrl ?? null,
            }
          : null,
      };
    });
  }

  /**
   * Creates or updates a block record preventing `targetUserId` from messaging or viewing `userId`.
   */
  async blockUser(userId: string, targetUserId: string, reason?: string) {
    if (!targetUserId || targetUserId === userId) {
      throw new BadRequestException('You cannot block yourself.');
    }

    const target = await (this.prisma as any).user.findUnique({
      where: { id: targetUserId },
      select: { id: true },
    });
    if (!target) {
      throw new NotFoundException('Target user not found.');
    }

    return (this.prisma as any).blockedUser.upsert({
      where: {
        blockerId_blockedId: {
          blockerId: userId,
          blockedId: targetUserId,
        },
      },
      create: {
        blockerId: userId,
        blockedId: targetUserId,
        reason: reason?.trim() || null,
      },
      update: {
        reason: reason?.trim() || null,
      },
    });
  }

  /**
   * Removes any block record created by `userId` targeting `targetUserId`.
   */
  async unblockUser(userId: string, targetUserId: string) {
    await (this.prisma as any).blockedUser.deleteMany({
      where: { blockerId: userId, blockedId: targetUserId },
    });
    return { unblocked: true, blockedId: targetUserId };
  }

  /**
   * Returns default per-user conversation flags (unpinned, unarchived, unmuted, default theme).
   */
  private defaultConversationState() {
    return {
      isPinned: false,
      isFavorite: false,
      isArchived: false,
      isMuted: false,
      chatTheme: 'default',
    };
  }

  /**
   * Returns the caller's channels and direct conversations, cached briefly (8s TTL) to absorb burst reloads.
   */
  async listConversations(userId: string) {
    const cache = this.cache as Partial<CacheService> | undefined;
    if (cache && typeof cache.getOrSet === 'function') {
      // Why: 8s short TTL keeps sidebar refreshes fast while limiting stale unread counts.
      return cache.getOrSet(`circle:convs:${userId}`, 8, () =>
        this.computeConversationList(userId),
      );
    }
    return this.computeConversationList(userId);
  }

  /**
   * Assembles non-community channels and direct conversations with block flags, unread counts, and per-user state.
   */
  private async computeConversationList(userId: string) {
    const stateRepo = (this.prisma as any).conversationUserState;

    // Step 1: Fetch accessible channels, DMs, bidirectional blocks, and per-user state rows in parallel.
    const [channels, directConversations, blockedRows, stateRows] = await Promise.all([
      (this.prisma as any).channel.findMany({
        where: {
          isDirect: false,
          isArchived: false,
          communityId: null,
          OR: [
            { createdById: 'system' },
            { createdById: userId },
            { members: { some: { userId } } },
          ],
        },
        include: {
          // Count only: loading every member row of every channel was pure fan-out.
          _count: { select: { members: true } },
          messages: {
            take: 1,
            orderBy: { createdAt: 'desc' },
          },
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.chatService.getDirectConversations(userId),
      (this.prisma as any).blockedUser?.findMany
        ? (this.prisma as any).blockedUser.findMany({
            where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
            select: { blockerId: true, blockedId: true },
          })
        : [],
      stateRepo?.findMany
        ? stateRepo.findMany({
            where: { userId },
          })
        : [],
    ]);

    const blockedSet = new Set<string>(
      blockedRows.map((b: { blockerId: string; blockedId: string }) =>
        b.blockerId === userId ? b.blockedId : b.blockerId,
      ),
    );

    const stateByChannelId = new Map<string, any>(
      (stateRows || []).map((s: any) => [s.channelId, s]),
    );

    // Step 2: Compute unread message counts across both group channels and DMs.
    const unreadByChannel = await this.computeUnreadByChannel(userId, [
      ...channels.map((c: any) => ({ id: c.id, lastMessageAt: c.messages?.[0]?.createdAt })),
      ...(directConversations as any[]).map((d: any) => ({
        id: d.id,
        lastMessageAt: d.messages?.[0]?.createdAt,
      })),
    ]);

    const resolveState = (channelId: string) => {
      const s = stateByChannelId.get(channelId);
      if (!s) return this.defaultConversationState();
      return {
        isPinned: Boolean(s.isPinned),
        isFavorite: Boolean(s.isFavorite),
        isArchived: Boolean(s.isArchived),
        isMuted: Boolean(s.isMuted),
        chatTheme: s.chatTheme || 'default',
      };
    };

    // Step 3: Shape channels and DMs and sort pinned conversations to the top of each list.
    const formattedChannels = channels
      .map((ch: any) => ({
        id: ch.id,
        name: ch.name,
        description: ch.description,
        topic: ch.topic ?? null,
        type: ch.type ?? 'TEXT',
        isDirect: false,
        isPrivate: Boolean(ch.isPrivate),
        slowModeSeconds: ch.slowModeSeconds ?? 0,
        memberCount: ch._count?.members ?? (Array.isArray(ch.members) ? ch.members.length : 0),
        lastMessage: ch.messages?.[0] ?? null,
        unreadCount: unreadByChannel.get(ch.id) ?? 0,
        userState: resolveState(ch.id),
        updatedAt: ch.updatedAt ?? ch.createdAt,
      }))
      .sort((a: any, b: any) => Number(b.userState.isPinned) - Number(a.userState.isPinned));

    const formattedDirects = (directConversations as any[])
      .map((dm: any) => ({
        id: dm.id,
        name: dm.name,
        description: dm.description,
        topic: dm.topic ?? null,
        type: 'DIRECT',
        isDirect: true,
        isPrivate: true,
        slowModeSeconds: dm.slowModeSeconds ?? 0,
        friend: dm.friend,
        isBlocked: dm.friend?.id ? blockedSet.has(dm.friend.id) : false,
        lastMessage: dm.messages?.[0] ?? null,
        unreadCount: unreadByChannel.get(dm.id) ?? 0,
        userState: resolveState(dm.id),
        updatedAt: dm.updatedAt ?? dm.createdAt,
      }))
      .sort((a: any, b: any) => Number(b.userState.isPinned) - Number(a.userState.isPinned));

    return {
      channels: formattedChannels,
      directs: formattedDirects,
    };
  }

  /**
   * Updates per-user conversation flags (pin, favorite, archive, mute, theme) and invalidates the sidebar cache.
   */
  async updateConversationState(
    userId: string,
    channelId: string,
    dto: UpdateConversationStateDto,
  ) {
    // Step 1: Verify the caller has access to this channel before saving personal state.
    await this.chatService.assertChannelAccess(channelId, userId);

    const repo = (this.prisma as any).conversationUserState;
    if (!repo?.upsert) {
      return {
        channelId,
        ...this.defaultConversationState(),
        ...dto,
      };
    }

    const updateData: Record<string, unknown> = {};
    if (dto.isPinned !== undefined) updateData.isPinned = dto.isPinned;
    if (dto.isFavorite !== undefined) updateData.isFavorite = dto.isFavorite;
    if (dto.isArchived !== undefined) updateData.isArchived = dto.isArchived;
    if (dto.isMuted !== undefined) updateData.isMuted = dto.isMuted;
    if (dto.chatTheme !== undefined) updateData.chatTheme = dto.chatTheme;

    const saved = await repo.upsert({
      where: { userId_channelId: { userId, channelId } },
      create: {
        userId,
        channelId,
        isPinned: dto.isPinned ?? false,
        isFavorite: dto.isFavorite ?? false,
        isArchived: dto.isArchived ?? false,
        isMuted: dto.isMuted ?? false,
        chatTheme: dto.chatTheme ?? 'default',
      },
      update: updateData,
    });

    // Step 2: Bust the 8s conversation-list cache so pin/mute/archive updates show up immediately.
    const cache = this.cache as Partial<CacheService> | undefined;
    if (cache && typeof cache.del === 'function') {
      void cache.del(`circle:convs:${userId}`);
    }

    return {
      channelId,
      isPinned: Boolean(saved.isPinned),
      isFavorite: Boolean(saved.isFavorite),
      isArchived: Boolean(saved.isArchived),
      isMuted: Boolean(saved.isMuted),
      chatTheme: saved.chatTheme || 'default',
    };
  }

  /**
   * Loads a cursor-paginated page of top-level messages in chronological (oldest-to-newest) order.
   */
  async getConversationMessages(
    userId: string,
    channelId: string,
    cursor?: string,
    limit = 30,
  ) {
    // Step 1: Verify membership and make sure any supplied cursor belongs to this same channel.
    await this.chatService.assertChannelAccess(channelId, userId);

    const safeLimit = Math.min(Math.max(limit, 1), 100);
    if (cursor) {
      const anchor = await (this.prisma as any).chatMessage.findUnique({
        where: { id: cursor },
        select: { id: true, channelId: true },
      });
      if (!anchor || anchor.channelId !== channelId) {
        throw new BadRequestException('Invalid pagination cursor for this conversation.');
      }
    }

    // Step 2: Fetch `safeLimit + 1` newest-first rows so the extra row tells us whether older pages exist.
    const rows = await (this.prisma as any).chatMessage.findMany({
      where: { channelId, threadId: null },
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: safeLimit + 1,
    });

    // Step 3: Reverse the page to oldest-first order, hydrate reactions/replies, and expose the oldest ID as `nextCursor`.
    const hasMore = rows.length > safeLimit;
    const pageDesc = hasMore ? rows.slice(0, safeLimit) : rows;
    const rawMessages = [...pageDesc].reverse();
    const messages = await this.chatService.hydrateMessages(rawMessages, userId);
    const nextCursor = hasMore && messages.length > 0 ? messages[0].id : null;

    return {
      messages,
      hasMore,
      nextCursor,
    };
  }

  /**
   * Validates, persists, and broadcasts a new Circle message (text, attachment, or rich metadata card).
   */
  async sendMessage(userId: string, channelId: string, dto: SendCircleMessageDto) {
    const trimmed = dto.content?.trim() || '';
    if (!trimmed && !dto.fileUrl && !dto.metadata) {
      throw new BadRequestException('Message content or attachment is required.');
    }

    // Step 1: Confirm the sender can post in this channel and resolve their display name.
    await this.chatService.assertChannelAccess(channelId, userId);

    const user = (this.prisma as any).user?.findUnique
      ? await (this.prisma as any).user.findUnique({
          where: { id: userId },
          select: { fullName: true, email: true },
        })
      : null;

    const senderName =
      user?.fullName || user?.email?.split('@')[0] || 'Campus Peer';

    // Step 2: Persist the message via ChatService and broadcast it to the channel's WebSocket room.
    const message = await this.chatService.createMessage({
      channelId,
      senderId: userId,
      senderName,
      content: trimmed,
      messageType: dto.messageType,
      metadata: dto.metadata,
      clientMessageId: dto.clientMessageId,
      replyToId: dto.replyToId,
      fileUrl: dto.fileUrl,
      fileType: dto.fileType,
      fileName: dto.fileName,
      fileSize: dto.fileSize,
    });

    this.chatGateway.emitToChannel?.(channelId, 'newMessage', message);
    return message;
  }

  /**
   * Adds or removes a user's emoji reaction on a message and broadcasts the refreshed reaction summary.
   */
  async toggleReaction(userId: string, messageId: string, emoji: string) {
    const cleanEmoji = emoji.trim();
    if (!cleanEmoji) {
      throw new BadRequestException('Emoji is required.');
    }

    // Step 1: Ensure the target message exists (not deleted) and the caller can access its channel.
    const message = await (this.prisma as any).chatMessage.findUnique({
      where: { id: messageId },
    });
    if (!message || message.isDeleted) {
      throw new NotFoundException('Message not found or already removed.');
    }

    await this.chatService.assertChannelAccess(message.channelId, userId);

    // Step 2: Toggle the `(messageId, userId, emoji)` record—delete if present, otherwise create.
    const reactionRepo = (this.prisma as any).messageReaction;
    const existing = await reactionRepo.findUnique({
      where: {
        messageId_userId_emoji: {
          messageId,
          userId,
          emoji: cleanEmoji,
        },
      },
    });

    let active = false;
    if (existing) {
      await reactionRepo.delete({ where: { id: existing.id } });
    } else {
      await reactionRepo.create({
        data: { messageId, userId, emoji: cleanEmoji },
      });
      active = true;
    }

    // Step 3: Re-hydrate the message to get updated reaction counts and broadcast to channel listeners.
    const [hydrated] = await this.chatService.hydrateMessages([message], userId);
    const reactionsSummary = hydrated?.reactionsSummary ?? [];

    this.chatGateway.emitToChannel?.(message.channelId, 'circle:reaction:updated', {
      channelId: message.channelId,
      messageId,
      reactionsSummary,
    });

    return { active, messageId, reactionsSummary };
  }

  /**
   * Returns all non-deleted pinned messages in a channel, hydrated with sender/reaction metadata.
   */
  async listChannelPins(userId: string, channelId: string) {
    await this.chatService.assertChannelAccess(channelId, userId);
    const rows = await (this.prisma as any).pinnedMessage.findMany({
      where: { channelId },
      orderBy: { pinnedAt: 'desc' },
      include: { message: true },
    });
    const nonDeleted = rows
      .filter((r: any) => r.message && !r.message.isDeleted)
      .map((r: any) => ({ ...r.message, pinnedAt: r.pinnedAt, pinnedById: r.pinnedById }));
    return this.chatService.hydrateMessages(nonDeleted, userId);
  }

  /**
   * Pins a message in its channel (idempotent upsert) and broadcasts the pin state over WebSockets.
   */
  async pinMessage(userId: string, messageId: string) {
    const message = await (this.prisma as any).chatMessage.findUnique({
      where: { id: messageId },
    });
    if (!message || message.isDeleted) {
      throw new NotFoundException('Message not found.');
    }
    await this.chatService.assertChannelAccess(message.channelId, userId);

    const pin = await (this.prisma as any).pinnedMessage.upsert({
      where: {
        channelId_messageId: {
          channelId: message.channelId,
          messageId,
        },
      },
      create: {
        channelId: message.channelId,
        messageId,
        pinnedById: userId,
      },
      update: { pinnedById: userId },
    });

    this.chatGateway.emitToChannel?.(message.channelId, 'circle:pin:updated', {
      channelId: message.channelId,
      messageId,
      isPinned: true,
      pinnedById: userId,
    });

    return pin;
  }

  /**
   * Removes a message from its channel's pinned list and notifies channel subscribers.
   */
  async unpinMessage(userId: string, messageId: string) {
    const message = await (this.prisma as any).chatMessage.findUnique({
      where: { id: messageId },
      select: { id: true, channelId: true },
    });
    if (!message) {
      throw new NotFoundException('Message not found.');
    }
    await this.chatService.assertChannelAccess(message.channelId, userId);

    await (this.prisma as any).pinnedMessage.deleteMany({
      where: { channelId: message.channelId, messageId },
    });

    this.chatGateway.emitToChannel?.(message.channelId, 'circle:pin:updated', {
      channelId: message.channelId,
      messageId,
      isPinned: false,
      pinnedById: null,
    });

    return { unpinned: true, messageId };
  }

  /**
   * Lists all non-deleted messages bookmarked by `userId`, ordered most recently saved first.
   */
  async listSavedMessages(userId: string) {
    const rows = await (this.prisma as any).savedMessage.findMany({
      where: { userId },
      orderBy: { savedAt: 'desc' },
      include: { message: true },
    });
    const valid = rows.filter((r: any) => r.message && !r.message.isDeleted);
    const hydrated = await this.chatService.hydrateMessages(
      valid.map((r: any) => r.message),
      userId,
    );
    const byId = new Map<string, any>(hydrated.map((m) => [m.id, m]));
    return valid.map((row: any) => ({
      id: row.id,
      note: row.note ?? null,
      savedAt: row.savedAt,
      channelId: row.channelId,
      message: byId.get(row.messageId) ?? row.message,
    }));
  }

  /**
   * Bookmarks a message (with an optional personal note) into the caller's Saved Messages.
   */
  async saveMessage(userId: string, messageId: string, note?: string) {
    const message = await (this.prisma as any).chatMessage.findUnique({
      where: { id: messageId },
      select: { id: true, channelId: true, isDeleted: true },
    });
    if (!message || message.isDeleted) {
      throw new NotFoundException('Message not found.');
    }
    await this.chatService.assertChannelAccess(message.channelId, userId);

    return (this.prisma as any).savedMessage.upsert({
      where: { userId_messageId: { userId, messageId } },
      create: {
        userId,
        messageId,
        channelId: message.channelId,
        note: note?.trim() || null,
      },
      update: note !== undefined ? { note: note?.trim() || null } : {},
    });
  }

  /**
   * Removes a message from the caller's Saved Messages list.
   */
  async unsaveMessage(userId: string, messageId: string) {
    await (this.prisma as any).savedMessage.deleteMany({
      where: { userId, messageId },
    });
    return { removed: true, messageId };
  }

  /**
   * Forwards a message's content, attachments, and metadata into `targetChannelId`, verifying access to both channels.
   */
  async forwardMessage(userId: string, messageId: string, targetChannelId: string) {
    const source = await (this.prisma as any).chatMessage.findUnique({
      where: { id: messageId },
    });
    if (!source || source.isDeleted) {
      throw new NotFoundException('Source message unavailable to forward.');
    }

    // Security check: caller must belong to BOTH the source channel and the destination channel.
    await Promise.all([
      this.chatService.assertChannelAccess(source.channelId, userId),
      this.chatService.assertChannelAccess(targetChannelId, userId),
    ]);

    const user = (this.prisma as any).user?.findUnique
      ? await (this.prisma as any).user.findUnique({
          where: { id: userId },
          select: { fullName: true, email: true },
        })
      : null;

    const senderName =
      user?.fullName || user?.email?.split('@')[0] || 'Campus Peer';

    const forwarded = await this.chatService.createMessage({
      channelId: targetChannelId,
      senderId: userId,
      senderName,
      content: source.content,
      messageType: source.messageType ?? undefined,
      metadata: (source.metadata as Record<string, unknown> | null) ?? undefined,
      forwardedFromId: source.id,
      fileUrl: source.fileUrl ?? undefined,
      fileType: source.fileType ?? undefined,
      fileName: source.fileName ?? undefined,
      fileSize: source.fileSize ?? undefined,
    });

    this.chatGateway.emitToChannel?.(targetChannelId, 'newMessage', forwarded);
    return forwarded;
  }

  /**
   * Records a read receipt up to `messageId` and broadcasts `circle:read:updated` if the pointer moved forward.
   */
  async markMessageRead(userId: string, channelId: string, messageId: string) {
    const receipt = await this.chatService.recordReadReceipt(userId, channelId, messageId);
    if (receipt.recorded) {
      this.chatGateway.emitToChannel?.(channelId, 'circle:read:updated', receipt);
    }
    return receipt;
  }

  /**
   * Fetches the caller's saved unsent draft for `channelId`, if one exists.
   */
  async getDraft(userId: string, channelId: string) {
    await this.chatService.assertChannelAccess(channelId, userId);
    const repo = (this.prisma as any).messageDraft;
    if (!repo?.findUnique) return null;
    return repo.findUnique({
      where: { channelId_userId: { channelId, userId } },
    });
  }

  /**
   * Saves or updates an unsent message draft, or deletes the draft row when both content and replyToId are empty.
   */
  async upsertDraft(
    userId: string,
    channelId: string,
    content: string,
    replyToId?: string | null,
  ) {
    await this.chatService.assertChannelAccess(channelId, userId);
    const repo = (this.prisma as any).messageDraft;
    // Why: Delete the draft row on empty input instead of storing blank drafts in the database.
    if (!content.trim() && !replyToId) {
      await repo.deleteMany({ where: { channelId, userId } });
      return { cleared: true, channelId };
    }
    return repo.upsert({
      where: { channelId_userId: { channelId, userId } },
      create: {
        channelId,
        userId,
        content,
        replyToId: replyToId || null,
      },
      update: {
        content,
        replyToId: replyToId === undefined ? undefined : replyToId,
      },
    });
  }

  /**
   * Edits an existing message via `ChatService` (which enforces author/permission checks) and broadcasts `message_edited`.
   */
  async editMessage(
    user: { sub: string; email?: string; role?: string },
    messageId: string,
    content: string,
  ) {
    const result = await this.chatService.editMessage(messageId, content, {
      id: user.sub,
      sub: user.sub,
      email: user.email,
      role: user.role,
    });
    this.chatGateway?.server?.to(result.channelId).emit('message_edited', {
      messageId,
      channelId: result.channelId,
      content: result.message?.content ?? content.trim(),
      isEdited: true,
      editedAt: result.message?.editedAt ?? new Date().toISOString(),
      status: 'EDITED',
    });
    return result.message;
  }

  /**
   * Soft-deletes a message via `ChatService` (which enforces author/moderator checks) and broadcasts `message_deleted`.
   */
  async deleteMessage(
    user: { sub: string; email?: string; role?: string },
    messageId: string,
  ) {
    const result = await this.chatService.deleteMessage(
      messageId,
      {
        id: user.sub,
        sub: user.sub,
        email: user.email,
        role: user.role,
      },
      'SOFT',
    );
    this.chatGateway?.server?.to(result.channelId).emit('message_deleted', {
      messageId,
      channelId: result.channelId,
      isSoftDeleted: result.isSoftDeleted,
      newContent: result.isSoftDeleted ? (result.message as any)?.content : undefined,
    });
    return result;
  }

  /**
   * Lists shared file attachments from a single channel or across up to 120 accessible channels.
   */
  async listFiles(
    userId: string,
    channelId?: string,
    fileType?: string,
    limit = 60,
  ) {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    // Step 1: Scope the query to the requested channel (if given) or all non-archived accessible channels.
    let targetChannelIds: string[] = [];
    if (channelId?.trim()) {
      await this.chatService.assertChannelAccess(channelId.trim(), userId);
      targetChannelIds = [channelId.trim()];
    } else {
      const accessible = await (this.prisma as any).channel.findMany({
        where: {
          isArchived: false,
          OR: [
            { createdById: 'system' },
            { createdById: userId },
            { members: { some: { userId } } },
          ],
        },
        select: { id: true },
        take: 120,
      });
      targetChannelIds = accessible.map((c: { id: string }) => c.id);
    }

    if (targetChannelIds.length === 0) {
      return { files: [], total: 0 };
    }

    // Step 2: Query non-deleted messages with attachments, optionally filtered by normalized file type.
    const normalizedType = fileType?.trim().toUpperCase();
    const rows = await (this.prisma as any).chatMessage.findMany({
      where: {
        channelId: { in: targetChannelIds },
        isDeleted: false,
        fileUrl: { not: null },
        ...(normalizedType && normalizedType !== 'ALL'
          ? { fileType: normalizedType }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: safeLimit,
      include: {
        channel: {
          select: { id: true, name: true, isDirect: true, type: true },
        },
      },
    });

    const files = (rows || []).map((m: any) => ({
      id: m.id,
      messageId: m.id,
      channelId: m.channelId,
      channelName: m.channel?.isDirect ? 'Direct Message' : `#${m.channel?.name || 'channel'}`,
      fileUrl: m.fileUrl,
      fileName: m.fileName || m.content || 'Attachment',
      fileType: m.fileType || m.messageType || 'DOCUMENT',
      fileSize: m.fileSize ?? null,
      senderId: m.senderId,
      senderName: m.senderName,
      createdAt: m.createdAt,
    }));

    return { files, total: files.length };
  }

  /**
   * Searches non-deleted messages across accessible channels, preferring MongoDB `$text` search with a PostgreSQL fallback.
   */
  async searchMessages(
    userId: string,
    query?: string,
    channelId?: string,
    limit = 25,
  ) {
    const q = query?.trim();
    if (!q) {
      return { results: [], total: 0 };
    }

    // Step 1: Resolve which channels the caller is permitted to search.
    let targetChannelIds: string[] = [];
    if (channelId) {
      await this.chatService.assertChannelAccess(channelId, userId);
      targetChannelIds = [channelId];
    } else {
      const accessible = await (this.prisma as any).channel.findMany({
        where: {
          isArchived: false,
          OR: [
            { createdById: 'system' },
            { createdById: userId },
            { members: { some: { userId } } },
          ],
        },
        select: { id: true },
      });
      targetChannelIds = accessible.map((c: { id: string }) => c.id);
    }

    if (targetChannelIds.length === 0) {
      return { results: [], total: 0 };
    }

    const safeLimit = Math.min(Math.max(limit, 1), 50);

    // Fast path: MongoDB weighted $text index (O(log N) inverted index, relevance-ranked).
    // Automatically falls back to PostgreSQL when Mongo is unconfigured/unavailable or
    // returns empty (e.g., pre-backfill history).
    const searchStore = this.messageSearch as Partial<ChatMessageSearchStore> | undefined;
    if (searchStore && typeof searchStore.isEnabled === 'function' && searchStore.isEnabled()) {
      const mongoHits = await searchStore.search!(targetChannelIds, q, safeLimit);
      if (Array.isArray(mongoHits) && mongoHits.length > 0) {
        const hitChannelIds = Array.from(new Set(mongoHits.map((m) => m.channelId)));
        const channelMetaRows = (this.prisma as any).channel?.findMany
          ? await (this.prisma as any).channel.findMany({
              where: { id: { in: hitChannelIds } },
              select: { id: true, name: true, isDirect: true, type: true },
            })
          : [];
        const channelById = new Map<string, any>(
          (channelMetaRows || []).map((c: any) => [c.id, c]),
        );
        const results = mongoHits.map((doc) => ({
          id: doc._id,
          channelId: doc.channelId,
          senderId: doc.senderId,
          senderName: doc.senderName,
          content: doc.content,
          messageType: doc.messageType,
          fileName: doc.fileName ?? null,
          fileUrl: doc.fileUrl ?? null,
          isDeleted: false,
          isEdited: Boolean(doc.isEdited),
          createdAt: doc.createdAt,
          channel: channelById.get(doc.channelId) ?? { id: doc.channelId, name: 'channel', isDirect: false, type: 'TEXT' },
        }));
        return {
          results,
          total: results.length,
          engine: 'mongodb' as const,
        };
      }
    }

    // Step 3: PostgreSQL fallback using case-insensitive substring matching across content, filename, and sender.
    const results = await (this.prisma as any).chatMessage.findMany({
      where: {
        channelId: { in: targetChannelIds },
        isDeleted: false,
        OR: [
          { content: { contains: q, mode: 'insensitive' } },
          { fileName: { contains: q, mode: 'insensitive' } },
          { senderName: { contains: q, mode: 'insensitive' } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: safeLimit,
      include: {
        channel: {
          select: { id: true, name: true, isDirect: true, type: true },
        },
      },
    });

    return {
      results,
      total: results.length,
      engine: 'postgres' as const,
    };
  }

  /**
   * Searches active Circle users by name or username, filtering out self and blocked peers and merging live presence.
   */
  async searchUsers(viewerId: string, query?: string, limit = 20) {
    const q = query?.trim();
    const safeLimit = Math.min(Math.max(limit, 1), 50);

    // Step 1: Exclude the caller and any user involved in a bidirectional block with the caller.
    const blockedRows = (this.prisma as any).blockedUser?.findMany
      ? await (this.prisma as any).blockedUser.findMany({
          where: { OR: [{ blockerId: viewerId }, { blockedId: viewerId }] },
          select: { blockerId: true, blockedId: true },
        })
      : [];

    const excludedIds = [
      viewerId,
      ...blockedRows.map((b: { blockerId: string; blockedId: string }) =>
        b.blockerId === viewerId ? b.blockedId : b.blockerId,
      ),
    ];

    // Step 2: Query active matching user accounts.
    const users = await (this.prisma as any).user.findMany({
      where: {
        id: { notIn: excludedIds },
        status: 'ACTIVE',
        ...(q
          ? {
              OR: [
                { fullName: { contains: q, mode: 'insensitive' } },
                { username: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        fullName: true,
        username: true,
        avatarUrl: true,
        bio: true,
        branch: true,
        university: { select: { id: true, name: true, shortCode: true } },
      },
      orderBy: { fullName: 'asc' },
      take: safeLimit,
    });

    // Step 3: Batch-load persisted presence rows and overlay live WebSocket presence (masking INVISIBLE as OFFLINE).
    const userIds = users.map((u: { id: string }) => u.id);
    const presences =
      userIds.length > 0 && (this.prisma as any).userPresence?.findMany
        ? await (this.prisma as any).userPresence.findMany({
            where: { userId: { in: userIds } },
            select: { userId: true, status: true, customText: true, customEmoji: true },
          })
        : [];
    const presenceByUser = new Map<string, any>(presences.map((p: any) => [p.userId, p]));

    return users.map((u: any) => {
      const p = presenceByUser.get(u.id);
      const live = this.chatGateway.getLiveStatusForUser?.(u.id);
      const rawStatus = live?.status ?? p?.status ?? 'OFFLINE';
      const customText = live ? live.customText : (p?.customText ?? null);
      return {
        id: u.id,
        fullName: u.fullName,
        username: u.username ?? null,
        avatarUrl: u.avatarUrl ?? null,
        bio: u.bio ?? null,
        branch: u.branch ?? null,
        university: u.university ?? null,
        presenceStatus: rawStatus === 'INVISIBLE' ? 'OFFLINE' : rawStatus,
        customText: rawStatus === 'INVISIBLE' ? null : customText,
      };
    });
  }

  /**
   * Searches campus landmarks, coordinates/map links, and external geocoders for location sharing.
   */
  async searchLocations(query?: string, limit = 8) {
    return {
      results: await searchLocationsCatalog(query, limit),
    };
  }

  /**
   * Reverse-geocodes a validated `(lat, lng)` pair into a readable label and street address.
   */
  async reverseLocation(lat: number, lng: number) {
    if (!isValidCoordinatePair(lat, lng)) {
      throw new BadRequestException('Invalid latitude or longitude coordinates.');
    }
    return reverseGeocodeLocation(lat, lng);
  }

  /**
   * Estimates approximate city-level coordinates from a client IP address when browser GPS is unavailable.
   */
  async detectMyLocationByIp(rawIp?: string | null) {
    const resolved = await detectLocationByIp(rawIp);
    return {
      detected: Boolean(resolved),
      location: resolved,
    };
  }

  /**
   * Sends a validated LOCATION message (current GPS or any searched/pinned place)
   * directly to one or more conversations and/or peer users (auto-opening DMs).
   */
  async sendLocationShare(userId: string, dto: SendLocationShareDto) {
    if (!isValidCoordinatePair(dto.lat, dto.lng)) {
      throw new BadRequestException('Valid latitude (-90..90) and longitude (-180..180) are required.');
    }

    // Step 1: Merge and deduplicate explicit destination channel IDs and DM recipient user IDs.
    const explicitChannels = Array.from(
      new Set(
        [dto.channelId, ...(dto.channelIds ?? [])]
          .map((id) => id?.trim())
          .filter((id): id is string => Boolean(id)),
      ),
    );
    const targetUsers = Array.from(
      new Set(
        [dto.targetUserId, ...(dto.recipientUserIds ?? [])]
          .map((id) => id?.trim())
          .filter((id): id is string => Boolean(id && id !== userId)),
      ),
    );

    if (explicitChannels.length === 0 && targetUsers.length === 0) {
      throw new BadRequestException(
        'Provide at least one destination channelId or recipient userId.',
      );
    }

    // Step 2: Normalize the location metadata and open/resolve DM channels for each target user.
    const metadata = normalizeLocationMetadata({
      label: dto.label,
      address: dto.address,
      lat: dto.lat,
      lng: dto.lng,
      isLive: dto.isLive,
      accuracyMeters: dto.accuracyMeters,
      source: dto.source,
    });

    const destinationChannelIds = new Set<string>(explicitChannels);
    for (const targetId of targetUsers) {
      const dmChannel = await this.chatService.startDirectChat(userId, {
        targetUserId: targetId,
      });
      if (dmChannel?.id) {
        destinationChannelIds.add(String(dmChannel.id));
      }
    }

    // Step 3: Deliver the `LOCATION` message to every destination channel; only attach replyToId to the primary channel.
    const deliveries = [];
    for (const destChannelId of destinationChannelIds) {
      const message = await this.sendMessage(userId, destChannelId, {
        content: metadata.label,
        messageType: 'LOCATION',
        metadata: metadata as unknown as Record<string, unknown>,
        replyToId:
          destChannelId === dto.channelId ? dto.replyToId : undefined,
      });
      deliveries.push({
        channelId: destChannelId,
        message,
      });
    }

    return {
      sentCount: deliveries.length,
      location: metadata,
      deliveries,
    };
  }
}
