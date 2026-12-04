import { Body, Controller, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../iam/guards/jwt-auth.guard.js';
import { JwtAuthGuard } from '../iam/guards/jwt-auth.guard.js';
import { CircleCommerceService } from './circle-commerce.service.js';
import {
  CreateChatEventDto,
  CreatePaymentRequestDto,
  RsvpChatEventDto,
} from './dto/circle.dto.js';

@Controller('circle')
@UseGuards(JwtAuthGuard)
export class CircleCommerceController {
  constructor(private readonly commerceService: CircleCommerceService) {}

  @Post('channels/:channelId/payments')
  createPaymentRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: CreatePaymentRequestDto,
  ) {
    return this.commerceService.createPaymentRequest(user.sub, channelId, body);
  }

  @Post('payments/:paymentId/mark-paid')
  markPaymentPaid(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
  ) {
    return this.commerceService.markPaymentPaid(user.sub, paymentId);
  }

  @Post('payments/:paymentId/cancel')
  cancelPaymentRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
  ) {
    return this.commerceService.cancelPaymentRequest(user.sub, paymentId);
  }

  @Post('channels/:channelId/events')
  createChatEvent(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: CreateChatEventDto,
  ) {
    return this.commerceService.createChatEvent(user.sub, channelId, body);
  }

  @Post('events/:eventId/rsvp')
  rsvpChatEvent(
    @CurrentUser() user: AuthenticatedUser,
    @Param('eventId') eventId: string,
    @Body() body: RsvpChatEventDto,
  ) {
    return this.commerceService.rsvpChatEvent(user.sub, eventId, body);
  }
}
