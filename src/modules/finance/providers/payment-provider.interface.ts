import * as crypto from 'crypto';
import { PaymentProviderType } from '@prisma/client';

export interface CreateOrderInput {
  amountMinor: bigint;
  currency: string;
  receipt: string;
  notes: Record<string, string>;
}

export interface CreateOrderResult {
  providerOrderId: string;
  isSandbox: boolean;
  checkoutPayload: Record<string, unknown>;
}

export interface ParsedWebhookEvent {
  externalEventId: string;
  eventType: 'PAYMENT_CAPTURED' | 'PAYMENT_FAILED' | 'REFUND_PROCESSED' | 'IGNORED';
  providerOrderId?: string;
  providerPaymentId?: string;
  method?: string;
  amountMinor?: bigint;
  rawMeta: Record<string, unknown>;
}

export interface ExecuteTransferInput {
  paymentOrderId: string;
  linkedAccountId: string;
  amountMinor: bigint;
  currency: string;
}

export interface InitiatePayoutInput {
  payoutId: string;
  beneficiaryAccountId: string;
  amountMinor: bigint;
  currency: string;
}

export interface InitiateRefundInput {
  paymentOrderId: string;
  amountMinor: bigint;
  reason: string;
}

export interface PaymentProvider {
  readonly providerType: PaymentProviderType;
  createFundingOrder(input: CreateOrderInput): Promise<CreateOrderResult>;
  verifyWebhookSignature(
    rawBody: Buffer | string,
    signature: string | undefined,
    timestamp?: string,
  ): boolean;
  parseWebhookEvent(
    payload: Record<string, unknown>,
    headerEventId?: string,
  ): ParsedWebhookEvent;
  executeTransfer(input: ExecuteTransferInput): Promise<{ providerTransferId: string; settled: boolean }>;
  initiatePayout(input: InitiatePayoutInput): Promise<{ providerPayoutId: string; settled: boolean }>;
  initiateRefund(input: InitiateRefundInput): Promise<{ providerRefundId: string; processed: boolean }>;
}

/**
 * Constant-time signature comparison resilient to malformed lengths.
 */
export function safeCompareHmac(expected: string, provided: string | undefined): boolean {
  if (!provided) return false;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function isSandboxEnabled(): boolean {
  return process.env.FINANCE_SANDBOX_MODE !== 'false';
}
