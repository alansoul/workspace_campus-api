import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma.service.js';
import { toJsonSafe } from '../../../common/utils/bigint-json.util.js';
import {
  ListTalentQueryDto,
  UpsertClientProfileDto,
  UpsertFreelancerProfileDto,
} from '../dto/profiles-organizations.dto.js';

const PUBLIC_TALENT_PROFILE_SELECT = {
  id: true,
  userId: true,
  headline: true,
  bio: true,
  hourlyRateMinor: true,
  currency: true,
  availability: true,
  experienceLevel: true,
  languages: true,
  skills: true,
  kycStatus: true,
  completedJobs: true,
  averageRating: true,
} as const;

const PUBLIC_TALENT_USER_SELECT = {
  id: true,
  fullName: true,
  username: true,
  avatarUrl: true,
  universityId: true,
  university: { select: { id: true, name: true, shortCode: true } },
} as const;

@Injectable()
export class ProfilesService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Returns unified Client + Freelancer profile details for the signed-in account.
   */
  async getMyProfiles(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        username: true,
        fullName: true,
        avatarUrl: true,
        bio: true,
        skills: true,
        activeWorkspaceMode: true,
        activeOrganizationId: true,
        isClientEnabled: true,
        isFreelancerEnabled: true,
        universityId: true,
        university: { select: { id: true, name: true, shortCode: true } },
        freelancerProfile: true,
        clientProfile: true,
      },
    });

    if (!user) {
      throw new NotFoundException('User account not found');
    }

    return toJsonSafe(user);
  }

  /**
   * Updates only allowlisted freelancer fields and prevents mass assignment of KYC or rating metrics.
   */
  async upsertFreelancerProfile(userId: string, dto: UpsertFreelancerProfileDto) {
    const cleanSkills = [
      ...new Set((dto.skills ?? []).map((s) => s.trim()).filter(Boolean)),
    ];
    const cleanLanguages = [
      ...new Set((dto.languages ?? ['English']).map((l) => l.trim()).filter(Boolean)),
    ];

    const safePayload = {
      headline: dto.headline.trim(),
      bio: dto.bio?.trim() || null,
      hourlyRateMinor: Math.max(0, Math.trunc(dto.hourlyRateMinor)),
      currency: dto.currency ?? 'INR',
      availability: dto.availability ?? 'AVAILABLE',
      experienceLevel: dto.experienceLevel ?? 'INTERMEDIATE',
      languages: cleanLanguages.length > 0 ? cleanLanguages : ['English'],
      skills: cleanSkills,
      ...(dto.portfolioItems !== undefined
        ? { portfolioItems: dto.portfolioItems as Prisma.InputJsonValue }
        : {}),
      ...(dto.education !== undefined
        ? { education: dto.education as Prisma.InputJsonValue }
        : {}),
      ...(dto.workHistory !== undefined
        ? { workHistory: dto.workHistory as Prisma.InputJsonValue }
        : {}),
    };

    const profile = await this.prisma.freelancerProfile.upsert({
      where: { userId },
      create: {
        userId,
        ...safePayload,
      },
      update: safePayload,
    });

    await this.prisma.user.update({
      where: { id: userId },
      data: { isFreelancerEnabled: true },
    });

    return toJsonSafe(profile);
  }

  /**
   * Updates only allowlisted client organization/company fields without exposing verification flags.
   */
  async upsertClientProfile(userId: string, dto: UpsertClientProfileDto) {
    const safePayload = {
      companyName: dto.companyName.trim(),
      companyDescription: dto.companyDescription?.trim() || null,
      industry: dto.industry?.trim() || null,
      companySize: dto.companySize?.trim() || null,
      website: dto.website?.trim() || null,
      location: dto.location?.trim() || null,
    };

    const profile = await this.prisma.clientProfile.upsert({
      where: { userId },
      create: {
        userId,
        ...safePayload,
      },
      update: safePayload,
    });

    await this.prisma.user.update({
      where: { id: userId },
      data: { isClientEnabled: true },
    });

    return toJsonSafe(profile);
  }

  /**
   * Public freelancer directory scrubbed of PII (emails, phone numbers, session hashes).
   */
  async listPublicTalent(query: ListTalentQueryDto, viewerUniversityId?: string | null) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(50, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;

    if (query.scope === 'CAMPUS' && !viewerUniversityId) {
      return {
        items: [],
        total: 0,
        page,
        limit,
      };
    }

    const search = query.search?.trim();
    const scopedUniversityId =
      query.scope === 'CAMPUS' ? viewerUniversityId ?? undefined : undefined;

    const where: Prisma.FreelancerProfileWhereInput = {
      user: {
        status: 'ACTIVE',
        ...(scopedUniversityId ? { universityId: scopedUniversityId } : {}),
      },
      ...(query.skill?.trim() ? { skills: { has: query.skill.trim() } } : {}),
      ...(query.experienceLevel ? { experienceLevel: query.experienceLevel } : {}),
      ...(query.availability ? { availability: query.availability } : {}),
      ...(search
        ? {
            OR: [
              { headline: { contains: search, mode: 'insensitive' } },
              { bio: { contains: search, mode: 'insensitive' } },
              { skills: { has: search } },
              { user: { fullName: { contains: search, mode: 'insensitive' } } },
              { user: { username: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.freelancerProfile.findMany({
        where,
        skip,
        take: limit,
        orderBy: [{ completedJobs: 'desc' }, { averageRating: 'desc' }, { updatedAt: 'desc' }],
        select: {
          ...PUBLIC_TALENT_PROFILE_SELECT,
          user: { select: PUBLIC_TALENT_USER_SELECT },
        },
      }),
      this.prisma.freelancerProfile.count({ where }),
    ]);

    return {
      items: toJsonSafe(items),
      total,
      page,
      limit,
    };
  }

  /**
   * Bookmarks a verified freelancer profile to the client's Saved Talent shortlist.
   */
  async saveTalent(clientId: string, freelancerUserId: string, note?: string) {
    if (clientId === freelancerUserId) {
      throw new BadRequestException('You cannot save your own profile to Saved Talent.');
    }

    const profile = await this.prisma.freelancerProfile.findUnique({
      where: { userId: freelancerUserId },
      select: { id: true, userId: true },
    });
    if (!profile) {
      throw new NotFoundException('Freelancer profile not found');
    }

    const trimmedNote = note?.trim() || null;
    const saved = await this.prisma.savedTalent.upsert({
      where: {
        clientId_freelancerUserId: {
          clientId,
          freelancerUserId,
        },
      },
      create: {
        clientId,
        freelancerUserId,
        note: trimmedNote,
      },
      update: trimmedNote !== null ? { note: trimmedNote } : {},
    });

    return toJsonSafe(saved);
  }

  /**
   * Removes a freelancer profile from the client's Saved Talent list.
   */
  async unsaveTalent(clientId: string, freelancerUserId: string) {
    await this.prisma.savedTalent.deleteMany({
      where: { clientId, freelancerUserId },
    });
    return { removed: true };
  }

  /**
   * Returns saved specialist profiles with strictly scrubbed public fields (no email/phone/PII).
   */
  async listSavedTalent(clientId: string) {
    const rows = await this.prisma.savedTalent.findMany({
      where: { clientId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        note: true,
        createdAt: true,
        freelancerUser: {
          select: {
            ...PUBLIC_TALENT_USER_SELECT,
            freelancerProfile: { select: PUBLIC_TALENT_PROFILE_SELECT },
          },
        },
      },
    });

    const mapped = rows
      .filter((row) => row.freelancerUser?.freelancerProfile != null)
      .map((row) => ({
        savedId: row.id,
        note: row.note,
        savedAt: row.createdAt,
        ...row.freelancerUser.freelancerProfile!,
        user: {
          id: row.freelancerUser.id,
          fullName: row.freelancerUser.fullName,
          username: row.freelancerUser.username,
          avatarUrl: row.freelancerUser.avatarUrl,
          universityId: row.freelancerUser.universityId,
          university: row.freelancerUser.university,
        },
      }));

    return toJsonSafe(mapped);
  }

  /**
   * Computes live PostgreSQL-backed Hiring & Freelancing analytics for the authenticated account.
   */
  async getMyAnalytics(userId: string) {
    const [
      clientJobs,
      clientProposals,
      freelancerProposals,
      clientContracts,
      freelancerContracts,
      loggedAggregate,
      receivedReviews,
      authoredReviews,
    ] = await Promise.all([
      this.prisma.job.findMany({
        where: { clientId: userId },
        select: { id: true, status: true, category: true, proposalCount: true, budgetMaxMinor: true },
      }),
      this.prisma.proposal.findMany({
        where: { job: { clientId: userId } },
        select: { id: true, status: true },
      }),
      this.prisma.proposal.findMany({
        where: { freelancerId: userId },
        select: { id: true, status: true, createdAt: true },
      }),
      this.prisma.contract.findMany({
        where: { clientId: userId },
        select: {
          id: true,
          status: true,
          agreedPriceMinor: true,
          createdAt: true,
          milestones: { select: { amountMinor: true, status: true } },
        },
      }),
      this.prisma.contract.findMany({
        where: { freelancerId: userId },
        select: {
          id: true,
          status: true,
          agreedPriceMinor: true,
          createdAt: true,
          milestones: { select: { amountMinor: true, status: true } },
        },
      }),
      this.prisma.timeEntry.aggregate({
        where: { userId },
        _sum: { durationMinutes: true },
      }),
      this.prisma.review.findMany({
        where: { targetUserId: userId, isModerated: false },
        select: { rating: true },
      }),
      this.prisma.review.findMany({
        where: { authorId: userId, isModerated: false },
        select: { rating: true },
      }),
    ]);

    const categoryCounts: Record<string, number> = {};
    for (const j of clientJobs) {
      categoryCounts[j.category] = (categoryCounts[j.category] ?? 0) + 1;
    }

    let totalSpentMinor = 0n;
    let escrowHeldMinor = 0n;
    const clientMilestones = { funded: 0, submitted: 0, settled: 0, pending: 0 };
    for (const ctr of clientContracts) {
      for (const ms of ctr.milestones) {
        if (ms.status === 'SETTLED') {
          totalSpentMinor += ms.amountMinor;
          clientMilestones.settled += 1;
        } else if (['SUBMITTED', 'UNDER_REVIEW', 'APPROVED'].includes(ms.status)) {
          escrowHeldMinor += ms.amountMinor;
          clientMilestones.submitted += 1;
        } else if (['FUNDED', 'IN_PROGRESS', 'DISPUTED'].includes(ms.status)) {
          escrowHeldMinor += ms.amountMinor;
          clientMilestones.funded += 1;
        } else {
          clientMilestones.pending += 1;
        }
      }
    }

    let totalEarnedMinor = 0n;
    const freelancerMilestones = { funded: 0, submitted: 0, settled: 0, pending: 0 };
    for (const ctr of freelancerContracts) {
      for (const ms of ctr.milestones) {
        if (ms.status === 'SETTLED') {
          totalEarnedMinor += ms.amountMinor;
          freelancerMilestones.settled += 1;
        } else if (['SUBMITTED', 'UNDER_REVIEW', 'APPROVED'].includes(ms.status)) {
          freelancerMilestones.submitted += 1;
        } else if (['FUNDED', 'IN_PROGRESS', 'DISPUTED'].includes(ms.status)) {
          freelancerMilestones.funded += 1;
        } else {
          freelancerMilestones.pending += 1;
        }
      }
    }

    // Build real 6-month chart series for both Client Spend & Freelancer Earnings
    const now = new Date();
    const monthBuckets = Array.from({ length: 6 }, (_, idx) => {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (5 - idx), 1));
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      const label = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
      return {
        key,
        month: label,
        earnedMinor: 0,
        spentMinor: 0,
        contractsCount: 0,
        proposalsCount: 0,
      };
    });
    const bucketMap = new Map(monthBuckets.map((b) => [b.key, b]));
    const monthKey = (raw: unknown) => {
      const d = raw ? new Date(raw as string | Date) : null;
      if (!d || Number.isNaN(d.getTime())) return null;
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    };
    for (const p of freelancerProposals as Array<{ createdAt?: Date }>) {
      const b = bucketMap.get(monthKey(p.createdAt) || '');
      if (b) b.proposalsCount += 1;
    }
    for (const ctr of clientContracts as Array<{ createdAt?: Date; milestones: Array<{ amountMinor: bigint; status: string }> }>) {
      const b = bucketMap.get(monthKey(ctr.createdAt) || '');
      if (!b) continue;
      b.contractsCount += 1;
      for (const ms of ctr.milestones || []) {
        if (ms.status === 'SETTLED') b.spentMinor += Number(ms.amountMinor || 0n);
      }
    }
    for (const ctr of freelancerContracts as Array<{ createdAt?: Date; milestones: Array<{ amountMinor: bigint; status: string }> }>) {
      const b = bucketMap.get(monthKey(ctr.createdAt) || '');
      if (!b) continue;
      b.contractsCount += 1;
      for (const ms of ctr.milestones || []) {
        if (ms.status === 'SETTLED') b.earnedMinor += Number(ms.amountMinor || 0n);
      }
    }

    const avg = (list: Array<{ rating: number }>) =>
      list.length === 0
        ? 0
        : Number((list.reduce((s, r) => s + r.rating, 0) / list.length).toFixed(2));

    const hiredCount = clientContracts.length;
    const acceptedFreeCount = freelancerProposals.filter((p) => p.status === 'ACCEPTED').length;

    return toJsonSafe({
      client: {
        jobsPosted: clientJobs.length,
        openJobs: clientJobs.filter((j) => j.status === 'OPEN').length,
        proposalsReceived: clientProposals.length,
        shortlistedApplicants: clientProposals.filter((p) => p.status === 'SHORTLISTED').length,
        hiredContractsCount: hiredCount,
        activeContracts: clientContracts.filter((c) => c.status === 'ACTIVE').length,
        completedContracts: clientContracts.filter((c) => c.status === 'COMPLETED').length,
        conversionRatePct:
          clientJobs.length > 0 ? Math.min(100, Math.round((hiredCount / clientJobs.length) * 100)) : 0,
        totalSpentMinor,
        escrowHeldMinor,
        milestoneBreakdown: clientMilestones,
        categoryBreakdown: Object.entries(categoryCounts).map(([category, count]) => ({
          category,
          count,
        })),
      },
      freelancer: {
        proposalsSent: freelancerProposals.length,
        shortlistedProposals: freelancerProposals.filter((p) => p.status === 'SHORTLISTED').length,
        acceptedProposals: acceptedFreeCount,
        winRatePct:
          freelancerProposals.length > 0
            ? Math.round((acceptedFreeCount / freelancerProposals.length) * 100)
            : 0,
        activeContracts: freelancerContracts.filter((c) => c.status === 'ACTIVE').length,
        completedContracts: freelancerContracts.filter((c) => c.status === 'COMPLETED').length,
        totalEarnedMinor,
        loggedMinutes: loggedAggregate._sum.durationMinutes ?? 0,
        averageRating: avg(receivedReviews),
        totalReviewsReceived: receivedReviews.length,
        totalReviewsGiven: authoredReviews.length,
        averageRatingGiven: avg(authoredReviews),
        milestoneBreakdown: freelancerMilestones,
      },
      monthlySeries: monthBuckets,
    });
  }

  /**
   * Lists verified reviews authored and received by the signed-in account.
   */
  async getMyReviews(userId: string) {
    const [authored, received] = await Promise.all([
      this.prisma.review.findMany({
        where: { authorId: userId, isModerated: false },
        orderBy: { createdAt: 'desc' },
        include: {
          contract: { select: { id: true, title: true } },
          author: { select: { id: true, fullName: true, avatarUrl: true } },
          targetUser: { select: { id: true, fullName: true, avatarUrl: true } },
        },
      }),
      this.prisma.review.findMany({
        where: { targetUserId: userId, isModerated: false },
        orderBy: { createdAt: 'desc' },
        include: {
          contract: { select: { id: true, title: true } },
          author: { select: { id: true, fullName: true, avatarUrl: true } },
          targetUser: { select: { id: true, fullName: true, avatarUrl: true } },
        },
      }),
    ]);

    const averageRating =
      received.length === 0
        ? 0
        : Number((received.reduce((sum, r) => sum + r.rating, 0) / received.length).toFixed(2));

    return toJsonSafe({
      authored,
      received,
      averageRating,
      totalReceived: received.length,
    });
  }

  /**
   * Public detail view for a single freelancer profile.
   */
  async getPublicTalentByUserId(userId: string) {
    const profile = await this.prisma.freelancerProfile.findUnique({
      where: { userId },
      select: {
        id: true,
        userId: true,
        headline: true,
        bio: true,
        hourlyRateMinor: true,
        currency: true,
        availability: true,
        experienceLevel: true,
        languages: true,
        skills: true,
        portfolioItems: true,
        education: true,
        workHistory: true,
        kycStatus: true,
        completedJobs: true,
        averageRating: true,
        createdAt: true,
        user: {
          select: {
            id: true,
            fullName: true,
            username: true,
            avatarUrl: true,
            githubUrl: true,
            linkedinUrl: true,
            universityId: true,
            university: { select: { id: true, name: true, shortCode: true } },
            receivedReviews: {
              where: { isModerated: false },
              orderBy: { createdAt: 'desc' },
              take: 10,
              select: {
                id: true,
                rating: true,
                comment: true,
                response: true,
                createdAt: true,
                author: { select: { id: true, fullName: true, avatarUrl: true } },
              },
            },
          },
        },
      },
    });

    if (!profile) {
      throw new NotFoundException('Freelancer profile not found');
    }

    return toJsonSafe(profile);
  }
}
