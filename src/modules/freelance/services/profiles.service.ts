import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma.service.js';
import { toJsonSafe } from '../../../common/utils/bigint-json.util.js';
import {
  ListTalentQueryDto,
  UpsertClientProfileDto,
  UpsertFreelancerProfileDto,
} from '../dto/profiles-organizations.dto.js';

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

    const search = query.search?.trim();
    const scopedUniversityId =
      query.scope === 'CAMPUS' ? query.universityId ?? viewerUniversityId ?? undefined : undefined;

    const where: Prisma.FreelancerProfileWhereInput = {
      user: {
        status: 'ACTIVE',
        ...(scopedUniversityId ? { universityId: scopedUniversityId } : {}),
        ...(search
          ? {
              OR: [
                { fullName: { contains: search, mode: 'insensitive' } },
                { username: { contains: search, mode: 'insensitive' } },
              ],
            }
          : {}),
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
          user: {
            select: {
              id: true,
              fullName: true,
              username: true,
              avatarUrl: true,
              universityId: true,
              university: { select: { id: true, name: true, shortCode: true } },
            },
          },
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
