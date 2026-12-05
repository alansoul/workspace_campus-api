import { describe, expect, it, vi } from 'vitest';
import { ChatService } from '../../../src/modules/chat/chat.service.js';
import { CircleCommerceService } from '../../../src/modules/circle/circle-commerce.service.js';
import { CircleService } from '../../../src/modules/circle/circle.service.js';

describe('Northstar Circle Phases 6 & 7: UPI Payments, Events & Conversation Org', () => {
  it('creates UPI payment request with valid deep-link URI and marks it paid', async () => {
    let savedPayment: any = null;
    const prisma: any = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ fullName: 'Aarav Sharma', username: 'aarav' }),
      },
      chatMessage: {
        create: vi.fn().mockResolvedValue({
          id: 'msg-pay-1',
          channelId: 'ch-1',
          senderId: 'user-1',
          senderName: 'Aarav Sharma',
          content: '₹499.00 UPI payment request — Lab Kit Split',
          messageType: 'PAYMENT_REQUEST',
          createdAt: new Date(),
        }),
      },
      chatPaymentRequest: {
        create: vi.fn().mockImplementation(async ({ data }) => {
          savedPayment = {
            id: 'pay-1',
            ...data,
            paidById: null,
            paidAt: null,
            createdAt: new Date(),
          };
          return savedPayment;
        }),
        findUnique: vi.fn().mockImplementation(async () => savedPayment),
        update: vi.fn().mockImplementation(async ({ data }) => {
          savedPayment = { ...savedPayment, ...data };
          return savedPayment;
        }),
      },
    };

    const chatService = new ChatService(prisma);
    vi.spyOn(chatService, 'assertChannelAccess').mockResolvedValue(undefined as any);
    const gateway: any = { emitToChannel: vi.fn() };
    const commerce = new CircleCommerceService(prisma, chatService, gateway);

    // Invalid UPI should reject
    await expect(
      commerce.createPaymentRequest('user-1', 'ch-1', {
        upiId: 'not-a-upi-id',
        payeeName: 'Aarav Sharma',
        amountPaise: 49900,
      }),
    ).rejects.toThrow(/valid UPI ID/i);

    const created = await commerce.createPaymentRequest('user-1', 'ch-1', {
      upiId: 'aarav@okaxis',
      payeeName: 'Aarav Sharma',
      amountPaise: 49900,
      note: 'Lab Kit Split',
      escrowContractId: 'escrow-42',
    });

    expect(created.messageType).toBe('PAYMENT_REQUEST');
    expect(created.paymentRequest.amountRupees).toBe('499.00');
    expect(created.paymentRequest.upiUri).toContain('upi://pay?');
    expect(created.paymentRequest.upiUri).toContain('pa=aarav%40okaxis');
    expect(created.paymentRequest.upiUri).toContain('am=499.00');
    expect(created.paymentRequest.escrowContractId).toBe('escrow-42');
    expect(gateway.emitToChannel).toHaveBeenCalledWith('ch-1', 'newMessage', expect.anything());

    // Non-requester cannot cancel OR fake-confirm PAID
    await expect(commerce.cancelPaymentRequest('user-2', 'pay-1')).rejects.toThrow(
      /Only the requester/i,
    );
    await expect(commerce.markPaymentPaid('user-2', 'pay-1')).rejects.toThrow(
      /Only the payee/i,
    );

    // Payer submits 12-digit UPI UTR -> VERIFICATION_PENDING
    const submitted = await commerce.submitPaymentUtr('user-2', 'pay-1', '428910445566');
    expect(submitted.status).toBe('VERIFICATION_PENDING');
    expect(submitted.utrNumber).toBe('428910445566');
    expect(submitted.submittedById).toBe('user-2');

    // Requester (payee) confirms receipt -> PAID
    const paid = await commerce.markPaymentPaid('user-1', 'pay-1');
    expect(paid.status).toBe('PAID');
    expect(paid.verifiedMethod).toBe('UTR_PAYEE_CONFIRMED');
    expect(paid.paidById).toBe('user-2');
    expect(gateway.emitToChannel).toHaveBeenCalledWith(
      'ch-1',
      'circle:payment:updated',
      expect.objectContaining({ messageId: 'msg-pay-1' }),
    );
  });

  it('creates an interactive campus event card and updates live RSVP counts', async () => {
    const rsvps: Array<{ userId: string; response: string }> = [];
    let savedEvent: any = null;
    const prisma: any = {
      user: {
        findUnique: vi.fn().mockResolvedValue({ fullName: 'Priya Nair', username: 'priya' }),
      },
      chatMessage: {
        create: vi.fn().mockResolvedValue({
          id: 'msg-evt-1',
          channelId: 'ch-1',
          senderId: 'user-1',
          senderName: 'Priya Nair',
          content: '📅 Event: Hackathon Pitch Night @ Main Auditorium',
          messageType: 'EVENT',
          createdAt: new Date(),
        }),
      },
      chatEventCard: {
        create: vi.fn().mockImplementation(async ({ data }) => {
          rsvps.push({ userId: 'user-1', response: 'GOING' });
          savedEvent = {
            id: 'evt-1',
            channelId: data.channelId,
            messageId: data.messageId,
            creatorId: data.creatorId,
            title: data.title,
            description: data.description,
            location: data.location,
            startsAt: data.startsAt,
            endsAt: data.endsAt,
            createdAt: new Date(),
            rsvps,
          };
          return savedEvent;
        }),
        findUnique: vi.fn().mockImplementation(async () => ({ ...savedEvent, rsvps: [...rsvps] })),
      },
      chatEventRsvp: {
        upsert: vi.fn().mockImplementation(async ({ where, create, update }) => {
          const uid = where.eventId_userId.userId;
          const idx = rsvps.findIndex((r) => r.userId === uid);
          if (idx >= 0) rsvps[idx] = { userId: uid, response: update.response };
          else rsvps.push({ userId: uid, response: create.response });
          return { eventId: 'evt-1', userId: uid, response: update.response };
        }),
      },
    };

    const chatService = new ChatService(prisma);
    vi.spyOn(chatService, 'assertChannelAccess').mockResolvedValue(undefined as any);
    const gateway: any = { emitToChannel: vi.fn() };
    const commerce = new CircleCommerceService(prisma, chatService, gateway);

    const created = await commerce.createChatEvent('user-1', 'ch-1', {
      title: 'Hackathon Pitch Night',
      location: 'Main Auditorium',
      startsAt: '2026-12-10T18:00:00.000Z',
    });

    expect(created.messageType).toBe('EVENT');
    expect(created.eventCard.goingCount).toBe(1);
    expect(created.eventCard.myResponse).toBe('GOING');

    const afterRsvp = await commerce.rsvpChatEvent('user-2', 'evt-1', {
      response: 'MAYBE',
    });
    expect(afterRsvp.goingCount).toBe(1);
    expect(afterRsvp.maybeCount).toBe(1);
    expect(afterRsvp.myResponse).toBe('MAYBE');
    expect(gateway.emitToChannel).toHaveBeenCalledWith(
      'ch-1',
      'circle:event:updated',
      expect.objectContaining({ messageId: 'msg-evt-1' }),
    );
  });

  it('persists conversation pin/favorite/archive/theme state and sorts pinned first with unread counts', async () => {
    const stateStore = new Map<string, any>();
    stateStore.set('ch-2', {
      userId: 'user-1',
      channelId: 'ch-2',
      isPinned: true,
      isFavorite: true,
      isArchived: false,
      isMuted: false,
      chatTheme: 'emerald',
    });

    const now = Date.now();
    const prisma: any = {
      channel: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'ch-1', name: 'general', members: [], messages: [], createdAt: new Date(now - 5000) },
          { id: 'ch-2', name: 'project-alpha', members: [], messages: [], createdAt: new Date(now - 4000) },
        ]),
      },
      blockedUser: { findMany: vi.fn().mockResolvedValue([]) },
      conversationUserState: {
        findMany: vi.fn().mockImplementation(async () => Array.from(stateStore.values())),
        upsert: vi.fn().mockImplementation(async ({ where, create, update }) => {
          const cid = where.userId_channelId.channelId;
          const prev = stateStore.get(cid);
          const next = prev ? { ...prev, ...update } : create;
          stateStore.set(cid, next);
          return next;
        }),
      },
      messageReadReceipt: {
        findMany: vi.fn().mockResolvedValue([
          { channelId: 'ch-1', readAt: new Date(now - 2000) },
        ]),
      },
      chatMessage: {
        findMany: vi.fn().mockResolvedValue([
          { channelId: 'ch-1', createdAt: new Date(now - 1000) },
          { channelId: 'ch-1', createdAt: new Date(now - 500) },
        ]),
      },
    };

    const chatService: any = {
      getDirectConversations: vi.fn().mockResolvedValue([]),
      assertChannelAccess: vi.fn().mockResolvedValue(undefined),
    };
    const gateway: any = {};
    const circleService = new CircleService(prisma, chatService, gateway);

    const listed = await circleService.listConversations('user-1');
    expect(listed.channels[0].id).toBe('ch-2'); // Pinned channel sorted first
    expect(listed.channels[0].userState.isFavorite).toBe(true);
    expect(listed.channels[0].userState.chatTheme).toBe('emerald');
    expect(listed.channels[1].id).toBe('ch-1');
    expect(listed.channels[1].unreadCount).toBe(2);

    const updated = await circleService.updateConversationState('user-1', 'ch-1', {
      isArchived: true,
      chatTheme: 'midnight',
    });
    expect(updated.isArchived).toBe(true);
    expect(updated.chatTheme).toBe('midnight');
  });
});
