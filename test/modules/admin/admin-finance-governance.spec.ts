import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BadRequestException } from '@nestjs/common';
import {
  DisputeStatus,
  KycStatus,
  MilestoneStatus,
  PaymentOrderStatus,
  PaymentProviderType,
  ReconciliationStatus,
  RefundStatus,
} from '@prisma/client';
import { AdminFinanceService } from '../../../src/modules/finance/services/admin-finance.service.js';
import { LedgerService } from '../../../src/modules/finance/services/ledger.service.js';
import { RazorpayProvider } from '../../../src/modules/finance/providers/razorpay.provider.js';
import { CashfreeProvider } from '../../../src/modules/finance/providers/cashfree.provider.js';

describe('Northstar Task 6: Admin Marketplace Governance, KYC & Dispute Adjudication', () => {
  const mockPrisma = {
    user: { count: vi.fn(), findUnique: vi.fn() },
    job: { count: vi.fn(), findUnique: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    contract: { count: vi.fn(), update: vi.fn() },
    dispute: {
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    freelancerProfile: { update: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    providerAccount: { update: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    milestone: {
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      count: vi.fn().mockResolvedValue(0),
    },
    payment: { update: vi.fn(), findMany: vi.fn() },
    transfer: { create: vi.fn() },
    invoice: { create: vi.fn() },
    clientProfile: { updateMany: vi.fn() },
    review: { findUnique: vi.fn(), update: vi.fn(), aggregate: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    refund: { create: vi.fn() },
    payout: { findMany: vi.fn() },
    ledgerAccount: { findUnique: vi.fn(), create: vi.fn() },
    ledgerTransaction: { findUnique: vi.fn(), create: vi.fn() },
    ledgerEntry: { findMany: vi.fn() },
    reconciliationRecord: { create: vi.fn(), findMany: vi.fn() },
    auditLog: { create: vi.fn(), findMany: vi.fn() },
    $transaction: vi.fn(),
  } as any;

  let adminService: AdminFinanceService;
  let ledgerService: LedgerService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (cb: (tx: any) => Promise<unknown>) =>
      cb(mockPrisma),
    );
    ledgerService = new LedgerService(mockPrisma);
    adminService = new AdminFinanceService(
      mockPrisma,
      ledgerService,
      new RazorpayProvider(),
      new CashfreeProvider(),
    );
  });

  it('verifies KYC records and writes an immutable AuditLog entry', async () => {
    mockPrisma.freelancerProfile.findUnique.mockResolvedValueOnce({ id: 'fp-1' });
    mockPrisma.freelancerProfile.update.mockResolvedValueOnce({
      id: 'fp-1',
      userId: 'u-free',
      kycStatus: KycStatus.VERIFIED,
    });
    mockPrisma.auditLog.create.mockResolvedValueOnce({ id: 'log-1' });

    const res = (await adminService.reviewKycVerification('u-admin', {
      targetType: 'FREELANCER',
      targetId: 'fp-1',
      status: KycStatus.VERIFIED,
      notes: 'Student ID & PAN checked.',
    })) as Record<string, unknown>;

    expect(res.kycStatus).toBe(KycStatus.VERIFIED);
    expect(mockPrisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          actorId: 'u-admin',
          action: 'KYC_REVIEWED',
          targetType: 'FreelancerProfile',
          targetId: 'fp-1',
        }),
      }),
    );
  });

  it('resolves open dispute via refund, updates ledger cleanly, and blocks replay resolution', async () => {
    mockPrisma.dispute.findUnique.mockResolvedValueOnce({
      id: 'disp-resolved',
      status: DisputeStatus.RESOLVED_REFUND,
    });

    await expect(
      adminService.resolveDispute('disp-resolved', 'u-admin', {
        decision: 'REFUND_TO_CLIENT',
        resolutionNotes: 'Duplicate attempt',
      }),
    ).rejects.toThrow(BadRequestException);

    mockPrisma.dispute.findUnique.mockResolvedValueOnce({
      id: 'disp-open',
      status: DisputeStatus.OPEN,
      contractId: 'ctr-1',
      milestoneId: 'ms-1',
      milestone: {
        id: 'ms-1',
        amountMinor: BigInt(100000),
        currency: 'INR',
        status: MilestoneStatus.DISPUTED,
        payments: [
          {
            id: 'pay-1',
            provider: PaymentProviderType.RAZORPAY_ROUTE,
            providerOrderId: 'order_rzp_1',
            amountMinor: BigInt(100000),
            currency: 'INR',
            status: PaymentOrderStatus.CAPTURED,
          },
        ],
      },
      contract: {
        id: 'ctr-1',
        clientId: 'u-client',
        freelancerId: 'u-free',
        commissionBps: 1000,
      },
    });
    mockPrisma.refund.create.mockResolvedValueOnce({
      id: 'ref-1',
      status: RefundStatus.PROCESSED,
    });
    mockPrisma.ledgerTransaction.findUnique.mockResolvedValueOnce(null);
    mockPrisma.ledgerAccount.findUnique
      .mockResolvedValueOnce({ id: 'acc-escrow' })
      .mockResolvedValueOnce({ id: 'acc-refund' });
    mockPrisma.ledgerTransaction.create.mockResolvedValueOnce({ id: 'ltx-ref-1' });
    mockPrisma.dispute.update.mockResolvedValueOnce({
      id: 'disp-open',
      status: DisputeStatus.RESOLVED_REFUND,
    });

    const resolved = (await adminService.resolveDispute('disp-open', 'u-admin', {
      decision: 'REFUND_TO_CLIENT',
      resolutionNotes: 'Freelancer did not respond to remediation window.',
    })) as Record<string, unknown>;

    expect(resolved.status).toBe(DisputeStatus.RESOLVED_REFUND);
    expect(mockPrisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: PaymentOrderStatus.REFUNDED },
      }),
    );
    expect(mockPrisma.milestone.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: MilestoneStatus.REFUNDED },
      }),
    );
  });

  it('detects provider settlement discrepancies during daily reconciliation', async () => {
    mockPrisma.payment.findMany.mockResolvedValueOnce([
      { amountMinor: BigInt(100000) },
      { amountMinor: BigInt(50000) },
    ]);
    mockPrisma.reconciliationRecord.create.mockResolvedValueOnce({
      id: 'rec-1',
      providerTotalMinor: BigInt(145000),
      ledgerTotalMinor: BigInt(150000),
      discrepancyMinor: BigInt(-5000),
      status: ReconciliationStatus.MISMATCH,
    });

    const record = (await adminService.reconcileDailySettlement('u-admin', {
      provider: PaymentProviderType.RAZORPAY_ROUTE,
      settlementDate: '2026-12-01',
      providerTotalMinor: 145000,
      notes: 'Gateway fee mismatch investigation',
    })) as Record<string, unknown>;

    expect(record.status).toBe(ReconciliationStatus.MISMATCH);
    expect(record.discrepancyMinor).toBe(-5000);
  });
});
