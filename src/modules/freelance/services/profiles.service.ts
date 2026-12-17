/**
 * @file profiles.service.ts
 * @description Manages unified freelancer and client profiles, public talent discovery, saved talent shortlists, reviews, and live hiring/freelancing analytics.
 * @architecture Service in the Freelance module (`campus-api/src/modules/freelance`); queries PostgreSQL via `PrismaService` and sanitizes profile payloads via `../utils/profile-sanitizer.js`.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma.service.js';
import { toJsonSafe } from '../../../common/utils/bigint-json.util.js';
import { CacheService } from '../../../common/cache/cache.service.js';
import {
  ListTalentQueryDto,
  PublishFreelancerProfileDto,
  UpsertClientProfileDto,
  UpsertFreelancerProfileDto,
} from '../dto/profiles-organizations.dto.js';
import {
  computeFreelancerCompleteness,
  normalizeProfileSlug,
  sanitizeCertifications,
  sanitizeSafeHttpUrl,
  sanitizeSkillsDetail,
  sanitizeSocialLinks,
  sanitizeStringList,
} from '../utils/profile-sanitizer.js';

/**
 * Explicit Prisma select projection for public talent directories, omitting sensitive or internal-only profile fields.
 */
const PUBLIC_TALENT_PROFILE_SELECT = {
  id: true,
  userId: true,
  displayName: true,
  profileSlug: true,
  bannerUrl: true,
  bannerPreset: true,
  bannerFocalY: true,
  location: true,
  country: true,
  timezone: true,
  shortIntro: true,
  primaryCategory: true,
  headline: true,
  bio: true,
  mainSpecialization: true,
  secondarySpecialization: true,
  yearsExperience: true,
  preferredIndustries: true,
  workTypes: true,
  tools: true,
  achievementsSummary: true,
  differentiators: true,
  servicesOfferedSummary: true,
  hourlyRateMinor: true,
  currency: true,
  availability: true,
  experienceLevel: true,
  workPreference: true,
  employmentPref: true,
  minBudgetMinor: true,
  weeklyHours: true,
  earliestStartDate: true,
  preferredDuration: true,
  preferredClientType: true,
  languages: true,
  skills: true,
  skillsDetailJson: true,
  education: true,
  workHistory: true,
  certificationsJson: true,
  socialLinksJson: true,
  resumeUrl: true,
  allowResumeDownload: true,
  profileVisibility: true,
  isPublished: true,
  sectionVisibilityJson: true,
  showLocation: true,
  showSocialLinks: true,
  showAvailabilityBadge: true,
  showUniversityBadge: true,
  completenessScore: true,
  kycStatus: true,
  completedJobs: true,
  averageRating: true,
  createdAt: true,
} as const;

/**
 * Scrubbed public user projection for talent cards, excluding email, phone, and auth/session fields.
 */
const PUBLIC_TALENT_USER_SELECT = {
  id: true,
  fullName: true,
  username: true,
  avatarUrl: true,
  universityId: true,
  university: { select: { id: true, name: true, shortCode: true } },
} as const;

/**
 * Handles freelancer/client profile updates, publish and visibility controls, public directory search, saved talent, and user analytics.
 */
@Injectable()
export class ProfilesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly cache?: CacheService,
  ) {}

  /** Invalidates IAM user/profile and student profile caches when avatar/bio/capabilities update. */
  private async invalidateProfileCaches(userId: string): Promise<void> {
    if (!this.cache) return;
    await Promise.all([
      this.cache.del?.(`auth:user:${userId}`) ?? Promise.resolve(),
      this.cache.del?.(`auth:optuser:${userId}`) ?? Promise.resolve(),
      this.cache.bumpVersion?.(`auth:profile:ver:${userId}`, 7 * 24 * 3600) ?? Promise.resolve(),
      this.cache.bumpVersion?.(`acad:profile:ver:${userId}`, 7 * 24 * 3600) ?? Promise.resolve(),
    ]);
  }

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
        branch: true,
        batch: true,
        semester: true,
        skills: true,
        githubUrl: true,
        linkedinUrl: true,
        activeWorkspaceMode: true,
        activeOrganizationId: true,
        isClientEnabled: true,
        isFreelancerEnabled: true,
        isEmailVerified: true,
        universityId: true,
        university: { select: { id: true, name: true, shortCode: true } },
        freelancerProfile: true,
        clientProfile: true,
      },
    });

    if (!user) {
      throw new NotFoundException('User account not found');
    }

    // Step 1: Load optional portfolio projects and active service listings dynamically when those Prisma delegates exist.
    const portfolioRepo = (this.prisma as any).portfolioProject;
    const serviceRepo = (this.prisma as any).serviceListing;
    const [portfolioProjects, servicesCount] = await Promise.all([
      portfolioRepo?.findMany
        ? portfolioRepo.findMany({
            where: { userId },
            orderBy: [{ isPinned: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'desc' }],
            take: 30,
          })
        : Promise.resolve([]),
      serviceRepo?.count
        ? serviceRepo.count({ where: { sellerId: userId, status: 'ACTIVE' } })
        : Promise.resolve(0),
    ]);

    // Step 2: Compute profile completeness score across media, bio, skills, portfolio, experience, education, and services.
    const fp = user.freelancerProfile as Record<string, any> | null;
    const expList = Array.isArray(fp?.workHistory) ? fp!.workHistory : [];
    const eduList = Array.isArray(fp?.education) ? fp!.education : user.universityId ? [user.university] : [];
    const certsList = Array.isArray(fp?.certificationsJson) ? fp!.certificationsJson : [];
    const socialList = Array.isArray(fp?.socialLinksJson) ? fp!.socialLinksJson : [];
    const completeness = computeFreelancerCompleteness({
      avatarUrl: user.avatarUrl,
      bannerUrl: fp?.bannerUrl,
      bannerPreset: fp?.bannerPreset,
      headline: fp?.headline,
      shortIntro: fp?.shortIntro,
      bio: fp?.bio ?? user.bio,
      skillsCount: (fp?.skills?.length ?? user.skills?.length ?? 0) as number,
      portfolioCount: Array.isArray(portfolioProjects) ? portfolioProjects.length : 0,
      experienceCount: expList.length,
      educationCount: eduList.length,
      certificationsCount: certsList.length,
      socialLinksCount: socialList.length,
      hourlyRateMinor: fp?.hourlyRateMinor ?? 0,
      servicesCount,
      isPublished: fp?.isPublished ?? true,
    });

    return toJsonSafe({
      ...user,
      portfolioProjects,
      servicesCount,
      completeness,
    });
  }

  /**
   * Updates only allowlisted freelancer fields and prevents mass assignment of KYC, university, or rating metrics.
   */
  async upsertFreelancerProfile(userId: string, dto: UpsertFreelancerProfileDto) {
    // Step 1: Sanitize skills, languages, social links, certifications, and safe HTTP(S) URLs to prevent XSS or oversized inputs.
    const structuredSkills =
      dto.skillsDetailJson !== undefined ? sanitizeSkillsDetail(dto.skillsDetailJson) : undefined;
    const flatFromDetail = structuredSkills?.map((s) => s.name) ?? [];
    const flatFromDto = sanitizeStringList(dto.skills ?? [], 50, 60);
    const cleanSkills = [
      ...new Set([...flatFromDetail, ...flatFromDto]),
    ].slice(0, 50);

    const cleanLanguages = sanitizeStringList(dto.languages ?? ['English'], 15, 40);
    const cleanSocialLinks =
      dto.socialLinksJson !== undefined ? sanitizeSocialLinks(dto.socialLinksJson) : undefined;
    const cleanCertifications =
      dto.certificationsJson !== undefined
        ? sanitizeCertifications(dto.certificationsJson)
        : undefined;

    const cleanBannerUrl =
      dto.bannerUrl === ''
        ? null
        : dto.bannerUrl !== undefined
          ? sanitizeSafeHttpUrl(dto.bannerUrl)
          : undefined;
    const cleanResumeUrl =
      dto.resumeUrl === ''
        ? null
        : dto.resumeUrl !== undefined
          ? sanitizeSafeHttpUrl(dto.resumeUrl)
          : undefined;
    const cleanAvatarUrl =
      dto.avatarUrl === ''
        ? null
        : dto.avatarUrl !== undefined
          ? sanitizeSafeHttpUrl(dto.avatarUrl)
          : undefined;

    // Step 2: Validate custom profileSlug format and enforce uniqueness across other freelancer profiles.
    let resolvedSlug: string | undefined;
    if (dto.profileSlug !== undefined) {
      const normalized = normalizeProfileSlug(dto.profileSlug);
      if (!normalized) {
        throw new BadRequestException(
          'Profile URL slug must be at least 3 characters (letters, numbers, hyphens).',
        );
      }
      const fpRepo = this.prisma.freelancerProfile as any;
      if (fpRepo?.findFirst) {
        const collision = await fpRepo.findFirst({
          where: {
            profileSlug: normalized,
            NOT: { userId },
          },
          select: { userId: true },
        });
        if (collision) {
          throw new ConflictException(`Profile handle "${normalized}" is already claimed.`);
        }
      }
      resolvedSlug = normalized;
    }

    // Step 3: Load existing profile/user fields plus portfolio and service counts to recompute completeness.
    const portfolioRepo = (this.prisma as any).portfolioProject;
    const serviceRepo = (this.prisma as any).serviceListing;
    const [existingProfile, currentUser, portfolioCount, servicesCount] = await Promise.all([
      this.prisma.freelancerProfile.findUnique({ where: { userId } }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, avatarUrl: true, universityId: true, username: true },
      }),
      portfolioRepo?.count ? portfolioRepo.count({ where: { userId } }) : Promise.resolve(0),
      serviceRepo?.count
        ? serviceRepo.count({ where: { sellerId: userId, status: 'ACTIVE' } })
        : Promise.resolve(0),
    ]);

    const mergedExp = Array.isArray(dto.workHistory)
      ? dto.workHistory
      : Array.isArray((existingProfile as any)?.workHistory)
        ? ((existingProfile as any).workHistory as unknown[])
        : [];
    const mergedEdu = Array.isArray(dto.education)
      ? dto.education
      : Array.isArray((existingProfile as any)?.education)
        ? ((existingProfile as any).education as unknown[])
        : currentUser?.universityId
          ? [currentUser.universityId]
          : [];
    const mergedCerts =
      cleanCertifications ??
      (Array.isArray((existingProfile as any)?.certificationsJson)
        ? ((existingProfile as any).certificationsJson as unknown[])
        : []);
    const mergedLinks =
      cleanSocialLinks ??
      (Array.isArray((existingProfile as any)?.socialLinksJson)
        ? ((existingProfile as any).socialLinksJson as unknown[])
        : []);

    const effectiveBanner =
      cleanBannerUrl !== undefined ? cleanBannerUrl : (existingProfile as any)?.bannerUrl;
    const effectivePreset =
      dto.bannerPreset !== undefined
        ? dto.bannerPreset?.trim() || null
        : (existingProfile as any)?.bannerPreset;
    const effectiveBio =
      dto.bio !== undefined ? dto.bio.trim() || null : existingProfile?.bio ?? null;
    const effectiveRate = Math.max(0, Math.trunc(dto.hourlyRateMinor));
    const effectivePublished =
      dto.isPublished !== undefined
        ? dto.isPublished
        : ((existingProfile as any)?.isPublished ?? true);

    const completeness = computeFreelancerCompleteness({
      avatarUrl: cleanAvatarUrl !== undefined ? cleanAvatarUrl : currentUser?.avatarUrl,
      bannerUrl: effectiveBanner,
      bannerPreset: effectivePreset,
      headline: dto.headline.trim(),
      shortIntro: dto.shortIntro ?? (existingProfile as any)?.shortIntro,
      bio: effectiveBio,
      skillsCount: cleanSkills.length,
      portfolioCount,
      experienceCount: mergedExp.length,
      educationCount: mergedEdu.length,
      certificationsCount: mergedCerts.length,
      socialLinksCount: mergedLinks.length,
      hourlyRateMinor: effectiveRate,
      servicesCount,
      isPublished: effectivePublished,
    });

    if (!resolvedSlug && !(existingProfile as any)?.profileSlug && currentUser?.username) {
      resolvedSlug = normalizeProfileSlug(currentUser.username) ?? undefined;
    }

    // Step 4: Build an explicit allowlisted payload (never accepting kycStatus, ratings, or universityId) and upsert profile + user flags.
    const safePayload: Record<string, unknown> = {
      headline: dto.headline.trim(),
      bio: dto.bio?.trim() || null,
      hourlyRateMinor: effectiveRate,
      currency: dto.currency ?? 'INR',
      availability: dto.availability ?? 'AVAILABLE',
      experienceLevel: dto.experienceLevel ?? 'INTERMEDIATE',
      languages: cleanLanguages.length > 0 ? cleanLanguages : ['English'],
      skills: cleanSkills,
      completenessScore: completeness.score,
      ...(dto.displayName !== undefined
        ? { displayName: dto.displayName.trim().slice(0, 100) || null }
        : {}),
      ...(resolvedSlug !== undefined ? { profileSlug: resolvedSlug } : {}),
      ...(cleanBannerUrl !== undefined ? { bannerUrl: cleanBannerUrl } : {}),
      ...(dto.bannerPreset !== undefined ? { bannerPreset: dto.bannerPreset.trim() || null } : {}),
      ...(dto.bannerFocalY !== undefined
        ? { bannerFocalY: Math.max(0, Math.min(100, Math.round(dto.bannerFocalY))) }
        : {}),
      ...(dto.location !== undefined ? { location: dto.location.trim().slice(0, 120) || null } : {}),
      ...(dto.country !== undefined ? { country: dto.country.trim().slice(0, 80) || null } : {}),
      ...(dto.timezone !== undefined ? { timezone: dto.timezone.trim().slice(0, 80) || null } : {}),
      ...(dto.shortIntro !== undefined
        ? { shortIntro: dto.shortIntro.trim().slice(0, 280) || null }
        : {}),
      ...(dto.primaryCategory !== undefined
        ? { primaryCategory: dto.primaryCategory.trim().slice(0, 80) || null }
        : {}),
      ...(dto.mainSpecialization !== undefined
        ? { mainSpecialization: dto.mainSpecialization.trim().slice(0, 120) || null }
        : {}),
      ...(dto.secondarySpecialization !== undefined
        ? { secondarySpecialization: dto.secondarySpecialization.trim().slice(0, 120) || null }
        : {}),
      ...(dto.yearsExperience !== undefined
        ? { yearsExperience: Math.max(0, Math.min(60, Math.round(dto.yearsExperience))) }
        : {}),
      ...(dto.preferredIndustries !== undefined
        ? { preferredIndustries: sanitizeStringList(dto.preferredIndustries, 20, 60) }
        : {}),
      ...(dto.workTypes !== undefined
        ? { workTypes: sanitizeStringList(dto.workTypes, 20, 60) }
        : {}),
      ...(dto.tools !== undefined
        ? { tools: sanitizeStringList(dto.tools, 30, 60) }
        : {}),
      ...(dto.achievementsSummary !== undefined
        ? { achievementsSummary: dto.achievementsSummary.trim().slice(0, 4000) || null }
        : {}),
      ...(dto.differentiators !== undefined
        ? { differentiators: dto.differentiators.trim().slice(0, 4000) || null }
        : {}),
      ...(dto.servicesOfferedSummary !== undefined
        ? { servicesOfferedSummary: dto.servicesOfferedSummary.trim().slice(0, 4000) || null }
        : {}),
      ...(dto.workPreference !== undefined ? { workPreference: dto.workPreference } : {}),
      ...(dto.employmentPref !== undefined ? { employmentPref: dto.employmentPref } : {}),
      ...(dto.minBudgetMinor !== undefined
        ? { minBudgetMinor: Math.max(0, Math.trunc(dto.minBudgetMinor)) }
        : {}),
      ...(dto.weeklyHours !== undefined
        ? { weeklyHours: Math.max(0, Math.min(168, Math.round(dto.weeklyHours))) }
        : {}),
      ...(dto.earliestStartDate !== undefined
        ? { earliestStartDate: dto.earliestStartDate.trim().slice(0, 40) || null }
        : {}),
      ...(dto.preferredDuration !== undefined
        ? { preferredDuration: dto.preferredDuration.trim().slice(0, 60) || null }
        : {}),
      ...(dto.preferredClientType !== undefined
        ? { preferredClientType: dto.preferredClientType.trim().slice(0, 60) || null }
        : {}),
      ...(structuredSkills !== undefined
        ? { skillsDetailJson: structuredSkills as unknown as Prisma.InputJsonValue }
        : {}),
      ...(dto.portfolioItems !== undefined
        ? { portfolioItems: dto.portfolioItems as Prisma.InputJsonValue }
        : {}),
      ...(dto.education !== undefined
        ? { education: dto.education as Prisma.InputJsonValue }
        : {}),
      ...(dto.workHistory !== undefined
        ? { workHistory: dto.workHistory as Prisma.InputJsonValue }
        : {}),
      ...(cleanCertifications !== undefined
        ? { certificationsJson: cleanCertifications as unknown as Prisma.InputJsonValue }
        : {}),
      ...(cleanSocialLinks !== undefined
        ? { socialLinksJson: cleanSocialLinks as unknown as Prisma.InputJsonValue }
        : {}),
      ...(cleanResumeUrl !== undefined ? { resumeUrl: cleanResumeUrl } : {}),
      ...(dto.allowResumeDownload !== undefined
        ? { allowResumeDownload: dto.allowResumeDownload }
        : {}),
      ...(dto.profileVisibility !== undefined
        ? { profileVisibility: dto.profileVisibility }
        : {}),
      ...(dto.isPublished !== undefined ? { isPublished: dto.isPublished } : {}),
      ...(dto.sectionVisibilityJson !== undefined
        ? { sectionVisibilityJson: dto.sectionVisibilityJson as Prisma.InputJsonValue }
        : {}),
      ...(dto.showLocation !== undefined ? { showLocation: dto.showLocation } : {}),
      ...(dto.showSocialLinks !== undefined ? { showSocialLinks: dto.showSocialLinks } : {}),
      ...(dto.showAvailabilityBadge !== undefined
        ? { showAvailabilityBadge: dto.showAvailabilityBadge }
        : {}),
      ...(dto.showUniversityBadge !== undefined
        ? { showUniversityBadge: dto.showUniversityBadge }
        : {}),
    };

    const profile = await this.prisma.freelancerProfile.upsert({
      where: { userId },
      create: {
        userId,
        ...safePayload,
      } as Prisma.FreelancerProfileUncheckedCreateInput,
      update: safePayload as Prisma.FreelancerProfileUncheckedUpdateInput,
    });

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        isFreelancerEnabled: true,
        ...(cleanAvatarUrl !== undefined ? { avatarUrl: cleanAvatarUrl } : {}),
        ...(dto.bio !== undefined ? { bio: dto.bio.trim() || null } : {}),
        ...(cleanSkills.length > 0 ? { skills: cleanSkills } : {}),
      },
    });

    await this.invalidateProfileCaches(userId);

    return toJsonSafe({
      ...profile,
      completeness,
    });
  }

  /**
   * Toggles draft vs published status and public visibility without exposing PII.
   */
  async updatePublishState(userId: string, dto: PublishFreelancerProfileDto) {
    const existing = await this.prisma.freelancerProfile.findUnique({ where: { userId } });
    if (!existing) {
      throw new NotFoundException('Complete and save your freelancer profile before publishing.');
    }

    const updated = await (this.prisma.freelancerProfile as any).update({
      where: { userId },
      data: {
        ...(dto.isPublished !== undefined ? { isPublished: dto.isPublished } : {}),
        ...(dto.profileVisibility !== undefined
          ? { profileVisibility: dto.profileVisibility }
          : {}),
      },
    });
    return toJsonSafe(updated);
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

    await this.invalidateProfileCaches(userId);

    return toJsonSafe(profile);
  }

  /**
   * Public freelancer directory scrubbed of PII (emails, phone numbers, session hashes).
   */
  async listPublicTalent(query: ListTalentQueryDto, viewerUniversityId?: string | null) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(50, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;

    // Step 1: Enforce CAMPUS directory isolation and restrict results to ACTIVE users with published profiles.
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
      isPublished: true,
      ...(scopedUniversityId
        ? { profileVisibility: { in: ['PUBLIC', 'CAMPUS_ONLY'] } }
        : { profileVisibility: 'PUBLIC' }),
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
              { displayName: { contains: search, mode: 'insensitive' } },
              { headline: { contains: search, mode: 'insensitive' } },
              { shortIntro: { contains: search, mode: 'insensitive' } },
              { bio: { contains: search, mode: 'insensitive' } },
              { primaryCategory: { contains: search, mode: 'insensitive' } },
              { skills: { has: search } },
              { user: { fullName: { contains: search, mode: 'insensitive' } } },
              { user: { username: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    // Step 2: Query paginated talent sorted by completed jobs and rating using strictly scrubbed public projections.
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
    // Why: Prevent self-bookmarking and verify the target freelancer profile exists before upserting SavedTalent.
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

    // Why: Flatten the nested freelancerProfile onto each saved entry while keeping scrubbed user fields intact.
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
    // Step 1: Fetch client and freelancer jobs, proposals, contracts, logged minutes, and non-moderated reviews in parallel.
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

    // Step 2: Tally settled spend vs. funds currently held in escrow across client contracts, and earnings across freelancer contracts.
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

    // Step 3: Compute average review ratings and hiring conversion / proposal win percentages.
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
   * Public detail view for a single freelancer profile by userId, profileSlug, or username.
   * Strictly scrubs PII/admin fields and enforces visibility + draft/publish gates.
   */
  async getPublicTalentByUserId(
    slugOrUserId: string,
    viewerUser?: { sub: string; universityId?: string | null } | null,
  ) {
    const cleanLookup = slugOrUserId.trim();
    const fpRepo = this.prisma.freelancerProfile as any;

    const selectPayload = {
      ...PUBLIC_TALENT_PROFILE_SELECT,
      portfolioItems: true,
      user: {
        select: {
          id: true,
          fullName: true,
          username: true,
          avatarUrl: true,
          githubUrl: true,
          linkedinUrl: true,
          isEmailVerified: true,
          universityId: true,
          university: { select: { id: true, name: true, shortCode: true } },
          receivedReviews: {
            where: { isModerated: false },
            orderBy: { createdAt: 'desc' as const },
            take: 12,
            select: {
              id: true,
              rating: true,
              comment: true,
              response: true,
              createdAt: true,
              contract: { select: { id: true, title: true } },
              author: { select: { id: true, fullName: true, avatarUrl: true } },
            },
          },
        },
      },
    };

    // Step 1: Look up the profile by userId, lowercase profileSlug, or case-insensitive username.
    let profile: any = null;
    if (fpRepo?.findFirst) {
      profile = await fpRepo.findFirst({
        where: {
          OR: [
            { userId: cleanLookup },
            { profileSlug: cleanLookup.toLowerCase() },
            { user: { username: { equals: cleanLookup, mode: 'insensitive' } } },
          ],
        },
        select: selectPayload,
      });
    } else {
      profile = await this.prisma.freelancerProfile.findUnique({
        where: { userId: cleanLookup },
        select: selectPayload,
      });
    }

    if (!profile) {
      throw new NotFoundException('Freelancer profile not found');
    }

    // Step 2: Enforce draft/private/campus-only visibility gates (profile owners bypass visibility restrictions).
    const isOwner = Boolean(viewerUser?.sub && viewerUser.sub === profile.userId);
    const visibility = profile.profileVisibility ?? 'PUBLIC';
    const isPublished = profile.isPublished ?? true;

    if (!isOwner && (!isPublished || visibility === 'PRIVATE')) {
      throw new NotFoundException('This portfolio profile is currently private or unpublished.');
    }
    if (
      !isOwner &&
      visibility === 'CAMPUS_ONLY' &&
      (!viewerUser?.universityId || viewerUser.universityId !== profile.user?.universityId)
    ) {
      throw new ForbiddenException(
        'This portfolio is visible only to verified members of the same institution.',
      );
    }

    // Step 3: Fetch visible portfolio items, active service listings, and contract/order histories in parallel.
    const portfolioRepo = (this.prisma as any).portfolioProject;
    const serviceRepo = (this.prisma as any).serviceListing;
    const contractRepo = (this.prisma as any).contract;
    const orderRepo = (this.prisma as any).serviceOrder;

    const [portfolioProjects, services, freelancerContracts, serviceOrders] = await Promise.all([
      portfolioRepo?.findMany
        ? portfolioRepo.findMany({
            where: {
              userId: profile.userId,
              isModerated: false,
              ...(isOwner ? {} : { isVisible: true }),
            },
            orderBy: [{ isPinned: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'desc' }],
            take: 30,
          })
        : Promise.resolve([]),
      serviceRepo?.findMany
        ? serviceRepo.findMany({
            where: { sellerId: profile.userId, status: 'ACTIVE', isModerated: false },
            orderBy: [{ orderCount: 'desc' }, { averageRating: 'desc' }, { createdAt: 'desc' }],
            take: 12,
            select: {
              id: true,
              title: true,
              category: true,
              coverImageUrl: true,
              startingPriceMinor: true,
              currency: true,
              deliveryDays: true,
              averageRating: true,
              orderCount: true,
              packages: {
                select: { id: true, tier: true, name: true, priceMinor: true, deliveryDays: true },
              },
            },
          })
        : Promise.resolve([]),
      contractRepo?.findMany
        ? contractRepo.findMany({
            where: { freelancerId: profile.userId },
            select: { id: true, clientId: true, status: true },
          })
        : Promise.resolve([]),
      orderRepo?.findMany
        ? orderRepo.findMany({
            where: { sellerId: profile.userId },
            select: { id: true, buyerId: true, status: true, dueAt: true, deliveredAt: true },
          })
        : Promise.resolve([]),
    ]);

    // Step 4: Derive repeat-client %, on-time delivery %, and verified review averages from completed work.
    const completedContracts = (freelancerContracts as Array<{ status: string; clientId: string }>).filter(
      (c) => c.status === 'COMPLETED',
    );
    const completedOrders = (serviceOrders as Array<{ status: string; buyerId: string; dueAt?: Date; deliveredAt?: Date }>).filter(
      (o) => o.status === 'COMPLETED',
    );
    const clientCounts = new Map<string, number>();
    for (const c of completedContracts) {
      clientCounts.set(c.clientId, (clientCounts.get(c.clientId) ?? 0) + 1);
    }
    for (const o of completedOrders) {
      clientCounts.set(o.buyerId, (clientCounts.get(o.buyerId) ?? 0) + 1);
    }
    const repeatClients = Array.from(clientCounts.values()).filter((cnt) => cnt > 1).length;
    const repeatClientPct =
      clientCounts.size > 0 ? Math.round((repeatClients / clientCounts.size) * 100) : 0;

    const timedOrders = completedOrders.filter((o) => o.dueAt && o.deliveredAt);
    const onTimeOrders = timedOrders.filter((o) => o.deliveredAt! <= o.dueAt!);
    const onTimeDeliveryPct =
      timedOrders.length > 0 ? Math.round((onTimeOrders.length / timedOrders.length) * 100) : 100;

    const reviews = Array.isArray(profile.user?.receivedReviews) ? profile.user.receivedReviews : [];
    const computedAvgRating =
      reviews.length > 0
        ? Number(
            (
              reviews.reduce((sum: number, r: { rating: number }) => sum + r.rating, 0) /
              reviews.length
            ).toFixed(2),
          )
        : profile.averageRating;

    // Step 5: Scrub optional fields (location, social links, resume, university badge) according to the profile's privacy toggles.
    const sanitized = {
      ...profile,
      location: profile.showLocation !== false || isOwner ? profile.location : null,
      country: profile.showLocation !== false || isOwner ? profile.country : null,
      timezone: profile.showLocation !== false || isOwner ? profile.timezone : null,
      socialLinksJson:
        profile.showSocialLinks !== false || isOwner
          ? (Array.isArray(profile.socialLinksJson)
              ? profile.socialLinksJson.filter((l: any) => isOwner || l?.visible !== false)
              : [])
          : [],
      resumeUrl: profile.allowResumeDownload !== false || isOwner ? profile.resumeUrl : null,
      user: {
        ...profile.user,
        university:
          profile.showUniversityBadge !== false || isOwner ? profile.user?.university : null,
      },
      portfolioProjects,
      services,
      verifiedCredentials: {
        emailVerified: Boolean(profile.user?.isEmailVerified),
        universityVerified: Boolean(profile.user?.universityId),
        kycVerified: profile.kycStatus === 'VERIFIED',
      },
      stats: {
        completedContracts: Math.max(profile.completedJobs ?? 0, completedContracts.length),
        completedOrders: completedOrders.length,
        totalCompletedWork:
          Math.max(profile.completedJobs ?? 0, completedContracts.length) + completedOrders.length,
        totalReviews: reviews.length,
        averageRating: computedAvgRating,
        onTimeDeliveryPct,
        repeatClientPct,
        portfolioCount: Array.isArray(portfolioProjects) ? portfolioProjects.length : 0,
        activeServicesCount: Array.isArray(services) ? services.length : 0,
      },
    };

    return toJsonSafe(sanitized);
  }
}
