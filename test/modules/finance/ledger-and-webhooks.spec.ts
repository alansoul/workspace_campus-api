import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as crypto from 'crypto';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import {
  LedgerAccountType,
  LedgerDirection,
  MilestoneStatus,
  PaymentOrderStatus,
  PaymentProviderType,
  WebhookProcessingState,
} from '@prisma/client';
import { LedgerService } from '../../../src/modules/finance/services/ledger.service.js';
import { RazorpayProvider } from '../../../src/modules/finance/providers/razorpay.provider.js';
import { CashfreeProvider } from '../../../src/modules/finance/providers/cashfree.provider.js';
import { FinanceService } from '../../../src/modules/finance/services/finance.service.js';

describe('Northstar Task 5: Double-Entry Ledger, Dual Payment Providers & Signed Webhooks', () => {
  const mockPrisma = {
    ledgerAccount: { findUnique: vi.fn(), create: vi.fn() },
    ledgerTransaction: { findUnique: vi.fn(), create: vi.fn() },
    ledgerEntry: { aggregate: vi.fn(), findMany: vi.fn() },
    milestone: {
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      count: vi.fn(),
    },
    contract: { update: vi.fn() },
    payment: {
      findUnique: vi.fn(),
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    paymentAttempt: { create: vi.fn() },
    providerWebhookEvent: { findUnique: vi.fn(), create: vi.fn() },
    providerAccount: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn() },
    transfer: { create: vi.fn() },
    invoice: { create: vi.fn() },
    payout: { create: vi.fn(), findMany: vi.fn() },
    freelancerProfile: { updateMany: vi.fn() },
    clientProfile: { updateMany: vi.fn() },
    auditLog: { create: vi.fn() },
    $transaction: vi.fn(),
  } as any;

  let ledgerService: LedgerService;
  let razorpayProvider: RazorpayProvider;
  let cashfreeProvider: CashfreeProvider;
  let financeService: FinanceService;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RAZORPAY_WEBHOOK_SECRET = 'test_rzp_webhook_secret_123';
    process.env.CASHFREE_WEBHOOK_SECRET = 'test_cf_webhook_secret_456';
    mockPrisma.$transaction.mockImplementation(async (cb: (tx: any) => Promise<unknown>) =>
      cb(mockPrisma),
    );
    ledgerService = new LedgerService(mockPrisma);
    razorpayProvider = new RazorpayProvider();
    cashfreeProvider = new CashfreeProvider();
    financeService = new FinanceService(
      mockPrisma,
      ledgerService,
      razorpayProvider,
      cashfreeProvider,
    );
  });

  it('enforces double-entry DEBIT === CREDIT equality and idempotency keys', async () => {
    await expect(
      ledgerService.recordBalancedTransaction(mockPrisma, {
        idempotencyKey: 'tx-unbalanced',
        referenceType: 'PAYMENT',
        referenceId: 'pay-1',
        description: 'Unbalanced transaction test',
        postings: [
          {
            accountCode: 'ESCROW_ASSET:INR',
            accountType: LedgerAccountType.ASSET,
            direction: LedgerDirection.DEBIT,
            amountMinor: BigInt(10000),
            currency: 'INR',
          },
          {
            accountCode: 'ESCROW_LIABILITY:INR',
            accountType: LedgerAccountType.LIABILITY,
            direction: LedgerDirection.CREDIT,
            amountMinor: BigInt(9500),
            currency: 'INR',
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    // Duplicate idempotency key returns existing transaction without re-writing
    mockPrisma.ledgerTransaction.findUnique.mockResolvedValueOnce({
      id: 'ltx-existing',
      idempotencyKey: 'tx-dup',
    });

    const dup = await ledgerService.recordBalancedTransaction(mockPrisma, {
      idempotencyKey: 'tx-dup',
      referenceType: 'PAYMENT',
      referenceId: 'pay-1',
      description: 'Idempotent replay',
      postings: [
        {
          accountCode: 'ESCROW_ASSET:INR',
          accountType: LedgerAccountType.ASSET,
          direction: LedgerDirection.DEBIT,
          amountMinor: BigInt(10000),
          currency: 'INR',
        },
        {
          accountCode: 'ESCROW_LIABILITY:INR',
          accountType: LedgerAccountType.LIABILITY,
          direction: LedgerDirection.CREDIT,
          amountMinor: BigInt(10000),
          currency: 'INR',
        },
      ],
    });
    expect(dup.id).toBe('ltx-existing');
    expect(mockPrisma.ledgerTransaction.create).not.toHaveBeenCalled();
  });

  it('verifies HMAC signatures for Razorpay & Cashfree webhooks and deduplicates replays', async () => {
    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_rzp_123',
            order_id: 'order_rzp_001',
            amount: 500000,
            currency: 'INR',
            method: 'upi',
          },
        },
      },
    };
    const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');

    await expect(
      financeService.handleWebhook(
        PaymentProviderType.RAZORPAY_ROUTE,
        rawBody,
        'forged-invalid-signature',
        'evt-001',
      ),
    ).rejects.toThrow(UnauthorizedException);
    expect(mockPrisma.payment.update).not.toHaveBeenCalled();

    // Valid Cashfree signature check
    const cfBody = '{"type":"PAYMENT_SUCCESS_WEBHOOK","data":{"order":{"order_id":"cf_1"}}}';
    const cfTs = '1764600000';
    const cfSig = crypto
      .createHmac('sha256', 'test_cf_webhook_secret_456')
      .update(`${cfTs}${cfBody}`)
      .digest('base64');
    expect(cashfreeProvider.verifyWebhookSignature(cfBody, cfSig, cfTs)).toBe(true);

    // Valid Razorpay webhook moves Payment -> CAPTURED & Milestone -> FUNDED
    const validSig = crypto
      .createHmac('sha256', 'test_rzp_webhook_secret_123')
      .update(rawBody)
      .digest('hex');

    mockPrisma.providerWebhookEvent.findUnique.mockResolvedValueOnce(null);
    mockPrisma.payment.findUnique.mockResolvedValueOnce({
      id: 'pay-db-1',
      milestoneId: 'ms-1',
      clientId: 'u-client',
      providerOrderId: 'order_rzp_001',
      amountMinor: BigInt(500000),
      currency: 'INR',
      status: PaymentOrderStatus.PENDING,
      milestone: { id: 'ms-1', status: MilestoneStatus.FUNDING_PENDING },
    });
    mockPrisma.ledgerTransaction.findUnique.mockResolvedValueOnce(null);
    mockPrisma.ledgerAccount.findUnique
      .mockResolvedValueOnce({ id: 'acc-asset' })
      .mockResolvedValueOnce({ id: 'acc-escrow' });
    mockPrisma.ledgerTransaction.create.mockResolvedValueOnce({ id: 'ltx-1' });

    const processed = await financeService.handleWebhook(
      PaymentProviderType.RAZORPAY_ROUTE,
      rawBody,
      validSig,
      'evt-rzp-001',
    );
    expect(processed.status).toBe('processed');
    expect(mockPrisma.milestone.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ms-1' },
        data: { status: MilestoneStatus.FUNDED },
      }),
    );

    // Replay with same externalEventId is ignored idempotently
    mockPrisma.providerWebhookEvent.findUnique.mockResolvedValueOnce({
      id: 'wh-1',
      externalEventId: 'evt-rzp-001',
      processingState: WebhookProcessingState.PROCESSED,
    });
    const replay = await financeService.handleWebhook(
      PaymentProviderType.RAZORPAY_ROUTE,
      rawBody,
      validSig,
      'evt-rzp-001',
    );
    expect(replay.status).toBe('duplicate_ignored');
  });

  it('splits approved milestone 90/10 on release and blocks withdrawal overdrafts', async () => {
    mockPrisma.milestone.findUnique.mockResolvedValueOnce({
      id: 'ms-1',
      status: MilestoneStatus.APPROVED,
      amountMinor: BigInt(100000),
      currency: 'INR',
      contract: {
        id: 'ctr-1',
        clientId: 'u-client',
        freelancerId: 'u-free',
        organizationId: null,
        commissionBps: 1000,
      },
      payments: [
        {
          id: 'pay-1',
          provider: PaymentProviderType.RAZORPAY_ROUTE,
          providerOrderId: 'order_1',
          amountMinor: BigInt(100000),
          currency: 'INR',
          status: PaymentOrderStatus.CAPTURED,
        },
      ],
    });
    mockPrisma.ledgerTransaction.findUnique.mockResolvedValueOnce(null);
    mockPrisma.ledgerAccount.findUnique
      .mockResolvedValueOnce({ id: 'acc-escrow' })
      .mockResolvedValueOnce({ id: 'acc-free' })
      .mockResolvedValueOnce({ id: 'acc-rev' });
    mockPrisma.ledgerTransaction.create.mockResolvedValueOnce({ id: 'ltx-rel-1' });
    mockPrisma.transfer.create.mockResolvedValueOnce({ id: 'tr-1' });
    mockPrisma.invoice.create.mockResolvedValueOnce({
      id: 'inv-1',
      invoiceNumber: 'INV-2026-TEST',
      subtotalMinor: BigInt(100000),
      platformFeeMinor: BigInt(10000),
      totalMinor: BigInt(100000),
    });
    mockPrisma.milestone.count.mockResolvedValueOnce(0);

    const released = (await financeService.releaseMilestoneEscrow(
      'ms-1',
      'u-client',
    )) as Record<string, unknown>;
    expect(released.netFreelancerMinor).toBe(90000);
    expect(released.platformFeeMinor).toBe(10000);

    // Withdrawal exceeding available balance throws BadRequestException
    mockPrisma.providerAccount.findUnique.mockResolvedValueOnce({
      id: 'pa-1',
      userId: 'u-free',
      provider: PaymentProviderType.RAZORPAY_ROUTE,
      externalAccountId: 'acc_ext_1',
      kycStatus: 'VERIFIED',
    });
    mockPrisma.ledgerAccount.findUnique.mockResolvedValueOnce({ id: 'acc-free' });
    mockPrisma.ledgerEntry.findMany.mockResolvedValueOnce([
      { direction: LedgerDirection.CREDIT, amountMinor: BigInt(90000) },
    ]);

    await expect(
      financeService.requestWithdrawal('u-free', {
        providerAccountId: 'pa-1',
        amountMinor: 150000,
        currency: 'INR',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('computes 10% commission summary and degrades cleanly if a sub-query fails in getFinancialOverview', async () => {
    const overviewPrisma = {
      ledgerAccount: { findUnique: vi.fn().mockResolvedValue({ id: 'acc-1' }) },
      ledgerEntry: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ direction: LedgerDirection.CREDIT, amountMinor: BigInt(270000) }]),
      },
      payment: {
        findMany: vi.fn().mockResolvedValueOnce([
          {
            id: 'pay-ov-1',
            providerOrderId: 'order_rzp_ov1',
            amountMinor: BigInt(300000),
            currency: 'INR',
            status: PaymentOrderStatus.CAPTURED,
          },
        ]),
      },
      payout: {
        findMany: vi.fn().mockRejectedValueOnce(new Error('transient payout error')),
      },
      invoice: {
        findMany: vi.fn().mockResolvedValueOnce([
          {
            id: 'inv-ov-1',
            invoiceNumber: 'INV-2026-OV01',
            subtotalMinor: BigInt(300000),
            platformFeeMinor: BigInt(30000),
            taxMinor: BigInt(0),
            totalMinor: BigInt(300000),
            currency: 'INR',
            contract: { id: 'ctr-1', title: 'Promo Reel', commissionBps: 1000 },
          },
        ]),
      },
      providerAccount: {
        findMany: vi.fn().mockResolvedValueOnce([]),
      },
    } as any;

    const overviewService = new FinanceService(
      overviewPrisma,
      new LedgerService(overviewPrisma),
      new RazorpayProvider(),
      new CashfreeProvider(),
    );

    const overview = (await overviewService.getFinancialOverview('u-free')) as any;
    expect(() => JSON.stringify(overview)).not.toThrow();
    expect(overview.balances.availableBalanceMinor).toBe(270000);
    expect(overview.balancesByCurrency.INR.availableBalanceMinor).toBe(270000);
    expect(overview.summary.grossSettledMinor).toBe(300000);
    expect(overview.summary.totalCommissionMinor).toBe(30000);
    expect(overview.summary.netSettledMinor).toBe(270000);
    expect(overview.invoices[0].netPayoutMinor).toBe(270000);
    expect(overview.payouts).toEqual([]);
    expect(overview.diagnostics?.degradedSections).toEqual(['payouts']);
  });
});
