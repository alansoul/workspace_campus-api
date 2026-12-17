/**
 * @file circle-communities.service.ts
 * @description Implements Circle community workspaces: onboarding, channels, role hierarchy & channel overrides, invite links, moderation, unread counts, threads, and forum posts.
 * @architecture Called by `CircleCommunitiesController`; reads and writes community/channel/thread/forum models in `PrismaService`, resolves effective permissions via `circle-permissions.ts`, validates channel membership with `ChatService`, and broadcasts updates through `ChatGateway`.
 */

import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import type { AuthenticatedUser } from '../iam/guards/jwt-auth.guard.js';
import { ChatGateway } from '../chat/chat.gateway.js';
import { ChatService } from '../chat/chat.service.js';
import {
  type CirclePermission,
  DEFAULT_ADMIN_PERMISSIONS,
  DEFAULT_EVERYONE_PERMISSIONS,
  DEFAULT_MODERATOR_PERMISSIONS,
  normalizePermissionList,
  parsePermissionJson,
  resolveChannelPermissions,
} from './circle-permissions.js';
import type {
  AssignMemberRolesDto,
  CreateCategoryDto,
  CreateCommunityChannelDto,
  CreateCommunityDto,
  CreateCommunityInviteDto,
  CreateCommunityRoleDto,
  CreateForumPostDto,
  CreateThreadDto,
  ModerateCommunityMemberDto,
  MuteCommunityMemberDto,
  SendThreadMessageDto,
  UpdateChannelSettingsDto,
  UpdateCommunityRoleDto,
  UpdateForumPostDto,
  UpdateThreadDto,
  UpsertChannelOverrideDto,
} from './dto/circle.dto.js';

/**
 * Orchestrates Circle community management, role-based access control, moderation, threads, and forums.
 */
@Injectable()
export class CircleCommunitiesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatService: ChatService,
    private readonly chatGateway: ChatGateway,
  ) {}

  /** Generates a URL-friendly community slug with a random 6-character hex suffix to prevent collisions. */
  private buildSlug(name: string): string {
    const base = name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    const suffix = randomBytes(3).toString('hex');
    return `${base || 'space'}-${suffix}`;
  }

  /** Generates an 8-character uppercase alphanumeric invite code. */
  private generateInviteCode(): string {
    return randomBytes(5).toString('base64url').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toUpperCase();
  }

  /** Looks up a friendly display name for a user (`fullName`, email local-part, or `'Campus Peer'`). */
  private async resolveUserDisplayName(userId: string): Promise<string> {
    const userRepo = (this.prisma as any).user;
    if (!userRepo?.findUnique) return 'Campus Peer';
    const user = await userRepo.findUnique({
      where: { id: userId },
      select: { fullName: true, email: true },
    });
    return user?.fullName || user?.email?.split('@')[0] || 'Campus Peer';
  }

  /**
   * Verifies that a community exists, the user is an unbanned member (or owner), and their roles grant `requiredPermission`.
   */
  private async assertCommunityPermission(
    communityId: string,
    userId: string,
    requiredPermission: CirclePermission,
  ) {
    const communityRepo = (this.prisma as any).community;
    const memberRepo = (this.prisma as any).communityMember;
    const roleRepo = (this.prisma as any).communityRole;
    const banRepo = (this.prisma as any).communityBan;

    const community = await communityRepo.findUnique({
      where: { id: communityId },
    });
    if (!community || community.isArchived) {
      throw new NotFoundException('Community not found.');
    }

    // Step 1: Load membership, any ban record, and community roles in parallel.
    const [member, ban, allRoles] = await Promise.all([
      memberRepo.findUnique({
        where: { communityId_userId: { communityId, userId } },
        include: { roleAssignments: true },
      }),
      banRepo?.findUnique
        ? banRepo.findUnique({
            where: { communityId_userId: { communityId, userId } },
          })
        : null,
      roleRepo.findMany({
        where: { communityId },
        orderBy: { position: 'desc' },
      }),
    ]);

    // Step 2: Block actively banned users and non-members (except the owner).
    const now = new Date();
    const isBanned = Boolean(ban && (!ban.expiresAt || new Date(ban.expiresAt) > now));
    if (isBanned) {
      throw new ForbiddenException('You are banned from this community.');
    }

    if (!member && community.ownerId !== userId) {
      throw new ForbiddenException('You must join this community first.');
    }

    // Step 3: Resolve community-wide role permissions and enforce the required flag.
    const assignedRoleIds = Array.isArray(member?.roleAssignments)
      ? member.roleAssignments.map((r: { roleId: string }) => r.roleId)
      : [];

    const resolution = resolveChannelPermissions({
      userId,
      communityOwnerId: community.ownerId,
      isBanned: false,
      allRoles,
      assignedRoleIds,
      overrides: [],
    });

    if (
      !resolution.isOwner &&
      !resolution.isAdmin &&
      !resolution.permissions.includes(requiredPermission)
    ) {
      throw new ForbiddenException(
        `Missing required community permission: ${requiredPermission}.`,
      );
    }

    return { community, member, allRoles, resolution };
  }

  /**
   * Estimates unread message counts (capped at 99 per channel) by comparing recent top-level messages against each channel's latest read receipt.
   */
  private async computeChannelUnreadCounts(
    userId: string,
    channelIds: string[],
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (!channelIds.length) return counts;

    const receiptRepo = (this.prisma as any).messageReadReceipt;
    const msgRepo = (this.prisma as any).chatMessage;
    if (!msgRepo?.findMany) return counts;

    // Step 1: Find the most recent read receipt timestamp per channel for this user.
    const latestReadByChannel = new Map<string, number>();
    if (receiptRepo?.findMany) {
      const receipts = await receiptRepo.findMany({
        where: { userId, channelId: { in: channelIds } },
        orderBy: { readAt: 'desc' },
        select: { channelId: true, readAt: true },
      });
      for (const r of receipts || []) {
        if (!latestReadByChannel.has(r.channelId) && r.readAt) {
          latestReadByChannel.set(r.channelId, new Date(r.readAt).getTime());
        }
      }
    }

    // Step 2: Count top-level messages from other senders created after that channel's last read time.
    const recentMessages = await msgRepo.findMany({
      where: {
        channelId: { in: channelIds },
        threadId: null,
        isDeleted: false,
        senderId: { not: userId },
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
      select: { channelId: true, createdAt: true },
    });

    for (const msg of recentMessages || []) {
      const readMs = latestReadByChannel.get(msg.channelId) ?? 0;
      const createdMs = msg.createdAt ? new Date(msg.createdAt).getTime() : 0;
      if (createdMs > readMs) {
        const next = (counts.get(msg.channelId) ?? 0) + 1;
        counts.set(msg.channelId, Math.min(next, 99));
      }
    }
    return counts;
  }

  /**
   * Counts currently connected (`leftAt: null`) call participants per channel for voice/stage presence badges.
   */
  private async computeActiveVoiceParticipants(
    channelIds: string[],
  ): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    const sessionRepo = (this.prisma as any).callSession;
    if (!channelIds.length || !sessionRepo?.findMany) return counts;

    const activeSessions = await sessionRepo.findMany({
      where: {
        channelId: { in: channelIds },
        status: 'ACTIVE',
      },
      include: {
        participants: {
          where: { leftAt: null },
          select: { userId: true },
        },
      },
    });

    for (const session of activeSessions || []) {
      const activeCount = Array.isArray(session.participants)
        ? session.participants.length
        : 0;
      if (activeCount > 0) {
        counts.set(
          session.channelId,
          (counts.get(session.channelId) ?? 0) + activeCount,
        );
      }
    }
    return counts;
  }

  /**
   * Lists communities visible to the user (joined, owned, `PUBLIC`, or same-campus `CAMPUS_ONLY`) with unread badge totals.
   */
  async listCommunities(user: AuthenticatedUser) {
    const communityRepo = (this.prisma as any).community;
    if (!communityRepo?.findMany) return [];

    // Step 1: Query all non-archived communities matching membership or visibility rules.
    const rows = await communityRepo.findMany({
      where: {
        isArchived: false,
        OR: [
          { members: { some: { userId: user.sub } } },
          { ownerId: user.sub },
          { visibility: 'PUBLIC' },
          ...(user.universityId
            ? [{ visibility: 'CAMPUS_ONLY', universityId: user.universityId }]
            : []),
        ],
      },
      include: {
        members: { where: { userId: user.sub } },
        channels: {
          where: { isArchived: false },
          select: { id: true },
        },
        _count: { select: { members: true, channels: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    // Step 2: Compute unread counts only for communities the user actually belongs to.
    const memberChannelIds = rows
      .filter(
        (c: any) =>
          c.ownerId === user.sub ||
          (Array.isArray(c.members) && c.members.length > 0),
      )
      .flatMap((c: any) =>
        Array.isArray(c.channels) ? c.channels.map((ch: { id: string }) => ch.id) : [],
      );

    const unreadByChannel = await this.computeChannelUnreadCounts(
      user.sub,
      memberChannelIds,
    );

    return rows.map((c: any) => {
      const isMember =
        c.ownerId === user.sub ||
        (Array.isArray(c.members) && c.members.length > 0);
      const unreadCount =
        isMember && Array.isArray(c.channels)
          ? c.channels.reduce(
              (sum: number, ch: { id: string }) =>
                sum + (unreadByChannel.get(ch.id) ?? 0),
              0,
            )
          : 0;

      return {
        id: c.id,
        name: c.name,
        slug: c.slug,
        description: c.description,
        iconUrl: c.iconUrl ?? null,
        visibility: c.visibility,
        universityId: c.universityId ?? null,
        ownerId: c.ownerId,
        isMember,
        memberCount: c._count?.members ?? 0,
        channelCount: c._count?.channels ?? 0,
        unreadCount: Math.min(unreadCount, 99),
        createdAt: c.createdAt,
      };
    });
  }

  /**
   * Creates a community space, seeds Admin/Moderator/@everyone roles, creates starter categories/channels, and enrolls the creator.
   */
  async createCommunity(user: AuthenticatedUser, dto: CreateCommunityDto) {
    const communityRepo = (this.prisma as any).community;
    const roleRepo = (this.prisma as any).communityRole;
    const categoryRepo = (this.prisma as any).communityCategory;
    const channelRepo = (this.prisma as any).channel;
    const memberRepo = (this.prisma as any).communityMember;

    const visibility = dto.visibility ?? 'CAMPUS_ONLY';
    const community = await communityRepo.create({
      data: {
        name: dto.name.trim(),
        slug: this.buildSlug(dto.name),
        description: dto.description?.trim() || null,
        iconUrl: dto.iconUrl?.trim() || null,
        visibility,
        universityId: visibility === 'CAMPUS_ONLY' ? (user.universityId ?? null) : null,
        ownerId: user.sub,
      },
    });

    // Seed default hierarchical roles
    const [adminRole, , everyoneRole] = await Promise.all([
      roleRepo.create({
        data: {
          communityId: community.id,
          name: 'Admin',
          color: '#7C3AED',
          position: 100,
          permissionsJson: JSON.stringify(DEFAULT_ADMIN_PERMISSIONS),
          isDefault: false,
        },
      }),
      roleRepo.create({
        data: {
          communityId: community.id,
          name: 'Moderator',
          color: '#059669',
          position: 50,
          permissionsJson: JSON.stringify(DEFAULT_MODERATOR_PERMISSIONS),
          isDefault: false,
        },
      }),
      roleRepo.create({
        data: {
          communityId: community.id,
          name: '@everyone',
          color: '#64748B',
          position: 0,
          permissionsJson: JSON.stringify(DEFAULT_EVERYONE_PERMISSIONS),
          isDefault: true,
        },
      }),
    ]);

    // Seed default category folders and starter channels (#welcome, #general, #discussions, #voice-lounge)
    const [generalCat, collabCat] = await Promise.all([
      categoryRepo.create({
        data: { communityId: community.id, name: 'General', position: 0 },
      }),
      categoryRepo.create({
        data: { communityId: community.id, name: 'Collaboration', position: 1 },
      }),
    ]);

    await Promise.all([
      channelRepo.create({
        data: {
          name: 'welcome',
          topic: 'Community rules & important updates',
          type: 'ANNOUNCEMENT',
          communityId: community.id,
          categoryId: generalCat.id,
          position: 0,
          createdById: user.sub,
        },
      }),
      channelRepo.create({
        data: {
          name: 'general',
          topic: 'Main hangout & team discussion',
          type: 'TEXT',
          communityId: community.id,
          categoryId: generalCat.id,
          position: 1,
          createdById: user.sub,
        },
      }),
      channelRepo.create({
        data: {
          name: 'discussions',
          topic: 'Structured Q&A topics and ideas',
          type: 'FORUM',
          communityId: community.id,
          categoryId: collabCat.id,
          position: 0,
          createdById: user.sub,
        },
      }),
      channelRepo.create({
        data: {
          name: 'voice-lounge',
          topic: 'Drop-in audio & video lounge',
          type: 'VOICE',
          communityId: community.id,
          categoryId: collabCat.id,
          position: 1,
          createdById: user.sub,
        },
      }),
    ]);

    // Enroll the community creator as a member holding both Admin and @everyone roles
    await memberRepo.create({
      data: {
        communityId: community.id,
        userId: user.sub,
        roleAssignments: {
          create: [{ roleId: adminRole.id }, { roleId: everyoneRole.id }],
        },
      },
    });

    return this.getCommunityDetail(user, community.id);
  }

  /**
   * Returns a community's categories, roles, permission-filtered channels (with unread/voice counts), and hydrated member directory.
   */
  async getCommunityDetail(user: AuthenticatedUser, communityId: string) {
    const communityRepo = (this.prisma as any).community;
    const community = await communityRepo.findUnique({
      where: { id: communityId },
      include: {
        categories: { orderBy: { position: 'asc' } },
        roles: { orderBy: { position: 'desc' } },
        channels: {
          where: { isArchived: false },
          include: { roleOverrides: true },
          orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        },
        members: {
          include: { roleAssignments: true },
          orderBy: { joinedAt: 'asc' },
        },
        bans: true,
      },
    });

    if (!community || community.isArchived) {
      throw new NotFoundException('Community not found.');
    }

    // Step 1: Reject actively banned users and enforce PRIVATE / CAMPUS_ONLY visibility rules for non-members.
    const now = new Date();
    const myBan = (community.bans || []).find(
      (b: any) =>
        b.userId === user.sub && (!b.expiresAt || new Date(b.expiresAt) > now),
    );
    if (myBan) {
      throw new ForbiddenException('You are banned from this community.');
    }

    const myMember = (community.members || []).find(
      (m: any) => m.userId === user.sub,
    );
    const isMember = Boolean(myMember) || community.ownerId === user.sub;

    if (community.visibility === 'PRIVATE' && !isMember) {
      throw new ForbiddenException('This space is invite-only.');
    }
    if (
      community.visibility === 'CAMPUS_ONLY' &&
      !isMember &&
      community.universityId &&
      community.universityId !== user.universityId
    ) {
      throw new ForbiddenException('This community is restricted to verified campus members.');
    }

    const allRoles = (community.roles || []).map((r: any) => ({
      ...r,
      permissions: parsePermissionJson(r.permissionsJson),
    }));

    const assignedRoleIds: string[] = Array.isArray(myMember?.roleAssignments)
      ? myMember.roleAssignments.map((a: { roleId: string }) => a.roleId)
      : [];

    const isMuted = Boolean(
      myMember?.mutedUntil && new Date(myMember.mutedUntil) > now,
    );

    const communityResolution = isMember
      ? resolveChannelPermissions({
          userId: user.sub,
          communityOwnerId: community.ownerId,
          isMuted,
          allRoles,
          assignedRoleIds,
          overrides: [],
        })
      : null;

    // Filter channels dynamically by conflict resolution permissions
    const visibleChannels = (community.channels || [])
      .map((ch: any) => {
        if (!isMember) {
          return ch.isPrivate ? null : { ...ch, effectivePermissions: null };
        }
        const resolved = resolveChannelPermissions({
          userId: user.sub,
          communityOwnerId: community.ownerId,
          isMuted,
          allRoles,
          assignedRoleIds,
          overrides: ch.roleOverrides || [],
          channelType: ch.type,
          isChannelLocked: Boolean(ch.isLocked),
        });
        if (!resolved.canView) return null;
        return {
          id: ch.id,
          name: ch.name,
          description: ch.description,
          topic: ch.topic,
          type: ch.type,
          isPrivate: ch.isPrivate,
          isLocked: ch.isLocked,
          slowModeSeconds: ch.slowModeSeconds,
          position: ch.position,
          communityId: ch.communityId,
          categoryId: ch.categoryId,
          effectivePermissions: resolved,
          roleOverrides: (ch.roleOverrides || []).map((ov: any) => ({
            id: ov.id,
            roleId: ov.roleId,
            allow: parsePermissionJson(ov.allowJson),
            deny: parsePermissionJson(ov.denyJson),
          })),
        };
      })
      .filter(Boolean);

    const visibleChannelIds = visibleChannels.map((ch: any) => ch.id);
    const [unreadByChannel, voiceCountByChannel] = await Promise.all([
      isMember
        ? this.computeChannelUnreadCounts(user.sub, visibleChannelIds)
        : Promise.resolve(new Map<string, number>()),
      this.computeActiveVoiceParticipants(visibleChannelIds),
    ]);

    const enrichedChannels = visibleChannels.map((ch: any) => ({
      ...ch,
      unreadCount: unreadByChannel.get(ch.id) ?? 0,
      activeVoiceCount: voiceCountByChannel.get(ch.id) ?? 0,
    }));

    // Hydrate member user names cleanly
    const memberIds = (community.members || []).map((m: any) => m.userId);
    const users =
      memberIds.length > 0 && (this.prisma as any).user?.findMany
        ? await (this.prisma as any).user.findMany({
            where: { id: { in: memberIds } },
            select: { id: true, fullName: true, username: true, avatarUrl: true },
          })
        : [];
    const userById = new Map<string, any>(users.map((u: any) => [u.id, u]));
    const roleById = new Map<string, any>(allRoles.map((r: any) => [r.id, r]));

    const members = (community.members || []).map((m: any) => {
      const u = userById.get(m.userId);
      const memberRoleIds: string[] = Array.isArray(m.roleAssignments)
        ? m.roleAssignments.map((r: { roleId: string }) => r.roleId)
        : [];
      const assignedBadges = memberRoleIds
        .map((rid) => roleById.get(rid))
        .filter((r) => r && !r.isDefault)
        .sort((a, b) => (b.position ?? 0) - (a.position ?? 0))
        .map((r) => ({
          id: r.id,
          name: r.name,
          color: r.color || '#64748B',
          position: r.position ?? 0,
        }));

      const primaryRole =
        m.userId === community.ownerId
          ? {
              id: 'owner',
              name: 'Owner',
              color: '#D97706',
              position: 999,
            }
          : assignedBadges[0] || null;

      return {
        id: m.id,
        userId: m.userId,
        nickname: m.nickname,
        mutedUntil: m.mutedUntil,
        joinedAt: m.joinedAt,
        fullName: u?.fullName || (u?.username ? `@${u.username}` : 'Member'),
        displayName: m.nickname || u?.fullName || (u?.username ? `@${u.username}` : 'Member'),
        username: u?.username || '',
        avatarUrl: u?.avatarUrl || null,
        roleIds: memberRoleIds,
        primaryRole,
        roleBadges: assignedBadges,
      };
    });

    const totalUnreadCount = Math.min(
      enrichedChannels.reduce(
        (sum: number, ch: { unreadCount?: number }) => sum + (ch.unreadCount ?? 0),
        0,
      ),
      99,
    );

    return {
      id: community.id,
      name: community.name,
      slug: community.slug,
      description: community.description,
      iconUrl: community.iconUrl,
      visibility: community.visibility,
      universityId: community.universityId,
      ownerId: community.ownerId,
      isMember,
      memberCount: members.length,
      channelCount: enrichedChannels.length,
      unreadCount: totalUnreadCount,
      myPermissions: communityResolution,
      categories: community.categories || [],
      roles: allRoles,
      channels: enrichedChannels,
      members,
    };
  }

  /**
   * Marks every active channel in a community as read by upserting a receipt on each channel's latest top-level message.
   */
  async markCommunityRead(userId: string, communityId: string) {
    const channelRepo = (this.prisma as any).channel;
    const msgRepo = (this.prisma as any).chatMessage;
    const receiptRepo = (this.prisma as any).messageReadReceipt;
    if (!channelRepo?.findMany || !msgRepo?.findFirst || !receiptRepo?.upsert) {
      return { markedChannels: 0 };
    }

    const channels = await channelRepo.findMany({
      where: { communityId, isArchived: false },
      select: { id: true },
    });
    const now = new Date();
    let markedChannels = 0;

    for (const ch of channels || []) {
      const latest = await msgRepo.findFirst({
        where: { channelId: ch.id, threadId: null, isDeleted: false },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      if (!latest?.id) continue;
      await receiptRepo.upsert({
        where: { messageId_userId: { messageId: latest.id, userId } },
        create: { channelId: ch.id, messageId: latest.id, userId, readAt: now },
        update: { readAt: now },
      });
      markedChannels += 1;
    }

    return { markedChannels, readAt: now };
  }

  /**
   * Enrolls the user into a `PUBLIC` or same-university `CAMPUS_ONLY` community if they are not banned.
   */
  async joinCommunity(user: AuthenticatedUser, communityId: string) {
    const communityRepo = (this.prisma as any).community;
    const memberRepo = (this.prisma as any).communityMember;
    const roleRepo = (this.prisma as any).communityRole;
    const banRepo = (this.prisma as any).communityBan;

    const community = await communityRepo.findUnique({
      where: { id: communityId },
    });
    if (!community || community.isArchived) {
      throw new NotFoundException('Community not found.');
    }

    // Check whether the user is actively banned before allowing direct join.
    const ban = banRepo?.findUnique
      ? await banRepo.findUnique({
          where: { communityId_userId: { communityId, userId: user.sub } },
        })
      : null;
    if (ban && (!ban.expiresAt || new Date(ban.expiresAt) > new Date())) {
      throw new ForbiddenException('You are banned from joining this community.');
    }

    if (community.visibility === 'PRIVATE') {
      throw new ForbiddenException('Private spaces require a valid invite link or code.');
    }
    if (
      community.visibility === 'CAMPUS_ONLY' &&
      community.universityId &&
      community.universityId !== user.universityId
    ) {
      throw new ForbiddenException('Only verified members of this campus can join directly.');
    }

    return this.upsertCommunityMembership(communityId, user.sub, roleRepo, memberRepo);
  }

  /**
   * Validates an invite code (not revoked, expired, or exhausted), increments its usage count, joins the community, and returns community details.
   */
  async joinByInviteCode(user: AuthenticatedUser, rawCode: string) {
    // Step 1: Normalize the invite code and verify it is active, unexpired, and under maxUses.
    const code = rawCode.trim().toUpperCase();
    const inviteRepo = (this.prisma as any).communityInvite;
    const banRepo = (this.prisma as any).communityBan;
    const roleRepo = (this.prisma as any).communityRole;
    const memberRepo = (this.prisma as any).communityMember;

    const invite = await inviteRepo.findUnique({
      where: { code },
      include: { community: true },
    });
    if (!invite || invite.isRevoked || !invite.community || invite.community.isArchived) {
      throw new NotFoundException('Invite code is invalid or revoked.');
    }
    if (invite.expiresAt && new Date(invite.expiresAt) <= new Date()) {
      throw new BadRequestException('This invite has expired.');
    }
    if (invite.maxUses && invite.useCount >= invite.maxUses) {
      throw new BadRequestException('This invite has reached its maximum uses.');
    }

    // Step 2: Enforce ban checks, record the invite redemption, and create the membership row.
    const ban = banRepo?.findUnique
      ? await banRepo.findUnique({
          where: {
            communityId_userId: { communityId: invite.communityId, userId: user.sub },
          },
        })
      : null;
    if (ban && (!ban.expiresAt || new Date(ban.expiresAt) > new Date())) {
      throw new ForbiddenException('You are banned from this community.');
    }

    await inviteRepo.update({
      where: { id: invite.id },
      data: { useCount: { increment: 1 } },
    });

    await this.upsertCommunityMembership(
      invite.communityId,
      user.sub,
      roleRepo,
      memberRepo,
    );
    return this.getCommunityDetail(user, invite.communityId);
  }

  /**
   * Idempotently adds a user to a community with its default `@everyone` role and broadcasts a `MEMBER_JOINED` event.
   */
  private async upsertCommunityMembership(
    communityId: string,
    userId: string,
    roleRepo: any,
    memberRepo: any,
  ) {
    const existing = await memberRepo.findUnique({
      where: { communityId_userId: { communityId, userId } },
    });
    if (existing) {
      return existing;
    }

    const defaultRole = roleRepo?.findFirst
      ? await roleRepo.findFirst({
          where: { communityId, isDefault: true },
        })
      : null;

    const created = await memberRepo.create({
      data: {
        communityId,
        userId,
        ...(defaultRole
          ? { roleAssignments: { create: { roleId: defaultRole.id } } }
          : {}),
      },
    });
    this.chatGateway.emitToChannel?.(communityId, 'circle:community:updated', {
      communityId,
      type: 'MEMBER_JOINED',
      userId,
    });
    return created;
  }

  /**
   * Removes a user from a community (blocked if the user is the community owner).
   */
  async leaveCommunity(userId: string, communityId: string) {
    const community = await (this.prisma as any).community.findUnique({
      where: { id: communityId },
    });
    if (!community) {
      throw new NotFoundException('Community not found.');
    }
    if (community.ownerId === userId) {
      throw new BadRequestException('Community owner cannot leave without transferring ownership.');
    }
    await (this.prisma as any).communityMember.deleteMany({
      where: { communityId, userId },
    });
    return { left: true, communityId };
  }

  /**
   * Adds a new channel category folder to a community (requires `MANAGE_CHANNELS`).
   */
  async createCategory(userId: string, communityId: string, dto: CreateCategoryDto) {
    await this.assertCommunityPermission(communityId, userId, 'MANAGE_CHANNELS');
    return (this.prisma as any).communityCategory.create({
      data: {
        communityId,
        name: dto.name.trim(),
        position: dto.position ?? 0,
      },
    });
  }

  /**
   * Creates a uniquely named channel inside a community and broadcasts `CHANNEL_CREATED` (requires `MANAGE_CHANNELS`).
   */
  async createCommunityChannel(
    userId: string,
    communityId: string,
    dto: CreateCommunityChannelDto,
  ) {
    await this.assertCommunityPermission(communityId, userId, 'MANAGE_CHANNELS');
    const cleanSlug = dto.name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '');

    if (!cleanSlug) {
      throw new BadRequestException('Channel name is required.');
    }

    const existing = await (this.prisma as any).channel.findFirst({
      where: { communityId, name: cleanSlug },
    });
    if (existing) {
      throw new BadRequestException(`Channel #${cleanSlug} already exists in this community.`);
    }

    const created = await (this.prisma as any).channel.create({
      data: {
        communityId,
        categoryId: dto.categoryId || null,
        name: cleanSlug,
        description: dto.description?.trim() || null,
        topic: dto.topic?.trim() || null,
        type: dto.type ?? 'TEXT',
        isPrivate: Boolean(dto.isPrivate),
        slowModeSeconds: dto.slowModeSeconds ?? 0,
        createdById: userId,
      },
    });

    this.chatGateway.emitToChannel?.(communityId, 'circle:community:updated', {
      communityId,
      type: 'CHANNEL_CREATED',
      channelId: created.id,
    });
    return created;
  }

  /**
   * Updates settings (name, topic, type, privacy, lock, slow mode) on a community or standalone channel.
   */
  async updateChannelSettings(
    userId: string,
    channelId: string,
    dto: UpdateChannelSettingsDto,
  ) {
    const channel = await (this.prisma as any).channel.findUnique({
      where: { id: channelId },
    });
    if (!channel) {
      throw new NotFoundException('Channel not found.');
    }

    if (channel.communityId) {
      await this.assertCommunityPermission(channel.communityId, userId, 'MANAGE_CHANNELS');
    } else if (channel.createdById !== userId) {
      throw new ForbiddenException('Only channel creator can modify settings.');
    }

    return (this.prisma as any).channel.update({
      where: { id: channelId },
      data: {
        ...(dto.name ? { name: dto.name.toLowerCase().trim().replace(/\s+/g, '-') } : {}),
        ...(dto.topic !== undefined ? { topic: dto.topic.trim() || null } : {}),
        ...(dto.type ? { type: dto.type } : {}),
        ...(dto.isPrivate !== undefined ? { isPrivate: dto.isPrivate } : {}),
        ...(dto.isLocked !== undefined ? { isLocked: dto.isLocked } : {}),
        ...(dto.slowModeSeconds !== undefined ? { slowModeSeconds: dto.slowModeSeconds } : {}),
      },
    });
  }

  /**
   * Creates a custom role inside a community with normalized permission flags (requires `MANAGE_ROLES`).
   */
  async createRole(userId: string, communityId: string, dto: CreateCommunityRoleDto) {
    await this.assertCommunityPermission(communityId, userId, 'MANAGE_ROLES');
    const perms = normalizePermissionList(dto.permissions);
    const created = await (this.prisma as any).communityRole.create({
      data: {
        communityId,
        name: dto.name.trim(),
        color: dto.color?.trim() || '#4F46E5',
        position: dto.position ?? 10,
        permissionsJson: JSON.stringify(perms),
        isDefault: false,
      },
    });
    return { ...created, permissions: perms };
  }

  /**
   * Updates a role's color, permissions, or name (the default `@everyone` role cannot be renamed).
   */
  async updateRole(
    userId: string,
    communityId: string,
    roleId: string,
    dto: UpdateCommunityRoleDto,
  ) {
    await this.assertCommunityPermission(communityId, userId, 'MANAGE_ROLES');
    const role = await (this.prisma as any).communityRole.findUnique({
      where: { id: roleId },
    });
    if (!role || role.communityId !== communityId) {
      throw new NotFoundException('Role not found in this community.');
    }

    const perms =
      dto.permissions !== undefined
        ? normalizePermissionList(dto.permissions)
        : undefined;

    const updated = await (this.prisma as any).communityRole.update({
      where: { id: roleId },
      data: {
        ...(dto.name && !role.isDefault ? { name: dto.name.trim() } : {}),
        ...(dto.color ? { color: dto.color.trim() } : {}),
        ...(perms !== undefined ? { permissionsJson: JSON.stringify(perms) } : {}),
      },
    });
    return {
      ...updated,
      permissions: perms ?? parsePermissionJson(updated.permissionsJson),
    };
  }

  /**
   * Replaces a member's assigned role list after filtering IDs to roles belonging to the same community.
   */
  async assignMemberRoles(
    userId: string,
    communityId: string,
    targetUserId: string,
    dto: AssignMemberRolesDto,
  ) {
    await this.assertCommunityPermission(communityId, userId, 'MANAGE_ROLES');
    const memberRepo = (this.prisma as any).communityMember;
    const roleRepo = (this.prisma as any).communityRole;
    const assignRepo = (this.prisma as any).communityMemberRole;

    const member = await memberRepo.findUnique({
      where: { communityId_userId: { communityId, userId: targetUserId } },
    });
    if (!member) {
      throw new NotFoundException('Target user is not a member of this community.');
    }

    const validRoles = await roleRepo.findMany({
      where: { communityId, id: { in: dto.roleIds } },
      select: { id: true },
    });
    const validIds = Array.from(new Set(validRoles.map((r: { id: string }) => r.id)));

    await assignRepo.deleteMany({ where: { memberId: member.id } });
    for (const rid of validIds) {
      await assignRepo.create({
        data: { memberId: member.id, roleId: rid },
      });
    }

    return { memberId: member.id, targetUserId, roleIds: validIds };
  }

  /**
   * Upserts a role-specific allow/deny permission override on a community channel (requires `MANAGE_ROLES`).
   */
  async upsertChannelOverride(
    userId: string,
    channelId: string,
    roleId: string,
    dto: UpsertChannelOverrideDto,
  ) {
    const channel = await (this.prisma as any).channel.findUnique({
      where: { id: channelId },
    });
    if (!channel || !channel.communityId) {
      throw new NotFoundException('Community channel not found.');
    }

    await this.assertCommunityPermission(channel.communityId, userId, 'MANAGE_ROLES');

    const role = await (this.prisma as any).communityRole.findUnique({
      where: { id: roleId },
    });
    if (!role || role.communityId !== channel.communityId) {
      throw new NotFoundException('Role does not belong to this community.');
    }

    const allow = normalizePermissionList(dto.allow);
    const deny = normalizePermissionList(dto.deny);

    const saved = await (this.prisma as any).channelRoleOverride.upsert({
      where: { channelId_roleId: { channelId, roleId } },
      create: {
        channelId,
        roleId,
        allowJson: JSON.stringify(allow),
        denyJson: JSON.stringify(deny),
      },
      update: {
        allowJson: JSON.stringify(allow),
        denyJson: JSON.stringify(deny),
      },
    });

    return { ...saved, allow, deny };
  }

  /**
   * Resolves the caller's effective permissions for a channel, falling back to basic view/send flags for non-community channels.
   */
  async getEffectivePermissionsForChannel(userId: string, channelId: string) {
    await this.chatService.assertChannelAccess(channelId, userId);
    const resolved = await this.chatService.getEffectiveChannelPermissions(
      channelId,
      userId,
    );
    return (
      resolved ?? {
        isOwner: false,
        isAdmin: false,
        isBanned: false,
        basePermissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'],
        permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'],
        appliedOverrideRoleIds: [],
        canView: true,
        canSend: true,
        canCreateThread: true,
        canSendInThread: true,
        canManageMessages: false,
        canManageChannels: false,
        canManageRoles: false,
        canModerateMembers: false,
        canModerateThreads: false,
      }
    );
  }

  /** Lists non-revoked invite links for a community (requires `MANAGE_INVITES`). */
  async listInvites(userId: string, communityId: string) {
    await this.assertCommunityPermission(communityId, userId, 'MANAGE_INVITES');
    return (this.prisma as any).communityInvite.findMany({
      where: { communityId, isRevoked: false },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Creates a new invite link with an optional expiration window and maximum redemption count. */
  async createInvite(
    userId: string,
    communityId: string,
    dto: CreateCommunityInviteDto,
  ) {
    await this.assertCommunityPermission(communityId, userId, 'MANAGE_INVITES');
    const code = this.generateInviteCode();
    const expiresAt = dto.expiresInHours
      ? new Date(Date.now() + dto.expiresInHours * 3600 * 1000)
      : null;

    return (this.prisma as any).communityInvite.create({
      data: {
        communityId,
        code,
        createdById: userId,
        expiresAt,
        maxUses: dto.maxUses ?? null,
      },
    });
  }

  /** Marks an invite link as revoked so future redemptions fail. */
  async revokeInvite(userId: string, communityId: string, inviteId: string) {
    await this.assertCommunityPermission(communityId, userId, 'MANAGE_INVITES');
    const invite = await (this.prisma as any).communityInvite.findUnique({
      where: { id: inviteId },
    });
    if (!invite || invite.communityId !== communityId) {
      throw new NotFoundException('Invite not found.');
    }
    return (this.prisma as any).communityInvite.update({
      where: { id: inviteId },
      data: { isRevoked: true },
    });
  }

  /** Kicks a non-owner member from the community and pushes a moderation notice to their socket. */
  async kickMember(
    userId: string,
    communityId: string,
    dto: ModerateCommunityMemberDto,
  ) {
    const { community } = await this.assertCommunityPermission(
      communityId,
      userId,
      'KICK_MEMBERS',
    );
    if (dto.targetUserId === community.ownerId) {
      throw new ForbiddenException('Cannot kick the community owner.');
    }
    await (this.prisma as any).communityMember.deleteMany({
      where: { communityId, userId: dto.targetUserId },
    });
    this.chatGateway.emitToUser?.(dto.targetUserId, 'circle:moderation:updated', {
      communityId,
      action: 'KICKED',
      reason: dto.reason || null,
    });
    return { kicked: true, targetUserId: dto.targetUserId };
  }

  /** Bans a non-owner user from the community, deletes their membership, and notifies their socket. */
  async banMember(
    userId: string,
    communityId: string,
    dto: ModerateCommunityMemberDto,
  ) {
    const { community } = await this.assertCommunityPermission(
      communityId,
      userId,
      'BAN_MEMBERS',
    );
    if (dto.targetUserId === community.ownerId) {
      throw new ForbiddenException('Cannot ban the community owner.');
    }
    const ban = await (this.prisma as any).communityBan.upsert({
      where: {
        communityId_userId: { communityId, userId: dto.targetUserId },
      },
      create: {
        communityId,
        userId: dto.targetUserId,
        bannedById: userId,
        reason: dto.reason?.trim() || null,
      },
      update: {
        bannedById: userId,
        reason: dto.reason?.trim() || null,
      },
    });
    await (this.prisma as any).communityMember.deleteMany({
      where: { communityId, userId: dto.targetUserId },
    });
    this.chatGateway.emitToUser?.(dto.targetUserId, 'circle:moderation:updated', {
      communityId,
      action: 'BANNED',
      reason: dto.reason || null,
    });
    return ban;
  }

  /** Sets or clears a timed mute (`mutedUntil`) on a non-owner community member. */
  async muteMember(
    userId: string,
    communityId: string,
    dto: MuteCommunityMemberDto,
  ) {
    const { community } = await this.assertCommunityPermission(
      communityId,
      userId,
      'MUTE_MEMBERS',
    );
    if (dto.targetUserId === community.ownerId) {
      throw new ForbiddenException('Cannot mute the community owner.');
    }
    const mutedUntil =
      dto.durationMinutes > 0
        ? new Date(Date.now() + dto.durationMinutes * 60 * 1000)
        : null;
    return (this.prisma as any).communityMember.update({
      where: {
        communityId_userId: { communityId, userId: dto.targetUserId },
      },
      data: { mutedUntil },
    });
  }

  // ---------------------------------------------------------------------------
  // Threads & Structured Forums
  // ---------------------------------------------------------------------------

  /** Lists non-archived discussion threads inside a channel ordered by latest activity. */
  async listChannelThreads(userId: string, channelId: string) {
    await this.chatService.assertChannelAccess(channelId, userId);
    return (this.prisma as any).chatThread.findMany({
      where: { channelId, isArchived: false },
      orderBy: { lastMessageAt: 'desc' },
    });
  }

  /**
   * Opens a new thread in a channel (returning an existing thread if `parentMessageId` already has one) and optionally posts its first message.
   */
  async createThread(userId: string, channelId: string, dto: CreateThreadDto) {
    await this.chatService.assertChannelAccess(channelId, userId);
    const resolved = await this.chatService.getEffectiveChannelPermissions(
      channelId,
      userId,
    );
    if (resolved && !resolved.canCreateThread) {
      throw new ForbiddenException('You do not have permission to create threads here.');
    }

    // Why: Multiple users clicking "Start Thread" on the same parent message should share one thread rather than creating duplicates.
    const threadRepo = (this.prisma as any).chatThread;
    if (dto.parentMessageId) {
      const existing = await threadRepo.findUnique({
        where: { parentMessageId: dto.parentMessageId },
      });
      if (existing) {
        return existing;
      }
    }

    const created = await threadRepo.create({
      data: {
        channelId,
        parentMessageId: dto.parentMessageId || null,
        title: dto.title.trim(),
        createdById: userId,
      },
    });

    if (dto.initialMessage?.trim()) {
      const senderName = await this.resolveUserDisplayName(userId);
      await this.chatService.createMessage({
        channelId,
        senderId: userId,
        senderName,
        content: dto.initialMessage.trim(),
        threadId: created.id,
      });
      await threadRepo.update({
        where: { id: created.id },
        data: { messageCount: 1, lastMessageAt: new Date() },
      });
    }

    this.chatGateway.emitToChannel?.(channelId, 'circle:thread:created', created);
    return created;
  }

  /** Loads thread metadata alongside up to 100 hydrated messages in chronological order. */
  async getThreadMessages(userId: string, threadId: string) {
    const thread = await (this.prisma as any).chatThread.findUnique({
      where: { id: threadId },
    });
    if (!thread) {
      throw new NotFoundException('Thread not found.');
    }
    await this.chatService.assertChannelAccess(thread.channelId, userId);

    const rows = await (this.prisma as any).chatMessage.findMany({
      where: { threadId },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
    const messages = await this.chatService.hydrateMessages(rows, userId);
    return { thread, messages };
  }

  /**
   * Posts a reply inside a thread after checking `canSendInThread` and lock status, then updates thread and forum reply counters.
   */
  async sendThreadMessage(
    userId: string,
    threadId: string,
    dto: SendThreadMessageDto,
  ) {
    const threadRepo = (this.prisma as any).chatThread;
    const thread = await threadRepo.findUnique({ where: { id: threadId } });
    if (!thread) {
      throw new NotFoundException('Thread not found.');
    }
    await this.chatService.assertChannelAccess(thread.channelId, userId);

    const resolved = await this.chatService.getEffectiveChannelPermissions(
      thread.channelId,
      userId,
    );
    if (resolved && !resolved.canSendInThread) {
      throw new ForbiddenException('You cannot reply in threads here.');
    }
    if (
      thread.isLocked &&
      !resolved?.canModerateThreads &&
      !resolved?.isAdmin &&
      !resolved?.isOwner
    ) {
      throw new ForbiddenException('This thread is locked.');
    }

    const senderName = await this.resolveUserDisplayName(userId);
    const msg = await this.chatService.createMessage({
      channelId: thread.channelId,
      senderId: userId,
      senderName,
      content: dto.content.trim(),
      clientMessageId: dto.clientMessageId,
      threadId: thread.id,
    });

    await threadRepo.update({
      where: { id: thread.id },
      data: { messageCount: { increment: 1 }, lastMessageAt: new Date() },
    });

    // Keep linked forum post reply counts in sync when this thread backs a forum topic
    if ((this.prisma as any).forumPost?.updateMany) {
      await (this.prisma as any).forumPost.updateMany({
        where: { threadId: thread.id },
        data: { replyCount: { increment: 1 } },
      });
    }

    this.chatGateway.emitToThread?.(thread.id, 'circle:thread:message', msg);
    this.chatGateway.emitToChannel?.(thread.channelId, 'circle:thread:message', msg);
    return msg;
  }

  /** Locks/unlocks or archives/unarchives a thread (restricted to thread author or channel moderators). */
  async updateThread(userId: string, threadId: string, dto: UpdateThreadDto) {
    const threadRepo = (this.prisma as any).chatThread;
    const thread = await threadRepo.findUnique({ where: { id: threadId } });
    if (!thread) {
      throw new NotFoundException('Thread not found.');
    }
    await this.chatService.assertChannelAccess(thread.channelId, userId);
    const resolved = await this.chatService.getEffectiveChannelPermissions(
      thread.channelId,
      userId,
    );
    const isCreator = thread.createdById === userId;
    if (resolved && !resolved.canModerateThreads && !resolved.isAdmin && !resolved.isOwner && !isCreator) {
      throw new ForbiddenException('Only moderators or the thread author can update thread status.');
    }

    return threadRepo.update({
      where: { id: threadId },
      data: {
        ...(dto.isLocked !== undefined ? { isLocked: dto.isLocked } : {}),
        ...(dto.isArchived !== undefined ? { isArchived: dto.isArchived } : {}),
      },
    });
  }

  /** Lists forum posts in a channel (pinned posts first) with safely parsed tag arrays. */
  async listForumPosts(userId: string, channelId: string) {
    await this.chatService.assertChannelAccess(channelId, userId);
    const posts = await (this.prisma as any).forumPost.findMany({
      where: { channelId },
      orderBy: [{ isPinned: 'desc' }, { createdAt: 'desc' }],
    });
    return posts.map((p: any) => ({
      ...p,
      tags: (() => {
        try {
          return JSON.parse(p.tagsJson || '[]');
        } catch {
          return [];
        }
      })(),
    }));
  }

  /**
   * Creates a structured forum post alongside a dedicated `chatThread` so replies use the shared thread pipeline.
   */
  async createForumPost(
    userId: string,
    channelId: string,
    dto: CreateForumPostDto,
  ) {
    await this.chatService.assertChannelAccess(channelId, userId);
    const resolved = await this.chatService.getEffectiveChannelPermissions(
      channelId,
      userId,
    );
    if (resolved && !resolved.canCreateThread && !resolved.canSend) {
      throw new ForbiddenException('You do not have permission to post in this forum.');
    }

    const authorName = await this.resolveUserDisplayName(userId);
    const tags = Array.isArray(dto.tags)
      ? dto.tags.map((t) => t.trim()).filter(Boolean).slice(0, 6)
      : [];

    const thread = await (this.prisma as any).chatThread.create({
      data: {
        channelId,
        title: dto.title.trim(),
        createdById: userId,
      },
    });

    const post = await (this.prisma as any).forumPost.create({
      data: {
        channelId,
        authorId: userId,
        authorName,
        title: dto.title.trim(),
        content: dto.content.trim(),
        tagsJson: JSON.stringify(tags),
        threadId: thread.id,
      },
    });

    const formatted = { ...post, tags };
    this.chatGateway.emitToChannel?.(channelId, 'circle:forum:post:created', formatted);
    return formatted;
  }

  /**
   * Updates a forum post's pinned/locked flags and mirrors `isLocked` onto its underlying `chatThread`.
   */
  async updateForumPost(
    userId: string,
    postId: string,
    dto: UpdateForumPostDto,
  ) {
    const repo = (this.prisma as any).forumPost;
    const post = await repo.findUnique({ where: { id: postId } });
    if (!post) {
      throw new NotFoundException('Forum post not found.');
    }
    await this.chatService.assertChannelAccess(post.channelId, userId);
    const resolved = await this.chatService.getEffectiveChannelPermissions(
      post.channelId,
      userId,
    );
    if (
      resolved &&
      !resolved.canModerateThreads &&
      !resolved.isAdmin &&
      !resolved.isOwner &&
      post.authorId !== userId
    ) {
      throw new ForbiddenException('Only moderators or the post author can update this post.');
    }

    if (dto.isLocked !== undefined && post.threadId) {
      await (this.prisma as any).chatThread.update({
        where: { id: post.threadId },
        data: { isLocked: dto.isLocked },
      });
    }

    return repo.update({
      where: { id: postId },
      data: {
        ...(dto.isPinned !== undefined ? { isPinned: dto.isPinned } : {}),
        ...(dto.isLocked !== undefined ? { isLocked: dto.isLocked } : {}),
      },
    });
  }
}
