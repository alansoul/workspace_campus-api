import { describe, expect, it, vi } from 'vitest';
import { CircleCommunitiesService } from '../../../src/modules/circle/circle-communities.service.js';

describe('Phase 3 Community UX: Unread Counters, Voice Counts & Role Badges', () => {
  const viewer = {
    sub: 'user-viewer',
    email: 'viewer@iiitnr.edu.in',
    role: 'STUDENT',
    universityId: 'uni-1',
  };

  it('computes per-channel unread counts, active voice counts, and role badges in getCommunityDetail', async () => {
    const tRead = new Date('2026-12-04T10:00:00.000Z');
    const tOld = new Date('2026-12-04T09:55:00.000Z');
    const tNew1 = new Date('2026-12-04T10:05:00.000Z');
    const tNew2 = new Date('2026-12-04T10:08:00.000Z');

    const prismaMock = {
      community: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'comm-1',
          name: 'AI Builders',
          slug: 'ai-builders',
          description: 'ML & Robotics',
          iconUrl: null,
          visibility: 'CAMPUS_ONLY',
          universityId: 'uni-1',
          ownerId: 'user-owner',
          isArchived: false,
          categories: [{ id: 'cat-1', name: 'General', position: 0 }],
          roles: [
            {
              id: 'role-mod',
              name: 'Moderator',
              color: '#059669',
              position: 50,
              isDefault: false,
              permissionsJson: JSON.stringify(['VIEW_CHANNEL', 'SEND_MESSAGES', 'MANAGE_MESSAGES']),
            },
            {
              id: 'role-everyone',
              name: '@everyone',
              color: '#64748B',
              position: 0,
              isDefault: true,
              permissionsJson: JSON.stringify(['VIEW_CHANNEL', 'SEND_MESSAGES']),
            },
          ],
          channels: [
            {
              id: 'ch-gen',
              name: 'general',
              type: 'TEXT',
              isPrivate: false,
              isLocked: false,
              slowModeSeconds: 0,
              position: 0,
              communityId: 'comm-1',
              categoryId: 'cat-1',
              roleOverrides: [],
            },
            {
              id: 'ch-stage',
              name: 'townhall',
              type: 'STAGE',
              isPrivate: false,
              isLocked: false,
              slowModeSeconds: 0,
              position: 1,
              communityId: 'comm-1',
              categoryId: 'cat-1',
              roleOverrides: [],
            },
          ],
          members: [
            {
              id: 'mem-owner',
              userId: 'user-owner',
              nickname: null,
              mutedUntil: null,
              joinedAt: tOld,
              roleAssignments: [{ roleId: 'role-everyone' }],
            },
            {
              id: 'mem-viewer',
              userId: 'user-viewer',
              nickname: null,
              mutedUntil: null,
              joinedAt: tOld,
              roleAssignments: [{ roleId: 'role-mod' }, { roleId: 'role-everyone' }],
            },
          ],
          bans: [],
        }),
      },
      messageReadReceipt: {
        findMany: vi.fn().mockResolvedValue([
          { channelId: 'ch-gen', readAt: tRead },
        ]),
      },
      chatMessage: {
        findMany: vi.fn().mockResolvedValue([
          { channelId: 'ch-gen', createdAt: tNew2 },
          { channelId: 'ch-gen', createdAt: tNew1 },
          { channelId: 'ch-gen', createdAt: tOld },
          { channelId: 'ch-stage', createdAt: tNew1 },
        ]),
      },
      callSession: {
        findMany: vi.fn().mockResolvedValue([
          {
            channelId: 'ch-stage',
            participants: [{ userId: 'user-owner' }, { userId: 'user-3' }],
          },
        ]),
      },
      user: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'user-owner', fullName: 'Vikash Lead', username: 'vikash', avatarUrl: null },
          { id: 'user-viewer', fullName: 'Ananya Mod', username: 'ananya', avatarUrl: null },
        ]),
      },
    };

    const service = new CircleCommunitiesService(prismaMock as any, {} as any);
    const detail = await service.getCommunityDetail(viewer as any, 'comm-1');

    expect(detail.unreadCount).toBe(3);
    const gen = detail.channels.find((c: any) => c.id === 'ch-gen');
    const stage = detail.channels.find((c: any) => c.id === 'ch-stage');
    expect(gen.unreadCount).toBe(2);
    expect(gen.activeVoiceCount).toBe(0);
    expect(stage.unreadCount).toBe(1);
    expect(stage.activeVoiceCount).toBe(2);

    const ownerMember = detail.members.find((m: any) => m.userId === 'user-owner');
    const modMember = detail.members.find((m: any) => m.userId === 'user-viewer');
    expect(ownerMember.primaryRole).toEqual(expect.objectContaining({ name: 'Owner', color: '#D97706' }));
    expect(modMember.primaryRole).toEqual(expect.objectContaining({ name: 'Moderator', color: '#059669' }));
    expect((ownerMember as any).email).toBeUndefined();
  });

  it('marks all community channels read via markCommunityRead', async () => {
    const upsertMock = vi.fn().mockResolvedValue({});
    const prismaMock = {
      channel: {
        findMany: vi.fn().mockResolvedValue([{ id: 'ch-1' }, { id: 'ch-2' }]),
      },
      chatMessage: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce({ id: 'msg-last-1' })
          .mockResolvedValueOnce(null),
      },
      messageReadReceipt: {
        upsert: upsertMock,
      },
    };

    const service = new CircleCommunitiesService(prismaMock as any, {} as any);
    const res = await service.markCommunityRead('user-viewer', 'comm-1');

    expect(res.markedChannels).toBe(1);
    expect(upsertMock).toHaveBeenCalledTimes(1);
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { messageId_userId: { messageId: 'msg-last-1', userId: 'user-viewer' } },
      }),
    );
  });
});
