import { describe, expect, it, vi } from 'vitest';
import { CircleCallsService } from '../../../src/modules/circle/circle-calls.service.js';
import { CircleStatusService } from '../../../src/modules/circle/circle-status.service.js';

describe('Phase 4 & 5 Backend: Call History, Call Links, and 24h Status Updates', () => {
  it('filters Call History by all, missed, incoming, and outgoing without exposing peer emails', async () => {
    const start1 = new Date('2026-12-04T09:00:00.000Z');
    const end1 = new Date('2026-12-04T09:05:00.000Z');
    const start2 = new Date('2026-12-04T10:00:00.000Z');
    const end2 = new Date('2026-12-04T10:00:30.000Z');

    const prismaMock = {
      channel: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'dm-1',
            name: 'dm-u1-u2',
            isDirect: true,
            members: [{ userId: 'u-1' }, { userId: 'u-2' }],
          },
        ]),
      },
      callSession: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'sess-out',
            channelId: 'dm-1',
            roomName: 'campus-dm-1',
            mode: 'DIRECT_ONE_TO_ONE',
            initiatedById: 'u-1',
            isVideo: true,
            status: 'ENDED',
            startedAt: start1,
            endedAt: end1,
            participants: [{ userId: 'u-1' }, { userId: 'u-2' }],
          },
          {
            id: 'sess-missed',
            channelId: 'dm-1',
            roomName: 'campus-dm-1',
            mode: 'DIRECT_ONE_TO_ONE',
            initiatedById: 'u-2',
            isVideo: false,
            status: 'ENDED',
            startedAt: start2,
            endedAt: end2,
            participants: [{ userId: 'u-2' }],
          },
        ]),
      },
      user: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'u-2', fullName: 'Aarav Rao', username: 'aarav', avatarUrl: null },
        ]),
      },
    };

    const calls = new CircleCallsService(prismaMock as any, {} as any, {} as any);

    const all = await calls.listCallHistory('u-1', 'all');
    expect(all).toHaveLength(2);
    expect(all[0].title).toBe('Aarav Rao');
    expect((all[0] as any).email).toBeUndefined();

    const missed = await calls.listCallHistory('u-1', 'missed');
    expect(missed).toHaveLength(1);
    expect(missed[0].id).toBe('sess-missed');
    expect(missed[0].missed).toBe(true);

    const outgoing = await calls.listCallHistory('u-1', 'outgoing');
    expect(outgoing).toHaveLength(1);
    expect(outgoing[0].id).toBe('sess-out');
    expect(outgoing[0].durationSec).toBe(300);
  });

  it('creates, resolves, and revokes shareable Call Links & Scheduled Calls', async () => {
    const store = new Map<string, any>();
    const prismaMock = {
      callLink: {
        create: vi.fn().mockImplementation(async ({ data }: any) => {
          const row = { id: 'link-1', createdAt: new Date(), isRevoked: false, ...data };
          store.set(row.code, row);
          store.set(row.id, row);
          return row;
        }),
        findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
          return store.get(where.code ?? where.id) ?? null;
        }),
        update: vi.fn().mockImplementation(async ({ where, data }: any) => {
          const curr = store.get(where.id);
          const next = { ...curr, ...data };
          store.set(next.code, next);
          store.set(next.id, next);
          return next;
        }),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'u-1',
          fullName: 'Ananya Verma',
          username: 'ananya',
        }),
      },
    };

    const calls = new CircleCallsService(prismaMock as any, {} as any, {} as any);
    const created = await calls.createCallLink(
      { sub: 'u-1', email: 'ananya@iiitnr.edu.in', role: 'STUDENT' } as any,
      {
        title: 'Sprint Sync',
        isVideo: true,
        scheduledFor: '2026-12-06T11:00:00.000Z',
      },
    );

    expect(created.code).toMatch(/^NS-[A-Z0-9]{6}$/);
    expect(created.joinPath).toContain(created.code);

    const resolved = await calls.resolveCallLink(created.code);
    expect(resolved.creatorName).toBe('Ananya Verma');
    expect(resolved.title).toBe('Sprint Sync');

    const revoked = await calls.revokeCallLink('u-1', created.id);
    expect(revoked.revoked).toBe(true);
    await expect(calls.resolveCallLink(created.code)).rejects.toThrow(/invalid|revoked/i);
  });

  it('groups 24h status updates into myStatuses, recent, viewed, and muted while respecting blocks', async () => {
    const future = new Date(Date.now() + 12 * 3600 * 1000);
    const now = new Date();
    const prismaMock = {
      circleStatusUpdate: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'st-me',
            userId: 'u-1',
            mediaType: 'TEXT',
            textContent: 'Shipping Phase 5!',
            bgColor: '#008069',
            privacy: 'EVERYONE',
            createdAt: now,
            expiresAt: future,
            views: [{ viewerId: 'u-2', viewedAt: now }],
          },
          {
            id: 'st-recent',
            userId: 'u-2',
            mediaType: 'TEXT',
            textContent: 'In the robotics lab',
            bgColor: '#2563EB',
            privacy: 'EVERYONE',
            createdAt: now,
            expiresAt: future,
            views: [],
          },
          {
            id: 'st-viewed',
            userId: 'u-3',
            mediaType: 'TEXT',
            textContent: 'Coffee break',
            bgColor: '#7C3AED',
            privacy: 'EVERYONE',
            createdAt: now,
            expiresAt: future,
            views: [{ viewerId: 'u-1', viewedAt: now }],
          },
          {
            id: 'st-muted',
            userId: 'u-4',
            mediaType: 'TEXT',
            textContent: 'Muted update',
            bgColor: '#0F172A',
            privacy: 'EVERYONE',
            createdAt: now,
            expiresAt: future,
            views: [],
          },
          {
            id: 'st-blocked',
            userId: 'u-5',
            mediaType: 'TEXT',
            textContent: 'Should not appear',
            bgColor: '#0F172A',
            privacy: 'EVERYONE',
            createdAt: now,
            expiresAt: future,
            views: [],
          },
        ]),
      },
      circleStatusMute: {
        findMany: vi.fn().mockResolvedValue([{ mutedUserId: 'u-4' }]),
      },
      blockedUser: {
        findMany: vi.fn().mockResolvedValue([{ blockerId: 'u-1', blockedId: 'u-5' }]),
      },
      user: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'u-1', fullName: 'Ananya', username: 'ananya', avatarUrl: null },
          { id: 'u-2', fullName: 'Aarav', username: 'aarav', avatarUrl: null },
          { id: 'u-3', fullName: 'Priya', username: 'priya', avatarUrl: null },
          { id: 'u-4', fullName: 'Kabir', username: 'kabir', avatarUrl: null },
        ]),
      },
    };

    const statusSvc = new CircleStatusService(prismaMock as any);
    const feed = await statusSvc.getStatusFeed('u-1');

    expect(feed.myStatuses).toHaveLength(1);
    expect(feed.myStatuses[0].viewCount).toBe(1);
    expect(feed.recent).toHaveLength(1);
    expect(feed.recent[0].userId).toBe('u-2');
    expect(feed.viewed).toHaveLength(1);
    expect(feed.viewed[0].userId).toBe('u-3');
    expect(feed.muted).toHaveLength(1);
    expect(feed.muted[0].userId).toBe('u-4');
  });
});
