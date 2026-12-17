/**
 * @file circle-commerce.service.ts
 * @description Handles in-chat UPI payment requests (manual UTR verification and payment gateway orders) as well as channel event cards and RSVPs.
 * @architecture Called by `CircleCommerceController`; uses `PrismaService` (`chatPaymentRequest`, `chatEventCard`, `chatEventRsvp`, `campusEvent`, `syncedExternalEvent`, `channel`, `user`), `ChatService` for message creation and summaries, `ChatGateway` for WebSocket updates, and optional `FinanceService` for gateway checkout orders.
 */

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PaymentProviderType } from '@prisma/client';
import { PrismaService } from '../../prisma.service.js';
import { ChatGateway } from '../chat/chat.gateway.js';
import { ChatService } from '../chat/chat.service.js';
import { isSandboxEnabled } from '../finance/providers/payment-provider.interface.js';
import { FinanceService } from '../finance/services/finance.service.js';
import {
  CreateChatEventDto,
  CreatePaymentRequestDto,
  RsvpChatEventDto,
} from './dto/circle.dto.js';

// Matches standard UPI Virtual Payment Addresses (e.g., student@okaxis).
const UPI_VPA_REGEX = /^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z0-9]{2,32}$/;
// Matches alphanumeric UPI UTR / transaction reference numbers (8-32 chars).
const UTR_REGEX = /^[A-Za-z0-9]{8,32}$/;

/**
 * Coordinates peer-to-peer payment requests and interactive event cards within Circle channels.
 */
@Injectable()
export class CircleCommerceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatService: ChatService,
    private readonly chatGateway: ChatGateway,
    @Optional() private readonly financeService?: FinanceService,
  ) {}

  /** Resolves a display label for chat messages (`fullName`, `@username`, or `'Campus Peer'`). */
  private async resolveSenderName(userId: string): Promise<string> {
    const user = (this.prisma as any).user?.findUnique
      ? await (this.prisma as any).user.findUnique({
          where: { id: userId },
          select: { fullName: true, username: true },
        })
      : null;
    return (
      user?.fullName ||
      (user?.username ? `@${user.username}` : 'Campus Peer')
    );
  }

  /**
   * Validates UPI details, posts a `PAYMENT_REQUEST` chat message, persists the tracking record, and broadcasts it to the channel.
   */
  async createPaymentRequest(
    userId: string,
    channelId: string,
    dto: CreatePaymentRequestDto,
  ) {
    // Step 1: Validate UPI VPA, payee name, and confirm the requester can post in the channel.
    const upiId = dto.upiId.trim().toLowerCase();
    const payeeName = dto.payeeName.trim();
    if (!UPI_VPA_REGEX.test(upiId)) {
      throw new BadRequestException(
        'Enter a valid UPI ID (for example: name@okaxis or student@upi).',
      );
    }
    if (!payeeName) {
      throw new BadRequestException('Payee name is required.');
    }

    await this.chatService.assertChannelAccess(channelId, userId);

    // Step 2: Persist the backing chat message first so the payment request row links to `msg.id`.
    const senderName = await this.resolveSenderName(userId);
    const amountRupees = (dto.amountPaise / 100).toFixed(2);
    const note = dto.note?.trim() || null;
    const escrowContractId = dto.escrowContractId?.trim() || null;

    const msg = await this.chatService.createMessage({
      channelId,
      senderId: userId,
      senderName,
      content: `₹${amountRupees} UPI payment request${note ? ` — ${note}` : ''}`,
      messageType: 'PAYMENT_REQUEST',
      metadata: {
        upiId,
        payeeName,
        amountPaise: dto.amountPaise,
        currency: 'INR',
        note,
        escrowContractId,
      },
    });

    // Step 3: Store the PENDING payment request record and push the hydrated message over WebSocket.
    const repo = (this.prisma as any).chatPaymentRequest;
    if (!repo?.create) {
      throw new BadRequestException('Payment request storage is unavailable.');
    }

    const created = await repo.create({
      data: {
        channelId,
        messageId: msg.id,
        requesterId: userId,
        upiId,
        payeeName,
        amountPaise: dto.amountPaise,
        currency: 'INR',
        note,
        escrowContractId,
        status: 'PENDING',
      },
    });

    const hydratedMessage = {
      ...msg,
      messageType: 'PAYMENT_REQUEST',
      paymentRequest: this.chatService.formatPaymentRequestSummary(created),
    };

    this.chatGateway.emitToChannel?.(channelId, 'newMessage', hydratedMessage);
    return hydratedMessage;
  }

  /**
   * Step 1 of secure P2P UPI flow:
   * Payer transfers money in GPay/PhonePe/Paytm and submits the 12-digit UTR / Ref ID.
   * Status moves to VERIFICATION_PENDING — only the requester (payee) can confirm receipt.
   */
  async submitPaymentUtr(userId: string, paymentId: string, utrNumber: string) {
    // Step 1: Strip spaces from the pasted UTR and validate its alphanumeric length.
    const cleanUtr = utrNumber.trim().replace(/\s+/g, '');
    if (!UTR_REGEX.test(cleanUtr)) {
      throw new BadRequestException(
        'Enter a valid UPI UTR / Reference number (8–32 alphanumeric characters).',
      );
    }

    const repo = (this.prisma as any).chatPaymentRequest;
    const existing = await repo?.findUnique?.({ where: { id: paymentId } });
    if (!existing) {
      throw new NotFoundException('Payment request not found.');
    }
    await this.chatService.assertChannelAccess(existing.channelId, userId);

    if (existing.status === 'CANCELLED') {
      throw new BadRequestException('This payment request was cancelled.');
    }
    if (existing.status === 'PAID') {
      return this.chatService.formatPaymentRequestSummary(existing);
    }

    // Step 2: Move status to VERIFICATION_PENDING and notify channel listeners.
    const updated = await repo.update({
      where: { id: paymentId },
      data: {
        status: 'VERIFICATION_PENDING',
        utrNumber: cleanUtr,
        submittedById: userId,
        submittedAt: new Date(),
      },
    });

    const summary = this.chatService.formatPaymentRequestSummary(updated);
    this.chatGateway.emitToChannel?.(existing.channelId, 'circle:payment:updated', {
      channelId: existing.channelId,
      messageId: existing.messageId,
      paymentRequest: summary,
      actorUserId: userId,
    });
    return summary;
  }

  /**
   * Step 2 of secure P2P UPI flow:
   * Only the requester (payee who received the funds in their bank) can confirm PAID.
   */
  async markPaymentPaid(userId: string, paymentId: string) {
    const repo = (this.prisma as any).chatPaymentRequest;
    const existing = await repo?.findUnique?.({ where: { id: paymentId } });
    if (!existing) {
      throw new NotFoundException('Payment request not found.');
    }
    await this.chatService.assertChannelAccess(existing.channelId, userId);

    // Why: Only the requester (payee) can confirm bank receipt so payers cannot self-approve payments.
    if (existing.requesterId !== userId) {
      throw new ForbiddenException(
        'Only the payee (requester) can confirm receipt. Submit your UPI UTR reference so the payee can verify and confirm.',
      );
    }
    if (existing.status === 'CANCELLED') {
      throw new BadRequestException('This payment request was cancelled.');
    }
    if (existing.status === 'PAID') {
      return this.chatService.formatPaymentRequestSummary(existing);
    }

    const updated = await repo.update({
      where: { id: paymentId },
      data: {
        status: 'PAID',
        verifiedMethod: 'UTR_PAYEE_CONFIRMED',
        paidById: existing.submittedById || userId,
        paidAt: new Date(),
      },
    });

    const summary = this.chatService.formatPaymentRequestSummary(updated);
    this.chatGateway.emitToChannel?.(existing.channelId, 'circle:payment:updated', {
      channelId: existing.channelId,
      messageId: existing.messageId,
      paymentRequest: summary,
      actorUserId: userId,
    });
    return summary;
  }

  /**
   * Allows the payee to reject an unverified UTR submission, clearing UTR metadata and returning status to `PENDING`.
   */
  async rejectPaymentUtr(userId: string, paymentId: string) {
    const repo = (this.prisma as any).chatPaymentRequest;
    const existing = await repo?.findUnique?.({ where: { id: paymentId } });
    if (!existing) {
      throw new NotFoundException('Payment request not found.');
    }
    // Why: Only the payee who issued the payment request can reject a submitted UTR.
    if (existing.requesterId !== userId) {
      throw new ForbiddenException('Only the payee can reject a submitted UTR.');
    }
    if (existing.status === 'PAID') {
      throw new BadRequestException('Confirmed payments cannot be rejected.');
    }

    const updated = await repo.update({
      where: { id: paymentId },
      data: {
        status: 'PENDING',
        utrNumber: null,
        submittedById: null,
        submittedAt: null,
      },
    });

    const summary = this.chatService.formatPaymentRequestSummary(updated);
    this.chatGateway.emitToChannel?.(existing.channelId, 'circle:payment:updated', {
      channelId: existing.channelId,
      messageId: existing.messageId,
      paymentRequest: summary,
      actorUserId: userId,
    });
    return summary;
  }

  /**
   * Creates a live or sandbox Razorpay Route / Cashfree Easy Split order for an unpaid chat payment request.
   */
  async createChatGatewayOrder(
    userId: string,
    paymentId: string,
    provider?: 'RAZORPAY_ROUTE' | 'CASHFREE_EASY_SPLIT',
  ) {
    // Step 1: Verify the payment request exists, is unpaid, and FinanceService is wired up.
    const repo = (this.prisma as any).chatPaymentRequest;
    const existing = await repo?.findUnique?.({ where: { id: paymentId } });
    if (!existing) {
      throw new NotFoundException('Payment request not found.');
    }
    await this.chatService.assertChannelAccess(existing.channelId, userId);

    if (existing.status === 'PAID') {
      throw new BadRequestException('This payment request is already paid.');
    }
    if (existing.status === 'CANCELLED') {
      throw new BadRequestException('This payment request was cancelled.');
    }
    if (!this.financeService) {
      throw new BadRequestException('Payment gateway service is unavailable.');
    }

    // Step 2: Request a checkout order from FinanceService and save the provider order ID.
    const providerEnum =
      provider === 'CASHFREE_EASY_SPLIT'
        ? PaymentProviderType.CASHFREE_EASY_SPLIT
        : PaymentProviderType.RAZORPAY_ROUTE;

    const order = await this.financeService.createDirectGatewayOrder({
      amountMinor: BigInt(existing.amountPaise),
      currency: existing.currency || 'INR',
      receipt: `chat_${existing.id.slice(0, 12)}`,
      provider: providerEnum,
      notes: {
        chatPaymentId: existing.id,
        channelId: existing.channelId,
        userId,
        payeeUpi: existing.upiId,
        note: existing.note || 'Northstar Circle Payment',
      },
    });

    const updated = await repo.update({
      where: { id: paymentId },
      data: {
        gatewayProvider: providerEnum,
        gatewayOrderId: order.providerOrderId,
      },
    });

    const summary = this.chatService.formatPaymentRequestSummary(updated);
    this.chatGateway.emitToChannel?.(existing.channelId, 'circle:payment:updated', {
      channelId: existing.channelId,
      messageId: existing.messageId,
      paymentRequest: summary,
      actorUserId: userId,
    });

    return {
      paymentRequest: summary,
      order,
    };
  }

  /**
   * Marks a gateway-backed chat payment as `PAID` in sandbox/dev environments; blocked whenever live gateway keys are configured.
   */
  async captureSandboxChatGatewayOrder(userId: string, paymentId: string) {
    // Step 1: Check whether live gateway credentials are active for either provider.
    const isRazorpayLive =
      !isSandboxEnabled() &&
      Boolean(process.env.RAZORPAY_KEY_ID?.trim()) &&
      Boolean(process.env.RAZORPAY_KEY_SECRET?.trim());
    const isCashfreeLive =
      !isSandboxEnabled() &&
      Boolean(process.env.CASHFREE_APP_ID?.trim()) &&
      Boolean(process.env.CASHFREE_SECRET_KEY?.trim());

    const repo = (this.prisma as any).chatPaymentRequest;
    const existing = await repo?.findUnique?.({ where: { id: paymentId } });
    if (!existing) {
      throw new NotFoundException('Payment request not found.');
    }
    await this.chatService.assertChannelAccess(existing.channelId, userId);

    // Why: Block simulated captures in production/live-key mode so payments must settle via real webhooks.
    const providerIsLive =
      existing.gatewayProvider === 'CASHFREE_EASY_SPLIT'
        ? isCashfreeLive
        : isRazorpayLive;

    if (providerIsLive) {
      throw new ForbiddenException(
        'Sandbox capture is disabled while live payment gateway keys are active. Complete payment via checkout webhook.',
      );
    }
    if (!existing.gatewayOrderId) {
      throw new BadRequestException('Initialize a gateway order first.');
    }

    const updated = await repo.update({
      where: { id: paymentId },
      data: {
        status: 'PAID',
        verifiedMethod: 'SANDBOX_GATEWAY',
        gatewayPaymentId: `pay_sandbox_${Date.now()}`,
        paidById: userId,
        paidAt: new Date(),
      },
    });

    const summary = this.chatService.formatPaymentRequestSummary(updated);
    this.chatGateway.emitToChannel?.(existing.channelId, 'circle:payment:updated', {
      channelId: existing.channelId,
      messageId: existing.messageId,
      paymentRequest: summary,
      actorUserId: userId,
    });
    return summary;
  }

  /**
   * Cancels an unpaid payment request; restricted to the original requester.
   */
  async cancelPaymentRequest(userId: string, paymentId: string) {
    const repo = (this.prisma as any).chatPaymentRequest;
    const existing = await repo?.findUnique?.({ where: { id: paymentId } });
    if (!existing) {
      throw new NotFoundException('Payment request not found.');
    }
    // Why: Only the original requester can cancel an unpaid payment request.
    if (existing.requesterId !== userId) {
      throw new ForbiddenException('Only the requester can cancel this payment request.');
    }
    if (existing.status === 'PAID') {
      throw new BadRequestException('Paid requests cannot be cancelled.');
    }

    const updated = await repo.update({
      where: { id: paymentId },
      data: { status: 'CANCELLED' },
    });

    const summary = this.chatService.formatPaymentRequestSummary(updated);
    this.chatGateway.emitToChannel?.(existing.channelId, 'circle:payment:updated', {
      channelId: existing.channelId,
      messageId: existing.messageId,
      paymentRequest: summary,
      actorUserId: userId,
    });
    return summary;
  }

  /**
   * Validates event dates, posts an `EVENT` chat message, stores the event card with the creator RSVP'd `GOING`, and broadcasts it.
   */
  async createChatEvent(
    userId: string,
    channelId: string,
    dto: CreateChatEventDto,
  ) {
    // Step 1: Validate title, start/end timestamps, and channel access.
    const title = dto.title.trim();
    if (!title) {
      throw new BadRequestException('Event title is required.');
    }

    const startsAt = new Date(dto.startsAt);
    if (Number.isNaN(startsAt.getTime())) {
      throw new BadRequestException('Invalid event start date/time.');
    }

    let endsAt: Date | null = null;
    if (dto.endsAt) {
      const parsedEnd = new Date(dto.endsAt);
      if (Number.isNaN(parsedEnd.getTime())) {
        throw new BadRequestException('Invalid event end date/time.');
      }
      if (parsedEnd.getTime() < startsAt.getTime()) {
        throw new BadRequestException('Event end time must be after start time.');
      }
      endsAt = parsedEnd;
    }

    await this.chatService.assertChannelAccess(channelId, userId);

    // Step 2: Create the chat message card and attach the persisted ChatEventCard + creator RSVP.
    const senderName = await this.resolveSenderName(userId);
    const description = dto.description?.trim() || null;
    const location = dto.location?.trim() || null;

    const msg = await this.chatService.createMessage({
      channelId,
      senderId: userId,
      senderName,
      content: `📅 Event: ${title}${location ? ` @ ${location}` : ''}`,
      messageType: 'EVENT',
      metadata: {
        title,
        description,
        location,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt?.toISOString() ?? null,
      },
    });

    const repo = (this.prisma as any).chatEventCard;
    if (!repo?.create) {
      throw new BadRequestException('Event card storage is unavailable.');
    }

    const created = await repo.create({
      data: {
        channelId,
        messageId: msg.id,
        creatorId: userId,
        title,
        description,
        location,
        startsAt,
        endsAt,
        rsvps: {
          create: {
            userId,
            response: 'GOING',
          },
        },
      },
      include: { rsvps: true },
    });

    const hydratedMessage = {
      ...msg,
      messageType: 'EVENT',
      eventCard: this.chatService.formatEventCardSummary(created, userId),
    };

    this.chatGateway.emitToChannel?.(channelId, 'newMessage', hydratedMessage);
    return hydratedMessage;
  }

  /**
   * Upserts the caller's RSVP (`GOING`, `MAYBE`, or `NOT_GOING`) and broadcasts an anonymized count summary to the channel.
   */
  async rsvpChatEvent(userId: string, eventId: string, dto: RsvpChatEventDto) {
    const eventRepo = (this.prisma as any).chatEventCard;
    const rsvpRepo = (this.prisma as any).chatEventRsvp;
    if (!eventRepo?.findUnique || !rsvpRepo?.upsert) {
      throw new BadRequestException('Event RSVP storage is unavailable.');
    }

    const existing = await eventRepo.findUnique({ where: { id: eventId } });
    if (!existing) {
      throw new NotFoundException('Event not found.');
    }

    await this.chatService.assertChannelAccess(existing.channelId, userId);

    await rsvpRepo.upsert({
      where: { eventId_userId: { eventId, userId } },
      create: { eventId, userId, response: dto.response },
      update: { response: dto.response },
    });

    const updated = await eventRepo.findUnique({
      where: { id: eventId },
      include: { rsvps: true },
    });

    // Why: Return a caller-personalized summary while broadcasting a user-agnostic summary to the whole channel.
    const viewerSummary = this.chatService.formatEventCardSummary(updated, userId);
    const channelSummary = this.chatService.formatEventCardSummary(updated, undefined);

    this.chatGateway.emitToChannel?.(existing.channelId, 'circle:event:updated', {
      channelId: existing.channelId,
      messageId: existing.messageId,
      eventCard: channelSummary,
      actorUserId: userId,
    });

    return viewerSummary;
  }

  /**
   * Aggregates upcoming channel event cards, university campus events, and Gmail-synced external events for the user.
   */
  async listCircleEvents(userId: string) {
    const channelRepo = (this.prisma as any).channel;
    const chatEventRepo = (this.prisma as any).chatEventCard;
    const campusEventRepo = (this.prisma as any).campusEvent;
    const syncedRepo = (this.prisma as any).syncedExternalEvent;
    const userRepo = (this.prisma as any).user;

    // Step 1: Fetch the user's university scope and all unarchived channels they can access.
    const userRow = userRepo?.findUnique
      ? await userRepo.findUnique({
          where: { id: userId },
          select: { universityId: true },
        })
      : null;

    const accessibleChannels = channelRepo?.findMany
      ? await channelRepo.findMany({
          where: {
            isArchived: false,
            OR: [
              { createdById: 'system' },
              { createdById: userId },
              { members: { some: { userId } } },
            ],
          },
          select: { id: true, name: true, isDirect: true },
          take: 100,
        })
      : [];

    const channelMap = new Map<string, any>(
      (accessibleChannels || []).map((c: any) => [c.id, c]),
    );
    const channelIds = Array.from(channelMap.keys());

    // Step 2: Load channel events, campus events, and Gmail-synced events in parallel.
    const [chatEvents, campusEvents, gmailEvents] = await Promise.all([
      chatEventRepo?.findMany && channelIds.length > 0
        ? chatEventRepo.findMany({
            where: { channelId: { in: channelIds } },
            include: { rsvps: true },
            orderBy: { startsAt: 'asc' },
            take: 40,
          })
        : [],
      campusEventRepo?.findMany
        ? campusEventRepo.findMany({
            where: userRow?.universityId
              ? { universityId: userRow.universityId }
              : {},
            include: { interests: true },
            orderBy: { createdAt: 'desc' },
            take: 25,
          })
        : [],
      syncedRepo?.findMany
        ? syncedRepo.findMany({
            where: { userId },
            orderBy: { startsAt: 'desc' },
            take: 30,
          })
        : [],
    ]);

    return {
      chatEvents: (chatEvents || []).map((evt: any) => {
        const ch = channelMap.get(evt.channelId);
        return {
          ...this.chatService.formatEventCardSummary(evt, userId),
          channelId: evt.channelId,
          channelName: ch?.isDirect ? 'Direct Message' : `#${ch?.name || 'channel'}`,
        };
      }),
      campusEvents: (campusEvents || []).map((evt: any) => ({
        id: evt.id,
        title: evt.title,
        description: evt.description || '',
        eventDate: evt.eventDate || '',
        organizer: evt.organizer || 'Campus Office',
        isInterested: Array.isArray(evt.interests)
          ? evt.interests.some((i: any) => i.userId === userId)
          : false,
      })),
      gmailEvents: (gmailEvents || []).map((evt: any) => ({
        id: evt.id,
        externalId: evt.externalId,
        source: evt.source || 'gmail',
        title: evt.title,
        description: evt.description || '',
        venue: evt.venue || null,
        organizer: evt.organizer || 'Gmail',
        sourceUrl: evt.sourceUrl || null,
        startsAt: evt.startsAt,
        endsAt: evt.endsAt ?? null,
        isUnread: Boolean(evt.isUnread),
        syncedAt: evt.syncedAt,
      })),
    };
  }
}
