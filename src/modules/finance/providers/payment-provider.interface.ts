/**
 * @file payment-provider.interface.ts
 * @description Shared contracts, normalized webhook types, and security helpers for payment gateway integrations.
 * @architecture Implemented by RazorpayProvider and CashfreeProvider; consumed by FinanceService and AdminFinanceService so business logic stays gateway-agnostic.
 */
import * as crypto from 'crypto';
import { PaymentProviderType } from '@prisma/client';

/**
 * Input required to create a payment checkout order at an external gateway.
 */
export interface CreateOrderInput {
  amountMinor: bigint;
  currency: string;
  receipt: string;
  notes: Record<string, string>;
}

/**
 * Normalized gateway response returned after creating a funding order.
 */
export interface CreateOrderResult {
  providerOrderId: string;
  isSandbox: boolean;
  checkoutPayload: Record<string, unknown>;
}

/**
 * Gateway-agnostic representation of an incoming webhook notification.
 */
export interface ParsedWebhookEvent {
  externalEventId: string;
  eventType: 'PAYMENT_CAPTURED' | 'PAYMENT_FAILED' | 'REFUND_PROCESSED' | 'IGNORED';
  providerOrderId?: string;
  providerPaymentId?: string;
  method?: string;
  amountMinor?: bigint;
  rawMeta: Record<string, unknown>;
}

/**
 * Input for splitting/transferring captured escrow funds to a linked freelancer account.
 */
export interface ExecuteTransferInput {
  paymentOrderId: string;
  linkedAccountId: string;
  amountMinor: bigint;
  currency: string;
}

/**
 * Input for sending an approved withdrawal to a beneficiary's registered payout account.
 */
export interface InitiatePayoutInput {
  payoutId: string;
  beneficiaryAccountId: string;
  amountMinor: bigint;
  currency: string;
}

/**
 * Input for refunding a previously captured escrow payment back to the client.
 */
export interface InitiateRefundInput {
  paymentOrderId: string;
  amountMinor: bigint;
  reason: string;
}

/**
 * Common adapter interface that every payment gateway provider must implement.
 */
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
  // Why: crypto.timingSafeEqual throws RangeError if buffer lengths differ, so check length first.
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Returns true unless `FINANCE_SANDBOX_MODE` is explicitly set to `'false'`, keeping local/dev environments safe by default.
 */
export function isSandboxEnabled(): boolean {
  return process.env.FINANCE_SANDBOX_MODE !== 'false';
}
