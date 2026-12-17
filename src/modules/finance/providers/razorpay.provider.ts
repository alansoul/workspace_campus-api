/**
 * @file razorpay.provider.ts
 * @description Razorpay Route adapter for creating checkout orders, verifying/parsing webhooks, and executing transfers, payouts, and refunds.
 * @architecture Implements PaymentProvider for PaymentProviderType.RAZORPAY_ROUTE; invoked by FinanceService and AdminFinanceService; calls the Razorpay v1 REST API or returns sandbox stubs.
 */
import { BadGatewayException, Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import { PaymentProviderType } from '@prisma/client';
import {
  CreateOrderInput,
  CreateOrderResult,
  ExecuteTransferInput,
  InitiatePayoutInput,
  InitiateRefundInput,
  ParsedWebhookEvent,
  PaymentProvider,
  isSandboxEnabled,
  safeCompareHmac,
} from './payment-provider.interface.js';

/**
 * Payment gateway adapter for Razorpay Route.
 */
@Injectable()
export class RazorpayProvider implements PaymentProvider {
  readonly providerType = PaymentProviderType.RAZORPAY_ROUTE;

  /**
   * Checks whether sandbox mode is disabled and Razorpay live API credentials are configured.
   */
  private isLiveConfigured(): boolean {
    return (
      !isSandboxEnabled() &&
      Boolean(process.env.RAZORPAY_KEY_ID?.trim()) &&
      Boolean(process.env.RAZORPAY_KEY_SECRET?.trim())
    );
  }

  /**
   * Builds the HTTP Basic Authorization header from `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`.
   */
  private getAuthHeader(): string {
    const keyId = process.env.RAZORPAY_KEY_ID?.trim() || '';
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || '';
    return `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;
  }

  /**
   * Resolves the Razorpay webhook HMAC secret; in non-production, falls back to a deterministic dev secret for local sandbox testing.
   */
  private getWebhookSecret(): string | null {
    if (process.env.RAZORPAY_WEBHOOK_SECRET) {
      return process.env.RAZORPAY_WEBHOOK_SECRET;
    }
    return process.env.NODE_ENV === 'production'
      ? null
      : 'dev-sandbox-razorpay-webhook-secret';
  }

  /**
   * Creates a Razorpay order (or a synthetic sandbox order when live credentials are off) for client checkout.
   */
  async createFundingOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
    // Step 1: Short-circuit with a sandbox order payload when running in sandbox mode or without live keys.
    if (!this.isLiveConfigured()) {
      const providerOrderId = `order_rzp_${crypto.randomBytes(6).toString('hex')}`;
      return {
        providerOrderId,
        isSandbox: true,
        checkoutPayload: {
          gateway: 'RAZORPAY_ROUTE',
          orderId: providerOrderId,
          amountMinor: Number(input.amountMinor),
          currency: input.currency,
          keyId: process.env.RAZORPAY_KEY_ID || 'rzp_test_northstar_sandbox',
          receipt: input.receipt,
          isSandbox: true,
        },
      };
    }

    // Step 2: Call Razorpay /v1/orders; Razorpay accepts amounts directly in minor units (paise) and limits receipt to 40 chars.
    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: this.getAuthHeader(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        amount: Number(input.amountMinor),
        currency: input.currency || 'INR',
        receipt: input.receipt.slice(0, 40),
        notes: input.notes ?? {},
      }),
      signal: AbortSignal.timeout(12000),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new BadGatewayException(
        `Razorpay order creation failed (${response.status}): ${errText.slice(0, 200)}`,
      );
    }

    const order = (await response.json()) as {
      id: string;
      amount: number;
      currency: string;
      receipt?: string;
    };

    return {
      providerOrderId: order.id,
      isSandbox: false,
      checkoutPayload: {
        gateway: 'RAZORPAY_ROUTE',
        orderId: order.id,
        amountMinor: Number(order.amount ?? input.amountMinor),
        currency: order.currency || input.currency,
        keyId: process.env.RAZORPAY_KEY_ID!.trim(),
        receipt: order.receipt || input.receipt,
        isSandbox: false,
      },
    };
  }

  /**
   * Verifies a Razorpay webhook signature using hex-encoded HMAC-SHA256 over the raw request body.
   */
  verifyWebhookSignature(
    rawBody: Buffer | string,
    signature: string | undefined,
  ): boolean {
    const secret = this.getWebhookSecret();
    if (!secret || !signature) return false;
    const expectedHex = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest('hex');
    return safeCompareHmac(expectedHex, signature);
  }

  /**
   * Normalizes a Razorpay webhook JSON payload into Northstar's internal `ParsedWebhookEvent` format.
   */
  parseWebhookEvent(
    payload: Record<string, unknown>,
    headerEventId?: string,
  ): ParsedWebhookEvent {
    const event = String(payload.event || '');
    const nested = (payload.payload as Record<string, any> | undefined) ?? {};
    const paymentEntity = nested.payment?.entity as Record<string, any> | undefined;
    const refundEntity = nested.refund?.entity as Record<string, any> | undefined;

    // Step 1: Prefer Razorpay's `x-razorpay-event-id` header for idempotent deduplication, falling back to entity IDs.
    const externalEventId =
      headerEventId ||
      String(payload.event_id || paymentEntity?.id || refundEntity?.id || crypto.randomUUID());

    if (event === 'payment.captured') {
      return {
        externalEventId,
        eventType: 'PAYMENT_CAPTURED',
        providerOrderId: paymentEntity?.order_id ? String(paymentEntity.order_id) : undefined,
        providerPaymentId: paymentEntity?.id ? String(paymentEntity.id) : undefined,
        method: paymentEntity?.method ? String(paymentEntity.method) : 'upi',
        amountMinor:
          paymentEntity?.amount !== undefined ? BigInt(paymentEntity.amount) : undefined,
        rawMeta: payload,
      };
    }

    if (event === 'payment.failed') {
      return {
        externalEventId,
        eventType: 'PAYMENT_FAILED',
        providerOrderId: paymentEntity?.order_id ? String(paymentEntity.order_id) : undefined,
        providerPaymentId: paymentEntity?.id ? String(paymentEntity.id) : undefined,
        rawMeta: payload,
      };
    }

    if (event === 'refund.processed') {
      return {
        externalEventId,
        eventType: 'REFUND_PROCESSED',
        providerOrderId: refundEntity?.payment_id ? String(refundEntity.payment_id) : undefined,
        rawMeta: payload,
      };
    }

    return {
      externalEventId,
      eventType: 'IGNORED',
      rawMeta: payload,
    };
  }

  /**
   * Executes a Razorpay Route split transfer from a captured order to a linked freelancer account.
   */
  async executeTransfer(input: ExecuteTransferInput) {
    // Step 1: Fall back to a synthetic transfer reference in sandbox mode or if order/account IDs are absent.
    if (!this.isLiveConfigured() || !input.paymentOrderId || !input.linkedAccountId) {
      return {
        providerTransferId: `trf_rzp_${crypto.randomBytes(6).toString('hex')}`,
        settled: isSandboxEnabled(),
      };
    }

    // Step 2: Request immediate Route transfer (`on_hold: false`) against the captured Razorpay order.
    const res = await fetch(
      `https://api.razorpay.com/v1/orders/${encodeURIComponent(input.paymentOrderId)}/transfers`,
      {
        method: 'POST',
        headers: {
          Authorization: this.getAuthHeader(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          transfers: [
            {
              account: input.linkedAccountId,
              amount: Number(input.amountMinor),
              currency: input.currency || 'INR',
              on_hold: false,
            },
          ],
        }),
        signal: AbortSignal.timeout(12000),
      },
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new BadGatewayException(
        `Razorpay Route transfer failed (${res.status}): ${errText.slice(0, 200)}`,
      );
    }
    const json = (await res.json()) as { items?: Array<{ id?: string }> };
    return {
      providerTransferId: json.items?.[0]?.id || `trf_rzp_${crypto.randomBytes(6).toString('hex')}`,
      settled: true,
    };
  }

  /**
   * Generates a Razorpay payout reference; auto-marks settled only in sandbox mode (live payouts await external settlement).
   */
  async initiatePayout(_input: InitiatePayoutInput) {
    return {
      providerPayoutId: `pout_rzp_${crypto.randomBytes(6).toString('hex')}`,
      settled: isSandboxEnabled(),
    };
  }

  /**
   * Initiates a refund through Razorpay's `/v1/payments/:id/refund` endpoint (or returns a sandbox refund ID).
   */
  async initiateRefund(input: InitiateRefundInput) {
    if (!this.isLiveConfigured() || !input.paymentOrderId) {
      return {
        providerRefundId: `rfnd_rzp_${crypto.randomBytes(6).toString('hex')}`,
        processed: isSandboxEnabled(),
      };
    }

    const res = await fetch(
      `https://api.razorpay.com/v1/payments/${encodeURIComponent(input.paymentOrderId)}/refund`,
      {
        method: 'POST',
        headers: {
          Authorization: this.getAuthHeader(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: Number(input.amountMinor),
          notes: { reason: input.reason || 'Dispute / escrow refund' },
        }),
        signal: AbortSignal.timeout(12000),
      },
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new BadGatewayException(
        `Razorpay refund failed (${res.status}): ${errText.slice(0, 200)}`,
      );
    }
    const json = (await res.json()) as { id?: string };
    return {
      providerRefundId: json.id || `rfnd_rzp_${crypto.randomBytes(6).toString('hex')}`,
      processed: true,
    };
  }
}
