import { Injectable } from '@nestjs/common';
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

@Injectable()
export class RazorpayProvider implements PaymentProvider {
  readonly providerType = PaymentProviderType.RAZORPAY_ROUTE;

  private getWebhookSecret(): string | null {
    if (process.env.RAZORPAY_WEBHOOK_SECRET) {
      return process.env.RAZORPAY_WEBHOOK_SECRET;
    }
    return process.env.NODE_ENV === 'production'
      ? null
      : 'dev-sandbox-razorpay-webhook-secret';
  }

  async createFundingOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
    const sandbox = isSandboxEnabled() || !process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET;
    const providerOrderId = `order_rzp_${crypto.randomBytes(6).toString('hex')}`;

    return {
      providerOrderId,
      isSandbox: sandbox,
      checkoutPayload: {
        gateway: 'RAZORPAY_ROUTE',
        orderId: providerOrderId,
        amountMinor: Number(input.amountMinor),
        currency: input.currency,
        keyId: process.env.RAZORPAY_KEY_ID || 'rzp_test_northstar_sandbox',
        receipt: input.receipt,
      },
    };
  }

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

  parseWebhookEvent(
    payload: Record<string, unknown>,
    headerEventId?: string,
  ): ParsedWebhookEvent {
    const event = String(payload.event || '');
    const nested = (payload.payload as Record<string, any> | undefined) ?? {};
    const paymentEntity = nested.payment?.entity as Record<string, any> | undefined;
    const refundEntity = nested.refund?.entity as Record<string, any> | undefined;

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

  async executeTransfer(_input: ExecuteTransferInput) {
    return {
      providerTransferId: `trf_rzp_${crypto.randomBytes(6).toString('hex')}`,
      settled: isSandboxEnabled(),
    };
  }

  async initiatePayout(_input: InitiatePayoutInput) {
    return {
      providerPayoutId: `pout_rzp_${crypto.randomBytes(6).toString('hex')}`,
      settled: isSandboxEnabled(),
    };
  }

  async initiateRefund(_input: InitiateRefundInput) {
    return {
      providerRefundId: `rfnd_rzp_${crypto.randomBytes(6).toString('hex')}`,
      processed: isSandboxEnabled(),
    };
  }
}
