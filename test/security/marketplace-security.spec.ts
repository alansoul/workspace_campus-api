import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  ContractStatus,
  DisputeStatus,
  MilestoneStatus,
  OrganizationMemberStatus,
  OrganizationRole,
  PaymentOrderStatus,
  PaymentProviderType,
  VisibilityScope,
  WebhookProcessingState,
  WorkspaceMode,
} from '@prisma/client';
import { RolesGuard } from '../../src/modules/iam/guards/roles.guard.js';
import { JwtAuthGuard } from '../../src/modules/iam/guards/jwt-auth.guard.js';
import { AuthService } from '../../src/modules/iam/services/auth.service.js';
import { AdminFinanceController } from '../../src/modules/finance/controllers/admin-finance.controller.js';
import { RazorpayProvider } from '../../src/modules/finance/providers/razorpay.provider.js';
import { CashfreeProvider } from '../../src/modules/finance/providers/cashfree.provider.js';
import { LedgerService } from '../../src/modules/finance/services/ledger.service.js';
import { FinanceService } from '../../src/modules/finance/services/finance.service.js';
import { AdminFinanceService } from '../../src/modules/finance/services/admin-finance.service.js';
import { MarketplaceService } from '../../src/modules/freelance/services/marketplace.service.js';
import { MatchingService } from '../../src/modules/freelance/services/matching.service.js';
import { ContractsService } from '../../src/modules/freelance/services/contracts.service.js';
import { ProfilesService } from '../../src/modules/freelance/services/profiles.service.js';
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
    delete process.env.FINANCE_SANDBOX_MODE;
    await expect(
      financeService.simulateSandboxCaptureForClient('pay-1', 'client-1'),
    ).rejects.toThrow(ForbiddenException);

    // Even if FINANCE_SANDBOX_MODE=true, presence of live gateway keys in production stays blocked
    process.env.FINANCE_SANDBOX_MODE = 'true';
    process.env.RAZORPAY_KEY_ID = 'rzp_live_key';
    process.env.RAZORPAY_KEY_SECRET = 'rzp_live_secret';
    await expect(
      financeService.simulateSandboxCaptureForClient('pay-1', 'client-1'),
    ).rejects.toThrow(ForbiddenException);

    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    process.env.NODE_ENV = 'development';
    process.env.FINANCE_SANDBOX_MODE = 'false';
    await expect(
      financeService.simulateSandboxCaptureForClient('pay-1', 'client-1'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows explicit FINANCE_SANDBOX_MODE=true capture in production when live keys and webhook secrets are unset', async () => {
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    delete process.env.CASHFREE_APP_ID;
    delete process.env.CASHFREE_SECRET_KEY;
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    delete process.env.CASHFREE_WEBHOOK_SECRET;
    process.env.NODE_ENV = 'production';
    process.env.FINANCE_SANDBOX_MODE = 'true';

    const paymentRow = {
      id: 'pay-sandbox-prod',
      milestoneId: 'ms-prod-1',
      clientId: 'client-1',
      provider: PaymentProviderType.RAZORPAY_ROUTE,
      providerOrderId: 'order_rzp_prod_sandbox',
      amountMinor: BigInt(300000),
      currency: 'INR',
      status: PaymentOrderStatus.PENDING,
      isSandbox: true,
      milestone: { id: 'ms-prod-1', status: MilestoneStatus.FUNDING_PENDING },
    };

    const txMock = {
      providerWebhookEvent: { create: vi.fn().mockResolvedValue({ id: 'whe-1' }) },
      payment: {
        findUnique: vi.fn().mockResolvedValue(paymentRow),
        update: vi.fn().mockResolvedValue({ ...paymentRow, status: PaymentOrderStatus.CAPTURED }),
      },
      paymentAttempt: { create: vi.fn().mockResolvedValue({ id: 'pa-1' }) },
      milestone: { update: vi.fn().mockResolvedValue({ id: 'ms-prod-1', status: MilestoneStatus.FUNDED }) },
      ledgerTransaction: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'ltx-prod-1' }),
      },
      ledgerAccount: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({ id: 'acc-asset' })
          .mockResolvedValueOnce({ id: 'acc-escrow' }),
      },
    };
    const mockPrisma = {
      payment: { findUnique: vi.fn().mockResolvedValue(paymentRow) },
      providerWebhookEvent: { findUnique: vi.fn().mockResolvedValue(null) },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock)),
    } as any;

    const financeService = new FinanceService(
      mockPrisma,
      new LedgerService(mockPrisma),
      new RazorpayProvider(),
      new CashfreeProvider(),
    );

    const res = await financeService.simulateSandboxCaptureForClient('pay-sandbox-prod', 'client-1');
    expect(res.status).toBe('processed');
    expect(txMock.milestone.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ms-prod-1' },
        data: { status: MilestoneStatus.FUNDED },
      }),
    );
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

  it('prevents freelancer agency self-approval/self-release and blocks cross-milestone deliverable IDOR', async () => {
    const orgMembershipLookup = vi.fn(async ({ where }: any) => {
      const { organizationId, userId } = where.organizationId_userId;
      if (organizationId === 'org-freelancer' && userId === 'u-free-owner') {
        return { role: OrganizationRole.OWNER, status: OrganizationMemberStatus.ACTIVE };
      }
      if (organizationId === 'org-client' && userId === 'u-client-mgr') {
        return { role: OrganizationRole.MANAGER, status: OrganizationMemberStatus.ACTIVE };
      }
      return null;
    });

    const mockPrisma = {
      organizationMember: { findUnique: orgMembershipLookup },
      milestone: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
      deliverable: { findUnique: vi.fn(), update: vi.fn() },
      contract: { findUnique: vi.fn() },
      $transaction: vi.fn(async (cb: (tx: any) => Promise<unknown>) => cb(mockPrisma)),
    } as any;

    const contractsService = new ContractsService(mockPrisma);

    mockPrisma.milestone.findUnique.mockResolvedValue({
      id: 'ms-1',
      status: MilestoneStatus.SUBMITTED,
      contract: {
        id: 'ctr-1',
        status: ContractStatus.ACTIVE,
        clientId: 'u-client',
        freelancerId: 'u-free-worker',
        clientOrganizationId: 'org-client',
        freelancerOrganizationId: 'org-freelancer',
        organizationId: 'org-freelancer',
      },
    });

    // Freelancer agency owner MUST NOT approve deliverable as client
    await expect(
      contractsService.reviewMilestoneDeliverable('ms-1', 'u-free-owner', {
        decision: 'APPROVE',
      }),
    ).rejects.toThrow(ForbiddenException);

    // Client org manager MUST NOT start freelancer work
    mockPrisma.milestone.findUnique.mockResolvedValueOnce({
      id: 'ms-1',
      status: MilestoneStatus.FUNDED,
      contract: {
        id: 'ctr-1',
        status: ContractStatus.ACTIVE,
        clientId: 'u-client',
        freelancerId: 'u-free-worker',
        clientOrganizationId: 'org-client',
        freelancerOrganizationId: 'org-freelancer',
        organizationId: 'org-client',
      },
    });
    await expect(
      contractsService.startMilestoneWork('ms-1', 'u-client-mgr'),
    ).rejects.toThrow(ForbiddenException);

    // Cross-milestone deliverable IDOR MUST be rejected
    mockPrisma.milestone.findUnique.mockResolvedValueOnce({
      id: 'ms-1',
      status: MilestoneStatus.SUBMITTED,
      contract: {
        id: 'ctr-1',
        status: ContractStatus.ACTIVE,
        clientId: 'u-client',
        freelancerId: 'u-free-worker',
        clientOrganizationId: null,
        freelancerOrganizationId: 'org-freelancer',
      },
    });
    mockPrisma.deliverable.findUnique.mockResolvedValueOnce({
      id: 'deliv-other',
      milestoneId: 'ms-other',
    });

    await expect(
      contractsService.reviewMilestoneDeliverable('ms-1', 'u-client', {
        deliverableId: 'deliv-other',
        decision: 'APPROVE',
      }),
    ).rejects.toThrow(BadRequestException);

    // Disputes blocked on SETTLED milestones
    mockPrisma.contract.findUnique.mockResolvedValueOnce({
      id: 'ctr-1',
      status: ContractStatus.ACTIVE,
      clientId: 'u-client',
      freelancerId: 'u-free-worker',
      clientOrganizationId: null,
      freelancerOrganizationId: null,
      milestones: [],
    });
    mockPrisma.milestone.findUnique.mockResolvedValueOnce({
      id: 'ms-settled',
      contractId: 'ctr-1',
      status: MilestoneStatus.SETTLED,
    });
    await expect(
      contractsService.openDispute('ctr-1', 'u-client', {
        milestoneId: 'ms-settled',
        reason: 'Too late',
        evidenceNotes: 'Trying to dispute settled milestone',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('prevents concurrent escrow double-release, IGNORED webhook crashes, and Cashfree timestamp collisions', async () => {
    const cf = new CashfreeProvider();
    const ev1 = cf.parseWebhookEvent({
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      event_time: '1764600000',
      data: { order: { order_id: 'ord-1' }, payment: { cf_payment_id: 'cf_pay_1' } },
    });
    const ev2 = cf.parseWebhookEvent({
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      event_time: '1764600000',
      data: { order: { order_id: 'ord-2' }, payment: { cf_payment_id: 'cf_pay_2' } },
    });
    expect(ev1.externalEventId).not.toBe(ev2.externalEventId);

    const mockPrisma = {
      organizationMember: { findUnique: vi.fn().mockResolvedValue(null) },
      milestone: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ms-1',
          status: MilestoneStatus.APPROVED,
          amountMinor: BigInt(100000),
          currency: 'INR',
          contract: {
            id: 'ctr-1',
            status: ContractStatus.ACTIVE,
            clientId: 'u-client',
            freelancerId: 'u-free',
            clientOrganizationId: null,
            freelancerOrganizationId: null,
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
        }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      providerAccount: { findMany: vi.fn().mockResolvedValue([]) },
      providerWebhookEvent: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'wh-ign',
          externalEventId: 'evt-ignored',
          processingState: WebhookProcessingState.IGNORED,
        }),
      },
      $transaction: vi.fn(async (cb: (tx: any) => Promise<unknown>) => cb(mockPrisma)),
    } as any;

    const rzp = new RazorpayProvider();
    const executeSpy = vi.spyOn(rzp, 'executeTransfer');
    const finance = new FinanceService(mockPrisma, new LedgerService(mockPrisma), rzp, cf);

    // Lock fails (count: 0) -> rejects cleanly before calling gateway executeTransfer
    await expect(finance.releaseMilestoneEscrow('ms-1', 'u-client')).rejects.toThrow(
      ConflictException,
    );
    expect(executeSpy).not.toHaveBeenCalled();

    // IGNORED webhook replay returns idempotently instead of throwing P2002
    process.env.RAZORPAY_WEBHOOK_SECRET = 'test_rzp_webhook_secret';
    const body = JSON.stringify({ event: 'payment.failed', event_id: 'evt-ignored' });
    const cryptoMod = await import('crypto');
    const sig = cryptoMod.createHmac('sha256', 'test_rzp_webhook_secret').update(body).digest('hex');
    const replay = await finance.handleWebhook(PaymentProviderType.RAZORPAY_ROUTE, body, sig, 'evt-ignored');
    expect(replay.status).toBe('ignored');
  });

  it('fixes public talent search AND/OR precedence, blocks unauthenticated CAMPUS queries, and revokes sid JWTs', async () => {
    const findManyMock = vi.fn().mockResolvedValue([]);
    const countMock = vi.fn().mockResolvedValue(0);
    const profilesService = new ProfilesService({
      freelancerProfile: { findMany: findManyMock, count: countMock },
    } as any);

    // Anonymous CAMPUS scope must return 0 items without touching DB (ignores spoofed query.universityId)
    const campusBlocked = await profilesService.listPublicTalent(
      { scope: 'CAMPUS', universityId: 'uni-victim', page: 1, limit: 10 },
      null,
    );
    expect(campusBlocked.items).toEqual([]);
    expect(findManyMock).not.toHaveBeenCalled();

    // Global skill search must NOT put fullName OR inside where.user (must be top-level OR)
    await profilesService.listPublicTalent({ search: 'NestJS', page: 1, limit: 10 }, null);
    const whereArg = findManyMock.mock.calls[0]?.[0]?.where;
    expect(whereArg.user.OR).toBeUndefined();
    expect(Array.isArray(whereArg.OR)).toBe(true);

    // Revoked session sid invalidates active JWT in JwtAuthGuard
    const jwt = new JwtService({ secret: 'sec-test' });
    const token = await jwt.signAsync({
      sub: 'u-1',
      email: 'a@b.com',
      role: 'STUDENT',
      universityId: null,
      fullName: 'Test User',
      sid: 'sess-revoked',
    });
    const guard = new JwtAuthGuard(jwt, {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'u-1',
          status: 'ACTIVE',
          role: 'STUDENT',
          universityId: null,
          university: null,
        }),
      },
      session: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'sess-revoked',
          isRevoked: true,
          expiresAt: new Date(Date.now() + 60_000),
        }),
      },
    } as any);

    await expect(
      guard.canActivate({
        switchToHttp: () => ({
          getRequest: () => ({
            cookies: { token },
            headers: {},
          }),
        }),
      } as any),
    ).rejects.toThrow(UnauthorizedException);

    // switchWorkspaceMode rejects arbitrary organizationId outside AGENCY without active membership
    const authService = new AuthService(
      {
        user: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'u-1',
            role: 'STUDENT',
            isClientEnabled: true,
            isFreelancerEnabled: true,
            activeOrganizationId: null,
          }),
        },
        organizationMember: { findFirst: vi.fn().mockResolvedValue(null) },
      } as any,
      {} as any,
      {} as any,
      jwt,
    );
    await expect(
      authService.switchWorkspaceMode('u-1', {
        mode: WorkspaceMode.FREELANCER,
        organizationId: 'org-unowned',
      }),
    ).rejects.toThrow(ForbiddenException);

    // AdminFinanceService reviewKycVerification throws NotFoundException on missing entity and blocks settled refund
    const adminPrisma: any = {
      freelancerProfile: { findUnique: vi.fn().mockResolvedValue(null) },
      dispute: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'disp-1',
          status: DisputeStatus.OPEN,
          contractId: 'ctr-1',
          milestoneId: 'ms-settled',
          contract: { id: 'ctr-1', commissionBps: 1000 },
          milestone: {
            id: 'ms-settled',
            status: MilestoneStatus.SETTLED,
            amountMinor: 50000n,
            currency: 'INR',
            payments: [{ id: 'pay-1', status: PaymentOrderStatus.CAPTURED }],
          },
        }),
      },
      $transaction: vi.fn(async (cb: (tx: any) => Promise<unknown>) => cb(adminPrisma)),
    };
    const adminService = new AdminFinanceService(
      adminPrisma,
      new LedgerService(adminPrisma),
      new RazorpayProvider(),
      new CashfreeProvider(),
    );

    await expect(
      adminService.reviewKycVerification('u-admin', {
        targetType: 'FREELANCER',
        targetId: 'missing-id',
        status: 'VERIFIED' as any,
      }),
    ).rejects.toThrow(NotFoundException);

    await expect(
      adminService.resolveDispute('disp-1', 'u-admin', {
        decision: 'REFUND_TO_CLIENT',
        resolutionNotes: 'Trying to refund already settled milestone',
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
