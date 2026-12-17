/**
 * @file admin-governance.service.ts
 * @description Core business logic for the Northstar Campus Admin Control Centre and user support/report intake.
 * @architecture Enforces campus-level isolation (`CAMPUS_ADMIN` scoping) and role hierarchy guards,
 * reads financial ledger balances via `LedgerService`, probes system health via `AdminSystemHealthService`,
 * and executes state mutations atomically inside PostgreSQL transactions (`PrismaService`) with immutable `AuditLog` entries.
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  AccountStatus,
  DisputeStatus,
  PaymentOrderStatus,
  Prisma,
  ReportStatus,
  Role,
  TicketPriority,
  TicketStatus,
} from '@prisma/client';
import { PrismaService } from '../../../prisma.service.js';
import { toJsonSafe } from '../../../common/utils/bigint-json.util.js';
import { LedgerService } from '../../finance/services/ledger.service.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';
import { CacheService } from '../../../common/cache/cache.service.js';
import { AdminSystemHealthService } from './admin-system-health.service.js';
import { AdminAuditArchiveStore } from '../stores/admin-audit-archive.store.js';
import {
  AddUniversityDomainDto,
  AssignStaffRoleDto,
  CreateContentReportDto,
  CreateSupportTicketDto,
  ManageCategoryDto,
  ModerateMarketplaceEntityDto,
  UpdateContentReportDto,
  UpdateSupportTicketDto,
  UpdateUniversityStatusDto,
  UpdateUserGovernanceDto,
  UpsertPlatformSettingDto,
  VerifyStudentDto,
  ReviewStudentVerificationDto,
} from '../dto/admin-governance.dto.js';

/**
 * Staff and admin roles that support operators and campus admins are forbidden from modifying.
 */
const PROTECTED_PRIVILEGED_ROLES = new Set<string>([
  'ADMIN',
  'SUPER_ADMIN',
  'FINANCE_OPERATOR',
  'SUPPORT_OPERATOR',
  'CAMPUS_ADMIN',
]);

/**
 * Baseline platform configuration returned by `getPlatformSettings` until overridden in the `PlatformSetting` table.
 */
const DEFAULT_PLATFORM_SETTINGS: Record<
  string,
  { category: string; valueJson: Record<string, unknown> }
> = {
  'finance.commission_rules': {
    category: 'FINANCE',
    valueJson: {
      defaultCommissionBps: 1000,
      minWithdrawalMinor: 10000,
      maxWithdrawalMinor: 10000000,
      currency: 'INR',
    },
  },
  'platform.maintenance': {
    category: 'OPERATIONS',
    valueJson: {
      enabled: false,
      bannerMessage: '',
      readOnlyMarketplace: false,
    },
  },
  'platform.feature_flags': {
    category: 'FEATURES',
    valueJson: {
      servicesMarketplaceEnabled: true,
      agencyWorkspaceEnabled: true,
      consultationsEnabled: true,
      retainersEnabled: true,
      aiCopilotEnabled: true,
      campusAutoVerifyByDomain: true,
    },
  },
};

/**
 * Converts a category name or custom slug into a lowercase, hyphenated URL slug (max 80 chars).
 */
function sanitizeSlug(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/**
 * Central governance service powering user moderation, campus isolation, marketplace curation,
 * support ticket handling, security overview feeds, and immutable audit logging.
 */
@Injectable()
export class AdminGovernanceService {
  private auditBackfillStarted = false;

  /** Injects Prisma for database queries/transactions, LedgerService for escrow/fee balances, system health probes, and optional Redis/Mongo accelerators. */
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledgerService: LedgerService,
    private readonly systemHealthService: AdminSystemHealthService,
    @Optional() private readonly cache?: CacheService,
    @Optional() private readonly auditArchive?: AdminAuditArchiveStore,
  ) {}

  /** Invalidates cached IAM user, profile, and optional session keys immediately on governance changes. */
  private async invalidateAuthUserCache(
    userId: string,
    sessionIds?: string[],
    markRevokedAll = false,
  ): Promise<void> {
    if (!this.cache) return;
    await Promise.all([
      this.cache.del?.(`auth:user:${userId}`) ?? Promise.resolve(),
      this.cache.del?.(`auth:optuser:${userId}`) ?? Promise.resolve(),
      this.cache.bumpVersion?.(`auth:profile:ver:${userId}`, 7 * 24 * 3600) ?? Promise.resolve(),
      markRevokedAll
        ? (this.cache.set?.(`auth:revoked_all:${userId}`, Date.now(), 30) ?? Promise.resolve())
        : Promise.resolve(),
      markRevokedAll || (sessionIds && sessionIds.length > 0)
        ? (this.cache.bumpVersion?.(`auth:sessver:${userId}`, 7 * 24 * 3600) ?? Promise.resolve())
        : Promise.resolve(),
      ...(sessionIds ?? []).map((sid) => this.cache?.del?.(`auth:sess:${sid}`) ?? Promise.resolve()),
    ]);
  }

  /** Mirrors committed audit log entries to MongoDB asynchronously and invalidates cached overview/audit views. */
  private async onAuditCommitted(log: any): Promise<void> {
    if (log?.id && typeof this.auditArchive?.recordLog === 'function') {
      this.auditArchive.recordLog({
        id: log.id,
        actorId: log.actorId ?? null,
        action: log.action,
        targetType: log.targetType,
        targetId: log.targetId,
        metadata: (log.metadata as Record<string, unknown> | null) ?? null,
        createdAt: log.createdAt,
      });
    }
    this.cache?.invalidatePrefix?.('admin:overview:');
    this.cache?.invalidatePrefix?.('univ:admin:overview:');
    if (typeof this.cache?.bumpVersion === 'function') {
      await this.cache.bumpVersion('admin:audit:ver', 7 * 24 * 3600);
    }
  }

  /** Performs a one-time non-blocking backfill of historical Postgres AuditLog rows into MongoDB. */
  private triggerAuditBackfillIfNeeded(): void {
    if (
      this.auditBackfillStarted ||
      typeof this.auditArchive?.backfillLogs !== 'function' ||
      typeof this.auditArchive?.hasSyncedArchive !== 'function'
    ) {
      return;
    }
    this.auditBackfillStarted = true;
    void (async () => {
      try {
        const synced = await this.auditArchive!.hasSyncedArchive();
        if (synced) return;
        const [total, rows] = await Promise.all([
          this.prisma.auditLog.count(),
          this.prisma.auditLog.findMany({
            orderBy: { createdAt: 'desc' },
            take: 1000,
            include: {
              actor: { select: { id: true, fullName: true, email: true, role: true } },
            },
          }),
        ]);
        await this.auditArchive!.backfillLogs(
          rows.map((r) => ({
            id: r.id,
            actorId: r.actorId,
            action: r.action,
            targetType: r.targetType,
            targetId: r.targetId,
            metadata: (r.metadata as Record<string, unknown> | null) ?? null,
            actor: r.actor ?? null,
            createdAt: r.createdAt,
          })),
          total <= 1000,
        );
      } catch {
        /* fail open */
      }
    })();
  }

  /**
   * Returns the actor's university ID when they are a `CAMPUS_ADMIN`, or `null` for global platform roles.
   */
  private assertCampusScope(actor: AuthenticatedUser): string | null {
    // Why: CAMPUS_ADMIN accounts must only inspect and manage records within their assigned campus.
    if (actor.role === 'CAMPUS_ADMIN') {
      if (!actor.universityId || actor.universityId.trim().length === 0) {
        throw new ForbiddenException(
          'Campus Admin account must be assigned to an active university.',
        );
      }
      return actor.universityId;
    }
    return null;
  }

  /**
   * Enforces campus boundaries and role-hierarchy protection before mutating a target user account.
   */
  private assertCanModifyTargetUser(
    actor: AuthenticatedUser,
    target: { id: string; role: string; universityId: string | null },
  ) {
    // Step 1: Block cross-campus actions if the actor is campus-scoped.
    const scopedUniId = this.assertCampusScope(actor);
    if (scopedUniId && target.universityId !== scopedUniId) {
      throw new ForbiddenException(
        'Access denied: target account belongs to a different university.',
      );
    }

    // Step 2: Prevent lower-privilege admins/operators from touching SUPER_ADMIN accounts.
    if (
      target.role === 'SUPER_ADMIN' &&
      actor.role !== 'SUPER_ADMIN'
    ) {
      throw new ForbiddenException(
        'Only SUPER_ADMIN may modify another SUPER_ADMIN account.',
      );
    }

    // Step 3: Prevent operators/campus admins from altering any privileged staff account (except themselves).
    if (
      (actor.role === 'SUPPORT_OPERATOR' || actor.role === 'CAMPUS_ADMIN') &&
      PROTECTED_PRIVILEGED_ROLES.has(target.role) &&
      target.id !== actor.sub
    ) {
      throw new ForbiddenException(
        'Access denied: operators cannot alter administrator or operator accounts.',
      );
    }
  }

  /**
   * Live Control Centre Dashboard telemetry backed strictly by PostgreSQL and Ledger balances.
   */
  async getPlatformOverview(actor: AuthenticatedUser) {
    // Step 1: Determine campus isolation scope and 30-day lookback window for active users.
    const scopedUniId = this.assertCampusScope(actor);
    const computeOverview = async () => {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const userScopeWhere: Prisma.UserWhereInput = scopedUniId
      ? { universityId: scopedUniId }
      : {};
    const jobScopeWhere: Prisma.JobWhereInput = scopedUniId
      ? { universityId: scopedUniId }
      : {};

    // Step 2: Query counts, ledger balances, aggregates, recent records, and system health in parallel.
    const [
      totalUsers,
      activeUsers30d,
      verifiedStudents,
      pendingStudents,
      freelancersCount,
      clientsCount,
      agenciesCount,
      publishedJobs,
      publishedServices,
      activeContracts,
      pendingPayoutsCount,
      openDisputes,
      openTickets,
      openReports,
      failedPaymentsCount,
      failedWebhooksCount,
      escrowLiabilityMinor,
      platformFeeRevenueMinor,
      capturedGrossAgg,
      settledPayoutAgg,
      recentUsers,
      recentJobs,
      recentServices,
      recentContracts,
      recentPayments,
      recentPayouts,
      systemHealth,
    ] = await Promise.all([
      this.prisma.user.count({ where: userScopeWhere }),
      this.prisma.user.count({
        where: { ...userScopeWhere, status: AccountStatus.ACTIVE, updatedAt: { gte: thirtyDaysAgo } },
      }),
      this.prisma.user.count({
        where: {
          ...userScopeWhere,
          role: Role.STUDENT,
          universityId: scopedUniId ?? { not: null },
          isEmailVerified: true,
        },
      }),
      this.prisma.user.count({
        where: {
          ...userScopeWhere,
          role: Role.STUDENT,
          isEmailVerified: false,
        },
      }),
      this.prisma.freelancerProfile.count({
        where: scopedUniId ? { user: { universityId: scopedUniId } } : undefined,
      }),
      this.prisma.clientProfile.count({
        where: scopedUniId ? { user: { universityId: scopedUniId } } : undefined,
      }),
      this.prisma.organization.count(),
      this.prisma.job.count({
        where: { ...jobScopeWhere, status: 'OPEN', isModerated: false },
      }),
      this.prisma.serviceListing.count({
        where: {
          ...(scopedUniId ? { universityId: scopedUniId } : {}),
          status: 'ACTIVE',
          isModerated: false,
        },
      }),
      this.prisma.contract.count({
        where: scopedUniId
          ? {
              status: 'ACTIVE',
              OR: [
                { client: { universityId: scopedUniId } },
                { freelancer: { universityId: scopedUniId } },
              ],
            }
          : { status: 'ACTIVE' },
      }),
      this.prisma.payout.count({
        where: { status: { in: ['REQUESTED', 'PROCESSING'] } },
      }),
      this.prisma.dispute.count({
        where: { status: { in: [DisputeStatus.OPEN, DisputeStatus.UNDER_REVIEW] } },
      }),
      this.prisma.supportTicket.count({
        where: {
          ...(scopedUniId ? { universityId: scopedUniId } : {}),
          status: { in: [TicketStatus.OPEN, TicketStatus.IN_PROGRESS] },
        },
      }),
      this.prisma.contentReport.count({
        where: { status: { in: [ReportStatus.OPEN, ReportStatus.UNDER_REVIEW] } },
      }),
      this.prisma.payment.count({
        where: { status: PaymentOrderStatus.FAILED },
      }),
      this.prisma.providerWebhookEvent.count({
        where: { processingState: 'FAILED' },
      }),
      this.ledgerService.getCreditMinusDebitBalanceMinor(
        this.prisma,
        'ESCROW_LIABILITY:INR',
      ),
      this.ledgerService.getCreditMinusDebitBalanceMinor(
        this.prisma,
        'PLATFORM_FEE_REVENUE:INR',
      ),
      this.prisma.payment.aggregate({
        where: { status: { in: [PaymentOrderStatus.CAPTURED, PaymentOrderStatus.REFUNDED] } },
        _sum: { amountMinor: true },
      }),
      this.prisma.payout.aggregate({
        where: { status: 'SETTLED' },
        _sum: { amountMinor: true },
      }),
      this.prisma.user.findMany({
        where: userScopeWhere,
        orderBy: { createdAt: 'desc' },
        take: 6,
        select: { id: true, fullName: true, role: true, createdAt: true },
      }),
      this.prisma.job.findMany({
        where: jobScopeWhere,
        orderBy: { createdAt: 'desc' },
        take: 6,
        select: { id: true, title: true, status: true, createdAt: true },
      }),
      this.prisma.serviceListing.findMany({
        orderBy: { createdAt: 'desc' },
        take: 6,
        select: { id: true, title: true, status: true, createdAt: true },
      }),
      this.prisma.contract.findMany({
        orderBy: { createdAt: 'desc' },
        take: 6,
        select: { id: true, title: true, status: true, agreedPriceMinor: true, createdAt: true },
      }),
      this.prisma.payment.findMany({
        orderBy: { updatedAt: 'desc' },
        take: 6,
        select: { id: true, status: true, amountMinor: true, currency: true, provider: true, updatedAt: true },
      }),
      this.prisma.payout.findMany({
        orderBy: { createdAt: 'desc' },
        take: 6,
        select: { id: true, status: true, amountMinor: true, currency: true, createdAt: true },
      }),
      this.systemHealthService.getSystemHealthSnapshot(),
    ]);

    // Step 3: Merge recent domain events into one sorted timeline capped at 18 entries.
    const activityFeed = [
      ...recentUsers.map((u) => ({
        id: `user:${u.id}`,
        kind: 'USER_REGISTERED',
        title: `New account registered: ${u.fullName}`,
        subtitle: `Role: ${u.role}`,
        timestamp: u.createdAt,
        href: '/admin/users',
      })),
      ...recentJobs.map((j) => ({
        id: `job:${j.id}`,
        kind: 'JOB_POSTED',
        title: `Project posted: ${j.title}`,
        subtitle: `Status: ${j.status}`,
        timestamp: j.createdAt,
        href: '/admin/jobs',
      })),
      ...recentServices.map((s) => ({
        id: `service:${s.id}`,
        kind: 'SERVICE_PUBLISHED',
        title: `Service published: ${s.title}`,
        subtitle: `Status: ${s.status}`,
        timestamp: s.createdAt,
        href: '/admin/services',
      })),
      ...recentContracts.map((c) => ({
        id: `contract:${c.id}`,
        kind: 'CONTRACT_CREATED',
        title: `Contract active: ${c.title}`,
        subtitle: `Status: ${c.status}`,
        timestamp: c.createdAt,
        href: '/admin/contracts',
      })),
      ...recentPayments.map((p) => ({
        id: `payment:${p.id}`,
        kind: p.status === PaymentOrderStatus.CAPTURED ? 'PAYMENT_CAPTURED' : 'PAYMENT_EVENT',
        title: `Escrow payment ${p.status.toLowerCase()}`,
        subtitle: `${p.provider} · ${Number(p.amountMinor) / 100} ${p.currency}`,
        timestamp: p.updatedAt,
        href: '/admin/payments',
      })),
      ...recentPayouts.map((po) => ({
        id: `payout:${po.id}`,
        kind: 'PAYOUT_EVENT',
        title: `Withdrawal ${po.status.toLowerCase()}`,
        subtitle: `${Number(po.amountMinor) / 100} ${po.currency}`,
        timestamp: po.createdAt,
        href: '/admin/payouts',
      })),
    ]
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, 18);

    // Step 4: Normalize nullable BigInt sums and clamp ledger balances before JSON-safe serialization.
    const grossTransactionVolumeMinor = capturedGrossAgg._sum.amountMinor ?? 0n;
    const settledPayoutsMinor = settledPayoutAgg._sum.amountMinor ?? 0n;

    return toJsonSafe({
      generatedAt: new Date().toISOString(),
      scope: scopedUniId ? 'CAMPUS_SCOPED' : 'GLOBAL_PLATFORM',
      metrics: {
        totalUsers,
        activeUsers30d,
        verifiedStudents,
        pendingStudents,
        freelancersCount,
        clientsCount,
        agenciesCount,
        publishedJobs,
        publishedServices,
        activeContracts,
        pendingPayoutsCount,
        openDisputes,
        openTickets,
        openReports,
        failedPaymentsCount,
        failedWebhooksCount,
        escrowLiabilityMinor: escrowLiabilityMinor > 0n ? escrowLiabilityMinor : 0n,
        platformFeeRevenueMinor: platformFeeRevenueMinor > 0n ? platformFeeRevenueMinor : 0n,
        grossTransactionVolumeMinor,
        settledPayoutsMinor,
      },
      activityFeed,
      systemHealth,
    });
    };

    if (typeof this.cache?.getOrSet === 'function') {
      return this.cache.getOrSet(
        `admin:overview:${scopedUniId || 'global'}`,
        15,
        computeOverview,
      );
    }
    return computeOverview();
  }

  /**
   * Searchable & filterable People & Organizations directory with strict PII masking and campus isolation.
   */
  async listUsers(
    actor: AuthenticatedUser,
    query: {
      search?: string;
      role?: string;
      status?: string;
      segment?: 'ALL' | 'STUDENTS' | 'FREELANCERS' | 'CLIENTS' | 'STAFF';
      verified?: string;
      page?: number;
      limit?: number;
    },
  ) {
    // Step 1: Clamp pagination parameters and apply campus isolation if actor is CAMPUS_ADMIN.
    const scopedUniId = this.assertCampusScope(actor);
    const page = Math.max(1, Number(query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(query.limit || 25)));
    const skip = (page - 1) * limit;

    // Step 2: Build Prisma filters for status, role, verification state, segment, and search text.
    const where: Prisma.UserWhereInput = {};
    if (scopedUniId) {
      where.universityId = scopedUniId;
    }

    if (query.status && Object.values(AccountStatus).includes(query.status as AccountStatus)) {
      where.status = query.status as AccountStatus;
    }

    if (query.role && Object.values(Role).includes(query.role as Role)) {
      where.role = query.role as Role;
    }

    if (query.verified === 'true') where.isEmailVerified = true;
    if (query.verified === 'false') where.isEmailVerified = false;

    if (query.segment === 'STUDENTS') {
      where.role = Role.STUDENT;
    } else if (query.segment === 'FREELANCERS') {
      where.freelancerProfile = { isNot: null };
    } else if (query.segment === 'CLIENTS') {
      where.clientProfile = { isNot: null };
    } else if (query.segment === 'STAFF') {
      where.role = {
        in: [
          Role.ADMIN,
          Role.CAMPUS_ADMIN,
          Role.SUPER_ADMIN,
          Role.FINANCE_OPERATOR,
          Role.SUPPORT_OPERATOR,
        ],
      };
    }

    if (query.search?.trim()) {
      const q = query.search.trim();
      where.OR = [
        { fullName: { contains: q, mode: 'insensitive' } },
        { email: { contains: q, mode: 'insensitive' } },
        { username: { contains: q, mode: 'insensitive' } },
        { rollNumber: { contains: q, mode: 'insensitive' } },
      ];
    }

    // Step 3: Fetch the paginated user rows and total match count together.
    const [items, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        select: {
          id: true,
          fullName: true,
          email: true,
          username: true,
          role: true,
          status: true,
          isEmailVerified: true,
          isClientEnabled: true,
          isFreelancerEnabled: true,
          isMarketplaceRestricted: true,
          isMessagingRestricted: true,
          isWithdrawalFrozen: true,
          universityId: true,
          university: { select: { id: true, name: true, shortCode: true } },
          rollNumber: true,
          branch: true,
          freelancerProfile: {
            select: { id: true, kycStatus: true, completedJobs: true, averageRating: true },
          },
          clientProfile: {
            select: { id: true, companyName: true, totalSpentMinor: true, isPaymentVerified: true },
          },
          createdAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    return toJsonSafe({ items, total, page, limit });
  }

  /**
   * Returns a detailed user dossier (profiles, org memberships, payout accounts, sessions, counts, and recent audit logs).
   */
  async getUserDetail(actor: AuthenticatedUser, userId: string) {
    const scopedUniId = this.assertCampusScope(actor);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        fullName: true,
        email: true,
        institutionalEmail: true,
        username: true,
        avatarUrl: true,
        role: true,
        status: true,
        activeWorkspaceMode: true,
        isEmailVerified: true,
        isTwoFactorEnabled: true,
        isClientEnabled: true,
        isFreelancerEnabled: true,
        isMarketplaceRestricted: true,
        isMessagingRestricted: true,
        isWithdrawalFrozen: true,
        adminNotes: true,
        branch: true,
        semester: true,
        batch: true,
        rollNumber: true,
        universityId: true,
        university: { select: { id: true, name: true, shortCode: true, status: true } },
        freelancerProfile: true,
        clientProfile: true,
        ownedOrganizations: { select: { id: true, name: true, slug: true, isVerified: true } },
        organizationMembers: {
          select: {
            id: true,
            role: true,
            status: true,
            revenueShareBps: true,
            organization: { select: { id: true, name: true } },
          },
        },
        providerAccounts: {
          select: {
            id: true,
            provider: true,
            maskedBankLast4: true,
            kycStatus: true,
            isSandbox: true,
            createdAt: true,
          },
        },
        sessions: {
          orderBy: { createdAt: 'desc' },
          take: 15,
          select: {
            id: true,
            deviceInfo: true,
            ipAddress: true,
            isRevoked: true,
            expiresAt: true,
            createdAt: true,
          },
        },
        _count: {
          select: {
            postedJobs: true,
            proposals: true,
            clientContracts: true,
            freelancerContracts: true,
            payouts: true,
            paymentsMade: true,
            openedDisputes: true,
          },
        },
        createdAt: true,
        updatedAt: true,
      },
    });

    // Step 1: Verify the user exists and falls within the actor's campus boundary.
    if (!user) {
      throw new NotFoundException('User account not found.');
    }
    if (scopedUniId && user.universityId !== scopedUniId) {
      throw new ForbiddenException('Access denied: user belongs to a different university.');
    }

    // Step 2: Load recent audit events where this user was either the target or the actor.
    const recentAudits = await this.prisma.auditLog.findMany({
      where: {
        OR: [{ targetId: userId }, { actorId: userId }],
      },
      orderBy: { createdAt: 'desc' },
      take: 25,
      include: {
        actor: { select: { id: true, fullName: true, role: true } },
      },
    });

    return toJsonSafe({ user, recentAudits });
  }

  /**
   * Updates user account status and restriction flags atomically, revoking active sessions on lockouts.
   */
  async updateUserGovernance(
    actor: AuthenticatedUser,
    userId: string,
    dto: UpdateUserGovernanceDto,
  ) {
    // Step 1: Load target user and verify campus/role authorization plus self-suspension guard.
    const target = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        status: true,
        universityId: true,
      },
    });
    if (!target) {
      throw new NotFoundException('User account not found.');
    }

    this.assertCanModifyTargetUser(actor, target);

    if (target.id === actor.sub && dto.status && dto.status !== AccountStatus.ACTIVE) {
      throw new BadRequestException('You cannot suspend or ban your own active admin account.');
    }

    const shouldRevokeSessions =
      dto.status === AccountStatus.SUSPENDED ||
      dto.status === AccountStatus.BANNED ||
      dto.status === AccountStatus.DEACTIVATED;

    const existingSessions: Array<{ id: string }> =
      shouldRevokeSessions && typeof (this.prisma as any).session?.findMany === 'function'
        ? await (this.prisma as any).session
            .findMany({ where: { userId, isRevoked: false }, select: { id: true } })
            .catch(() => [])
        : [];

    // Step 2: Persist governance changes, revoke active sessions if suspended/banned/deactivated, and log the action.
    let auditEntry: any = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.user.update({
        where: { id: userId },
        data: {
          ...(dto.status !== undefined ? { status: dto.status } : {}),
          ...(dto.isMarketplaceRestricted !== undefined
            ? { isMarketplaceRestricted: dto.isMarketplaceRestricted }
            : {}),
          ...(dto.isMessagingRestricted !== undefined
            ? { isMessagingRestricted: dto.isMessagingRestricted }
            : {}),
          ...(dto.isWithdrawalFrozen !== undefined
            ? { isWithdrawalFrozen: dto.isWithdrawalFrozen }
            : {}),
          ...(dto.adminNotes !== undefined ? { adminNotes: dto.adminNotes.trim() || null } : {}),
        },
        select: {
          id: true,
          fullName: true,
          email: true,
          role: true,
          status: true,
          isMarketplaceRestricted: true,
          isMessagingRestricted: true,
          isWithdrawalFrozen: true,
          adminNotes: true,
        },
      });

      if (shouldRevokeSessions) {
        await tx.session.updateMany({
          where: { userId, isRevoked: false },
          data: { isRevoked: true },
        });
      }

      auditEntry = await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: 'USER_GOVERNANCE_UPDATED',
          targetType: 'User',
          targetId: userId,
          metadata: {
            previousStatus: target.status,
            nextStatus: next.status,
            isMarketplaceRestricted: next.isMarketplaceRestricted,
            isMessagingRestricted: next.isMessagingRestricted,
            isWithdrawalFrozen: next.isWithdrawalFrozen,
            revokedSessions: shouldRevokeSessions,
            reason: dto.reason.trim(),
          },
        },
      });

      return next;
    });

    await Promise.all([
      this.invalidateAuthUserCache(
        userId,
        existingSessions.map((s) => s.id),
        shouldRevokeSessions,
      ),
      this.onAuditCommitted(auditEntry),
    ]);

    return toJsonSafe(updated);
  }

  /**
   * Toggles a student's `isEmailVerified` status directly and writes an immutable audit log entry.
   */
  async verifyStudentAccount(
    actor: AuthenticatedUser,
    userId: string,
    dto: VerifyStudentDto,
  ) {
    // Step 1: Load target student and verify the actor is authorized to modify them.
    const target = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, universityId: true, isEmailVerified: true },
    });
    if (!target) {
      throw new NotFoundException('Student account not found.');
    }
    this.assertCanModifyTargetUser(actor, target);

    // Step 2: Update verification flag and record audit event in a single transaction.
    let auditEntry: any = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.user.update({
        where: { id: userId },
        data: { isEmailVerified: dto.verified },
        select: { id: true, fullName: true, email: true, isEmailVerified: true },
      });

      auditEntry = await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: dto.verified ? 'STUDENT_VERIFIED' : 'STUDENT_VERIFICATION_REVOKED',
          targetType: 'User',
          targetId: userId,
          metadata: { reason: dto.reason?.trim() || null },
        },
      });
      return next;
    });

    await Promise.all([
      this.invalidateAuthUserCache(userId),
      this.onAuditCommitted(auditEntry),
    ]);

    return toJsonSafe(updated);
  }

  /**
   * Force-revokes one specific session (if `sessionId` is supplied) or all active sessions for a user.
   */
  async revokeUserSessions(
    actor: AuthenticatedUser,
    userId: string,
    sessionId?: string,
  ) {
    const target = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, universityId: true },
    });
    if (!target) {
      throw new NotFoundException('User account not found.');
    }
    this.assertCanModifyTargetUser(actor, target);

    const targetSessions: Array<{ id: string }> = sessionId
      ? [{ id: sessionId }]
      : typeof (this.prisma as any).session?.findMany === 'function'
        ? await (this.prisma as any).session
            .findMany({ where: { userId, isRevoked: false }, select: { id: true } })
            .catch(() => [])
        : [];

    // Step 1: Mark matching unrevoked sessions as revoked and record an audit log entry.
    let auditEntry: any = null;
    const result = await this.prisma.$transaction(async (tx) => {
      const res = await tx.session.updateMany({
        where: {
          userId,
          ...(sessionId ? { id: sessionId } : {}),
          isRevoked: false,
        },
        data: { isRevoked: true },
      });

      auditEntry = await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: 'SESSION_REVOKED_BY_ADMIN',
          targetType: sessionId ? 'Session' : 'User',
          targetId: sessionId || userId,
          metadata: { targetUserId: userId, revokedCount: res.count },
        },
      });

      return { revokedCount: res.count };
    });

    await Promise.all([
      this.invalidateAuthUserCache(
        userId,
        targetSessions.map((s) => s.id),
        !sessionId,
      ),
      this.onAuditCommitted(auditEntry),
    ]);

    return result;
  }

  /**
   * Lists up to 80 student ID verification records, filtered by status and campus scope when applicable.
   */
  async listStudentVerifications(
    actor: AuthenticatedUser,
    status?: string,
  ) {
    const scopedUniId = this.assertCampusScope(actor);
    const where: Record<string, unknown> = {};
    if (status && status !== 'ALL') {
      where.verificationStatus = status;
    } else {
      where.verificationStatus = { in: ['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED'] };
    }
    if (scopedUniId) {
      where.universityId = scopedUniId;
    }

    // Why: studentProfile is accessed via dynamic property on PrismaService for schema-flexibility across environments.
    const items = await (this.prisma as any).studentProfile.findMany({
      where,
      orderBy: [{ verificationSubmittedAt: 'desc' }, { updatedAt: 'desc' }],
      include: {
        user: {
          select: {
            id: true,
            fullName: true,
            email: true,
            isEmailVerified: true,
            universityId: true,
            university: { select: { name: true, shortCode: true } },
          },
        },
      },
      take: 80,
    });

    return toJsonSafe(items);
  }

  /**
   * Approves, rejects, or expires a student ID verification submission and syncs `user.isEmailVerified`.
   */
  async reviewStudentVerification(
    actor: AuthenticatedUser,
    userId: string,
    dto: ReviewStudentVerificationDto,
  ) {
    // Step 1: Validate target user, campus permissions, and existing verification submission.
    const target = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, universityId: true },
    });
    if (!target) throw new NotFoundException('Student account not found.');
    this.assertCanModifyTargetUser(actor, target);

    const existing = await (this.prisma as any).studentProfile.findUnique({
      where: { userId },
    });
    if (!existing) {
      throw new NotFoundException('Student verification submission not found.');
    }

    // Step 2: Update the student profile (defaulting approval validity to 365 days), sync user flag, and audit.
    let auditEntry: any = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const nextProfile = await (tx as any).studentProfile.update({
        where: { userId },
        data: {
          verificationStatus: dto.status,
          verificationReviewedAt: new Date(),
          verificationReviewedBy: actor.sub,
          verificationNotes: dto.notes?.trim() || null,
          ...(dto.expiresAt
            ? { verificationExpiresAt: new Date(dto.expiresAt) }
            : dto.status === 'APPROVED'
              ? {
                  verificationExpiresAt: new Date(
                    Date.now() + 365 * 24 * 60 * 60 * 1000,
                  ),
                }
              : {}),
        },
      });

      await tx.user.update({
        where: { id: userId },
        data: { isEmailVerified: dto.status === 'APPROVED' },
      });

      auditEntry = await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: `STUDENT_ID_${dto.status}`,
          targetType: 'StudentProfile',
          targetId: userId,
          metadata: { notes: dto.notes?.trim() || null },
        },
      });

      return nextProfile;
    });

    await Promise.all([
      this.invalidateAuthUserCache(userId),
      this.onAuditCommitted(auditEntry),
      updated?.universityId
        ? (this.cache?.bumpVersion?.(`univ:ver:${updated.universityId}`) ?? Promise.resolve())
        : Promise.resolve(),
      this.cache?.bumpVersion?.(`acad:user:ver:${userId}`) ?? Promise.resolve(),
    ]);

    return toJsonSafe(updated);
  }

  /**
   * Assigns an RBAC role (and optional university assignment) to a user, with SUPER_ADMIN safeguards.
   */
  async assignStaffRole(
    actor: AuthenticatedUser,
    userId: string,
    dto: AssignStaffRoleDto,
  ) {
    // Step 1: Enforce ADMIN / SUPER_ADMIN authorization and prevent unauthorized SUPER_ADMIN escalation.
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN') {
      throw new ForbiddenException(
        'Only platform administrators may modify staff RBAC roles.',
      );
    }

    if (dto.role === Role.SUPER_ADMIN && actor.role !== 'SUPER_ADMIN') {
      throw new ForbiddenException(
        'Only an existing SUPER_ADMIN may assign the SUPER_ADMIN role.',
      );
    }

    // Step 2: Verify target exists and prevent non-SUPER_ADMINs from altering a SUPER_ADMIN account.
    const target = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, universityId: true },
    });
    if (!target) {
      throw new NotFoundException('User account not found.');
    }

    if (target.role === Role.SUPER_ADMIN && actor.role !== 'SUPER_ADMIN') {
      throw new ForbiddenException(
        'Only SUPER_ADMIN may change a SUPER_ADMIN account role.',
      );
    }

    // Step 3: Guard against locking the platform out by demoting the last SUPER_ADMIN.
    if (target.role === Role.SUPER_ADMIN && dto.role !== Role.SUPER_ADMIN) {
      const remainingSuperAdmins = await this.prisma.user.count({
        where: { role: Role.SUPER_ADMIN, id: { not: userId } },
      });
      if (remainingSuperAdmins === 0) {
        throw new BadRequestException('Cannot demote the last remaining SUPER_ADMIN account.');
      }
    }

    // Step 4: Persist the new role and audit the change atomically.
    let auditEntry: any = null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.user.update({
        where: { id: userId },
        data: {
          role: dto.role,
          ...(dto.universityId !== undefined ? { universityId: dto.universityId } : {}),
        },
        select: {
          id: true,
          fullName: true,
          email: true,
          role: true,
          universityId: true,
        },
      });

      auditEntry = await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: 'STAFF_ROLE_UPDATED',
          targetType: 'User',
          targetId: userId,
          metadata: {
            previousRole: target.role,
            nextRole: dto.role,
            reason: dto.reason.trim(),
          },
        },
      });

      return next;
    });

    await Promise.all([
      this.invalidateAuthUserCache(userId),
      this.onAuditCommitted(auditEntry),
    ]);

    return toJsonSafe(updated);
  }

  /**
   * Lists up to 60 agency organizations matching an optional name or slug search term.
   */
  async listAgencies(actor: AuthenticatedUser, search?: string) {
    // Validates CAMPUS_ADMIN university assignment even though organizations are global records.
    this.assertCampusScope(actor);
    const items = await this.prisma.organization.findMany({
      where: search?.trim()
        ? {
            OR: [
              { name: { contains: search.trim(), mode: 'insensitive' } },
              { slug: { contains: search.trim(), mode: 'insensitive' } },
            ],
          }
        : undefined,
      orderBy: { createdAt: 'desc' },
      take: 60,
      include: {
        owner: { select: { id: true, fullName: true, email: true } },
        _count: {
          select: {
            members: true,
            freelancerContracts: true,
            clientContracts: true,
            jobs: true,
          },
        },
      },
    });
    return toJsonSafe(items);
  }

  /**
   * Grants or revokes verified status on an agency organization (global admins only).
   */
  async verifyAgency(actor: AuthenticatedUser, orgId: string, verified: boolean) {
    // Why: Agencies operate platform-wide across campuses, so CAMPUS_ADMIN accounts cannot verify them.
    if (actor.role === 'CAMPUS_ADMIN') {
      throw new ForbiddenException('Campus admins cannot verify global agencies.');
    }
    const existing = await this.prisma.organization.findUnique({ where: { id: orgId } });
    if (!existing) throw new NotFoundException('Agency organization not found.');

    // Atomically update verification state and record an immutable audit entry.
    let auditEntry: any = null;
    const saved = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.organization.update({
        where: { id: orgId },
        data: { isVerified: verified },
      });
      auditEntry = await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: verified ? 'AGENCY_VERIFIED' : 'AGENCY_UNVERIFIED',
          targetType: 'Organization',
          targetId: orgId,
        },
      });
      return toJsonSafe(updated);
    });
    await this.onAuditCommitted(auditEntry);
    return saved;
  }

  /**
   * Lists universities with their verified domains and user/job/complaint counts (filtered to the actor's campus if scoped).
   */
  async listUniversities(actor: AuthenticatedUser) {
    const scopedUniId = this.assertCampusScope(actor);
    const items = await this.prisma.university.findMany({
      where: scopedUniId ? { id: scopedUniId } : undefined,
      orderBy: { createdAt: 'desc' },
      include: {
        domains: { orderBy: { isPrimary: 'desc' } },
        _count: { select: { users: true, jobs: true, complaints: true } },
      },
    });
    return toJsonSafe(items);
  }

  /**
   * Updates a university's approval/onboarding status and records the reason in the audit log.
   */
  async updateUniversityStatus(
    actor: AuthenticatedUser,
    universityId: string,
    dto: UpdateUniversityStatusDto,
  ) {
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Only platform admins may modify university approval status.');
    }
    const uni = await this.prisma.university.findUnique({ where: { id: universityId } });
    if (!uni) throw new NotFoundException('University not found.');

    // Atomically change status and preserve previous/next values in the audit metadata.
    let auditEntry: any = null;
    const saved = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.university.update({
        where: { id: universityId },
        data: { status: dto.status },
      });
      auditEntry = await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: 'UNIVERSITY_STATUS_UPDATED',
          targetType: 'University',
          targetId: universityId,
          metadata: { previousStatus: uni.status, nextStatus: dto.status, reason: dto.reason.trim() },
        },
      });
      return toJsonSafe(updated);
    });
    await this.onAuditCommitted(auditEntry);
    return saved;
  }

  /**
   * Registers a new institutional email domain under a university after verifying uniqueness.
   */
  async addUniversityDomain(
    actor: AuthenticatedUser,
    universityId: string,
    dto: AddUniversityDomainDto,
  ) {
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Only platform admins may manage institutional domains.');
    }
    // Step 1: Normalize domain to lowercase and reject duplicates across universities.
    const domain = dto.domain.trim().toLowerCase();
    const existing = await this.prisma.universityDomain.findUnique({ where: { domain } });
    if (existing) throw new ConflictException('Domain is already registered.');

    // Step 2: Create the domain record and audit entry together.
    let auditEntry: any = null;
    const saved = await this.prisma.$transaction(async (tx) => {
      const created = await tx.universityDomain.create({
        data: {
          universityId,
          domain,
          isVerified: dto.isVerified ?? true,
        },
      });
      auditEntry = await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: 'UNIVERSITY_DOMAIN_ADDED',
          targetType: 'UniversityDomain',
          targetId: created.id,
          metadata: { universityId, domain },
        },
      });
      return toJsonSafe(created);
    });
    await this.onAuditCommitted(auditEntry);
    return saved;
  }

  // ---------------------------------------------------------------------------
  // MARKETPLACE MANAGEMENT (JOBS, SERVICES, PORTFOLIOS, REVIEWS, CATEGORIES)
  // ---------------------------------------------------------------------------

  /**
   * Lists up to 60 marketplace job listings filtered by campus scope, status, and title/category search.
   */
  async listJobs(actor: AuthenticatedUser, search?: string, status?: string) {
    const scopedUniId = this.assertCampusScope(actor);
    const where: Prisma.JobWhereInput = {};
    if (scopedUniId) where.universityId = scopedUniId;
    if (status && status !== 'ALL') where.status = status as any;
    if (search?.trim()) {
      where.OR = [
        { title: { contains: search.trim(), mode: 'insensitive' } },
        { category: { contains: search.trim(), mode: 'insensitive' } },
      ];
    }

    const items = await this.prisma.job.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 60,
      include: {
        client: { select: { id: true, fullName: true, email: true } },
        university: { select: { id: true, name: true, shortCode: true } },
      },
    });
    return toJsonSafe(items);
  }

  /**
   * Lists up to 60 marketplace service listings with pricing packages and manually joined seller details.
   */
  async listServices(actor: AuthenticatedUser, search?: string, status?: string) {
    const scopedUniId = this.assertCampusScope(actor);
    const where: Prisma.ServiceListingWhereInput = {};
    if (scopedUniId) where.universityId = scopedUniId;
    if (status && status !== 'ALL') where.status = status;
    if (search?.trim()) {
      where.OR = [
        { title: { contains: search.trim(), mode: 'insensitive' } },
        { category: { contains: search.trim(), mode: 'insensitive' } },
      ];
    }

    const items = await this.prisma.serviceListing.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 60,
      include: {
        packages: { orderBy: { priceMinor: 'asc' }, take: 3 },
      },
    });
    // Why: Batch-load distinct seller summaries in one query to avoid N+1 database round-trips.
    const sellerIds = Array.from(new Set(items.map((s) => s.sellerId)));
    const sellers = sellerIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: sellerIds } },
          select: { id: true, fullName: true, email: true },
        })
      : [];
    const sellerMap = new Map(sellers.map((u) => [u.id, u]));

    return toJsonSafe(
      items.map((svc) => ({
        ...svc,
        seller: sellerMap.get(svc.sellerId) ?? null,
      })),
    );
  }

  /**
   * Lists up to 60 marketplace reviews with author, target user, and contract details (campus-scoped if applicable).
   */
  async listReviews(actor: AuthenticatedUser) {
    const scopedUniId = this.assertCampusScope(actor);
    const items = await this.prisma.review.findMany({
      where: scopedUniId
        ? {
            OR: [
              { author: { universityId: scopedUniId } },
              { targetUser: { universityId: scopedUniId } },
            ],
          }
        : undefined,
      orderBy: { createdAt: 'desc' },
      take: 60,
      include: {
        author: { select: { id: true, fullName: true, email: true } },
        targetUser: { select: { id: true, fullName: true, email: true } },
        contract: { select: { id: true, title: true } },
      },
    });
    return toJsonSafe(items);
  }

  /**
   * Lists up to 60 portfolio projects with manually joined owner details for moderation review.
   */
  async listPortfolioProjects(actor: AuthenticatedUser) {
    this.assertCampusScope(actor);
    const items = await this.prisma.portfolioProject.findMany({
      orderBy: { createdAt: 'desc' },
      take: 60,
    });
    // Batch-load distinct project owners into a lookup map to avoid N+1 user queries.
    const userIds = Array.from(new Set(items.map((p) => p.userId)));
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, fullName: true, email: true },
        })
      : [];
    const userMap = new Map(users.map((u) => [u.id, u]));
    return toJsonSafe(
      items.map((p) => ({
        ...p,
        owner: userMap.get(p.userId) ?? null,
      })),
    );
  }

  /**
   * Moderates or restores a marketplace entity (`JOB`, `SERVICE`, `REVIEW`, or `PORTFOLIO`) inside a transaction.
   */
  async moderateMarketplaceEntity(
    actor: AuthenticatedUser,
    dto: ModerateMarketplaceEntityDto,
  ) {
    const moderated = dto.action === 'MODERATE';
    let auditEntry: any = null;
    const saved = await this.prisma.$transaction(async (tx) => {
      let updated: unknown;

      // Step 1: Apply moderation state to the matching entity table (enforcing campus isolation on jobs/services).
      if (dto.entityType === 'JOB') {
        const job = await tx.job.findUnique({ where: { id: dto.entityId } });
        if (!job) throw new NotFoundException('Job listing not found.');
        const scopedUniId = this.assertCampusScope(actor);
        if (scopedUniId && job.universityId !== scopedUniId) {
          throw new ForbiddenException('Access denied: job belongs to another campus.');
        }
        updated = await tx.job.update({
          where: { id: dto.entityId },
          data: {
            isModerated: moderated,
            moderationReason: moderated ? dto.reason.trim() : null,
          },
        });
      } else if (dto.entityType === 'SERVICE') {
        const svc = await tx.serviceListing.findUnique({ where: { id: dto.entityId } });
        if (!svc) throw new NotFoundException('Service listing not found.');
        const scopedUniId = this.assertCampusScope(actor);
        if (scopedUniId && svc.universityId !== scopedUniId) {
          throw new ForbiddenException('Access denied: service belongs to another campus.');
        }
        updated = await tx.serviceListing.update({
          where: { id: dto.entityId },
          data: {
            isModerated: moderated,
            moderationReason: moderated ? dto.reason.trim() : null,
            status: moderated ? 'MODERATED' : 'ACTIVE',
          },
        });
      } else if (dto.entityType === 'PORTFOLIO') {
        const portfolio = await tx.portfolioProject.findUnique({ where: { id: dto.entityId } });
        if (!portfolio) throw new NotFoundException('Portfolio project not found.');
        updated = await tx.portfolioProject.update({
          where: { id: dto.entityId },
          data: {
            isModerated: moderated,
            moderationReason: moderated ? dto.reason.trim() : null,
          },
        });
      } else {
        // Step 2 (Review branch): Toggle moderation and recalculate the target user's public average rating.
        const rev = await tx.review.findUnique({ where: { id: dto.entityId } });
        if (!rev) throw new NotFoundException('Review not found.');
        updated = await tx.review.update({
          where: { id: dto.entityId },
          data: { isModerated: moderated },
        });
        // Why: Only unmoderated reviews should count toward freelancer and client average ratings.
        const agg = await tx.review.aggregate({
          where: { targetUserId: rev.targetUserId, isModerated: false },
          _avg: { rating: true },
        });
        const newAvg = agg._avg.rating ?? 0;
        await tx.freelancerProfile.updateMany({
          where: { userId: rev.targetUserId },
          data: { averageRating: newAvg },
        });
        await tx.clientProfile.updateMany({
          where: { userId: rev.targetUserId },
          data: { averageRating: newAvg },
        });
      }

      // Step 3: Append an immutable moderation audit entry before committing.
      auditEntry = await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: `MARKETPLACE_${dto.entityType}_${dto.action}`,
          targetType: dto.entityType,
          targetId: dto.entityId,
          metadata: { reason: dto.reason.trim() },
        },
      });

      return toJsonSafe(updated);
    });
    await Promise.all([
      this.onAuditCommitted(auditEntry),
      this.cache?.bumpVersion?.('mkt:ver:global') ?? Promise.resolve(),
      this.cache?.bumpVersion?.('svc:ver:global') ?? Promise.resolve(),
    ]);
    return saved;
  }

  /**
   * Lists all marketplace categories ordered alphabetically along with their linked skills and job counts.
   */
  async listCategories() {
    const loadCategories = async () => {
      const items = await this.prisma.category.findMany({
        orderBy: { name: 'asc' },
        include: {
          skills: { orderBy: { name: 'asc' } },
          _count: { select: { jobs: true } },
        },
      });
      return toJsonSafe(items);
    };
    if (typeof this.cache?.getOrSet === 'function') {
      return this.cache.getOrSet('mkt:cat:all', 300, loadCategories);
    }
    return loadCategories();
  }

  /**
   * Creates or updates a marketplace category, links any submitted skill tags, and records an audit entry.
   */
  async upsertCategory(actor: AuthenticatedUser, dto: ManageCategoryDto) {
    // Step 1: Restrict taxonomy edits to platform administrators and validate the normalized slug.
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN') {
      throw new ForbiddenException('Only platform administrators may manage categories.');
    }
    const slug = sanitizeSlug(dto.slug || dto.name);
    if (!slug) throw new BadRequestException('Valid category name or slug required.');

    // Step 2: Update by ID or upsert by slug, attach skills, log the change, and return the hydrated category.
    let auditEntry: any = null;
    const saved = await this.prisma.$transaction(async (tx) => {
      const category = dto.id
        ? await tx.category.update({
            where: { id: dto.id },
            data: { name: dto.name.trim(), slug, description: dto.description?.trim() || null },
          })
        : await tx.category.upsert({
            where: { slug },
            update: { name: dto.name.trim(), description: dto.description?.trim() || null },
            create: { name: dto.name.trim(), slug, description: dto.description?.trim() || null },
          });

      if (dto.skills && dto.skills.length > 0) {
        for (const rawSkill of dto.skills) {
          const skillName = rawSkill.trim();
          if (!skillName) continue;
          await tx.skill.upsert({
            where: { name: skillName },
            update: { categoryId: category.id },
            create: { name: skillName, categoryId: category.id },
          });
        }
      }

      auditEntry = await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: dto.id ? 'CATEGORY_UPDATED' : 'CATEGORY_CREATED',
          targetType: 'Category',
          targetId: category.id,
          metadata: { name: category.name, slug: category.slug },
        },
      });

      return tx.category.findUnique({
        where: { id: category.id },
        include: { skills: true, _count: { select: { jobs: true } } },
      });
    });
    await Promise.all([
      this.onAuditCommitted(auditEntry),
      this.cache?.del?.('mkt:cat:all') ?? Promise.resolve(),
    ]);
    return saved;
  }

  // ---------------------------------------------------------------------------
  // WORK & SUPPORT (CONTRACTS, TICKETS, CONTENT REPORTS)
  // ---------------------------------------------------------------------------

  /**
   * Lists up to 60 contracts with milestone summaries and dispute/invoice counts, scoped to campus if needed.
   */
  async listContracts(actor: AuthenticatedUser, status?: string, search?: string) {
    const scopedUniId = this.assertCampusScope(actor);
    const where: Prisma.ContractWhereInput = {};
    if (status && status !== 'ALL') where.status = status as any;
    // Why: A campus admin can inspect contracts where either party belongs to their university.
    if (scopedUniId) {
      where.OR = [
        { client: { universityId: scopedUniId } },
        { freelancer: { universityId: scopedUniId } },
      ];
    }
    if (search?.trim()) {
      where.title = { contains: search.trim(), mode: 'insensitive' };
    }

    const items = await this.prisma.contract.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 60,
      include: {
        client: { select: { id: true, fullName: true, email: true } },
        freelancer: { select: { id: true, fullName: true, email: true } },
        milestones: {
          orderBy: { sequenceOrder: 'asc' },
          select: { id: true, title: true, amountMinor: true, currency: true, status: true },
        },
        _count: { select: { disputes: true, invoices: true } },
      },
    });
    return toJsonSafe(items);
  }

  /**
   * Loads full contract details (parties, milestones, deliverables, payments, disputes, invoices) with campus check.
   */
  async getContractDetail(actor: AuthenticatedUser, contractId: string) {
    const contract = await this.prisma.contract.findUnique({
      where: { id: contractId },
      include: {
        client: { select: { id: true, fullName: true, email: true, universityId: true } },
        freelancer: { select: { id: true, fullName: true, email: true, universityId: true } },
        milestones: {
          orderBy: { sequenceOrder: 'asc' },
          include: {
            deliverables: {
              orderBy: { createdAt: 'desc' },
              select: { id: true, status: true, notes: true, reviewFeedback: true, createdAt: true },
            },
            payments: {
              orderBy: { createdAt: 'desc' },
              select: {
                id: true,
                provider: true,
                providerOrderId: true,
                amountMinor: true,
                currency: true,
                status: true,
                createdAt: true,
              },
            },
          },
        },
        disputes: { orderBy: { createdAt: 'desc' } },
        invoices: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!contract) throw new NotFoundException('Contract not found.');

    // Enforce campus isolation unless either contract party belongs to the CAMPUS_ADMIN's university.
    const scopedUniId = this.assertCampusScope(actor);
    if (
      scopedUniId &&
      contract.client.universityId !== scopedUniId &&
      contract.freelancer.universityId !== scopedUniId
    ) {
      throw new ForbiddenException('Access denied: contract is outside your campus scope.');
    }

    return toJsonSafe(contract);
  }

  /**
   * Lists up to 60 support tickets with manually joined requester and assignee summaries.
   */
  async listSupportTickets(actor: AuthenticatedUser, status?: string) {
    const scopedUniId = this.assertCampusScope(actor);
    const where: Prisma.SupportTicketWhereInput = {};
    if (scopedUniId) where.universityId = scopedUniId;
    if (status && status !== 'ALL' && Object.values(TicketStatus).includes(status as TicketStatus)) {
      where.status = status as TicketStatus;
    }

    const items = await this.prisma.supportTicket.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      take: 60,
    });
    // Deduplicate requester and assignee IDs so we only run a single batched user lookup.
    const userIds = Array.from(
      new Set(items.flatMap((t) => [t.requesterId, t.assignedToId].filter(Boolean) as string[])),
    );
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, fullName: true, email: true, role: true },
        })
      : [];
    const userMap = new Map(users.map((u) => [u.id, u]));

    return toJsonSafe(
      items.map((t) => ({
        ...t,
        requester: userMap.get(t.requesterId) ?? null,
        assignedTo: t.assignedToId ? userMap.get(t.assignedToId) ?? null : null,
      })),
    );
  }

  /**
   * Persists a new user-submitted support ticket with normalized defaults (`GENERAL` category, `NORMAL` priority).
   */
  async createSupportTicket(
    requesterId: string,
    universityId: string | null | undefined,
    dto: CreateSupportTicketDto,
  ) {
    const created = await this.prisma.supportTicket.create({
      data: {
        requesterId,
        universityId: universityId || null,
        contractId: dto.contractId || null,
        category: dto.category?.trim() || 'GENERAL',
        priority: dto.priority ?? TicketPriority.NORMAL,
        subject: dto.subject.trim(),
        description: dto.description.trim(),
      },
    });
    return toJsonSafe(created);
  }

  /**
   * Updates a support ticket's status, priority, assignee, or notes and stamps `resolvedAt` when resolved/closed.
   */
  async updateSupportTicket(
    actor: AuthenticatedUser,
    ticketId: string,
    dto: UpdateSupportTicketDto,
  ) {
    // Step 1: Ensure ticket exists and falls within the actor's campus boundary.
    const existing = await this.prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!existing) throw new NotFoundException('Support ticket not found.');
    const scopedUniId = this.assertCampusScope(actor);
    if (scopedUniId && existing.universityId !== scopedUniId) {
      throw new ForbiddenException('Access denied: ticket is outside your campus scope.');
    }

    // Step 2: Update ticket fields (setting or clearing resolvedAt based on terminal status) and write audit log.
    let auditEntry: any = null;
    const saved = await this.prisma.$transaction(async (tx) => {
      const nextStatus = dto.status ?? existing.status;
      const updated = await tx.supportTicket.update({
        where: { id: ticketId },
        data: {
          status: nextStatus,
          ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
          ...(dto.assignedToId !== undefined ? { assignedToId: dto.assignedToId } : {}),
          ...(dto.resolutionNotes !== undefined ? { resolutionNotes: dto.resolutionNotes.trim() || null } : {}),
          resolvedAt:
            nextStatus === TicketStatus.RESOLVED || nextStatus === TicketStatus.CLOSED
              ? new Date()
              : null,
        },
      });
      auditEntry = await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: 'SUPPORT_TICKET_UPDATED',
          targetType: 'SupportTicket',
          targetId: ticketId,
          metadata: { previousStatus: existing.status, nextStatus },
        },
      });
      return toJsonSafe(updated);
    });
    await this.onAuditCommitted(auditEntry);
    return saved;
  }

  /**
   * Lists up to 60 user-submitted content/abuse reports with joined reporter user profiles.
   */
  async listContentReports(status?: string) {
    const where: Prisma.ContentReportWhereInput = {};
    if (status && status !== 'ALL' && Object.values(ReportStatus).includes(status as ReportStatus)) {
      where.status = status as ReportStatus;
    }
    const items = await this.prisma.contentReport.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 60,
    });
    const reporterIds = Array.from(new Set(items.map((r) => r.reporterId)));
    const users = reporterIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: reporterIds } },
          select: { id: true, fullName: true, email: true },
        })
      : [];
    const userMap = new Map(users.map((u) => [u.id, u]));
    return toJsonSafe(
      items.map((r) => ({
        ...r,
        reporter: userMap.get(r.reporterId) ?? null,
      })),
    );
  }

  /**
   * Records a new content/abuse report submitted by a user against a marketplace entity.
   */
  async createContentReport(reporterId: string, dto: CreateContentReportDto) {
    const created = await this.prisma.contentReport.create({
      data: {
        reporterId,
        entityType: dto.entityType,
        entityId: dto.entityId,
        reason: dto.reason.trim(),
        details: dto.details?.trim() || null,
      },
    });
    return toJsonSafe(created);
  }

  /**
   * Updates a content report's resolution status and note, and logs the moderation decision.
   */
  async updateContentReport(
    actor: AuthenticatedUser,
    reportId: string,
    dto: UpdateContentReportDto,
  ) {
    const existing = await this.prisma.contentReport.findUnique({ where: { id: reportId } });
    if (!existing) throw new NotFoundException('Content report not found.');

    // Record reviewer identity, resolution status/note, and audit trail atomically.
    let auditEntry: any = null;
    const saved = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.contentReport.update({
        where: { id: reportId },
        data: {
          status: dto.status,
          reviewedById: actor.sub,
          resolutionNote: dto.resolutionNote.trim(),
        },
      });
      auditEntry = await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: 'CONTENT_REPORT_REVIEWED',
          targetType: 'ContentReport',
          targetId: reportId,
          metadata: {
            entityType: existing.entityType,
            entityId: existing.entityId,
            status: dto.status,
            resolutionNote: dto.resolutionNote.trim(),
          },
        },
      });
      return toJsonSafe(updated);
    });
    await this.onAuditCommitted(auditEntry);
    return saved;
  }

  // ---------------------------------------------------------------------------
  // SECURITY CENTRE, SESSIONS, SETTINGS & IMMUTABLE AUDIT LOGS
  // ---------------------------------------------------------------------------

  /**
   * Returns a live Security Centre snapshot: active sessions, failed webhooks/payments, restricted users, and key audits.
   */
  async listSecurityOverview(actor: AuthenticatedUser) {
    const scopedUniId = this.assertCampusScope(actor);
    // Run all five security telemetry queries concurrently (campus-scoped for sessions and restricted users).
    const [activeSessions, failedWebhooks, failedPayments, restrictedUsers, recentSecurityAudits] =
      await Promise.all([
        this.prisma.session.findMany({
          where: {
            isRevoked: false,
            expiresAt: { gt: new Date() },
            ...(scopedUniId ? { user: { universityId: scopedUniId } } : {}),
          },
          orderBy: { createdAt: 'desc' },
          take: 40,
          select: {
            id: true,
            userId: true,
            deviceInfo: true,
            ipAddress: true,
            expiresAt: true,
            createdAt: true,
            user: { select: { id: true, fullName: true, email: true, role: true } },
          },
        }),
        this.prisma.providerWebhookEvent.findMany({
          where: { processingState: 'FAILED' },
          orderBy: { createdAt: 'desc' },
          take: 20,
          select: {
            id: true,
            provider: true,
            externalEventId: true,
            eventType: true,
            signatureVerified: true,
            errorMessage: true,
            createdAt: true,
          },
        }),
        this.prisma.payment.findMany({
          where: { status: PaymentOrderStatus.FAILED },
          orderBy: { updatedAt: 'desc' },
          take: 20,
          select: {
            id: true,
            provider: true,
            providerOrderId: true,
            amountMinor: true,
            currency: true,
            updatedAt: true,
            client: { select: { id: true, fullName: true, email: true } },
          },
        }),
        this.prisma.user.findMany({
          where: {
            ...(scopedUniId ? { universityId: scopedUniId } : {}),
            OR: [
              { status: { not: AccountStatus.ACTIVE } },
              { isMarketplaceRestricted: true },
              { isMessagingRestricted: true },
              { isWithdrawalFrozen: true },
            ],
          },
          orderBy: { updatedAt: 'desc' },
          take: 25,
          select: {
            id: true,
            fullName: true,
            email: true,
            role: true,
            status: true,
            isMarketplaceRestricted: true,
            isMessagingRestricted: true,
            isWithdrawalFrozen: true,
            updatedAt: true,
          },
        }),
        this.prisma.auditLog.findMany({
          where: {
            action: {
              in: [
                'USER_GOVERNANCE_UPDATED',
                'SESSION_REVOKED_BY_ADMIN',
                'STAFF_ROLE_UPDATED',
                'DISPUTE_RESOLVED_REFUND',
                'DISPUTE_RESOLVED_RELEASE',
                'PAYOUT_REVERSED',
              ],
            },
          },
          orderBy: { createdAt: 'desc' },
          take: 25,
          include: {
            actor: { select: { id: true, fullName: true, role: true } },
          },
        }),
      ]);

    return toJsonSafe({
      activeSessions,
      failedWebhooks,
      failedPayments,
      restrictedUsers,
      recentSecurityAudits,
    });
  }

  /**
   * Returns all platform settings by overlaying persisted database rows onto `DEFAULT_PLATFORM_SETTINGS`.
   */
  async getPlatformSettings(actor: AuthenticatedUser) {
    if (actor.role === 'CAMPUS_ADMIN') {
      throw new ForbiddenException('Global platform settings require platform administrator access.');
    }

    const computeSettings = async () => {
      // Step 1: Load saved overrides from PostgreSQL and index them by key.
      const stored = await this.prisma.platformSetting.findMany({
        orderBy: { key: 'asc' },
      });
      const storedMap = new Map(stored.map((s) => [s.key, s]));

      // Step 2: Merge built-in defaults with any stored overrides.
      const merged = Object.entries(DEFAULT_PLATFORM_SETTINGS).map(([key, def]) => {
        const row = storedMap.get(key);
        return {
          key,
          category: row?.category ?? def.category,
          valueJson: (row?.valueJson as Record<string, unknown> | undefined) ?? def.valueJson,
          updatedById: row?.updatedById ?? null,
          updatedAt: row?.updatedAt ?? null,
        };
      });

      // Step 3: Append any custom database-only setting keys not defined in DEFAULT_PLATFORM_SETTINGS.
      for (const row of stored) {
        if (!DEFAULT_PLATFORM_SETTINGS[row.key]) {
          merged.push({
            key: row.key,
            category: row.category,
            valueJson: row.valueJson as Record<string, unknown>,
            updatedById: row.updatedById,
            updatedAt: row.updatedAt,
          });
        }
      }

      return toJsonSafe(merged);
    };

    if (typeof this.cache?.getOrSet === 'function') {
      return this.cache.getOrSet('admin:settings:all', 300, computeSettings);
    }
    return computeSettings();
  }

  /**
   * Creates or updates a platform setting/feature flag while blocking secret-like keys from being stored in DB JSON.
   */
  async upsertPlatformSetting(actor: AuthenticatedUser, dto: UpsertPlatformSettingDto) {
    // Step 1: Restrict settings mutations to ADMIN / SUPER_ADMIN.
    if (actor.role !== 'ADMIN' && actor.role !== 'SUPER_ADMIN') {
      throw new ForbiddenException(
        'Only platform administrators may update platform settings or feature flags.',
      );
    }

    // Step 2: Normalize the key and reject credential/secret names (Why: secrets belong in env/vault, not DB settings).
    const cleanKey = dto.key.trim().toLowerCase();
    const forbiddenSecretPattern = /(secret|password|token|private_key|api_key)/i;
    if (forbiddenSecretPattern.test(cleanKey)) {
      throw new BadRequestException('Secrets and credentials cannot be stored in platform settings.');
    }

    // Step 3: Upsert the setting row and append an audit entry atomically.
    let auditEntry: any = null;
    const saved = await this.prisma.$transaction(async (tx) => {
      const row = await tx.platformSetting.upsert({
        where: { key: cleanKey },
        update: {
          valueJson: dto.valueJson as Prisma.InputJsonValue,
          category: dto.category?.trim() || 'GENERAL',
          updatedById: actor.sub,
        },
        create: {
          key: cleanKey,
          valueJson: dto.valueJson as Prisma.InputJsonValue,
          category: dto.category?.trim() || 'GENERAL',
          updatedById: actor.sub,
        },
      });

      auditEntry = await tx.auditLog.create({
        data: {
          actorId: actor.sub,
          action: 'PLATFORM_SETTING_UPDATED',
          targetType: 'PlatformSetting',
          targetId: cleanKey,
          metadata: {
            category: row.category,
            reason: dto.reason?.trim() || null,
          },
        },
      });

      return toJsonSafe(row);
    });

    await Promise.all([
      this.cache?.del?.('admin:settings:all') ?? Promise.resolve(),
      this.onAuditCommitted(auditEntry),
    ]);
    return saved;
  }

  /**
   * Returns paginated immutable audit log entries filtered by action, target type, or free-text search.
   */
  async listAuditLogs(
    actor: AuthenticatedUser,
    query: { action?: string; targetType?: string; search?: string; page?: number; limit?: number },
  ) {
    // Step 1: Validate campus scope and clamp pagination bounds (max 100 rows per page).
    this.assertCampusScope(actor);
    const page = Math.max(1, Number(query.page || 1));
    const limit = Math.min(100, Math.max(1, Number(query.limit || 40)));
    const skip = (page - 1) * limit;

    const loadAuditPage = async () => {
      if (typeof this.auditArchive?.listLogs === 'function') {
        const archived = await this.auditArchive.listLogs({
          action: query.action,
          targetType: query.targetType,
          search: query.search,
          skip,
          take: limit,
        });
        if (archived) {
          return toJsonSafe({ items: archived.logs, total: archived.total, page, limit });
        }
      }

      // Step 2: Assemble dynamic filters for action, targetType, and case-insensitive search.
      const where: Prisma.AuditLogWhereInput = {};
      if (query.action?.trim()) {
        where.action = { contains: query.action.trim(), mode: 'insensitive' };
      }
      if (query.targetType?.trim() && query.targetType !== 'ALL') {
        where.targetType = query.targetType.trim();
      }
      if (query.search?.trim()) {
        const q = query.search.trim();
        where.OR = [
          { action: { contains: q, mode: 'insensitive' } },
          { targetType: { contains: q, mode: 'insensitive' } },
          { targetId: { contains: q, mode: 'insensitive' } },
        ];
      }

      const [items, total] = await Promise.all([
        this.prisma.auditLog.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
          include: {
            actor: { select: { id: true, fullName: true, email: true, role: true } },
          },
        }),
        this.prisma.auditLog.count({ where }),
      ]);

      this.triggerAuditBackfillIfNeeded();

      return toJsonSafe({ items, total, page, limit });
    };

    if (typeof this.cache?.getOrSetVersioned === 'function') {
      const subKey = `admin:audit:${query.action || ''}:${query.targetType || 'ALL'}:${query.search || ''}:${page}:${limit}`;
      return this.cache.getOrSetVersioned('admin:audit:ver', subKey, 15, loadAuditPage);
    }
    return loadAuditPage();
  }
}
