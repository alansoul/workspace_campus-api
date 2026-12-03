import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ChatService } from '../../../src/modules/chat/chat.service.js';
import {
  DEFAULT_ADMIN_PERMISSIONS,
  DEFAULT_EVERYONE_PERMISSIONS,
  DEFAULT_MODERATOR_PERMISSIONS,
  resolveChannelPermissions,
} from '../../../src/modules/circle/circle-permissions.js';
import { CircleCommunitiesService } from '../../../src/modules/circle/circle-communities.service.js';

type RecordAny = Record<string, any>;

function createInMemoryCirclePrisma() {
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}-${++seq}`;

  const store = {
    users: new Map<string, RecordAny>([
      ['owner-1', { id: 'owner-1', fullName: 'Owner Patel', email: 'owner@iiitnr.edu.in' }],
      ['member-1', { id: 'member-1', fullName: 'Aarav Verma', email: 'aarav@iiitnr.edu.in' }],
      ['mod-1', { id: 'mod-1', fullName: 'Meera Iyer', email: 'meera@iiitnr.edu.in' }],
    ]),
    communities: new Map<string, RecordAny>(),
    roles: new Map<string, RecordAny>(),
    categories: new Map<string, RecordAny>(),
    channels: new Map<string, RecordAny>(),
    members: new Map<string, RecordAny>(),
    overrides: new Map<string, RecordAny>(),
    invites: new Map<string, RecordAny>(),
    bans: new Map<string, RecordAny>(),
    threads: new Map<string, RecordAny>(),
    forumPosts: new Map<string, RecordAny>(),
    messages: new Map<string, RecordAny>(),
  };

  const prisma: any = {
    user: {
      findUnique: vi.fn(async ({ where }: any) => store.users.get(where.id) ?? null),
    },
    userBlock: {
      findFirst: vi.fn(async () => null),
    },
    messageReaction: {
      findMany: vi.fn(async () => []),
    },
    pinnedMessage: {
      findMany: vi.fn(async () => []),
    },
    savedMessage: {
      findMany: vi.fn(async () => []),
    },
    messageReadReceipt: {
      findMany: vi.fn(async () => []),
    },
    community: {
      create: vi.fn(async ({ data }: any) => {
        const row = {
          id: nextId('comm'),
          isArchived: false,
          createdAt: new Date(),
          ...data,
        };
        store.communities.set(row.id, row);
        return row;
      }),
      findMany: vi.fn(async () => Array.from(store.communities.values())),
      findUnique: vi.fn(async ({ where, include }: any) => {
        const comm = store.communities.get(where.id);
        if (!comm) return null;
        if (!include) return comm;
        const result: RecordAny = { ...comm };
        if (include.categories) {
          result.categories = Array.from(store.categories.values())
            .filter((c) => c.communityId === comm.id)
            .sort((a, b) => a.position - b.position);
        }
        if (include.roles) {
          result.roles = Array.from(store.roles.values())
            .filter((r) => r.communityId === comm.id)
            .sort((a, b) => b.position - a.position);
        }
        if (include.channels) {
          result.channels = Array.from(store.channels.values())
            .filter((ch) => ch.communityId === comm.id && !ch.isArchived)
            .map((ch) => ({
              ...ch,
              roleOverrides: Array.from(store.overrides.values()).filter(
                (o) => o.channelId === ch.id,
              ),
            }));
        }
        if (include.members) {
          result.members = Array.from(store.members.values()).filter(
            (m) => m.communityId === comm.id,
          );
        }
        if (include.bans) {
          result.bans = Array.from(store.bans.values()).filter(
            (b) => b.communityId === comm.id,
          );
        }
        return result;
      }),
    },
    communityRole: {
      create: vi.fn(async ({ data }: any) => {
        const row = { id: nextId('role'), createdAt: new Date(), ...data };
        store.roles.set(row.id, row);
        return row;
      }),
      findMany: vi.fn(async ({ where }: any) =>
        Array.from(store.roles.values())
          .filter((r) => r.communityId === where.communityId)
          .sort((a, b) => b.position - a.position),
      ),
      findFirst: vi.fn(async ({ where }: any) =>
        Array.from(store.roles.values()).find(
          (r) =>
            r.communityId === where.communityId &&
            (where.isDefault === undefined || r.isDefault === where.isDefault),
        ) ?? null,
      ),
      findUnique: vi.fn(async ({ where }: any) => store.roles.get(where.id) ?? null),
      update: vi.fn(async ({ where, data }: any) => {
        const existing = store.roles.get(where.id);
        const updated = { ...existing, ...data };
        store.roles.set(where.id, updated);
        return updated;
      }),
    },
    communityCategory: {
      create: vi.fn(async ({ data }: any) => {
        const row = { id: nextId('cat'), createdAt: new Date(), ...data };
        store.categories.set(row.id, row);
        return row;
      }),
    },
    channel: {
      create: vi.fn(async ({ data }: any) => {
        const row = {
          id: nextId('ch'),
          isPrivate: false,
          isLocked: false,
          isArchived: false,
          isDirect: false,
          slowModeSeconds: 0,
          createdAt: new Date(),
          ...data,
        };
        store.channels.set(row.id, row);
        return row;
      }),
      findFirst: vi.fn(async ({ where }: any) =>
        Array.from(store.channels.values()).find(
          (c) =>
            (!where.communityId || c.communityId === where.communityId) &&
            (!where.name || c.name === where.name),
        ) ?? null,
      ),
      findUnique: vi.fn(async ({ where }: any) => {
        const row = store.channels.get(where.id);
        if (!row) return null;
        return { ...row, members: [] };
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const existing = store.channels.get(where.id);
        const updated = { ...existing, ...data };
        store.channels.set(where.id, updated);
        return updated;
      }),
    },
    communityMember: {
      create: vi.fn(async ({ data }: any) => {
        const roleId = data?.roleAssignments?.create?.roleId;
        const row = {
          id: nextId('mem'),
          communityId: data.communityId,
          userId: data.userId,
          mutedUntil: null,
          joinedAt: new Date(),
          roleAssignments: roleId ? [{ roleId }] : [],
        };
        store.members.set(`${data.communityId}:${data.userId}`, row);
        return row;
      }),
      findUnique: vi.fn(async ({ where }: any) => {
        const key = `${where.communityId_userId.communityId}:${where.communityId_userId.userId}`;
        return store.members.get(key) ?? null;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const key = `${where.communityId_userId.communityId}:${where.communityId_userId.userId}`;
        const existing = store.members.get(key);
        const updated = { ...existing, ...data };
        store.members.set(key, updated);
        return updated;
      }),
      deleteMany: vi.fn(async ({ where }: any) => {
        const key = `${where.communityId}:${where.userId}`;
        store.members.delete(key);
        return { count: 1 };
      }),
    },
    communityMemberRole: {
      deleteMany: vi.fn(async ({ where }: any) => {
        for (const m of store.members.values()) {
          if (m.id === where.memberId) {
            m.roleAssignments = [];
          }
        }
        return { count: 1 };
      }),
      create: vi.fn(async ({ data }: any) => {
        for (const m of store.members.values()) {
          if (m.id === data.memberId) {
            m.roleAssignments.push({ roleId: data.roleId });
          }
        }
        return { id: nextId('assign'), ...data };
      }),
      createMany: vi.fn(async ({ data }: any) => {
        for (const entry of data) {
          for (const m of store.members.values()) {
            if (m.id === entry.memberId) {
              m.roleAssignments.push({ roleId: entry.roleId });
            }
          }
        }
        return { count: data.length };
      }),
    },
    channelRoleOverride: {
      upsert: vi.fn(async ({ where, create, update }: any) => {
        const key = `${where.channelId_roleId.channelId}:${where.channelId_roleId.roleId}`;
        const existing = store.overrides.get(key);
        const saved = existing
          ? { ...existing, ...update }
          : { id: nextId('ovr'), ...create };
        store.overrides.set(key, saved);
        return saved;
      }),
      findMany: vi.fn(async ({ where }: any) =>
        Array.from(store.overrides.values()).filter(
          (o) => o.channelId === where.channelId,
        ),
      ),
    },
    communityInvite: {
      create: vi.fn(async ({ data }: any) => {
        const row = {
          id: nextId('inv'),
          useCount: 0,
          isRevoked: false,
          createdAt: new Date(),
          ...data,
        };
        store.invites.set(row.id, row);
        return row;
      }),
      findMany: vi.fn(async ({ where }: any) =>
        Array.from(store.invites.values()).filter(
          (i) => i.communityId === where.communityId && !i.isRevoked,
        ),
      ),
      findUnique: vi.fn(async ({ where, include }: any) => {
        const inv =
          Array.from(store.invites.values()).find(
            (i) => i.code === where.code || i.id === where.id,
          ) ?? null;
        if (!inv) return null;
        if (include?.community) {
          return {
            ...inv,
            community: store.communities.get(inv.communityId) ?? null,
          };
        }
        return inv;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const existing = store.invites.get(where.id);
        const updated = {
          ...existing,
          ...data,
          useCount:
            typeof data.useCount?.increment === 'number'
              ? existing.useCount + data.useCount.increment
              : existing.useCount,
        };
        store.invites.set(where.id, updated);
        return updated;
      }),
    },
    communityBan: {
      findUnique: vi.fn(async ({ where }: any) => {
        const key = `${where.communityId_userId.communityId}:${where.communityId_userId.userId}`;
        return store.bans.get(key) ?? null;
      }),
      upsert: vi.fn(async ({ where, create, update }: any) => {
        const key = `${where.communityId_userId.communityId}:${where.communityId_userId.userId}`;
        const existing = store.bans.get(key);
        const saved = existing
          ? { ...existing, ...update }
          : { id: nextId('ban'), ...create };
        store.bans.set(key, saved);
        return saved;
      }),
    },
    chatThread: {
      create: vi.fn(async ({ data }: any) => {
        const row = {
          id: nextId('thr'),
          isLocked: false,
          isArchived: false,
          messageCount: 0,
          createdAt: new Date(),
          ...data,
        };
        store.threads.set(row.id, row);
        return row;
      }),
      findMany: vi.fn(async ({ where }: any) =>
        Array.from(store.threads.values()).filter(
          (t) => t.channelId === where.channelId && !t.isArchived,
        ),
      ),
      findUnique: vi.fn(async ({ where }: any) => {
        if (where.id) return store.threads.get(where.id) ?? null;
        if (where.parentMessageId) {
          return (
            Array.from(store.threads.values()).find(
              (t) => t.parentMessageId === where.parentMessageId,
            ) ?? null
          );
        }
        return null;
      }),
      update: vi.fn(async ({ where, data }: any) => {
        const existing = store.threads.get(where.id);
        const updated = {
          ...existing,
          ...data,
          messageCount:
            typeof data.messageCount?.increment === 'number'
              ? existing.messageCount + data.messageCount.increment
              : data.messageCount ?? existing.messageCount,
        };
        store.threads.set(where.id, updated);
        return updated;
      }),
    },
    forumPost: {
      create: vi.fn(async ({ data }: any) => {
        const row = {
          id: nextId('post'),
          isPinned: false,
          isLocked: false,
          replyCount: 0,
          createdAt: new Date(),
          ...data,
        };
        store.forumPosts.set(row.id, row);
        return row;
      }),
      findMany: vi.fn(async ({ where }: any) =>
        Array.from(store.forumPosts.values()).filter(
          (p) => p.channelId === where.channelId,
        ),
      ),
      findUnique: vi.fn(async ({ where }: any) => store.forumPosts.get(where.id) ?? null),
      update: vi.fn(async ({ where, data }: any) => {
        const existing = store.forumPosts.get(where.id);
        const updated = { ...existing, ...data };
        store.forumPosts.set(where.id, updated);
        return updated;
      }),
    },
    chatMessage: {
      create: vi.fn(async ({ data }: any) => {
        const row = {
          id: nextId('msg'),
          isDeleted: false,
          createdAt: new Date(),
          ...data,
        };
        store.messages.set(row.id, row);
        return row;
      }),
      findFirst: vi.fn(async ({ where }: any) => {
        const rows = Array.from(store.messages.values()).filter(
          (m) =>
            (!where.channelId || m.channelId === where.channelId) &&
            (!where.senderId || m.senderId === where.senderId) &&
            (!where.clientMessageId || m.clientMessageId === where.clientMessageId) &&
            (where.isDeleted === undefined || m.isDeleted === where.isDeleted),
        );
        rows.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        return rows[0] ?? null;
      }),
      findMany: vi.fn(async ({ where }: any) =>
        Array.from(store.messages.values()).filter(
          (m) => (!where.threadId || m.threadId === where.threadId) && !m.isDeleted,
        ),
      ),
      findUnique: vi.fn(async ({ where }: any) => store.messages.get(where.id) ?? null),
    },
  };

  return { prisma, store };
}

describe('Northstar Circle Phase 3 — Communities, Role Conflicts, Moderation, Forums & Threads', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('resolveChannelPermissions conflict engine', () => {
    const roles = [
      { id: 'role-everyone', name: '@everyone', isDefault: true, permissions: DEFAULT_EVERYONE_PERMISSIONS },
      { id: 'role-mod', name: 'Moderator', isDefault: false, permissions: DEFAULT_MODERATOR_PERMISSIONS },
      { id: 'role-mentor', name: 'Mentor', isDefault: false, permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'] as any },
      { id: 'role-admin', name: 'Admin', isDefault: false, permissions: DEFAULT_ADMIN_PERMISSIONS },
    ];

    it('lets explicit role allow override @everyone deny on a channel', () => {
      const overrides = [
        { roleId: 'role-everyone', deny: ['SEND_MESSAGES', 'VIEW_CHANNEL'] as any, allow: [] },
        { roleId: 'role-mentor', deny: [], allow: ['VIEW_CHANNEL', 'SEND_MESSAGES'] as any },
      ];

      const standardMember = resolveChannelPermissions({
        userId: 'u-1',
        communityOwnerId: 'owner-1',
        allRoles: roles,
        assignedRoleIds: ['role-everyone'],
        overrides,
      });
      expect(standardMember.canView).toBe(false);
      expect(standardMember.canSend).toBe(false);

      const mentorMember = resolveChannelPermissions({
        userId: 'u-2',
        communityOwnerId: 'owner-1',
        allRoles: roles,
        assignedRoleIds: ['role-everyone', 'role-mentor'],
        overrides,
      });
      expect(mentorMember.canView).toBe(true);
      expect(mentorMember.canSend).toBe(true);
    });

    it('enforces ANNOUNCEMENT and locked channel restrictions except for moderators and admins', () => {
      const memberInAnnouncement = resolveChannelPermissions({
        userId: 'u-1',
        communityOwnerId: 'owner-1',
        allRoles: roles,
        assignedRoleIds: ['role-everyone'],
        overrides: [],
        channelType: 'ANNOUNCEMENT',
      });
      expect(memberInAnnouncement.canView).toBe(true);
      expect(memberInAnnouncement.canSend).toBe(false);

      const modInAnnouncement = resolveChannelPermissions({
        userId: 'u-mod',
        communityOwnerId: 'owner-1',
        allRoles: roles,
        assignedRoleIds: ['role-everyone', 'role-mod'],
        overrides: [],
        channelType: 'ANNOUNCEMENT',
      });
      expect(modInAnnouncement.canSend).toBe(true);

      const memberInLocked = resolveChannelPermissions({
        userId: 'u-1',
        communityOwnerId: 'owner-1',
        allRoles: roles,
        assignedRoleIds: ['role-everyone'],
        overrides: [],
        isChannelLocked: true,
      });
      expect(memberInLocked.canSend).toBe(false);
      expect(memberInLocked.canCreateThread).toBe(false);
    });

    it('zeros all permissions when banned and blocks speaking when muted', () => {
      const bannedAdmin = resolveChannelPermissions({
        userId: 'u-admin',
        communityOwnerId: 'owner-1',
        isBanned: true,
        allRoles: roles,
        assignedRoleIds: ['role-admin'],
        overrides: [],
      });
      expect(bannedAdmin.isBanned).toBe(true);
      expect(bannedAdmin.canView).toBe(false);
      expect(bannedAdmin.permissions).toHaveLength(0);

      const mutedMember = resolveChannelPermissions({
        userId: 'u-1',
        communityOwnerId: 'owner-1',
        isMuted: true,
        allRoles: roles,
        assignedRoleIds: ['role-everyone'],
        overrides: [],
      });
      expect(mutedMember.canView).toBe(true);
      expect(mutedMember.canSend).toBe(false);
      expect(mutedMember.canSendInThread).toBe(false);
    });
  });

  describe('CircleCommunitiesService + ChatService slow-mode & moderation', () => {
    it('creates community with seeded roles, categories, and 4 typed channels', async () => {
      const { prisma } = createInMemoryCirclePrisma();
      const chatGateway = { emitToChannel: vi.fn(), emitToUser: vi.fn(), emitToThread: vi.fn() } as any;
      const chatService = new ChatService(prisma, chatGateway);
      const service = new CircleCommunitiesService(prisma, chatService, chatGateway);

      const ownerUser = { sub: 'owner-1', universityId: 'uni-1', email: 'owner@iiitnr.edu.in', role: 'STUDENT' } as any;
      const detail = await service.createCommunity(ownerUser, {
        name: 'AI Research Guild',
        description: 'Campus ML builders',
        visibility: 'CAMPUS_ONLY',
      });

      expect(detail.name).toBe('AI Research Guild');
      expect(detail.roles.map((r: any) => r.name)).toEqual(
        expect.arrayContaining(['Admin', 'Moderator', '@everyone']),
      );
      expect(detail.categories.map((c: any) => c.name)).toEqual(
        expect.arrayContaining(['General', 'Collaboration']),
      );
      expect(detail.channels.map((c: any) => `${c.name}:${c.type}`)).toEqual(
        expect.arrayContaining([
          'welcome:ANNOUNCEMENT',
          'general:TEXT',
          'discussions:FORUM',
          'voice-lounge:VOICE',
        ]),
      );
    });

    it('handles invite creation, redemption, expiry/revocation, overrides, and moderation', async () => {
      const { prisma, store } = createInMemoryCirclePrisma();
      const chatGateway = { emitToChannel: vi.fn(), emitToUser: vi.fn(), emitToThread: vi.fn() } as any;
      const chatService = new ChatService(prisma, chatGateway);
      const service = new CircleCommunitiesService(prisma, chatService, chatGateway);

      const owner = { sub: 'owner-1', universityId: 'uni-1' } as any;
      const member = { sub: 'member-1', universityId: 'uni-1' } as any;
      const community = await service.createCommunity(owner, { name: 'Systems Lab' });

      const invite = await service.createInvite('owner-1', community.id, {
        maxUses: 1,
        expiresInHours: 24,
      });
      const joined = await service.joinByInviteCode(member, invite.code);
      expect(joined.isMember).toBe(true);

      // Invite reached maxUses=1
      await expect(
        service.joinByInviteCode({ sub: 'mod-1', universityId: 'uni-1' } as any, invite.code),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Create private RESOURCE channel and restrict to Moderator via override
      const privateChannel = await service.createCommunityChannel('owner-1', community.id, {
        name: 'mentor-vault',
        type: 'RESOURCE',
        isPrivate: true,
      });
      const everyoneRole = community.roles.find((r: any) => r.isDefault);
      const modRole = community.roles.find((r: any) => r.name === 'Moderator');

      await service.upsertChannelOverride('owner-1', privateChannel.id, everyoneRole.id, {
        deny: ['VIEW_CHANNEL', 'SEND_MESSAGES'],
        allow: [],
      });
      await service.upsertChannelOverride('owner-1', privateChannel.id, modRole.id, {
        allow: ['VIEW_CHANNEL', 'SEND_MESSAGES'],
        deny: [],
      });

      const memberViewBefore = await service.getCommunityDetail(member, community.id);
      expect(memberViewBefore.channels.some((c: any) => c.id === privateChannel.id)).toBe(false);

      // Assign Moderator role to member-1 -> now private RESOURCE channel resolves visible
      await service.assignMemberRoles('owner-1', community.id, 'member-1', {
        roleIds: [modRole.id],
      });
      const memberViewAfter = await service.getCommunityDetail(member, community.id);
      expect(memberViewAfter.channels.some((c: any) => c.id === privateChannel.id)).toBe(true);

      // Mute prevents sending
      await service.muteMember('owner-1', community.id, {
        targetUserId: 'member-1',
        durationMinutes: 15,
      });
      const permsWhileMuted = await service.getEffectivePermissionsForChannel('member-1', privateChannel.id);
      expect(permsWhileMuted.canSend).toBe(false);

      // Ban prevents rejoining or accessing
      await service.banMember('owner-1', community.id, {
        targetUserId: 'member-1',
        reason: 'Spamming',
      });
      expect(store.bans.size).toBe(1);
      await expect(service.joinCommunity(member, community.id)).rejects.toBeInstanceOf(ForbiddenException);

      // Cannot kick owner
      await expect(
        service.kickMember('owner-1', community.id, { targetUserId: 'owner-1' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('enforces channel slow mode in ChatService and supports Threads & Forum posts', async () => {
      const { prisma } = createInMemoryCirclePrisma();
      const chatGateway = { emitToChannel: vi.fn(), emitToUser: vi.fn(), emitToThread: vi.fn() } as any;
      const chatService = new ChatService(prisma, chatGateway);
      const service = new CircleCommunitiesService(prisma, chatService, chatGateway);

      const owner = { sub: 'owner-1', universityId: 'uni-1' } as any;
      const member = { sub: 'member-1', universityId: 'uni-1' } as any;
      const community = await service.createCommunity(owner, { name: 'Distributed Club' });
      await service.joinCommunity(member, community.id);

      const generalChannel = community.channels.find((c: any) => c.name === 'general');
      const forumChannel = community.channels.find((c: any) => c.name === 'discussions');

      await service.updateChannelSettings('owner-1', generalChannel.id, {
        slowModeSeconds: 30,
      });

      // First message succeeds
      await chatService.createMessage({
        channelId: generalChannel.id,
        senderId: 'member-1',
        senderName: 'Aarav Verma',
        content: 'First post in slow mode',
      });

      // Immediate second message from regular member triggers slow-mode error
      await expect(
        chatService.createMessage({
          channelId: generalChannel.id,
          senderId: 'member-1',
          senderName: 'Aarav Verma',
          content: 'Immediate spam',
        }),
      ).rejects.toThrow(/Slow mode is active/);

      // Threads & Forum posts
      const thread = await service.createThread('member-1', generalChannel.id, {
        title: 'Async Replication Deep Dive',
        initialMessage: 'Starting discussion here',
      });
      expect(thread.title).toBe('Async Replication Deep Dive');
      expect(chatGateway.emitToChannel).toHaveBeenCalledWith(
        generalChannel.id,
        'circle:thread:created',
        expect.objectContaining({ id: thread.id }),
      );

      await service.updateThread('owner-1', thread.id, { isLocked: true });
      await expect(
        service.sendThreadMessage('member-1', thread.id, { content: 'Cannot reply after lock' }),
      ).rejects.toBeInstanceOf(ForbiddenException);

      const post = await service.createForumPost('member-1', forumChannel.id, {
        title: 'Best consensus benchmark tools?',
        content: 'Comparing Jepsen vs TLA+ for final project.',
        tags: ['systems', 'consensus'],
      });
      expect(post.tags).toEqual(['systems', 'consensus']);
      expect(post.threadId).toBeTruthy();

      const updatedPost = await service.updateForumPost('owner-1', post.id, {
        isPinned: true,
        isLocked: true,
      });
      expect(updatedPost.isPinned).toBe(true);
      expect(updatedPost.isLocked).toBe(true);
    });
  });
});
