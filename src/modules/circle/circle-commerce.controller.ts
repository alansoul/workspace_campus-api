import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../iam/guards/jwt-auth.guard.js';
import { JwtAuthGuard } from '../iam/guards/jwt-auth.guard.js';
import { CircleCommerceService } from './circle-commerce.service.js';
import {
  CreateChatEventDto,
  CreateChatGatewayOrderDto,
  CreatePaymentRequestDto,
  RsvpChatEventDto,
  SubmitPaymentUtrDto,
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

  @Post('payments/:paymentId/submit-utr')
  submitPaymentUtr(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
    @Body() body: SubmitPaymentUtrDto,
  ) {
    return this.commerceService.submitPaymentUtr(
      user.sub,
      paymentId,
      body.utrNumber,
    );
  }

  @Post('payments/:paymentId/confirm')
  confirmPaymentReceived(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
  ) {
    return this.commerceService.markPaymentPaid(user.sub, paymentId);
  }

  @Post('payments/:paymentId/mark-paid')
  markPaymentPaid(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
  ) {
    return this.commerceService.markPaymentPaid(user.sub, paymentId);
  }

  @Post('payments/:paymentId/reject-utr')
  rejectPaymentUtr(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
  ) {
    return this.commerceService.rejectPaymentUtr(user.sub, paymentId);
  }

  @Post('payments/:paymentId/gateway-order')
  createChatGatewayOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
    @Body() body: CreateChatGatewayOrderDto,
  ) {
    return this.commerceService.createChatGatewayOrder(
      user.sub,
      paymentId,
      body?.provider,
    );
  }

  @Post('payments/:paymentId/sandbox-capture')
  captureSandboxChatGatewayOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
  ) {
    return this.commerceService.captureSandboxChatGatewayOrder(
      user.sub,
      paymentId,
    );
  }

  @Post('payments/:paymentId/cancel')
  cancelPaymentRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
  ) {
    return this.commerceService.cancelPaymentRequest(user.sub, paymentId);
  }

  @Get('events')
  listEvents(@CurrentUser() user: AuthenticatedUser) {
    return this.commerceService.listCircleEvents(user.sub);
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
