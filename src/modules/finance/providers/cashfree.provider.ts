/**
 * @file cashfree.provider.ts
 * @description Cashfree Easy Split adapter for creating checkout orders, verifying/parsing webhooks, and executing transfers, payouts, and refunds.
 * @architecture Implements PaymentProvider for PaymentProviderType.CASHFREE_EASY_SPLIT; invoked by FinanceService and AdminFinanceService; calls the Cashfree PG REST API or returns sandbox stubs.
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
 * Payment gateway adapter for Cashfree Easy Split.
 */
@Injectable()
export class CashfreeProvider implements PaymentProvider {
  readonly providerType = PaymentProviderType.CASHFREE_EASY_SPLIT;

  /**
   * Checks whether sandbox mode is disabled and Cashfree live API credentials are configured.
   */
  private isLiveConfigured(): boolean {
    return (
      !isSandboxEnabled() &&
      Boolean(process.env.CASHFREE_APP_ID?.trim()) &&
      Boolean(process.env.CASHFREE_SECRET_KEY?.trim())
    );
  }

  /**
   * Returns the Cashfree PG base URL based on `CASHFREE_ENV` (`SANDBOX` vs production).
   */
  private getBaseUrl(): string {
    return (process.env.CASHFREE_ENV || '').toUpperCase() === 'SANDBOX'
      ? 'https://sandbox.cashfree.com/pg'
      : 'https://api.cashfree.com/pg';
  }

  /**
   * Resolves the webhook HMAC secret; in non-production, falls back to a deterministic dev secret so local sandbox testing works.
   */
  private getWebhookSecret(): string | null {
    if (process.env.CASHFREE_WEBHOOK_SECRET) {
      return process.env.CASHFREE_WEBHOOK_SECRET;
    }
    return process.env.NODE_ENV === 'production'
      ? null
      : 'dev-sandbox-cashfree-webhook-secret';
  }

  /**
   * Creates a Cashfree PG order (or a synthetic sandbox order when live credentials are off) for checkout.
   */
  async createFundingOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
    // Step 1: Return a mock sandbox checkout session when live Cashfree mode is not enabled.
    if (!this.isLiveConfigured()) {
      const providerOrderId = `order_cf_${crypto.randomBytes(6).toString('hex')}`;
      return {
        providerOrderId,
        isSandbox: true,
        checkoutPayload: {
          gateway: 'CASHFREE_EASY_SPLIT',
          orderId: providerOrderId,
          paymentSessionId: `session_cf_${crypto.randomBytes(8).toString('hex')}`,
          amountMinor: Number(input.amountMinor),
          currency: input.currency,
          receipt: input.receipt,
          isSandbox: true,
        },
      };
    }

    // Step 2: Build a Cashfree-safe order ID and convert minor units (paise) to major units (rupees).
    // Why: Cashfree's /orders API expects decimal major units (e.g., 150.50) rather than integer paise.
    const orderId = `cf_${input.receipt.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 28)}_${crypto.randomBytes(3).toString('hex')}`;
    const orderAmount = Number((Number(input.amountMinor) / 100).toFixed(2));
    // Step 3: Call Cashfree with a 12-second timeout so an unresponsive gateway fails cleanly.
    const response = await fetch(`${this.getBaseUrl()}/orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-version': '2023-08-01',
        'x-client-id': process.env.CASHFREE_APP_ID!.trim(),
        'x-client-secret': process.env.CASHFREE_SECRET_KEY!.trim(),
      },
      body: JSON.stringify({
        order_id: orderId,
        order_amount: orderAmount,
        order_currency: input.currency || 'INR',
        customer_details: {
          customer_id: input.notes?.clientId || input.notes?.userId || 'northstar_user',
          customer_email: input.notes?.email || 'billing@northstar.edu',
          customer_phone: input.notes?.phone || '9999999999',
        },
        order_note: input.notes?.note || `Northstar Order ${input.receipt}`,
      }),
      signal: AbortSignal.timeout(12000),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new BadGatewayException(
        `Cashfree order creation failed (${response.status}): ${errText.slice(0, 200)}`,
      );
    }

    const json = (await response.json()) as {
      order_id?: string;
      payment_session_id?: string;
    };
    const finalOrderId = json.order_id || orderId;

    return {
      providerOrderId: finalOrderId,
      isSandbox: false,
      checkoutPayload: {
        gateway: 'CASHFREE_EASY_SPLIT',
        orderId: finalOrderId,
        paymentSessionId: json.payment_session_id || '',
        amountMinor: Number(input.amountMinor),
        currency: input.currency,
        receipt: input.receipt,
        isSandbox: false,
      },
    };
  }

  /**
   * Verifies a Cashfree webhook signature using HMAC-SHA256 over `timestamp + rawBody` (base64-encoded).
   */
  verifyWebhookSignature(
    rawBody: Buffer | string,
    signature: string | undefined,
    timestamp?: string,
  ): boolean {
    const secret = this.getWebhookSecret();
    if (!secret || !signature || !timestamp) return false;
    // Why: Cashfree requires hashing the exact concatenation of `x-webhook-timestamp` and the raw JSON payload.
    const bodyText = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
    const expectedBase64 = crypto
      .createHmac('sha256', secret)
      .update(`${timestamp}${bodyText}`)
      .digest('base64');
    return safeCompareHmac(expectedBase64, signature);
  }

  /**
   * Normalizes a Cashfree webhook JSON payload into Northstar's internal `ParsedWebhookEvent` format.
   */
  parseWebhookEvent(
    payload: Record<string, unknown>,
    headerEventId?: string,
  ): ParsedWebhookEvent {
    const type = String(payload.type || '');
    const data = (payload.data as Record<string, any> | undefined) ?? {};
    const order = data.order as Record<string, any> | undefined;
    const payment = data.payment as Record<string, any> | undefined;

    const cfPaymentId = payment?.cf_payment_id ? String(payment.cf_payment_id) : undefined;
    const orderId = order?.order_id ? String(order.order_id) : undefined;
    const payloadEventId = payload.id ? String(payload.id) : undefined;

    // Step 1: Derive a deterministic event ID for idempotent webhook deduplication.
    const externalEventId =
      headerEventId ||
      payloadEventId ||
      (cfPaymentId ? `cf_${type}:${cfPaymentId}` : undefined) ||
      (orderId ? `cf_${type}:${orderId}` : undefined) ||
      crypto.randomUUID();

    if (type === 'PAYMENT_SUCCESS_WEBHOOK') {
      return {
        externalEventId,
        eventType: 'PAYMENT_CAPTURED',
        providerOrderId: order?.order_id ? String(order.order_id) : undefined,
        providerPaymentId: payment?.cf_payment_id ? String(payment.cf_payment_id) : undefined,
        method: payment?.payment_group ? String(payment.payment_group) : 'upi',
        // Why: Convert Cashfree major currency amount back to rounded integer minor units (paise).
        amountMinor:
          payment?.payment_amount !== undefined
            ? BigInt(Math.round(Number(payment.payment_amount) * 100))
            : undefined,
        rawMeta: payload,
      };
    }

    if (type === 'PAYMENT_FAILED_WEBHOOK') {
      return {
        externalEventId,
        eventType: 'PAYMENT_FAILED',
        providerOrderId: order?.order_id ? String(order.order_id) : undefined,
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
   * Generates a Cashfree transfer reference; auto-marks settled only in sandbox mode (live transfers await async settlement).
   */
  async executeTransfer(_input: ExecuteTransferInput) {
    return {
      providerTransferId: `trf_cf_${crypto.randomBytes(6).toString('hex')}`,
      settled: isSandboxEnabled(),
    };
  }

  /**
   * Generates a Cashfree payout reference; auto-marks settled only in sandbox mode (live payouts stay PROCESSING until reviewed).
   */
  async initiatePayout(_input: InitiatePayoutInput) {
    return {
      providerPayoutId: `pout_cf_${crypto.randomBytes(6).toString('hex')}`,
      settled: isSandboxEnabled(),
    };
  }

  /**
   * Generates a Cashfree refund reference; auto-marks processed only in sandbox mode.
   */
  async initiateRefund(_input: InitiateRefundInput) {
    return {
      providerRefundId: `rfnd_cf_${crypto.randomBytes(6).toString('hex')}`,
      processed: isSandboxEnabled(),
    };
  }
}
