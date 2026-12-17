/**
 * @file marketplace.service.ts
 * @description Handles freelance job discovery, category seeding, job CRUD, bookmarks, and proposal submission/review workflows.
 * @architecture Service in the Freelance module (`campus-api/src/modules/freelance`); coordinates `PrismaService` for persistence and `MatchingService` for explainable candidate/job ranking.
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
  JobStatus,
  OrganizationMemberStatus,
  OrganizationRole,
  Prisma,
  ProposalStatus,
  VisibilityScope,
} from '@prisma/client';
import { PrismaService } from '../../../prisma.service.js';
import { toJsonSafe, toMinorBigInt } from '../../../common/utils/bigint-json.util.js';
import { MatchingService } from './matching.service.js';
import { CacheService } from '../../../common/cache/cache.service.js';
import {
  CreateJobDto,
  ListJobsQueryDto,
  SubmitJobProposalDto,
  UpdateJobDto,
  UpdateProposalStatusDto,
} from '../dto/marketplace.dto.js';

/**
 * Authenticated (or anonymous) viewer attributes used to enforce CAMPUS visibility boundaries and compute match scores.
 */
export interface MarketplaceViewerContext {
  sub?: string;
  universityId?: string | null;
  role?: string;
}

/**
 * Canonical marketplace categories and starter skills automatically seeded when missing from the database.
 */
const DEFAULT_CATEGORIES: Array<{
  name: string;
  slug: string;
  description: string;
  skills: string[];
}> = [
  {
    name: 'Software & Web Development',
    slug: 'software-web-development',
    description: 'Websites, SaaS platforms, APIs, backend databases, and fullstack apps.',
    skills: ['TypeScript', 'React', 'Next.js', 'NestJS', 'PostgreSQL', 'Python'],
  },
  {
    name: 'Mobile & Cross-Platform',
    slug: 'mobile-cross-platform',
    description: 'Flutter, iOS, Android, and desktop client experiences.',
    skills: ['Flutter', 'Dart', 'Swift', 'Kotlin', 'React Native'],
  },
  {
    name: 'AI, Data Science & Analytics',
    slug: 'ai-data-systems',
    description: 'LLM workflows, RAG pipelines, Python analytics, dashboards, and automation.',
    skills: ['Python', 'Gemini API', 'Data Analysis', 'Excel / SQL', 'PyTorch'],
  },
  {
    name: 'Design, UI/UX & Branding',
    slug: 'ui-ux-design',
    description: 'Logos, posters, UI/UX flows, brand kits, Figma prototypes, and packaging.',
    skills: ['Figma', 'Logo Design', 'Graphic Design', 'Brand Identity', 'Canva'],
  },
  {
    name: 'Video Editing, Motion & Photography',
    slug: 'video-photo-production',
    description: 'Reels, YouTube edits, motion graphics, podcasts, and campus event photography.',
    skills: ['Premiere Pro', 'After Effects', 'Video Editing', 'Color Grading', 'Photography'],
  },
  {
    name: 'Writing, Copywriting & Translation',
    slug: 'writing-translation',
    description: 'Articles, technical docs, SOPs, pitch decks, resumes, and translation.',
    skills: ['Copywriting', 'Technical Writing', 'Content Strategy', 'Proofreading', 'Translation'],
  },
  {
    name: 'Digital Marketing, SEO & Social Media',
    slug: 'digital-marketing-seo',
    description: 'SEO audits, Instagram/LinkedIn growth, performance ads, and creator campaigns.',
    skills: ['SEO', 'Social Media', 'Meta Ads', 'Google Analytics', 'Email Marketing'],
  },
  {
    name: 'Tutoring, Research & Academic Help',
    slug: 'tutoring-research',
    description: '1-on-1 coding/math tutoring, exam coaching, lab reports, and research surveys.',
    skills: ['Math Tutoring', 'Research', 'LaTeX', 'Presentation Decks', 'Academic Mentoring'],
  },
  {
    name: 'Finance, Accounting & Legal Docs',
    slug: 'finance-accounting-legal',
    description: 'Bookkeeping, GST/tax preparation, financial modeling, contracts, and agreements.',
    skills: ['Accounting', 'Financial Modeling', 'GST Filing', 'Legal Drafting', 'Tally'],
  },
  {
    name: 'Business Ops, VA & Data Entry',
    slug: 'business-ops-va',
    description: 'Virtual assistance, CRM cleanup, lead generation, spreadsheets, and customer support.',
    skills: ['Virtual Assistant', 'Google Sheets', 'Data Entry', 'Lead Research', 'Notion'],
  },
  {
    name: 'CAD, 3D & Hardware Engineering',
    slug: 'cad-3d-hardware',
    description: 'AutoCAD, SolidWorks, Blender 3D modeling, PCB layout, and IoT robotics.',
    skills: ['AutoCAD', 'SolidWorks', 'Blender 3D', 'Arduino / ESP32', 'PCB Design'],
  },
  {
    name: 'Events, Campus Logistics & General Work',
    slug: 'events-general-work',
    description: 'Campus event hosting, music/audio mixing, voiceovers, architecture & any custom task.',
    skills: ['Event Management', 'Voiceover', 'Audio Mixing', 'Interior 3D', 'Custom Tasks'],
  },
];

/**
 * Manages job marketplace listings, category taxonomy seeding, saved jobs, and job-proposal workflows.
 */
@Injectable()
export class MarketplaceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly matchingService: MatchingService,
    @Optional() private readonly cache?: CacheService,
  ) {}

  /**
   * Returns true if the actor created the job or holds an active agency OWNER/MANAGER role on its organization.
   */
  private canManageJob(
    job: { clientId: string; organizationId: string | null },
    actorId: string,
    isOrgManager: boolean,
  ): boolean {
    return job.clientId === actorId || isOrgManager;
  }

  /**
   * Verifies whether the user is an ACTIVE OWNER or MANAGER of the specified organization.
   */
  private async isOrgManagerOrOwner(orgId: string | null, userId: string): Promise<boolean> {
    if (!orgId) return false;
    const member = await this.prisma.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId: orgId, userId } },
      select: { role: true, status: true },
    });
    return (
      member !== null &&
      member.status === OrganizationMemberStatus.ACTIVE &&
      (member.role === OrganizationRole.OWNER || member.role === OrganizationRole.MANAGER)
    );
  }

  /**
   * Returns marketplace categories and skills taxonomy, seeding any missing canonical entries across professions.
   */
  async listCategories() {
    const loadCategories = async () => {
      let existing = await this.prisma.category.findMany({
        include: { skills: { orderBy: { name: 'asc' } } },
        orderBy: { name: 'asc' },
      });

      // Step 1: Identify any canonical default categories not yet present and upsert them idempotently with their starter skills.
      const existingSlugs = new Set(existing.map((c) => c.slug));
      const missing = DEFAULT_CATEGORIES.filter((c) => !existingSlugs.has(c.slug));

      if (missing.length > 0) {
        for (const cat of missing) {
          await this.prisma.category.upsert({
            where: { slug: cat.slug },
            create: {
              name: cat.name,
              slug: cat.slug,
              description: cat.description,
              skills: {
                connectOrCreate: cat.skills.map((skill) => ({
                  where: { name: skill },
                  create: { name: skill },
                })),
              },
            },
            update: {},
          });
        }
        existing = await this.prisma.category.findMany({
          include: { skills: { orderBy: { name: 'asc' } } },
          orderBy: { name: 'asc' },
        });
      }

      return toJsonSafe(existing);
    };
    if (typeof this.cache?.getOrSet === 'function') {
      return this.cache.getOrSet('mkt:cat:all', 300, loadCategories);
    }
    return loadCategories();
  }

  /**
   * Publishes or saves a draft job from the 10-step job creation wizard.
   */
  async createJob(
    clientId: string,
    clientUniversityId: string | null | undefined,
    dto: CreateJobDto,
  ) {
    // Step 1: Enforce verified campus membership for CAMPUS-only jobs and validate budget bounds.
    const scope = dto.visibilityScope ?? VisibilityScope.GLOBAL;
    if (scope === VisibilityScope.CAMPUS && !clientUniversityId) {
      throw new ForbiddenException(
        'Link and verify your campus email before posting CAMPUS-only projects.',
      );
    }

    const budgetMinMinor = toMinorBigInt(dto.budgetMinMinor, 'budgetMinMinor');
    const budgetMaxMinor = toMinorBigInt(dto.budgetMaxMinor, 'budgetMaxMinor');
    if (budgetMinMinor > budgetMaxMinor) {
      throw new BadRequestException('Minimum budget cannot exceed maximum budget.');
    }

    // Step 2: Confirm agency posting permission and deduplicate required skill tags before persistence.
    if (dto.organizationId) {
      const canPostForOrg = await this.isOrgManagerOrOwner(dto.organizationId, clientId);
      if (!canPostForOrg) {
        throw new ForbiddenException('Only organization OWNER or MANAGER can post agency jobs.');
      }
    }

    const cleanSkills = [
      ...new Set(dto.requiredSkills.map((s) => s.trim()).filter(Boolean)),
    ];

    const created = await this.prisma.job.create({
      data: {
        clientId,
        organizationId: dto.organizationId ?? null,
        // Why: Only bind universityId when scope is CAMPUS so GLOBAL projects remain tenant-neutral.
        universityId: scope === VisibilityScope.CAMPUS ? clientUniversityId! : null,
        categoryId: dto.categoryId ?? null,
        visibilityScope: scope,
        title: dto.title.trim(),
        description: dto.description.trim(),
        category: dto.category?.trim() || 'Fullstack',
        contractType: dto.contractType,
        budgetMinMinor,
        budgetMaxMinor,
        hourlyRateMinor: dto.hourlyRateMinor ?? null,
        currency: dto.currency ?? 'INR',
        experienceLevel: dto.experienceLevel ?? 'INTERMEDIATE',
        estimatedDuration: dto.estimatedDuration?.trim() || '1-4 weeks',
        weeklyHoursLimit: dto.weeklyHoursLimit ?? null,
        location: dto.location?.trim() || 'Remote',
        status: dto.status === JobStatus.DRAFT ? JobStatus.DRAFT : JobStatus.OPEN,
        requiredSkills: cleanSkills,
        ...(dto.screeningQuestions !== undefined
          ? { screeningQuestions: dto.screeningQuestions as Prisma.InputJsonValue }
          : {}),
        ...(dto.milestoneTemplates !== undefined
          ? { milestoneTemplates: dto.milestoneTemplates as Prisma.InputJsonValue }
          : {}),
      },
      include: {
        university: { select: { id: true, name: true, shortCode: true } },
        organization: { select: { id: true, name: true, slug: true } },
      },
    });

    await this.cache?.bumpVersion?.('mkt:ver:global');
    this.cache?.invalidatePrefix?.('admin:overview:');

    return toJsonSafe(created);
  }

  /**
   * Updates an existing job (client owner or agency OWNER/MANAGER only).
   */
  async updateJob(jobId: string, actorId: string, dto: UpdateJobDto) {
    const existing = await this.prisma.job.findUnique({
      where: { id: jobId },
      select: {
        id: true,
        clientId: true,
        organizationId: true,
        budgetMinMinor: true,
        budgetMaxMinor: true,
      },
    });

    if (!existing) {
      throw new NotFoundException('Job not found');
    }

    // Step 1: Authorize the client owner or org manager and validate merged min/max budget consistency.
    const isOrgManager = await this.isOrgManagerOrOwner(existing.organizationId, actorId);
    if (!this.canManageJob(existing, actorId, isOrgManager)) {
      throw new ForbiddenException('You do not have permission to edit this job posting.');
    }

    const nextMin =
      dto.budgetMinMinor !== undefined
        ? toMinorBigInt(dto.budgetMinMinor, 'budgetMinMinor')
        : existing.budgetMinMinor;
    const nextMax =
      dto.budgetMaxMinor !== undefined
        ? toMinorBigInt(dto.budgetMaxMinor, 'budgetMaxMinor')
        : existing.budgetMaxMinor;

    if (nextMin > nextMax) {
      throw new BadRequestException('Minimum budget cannot exceed maximum budget.');
    }

    const updated = await this.prisma.job.update({
      where: { id: jobId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.description !== undefined ? { description: dto.description.trim() } : {}),
        ...(dto.category !== undefined ? { category: dto.category.trim() } : {}),
        ...(dto.budgetMinMinor !== undefined ? { budgetMinMinor: nextMin } : {}),
        ...(dto.budgetMaxMinor !== undefined ? { budgetMaxMinor: nextMax } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.requiredSkills !== undefined
          ? {
              requiredSkills: [
                ...new Set(dto.requiredSkills.map((s) => s.trim()).filter(Boolean)),
              ],
            }
          : {}),
      },
    });

    await this.cache?.bumpVersion?.('mkt:ver:global');
    return toJsonSafe(updated);
  }

  /**
   * Discovers jobs with strict CAMPUS tenant boundary and optional explainable match ranking.
   */
  async listJobs(query: ListJobsQueryDto, viewer?: MarketplaceViewerContext) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(50, Math.max(1, query.limit ?? 20));
    const skip = (page - 1) * limit;
    const search = query.search?.trim();
    const viewerUniId = viewer?.universityId || null;

    // Step 1: Build tenant visibility filter—CAMPUS listings require a verified viewer universityId.
    let scopeFilter: Prisma.JobWhereInput;
    if (query.mine && viewer?.sub) {
      scopeFilter = { clientId: viewer.sub };
    } else if (query.scope === 'CAMPUS') {
      if (!viewerUniId) {
        return { items: [], total: 0, page, limit };
      }
      scopeFilter = {
        visibilityScope: VisibilityScope.CAMPUS,
        universityId: viewerUniId,
      };
    } else if (query.scope === 'GLOBAL' || !viewerUniId) {
      scopeFilter = { visibilityScope: VisibilityScope.GLOBAL };
    } else {
      scopeFilter = {
        OR: [
          { visibilityScope: VisibilityScope.GLOBAL },
          { visibilityScope: VisibilityScope.CAMPUS, universityId: viewerUniId },
        ],
      };
    }

    const computeJobs = async () => {

    // Step 2: Combine visibility filter with search, category, skill, and budget range filters (excluding moderated jobs).
    const where: Prisma.JobWhereInput = {
      isModerated: false,
      ...(query.mine && viewer?.sub
        ? query.status
          ? { status: query.status }
          : {}
        : { status: query.status ?? JobStatus.OPEN }),
      ...scopeFilter,
      ...(query.category?.trim()
        ? { category: { equals: query.category.trim(), mode: 'insensitive' } }
        : {}),
      ...(query.contractType ? { contractType: query.contractType } : {}),
      ...(query.experienceLevel ? { experienceLevel: query.experienceLevel } : {}),
      ...(query.skill?.trim() ? { requiredSkills: { has: query.skill.trim() } } : {}),
      ...(query.organizationId ? { organizationId: query.organizationId } : {}),
      ...(query.budgetMinMinor !== undefined
        ? { budgetMaxMinor: { gte: BigInt(query.budgetMinMinor) } }
        : {}),
      ...(query.budgetMaxMinor !== undefined
        ? { budgetMinMinor: { lte: BigInt(query.budgetMaxMinor) } }
        : {}),
      ...(search
        ? {
            OR: [
              { title: { contains: search, mode: 'insensitive' } },
              { description: { contains: search, mode: 'insensitive' } },
              { category: { contains: search, mode: 'insensitive' } },
              { requiredSkills: { has: search } },
            ],
          }
        : {}),
    };

    const orderBy: Prisma.JobOrderByWithRelationInput =
      query.sortBy === 'budget_desc' ? { budgetMaxMinor: 'desc' } : { createdAt: 'desc' };

    // Step 3: Fetch paginated jobs, total count, and the caller's freelancer profile (for match scoring) in parallel.
    const [rows, total, viewerProfile] = await Promise.all([
      this.prisma.job.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        include: {
          client: {
            select: {
              id: true,
              fullName: true,
              username: true,
              avatarUrl: true,
              clientProfile: {
                select: {
                  companyName: true,
                  isPaymentVerified: true,
                  averageRating: true,
                  totalSpentMinor: true,
                },
              },
            },
          },
          university: { select: { id: true, name: true, shortCode: true } },
          organization: { select: { id: true, name: true, slug: true } },
        },
      }),
      this.prisma.job.count({ where }),
      viewer?.sub
        ? this.prisma.freelancerProfile.findUnique({
            where: { userId: viewer.sub },
            select: {
              skills: true,
              experienceLevel: true,
              hourlyRateMinor: true,
              availability: true,
              completedJobs: true,
              averageRating: true,
            },
          })
        : Promise.resolve(null),
    ]);

    // Step 4: Attach explainable match scores when the viewer has a freelancer profile and apply optional match-score sorting.
    const enriched = rows.map((job) => {
      const match = viewerProfile
        ? this.matchingService.calculateJobMatch(
            {
              ...viewerProfile,
              universityId: viewerUniId,
            },
            job,
          )
        : null;
      return {
        ...job,
        match,
      };
    });

    if (query.sortBy === 'match' && viewerProfile) {
      enriched.sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0));
    }

    return {
      items: toJsonSafe(enriched),
      total,
      page,
      limit,
    };
    };

    if (typeof this.cache?.getOrSetVersioned === 'function') {
      const subKey = `mkt:jobs:${viewer?.sub || 'anon'}:${viewerUniId || 'none'}:${query.scope || 'ALL'}:${query.status || ''}:${query.category || ''}:${query.contractType || ''}:${query.experienceLevel || ''}:${query.skill || ''}:${query.organizationId || ''}:${query.budgetMinMinor ?? ''}:${query.budgetMaxMinor ?? ''}:${search || ''}:${query.sortBy || ''}:${query.mine ? 1 : 0}:${page}:${limit}`;
      return this.cache.getOrSetVersioned('mkt:ver:global', subKey, 30, computeJobs);
    }
    return computeJobs();
  }

  /**
   * Returns a single job while enforcing strict CAMPUS visibility isolation.
   */
  async getJobDetail(jobId: string, viewer?: MarketplaceViewerContext) {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      include: {
        client: {
          select: {
            id: true,
            fullName: true,
            username: true,
            avatarUrl: true,
            clientProfile: {
              select: {
                companyName: true,
                companyDescription: true,
                industry: true,
                location: true,
                isPaymentVerified: true,
                averageRating: true,
              },
            },
          },
        },
        university: { select: { id: true, name: true, shortCode: true } },
        organization: { select: { id: true, name: true, slug: true } },
      },
    });

    if (!job) {
      throw new NotFoundException('Job not found');
    }

    // Why: Restrict CAMPUS-scoped jobs to members of the same university, unless the viewer is the owner or an admin.
    const isOwner = viewer?.sub && job.clientId === viewer.sub;
    const isAdmin =
      viewer?.role === 'ADMIN' ||
      viewer?.role === 'SUPER_ADMIN' ||
      viewer?.role === 'SUPPORT_OPERATOR';

    if (job.visibilityScope === VisibilityScope.CAMPUS && !isOwner && !isAdmin) {
      if (!viewer?.universityId || viewer.universityId !== job.universityId) {
        throw new ForbiddenException('Access denied: campus-restricted project.');
      }
    }

    return toJsonSafe(job);
  }

  /**
   * Bookmarks a job for the signed-in user after verifying they have access to view it.
   */
  async saveJob(jobId: string, userId: string, viewer?: MarketplaceViewerContext) {
    await this.getJobDetail(jobId, viewer);
    const saved = await this.prisma.savedJob.upsert({
      where: { jobId_userId: { jobId, userId } },
      create: { jobId, userId },
      update: {},
    });
    return toJsonSafe(saved);
  }

  /**
   * Removes a job bookmark for the signed-in user.
   */
  async unsaveJob(jobId: string, userId: string) {
    await this.prisma.savedJob.deleteMany({
      where: { jobId, userId },
    });
    return { removed: true, jobId };
  }

  /**
   * Returns the caller's bookmarked jobs ordered from most recently saved.
   */
  async listSavedJobs(userId: string) {
    const saved = await this.prisma.savedJob.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: {
        job: {
          include: {
            client: {
              select: { id: true, fullName: true, username: true, avatarUrl: true },
            },
            university: { select: { id: true, name: true, shortCode: true } },
          },
        },
      },
    });
    return toJsonSafe(saved);
  }

  /**
   * Submits or drafts a proposal against a Job with duplicate, self-bid, and campus checks.
   */
  async submitProposal(
    jobId: string,
    freelancerId: string,
    dto: SubmitJobProposalDto,
    viewer?: MarketplaceViewerContext,
  ) {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      select: {
        id: true,
        clientId: true,
        visibilityScope: true,
        universityId: true,
        status: true,
      },
    });

    // Step 1: Enforce job existence, non-self-bidding, OPEN status, campus isolation, and optional agency membership.
    if (!job) {
      throw new NotFoundException('Job not found');
    }

    if (job.clientId === freelancerId) {
      throw new BadRequestException('You cannot submit a proposal on your own job.');
    }

    if (job.status !== JobStatus.OPEN) {
      throw new BadRequestException('This job is no longer accepting new proposals.');
    }

    if (
      job.visibilityScope === VisibilityScope.CAMPUS &&
      (!viewer?.universityId || viewer.universityId !== job.universityId)
    ) {
      throw new ForbiddenException('Access denied: campus-restricted project.');
    }

    // Why: When bidding on behalf of an agency, verify the freelancer is an ACTIVE member of that organization.
    if (dto.organizationId) {
      const membership = await this.prisma.organizationMember.findUnique({
        where: {
          organizationId_userId: { organizationId: dto.organizationId, userId: freelancerId },
        },
        select: { status: true },
      });
      if (!membership || membership.status !== OrganizationMemberStatus.ACTIVE) {
        throw new ForbiddenException('You must be an active member of that organization.');
      }
    }

    // Step 2: Prevent duplicate active proposals while allowing re-submission after withdrawal, decline, or expiry.
    const existing = await this.prisma.proposal.findFirst({
      where: {
        jobId,
        freelancerId,
        status: {
          notIn: [ProposalStatus.WITHDRAWN, ProposalStatus.DECLINED, ProposalStatus.EXPIRED],
        },
      },
    });

    if (existing) {
      throw new ConflictException('You already have an active proposal for this job.');
    }

    // Step 3: Convert minor-unit BigInt bid and atomically persist the proposal (incrementing proposalCount only when submitted).
    const bidAmountMinor = toMinorBigInt(dto.bidAmountMinor, 'bidAmountMinor');
    const bidAmountInr = Number(bidAmountMinor / 100n);
    const nextStatus = dto.saveAsDraft ? ProposalStatus.DRAFT : ProposalStatus.SUBMITTED;

    const proposal = await this.prisma.$transaction(async (tx) => {
      const created = await tx.proposal.create({
        data: {
          jobId,
          freelancerId,
          organizationId: dto.organizationId ?? null,
          bidAmount: Math.max(1, bidAmountInr),
          bidAmountMinor,
          coverLetter: dto.coverLetter.trim(),
          deliveryDays: dto.deliveryDays,
          status: nextStatus,
          ...(dto.proposedMilestones !== undefined
            ? { proposedMilestones: dto.proposedMilestones as unknown as Prisma.InputJsonValue }
            : {}),
          ...(dto.screeningAnswers !== undefined
            ? { screeningAnswers: dto.screeningAnswers as Prisma.InputJsonValue }
            : {}),
          attachmentUrls: dto.attachmentUrls ?? [],
        },
      });

      if (nextStatus === ProposalStatus.SUBMITTED) {
        await tx.job.update({
          where: { id: jobId },
          data: { proposalCount: { increment: 1 } },
        });
      }

      return created;
    });

    await this.cache?.bumpVersion?.('mkt:ver:global');
    return toJsonSafe(proposal);
  }

  /**
   * Lists job proposals authored by the freelancer, optionally filtered by proposal status.
   */
  async listMyProposals(freelancerId: string, status?: ProposalStatus) {
    const proposals = await this.prisma.proposal.findMany({
      where: {
        freelancerId,
        jobId: { not: null },
        ...(status ? { status } : {}),
      },
      orderBy: { updatedAt: 'desc' },
      include: {
        job: {
          select: {
            id: true,
            title: true,
            category: true,
            contractType: true,
            budgetMinMinor: true,
            budgetMaxMinor: true,
            currency: true,
            status: true,
            visibilityScope: true,
            client: { select: { id: true, fullName: true, username: true, avatarUrl: true } },
          },
        },
        organization: { select: { id: true, name: true, slug: true } },
      },
    });

    return toJsonSafe(proposals);
  }

  /**
   * Lists non-draft proposals submitted to a job for the hiring client, ranked by match score.
   */
  async listJobProposals(jobId: string, callerId: string) {
    const job = await this.prisma.job.findUnique({
      where: { id: jobId },
      select: {
        id: true,
        clientId: true,
        organizationId: true,
        requiredSkills: true,
        experienceLevel: true,
        contractType: true,
        hourlyRateMinor: true,
        budgetMaxMinor: true,
        visibilityScope: true,
        universityId: true,
      },
    });

    if (!job) {
      throw new NotFoundException('Job not found');
    }

    // Step 1: Verify the caller owns the job or manages its parent organization.
    const isOrgManager = await this.isOrgManagerOrOwner(job.organizationId, callerId);
    if (!this.canManageJob(job, callerId, isOrgManager)) {
      throw new ForbiddenException('Only the hiring client can review proposals for this job.');
    }

    const proposals = await this.prisma.proposal.findMany({
      where: { jobId, status: { not: ProposalStatus.DRAFT } },
      orderBy: { createdAt: 'desc' },
      include: {
        freelancer: {
          select: {
            id: true,
            fullName: true,
            username: true,
            avatarUrl: true,
            universityId: true,
            freelancerProfile: {
              select: {
                headline: true,
                skills: true,
                experienceLevel: true,
                hourlyRateMinor: true,
                availability: true,
                completedJobs: true,
                averageRating: true,
                kycStatus: true,
              },
            },
          },
        },
        organization: { select: { id: true, name: true, slug: true } },
      },
    });

    // Step 2: Score each applicant against the job using MatchingService and sort highest match first.
    const ranked = proposals.map((p) => {
      const profile = p.freelancer.freelancerProfile;
      const match = profile
        ? this.matchingService.calculateJobMatch(
            { ...profile, universityId: p.freelancer.universityId },
            job,
            p.bidAmountMinor,
          )
        : null;
      return { ...p, match };
    });

    ranked.sort((a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0));
    return toJsonSafe(ranked);
  }

  /**
   * Transitions proposal statuses with strict actor role & state checks.
   */
  async updateProposalStatus(
    proposalId: string,
    actorId: string,
    dto: UpdateProposalStatusDto,
  ) {
    const proposal = await this.prisma.proposal.findUnique({
      where: { id: proposalId },
      include: {
        job: { select: { id: true, clientId: true, organizationId: true, status: true } },
      },
    });

    if (!proposal || !proposal.job) {
      throw new NotFoundException('Proposal not found');
    }

    // Step 1: Enforce role-specific state transitions (author withdraws/submits draft; client views, shortlists, or declines).
    if (dto.status === ProposalStatus.WITHDRAWN) {
      if (proposal.freelancerId !== actorId) {
        throw new ForbiddenException('Only the proposal author can withdraw it.');
      }
      const withdrawable: ProposalStatus[] = [
        ProposalStatus.DRAFT,
        ProposalStatus.SUBMITTED,
        ProposalStatus.VIEWED,
        ProposalStatus.SHORTLISTED,
      ];
      if (!withdrawable.includes(proposal.status)) {
        throw new BadRequestException('Accepted or closed proposals cannot be withdrawn.');
      }
    } else if (
      dto.status === ProposalStatus.VIEWED ||
      dto.status === ProposalStatus.SHORTLISTED ||
      dto.status === ProposalStatus.DECLINED
    ) {
      const isOrgManager = await this.isOrgManagerOrOwner(proposal.job.organizationId, actorId);
      if (!this.canManageJob(proposal.job, actorId, isOrgManager)) {
        throw new ForbiddenException('Only the client can update proposal review status.');
      }
    } else if (dto.status === ProposalStatus.SUBMITTED) {
      if (proposal.freelancerId !== actorId || proposal.status !== ProposalStatus.DRAFT) {
        throw new ForbiddenException('Only a draft author can submit this proposal.');
      }
      if (proposal.job.status !== JobStatus.OPEN) {
        throw new BadRequestException('Proposals can only be submitted to OPEN jobs.');
      }

      // Why: Promoting a DRAFT to SUBMITTED must also increment the parent job's proposalCount atomically.
      const submitted = await this.prisma.$transaction(async (tx) => {
        const updatedProposal = await tx.proposal.update({
          where: { id: proposalId },
          data: { status: ProposalStatus.SUBMITTED },
        });
        await tx.job.update({
          where: { id: proposal.job!.id },
          data: { proposalCount: { increment: 1 } },
        });
        return updatedProposal;
      });
      await this.cache?.bumpVersion?.('mkt:ver:global');
      return toJsonSafe(submitted);
    } else {
      throw new BadRequestException(
        'Proposal acceptance creates a contract via the contract hiring endpoint.',
      );
    }

    const updated = await this.prisma.proposal.update({
      where: { id: proposalId },
      data: { status: dto.status },
    });

    await this.cache?.bumpVersion?.('mkt:ver:global');
    return toJsonSafe(updated);
  }
}
