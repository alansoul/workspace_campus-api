import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PaymentProviderType, VisibilityScope } from '@prisma/client';
import { RolesGuard } from '../../src/modules/iam/guards/roles.guard.js';
import { AdminFinanceController } from '../../src/modules/finance/controllers/admin-finance.controller.js';
import { RazorpayProvider } from '../../src/modules/finance/providers/razorpay.provider.js';
import { CashfreeProvider } from '../../src/modules/finance/providers/cashfree.provider.js';
import { LedgerService } from '../../src/modules/finance/services/ledger.service.js';
import { FinanceService } from '../../src/modules/finance/services/finance.service.js';
import { MarketplaceService } from '../../src/modules/freelance/services/marketplace.service.js';
import { MatchingService } from '../../src/modules/freelance/services/matching.service.js';
import { toMinorBigInt } from '../../src/common/utils/bigint-json.util.js';
import { SecurityAuditService } from '../../src/common/security/security-audit.service.js';

describe('Northstar Task 8: Marketplace & Finance OWASP Security Matrix', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    SecurityAuditService.resetForTests();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('enforces strict RBAC on AdminFinanceController resolveDispute and blocks SUPPORT_OPERATOR', () => {
    const reflector = new Reflector();
    const guard = new RolesGuard(reflector);
    const handler = AdminFinanceController.prototype.resolveDispute;

    const createContext = (role: string) =>
      ({
        getHandler: () => handler,
        getClass: () => AdminFinanceController,
        switchToHttp: () => ({
          getRequest: () => ({
            user: { sub: 'u-1', email: 'user@campus.edu', role },
            ip: '127.0.0.1',
            originalUrl: '/api/admin/marketplace/disputes/d1/resolve',
          }),
        }),
      }) as any;

    expect(() => guard.canActivate(createContext('STUDENT'))).toThrow(ForbiddenException);
    expect(() => guard.canActivate(createContext('SUPPORT_OPERATOR'))).toThrow(ForbiddenException);
    expect(guard.canActivate(createContext('FINANCE_OPERATOR'))).toBe(true);
    expect(guard.canActivate(createContext('ADMIN'))).toBe(true);
  });

  it('fails closed on Razorpay and Cashfree webhooks in production when webhook secrets are missing', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    delete process.env.CASHFREE_WEBHOOK_SECRET;

    const rzp = new RazorpayProvider();
    const cf = new CashfreeProvider();

    expect(rzp.verifyWebhookSignature('{"event":"payment.captured"}', 'deadbeef')).toBe(false);
    expect(
      cf.verifyWebhookSignature('{"type":"PAYMENT_SUCCESS_WEBHOOK"}', 'deadbeef', '1764600000'),
    ).toBe(false);

    const mockPrisma = { payment: { findUnique: vi.fn() } } as any;
    const financeService = new FinanceService(
      mockPrisma,
      new LedgerService(mockPrisma),
      rzp,
      cf,
    );

    await expect(
      financeService.handleWebhook(
        PaymentProviderType.RAZORPAY_ROUTE,
        '{"event":"payment.captured"}',
        'deadbeef',
      ),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('blocks client sandbox payment capture bypass when running in production or with sandbox disabled', async () => {
    const mockPrisma = { payment: { findUnique: vi.fn() } } as any;
    const financeService = new FinanceService(
      mockPrisma,
      new LedgerService(mockPrisma),
      new RazorpayProvider(),
      new CashfreeProvider(),
    );

    process.env.NODE_ENV = 'production';
    await expect(
      financeService.simulateSandboxCaptureForClient('pay-1', 'client-1'),
    ).rejects.toThrow(ForbiddenException);

    process.env.NODE_ENV = 'development';
    process.env.FINANCE_SANDBOX_MODE = 'false';
    await expect(
      financeService.simulateSandboxCaptureForClient('pay-1', 'client-1'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('enforces multi-tenant isolation on CAMPUS jobs and validates non-negative integer minor amounts', async () => {
    const mockPrisma = {
      job: {
        findMany: vi.fn().mockResolvedValue([]),
        count: vi.fn().mockResolvedValue(0),
        findUnique: vi.fn().mockResolvedValue({
          id: 'job-uni-a',
          clientId: 'u-other',
          visibilityScope: VisibilityScope.CAMPUS,
          universityId: 'uni-A',
        }),
      },
      freelancerProfile: { findUnique: vi.fn() },
    } as any;

    const marketplace = new MarketplaceService(mockPrisma, new MatchingService());

    // Anonymous / non-campus user requesting CAMPUS jobs receives zero rows cleanly
    const anonList = await marketplace.listJobs({ scope: 'CAMPUS' }, undefined);
    expect(anonList.items).toEqual([]);
    expect(mockPrisma.job.findMany).not.toHaveBeenCalled();

    // Cross-university direct detail access rejected
    await expect(
      marketplace.getJobDetail('job-uni-a', {
        sub: 'u-uni-b',
        universityId: 'uni-B',
        role: 'STUDENT',
      }),
    ).rejects.toThrow(ForbiddenException);

    // Negative and non-integer minor amounts rejected safely
    expect(() => toMinorBigInt(-500)).toThrow(RangeError);
    expect(() => toMinorBigInt(12.34)).toThrow(RangeError);
    expect(() => toMinorBigInt('12.50')).toThrow(RangeError);
    expect(toMinorBigInt('500000')).toBe(500000n);
  });
});
