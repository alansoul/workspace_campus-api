import { describe, expect, it, vi } from 'vitest';
import { ChatReadStateStore } from '../../../src/modules/chat/chat-read-state.store.js';
import { ChatService } from '../../../src/modules/chat/chat.service.js';
import { CircleService } from '../../../src/modules/circle/circle.service.js';
import { MongoService } from '../../../src/common/mongo/mongo.service.js';

/** Minimal in-memory stand-in for the one Mongo collection the store uses. */
function fakeMongo(opts: { available?: boolean } = {}) {
  const docs = new Map<string, any>();
  const available = opts.available ?? true;
  const collection = {
    updateOne: vi.fn(async (filter: any, update: any, options: any) => {
      const prev = docs.get(filter._id);
      if (!prev && !options?.upsert) return;
      const next = prev ?? { _id: filter._id };
      for (const [k, v] of Object.entries(update.$max ?? {})) {
        next[k] = !next[k] || (v as Date) > next[k] ? v : next[k];
      }
      Object.assign(next, update.$set ?? {});
      if (!prev) Object.assign(next, update.$setOnInsert ?? {});
      docs.set(filter._id, next);
    }),
    find: vi.fn((filter: any) => ({
      toArray: async () => filter._id.$in.map((id: string) => docs.get(id)).filter(Boolean),
    })),
    bulkWrite: vi.fn(async (ops: any[]) => {
      for (const op of ops) {
        await collection.updateOne(op.updateOne.filter, op.updateOne.update, { upsert: true });
      }
    }),
  };
  const mongo = {
    isConfigured: () => available,
    isAvailable: () => available,
    run: vi.fn(async (fn: any) => (available ? fn({ collection: () => collection }) : null)),
    // Synchronous-looking, awaited immediately for deterministic tests.
    fireAndForget: vi.fn((_label: string, fn: any) => {
      void Promise.resolve(fn({ collection: () => collection }));
    }),
  } as unknown as MongoService;
  return { mongo, docs, collection };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('ChatReadStateStore (MongoDB read pointers)', () => {
  it('advances monotonically and bulk-reads pointers by primary key', async () => {
    const { mongo, docs } = fakeMongo();
    const store = new ChatReadStateStore(mongo);

    store.advance('u1', 'c1', new Date('2026-01-02T00:00:00Z'), 'm2');
    store.advance('u1', 'c1', new Date('2026-01-01T00:00:00Z'), 'm1'); // older, must not regress
    store.advance('u1', 'c2', new Date('2026-01-03T00:00:00Z'), 'm9');
    await tick();

    expect(docs.get('u1:c1').lastReadAt.toISOString()).toBe('2026-01-02T00:00:00.000Z');
    const map = await store.getMany('u1', ['c1', 'c2', 'c3']);
    expect(map?.get('c1')?.toISOString()).toBe('2026-01-02T00:00:00.000Z');
    expect(map?.get('c2')).toBeInstanceOf(Date);
    expect(map?.has('c3')).toBe(false);
  });

  it('returns null (caller falls back to SQL) when Mongo is unavailable', async () => {
    const { mongo } = fakeMongo({ available: false });
    const store = new ChatReadStateStore(mongo);
    expect(store.isEnabled()).toBe(false);
    expect(await store.getMany('u1', ['c1'])).toBeNull();
  });

  it('is inert without a MongoService (Mongo optional)', async () => {
    const store = new ChatReadStateStore(undefined);
    expect(store.isEnabled()).toBe(false);
    expect(() => store.advance('u1', 'c1', new Date())).not.toThrow();
    expect(await store.getMany('u1', ['c1'])).toBeNull();
  });
});

describe('MongoService (optional + resilient)', () => {
  it('stays inert and never throws when MONGODB_URI is unset', async () => {
    const prev = process.env.MONGODB_URI;
    delete process.env.MONGODB_URI;
    const svc = new MongoService();
    expect(svc.isConfigured()).toBe(false);
    expect(await svc.getDb()).toBeNull();
    expect(await svc.run(async () => 1)).toBeNull();
    expect(svc.getStatus()).toMatchObject({ configured: false, connected: false, circuitOpen: false });
    if (prev !== undefined) process.env.MONGODB_URI = prev;
  });
});

describe('listConversations unread via read pointers', () => {
  const now = Date.now();
  const minutesAgo = (m: number) => new Date(now - m * 60_000);

  function buildPrisma() {
    // Busy public channel with 150 newer messages + a quiet DM with 2 unread.
    const messages = [
      ...Array.from({ length: 150 }, (_, i) => ({
        id: `busy-${i}`,
        channelId: 'busy',
        senderId: 'other',
        isDeleted: false,
        threadId: null,
        createdAt: minutesAgo(60 - i * 0.3),
      })),
      { id: 'dm-1', channelId: 'dm', senderId: 'peer', isDeleted: false, threadId: null, createdAt: minutesAgo(90) },
      { id: 'dm-2', channelId: 'dm', senderId: 'peer', isDeleted: false, threadId: null, createdAt: minutesAgo(80) },
    ];
    const findMany = vi.fn(async ({ where, take }: any) => {
      return messages
        .filter((m) => m.channelId === where.channelId)
        .filter((m) => m.senderId !== where.senderId?.not)
        .filter((m) => !where.createdAt || m.createdAt > where.createdAt.gt)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, take);
    });
    const prisma: any = {
      channel: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'busy',
            name: 'busy',
            members: [],
            _count: { members: 42 },
            messages: [{ id: 'busy-149', senderId: 'other', createdAt: minutesAgo(15) }],
            createdAt: minutesAgo(1000),
          },
          {
            id: 'read-already',
            name: 'read-already',
            _count: { members: 3 },
            messages: [{ id: 'old', senderId: 'other', createdAt: minutesAgo(500) }],
            createdAt: minutesAgo(900),
          },
        ]),
      },
      blockedUser: { findMany: vi.fn().mockResolvedValue([]) },
      conversationUserState: { findMany: vi.fn().mockResolvedValue([]) },
      messageReadReceipt: { findMany: vi.fn().mockResolvedValue([]) },
      chatMessage: { findMany },
    };
    return { prisma, findMany };
  }

  it('counts quiet DMs correctly, caps busy channels, skips already-read ones, and reports member counts', async () => {
    const { prisma, findMany } = buildPrisma();
    const { mongo } = fakeMongo();
    const store = new ChatReadStateStore(mongo);
    // user read 'read-already' after its newest message; never opened busy/dm
    store.advance('u1', 'read-already', minutesAgo(10));
    await tick();

    const chatService: any = {
      getDirectConversations: vi.fn().mockResolvedValue([
        {
          id: 'dm',
          name: 'dm:u1:peer',
          friend: { id: 'peer', name: 'Peer' },
          messages: [{ id: 'dm-2', senderId: 'peer', createdAt: minutesAgo(80) }],
          createdAt: minutesAgo(200),
        },
      ]),
    };
    const circle = new CircleService(prisma, chatService, {} as any, store);

    const listed = await circle.listConversations('u1');
    const busy = listed.channels.find((c: any) => c.id === 'busy')!;
    const done = listed.channels.find((c: any) => c.id === 'read-already')!;
    const dm = listed.directs.find((d: any) => d.id === 'dm')!;

    expect(dm.unreadCount).toBe(2); // old logic returned 0 here (starved by busy channel)
    expect(busy.unreadCount).toBe(99); // bounded, not 150/400
    expect(done.unreadCount).toBe(0);
    expect(busy.memberCount).toBe(42);
    // 'read-already' latest message <= pointer -> zero message queries for it
    const queriedChannels = findMany.mock.calls.map((c: any[]) => c[0].where.channelId);
    expect(queriedChannels).not.toContain('read-already');
  });

  it('lazily seeds Mongo pointers from legacy receipts, then serves them without SQL receipt scans', async () => {
    const { prisma } = buildPrisma();
    prisma.messageReadReceipt.groupBy = vi.fn().mockResolvedValue([
      { channelId: 'dm', _max: { readAt: minutesAgo(85) } }, // read dm-1 only
    ]);
    const { mongo, docs } = fakeMongo();
    const store = new ChatReadStateStore(mongo);
    const chatService: any = {
      getDirectConversations: vi.fn().mockResolvedValue([
        { id: 'dm', name: 'dm', friend: { id: 'peer', name: 'Peer' }, messages: [{ senderId: 'peer', createdAt: minutesAgo(80) }], createdAt: minutesAgo(200) },
      ]),
    };
    const circle = new CircleService(prisma, chatService, {} as any, store);

    const first = await circle.listConversations('u1');
    await tick();
    expect(first.directs[0].unreadCount).toBe(1); // only dm-2 is newer than the legacy receipt
    expect(docs.get('u1:dm')?.lastReadAt).toBeInstanceOf(Date); // seeded

    prisma.messageReadReceipt.groupBy.mockClear();
    prisma.channel.findMany.mockResolvedValue([]);
    const second = await circle.listConversations('u1');
    expect(second.directs[0].unreadCount).toBe(1);
    expect(prisma.messageReadReceipt.groupBy).not.toHaveBeenCalled(); // pointer hit, no receipt scan
  });
});

describe('ChatService read pointer + legacy route fixes', () => {
  it('advances the private read pointer even when the user disabled read receipts', async () => {
    const advance = vi.fn();
    const prisma: any = {
      channel: { findUnique: vi.fn().mockResolvedValue({ id: 'c1', isDirect: false, createdById: 'system' }) },
      circlePreference: { findUnique: vi.fn().mockResolvedValue({ readReceiptsEnabled: false }) },
      messageReadReceipt: { upsert: vi.fn() },
    };
    const service = new ChatService(prisma, { advance } as any);
    vi.spyOn(service, 'assertChannelAccess').mockResolvedValue(undefined);

    const result = await service.recordReadReceipt('u1', 'c1', 'm1');

    expect(result.recorded).toBe(false); // peers still see no ticks
    expect(prisma.messageReadReceipt.upsert).not.toHaveBeenCalled();
    expect(advance).toHaveBeenCalledWith('u1', 'c1', expect.any(Date), 'm1'); // unread still clears
  });

  it('getMessages returns the NEWEST page in ascending order (not the oldest 50 forever)', async () => {
    const rows = [5, 4, 3].map((n) => ({ id: `m${n}`, channelId: 'c1', createdAt: new Date(2026, 0, n), senderId: 'u' }));
    const findMany = vi.fn().mockResolvedValue(rows); // DB returns desc
    const prisma: any = { chatMessage: { findMany } };
    const service = new ChatService(prisma);
    const hydrate = vi.spyOn(service, 'hydrateMessages').mockImplementation(async (m: any[]) => m);

    await service.getMessages('c1', undefined, 3);

    expect(findMany.mock.calls[0][0].orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
    expect((hydrate.mock.calls[0][0] as any[]).map((m) => m.id)).toEqual(['m3', 'm4', 'm5']);
  });
});

describe('ChatMessageSearchStore & CacheService (CQRS Search + Two-Tier Cache)', () => {
  it('uses MongoDB full-text projection first in searchMessages and falls back to PostgreSQL when empty/down', async () => {
    const searchMock = vi.fn().mockResolvedValue([
      {
        _id: 'msg-mongo-1',
        channelId: 'ch-1',
        senderId: 'u2',
        senderName: 'Rohan',
        content: 'MongoDB fulltext search benchmark',
        messageType: 'TEXT',
        isDeleted: false,
        isEdited: false,
        createdAt: new Date('2026-06-01T10:00:00Z'),
      },
    ]);
    const searchStore = {
      isEnabled: () => true,
      search: searchMock,
    } as any;

    const prisma: any = {
      channel: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'ch-1', name: 'general', isDirect: false, type: 'TEXT' },
        ]),
      },
      chatMessage: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'msg-pg-1',
            channelId: 'ch-1',
            content: 'Postgres fallback hit',
            channel: { id: 'ch-1', name: 'general', isDirect: false, type: 'TEXT' },
          },
        ]),
      },
    };
    const chatService: any = { assertChannelAccess: vi.fn().mockResolvedValue(undefined) };
    const circle = new CircleService(prisma, chatService, {} as any, undefined, searchStore);

    const mongoResult = await circle.searchMessages('u1', 'benchmark', 'ch-1', 10);
    expect(mongoResult.engine).toBe('mongodb');
    expect(mongoResult.total).toBe(1);
    expect(mongoResult.results[0].id).toBe('msg-mongo-1');
    expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();

    // When Mongo returns empty (pre-backfill messages), seamlessly fall back to PostgreSQL
    searchMock.mockResolvedValueOnce([]);
    const pgResult = await circle.searchMessages('u1', 'fallback', 'ch-1', 10);
    expect(pgResult.engine).toBe('postgres');
    expect(pgResult.results[0].id).toBe('msg-pg-1');
  });

  it('coalesces concurrent cache misses (single-flight) and invalidates by prefix', async () => {
    const { CacheService } = await import('../../../src/common/cache/cache.service.js');
    const cache = new CacheService();
    let loaderCalls = 0;
    const loader = async () => {
      loaderCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      return { ok: true, count: loaderCalls };
    };

    const [a, b, c] = await Promise.all([
      cache.getOrSet('circle:convs:u1', 30, loader),
      cache.getOrSet('circle:convs:u1', 30, loader),
      cache.getOrSet('circle:convs:u1', 30, loader),
    ]);
    expect(loaderCalls).toBe(1);
    expect(a).toEqual(b);
    expect(b).toEqual(c);

    // Subsequent read hits L1
    const hit = await cache.getOrSet('circle:convs:u1', 30, loader);
    expect(loaderCalls).toBe(1);
    expect(hit.ok).toBe(true);
    expect(cache.getStats().l1Hits).toBeGreaterThanOrEqual(1);

    // Prefix invalidation clears L1 entry
    cache.invalidatePrefix('circle:convs:');
    await cache.getOrSet('circle:convs:u1', 30, loader);
    expect(loaderCalls).toBe(2);
  });

  it('caches positive assertChannelAccess checks to eliminate repeated DB round-trips', async () => {
    const { CacheService } = await import('../../../src/common/cache/cache.service.js');
    const cache = new CacheService();
    const prisma: any = {
      channel: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ch-pub',
          isDirect: false,
          createdById: 'system',
          members: [],
        }),
      },
    };
    const service = new ChatService(prisma, undefined, undefined, cache);

    await service.assertChannelAccess('ch-pub', 'user-1');
    await service.assertChannelAccess('ch-pub', 'user-1');
    await service.assertChannelAccess('ch-pub', 'user-1');

    expect(prisma.channel.findUnique).toHaveBeenCalledTimes(1);
  });
});
