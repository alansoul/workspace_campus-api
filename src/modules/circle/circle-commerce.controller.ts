/**
 * @file circle-commerce.controller.ts
 * @description Authenticated REST controller for in-chat UPI payment requests, gateway checkout/sandbox capture, and Circle event cards & RSVPs.
 * @architecture Mounted at `/circle` behind `JwtAuthGuard`; delegates all business rules, gateway integration, and WebSocket broadcasts to `CircleCommerceService`.
 */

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

/**
 * Exposes endpoints for peer-to-peer payment requests and channel events inside Northstar Circle.
 */
@Controller('circle')
@UseGuards(JwtAuthGuard)
export class CircleCommerceController {
  constructor(private readonly commerceService: CircleCommerceService) {}

  /** Creates an in-chat UPI payment request card in the specified channel. */
  @Post('channels/:channelId/payments')
  createPaymentRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: CreatePaymentRequestDto,
  ) {
    return this.commerceService.createPaymentRequest(user.sub, channelId, body);
  }

  /** Submits a UPI UTR/reference number for a payment request so the payee can verify receipt. */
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

  /** Confirms receipt of funds by the payee and marks the payment request as `PAID`. */
  @Post('payments/:paymentId/confirm')
  confirmPaymentReceived(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
  ) {
    return this.commerceService.markPaymentPaid(user.sub, paymentId);
  }

  /** Alias endpoint for the payee to mark a payment request as `PAID`. */
  @Post('payments/:paymentId/mark-paid')
  markPaymentPaid(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
  ) {
    return this.commerceService.markPaymentPaid(user.sub, paymentId);
  }

  /** Rejects an invalid or unverified UTR submission and resets the payment request to `PENDING`. */
  @Post('payments/:paymentId/reject-utr')
  rejectPaymentUtr(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
  ) {
    return this.commerceService.rejectPaymentUtr(user.sub, paymentId);
  }

  /** Initializes a Razorpay Route or Cashfree Easy Split checkout order for an unpaid chat payment request. */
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

  /** Completes a gateway order in sandbox/test mode (blocked when live gateway credentials are active). */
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

  /** Cancels an unpaid payment request (only allowed by the original requester). */
  @Post('payments/:paymentId/cancel')
  cancelPaymentRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
  ) {
    return this.commerceService.cancelPaymentRequest(user.sub, paymentId);
  }

  /** Returns aggregated chat events, campus events, and synced Gmail events visible to the user. */
  @Get('events')
  listEvents(@CurrentUser() user: AuthenticatedUser) {
    return this.commerceService.listCircleEvents(user.sub);
  }

  /** Creates a new event card message in a channel and automatically RSVPs the creator as `GOING`. */
  @Post('channels/:channelId/events')
  createChatEvent(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: CreateChatEventDto,
  ) {
    return this.commerceService.createChatEvent(user.sub, channelId, body);
  }

  /** Records or updates the current user's RSVP response for an in-chat event card. */
  @Post('events/:eventId/rsvp')
  rsvpChatEvent(
    @CurrentUser() user: AuthenticatedUser,
    @Param('eventId') eventId: string,
    @Body() body: RsvpChatEventDto,
  ) {
    return this.commerceService.rsvpChatEvent(user.sub, eventId, body);
  }
}
