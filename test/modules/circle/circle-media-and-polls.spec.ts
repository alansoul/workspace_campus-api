import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatService } from '../../../src/modules/chat/chat.service.js';
import { CircleMediaService } from '../../../src/modules/circle/circle-media.service.js';

describe('Northstar Circle Phase 2 — Rich Media, Stickers & Interactive Polls', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('searches curated GIF library cleanly and clamps limit', async () => {
    const prismaMock = {} as any;
    const chatService = new ChatService(prismaMock);
    const service = new CircleMediaService(prismaMock, chatService, {} as any);

    const all = await service.searchGifs('', 4);
    expect(all.items).toHaveLength(4);
    expect(all.source).toBe('curated');

    const rocket = await service.searchGifs('rocket', 10);
    expect(rocket.items.some((g) => g.title.toLowerCase().includes('rocket'))).toBe(true);
  });

  it('validates custom sticker URIs, blocks unsafe SVG/JS URIs, and enforces ownership on delete', async () => {
    const stickers: any[] = [];
    const prismaMock: any = {
      circleSticker: {
        findMany: vi.fn().mockImplementation(async () => [...stickers]),
        create: vi.fn().mockImplementation(async ({ data }: any) => {
          const row = { id: `stk-${stickers.length + 1}`, ...data, createdAt: new Date() };
          stickers.push(row);
          return row;
        }),
        findUnique: vi.fn().mockImplementation(async ({ where }: any) =>
          stickers.find((s) => s.id === where.id) ?? null,
        ),
        delete: vi.fn().mockImplementation(async ({ where }: any) => {
          const idx = stickers.findIndex((s) => s.id === where.id);
          if (idx >= 0) stickers.splice(idx, 1);
        }),
      },
    };
    const chatService = new ChatService(prismaMock);
    const service = new CircleMediaService(prismaMock, chatService, {} as any);

    await expect(
      service.createSticker('user-1', {
        label: 'XSS',
        imageUrl: 'data:image/svg+xml;base64,PHN2Zy8+',
      }),
    ).rejects.toThrow(BadRequestException);

    const created = await service.createSticker('user-1', {
      label: 'Exam Ready',
      emoji: '🔥',
      imageUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    });
    expect(created.label).toBe('Exam Ready');

    const listed = await service.listStickers('user-1');
    expect(listed.builtinPacks.length).toBeGreaterThanOrEqual(2);
    expect(listed.customStickers).toHaveLength(1);

    await expect(service.deleteSticker('user-2', created.id)).rejects.toThrow(ForbiddenException);
    const del = await service.deleteSticker('user-1', created.id);
    expect(del.deleted).toBe(true);
  });

  it('creates interactive polls, supports single-choice vote replacement, close guards, and hydrates polls cleanly', async () => {
    const messages: any[] = [];
    const polls = new Map<string, any>();
    const votes: any[] = [];

    const prismaMock: any = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ fullName: 'Ananya Verma', email: 'ananya@campus.edu' }),
      },
      blockedUser: { findFirst: vi.fn().mockResolvedValue(null) },
      channel: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ch-1',
          isDirect: false,
          isLocked: false,
          createdById: 'user-1',
          members: [{ userId: 'user-1' }, { userId: 'user-2' }],
        }),
      },
      chatMessage: {
        create: vi.fn().mockImplementation(async ({ data }: any) => {
          const row = { id: `msg-${messages.length + 1}`, ...data, createdAt: new Date() };
          messages.push(row);
          return row;
        }),
        findMany: vi.fn().mockResolvedValue([]),
      },
      chatPoll: {
        create: vi.fn().mockImplementation(async ({ data }: any) => {
          const id = `poll-${polls.size + 1}`;
          const opts = (data.options?.create || []).map((o: any, idx: number) => ({
            id: `opt-${idx + 1}`,
            pollId: id,
            text: o.text,
            position: o.position,
          }));
          const poll = {
            id,
            channelId: data.channelId,
            messageId: data.messageId,
            createdById: data.createdById,
            question: data.question,
            allowMultiple: Boolean(data.allowMultiple),
            isClosed: false,
            options: opts,
            votes: [],
          };
          polls.set(id, poll);
          return poll;
        }),
        findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
          const p = polls.get(where.id);
          if (!p) return null;
          return { ...p, votes: votes.filter((v) => v.pollId === p.id) };
        }),
        findMany: vi.fn().mockImplementation(async () =>
          Array.from(polls.values()).map((p) => ({
            ...p,
            votes: votes.filter((v) => v.pollId === p.id),
          })),
        ),
        update: vi.fn().mockImplementation(async ({ where, data }: any) => {
          const p = polls.get(where.id);
          Object.assign(p, data);
          return { ...p, votes: votes.filter((v) => v.pollId === p.id) };
        }),
      },
      chatPollVote: {
        findFirst: vi.fn().mockImplementation(async ({ where }: any) =>
          votes.find(
            (v) =>
              v.pollId === where.pollId &&
              v.optionId === where.optionId &&
              v.userId === where.userId,
          ) ?? null,
        ),
        delete: vi.fn().mockImplementation(async ({ where }: any) => {
          const idx = votes.findIndex((v) => v.id === where.id);
          if (idx >= 0) votes.splice(idx, 1);
        }),
        deleteMany: vi.fn().mockImplementation(async ({ where }: any) => {
          for (let i = votes.length - 1; i >= 0; i -= 1) {
            if (votes[i].pollId === where.pollId && votes[i].userId === where.userId) {
              votes.splice(i, 1);
            }
          }
        }),
        create: vi.fn().mockImplementation(async ({ data }: any) => {
          const row = { id: `vote-${votes.length + 1}`, ...data };
          votes.push(row);
          return row;
        }),
      },
    };

    const emitToChannel = vi.fn();
    const chatService = new ChatService(prismaMock);
    const mediaService = new CircleMediaService(prismaMock, chatService, { emitToChannel } as any);

    const pollMsg = await mediaService.createPoll('user-1', 'ch-1', {
      question: 'Best hackathon slot?',
      options: ['Friday 6 PM', 'Saturday 10 AM'],
      allowMultiple: false,
    });
    expect(pollMsg.messageType).toBe('POLL');
    expect(pollMsg.poll?.options).toHaveLength(2);
    expect(emitToChannel).toHaveBeenCalledWith('ch-1', 'newMessage', expect.anything());

    // User 2 votes option 1, then switches to option 2 (single-choice replacement)
    const afterFirst = await mediaService.votePoll('user-2', pollMsg.poll!.id, 'opt-1');
    expect(afterFirst?.totalVotes).toBe(1);
    expect(afterFirst?.options[0].votedByMe).toBe(true);

    const afterSwitch = await mediaService.votePoll('user-2', pollMsg.poll!.id, 'opt-2');
    expect(afterSwitch?.totalVotes).toBe(1);
    expect(afterSwitch?.options[0].voteCount).toBe(0);
    expect(afterSwitch?.options[1].voteCount).toBe(1);
    expect(afterSwitch?.options[1].votedByMe).toBe(true);

    // Non-creator cannot close
    await expect(mediaService.closePoll('user-2', pollMsg.poll!.id)).rejects.toThrow(
      ForbiddenException,
    );
    const closed = await mediaService.closePoll('user-1', pollMsg.poll!.id);
    expect(closed?.isClosed).toBe(true);

    await expect(mediaService.votePoll('user-1', pollMsg.poll!.id, 'opt-1')).rejects.toThrow(
      BadRequestException,
    );

    // Hydrate message returns metadata + poll cleanly
    const [hydrated] = await chatService.hydrateMessages(messages, 'user-2');
    expect(hydrated.messageType).toBe('POLL');
    expect(hydrated.poll?.totalVotes).toBe(1);
    expect(hydrated.poll?.options[1].votedByMe).toBe(true);
  });
});
