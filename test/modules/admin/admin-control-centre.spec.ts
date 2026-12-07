import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  AccountStatus,
  LedgerDirection,
  PayoutStatus,
  Role,
} from '@prisma/client';
import { RolesGuard } from '../../../src/modules/iam/guards/roles.guard.js';
import { AdminGovernanceController } from '../../../src/modules/admin/controllers/admin-governance.controller.js';
import { AdminGovernanceService } from '../../../src/modules/admin/services/admin-governance.service.js';
import { AdminFinanceController } from '../../../src/modules/finance/controllers/admin-finance.controller.js';
import { AdminFinanceService } from '../../../src/modules/finance/services/admin-finance.service.js';
import { LedgerService } from '../../../src/modules/finance/services/ledger.service.js';
import { RazorpayProvider } from '../../../src/modules/finance/providers/razorpay.provider.js';
import { CashfreeProvider } from '../../../src/modules/finance/providers/cashfree.provider.js';

describe('Northstar Admin Control Centre: RBAC, Campus Isolation & Ledger Governance', () => {
  const mockPrisma: any = {
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
      count: vi.fn().mockResolvedValue(1),
      findMany: vi.fn().mockResolvedValue([]),
    },
    session: {
      updateMany: vi.fn().mockResolvedValue({ count: 2 }),
      findMany: vi.fn().mockResolvedValue([]),
    },
    payout: {
      findUnique: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      aggregate: vi.fn().mockResolvedValue({ _sum: { amountMinor: 0n } }),
    },
    platformSetting: {
      findMany: vi.fn().mockResolvedValue([]),
      upsert: vi.fn(),
    },
    auditLog: {
      create: vi.fn().mockResolvedValue({ id: 'audit-1' }),
      findMany: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
    },
    ledgerAccount: { findUnique: vi.fn(), create: vi.fn() },
    ledgerTransaction: { findUnique: vi.fn(), create: vi.fn() },
    ledgerEntry: { findMany: vi.fn().mockResolvedValue([]) },
    $transaction: vi.fn(),
  };

  let governanceService: AdminGovernanceService;
  let adminFinanceService: AdminFinanceService;
  let ledgerService: LedgerService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (cb: (tx: any) => Promise<unknown>) =>
      cb(mockPrisma),
    );
    ledgerService = new LedgerService(mockPrisma);
    adminFinanceService = new AdminFinanceService(
      mockPrisma,
      ledgerService,
      new RazorpayProvider(),
      new CashfreeProvider(),
    );
    governanceService = new AdminGovernanceService(
      mockPrisma,
      ledgerService,
      { getSystemHealthSnapshot: vi.fn().mockResolvedValue({ status: 'ok' }) } as any,
    );
  });

  it('enforces granular RBAC across AdminGovernanceController and AdminFinanceController', () => {
    const guard = new RolesGuard(new Reflector());
    const check = (ctrl: any, handler: any, role: string) => {
      const ctx = {
        getHandler: () => handler,
        getClass: () => ctrl,
        switchToHttp: () => ({
          getRequest: () => ({
            user: { sub: 'u-1', email: 'op@northstar.edu', role },
            ip: '127.0.0.1',
            originalUrl: '/api/admin/test',
          }),
        }),
      } as any;
      return guard.canActivate(ctx);
    };

    expect(() =>
      check(AdminGovernanceController, AdminGovernanceController.prototype.listUsers, 'STUDENT'),
    ).toThrow(ForbiddenException);

    // SUPPORT_OPERATOR can moderate and inspect users, but CANNOT change staff roles or payouts/refunds
    expect(
      check(
        AdminGovernanceController,
        AdminGovernanceController.prototype.listUsers,
        'SUPPORT_OPERATOR',
      ),
    ).toBe(true);
    expect(() =>
      check(
        AdminGovernanceController,
        AdminGovernanceController.prototype.assignStaffRole,
        'SUPPORT_OPERATOR',
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      check(
        AdminFinanceController,
        AdminFinanceController.prototype.reviewPayout,
        'SUPPORT_OPERATOR',
      ),
    ).toThrow(ForbiddenException);

    // FINANCE_OPERATOR can review payouts & refunds, but CANNOT moderate users or update platform settings
    expect(
      check(
        AdminFinanceController,
        AdminFinanceController.prototype.reviewPayout,
        'FINANCE_OPERATOR',
      ),
    ).toBe(true);
    expect(() =>
      check(
        AdminGovernanceController,
        AdminGovernanceController.prototype.updateUserGovernance,
        'FINANCE_OPERATOR',
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      check(
        AdminGovernanceController,
        AdminGovernanceController.prototype.upsertSetting,
        'FINANCE_OPERATOR',
      ),
    ).toThrow(ForbiddenException);
  });

  it('enforces strict CAMPUS_ADMIN university boundary and prevents SUPER_ADMIN escalation', async () => {
    const campusAdmin = {
      sub: 'u-cadmin',
      email: 'cadmin@uni-a.edu',
      role: 'CAMPUS_ADMIN',
      universityId: 'uni-A',
      fullName: 'Campus Admin A',
    };

    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'u-target',
      role: Role.STUDENT,
      status: AccountStatus.ACTIVE,
      universityId: 'uni-B',
    });

    await expect(
      governanceService.updateUserGovernance(campusAdmin, 'u-target', {
        status: AccountStatus.SUSPENDED,
        reason: 'Cross-campus test',
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(governanceService.getPlatformSettings(campusAdmin)).rejects.toThrow(
      ForbiddenException,
    );

    const standardAdmin = {
      sub: 'u-admin',
      email: 'admin@northstar.edu',
      role: 'ADMIN',
      universityId: '',
      fullName: 'Standard Admin',
    };

    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'u-super',
      role: Role.SUPER_ADMIN,
      universityId: null,
    });

    await expect(
      governanceService.assignStaffRole(standardAdmin, 'u-super', {
        role: Role.STUDENT,
        reason: 'Unauthorized demotion test',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('suspends abusive user, revokes all active sessions atomically, and writes AuditLog', async () => {
    const admin = {
      sub: 'u-admin',
      email: 'admin@northstar.edu',
      role: 'ADMIN',
      universityId: 'uni-A',
      fullName: 'Platform Admin',
    };

    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'u-bad',
      role: Role.STUDENT,
      status: AccountStatus.ACTIVE,
      universityId: 'uni-A',
    });
    mockPrisma.user.update.mockResolvedValueOnce({
      id: 'u-bad',
      fullName: 'Bad Actor',
      email: 'bad@uni-a.edu',
      role: Role.STUDENT,
      status: AccountStatus.SUSPENDED,
      isMarketplaceRestricted: true,
      isMessagingRestricted: true,
      isWithdrawalFrozen: true,
      adminNotes: 'Policy violation',
    });

    const res = (await governanceService.updateUserGovernance(admin, 'u-bad', {
      status: AccountStatus.SUSPENDED,
      isMarketplaceRestricted: true,
      isMessagingRestricted: true,
      isWithdrawalFrozen: true,
      reason: 'Confirmed spam & escrow abuse',
    })) as Record<string, unknown>;

    expect(res.status).toBe(AccountStatus.SUSPENDED);
    expect(mockPrisma.session.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u-bad', isRevoked: false },
      data: { isRevoked: true },
    });
    expect(mockPrisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          actorId: 'u-admin',
          action: 'USER_GOVERNANCE_UPDATED',
          targetId: 'u-bad',
        }),
      }),
    );
  });

  it('reverses failed withdrawal back into ledger available balance with AuditLog', async () => {
    mockPrisma.payout.findUnique.mockResolvedValueOnce({
      id: 'po-1',
      userId: 'u-free',
      amountMinor: 50000n,
      currency: 'INR',
      status: PayoutStatus.PROCESSING,
    });
    mockPrisma.payout.findUnique.mockResolvedValueOnce({
      id: 'po-1',
      status: PayoutStatus.FAILED,
      amountMinor: 50000n,
    });
    mockPrisma.ledgerTransaction.findUnique.mockResolvedValueOnce(null);
    mockPrisma.ledgerAccount.findUnique
      .mockResolvedValueOnce({ id: 'acc-withdrawn' })
      .mockResolvedValueOnce({ id: 'acc-available' });
    mockPrisma.ledgerTransaction.create.mockResolvedValueOnce({ id: 'ltx-rev-1' });

    const updated = (await adminFinanceService.reviewPayout('u-fin', 'po-1', {
      action: 'MARK_FAILED_REVERSE',
      reason: 'IMPS beneficiary bank rejection R03',
    })) as Record<string, unknown>;

    expect(updated.status).toBe(PayoutStatus.FAILED);
    expect(mockPrisma.ledgerTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          idempotencyKey: 'admin_payout_reversal:po-1',
          referenceType: 'PAYOUT_REVERSAL',
          entries: {
            create: expect.arrayContaining([
              expect.objectContaining({
                direction: LedgerDirection.DEBIT,
                amountMinor: 50000n,
              }),
              expect.objectContaining({
                direction: LedgerDirection.CREDIT,
                amountMinor: 50000n,
              }),
            ]),
          },
        }),
      }),
    );
    expect(mockPrisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          actorId: 'u-fin',
          action: 'PAYOUT_REVERSED',
          targetId: 'po-1',
        }),
      }),
    );
  });

  it('rejects storing secrets/tokens inside PlatformSetting', async () => {
    const admin = {
      sub: 'u-super',
      email: 'super@northstar.edu',
      role: 'SUPER_ADMIN',
      universityId: '',
      fullName: 'Super Admin',
    };

    await expect(
      governanceService.upsertPlatformSetting(admin, {
        key: 'gateway.razorpay_api_key',
        valueJson: { key: 'rzp_live_123' },
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
