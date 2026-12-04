import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { ChatGateway } from '../chat/chat.gateway.js';
import { ChatService } from '../chat/chat.service.js';
import {
  CreateChatEventDto,
  CreatePaymentRequestDto,
  RsvpChatEventDto,
} from './dto/circle.dto.js';

const UPI_VPA_REGEX = /^[a-zA-Z0-9.\-_]{2,64}@[a-zA-Z0-9]{2,32}$/;

@Injectable()
export class CircleCommerceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatService: ChatService,
    private readonly chatGateway: ChatGateway,
  ) {}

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

  async createPaymentRequest(
    userId: string,
    channelId: string,
    dto: CreatePaymentRequestDto,
  ) {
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

  async markPaymentPaid(userId: string, paymentId: string) {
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

    const updated = await repo.update({
      where: { id: paymentId },
      data: {
        status: 'PAID',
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

  async cancelPaymentRequest(userId: string, paymentId: string) {
    const repo = (this.prisma as any).chatPaymentRequest;
    const existing = await repo?.findUnique?.({ where: { id: paymentId } });
    if (!existing) {
      throw new NotFoundException('Payment request not found.');
    }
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

  async createChatEvent(
    userId: string,
    channelId: string,
    dto: CreateChatEventDto,
  ) {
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
}
