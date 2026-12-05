import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ProfilesService } from '../../../src/modules/freelance/services/profiles.service.js';

describe('Northstar Analytics, Saved Talent & Reviews Ledger', () => {
  const mockPrisma = {
    user: { findUnique: vi.fn() },
    freelancerProfile: { findUnique: vi.fn() },
    savedTalent: {
      upsert: vi.fn(),
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    job: { findMany: vi.fn() },
    proposal: { findMany: vi.fn() },
    contract: { findMany: vi.fn() },
    timeEntry: { aggregate: vi.fn() },
    review: { findMany: vi.fn() },
    payment: { findMany: vi.fn() },
    payout: { findMany: vi.fn() },
  } as any;

  let service: ProfilesService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new ProfilesService(mockPrisma);
  });

  it('prevents saving self and validates target freelancer exists before bookmarking', async () => {
    await expect(service.saveTalent('u-1', 'u-1', 'Top Rust dev')).rejects.toThrow(
      BadRequestException,
    );

    mockPrisma.freelancerProfile.findUnique.mockResolvedValueOnce(null);
    await expect(service.saveTalent('u-client', 'u-missing')).rejects.toThrow(
      NotFoundException,
    );

    mockPrisma.freelancerProfile.findUnique.mockResolvedValueOnce({ id: 'fp-2', userId: 'u-free' });
    mockPrisma.savedTalent.upsert.mockResolvedValueOnce({
      id: 'st-1',
      clientId: 'u-client',
      freelancerUserId: 'u-free',
      note: 'Strong Flutter architecture',
    });

    const saved = (await service.saveTalent('u-client', 'u-free', 'Strong Flutter architecture')) as Record<string, unknown>;
    expect(saved.freelancerUserId).toBe('u-free');
    expect(mockPrisma.savedTalent.upsert).toHaveBeenCalledTimes(1);
  });

  it('lists saved talent cleanly without exposing private PII and supports idempotent unsave', async () => {
    mockPrisma.savedTalent.findMany.mockResolvedValueOnce([
      {
        id: 'st-1',
        note: 'Great API designer',
        createdAt: new Date('2026-12-01T10:00:00.000Z'),
        freelancerUser: {
          id: 'u-free',
          fullName: 'Ada Lovelace',
          username: 'ada',
          avatarUrl: null,
          universityId: null,
          university: null,
          freelancerProfile: {
            id: 'fp-1',
            userId: 'u-free',
            headline: 'Systems Engineer',
            bio: 'Distributed systems',
            hourlyRateMinor: 250000,
            currency: 'INR',
            availability: 'AVAILABLE',
            experienceLevel: 'EXPERT',
            languages: ['English'],
            skills: ['Rust', 'NestJS'],
            kycStatus: 'VERIFIED',
            completedJobs: 4,
            averageRating: 4.9,
          },
        },
      },
    ]);
    mockPrisma.savedTalent.deleteMany.mockResolvedValueOnce({ count: 1 });

    const list = await service.listSavedTalent('u-client');
    expect(list).toHaveLength(1);
    expect(list[0].user.fullName).toBe('Ada Lovelace');
    expect((list[0].user as Record<string, unknown>).email).toBeUndefined();

    const removed = await service.unsaveTalent('u-client', 'u-free');
    expect(removed).toEqual({ removed: true });
  });

  it('computes client and freelancer role analytics with BigInt safety', async () => {
    mockPrisma.job.findMany.mockResolvedValueOnce([
      { id: 'j1', status: 'OPEN', category: 'Fullstack & Backend', proposalCount: 5, budgetMaxMinor: BigInt(1500000) },
      { id: 'j2', status: 'COMPLETED', category: 'Mobile & Cross-Platform', proposalCount: 3, budgetMaxMinor: BigInt(800000) },
    ]);
    mockPrisma.proposal.findMany
      .mockResolvedValueOnce([
        { id: 'p1', status: 'SHORTLISTED' },
        { id: 'p2', status: 'ACCEPTED' },
        { id: 'p3', status: 'SUBMITTED' },
      ])
      .mockResolvedValueOnce([
        { id: 'fp1', status: 'ACCEPTED' },
        { id: 'fp2', status: 'SUBMITTED' },
      ]);
    const now = new Date();
    mockPrisma.contract.findMany
      .mockResolvedValueOnce([
        {
          id: 'c1',
          status: 'ACTIVE',
          createdAt: now,
          agreedPriceMinor: BigInt(900000),
          milestones: [
            { amountMinor: BigInt(400000), status: 'SETTLED' },
            { amountMinor: BigInt(500000), status: 'FUNDED' },
          ],
        },
      ])
      .mockResolvedValueOnce([
        {
          id: 'c2',
          status: 'COMPLETED',
          createdAt: now,
          agreedPriceMinor: BigInt(600000),
          milestones: [{ amountMinor: BigInt(600000), status: 'SETTLED' }],
        },
      ]);
    mockPrisma.timeEntry.aggregate.mockResolvedValueOnce({ _sum: { durationMinutes: 245 } });
    mockPrisma.review.findMany
      .mockResolvedValueOnce([{ rating: 5 }, { rating: 4 }])
      .mockResolvedValueOnce([{ rating: 5 }]);

    const stats = (await service.getMyAnalytics('u-1')) as any;
    expect(stats.client.jobsPosted).toBe(2);
    expect(stats.client.openJobs).toBe(1);
    expect(stats.client.shortlistedApplicants).toBe(1);
    expect(stats.client.hiredContractsCount).toBe(1);
    expect(stats.client.totalSpentMinor).toBe(400000);
    expect(stats.client.escrowHeldMinor).toBe(500000);
    expect(stats.client.conversionRatePct).toBe(50);
    expect(stats.client.milestoneBreakdown).toEqual({
      funded: 1,
      submitted: 0,
      settled: 1,
      pending: 0,
    });

    expect(stats.freelancer.proposalsSent).toBe(2);
    expect(stats.freelancer.acceptedProposals).toBe(1);
    expect(stats.freelancer.winRatePct).toBe(50);
    expect(stats.freelancer.totalEarnedMinor).toBe(600000);
    expect(stats.freelancer.loggedMinutes).toBe(245);
    expect(stats.freelancer.averageRating).toBe(4.5);
    expect(stats.monthlySeries).toHaveLength(6);
    expect(stats.monthlySeries[5].earnedMinor).toBe(600000);
    expect(stats.monthlySeries[5].spentMinor).toBe(400000);
  });

  it('returns authored and received verified reviews summary', async () => {
    mockPrisma.review.findMany
      .mockResolvedValueOnce([
        { id: 'r1', rating: 5, comment: 'Excellent delivery', contract: { id: 'c1', title: 'API Sync' }, author: { id: 'u-1', fullName: 'Client' }, targetUser: { id: 'u-2', fullName: 'Dev' } },
      ])
      .mockResolvedValueOnce([
        { id: 'r2', rating: 5, comment: 'Clear milestones', contract: { id: 'c2', title: 'App UI' }, author: { id: 'u-3', fullName: 'Founder' }, targetUser: { id: 'u-1', fullName: 'Client' } },
        { id: 'r3', rating: 4, comment: 'Fast payout', contract: { id: 'c3', title: 'QA' }, author: { id: 'u-4', fullName: 'QA Lead' }, targetUser: { id: 'u-1', fullName: 'Client' } },
      ]);

    const revs = (await service.getMyReviews('u-1')) as any;
    expect(revs.authored).toHaveLength(1);
    expect(revs.received).toHaveLength(2);
    expect(revs.averageRating).toBe(4.5);
  });
});
