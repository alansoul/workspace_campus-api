import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { WorkspaceMode, OrganizationRole, OrganizationMemberStatus } from '@prisma/client';
import { AuthService } from '../../../src/modules/iam/services/auth.service.js';
import { ProfilesService } from '../../../src/modules/freelance/services/profiles.service.js';
import { OrganizationsService } from '../../../src/modules/freelance/services/organizations.service.js';

describe('Northstar Task 2: Single-Account Role Switching, Profiles & Organizations', () => {
  const mockPrisma = {
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
      findFirst: vi.fn(),
    },
    session: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    freelancerProfile: {
      upsert: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      findUnique: vi.fn(),
    },
    clientProfile: {
      upsert: vi.fn(),
      findUnique: vi.fn(),
    },
    organization: {
      findUnique: vi.fn(),
      create: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    organizationMember: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
      findMany: vi.fn(),
    },
    contract: {
      findMany: vi.fn(),
    },
    proposal: {
      count: vi.fn(),
    },
    timeEntry: {
      findMany: vi.fn(),
    },
    auditLog: {
      create: vi.fn(),
    },
    $transaction: vi.fn(),
  } as any;

  const mockPasswordService = { verify: vi.fn(), hash: vi.fn() } as any;
  const mockOtpService = { consumeNativeChallenge: vi.fn() } as any;
  const mockJwtService = { signAsync: vi.fn(), verifyAsync: vi.fn() } as any;

  let authService: AuthService;
  let profilesService: ProfilesService;
  let organizationsService: OrganizationsService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (cb: (tx: any) => Promise<unknown>) =>
      cb(mockPrisma),
    );
    authService = new AuthService(
      mockPrisma,
      mockPasswordService,
      mockOtpService,
      mockJwtService,
    );
    profilesService = new ProfilesService(mockPrisma);
    organizationsService = new OrganizationsService(mockPrisma);
  });

  it('rejects non-admin workspace switch to ADMIN while permitting verified admin switch', async () => {
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'u-student',
      email: 'student@campus.edu',
      role: 'STUDENT',
      isClientEnabled: true,
      isFreelancerEnabled: true,
      activeOrganizationId: null,
    });

    await expect(
      authService.switchWorkspaceMode('u-student', { mode: WorkspaceMode.ADMIN }),
    ).rejects.toThrow(ForbiddenException);

    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'u-admin',
      email: 'admin@campus.edu',
      role: 'ADMIN',
      isClientEnabled: true,
      isFreelancerEnabled: true,
      activeOrganizationId: null,
    });
    mockPrisma.user.update.mockResolvedValueOnce({
      id: 'u-admin',
      activeWorkspaceMode: WorkspaceMode.ADMIN,
      activeOrganizationId: null,
      isClientEnabled: true,
      isFreelancerEnabled: true,
    });

    const result = await authService.switchWorkspaceMode('u-admin', {
      mode: WorkspaceMode.ADMIN,
    });
    expect(result.activeWorkspaceMode).toBe(WorkspaceMode.ADMIN);
    expect(result.capabilities.isAdminCapable).toBe(true);
  });

  it('enforces organization membership on AGENCY switch and session ownership on revocation', async () => {
    mockPrisma.user.findUnique.mockResolvedValueOnce({
      id: 'u-1',
      role: 'STUDENT',
      isClientEnabled: true,
      isFreelancerEnabled: true,
      activeOrganizationId: null,
    });
    mockPrisma.organizationMember.findFirst.mockResolvedValueOnce(null);

    await expect(
      authService.switchWorkspaceMode('u-1', {
        mode: WorkspaceMode.AGENCY,
        organizationId: 'org-stranger',
      }),
    ).rejects.toThrow(ForbiddenException);

    // IDOR test on session revocation
    mockPrisma.session.findUnique.mockResolvedValueOnce({
      id: 'sess-other',
      userId: 'u-other',
      isRevoked: false,
    });

    await expect(authService.revokeUserSessionById('u-1', 'sess-other')).rejects.toThrow(
      NotFoundException,
    );
    expect(mockPrisma.session.update).not.toHaveBeenCalled();

    mockPrisma.session.findUnique.mockResolvedValueOnce({
      id: 'sess-mine',
      userId: 'u-1',
      isRevoked: false,
    });
    mockPrisma.session.update.mockResolvedValueOnce({ id: 'sess-mine', isRevoked: true });

    const revoked = await authService.revokeUserSessionById('u-1', 'sess-mine');
    expect(revoked.revoked).toBe(true);
  });

  it('strips privileged verification flags on freelancer/client profile updates and scrubs PII from directory', async () => {
    mockPrisma.freelancerProfile.upsert.mockResolvedValueOnce({
      id: 'fp-1',
      userId: 'u-1',
      headline: 'Full-Stack Rust & NestJS Engineer',
      hourlyRateMinor: 250000,
      kycStatus: 'UNVERIFIED',
    });
    mockPrisma.user.update.mockResolvedValueOnce({ id: 'u-1' });

    await profilesService.upsertFreelancerProfile('u-1', {
      headline: 'Full-Stack Rust & NestJS Engineer',
      hourlyRateMinor: 250000,
      skills: ['NestJS', 'PostgreSQL'],
      // Forged field cast through unknown should never reach Prisma update/create
      ...({ kycStatus: 'VERIFIED', completedJobs: 999 } as Record<string, unknown>),
    });

    const upsertArg = mockPrisma.freelancerProfile.upsert.mock.calls[0]?.[0];
    expect(upsertArg.create.kycStatus).toBeUndefined();
    expect(upsertArg.update.kycStatus).toBeUndefined();
    expect(upsertArg.update.completedJobs).toBeUndefined();

    mockPrisma.freelancerProfile.findMany.mockResolvedValueOnce([
      {
        id: 'fp-1',
        userId: 'u-1',
        headline: 'Backend Specialist',
        hourlyRateMinor: 150000,
        currency: 'INR',
        availability: 'AVAILABLE',
        experienceLevel: 'EXPERT',
        languages: ['English'],
        skills: ['NestJS'],
        kycStatus: 'VERIFIED',
        completedJobs: 12,
        averageRating: 4.9,
        user: {
          id: 'u-1',
          fullName: 'Ada Lovelace',
          username: 'adal',
          avatarUrl: null,
          universityId: null,
          university: null,
        },
      },
    ]);
    mockPrisma.freelancerProfile.count.mockResolvedValueOnce(1);

    const directory = await profilesService.listPublicTalent({ page: 1, limit: 10 });
    expect(directory.items).toHaveLength(1);
    expect((directory.items[0].user as Record<string, unknown>).email).toBeUndefined();
    expect((directory.items[0].user as Record<string, unknown>).phone).toBeUndefined();
  });

  it('creates organization atomically with OWNER role and blocks MANAGER from assigning OWNER', async () => {
    mockPrisma.organization.findUnique.mockResolvedValueOnce(null);
    mockPrisma.organization.create.mockResolvedValueOnce({
      id: 'org-1',
      name: 'Northstar Studio',
      slug: 'northstar-studio',
      ownerId: 'u-owner',
      members: [
        {
          id: 'mem-1',
          userId: 'u-owner',
          role: OrganizationRole.OWNER,
          status: OrganizationMemberStatus.ACTIVE,
          revenueShareBps: 10000,
        },
      ],
    });

    const created = await organizationsService.createOrganization('u-owner', {
      name: 'Northstar Studio',
      description: 'AI & Fullstack studio',
    });
    expect(created.name).toBe('Northstar Studio');

    mockPrisma.organizationMember.findUnique.mockResolvedValueOnce({
      id: 'mem-mgr',
      organizationId: 'org-1',
      userId: 'u-mgr',
      role: OrganizationRole.MANAGER,
      status: OrganizationMemberStatus.ACTIVE,
    });

    await expect(
      organizationsService.inviteMember('org-1', 'u-mgr', {
        email: 'target@campus.edu',
        role: OrganizationRole.OWNER,
        revenueShareBps: 5000,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('aggregates live agency overview metrics from agreedPriceMinor and settled milestones', async () => {
    mockPrisma.organizationMember.findUnique.mockResolvedValueOnce({
      id: 'mem-1',
      organizationId: 'org-1',
      userId: 'u-owner',
      role: OrganizationRole.OWNER,
      status: OrganizationMemberStatus.ACTIVE,
    });
    mockPrisma.organizationMember.findMany.mockResolvedValueOnce([
      {
        id: 'mem-1',
        role: OrganizationRole.OWNER,
        user: { id: 'u-owner', fullName: 'Owner', avatarUrl: null, username: 'owner' },
      },
    ]);
    mockPrisma.contract.findMany.mockResolvedValueOnce([
      {
        id: 'ctr-1',
        title: 'API Build',
        status: 'ACTIVE',
        agreedPriceMinor: BigInt(500000),
        milestones: [
          { amountMinor: BigInt(200000), status: 'SETTLED' },
          { amountMinor: BigInt(300000), status: 'FUNDED' },
        ],
      },
    ]);
    mockPrisma.proposal.count.mockResolvedValueOnce(3);
    mockPrisma.timeEntry.findMany.mockResolvedValueOnce([{ durationMinutes: 90 }]);

    const overview = (await organizationsService.getOrganizationOverview(
      'org-1',
      'u-owner',
    )) as Record<string, unknown>;
    expect(overview.totalContractValueMinor).toBe(500000);
    expect(overview.totalReleasedMinor).toBe(200000);
    expect(overview.totalTrackedMinutes).toBe(90);
    expect(overview.submittedProposalCount).toBe(3);
  });
});
