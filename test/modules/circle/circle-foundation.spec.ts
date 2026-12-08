import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ForbiddenException, BadRequestException } from '@nestjs/common';
import { ChatService } from '../../../src/modules/chat/chat.service.js';
import { ChatGateway } from '../../../src/modules/chat/chat.gateway.js';
import { CircleService } from '../../../src/modules/circle/circle.service.js';
import { CircleCommunitiesService } from '../../../src/modules/circle/circle-communities.service.js';

describe('Northstar Circle Phase 1 — Foundation', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('ChatGateway Multi-Device Presence & Invisible Mode', () => {
    it('tracks multiple sockets per user and marks OFFLINE only after last socket disconnects', async () => {
      const chatServiceMock = {
        getPresence: vi.fn().mockResolvedValue({
          userId: 'user-1',
          status: 'ONLINE',
          customText: null,
          customEmoji: null,
          activeSocketCount: 0,
        }),
        updatePresence: vi.fn().mockResolvedValue({
          userId: 'user-1',
          status: 'ONLINE',
          customText: null,
          customEmoji: null,
          activeSocketCount: 1,
        }),
        touchOfflinePresence: vi.fn().mockResolvedValue(undefined),
      };

      const jwtMock = {
        verifyAsync: vi.fn().mockResolvedValue({
          sub: 'user-1',
          email: 'alice@iiitnr.edu.in',
          role: 'STUDENT',
          universityId: 'uni-1',
          fullName: 'Alice Sharma',
        }),
      };

      const gateway = new ChatGateway(jwtMock as any, chatServiceMock as any);
      gateway.server = { emit: vi.fn(), to: vi.fn() } as any;

      const makeClient = (id: string) =>
        ({
          id,
          handshake: { headers: {}, auth: { token: 'valid-jwt' } },
          data: {},
          join: vi.fn(),
          disconnect: vi.fn(),
        }) as any;

      const socket1 = makeClient('sock-1');
      const socket2 = makeClient('sock-2');

      await gateway.handleConnection(socket1);
      await gateway.handleConnection(socket2);

      expect(gateway.getLiveStatusForUser('user-1')?.activeSocketCount).toBe(2);
      expect(gateway.getOnlineUserSnapshot()).toHaveLength(1);

      await gateway.handleDisconnect(socket1);
      expect(gateway.getLiveStatusForUser('user-1')?.activeSocketCount).toBe(1);
      expect(chatServiceMock.touchOfflinePresence).not.toHaveBeenCalled();

      await gateway.handleDisconnect(socket2);
      expect(gateway.getLiveStatusForUser('user-1')).toBeNull();
      expect(chatServiceMock.touchOfflinePresence).toHaveBeenCalledWith('user-1', false);
    });

    it('hides INVISIBLE users from broadcast snapshot while persisting status', async () => {
      const chatServiceMock = {
        getPresence: vi.fn().mockResolvedValue({
          userId: 'user-1',
          status: 'ONLINE',
          customText: null,
          customEmoji: null,
          activeSocketCount: 0,
        }),
        updatePresence: vi.fn().mockImplementation(async (_uid, status, customText, customEmoji) => ({
          userId: 'user-1',
          status: status || 'ONLINE',
          customText: customText ?? null,
          customEmoji: customEmoji ?? null,
          activeSocketCount: 1,
          lastSeenAt: new Date(),
        })),
        touchOfflinePresence: vi.fn().mockResolvedValue(undefined),
      };

      const jwtMock = {
        verifyAsync: vi.fn().mockResolvedValue({
          sub: 'user-1',
          email: 'alice@iiitnr.edu.in',
          role: 'STUDENT',
          universityId: null,
          fullName: 'Alice',
        }),
      };

      const gateway = new ChatGateway(jwtMock as any, chatServiceMock as any);
      gateway.server = { emit: vi.fn() } as any;

      const sock = {
        id: 'sock-1',
        handshake: { headers: {}, auth: { token: 'jwt' } },
        data: {},
        join: vi.fn(),
        disconnect: vi.fn(),
      } as any;

      await gateway.handleConnection(sock);
      expect(gateway.getOnlineUserSnapshot()).toHaveLength(1);

      await gateway.handleCirclePresenceUpdate(sock, {
        status: 'INVISIBLE',
        customText: 'Deep focus',
      });
      expect(gateway.getOnlineUserSnapshot()).toHaveLength(0);
      expect(gateway.getLiveStatusForUser('user-1')?.status).toBe('INVISIBLE');

      await gateway.handleDisconnect(sock);
      expect(chatServiceMock.touchOfflinePresence).toHaveBeenCalledWith('user-1', true);
    });
  });

  describe('CircleService Profile, Privacy, Devices, Blocking, Pagination & Search', () => {
    it('returns /circle/me with default non-invasive AI privacy preferences', async () => {
      const prismaMock = {
        user: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'user-1',
            email: 'dev@iiitnr.edu.in',
            username: 'dev',
            fullName: 'Dev Patel',
            bio: 'CSE Undergrad',
            avatarUrl: null,
            branch: 'CSE',
            batch: 2027,
            role: 'STUDENT',
            status: 'ACTIVE',
            universityId: 'uni-1',
            institutionalEmail: 'dev@iiitnr.edu.in',
            university: { id: 'uni-1', name: 'IIIT Naya Raipur', shortCode: 'IIITNR' },
          }),
        },
        circlePreference: {
          findUnique: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockImplementation(async ({ data }) => ({ id: 'pref-1', ...data })),
        },
        userPresence: {
          findUnique: vi.fn().mockResolvedValue(null),
        },
        userDevice: {
          findMany: vi.fn().mockResolvedValue([{ id: 'dev-1', deviceKey: 'web-chrome' }]),
        },
        blockedUser: {
          findMany: vi.fn().mockResolvedValue([]),
        },
      };

      const chatService = new ChatService(prismaMock as any);
      const circleService = new CircleService(prismaMock as any, chatService, {} as any);

      const me = await circleService.getMe('user-1');
      expect(me.user.email).toBe('dev@iiitnr.edu.in');
      expect(me.preferences.aiAssistEnabled).toBe(false);
      expect(me.preferences.voiceTranscriptionEnabled).toBe(false);
      expect(me.stats.activeDeviceCount).toBe(1);
    });

    it('filters public profile online/lastSeen strictly by privacy settings and block rules', async () => {
      const prismaMock = {
        user: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'target-1',
            username: 'priya',
            fullName: 'Priya Verma',
            bio: 'ML Researcher',
            avatarUrl: null,
            branch: 'DSAI',
            batch: 2026,
            role: 'STUDENT',
            status: 'ACTIVE',
            universityId: 'uni-1',
            university: { id: 'uni-1', name: 'IIIT Naya Raipur', shortCode: 'IIITNR' },
          }),
        },
        blockedUser: {
          findFirst: vi.fn().mockResolvedValue(null),
        },
        circlePreference: {
          findUnique: vi.fn().mockResolvedValue({
            userId: 'target-1',
            onlineStatusVisibility: 'NOBODY',
            lastSeenVisibility: 'NOBODY',
          }),
        },
        userPresence: {
          findUnique: vi.fn().mockResolvedValue({
            userId: 'target-1',
            status: 'ONLINE',
            customText: 'Secret note',
            customEmoji: '🔥',
            lastSeenAt: new Date('2026-12-01T10:00:00Z'),
          }),
        },
        channel: {
          findFirst: vi.fn().mockResolvedValue(null),
        },
      };

      const chatService = new ChatService(prismaMock as any);
      const circleService = new CircleService(prismaMock as any, chatService, {} as any);

      const hiddenProfile = await circleService.getPublicProfile('viewer-1', 'target-1');
      expect(hiddenProfile.presence?.status).toBe('HIDDEN');
      expect(hiddenProfile.presence?.lastSeenAt).toBeNull();
      expect(hiddenProfile.presence?.customText).toBeNull();
      expect(hiddenProfile.canDirectMessage).toBe(true);

      // Now simulate block active between viewer and target
      prismaMock.blockedUser.findFirst.mockResolvedValue({ id: 'blk-1' });
      const blockedProfile = await circleService.getPublicProfile('viewer-1', 'target-1');
      expect(blockedProfile.isBlocked).toBe(true);
      expect(blockedProfile.canDirectMessage).toBe(false);
      expect(blockedProfile.presence).toBeNull();
    });

    it('registers devices and blocks cross-user device revocation', async () => {
      const prismaMock = {
        userDevice: {
          upsert: vi.fn().mockResolvedValue({
            id: 'dev-1',
            userId: 'user-a',
            deviceKey: 'win-desktop-1',
            platform: 'WINDOWS',
            deviceName: 'ThinkPad Desktop',
            isRevoked: false,
          }),
          findUnique: vi.fn().mockResolvedValue({
            id: 'dev-1',
            userId: 'user-a',
            isRevoked: false,
          }),
          update: vi.fn().mockResolvedValue({ id: 'dev-1', isRevoked: true }),
        },
      };

      const chatService = new ChatService(prismaMock as any);
      const circleService = new CircleService(prismaMock as any, chatService, {} as any);

      const registered = await circleService.registerDevice('user-a', {
        deviceKey: 'win-desktop-1',
        platform: 'WINDOWS',
        deviceName: 'ThinkPad Desktop',
      });
      expect(registered.platform).toBe('WINDOWS');

      await expect(circleService.revokeDevice('attacker-b', 'dev-1')).rejects.toThrow(
        ForbiddenException,
      );
      expect(prismaMock.userDevice.update).not.toHaveBeenCalled();

      const revoked = await circleService.revokeDevice('user-a', 'dev-1');
      expect(revoked.isRevoked).toBe(true);
    });

    it('enforces mutual blocking in direct chats and message sends', async () => {
      const prismaMock = {
        user: {
          findFirst: vi.fn().mockResolvedValue({
            id: 'user-b',
            fullName: 'Bob',
            email: 'bob@iiitnr.edu.in',
          }),
          findUnique: vi.fn().mockResolvedValue({ id: 'user-b' }),
        },
        blockedUser: {
          upsert: vi.fn().mockResolvedValue({ id: 'blk-1', blockerId: 'user-a', blockedId: 'user-b' }),
          deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
          findFirst: vi.fn().mockResolvedValue({ id: 'blk-1' }),
        },
        channel: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'dm-ab',
            isDirect: true,
            members: [{ userId: 'user-a' }, { userId: 'user-b' }],
          }),
        },
        chatMessage: {
          create: vi.fn(),
        },
      };

      const chatService = new ChatService(prismaMock as any);
      const circleService = new CircleService(prismaMock as any, chatService, {} as any);

      await expect(circleService.blockUser('user-a', 'user-a')).rejects.toThrow(
        BadRequestException,
      );
      await circleService.blockUser('user-a', 'user-b', 'Spam');

      await expect(
        chatService.startDirectChat('user-a', 'bob@iiitnr.edu.in'),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        chatService.createMessage({
          channelId: 'dm-ab',
          senderId: 'user-a',
          senderName: 'Alice',
          content: 'Hey',
        }),
      ).rejects.toThrow(ForbiddenException);

      // Clear block and allow sending
      prismaMock.blockedUser.findFirst.mockResolvedValue(null);
      prismaMock.chatMessage.create.mockResolvedValue({ id: 'm-1', content: 'Hey' });
      await circleService.unblockUser('user-a', 'user-b');
      const sent = await chatService.createMessage({
        channelId: 'dm-ab',
        senderId: 'user-a',
        senderName: 'Alice',
        content: 'Hey',
      });
      expect(sent.id).toBe('m-1');
    });

    it('paginates messages in reverse cursor slices and restricts search to accessible channels', async () => {
      const m3 = { id: 'm3', channelId: 'ch-1', content: 'newest', createdAt: new Date('2026-12-01T12:03:00Z') };
      const m2 = { id: 'm2', channelId: 'ch-1', content: 'middle', createdAt: new Date('2026-12-01T12:02:00Z') };
      const m1 = { id: 'm1', channelId: 'ch-1', content: 'oldest', createdAt: new Date('2026-12-01T12:01:00Z') };

      const prismaMock = {
        channel: {
          findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
            if (where.id === 'ch-1') {
              return { id: 'ch-1', isDirect: false, createdById: 'system', members: [] };
            }
            return { id: 'secret-dm', isDirect: true, createdById: 'someone-else', members: [] };
          }),
          findMany: vi.fn().mockResolvedValue([{ id: 'ch-1' }]),
        },
        chatMessage: {
          findMany: vi.fn().mockImplementation(async ({ where, take }: any) => {
            if (where?.content || where?.OR) {
              return [m2];
            }
            // Simulate desc fetch returning take (= limit + 1 = 3 rows)
            return take === 3 ? [m3, m2, m1] : [m2, m1];
          }),
        },
      };

      const chatService = new ChatService(prismaMock as any);
      const circleService = new CircleService(prismaMock as any, chatService, {} as any);

      const page = await circleService.getConversationMessages('user-1', 'ch-1', undefined, 2);
      expect(page.hasMore).toBe(true);
      expect(page.nextCursor).toBe('m2');
      expect(page.messages.map((m: any) => m.id)).toEqual(['m2', 'm3']);

      await expect(
        circleService.searchMessages('user-1', 'secret', 'secret-dm'),
      ).rejects.toThrow(ForbiddenException);

      const hits = await circleService.searchMessages('user-1', 'middle');
      expect(hits.total).toBe(1);
      expect(prismaMock.chatMessage.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            channelId: { in: ['ch-1'] },
            isDeleted: false,
          }),
        }),
      );
    });
  });

  describe('Live Presence Self Sync & Directory Overlay', () => {
    it('emits circle:presence:self on connect and returns live presence on user:register even when DB was OFFLINE', async () => {
      const chatServiceMock = {
        getPresence: vi.fn().mockResolvedValue({
          userId: 'user-99',
          status: 'OFFLINE',
          customText: null,
          customEmoji: null,
          activeSocketCount: 0,
        }),
        updatePresence: vi.fn().mockImplementation(async (_uid, status, _ct, _ce, count) => ({
          userId: 'user-99',
          status: status || 'ONLINE',
          customText: null,
          customEmoji: null,
          activeSocketCount: count ?? 1,
          lastSeenAt: new Date(),
        })),
        touchOfflinePresence: vi.fn().mockResolvedValue(undefined),
      };
      const jwtMock = {
        verifyAsync: vi.fn().mockResolvedValue({
          sub: 'user-99',
          email: 'rohan@iiitnr.edu.in',
          role: 'STUDENT',
          universityId: 'uni-1',
          fullName: 'Rohan Singh',
        }),
      };

      const gateway = new ChatGateway(jwtMock as any, chatServiceMock as any);
      gateway.server = {
        emit: vi.fn(),
        to: vi.fn().mockReturnValue({ emit: vi.fn() }),
      } as any;

      const sock = {
        id: 'win-sock-1',
        handshake: { headers: {}, auth: { token: 'valid-jwt' } },
        data: {},
        join: vi.fn(),
        emit: vi.fn(),
        disconnect: vi.fn(),
      } as any;

      await gateway.handleConnection(sock);
      expect(sock.emit).toHaveBeenCalledWith(
        'circle:presence:self',
        expect.objectContaining({ userId: 'user-99', status: 'ONLINE', activeSocketCount: 1 }),
      );

      const ack = await gateway.handleExplicitRegister(sock);
      expect(ack).toEqual(
        expect.objectContaining({
          status: 'registered',
          userId: 'user-99',
          presence: expect.objectContaining({ status: 'ONLINE' }),
        }),
      );
    });

    it('overlays live ChatGateway status over stale DB OFFLINE in getDirectory', async () => {
      const prismaMock = {
        user: {
          findMany: vi.fn().mockResolvedValue([
            { id: 'peer-1', fullName: 'Active Peer', username: 'active', email: 'a@iiitnr.edu.in' },
            { id: 'peer-2', fullName: 'Hidden Peer', username: 'hidden', email: 'h@iiitnr.edu.in' },
          ]),
        },
        userPresence: {
          findMany: vi.fn().mockResolvedValue([
            { userId: 'peer-1', status: 'OFFLINE', customText: null, customEmoji: null },
            { userId: 'peer-2', status: 'ONLINE', customText: 'Secret', customEmoji: null },
          ]),
        },
      };
      const gatewayMock = {
        getLiveStatusForUser: vi.fn((uid: string) => {
          if (uid === 'peer-1') return { status: 'FOCUS', customText: 'Deep Work', customEmoji: null, activeSocketCount: 1 };
          if (uid === 'peer-2') return { status: 'INVISIBLE', customText: 'Hidden', customEmoji: null, activeSocketCount: 1 };
          return null;
        }),
      };

      const circleService = new CircleService(prismaMock as any, {} as any, gatewayMock as any);
      const directory = await circleService.searchUsers('viewer-1');
      expect(directory[0].presenceStatus).toBe('FOCUS');
      expect(directory[0].customText).toBe('Deep Work');
      expect(directory[1].presenceStatus).toBe('OFFLINE');
      expect(directory[1].customText).toBeNull();
      expect((directory[0] as any).email).toBeUndefined();
      expect((directory[1] as any).email).toBeUndefined();
    });
  });

  describe('Phase 1 Privacy — Peer Email Stripping & Safe DM Initiation', () => {
    it('omits email from ChatGateway online snapshot, DMs, searchUsers, blockedUsers, and community members while keeping owner getMe email', async () => {
      const chatServiceMock = {
        getPresence: vi.fn().mockResolvedValue({
          userId: 'user-1',
          status: 'ONLINE',
          customText: null,
          customEmoji: null,
          activeSocketCount: 0,
        }),
        updatePresence: vi.fn().mockResolvedValue({
          userId: 'user-1',
          status: 'ONLINE',
          customText: null,
          customEmoji: null,
          activeSocketCount: 1,
        }),
      };
      const jwtMock = {
        verifyAsync: vi.fn().mockResolvedValue({
          sub: 'user-1',
          email: 'alice@iiitnr.edu.in',
          role: 'STUDENT',
          universityId: 'uni-1',
          fullName: 'Alice Sharma',
        }),
      };
      const gateway = new ChatGateway(jwtMock as any, chatServiceMock as any);
      gateway.server = { emit: vi.fn(), to: vi.fn() } as any;
      await gateway.handleConnection({
        id: 'sock-priv',
        handshake: { headers: {}, auth: { token: 'valid' } },
        data: {},
        join: vi.fn(),
        emit: vi.fn(),
        disconnect: vi.fn(),
      } as any);
      const snapshot = gateway.getOnlineUserSnapshot();
      expect(snapshot).toHaveLength(1);
      expect((snapshot[0] as any).email).toBeUndefined();

      const dmChannel = {
        id: 'dm-1',
        name: 'dm:user-1:user-2',
        description: 'Direct message with Bob Verma',
        isDirect: true,
        members: [{ userId: 'user-1' }, { userId: 'user-2' }],
        messages: [],
      };
      const prismaMock: any = {
        channel: {
          findMany: vi.fn().mockResolvedValue([dmChannel]),
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockImplementation(async (args: any) => ({
            id: 'dm-1',
            ...args.data,
            members: [{ userId: 'user-1' }, { userId: 'user-2' }],
          })),
        },
        blockedUser: {
          findFirst: vi.fn().mockResolvedValue(null),
          findMany: vi.fn().mockResolvedValue([
            { id: 'blk-1', blockerId: 'user-1', blockedId: 'user-2', reason: 'Spam' },
          ]),
        },
        userPresence: {
          findMany: vi.fn().mockResolvedValue([]),
        },
        user: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: 'user-2',
              fullName: 'Bob Verma',
              username: 'bobv',
              email: 'bob@iiitnr.edu.in',
              avatarUrl: null,
            },
          ]),
          findFirst: vi.fn().mockResolvedValue({
            id: 'user-2',
            fullName: 'Bob Verma',
            username: 'bobv',
            email: 'bob@iiitnr.edu.in',
            avatarUrl: null,
          }),
          findUnique: vi.fn().mockResolvedValue({
            id: 'user-1',
            fullName: 'Alice Sharma',
            username: 'alice',
            email: 'alice@iiitnr.edu.in',
            institutionalEmail: 'alice@iiitnr.edu.in',
            role: 'STUDENT',
          }),
        },
        community: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'comm-1',
            name: 'Robotics Club',
            slug: 'robotics-club',
            visibility: 'CAMPUS_ONLY',
            universityId: 'uni-1',
            ownerId: 'user-1',
            isArchived: false,
            categories: [],
            roles: [],
            channels: [],
            members: [
              { id: 'cm-1', userId: 'user-2', nickname: null, roleAssignments: [] },
            ],
            bans: [],
          }),
        },
      };

      const chatService = new ChatService(prismaMock);
      const conversations = await chatService.getDirectConversations('user-1');
      expect(conversations[0].friend.id).toBe('user-2');
      expect(conversations[0].friend.username).toBe('bobv');
      expect((conversations[0].friend as any).email).toBeUndefined();

      const started = await chatService.startDirectChat('user-1', { targetUserId: 'user-2' });
      expect(started.friend.username).toBe('bobv');
      expect((started.friend as any).email).toBeUndefined();
      expect(started.description).not.toContain('@iiitnr.edu.in');

      const circleService = new CircleService(prismaMock, chatService, gateway);
      const blocked = await circleService.listBlockedUsers('user-1');
      expect((blocked[0].blockedUser as any).email).toBeUndefined();

      const searchHits = await circleService.searchUsers('user-1', 'bob');
      expect(prismaMock.user.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: [
              { fullName: { contains: 'bob', mode: 'insensitive' } },
              { username: { contains: 'bob', mode: 'insensitive' } },
            ],
          }),
        }),
      );
      expect((searchHits[0] as any).email).toBeUndefined();

      const me = await circleService.getMe('user-1');
      expect(me.user.email).toBe('alice@iiitnr.edu.in');

      const commService = new CircleCommunitiesService(prismaMock, chatService, gateway);
      const comm = await commService.getCommunityDetail(
        {
          sub: 'user-1',
          email: 'alice@iiitnr.edu.in',
          role: 'STUDENT',
          universityId: 'uni-1',
          fullName: 'Alice Sharma',
        },
        'comm-1',
      );
      expect(comm.members).toHaveLength(1);
      expect((comm.members[0] as any).email).toBeUndefined();
    });
  });
});
