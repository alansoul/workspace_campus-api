import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ChatService } from '../../../src/modules/chat/chat.service.js';
import { ChatGateway } from '../../../src/modules/chat/chat.gateway.js';
import { CircleService } from '../../../src/modules/circle/circle.service.js';
import {
  ADAPTIVE_CALL_PRESETS,
  CircleCallsService,
} from '../../../src/modules/circle/circle-calls.service.js';

describe('Northstar Circle Phase 2 — Rich Messaging & Adaptive Cross-Device Calls', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.LIVEKIT_API_KEY = 'test-livekit-api-key';
    process.env.LIVEKIT_API_SECRET = 'test-livekit-api-secret-32-chars-minimum';
  });

  it('deduplicates idempotent clientMessageId sends and hydrates reactions, pins, and replies', async () => {
    const existingMsg = {
      id: 'msg-10',
      channelId: 'ch-1',
      senderId: 'user-1',
      senderName: 'Aarav',
      content: 'Retry safe payload',
      clientMessageId: 'outbox-uuid-1',
      replyToId: 'msg-parent',
      createdAt: new Date(),
    };

    const prismaMock = {
      channel: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ch-1',
          isDirect: false,
          createdById: 'system',
          members: [],
        }),
      },
      chatMessage: {
        findFirst: vi.fn().mockResolvedValue(existingMsg),
        create: vi.fn(),
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'msg-parent',
            senderId: 'user-2',
            senderName: 'Riya',
            content: 'Parent question',
            isDeleted: false,
          },
        ]),
      },
      messageReaction: {
        findMany: vi.fn().mockResolvedValue([
          { messageId: 'msg-10', userId: 'user-1', emoji: '👍' },
          { messageId: 'msg-10', userId: 'user-2', emoji: '👍' },
        ]),
      },
      pinnedMessage: {
        findMany: vi.fn().mockResolvedValue([{ messageId: 'msg-10', pinnedById: 'user-2' }]),
      },
      savedMessage: {
        findMany: vi.fn().mockResolvedValue([{ messageId: 'msg-10' }]),
      },
      messageReadReceipt: {
        findMany: vi.fn().mockResolvedValue([
          { messageId: 'msg-10', userId: 'user-2' },
          { messageId: 'msg-10', userId: 'user-3' },
        ]),
      },
    };

    const chatService = new ChatService(prismaMock as any);
    const result = await chatService.createMessage({
      channelId: 'ch-1',
      senderId: 'user-1',
      senderName: 'Aarav',
      content: 'Retry safe payload',
      clientMessageId: 'outbox-uuid-1',
    });

    expect(prismaMock.chatMessage.create).not.toHaveBeenCalled();
    expect(result.id).toBe('msg-10');
    expect(result.isPinned).toBe(true);
    expect(result.isSaved).toBe(true);
    expect(result.readByCount).toBe(2);
    expect(result.replyTo?.senderName).toBe('Riya');
    expect(result.reactionsSummary).toEqual([
      { emoji: '👍', count: 2, reactedByMe: true },
    ]);
  });

  it('toggles reactions, enforces channel ACL, saves bookmarks, and forwards cleanly', async () => {
    const gatewayMock = {
      emitToChannel: vi.fn(),
      emitToUser: vi.fn(),
    };

    const prismaMock = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ fullName: 'Aarav', email: 'a@campus.edu' }),
      },
      channel: {
        findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
          if (where.id === 'ch-open') {
            return { id: 'ch-open', isDirect: false, createdById: 'system', members: [] };
          }
          if (where.id === 'ch-secret') {
            return { id: 'ch-secret', isDirect: true, createdById: 'other', members: [] };
          }
          return { id: 'ch-target', isDirect: false, createdById: 'user-1', members: [{ userId: 'user-1' }] };
        }),
      },
      chatMessage: {
        findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
          if (where.id === 'msg-secret') {
            return { id: 'msg-secret', channelId: 'ch-secret', content: 'Private', isDeleted: false };
          }
          if (where.id === 'msg-deleted') {
            return { id: 'msg-deleted', channelId: 'ch-open', content: 'Deleted', isDeleted: true };
          }
          return {
            id: 'msg-1',
            channelId: 'ch-open',
            content: 'Notes shared!',
            fileUrl: '/api/chat/files/notes.pdf',
            fileType: 'PDF',
            fileName: 'notes.pdf',
            isDeleted: false,
          };
        }),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation(async ({ data }) => ({ id: 'msg-fwd-2', ...data })),
      },
      messageReaction: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'rx-1' }),
        findMany: vi.fn().mockResolvedValue([{ messageId: 'msg-1', userId: 'user-1', emoji: '🔥' }]),
      },
      savedMessage: {
        upsert: vi.fn().mockResolvedValue({ id: 'sav-1', userId: 'user-1', messageId: 'msg-1' }),
      },
    };

    const chatService = new ChatService(prismaMock as any);
    const circleService = new CircleService(prismaMock as any, chatService, gatewayMock as any);

    await expect(
      circleService.toggleReaction('user-1', 'msg-secret', '👍'),
    ).rejects.toThrow(ForbiddenException);

    const toggled = await circleService.toggleReaction('user-1', 'msg-1', '🔥');
    expect(toggled.active).toBe(true);
    expect(gatewayMock.emitToChannel).toHaveBeenCalledWith(
      'ch-open',
      'circle:reaction:updated',
      expect.objectContaining({ messageId: 'msg-1' }),
    );

    await expect(circleService.saveMessage('user-1', 'msg-deleted')).rejects.toThrow(
      NotFoundException,
    );
    const saved = await circleService.saveMessage('user-1', 'msg-1', 'Exam prep');
    expect(saved.id).toBe('sav-1');

    const forwarded = await circleService.forwardMessage('user-1', 'msg-1', 'ch-target');
    expect(forwarded.forwardedFromId).toBe('msg-1');
    expect(gatewayMock.emitToChannel).toHaveBeenCalledWith(
      'ch-target',
      'newMessage',
      expect.objectContaining({ id: 'msg-fwd-2', forwardedFromId: 'msg-1' }),
    );
  });

  it('respects privacy preferences for typing indicators and read receipts', async () => {
    const channelEmitMock = vi.fn();
    const prismaMock = {
      channel: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ch-1',
          isDirect: false,
          createdById: 'system',
          members: [],
        }),
      },
      circlePreference: {
        findUnique: vi.fn().mockResolvedValue({
          typingIndicatorsEnabled: false,
          readReceiptsEnabled: false,
        }),
      },
      messageReadReceipt: {
        upsert: vi.fn(),
      },
    };

    const chatService = new ChatService(prismaMock as any);
    const gateway = new ChatGateway({} as any, chatService);
    gateway.server = { to: vi.fn().mockReturnValue({ emit: vi.fn() }) } as any;

    const client = {
      id: 'sock-1',
      data: { user: { sub: 'user-1', email: 'a@campus.edu', fullName: 'Aarav' } },
      to: vi.fn().mockReturnValue({ emit: channelEmitMock }),
    } as any;

    const typingResult = await gateway.handleTypingStart(client, { channelId: 'ch-1' });
    expect(typingResult).toEqual({ suppressed: true });
    expect(channelEmitMock).not.toHaveBeenCalled();

    const readResult = await gateway.handleReadReceipt(client, {
      channelId: 'ch-1',
      messageId: 'm-1',
    });
    expect(readResult).toMatchObject({ recorded: false });
    expect(prismaMock.messageReadReceipt.upsert).not.toHaveBeenCalled();
  });

  it('issues device-bound LiveKit tokens, supports multi-device call handoff, and provides low/high bandwidth presets', async () => {
    const gatewayMock = {
      emitToUser: vi.fn(),
      emitToChannel: vi.fn(),
    };

    let activeSession = {
      id: 'sess-1',
      channelId: 'dm-12',
      roomName: 'campus-dm-12',
      mode: 'DIRECT_ONE_TO_ONE',
      initiatedById: 'user-1',
      isVideo: true,
      qualityMode: 'LOW_BANDWIDTH',
      status: 'ACTIVE',
    };

    const prismaMock = {
      channel: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'dm-12',
          isDirect: true,
          createdById: 'user-1',
          members: [{ userId: 'user-1' }, { userId: 'user-2' }],
        }),
        findMany: vi.fn().mockResolvedValue([{ id: 'dm-12', name: 'dm:user-1:user-2', isDirect: true }]),
      },
      blockedUser: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
      callSession: {
        findFirst: vi.fn().mockImplementation(async () => activeSession),
        findUnique: vi.fn().mockImplementation(async () => activeSession),
        findMany: vi.fn().mockImplementation(async () => [
          {
            ...activeSession,
            participants: [
              { userId: 'user-1', deviceKey: 'laptop-win', platform: 'WINDOWS', networkProfile: 'LOW_BANDWIDTH', isOnHold: false },
              { userId: 'user-2', deviceKey: 'phone-ios', platform: 'IOS', networkProfile: 'HIGH_HD', isOnHold: false },
            ],
          },
        ]),
        create: vi.fn().mockResolvedValue(activeSession),
        update: vi.fn().mockImplementation(async ({ data }) => {
          activeSession = { ...activeSession, ...data };
          return activeSession;
        }),
      },
      callParticipant: {
        upsert: vi.fn().mockImplementation(async ({ create }) => ({ id: 'part-1', ...create })),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        count: vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(0),
      },
    };

    const chatService = new ChatService(prismaMock as any);
    const callsService = new CircleCallsService(
      prismaMock as any,
      chatService,
      gatewayMock as any,
    );

    const tokenRes = await callsService.issueCallToken(
      { sub: 'user-1', email: 'u1@campus.edu', role: 'STUDENT', universityId: null, fullName: 'User One' },
      'dm-12',
      { deviceKey: 'phone-android-1', platform: 'ANDROID', networkProfile: 'LOW_BANDWIDTH' },
    );

    expect(tokenRes.identity).toBe('user-1::phone-android-1');
    expect(tokenRes.networkProfile).toBe('LOW_BANDWIDTH');
    expect(tokenRes.adaptivePresets.LOW_BANDWIDTH.maxVideoBitrateBps).toBeLessThanOrEqual(250_000);
    expect(tokenRes.adaptivePresets.HIGH_HD.maxHeight).toBe(1080);
    expect(ADAPTIVE_CALL_PRESETS.LOW_BANDWIDTH.red).toBe(true);

    // Transfer from mobile to Windows desktop
    const transferRes = await callsService.transferCallToDevice(
      { sub: 'user-1', email: 'u1@campus.edu', role: 'STUDENT', universityId: null, fullName: 'User One' },
      'sess-1',
      { fromDeviceKey: 'phone-android-1', targetDeviceKey: 'laptop-win-1', platform: 'WINDOWS' },
    );
    expect(transferRes.identity).toBe('user-1::laptop-win-1');
    expect(gatewayMock.emitToUser).toHaveBeenCalledWith(
      'user-1',
      'circle:call:transferred',
      expect.objectContaining({ targetDeviceKey: 'laptop-win-1' }),
    );

    // First device leaves while peer still active -> session remains ACTIVE
    const partialLeave = await callsService.leaveCall('user-1', 'sess-1', {
      deviceKey: 'laptop-win-1',
    });
    expect(partialLeave.endedSession).toBe(false);

    // Last participant leaves -> session transitions to ENDED
    const finalLeave = await callsService.leaveCall('user-2', 'sess-1', {
      deviceKey: 'phone-ios',
    });
    expect(finalLeave.endedSession).toBe(true);
    expect(gatewayMock.emitToChannel).toHaveBeenCalledWith(
      'dm-12',
      'call:ended',
      expect.objectContaining({ sessionId: 'sess-1' }),
    );

    // Block enforcement prevents starting DM call
    prismaMock.blockedUser.findFirst.mockResolvedValue({ id: 'blk-1' });
    await expect(
      callsService.startOrJoinCall(
        { sub: 'user-1', email: 'u1@campus.edu', role: 'STUDENT', universityId: null, fullName: 'User One' },
        { channelId: 'dm-12' },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects empty sendMessage and rejects replyTo from another channel', async () => {
    const prismaMock = {
      channel: {
        findUnique: vi.fn().mockResolvedValue({ id: 'ch-1', isDirect: false, createdById: 'system', members: [] }),
      },
      chatMessage: {
        findUnique: vi.fn().mockResolvedValue({ id: 'msg-other', channelId: 'ch-other' }),
      },
    };
    const chatService = new ChatService(prismaMock as any);
    const circleService = new CircleService(prismaMock as any, chatService, {} as any);

    await expect(
      circleService.sendMessage('user-1', 'ch-1', { content: '   ' }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      circleService.sendMessage('user-1', 'ch-1', {
        content: 'Cross channel reply',
        replyToId: 'msg-other',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
