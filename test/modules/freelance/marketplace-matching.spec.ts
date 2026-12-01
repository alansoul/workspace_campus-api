import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  ContractType,
  ExperienceLevel,
  JobStatus,
  ProposalStatus,
  VisibilityScope,
} from '@prisma/client';
import { MatchingService } from '../../../src/modules/freelance/services/matching.service.js';
import { MarketplaceService } from '../../../src/modules/freelance/services/marketplace.service.js';

describe('Northstar Task 3: Job Discovery, Explainable Matching & Proposal Lifecycle', () => {
  const mockPrisma = {
    category: { findMany: vi.fn(), upsert: vi.fn(), count: vi.fn() },
    skill: { findMany: vi.fn() },
    job: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
    },
    savedJob: {
      upsert: vi.fn(),
      deleteMany: vi.fn(),
      findMany: vi.fn(),
    },
    freelancerProfile: {
      findUnique: vi.fn(),
    },
    organizationMember: {
      findUnique: vi.fn(),
    },
    proposal: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    $transaction: vi.fn(),
  } as any;

  let matchingService: MatchingService;
  let marketplaceService: MarketplaceService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (cb: (tx: any) => Promise<unknown>) =>
      cb(mockPrisma),
    );
    matchingService = new MatchingService();
    marketplaceService = new MarketplaceService(mockPrisma, matchingService);
  });

  it('computes deterministic explainable match scores and missing skills', () => {
    const strongMatch = matchingService.calculateJobMatch(
      {
        skills: ['NestJS', 'TypeScript', 'PostgreSQL', 'Prisma'],
        experienceLevel: 'EXPERT',
        hourlyRateMinor: 150000,
        availability: 'AVAILABLE',
        completedJobs: 14,
        averageRating: 4.9,
        universityId: 'uni-1',
      },
      {
        requiredSkills: ['NestJS', 'TypeScript', 'PostgreSQL'],
        experienceLevel: ExperienceLevel.INTERMEDIATE,
        contractType: ContractType.HOURLY,
        hourlyRateMinor: 180000,
        budgetMaxMinor: BigInt(1000000),
        visibilityScope: VisibilityScope.CAMPUS,
        universityId: 'uni-1',
      },
    );

    const weakMatch = matchingService.calculateJobMatch(
      {
        skills: ['Photoshop'],
        experienceLevel: 'ENTRY',
        hourlyRateMinor: 500000,
        availability: 'UNAVAILABLE',
        completedJobs: 0,
        averageRating: 0,
        universityId: 'uni-2',
      },
      {
        requiredSkills: ['NestJS', 'TypeScript', 'PostgreSQL'],
        experienceLevel: ExperienceLevel.EXPERT,
        contractType: ContractType.HOURLY,
        hourlyRateMinor: 100000,
        budgetMaxMinor: BigInt(200000),
        visibilityScope: VisibilityScope.GLOBAL,
        universityId: null,
      },
    );

    expect(strongMatch.score).toBeGreaterThanOrEqual(85);
    expect(strongMatch.missingSkills).toEqual([]);
    expect(strongMatch.reasons.some((r) => r.includes('3/3 required skills'))).toBe(true);

    expect(weakMatch.score).toBeLessThan(35);
    expect(weakMatch.missingSkills).toEqual(['NestJS', 'TypeScript', 'PostgreSQL']);
  });

  it('enforces campus isolation and budget validation on job creation and lookup', async () => {
    await expect(
      marketplaceService.createJob('client-no-uni', null, {
        title: 'Campus Portal App',
        description: 'Build a clean portal with authentication and notifications.',
        category: 'Fullstack',
        contractType: ContractType.FIXED,
        visibilityScope: VisibilityScope.CAMPUS,
        budgetMinMinor: 50000,
        budgetMaxMinor: 100000,
        requiredSkills: ['Next.js'],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      marketplaceService.createJob('client-1', 'uni-1', {
        title: 'Invalid Budget Job',
        description: 'Min greater than max.',
        category: 'Fullstack',
        contractType: ContractType.FIXED,
        visibilityScope: VisibilityScope.GLOBAL,
        budgetMinMinor: 200000,
        budgetMaxMinor: 100000,
        requiredSkills: ['Next.js'],
      }),
    ).rejects.toThrow(BadRequestException);

    mockPrisma.job.findUnique.mockResolvedValueOnce({
      id: 'job-campus',
      clientId: 'other-client',
      visibilityScope: VisibilityScope.CAMPUS,
      universityId: 'uni-A',
      status: JobStatus.OPEN,
      client: { id: 'other-client', fullName: 'Client A', username: 'clienta', avatarUrl: null },
    });

    await expect(
      marketplaceService.getJobDetail('job-campus', {
        sub: 'user-uni-B',
        universityId: 'uni-B',
        role: 'STUDENT',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('prevents self-bidding, enforces unique active proposals, and restricts shortlist/withdraw actions', async () => {
    mockPrisma.job.findUnique.mockResolvedValueOnce({
      id: 'job-1',
      clientId: 'u-client',
      visibilityScope: VisibilityScope.GLOBAL,
      universityId: null,
      status: JobStatus.OPEN,
    });

    await expect(
      marketplaceService.submitProposal('job-1', 'u-client', {
        bidAmountMinor: 100000,
        coverLetter: 'Bidding on my own job should fail.',
        deliveryDays: 7,
      }),
    ).rejects.toThrow(BadRequestException);

    mockPrisma.job.findUnique.mockResolvedValueOnce({
      id: 'job-1',
      clientId: 'u-client',
      visibilityScope: VisibilityScope.GLOBAL,
      universityId: null,
      status: JobStatus.OPEN,
    });
    mockPrisma.proposal.findFirst.mockResolvedValueOnce({
      id: 'prop-existing',
      status: ProposalStatus.SUBMITTED,
    });

    await expect(
      marketplaceService.submitProposal('job-1', 'u-free', {
        bidAmountMinor: 100000,
        coverLetter: 'Duplicate active proposal should fail.',
        deliveryDays: 7,
      }),
    ).rejects.toThrow(ConflictException);

    mockPrisma.proposal.findUnique.mockResolvedValueOnce({
      id: 'prop-1',
      freelancerId: 'u-free',
      status: ProposalStatus.SUBMITTED,
      job: { id: 'job-1', clientId: 'u-client', organizationId: null },
    });

    await expect(
      marketplaceService.updateProposalStatus('prop-1', 'u-stranger', {
        status: ProposalStatus.SHORTLISTED,
      }),
    ).rejects.toThrow(ForbiddenException);

    mockPrisma.proposal.findUnique.mockResolvedValueOnce({
      id: 'prop-1',
      freelancerId: 'u-free',
      status: ProposalStatus.SUBMITTED,
      job: { id: 'job-1', clientId: 'u-client', organizationId: null },
    });
    mockPrisma.proposal.update.mockResolvedValueOnce({
      id: 'prop-1',
      status: ProposalStatus.WITHDRAWN,
    });

    const withdrawn = await marketplaceService.updateProposalStatus('prop-1', 'u-free', {
      status: ProposalStatus.WITHDRAWN,
    });
    expect(withdrawn.status).toBe(ProposalStatus.WITHDRAWN);
  });
});
