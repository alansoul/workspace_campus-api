/**
 * @file webhooks.controller.ts
 * @description Public webhook endpoints receiving payment lifecycle callbacks from Razorpay Route and Cashfree Easy Split.
 * @architecture Mounted at `/finance/webhooks`; skips `JwtAuthGuard` because gateways authenticate via cryptographic HMAC headers verified inside `FinanceService.handleWebhook`.
 */
import { Controller, Headers, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { PaymentProviderType } from '@prisma/client';
import { FinanceService } from '../services/finance.service.js';

/** Express Request augmented with the unparsed `rawBody` Buffer required for exact HMAC verification. */
type RawBodyRequest = Request & { rawBody?: Buffer };

/**
 * Handles inbound payment-gateway webhook deliveries and passes raw payloads for signature checks and idempotent capture.
 */
@Controller('finance/webhooks')
export class WebhooksController {
  constructor(private readonly financeService: FinanceService) {}

  /**
   * Receives Razorpay Route webhook events and verifies `x-razorpay-signature` over the raw request bytes.
   */
  @Post('razorpay')
  @HttpCode(HttpStatus.OK)
  async handleRazorpayWebhook(
    @Req() req: RawBodyRequest,
    @Headers('x-razorpay-signature') signature?: string,
    @Headers('x-razorpay-event-id') eventId?: string,
  ) {
    // Why: HMAC verification requires the exact byte-for-byte request payload; re-serialize req.body only as a fallback.
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    return this.financeService.handleWebhook(
      PaymentProviderType.RAZORPAY_ROUTE,
      rawBody,
      signature,
      eventId,
    );
  }

  /**
   * Receives Cashfree webhook events and verifies `x-webhook-signature` using `x-webhook-timestamp` and raw bytes.
   */
  @Post('cashfree')
  @HttpCode(HttpStatus.OK)
  async handleCashfreeWebhook(
    @Req() req: RawBodyRequest,
    @Headers('x-webhook-signature') signature?: string,
    @Headers('x-webhook-timestamp') timestamp?: string,
    @Headers('x-webhook-id') eventId?: string,
  ) {
    // Why: HMAC verification requires the exact byte-for-byte request payload; re-serialize req.body only as a fallback.
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    return this.financeService.handleWebhook(
      PaymentProviderType.CASHFREE_EASY_SPLIT,
      rawBody,
      signature,
      eventId,
      timestamp,
    );
  }
}
