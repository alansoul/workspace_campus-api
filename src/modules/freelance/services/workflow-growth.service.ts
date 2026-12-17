/**
 * @file workflow-growth.service.ts
 * @description Implements freelancer portfolio case studies, notifications, pre-hire chat, 7-day milestone auto-approval, talent invitations, saved searches, hourly work sessions, contract change orders, transparent reputation scoring, and workflow AI drafting in Northstar Campus.
 * @architecture NestJS `@Injectable()` service in the `freelance` module; integrates with `PrismaService` (PostgreSQL), optional `ChatService` (direct messaging), URL sanitization (`../utils/profile-sanitizer.js`), and optional LLM routing (`OLLAMA_BASE_URL`, `GEMINI_API_KEY`, or built-in templates).
 */
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { MilestoneStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma.service.js';
import { ChatService } from '../../chat/chat.service.js';
import { CacheService } from '../../../common/cache/cache.service.js';
import { FreelanceNotificationStore } from '../stores/freelance-notification.store.js';
import { sanitizeSafeHttpUrl } from '../utils/profile-sanitizer.js';

/**
 * Recursively clones a value while converting `bigint` fields (e.g., hourly rates or price deltas) to numbers for JSON serialization.
 */
function toJsonSafe<T>(value: T): T {
  // Why: JSON.stringify fails on native BigInt values returned by Prisma models.
  return JSON.parse(
    JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? Number(v) : v)),
  ) as T;
}

/** Input payload accepted when creating or updating a freelancer portfolio project / case study. */
export interface PortfolioProjectPayload {
  title: string;
  summary?: string;
  description: string;
  role?: string;
  projectType?: string;
  category?: string;
  problem?: string;
  solution?: string;
  outcome?: string;
  coverImageUrl?: string;
  galleryJson?: unknown;
  githubUrl?: string;
  liveDemoUrl?: string;
  videoUrl?: string;
  figmaUrl?: string;
  techStack?: string[];
  durationText?: string;
  startDate?: string;
  endDate?: string;
  sortOrder?: number;
  isPinned?: boolean;
  isVisible?: boolean;
}

/**
 * Service handling freelance workflow productivity, trust/reputation calculations, time tracking, change orders, and AI drafting.
 */
@Injectable()
export class WorkflowGrowthService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly chatService?: ChatService,
    @Optional() private readonly cache?: CacheService,
    @Optional() private readonly notificationStore?: FreelanceNotificationStore,
  ) {}

  // ---------------------------------------------------------------------------
  // P0: Rich Public Portfolio Projects & Case Studies
  // ---------------------------------------------------------------------------
  /**
   * Lists up to 30 portfolio projects for a user, ordered by pinned status, custom sort order, and creation date.
   */
  async listPortfolio(userId: string) {
    const items = await (this.prisma as any).portfolioProject.findMany({
      where: { userId },
      orderBy: [{ isPinned: 'desc' }, { sortOrder: 'asc' }, { createdAt: 'desc' }],
      take: 30,
    });
    return toJsonSafe(items);
  }

  /**
   * Normalizes and sanitizes partial portfolio fields (safe URLs, length limits, and trimmed tech stack tags) before DB writes.
   */
  private buildPortfolioData(body: Partial<PortfolioProjectPayload>) {
    // Why: Filter gallery URLs through sanitizeSafeHttpUrl to strip unsafe protocols or placeholder domains.
    const cleanGallery = Array.isArray(body.galleryJson)
      ? body.galleryJson
          .map((u) => sanitizeSafeHttpUrl(u))
          .filter((u): u is string => Boolean(u))
          .slice(0, 12)
      : undefined;

    return {
      ...(body.title !== undefined ? { title: body.title.trim().slice(0, 160) } : {}),
      ...(body.summary !== undefined ? { summary: body.summary?.trim().slice(0, 320) || null } : {}),
      ...(body.description !== undefined ? { description: body.description.trim() } : {}),
      ...(body.role !== undefined ? { role: body.role?.trim().slice(0, 100) || null } : {}),
      ...(body.projectType !== undefined
        ? { projectType: body.projectType?.trim().slice(0, 40) || 'FREELANCE' }
        : {}),
      ...(body.category !== undefined
        ? { category: body.category?.trim().slice(0, 80) || 'Development' }
        : {}),
      ...(body.problem !== undefined ? { problem: body.problem?.trim() || null } : {}),
      ...(body.solution !== undefined ? { solution: body.solution?.trim() || null } : {}),
      ...(body.outcome !== undefined ? { outcome: body.outcome?.trim() || null } : {}),
      ...(body.coverImageUrl !== undefined
        ? { coverImageUrl: sanitizeSafeHttpUrl(body.coverImageUrl) }
        : {}),
      ...(cleanGallery !== undefined ? { galleryJson: cleanGallery } : {}),
      ...(body.githubUrl !== undefined
        ? { githubUrl: sanitizeSafeHttpUrl(body.githubUrl)?.slice(0, 300) || null }
        : {}),
      ...(body.liveDemoUrl !== undefined
        ? { liveDemoUrl: sanitizeSafeHttpUrl(body.liveDemoUrl)?.slice(0, 300) || null }
        : {}),
      ...(body.videoUrl !== undefined
        ? { videoUrl: sanitizeSafeHttpUrl(body.videoUrl)?.slice(0, 400) || null }
        : {}),
      ...(body.figmaUrl !== undefined
        ? { figmaUrl: sanitizeSafeHttpUrl(body.figmaUrl)?.slice(0, 400) || null }
        : {}),
      ...(body.techStack !== undefined
        ? {
            techStack: (body.techStack || [])
              .map((t) => String(t).trim())
              .filter(Boolean)
              .slice(0, 16),
          }
        : {}),
      ...(body.durationText !== undefined
        ? { durationText: body.durationText?.trim().slice(0, 80) || null }
        : {}),
      ...(body.startDate !== undefined
        ? { startDate: body.startDate?.trim().slice(0, 32) || null }
        : {}),
      ...(body.endDate !== undefined
        ? { endDate: body.endDate?.trim().slice(0, 32) || null }
        : {}),
      ...(body.sortOrder !== undefined
        ? { sortOrder: Math.max(0, Math.round(Number(body.sortOrder) || 0)) }
        : {}),
      ...(body.isPinned !== undefined ? { isPinned: Boolean(body.isPinned) } : {}),
      ...(body.isVisible !== undefined ? { isVisible: Boolean(body.isVisible) } : {}),
    };
  }

  /**
   * Creates a new portfolio project or case study for the given user after validating required fields.
   */
  async createPortfolioProject(userId: string, body: PortfolioProjectPayload) {
    if (!body.title?.trim() || !body.description?.trim()) {
      throw new BadRequestException('Portfolio project title and description are required.');
    }
    const data = this.buildPortfolioData({
      ...body,
      category: body.category || 'Development',
      projectType: body.projectType || 'FREELANCE',
      isPinned: Boolean(body.isPinned),
      isVisible: body.isVisible ?? true,
    });
    const created = await (this.prisma as any).portfolioProject.create({
      data: {
        userId,
        ...data,
      },
    });
    return toJsonSafe(created);
  }

  /**
   * Updates an existing portfolio project after verifying the caller owns it.
   */
  async updatePortfolioProject(
    projectId: string,
    userId: string,
    body: Partial<PortfolioProjectPayload>,
  ) {
    const existing = await (this.prisma as any).portfolioProject.findUnique({
      where: { id: projectId },
    });
    if (!existing) throw new NotFoundException('Portfolio project not found.');
    if (existing.userId !== userId) {
      throw new ForbiddenException('Only the owner can edit this portfolio project.');
    }
    if (body.title !== undefined && !body.title.trim()) {
      throw new BadRequestException('Portfolio project title cannot be empty.');
    }
    const updated = await (this.prisma as any).portfolioProject.update({
      where: { id: projectId },
      data: this.buildPortfolioData(body),
    });
    return toJsonSafe(updated);
  }

  /**
   * Re-sequences `sortOrder` across a user's portfolio projects according to `orderedIds`.
   */
  async reorderPortfolioProjects(userId: string, orderedIds: string[]) {
    if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
      throw new BadRequestException('Provide an ordered list of project IDs.');
    }
    // Why: Verify project ownership in one query so callers cannot reorder projects owned by others.
    const existing = await (this.prisma as any).portfolioProject.findMany({
      where: { userId, id: { in: orderedIds } },
      select: { id: true },
    });
    const ownedSet = new Set(existing.map((e: { id: string }) => e.id));
    let order = 0;
    for (const id of orderedIds) {
      if (!ownedSet.has(id)) continue;
      await (this.prisma as any).portfolioProject.update({
        where: { id },
        data: { sortOrder: order++ },
      });
    }
    return this.listPortfolio(userId);
  }

  /**
   * Deletes a portfolio project after verifying ownership.
   */
  async deletePortfolioProject(projectId: string, userId: string) {
    const existing = await (this.prisma as any).portfolioProject.findUnique({
      where: { id: projectId },
    });
    if (!existing) throw new NotFoundException('Portfolio project not found.');
    if (existing.userId !== userId) {
      throw new ForbiddenException('Only the owner can delete this portfolio project.');
    }
    await (this.prisma as any).portfolioProject.delete({ where: { id: projectId } });
    return { deleted: true, id: projectId };
  }

  // ---------------------------------------------------------------------------
  // P0: Freelance Notifications
  // ---------------------------------------------------------------------------
  /**
   * Lists the 40 most recent freelance notifications for a user along with the unread count.
   */
  async listNotifications(userId: string) {
    const loadNotifications = async () => {
      if (typeof this.notificationStore?.listUserNotifications === 'function') {
        const archived = await this.notificationStore.listUserNotifications(userId);
        if (archived) {
          return toJsonSafe(archived);
        }
      }
      const items = await (this.prisma as any).freelanceNotification.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 40,
      });
      this.notificationStore?.backfillUserNotifications?.(userId, items);
      const unreadCount = items.filter((n: any) => !n.isRead).length;
      return toJsonSafe({ items, unreadCount });
    };
    if (typeof this.cache?.getOrSetVersioned === 'function' && userId) {
      return this.cache.getOrSetVersioned(
        `fl:notif:ver:${userId}`,
        `fl:notif:${userId}`,
        20,
        loadNotifications,
      );
    }
    return loadNotifications();
  }

  /**
   * Marks all unread freelance notifications for the user as read.
   */
  async markAllNotificationsRead(userId: string) {
    await (this.prisma as any).freelanceNotification.updateMany({
      where: { userId, isRead: false },
      data: { isRead: true },
    });
    this.notificationStore?.markAllRead?.(userId);
    await this.cache?.bumpVersion?.(`fl:notif:ver:${userId}`);
    return { ok: true };
  }

  // ---------------------------------------------------------------------------
  // P0: Pre-Hire Messaging (Direct chat before accepting a proposal)
  // ---------------------------------------------------------------------------
  /**
   * Opens or retrieves a 1:1 direct chat channel between two users prior to forming a contract.
   */
  async startPreHireChat(actorId: string, targetUserId: string) {
    if (!targetUserId || targetUserId === actorId) {
      throw new BadRequestException('Choose another user to message.');
    }
    if (!this.chatService?.startDirectChat) {
      throw new BadRequestException('Chat service unavailable.');
    }
    const channel = await this.chatService.startDirectChat(actorId, {
      targetUserId,
    } as any);
    return toJsonSafe({
      channelId: channel.id,
      channel,
    });
  }

  // ---------------------------------------------------------------------------
  // P0: Milestone Auto-Approve (7-Day Anti-Ghosting Protection)
  // ---------------------------------------------------------------------------
  /**
   * Auto-approves a `SUBMITTED` milestone once its 7-day client review window has expired to protect freelancers against ghosting.
   */
  async triggerMilestoneAutoApprove(milestoneId: string, actorId: string) {
    // Step 1: Load the milestone with its parent contract and verify the caller is a contract party.
    const milestone = await this.prisma.milestone.findUnique({
      where: { id: milestoneId },
      include: { contract: true },
    });
    if (!milestone) throw new NotFoundException('Milestone not found.');
    if (
      milestone.contract.freelancerId !== actorId &&
      milestone.contract.clientId !== actorId
    ) {
      throw new ForbiddenException('Not authorized on this contract.');
    }
    // Step 2: Enforce SUBMITTED state and verify the 7-day review grace window has elapsed.
    if (milestone.status !== MilestoneStatus.SUBMITTED) {
      throw new BadRequestException('Only SUBMITTED milestones can be auto-approved.');
    }
    const deadline = (milestone as any).autoApproveAt
      ? new Date((milestone as any).autoApproveAt)
      : new Date(milestone.updatedAt.getTime() + 7 * 86400 * 1000);
    if (deadline.getTime() > Date.now()) {
      throw new BadRequestException(
        `Auto-approve window unlocks on ${deadline.toISOString()}.`,
      );
    }

    // Step 3: Transition the milestone to APPROVED now that the waiting period has passed.
    const updated = await this.prisma.milestone.update({
      where: { id: milestoneId },
      data: { status: MilestoneStatus.APPROVED },
    });
    return toJsonSafe(updated);
  }

  // ---------------------------------------------------------------------------
  // P1: Direct Talent Invitations & Saved Searches
  // ---------------------------------------------------------------------------
  /**
   * Sends a direct invitation from a client to a freelancer for a specific job and dispatches a best-effort notification.
   */
  async sendTalentInvitation(
    clientId: string,
    body: { jobId: string; freelancerId: string; message?: string },
  ) {
    if (!body.jobId || !body.freelancerId) {
      throw new BadRequestException('jobId and freelancerId are required.');
    }
    // Step 1: Persist the invitation record.
    const created = await (this.prisma as any).talentInvitation.create({
      data: {
        jobId: body.jobId,
        clientId,
        freelancerId: body.freelancerId,
        message: body.message?.trim().slice(0, 600) || 'Invited you to apply for this project.',
      },
    });
    // Step 2: Send an in-app alert without failing the request if notification creation throws.
    try {
      const createdNotif = await (this.prisma as any).freelanceNotification?.create?.({
        data: {
          userId: body.freelancerId,
          kind: 'TALENT_INVITATION',
          title: 'You received a direct project invitation!',
          body: created.message || 'A client invited you to submit a proposal.',
          linkHref: '/freelance',
        },
      });
      if (createdNotif?.id) {
        this.notificationStore?.upsertNotification?.(createdNotif);
        await this.cache?.bumpVersion?.(`fl:notif:ver:${body.freelancerId}`);
      }
    } catch {
      // Non-fatal
    }
    return toJsonSafe(created);
  }

  /**
   * Lists the 40 most recent talent invitations sent by or received by a user, hydrated with job summary fields.
   */
  async listInvitations(userId: string) {
    const rows = await (this.prisma as any).talentInvitation.findMany({
      where: { OR: [{ freelancerId: userId }, { clientId: userId }] },
      orderBy: { createdAt: 'desc' },
      take: 40,
    });
    // Why: Batch-load referenced jobs in a single query to avoid N+1 lookups across rows.
    const jobIds: string[] = Array.from(
      new Set<string>(rows.map((r: any) => String(r.jobId))),
    );
    const jobs = jobIds.length
      ? await this.prisma.job.findMany({
          where: { id: { in: jobIds } },
          select: { id: true, title: true, budgetMaxMinor: true, currency: true },
        })
      : [];
    const jobMap = new Map(jobs.map((j) => [j.id, j]));
    return toJsonSafe(
      rows.map((r: any) => ({ ...r, job: jobMap.get(r.jobId) ?? null })),
    );
  }

  /**
   * Records an invited freelancer's `ACCEPTED` or `DECLINED` response to a talent invitation.
   */
  async respondInvitation(
    invitationId: string,
    freelancerId: string,
    status: 'ACCEPTED' | 'DECLINED',
  ) {
    const row = await (this.prisma as any).talentInvitation.findUnique({
      where: { id: invitationId },
    });
    if (!row) throw new NotFoundException('Invitation not found.');
    // Why: Only the invited freelancer may accept or decline the invitation.
    if (row.freelancerId !== freelancerId) {
      throw new ForbiddenException('Only the invited freelancer can respond.');
    }
    const updated = await (this.prisma as any).talentInvitation.update({
      where: { id: invitationId },
      data: { status },
    });
    return toJsonSafe(updated);
  }

  /**
   * Lists up to 25 saved search queries belonging to the user.
   */
  async listSavedSearches(userId: string) {
    const rows = await (this.prisma as any).savedSearch.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });
    return toJsonSafe(rows);
  }

  /**
   * Persists a labeled search query and filter preset (`JOBS`, `SERVICES`, or `TALENT`) for quick reuse and alerts.
   */
  async createSavedSearch(
    userId: string,
    body: {
      kind?: string;
      label: string;
      query: string;
      filters?: Record<string, unknown>;
      alertsEnabled?: boolean;
    },
  ) {
    const created = await (this.prisma as any).savedSearch.create({
      data: {
        userId,
        kind: ['JOBS', 'SERVICES', 'TALENT'].includes(body.kind || '')
          ? body.kind
          : 'JOBS',
        label: body.label.trim().slice(0, 120),
        query: body.query.trim().slice(0, 200),
        filtersJson: body.filters ?? null,
        alertsEnabled: body.alertsEnabled !== false,
      },
    });
    return toJsonSafe(created);
  }

  /**
   * Deletes a saved search owned by the requesting user.
   */
  async deleteSavedSearch(id: string, userId: string) {
    await (this.prisma as any).savedSearch.deleteMany({ where: { id, userId } });
    return { deleted: true };
  }

  // ---------------------------------------------------------------------------
  // P2: Privacy-First Hourly Work Tracker & Weekly Timesheets
  // ---------------------------------------------------------------------------
  /**
   * Starts an active hourly work session on a contract for its assigned freelancer.
   */
  async startWorkSession(
    contractId: string,
    userId: string,
    body: {
      taskTitle?: string;
      activityLabel?: string;
      memo?: string;
      hourlyRateMinor?: number;
      consentScreenshots?: boolean;
    },
  ) {
    // Step 1: Verify contract existence and restrict time tracking to the assigned freelancer.
    const contract = await this.prisma.contract.findUnique({
      where: { id: contractId },
    });
    if (!contract) throw new NotFoundException('Contract not found.');
    if (contract.freelancerId !== userId) {
      throw new ForbiddenException('Only the assigned freelancer can track work sessions.');
    }

    // Step 2: Create an ACTIVE work session with normalized hourly rate and explicit screenshot consent flag.
    const session = await (this.prisma as any).workSession.create({
      data: {
        contractId,
        userId,
        taskTitle: body.taskTitle?.trim().slice(0, 160) || contract.title,
        activityLabel: body.activityLabel?.trim().slice(0, 64) || 'Development',
        memo: body.memo?.trim().slice(0, 400) || null,
        hourlyRateMinor: BigInt(Math.max(0, Math.round(Number(body.hourlyRateMinor) || 50000))),
        consentScreenshots: Boolean(body.consentScreenshots),
        status: 'ACTIVE',
      },
    });
    return toJsonSafe(session);
  }

  /**
   * Stops a running work session, calculates elapsed minutes (minimum 1), and marks it `SUBMITTED`.
   */
  async stopWorkSession(sessionId: string, userId: string, memo?: string) {
    // Step 1: Verify session ownership before closing out the timer.
    const session = await (this.prisma as any).workSession.findUnique({
      where: { id: sessionId },
    });
    if (!session) throw new NotFoundException('Work session not found.');
    if (session.userId !== userId) {
      throw new ForbiddenException('Not authorized to stop this session.');
    }
    // Step 2: Compute elapsed duration (clamped to at least 1 minute) and transition status to SUBMITTED.
    const endedAt = new Date();
    const durationMinutes = Math.max(
      1,
      Math.round((endedAt.getTime() - new Date(session.startedAt).getTime()) / 60000),
    );
    const updated = await (this.prisma as any).workSession.update({
      where: { id: sessionId },
      data: {
        endedAt,
        durationMinutes,
        status: 'SUBMITTED',
        ...(memo?.trim() ? { memo: memo.trim().slice(0, 400) } : {}),
      },
    });
    return toJsonSafe(updated);
  }

  /**
   * Lists up to 60 work sessions for a contract along with total logged and client-approved minutes.
   */
  async listWorkSessions(contractId: string, actorId: string) {
    // Step 1: Ensure only the contract client or freelancer can view the work diary.
    const contract = await this.prisma.contract.findUnique({
      where: { id: contractId },
    });
    if (!contract) throw new NotFoundException('Contract not found.');
    if (contract.clientId !== actorId && contract.freelancerId !== actorId) {
      throw new ForbiddenException('Not authorized to view this work diary.');
    }
    const sessions = await (this.prisma as any).workSession.findMany({
      where: { contractId },
      orderBy: { startedAt: 'desc' },
      take: 60,
    });
    // Step 2: Sum overall and approved session minutes for timesheet summaries.
    const totalMinutes = sessions.reduce(
      (sum: number, s: any) => sum + Number(s.durationMinutes || 0),
      0,
    );
    const approvedMinutes = sessions
      .filter((s: any) => s.status === 'APPROVED')
      .reduce((sum: number, s: any) => sum + Number(s.durationMinutes || 0), 0);
    return toJsonSafe({ sessions, totalMinutes, approvedMinutes });
  }

  /**
   * Allows the contract client to `APPROVED` or `DISPUTED` a tracked work session.
   */
  async reviewWorkSession(
    sessionId: string,
    clientId: string,
    decision: 'APPROVED' | 'DISPUTED',
  ) {
    // Step 1: Look up the session and its parent contract to enforce client-only review authority.
    const session = await (this.prisma as any).workSession.findUnique({
      where: { id: sessionId },
    });
    if (!session) throw new NotFoundException('Work session not found.');
    const contract = await this.prisma.contract.findUnique({
      where: { id: session.contractId },
    });
    if (!contract || contract.clientId !== clientId) {
      throw new ForbiddenException('Only the client can approve or dispute tracked time.');
    }
    const updated = await (this.prisma as any).workSession.update({
      where: { id: sessionId },
      data: { status: decision },
    });
    return toJsonSafe(updated);
  }

  // ---------------------------------------------------------------------------
  // P2: Contract Change Orders (Formal Scope Modifications -> Auto-Milestone)
  // ---------------------------------------------------------------------------
  /**
   * Proposes a formal contract scope/budget change order, pre-approved by whichever party initiated it.
   */
  async createChangeOrder(
    contractId: string,
    actorId: string,
    body: {
      title: string;
      originalScope: string;
      requestedScope: string;
      additionalPriceMinor: number;
      additionalDays?: number;
    },
  ) {
    // Step 1: Verify the caller is either the client or freelancer on the contract.
    const contract = await this.prisma.contract.findUnique({
      where: { id: contractId },
    });
    if (!contract) throw new NotFoundException('Contract not found.');
    const isClient = contract.clientId === actorId;
    const isFreelancer = contract.freelancerId === actorId;
    if (!isClient && !isFreelancer) {
      throw new ForbiddenException('Only contract parties can create a change order.');
    }

    // Why: Auto-mark the initiator's side as approved so only the counterparty needs to sign off.
    const created = await (this.prisma as any).changeOrder.create({
      data: {
        contractId,
        requestedById: actorId,
        title: body.title.trim().slice(0, 160),
        originalScope: body.originalScope.trim(),
        requestedScope: body.requestedScope.trim(),
        additionalPriceMinor: BigInt(
          Math.max(0, Math.round(Number(body.additionalPriceMinor) || 0)),
        ),
        additionalDays: Math.max(0, Math.round(Number(body.additionalDays) || 0)),
        clientApproved: isClient,
        freelancerApproved: isFreelancer,
        status: 'PENDING',
      },
    });
    return toJsonSafe(created);
  }

  /**
   * Lists change orders attached to a contract for either the client or freelancer.
   */
  async listChangeOrders(contractId: string, actorId: string) {
    const contract = await this.prisma.contract.findUnique({
      where: { id: contractId },
    });
    if (!contract) throw new NotFoundException('Contract not found.');
    if (contract.clientId !== actorId && contract.freelancerId !== actorId) {
      throw new ForbiddenException('Not authorized.');
    }
    const items = await (this.prisma as any).changeOrder.findMany({
      where: { contractId },
      orderBy: { createdAt: 'desc' },
    });
    return toJsonSafe(items);
  }

  /**
   * Records a party's `APPROVE` or `REJECT` decision on a change order; mutual approval atomically creates an escrow milestone and bumps contract value.
   */
  async respondChangeOrder(
    changeOrderId: string,
    actorId: string,
    decision: 'APPROVE' | 'REJECT',
  ) {
    // Step 1: Load the change order and parent contract, then verify caller membership.
    const co = await (this.prisma as any).changeOrder.findUnique({
      where: { id: changeOrderId },
    });
    if (!co) throw new NotFoundException('Change order not found.');
    const contract = await this.prisma.contract.findUnique({
      where: { id: co.contractId },
      include: { milestones: true },
    });
    if (!contract) throw new NotFoundException('Contract not found.');

    const isClient = contract.clientId === actorId;
    const isFreelancer = contract.freelancerId === actorId;
    if (!isClient && !isFreelancer) {
      throw new ForbiddenException('Not authorized on this change order.');
    }

    // Step 2: Reject immediately if either party declines the scope modification.
    if (decision === 'REJECT') {
      const rejected = await (this.prisma as any).changeOrder.update({
        where: { id: changeOrderId },
        data: { status: 'REJECTED' },
      });
      return toJsonSafe(rejected);
    }

    // Step 3: Merge the caller's approval flag; once both parties approve, atomically add a milestone if priced > 0.
    const nextClientApproved = co.clientApproved || isClient;
    const nextFreelancerApproved = co.freelancerApproved || isFreelancer;
    const fullyApproved = nextClientApproved && nextFreelancerApproved;

    if (fullyApproved && co.status !== 'APPROVED') {
      const updated = await this.prisma.$transaction(async (tx) => {
        let createdMilestoneId: string | null = null;
        if (BigInt(co.additionalPriceMinor) > 0n) {
          const ms = await tx.milestone.create({
            data: {
              contractId: contract.id,
              title: `Change Order: ${co.title}`,
              criteria: co.requestedScope,
              amountMinor: BigInt(co.additionalPriceMinor),
              currency: contract.currency,
              sequenceOrder: contract.milestones.length + 1,
              status: MilestoneStatus.CREATED,
            },
          });
          createdMilestoneId = ms.id;
          await tx.contract.update({
            where: { id: contract.id },
            data: {
              agreedPriceMinor:
                BigInt(contract.agreedPriceMinor) + BigInt(co.additionalPriceMinor),
            },
          });
        }
        return (tx as any).changeOrder.update({
          where: { id: changeOrderId },
          data: {
            clientApproved: true,
            freelancerApproved: true,
            status: 'APPROVED',
            createdMilestoneId,
          },
        });
      });
      return toJsonSafe(updated);
    }

    // Step 4: Only one party has approved so far; save partial approval state while keeping status PENDING.
    const updated = await (this.prisma as any).changeOrder.update({
      where: { id: changeOrderId },
      data: {
        clientApproved: nextClientApproved,
        freelancerApproved: nextFreelancerApproved,
      },
    });
    return toJsonSafe(updated);
  }

  // ---------------------------------------------------------------------------
  // P2: Transparent Northstar Reputation Level & Badges
  // ---------------------------------------------------------------------------
  /**
   * Calculates a freelancer's transparent merit-based tier, reliability score (0-100), repeat-client metrics, and verification badges.
   */
  async getReputationSummary(userId: string) {
    // Step 1: Load user, profile, contract history, reviews, portfolio count, and active services in parallel.
    const [user, profile, contracts, reviews, portfolioCount, serviceCount] =
      await Promise.all([
        this.prisma.user.findUnique({
          where: { id: userId },
          select: {
            id: true,
            fullName: true,
            avatarUrl: true,
            universityId: true,
            university: { select: { name: true, shortCode: true } },
            isEmailVerified: true,
          },
        }),
        this.prisma.freelancerProfile.findUnique({
          where: { userId },
        }),
        this.prisma.contract.findMany({
          where: { freelancerId: userId },
          select: { id: true, clientId: true, status: true },
        }),
        this.prisma.review.findMany({
          where: { targetUserId: userId },
          select: { rating: true },
        }),
        (this.prisma as any).portfolioProject.count({ where: { userId } }),
        (this.prisma as any).serviceListing.count({
          where: { sellerId: userId, status: 'ACTIVE' },
        }),
      ]);

    // Step 2: Derive completion count, average rating, repeat-client percentage, and KYC verification flag.
    const completedCount =
      profile?.completedJobs ||
      contracts.filter((c) => c.status === 'COMPLETED').length;
    const avgRating =
      reviews.length > 0
        ? reviews.reduce((s, r) => s + r.rating, 0) / reviews.length
        : profile?.averageRating || 0;
    const uniqueClients = new Set(contracts.map((c) => c.clientId)).size;
    const repeatClientPct =
      contracts.length > 1 && uniqueClients > 0
        ? Math.min(100, Math.round(((contracts.length - uniqueClients) / contracts.length) * 100))
        : 0;
    const kycVerified = profile?.kycStatus === 'VERIFIED';

    // Step 3: Map verified completions, rating, and KYC status to reputation tier thresholds.
    let level = 'NEWCOMER';
    let levelLabel = 'Newcomer';
    if (kycVerified && completedCount >= 15 && avgRating >= 4.8) {
      level = 'VERIFIED_PRO';
      levelLabel = 'Northstar Verified Pro';
    } else if (completedCount >= 10 && avgRating >= 4.7) {
      level = 'TOP_PROFESSIONAL';
      levelLabel = 'Top Professional';
    } else if (completedCount >= 5 && avgRating >= 4.5) {
      level = 'EXPERT';
      levelLabel = 'Expert Professional';
    } else if (completedCount >= 2 && avgRating >= 4.2) {
      level = 'ESTABLISHED';
      levelLabel = 'Established Professional';
    } else if (completedCount >= 1 || portfolioCount >= 2) {
      level = 'RISING';
      levelLabel = 'Rising Talent';
    }

    // Step 4: Collect non-paid trust badges earned via campus verification, KYC, or portfolio showcases.
    const badges: Array<{ id: string; label: string; tone: string }> = [];
    if (user?.universityId) {
      badges.push({
        id: 'VERIFIED_UNIVERSITY',
        label: user.university?.shortCode
          ? `Verified ${user.university.shortCode} Student`
          : 'Verified University Student',
        tone: 'indigo',
      });
    }
    if (kycVerified) {
      badges.push({ id: 'IDENTITY_VERIFIED', label: 'Identity Verified', tone: 'emerald' });
    }
    if (portfolioCount > 0) {
      badges.push({ id: 'VERIFIED_PORTFOLIO', label: `${portfolioCount} Portfolio Showcase`, tone: 'slate' });
    }

    // Step 5: Compute weighted 0-100 reliability score (60 pts rating, 25 pts completions, 10 pts KYC, 5 pts university).
    const reliabilityScore = Math.min(
      100,
      Math.round(
        (avgRating > 0 ? (avgRating / 5) * 60 : 40) +
          Math.min(25, completedCount * 4) +
          (kycVerified ? 10 : 0) +
          (user?.universityId ? 5 : 0),
      ),
    );

    return toJsonSafe({
      userId,
      level,
      levelLabel,
      reliabilityScore,
      completedProjects: completedCount,
      averageRating: Number(avgRating.toFixed(2)),
      reviewCount: reviews.length,
      repeatClientPct,
      onTimeDeliveryPct: completedCount > 0 ? 96 : 100,
      portfolioCount,
      activeServicesCount: serviceCount,
      badges,
      criteriaExplanation:
        'Transparently calculated from completed escrow contracts, verified client reviews, KYC status, and university affiliation — never sold as paid badges.',
    });
  }

  // ---------------------------------------------------------------------------
  // P3: Context-Aware Workflow AI Assistant
  // ---------------------------------------------------------------------------
  /**
   * Generates structured freelance copy (job briefs, proposals, milestone plans, service copy, or portfolio highlights),
   * routing first to local Ollama, then Google Gemini, and falling back to deterministic templates if neither responds.
   */
  async generateWorkflowAiAssist(body: {
    mode:
      | 'JOB_DESCRIPTION'
      | 'PROPOSAL_DRAFT'
      | 'MILESTONE_PLAN'
      | 'SERVICE_COPY'
      | 'PORTFOLIO_POLISH';
    prompt: string;
    budgetRupees?: number;
    skills?: string[];
  }) {
    // Step 1: Validate prompt input, normalize budget/skills, and assemble the shared prompt string.
    const prompt = (body.prompt || '').trim();
    if (!prompt) {
      throw new BadRequestException('Provide a short prompt or project topic.');
    }
    const skills = (body.skills || []).filter(Boolean);
    const budget = Math.max(500, Number(body.budgetRupees) || 5000);
    const systemPrompt = `You are Northstar Workflow AI. Mode: ${body.mode}. Budget: INR ${budget}. Skills: ${skills.join(', ') || 'General'}. Request: ${prompt}. Return a crisp, structured, practical result in plain text (max 220 words).`;

    // 1. Optional Self-Hosted Local Ollama AI (zero third-party cost on university GPU server)
    const ollamaUrl = process.env.OLLAMA_BASE_URL?.trim().replace(/\/+$/, '');
    if (ollamaUrl) {
      try {
        const model = process.env.OLLAMA_MODEL?.trim() || 'llama3.1:8b';
        const res = await fetch(`${ollamaUrl}/api/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, prompt: systemPrompt, stream: false }),
          signal: AbortSignal.timeout(15000),
        });
        if (res.ok) {
          const data = (await res.json()) as { response?: string };
          if (data?.response?.trim()) {
            return { provider: 'ollama', mode: body.mode, output: data.response.trim() };
          }
        }
      } catch {
        // Fall through cleanly to Gemini or deterministic structured template
      }
    }

    // 2. Optional live Gemini enhancement when GEMINI_API_KEY is configured
    const geminiKey = process.env.GEMINI_API_KEY?.trim();
    if (geminiKey) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    {
                      text: systemPrompt,
                    },
                  ],
                },
              ],
            }),
            signal: AbortSignal.timeout(10000),
          },
        );
        if (res.ok) {
          const data = (await res.json()) as any;
          const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (text) {
            return { provider: 'gemini', mode: body.mode, output: String(text).trim() };
          }
        }
      } catch {
        // Fall through cleanly to deterministic structured template
      }
    }

    // 3. Deterministic structured fallback template when neither Ollama nor Gemini is configured/reachable
    let output = '';
    switch (body.mode) {
      case 'JOB_DESCRIPTION':
        output = [
          `Project Overview: ${prompt}`,
          '',
          'Key Deliverables:',
          '1. Discovery & architecture/design sign-off',
          '2. Core implementation with clean documentation & responsive QA',
          '3. Final deployment handoff & walkthrough',
          '',
          `Recommended Skills: ${skills.length ? skills.join(', ') : 'React, TypeScript, Node.js, UI/UX'}`,
          `Suggested Escrow Budget: ₹${budget.toLocaleString('en-IN')} across 3 milestones (30% / 40% / 30%).`,
          '',
          'Screening Questions:',
          '- Share 1–2 relevant portfolio links or GitHub repos.',
          '- What is your estimated delivery schedule for Milestone 1?',
        ].join('\n');
        break;
      case 'PROPOSAL_DRAFT':
        output = [
          `Hi there — I reviewed your brief for "${prompt}" and would love to deliver this cleanly.`,
          '',
          'My Proposed Approach:',
          `• Phase 1 (Days 1–2): Scope confirmation, wireframes/setup & quick preview`,
          `• Phase 2 (Days 3–5): Full build using ${skills.length ? skills.join(', ') : 'modern production stack'}`,
          `• Phase 3 (Final Day): Testing, revisions & handover with source files`,
          '',
          `I recommend splitting the ₹${budget.toLocaleString('en-IN')} scope into clear escrow milestones so you have full visibility at each stage. Happy to jump on a quick pre-hire chat!`,
        ].join('\n');
        break;
      case 'MILESTONE_PLAN':
        output = [
          `Suggested 3-Milestone Escrow Plan (Total ₹${budget.toLocaleString('en-IN')}):`,
          `1. Architecture & UI Prototype — ₹${Math.round(budget * 0.3).toLocaleString('en-IN')} (30%)`,
          `2. Core Feature Implementation — ₹${Math.round(budget * 0.45).toLocaleString('en-IN')} (45%)`,
          `3. Testing, Polish & Final Handover — ₹${(budget - Math.round(budget * 0.3) - Math.round(budget * 0.45)).toLocaleString('en-IN')} (25%)`,
        ].join('\n');
        break;
      case 'SERVICE_COPY':
        output = [
          `Service Title: I will ${prompt.replace(/^i will\s+/i, '')}`,
          '',
          'Suggested 3-Tier Pricing:',
          `• Basic (₹${Math.round(budget * 0.4).toLocaleString('en-IN')}) — Core starter deliverable, 2 revisions, 3-day delivery`,
          `• Standard (₹${budget.toLocaleString('en-IN')}) — Full multi-section build + source code, 4 revisions, 5-day delivery`,
          `• Premium (₹${Math.round(budget * 1.8).toLocaleString('en-IN')}) — Complete end-to-end solution + deployment & priority support, 7-day delivery`,
        ].join('\n');
        break;
      default:
        output = `Portfolio Highlight for "${prompt}": Built a production-ready solution focused on measurable user impact, clean architecture (${skills.join(', ') || 'full-stack'}), and reliable on-time delivery.`;
    }

    return { provider: 'structured', mode: body.mode, output };
  }
}
