/**
 * @file contracts.service.ts
 * @description Manages freelance contracts, milestones, deliverables, Kanban tasks, time tracking, reviews, and disputes.
 * @architecture Service in the Freelance module (`campus-api/src/modules/freelance`); reads and writes PostgreSQL via `PrismaService` and converts BigInt currency fields with `toJsonSafe`.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ContractStatus,
  DeliverableStatus,
  DisputeStatus,
  JobStatus,
  MilestoneStatus,
  OrganizationMemberStatus,
  OrganizationRole,
  Prisma,
  ProposalStatus,
  TaskStatus,
} from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../../prisma.service.js';
import { toJsonSafe, toMinorBigInt } from '../../../common/utils/bigint-json.util.js';
import {
  AcceptProposalContractDto,
  CreateProjectTaskDto,
  LogTimeEntryDto,
  OpenDisputeDto,
  ReviewDeliverableDto,
  SubmitContractReviewDto,
  SubmitDeliverableDto,
  UpdateProjectTaskDto,
} from '../dto/contracts.dto.js';

/**
 * Orchestrates the post-hire contract lifecycle from proposal acceptance through milestone review,
 * project execution, client/freelancer reviews, and dispute freezing.
 */
@Injectable()
export class ContractsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Checks whether a user currently holds an ACTIVE membership in the given organization.
   */
  private async isOrgActiveMember(orgId: string | null, userId: string): Promise<boolean> {
    if (!orgId) return false;
    const member = await this.prisma.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId: orgId, userId } },
      select: { status: true },
    });
    return member !== null && member.status === OrganizationMemberStatus.ACTIVE;
  }

  /**
   * Checks whether a user is an ACTIVE OWNER or MANAGER of the given organization, granting agency management permissions.
   */
  private async isOrgManager(orgId: string | null, userId: string): Promise<boolean> {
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
   * Determines whether the actor can perform client-side actions (either the direct client or an active client-org manager).
   */
  private async isClientActor(
    contract: { clientId: string; clientOrganizationId?: string | null },
    actorId: string,
  ): Promise<boolean> {
    if (contract.clientId === actorId) return true;
    return this.isOrgManager(contract.clientOrganizationId ?? null, actorId);
  }

  /**
   * Determines whether the actor can perform freelancer-side actions (either the hired freelancer or an active agency member).
   */
  private async isFreelancerActor(
    contract: { freelancerId: string; freelancerOrganizationId?: string | null },
    actorId: string,
  ): Promise<boolean> {
    if (contract.freelancerId === actorId) return true;
    return this.isOrgActiveMember(contract.freelancerOrganizationId ?? null, actorId);
  }

  /**
   * Loads a contract with ordered milestones and verifies the caller is a direct party or active member of either organization.
   */
  private async requireContractParticipant(contractId: string, actorId: string) {
    const contract = await this.prisma.contract.findUnique({
      where: { id: contractId },
      include: {
        milestones: { orderBy: { sequenceOrder: 'asc' } },
      },
    });

    if (!contract) {
      throw new NotFoundException('Contract not found');
    }

    const isDirectParticipant =
      contract.clientId === actorId || contract.freelancerId === actorId;
    const isClientAgencyMember = await this.isOrgActiveMember(
      contract.clientOrganizationId ?? null,
      actorId,
    );
    const isFreelancerAgencyMember = await this.isOrgActiveMember(
      contract.freelancerOrganizationId ?? null,
      actorId,
    );

    // Why: Agency contracts allow active members of either the client or freelancer organization to access the workspace.
    if (!isDirectParticipant && !isClientAgencyMember && !isFreelancerAgencyMember) {
      throw new ForbiddenException('Access denied: you are not a party to this contract.');
    }

    return contract;
  }

  /**
   * Accepts an eligible job proposal and atomically provisions a Contract, Milestone schedule,
   * and dedicated private Chat Channel.
   */
  async acceptProposalToContract(
    proposalId: string,
    clientId: string,
    dto: AcceptProposalContractDto,
  ) {
    // Step 1: Load the proposal and its parent job, then verify client or client-org manager authorization.
    const proposal = await this.prisma.proposal.findUnique({
      where: { id: proposalId },
      include: {
        job: true,
      },
    });

    if (!proposal || !proposal.job) {
      throw new NotFoundException('Job proposal not found');
    }

    const isOrgMgr = await this.isOrgManager(proposal.job.organizationId, clientId);
    if (proposal.job.clientId !== clientId && !isOrgMgr) {
      throw new ForbiddenException('Only the hiring client can accept this proposal.');
    }

    // Step 2: Guard against accepting drafts, declined, or already-accepted proposals.
    const acceptableStatuses: ProposalStatus[] = [
      ProposalStatus.SUBMITTED,
      ProposalStatus.VIEWED,
      ProposalStatus.SHORTLISTED,
    ];
    if (!acceptableStatuses.includes(proposal.status)) {
      throw new BadRequestException(`Proposal cannot be accepted from state ${proposal.status}.`);
    }

    // Step 3: Normalize the milestone schedule from client DTO overrides, proposal milestones, or a single fallback milestone.
    // Why: Fall back from minor-unit BigInt to major-unit bidAmount * 100 for legacy proposal records.
    const agreedPriceMinor =
      proposal.bidAmountMinor ?? BigInt(Math.max(1, proposal.bidAmount) * 100);

    let milestoneInputs: Array<{
      title: string;
      criteria?: string;
      amountMinor: bigint;
      dueAt?: Date | null;
      sequenceOrder: number;
    }> = [];

    if (dto.milestones && dto.milestones.length > 0) {
      milestoneInputs = dto.milestones.map((m, idx) => ({
        title: m.title.trim(),
        criteria: m.criteria?.trim(),
        amountMinor: toMinorBigInt(m.amountMinor, `milestones[${idx}].amountMinor`),
        dueAt: m.dueAt ? new Date(m.dueAt) : null,
        sequenceOrder: idx + 1,
      }));
    } else if (Array.isArray(proposal.proposedMilestones) && proposal.proposedMilestones.length > 0) {
      milestoneInputs = (
        proposal.proposedMilestones as Array<{
          title?: unknown;
          criteria?: unknown;
          amountMinor?: unknown;
        }>
      ).map((m, idx) => {
        if (!m || typeof m !== 'object' || m.amountMinor === undefined) {
          throw new BadRequestException(`Invalid proposed milestone at index ${idx}.`);
        }
        // Why: Convert untrusted JSON milestone amounts into positive BigInt minor units before writing to the ledger.
        let parsedAmount: bigint;
        try {
          parsedAmount = toMinorBigInt(m.amountMinor as number | string | bigint, `proposedMilestones[${idx}].amountMinor`);
        } catch {
          throw new BadRequestException(`Invalid milestone amount at index ${idx}.`);
        }
        if (parsedAmount <= 0n) {
          throw new BadRequestException(`Milestone amount must be positive at index ${idx}.`);
        }
        return {
          title:
            typeof m.title === 'string' && m.title.trim().length > 0
              ? m.title.trim()
              : `Milestone ${idx + 1}`,
          criteria: typeof m.criteria === 'string' ? m.criteria.trim() : undefined,
          amountMinor: parsedAmount,
          dueAt: null,
          sequenceOrder: idx + 1,
        };
      });
    } else {
      milestoneInputs = [
        {
          title: `${proposal.job.title} — Primary Delivery`,
          criteria: 'Full agreed project scope verification.',
          amountMinor: agreedPriceMinor,
          dueAt: dto.deadline ? new Date(dto.deadline) : null,
          sequenceOrder: 1,
        },
      ];
    }

    const totalMilestoneMinor = milestoneInputs.reduce((sum, m) => sum + m.amountMinor, 0n);

    // Step 4: Atomically accept the proposal, move the job to IN_PROGRESS, provision a private chat channel, create the contract, and write an audit log.
    const createdContract = await this.prisma.$transaction(async (tx) => {
      await tx.proposal.update({
        where: { id: proposalId },
        data: { status: ProposalStatus.ACCEPTED },
      });

      await tx.job.update({
        where: { id: proposal.job!.id },
        data: { status: JobStatus.IN_PROGRESS },
      });

      const rawTitle = dto.title?.trim() || proposal.job!.title;
      const titleSlug =
        rawTitle
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 26) || 'project';
      const channelName = `contract-${titleSlug}-${crypto
        .randomBytes(2)
        .toString('hex')}`;

      // Why: Deduplicate channel membership if the client and freelancer IDs match in edge cases.
      const membersToCreate =
        proposal.job!.clientId === proposal.freelancerId
          ? [{ userId: proposal.job!.clientId, role: 'ADMIN' }]
          : [
              { userId: proposal.job!.clientId, role: 'ADMIN' },
              { userId: proposal.freelancerId, role: 'MEMBER' },
            ];

      const channel = await tx.channel.create({
        data: {
          name: channelName,
          description: `Private contract chat: ${rawTitle}`,
          topic: 'Contract Workspace',
          isDirect: false,
          createdById: proposal.job!.clientId,
          members: { create: membersToCreate },
        },
      });

      const contract = await tx.contract.create({
        data: {
          jobId: proposal.job!.id,
          proposalId: proposal.id,
          clientId: proposal.job!.clientId,
          freelancerId: proposal.freelancerId,
          clientOrganizationId: proposal.job!.organizationId ?? null,
          freelancerOrganizationId: proposal.organizationId ?? null,
          chatChannelId: channel.id,
          title: dto.title?.trim() || proposal.job!.title,
          terms: dto.terms?.trim() || null,
          contractType: proposal.job!.contractType,
          // Why: Contract price mirrors the milestone sum so escrow funding stays balanced; 1000 bps = 10% platform commission.
          agreedPriceMinor: totalMilestoneMinor > 0n ? totalMilestoneMinor : agreedPriceMinor,
          commissionBps: 1000,
          currency: proposal.job!.currency,
          deadline: dto.deadline ? new Date(dto.deadline) : null,
          milestones: {
            create: milestoneInputs.map((m) => ({
              title: m.title,
              criteria: m.criteria || null,
              amountMinor: m.amountMinor,
              currency: proposal.job!.currency,
              dueAt: m.dueAt ?? null,
              sequenceOrder: m.sequenceOrder,
              status: MilestoneStatus.CREATED,
            })),
          },
        },
        include: {
          milestones: { orderBy: { sequenceOrder: 'asc' } },
          client: { select: { id: true, fullName: true, avatarUrl: true, username: true } },
          freelancer: { select: { id: true, fullName: true, avatarUrl: true, username: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          actorId: clientId,
          action: 'CONTRACT_CREATED',
          targetType: 'Contract',
          targetId: contract.id,
          metadata: {
            proposalId,
            jobId: proposal.job!.id,
            agreedPriceMinor: contract.agreedPriceMinor.toString(),
          },
        },
      });

      return contract;
    });

    return toJsonSafe(createdContract);
  }

  /**
   * Lists contracts where the signed-in user is client, freelancer, or active agency member.
   */
  async listMyContracts(userId: string) {
    const contracts = await this.prisma.contract.findMany({
      where: {
        OR: [
          { clientId: userId },
          { freelancerId: userId },
          {
            clientOrganization: {
              members: {
                some: { userId, status: OrganizationMemberStatus.ACTIVE },
              },
            },
          },
          {
            freelancerOrganization: {
              members: {
                some: { userId, status: OrganizationMemberStatus.ACTIVE },
              },
            },
          },
        ],
      },
      orderBy: { updatedAt: 'desc' },
      include: {
        milestones: {
          orderBy: { sequenceOrder: 'asc' },
          include: { deliverables: { orderBy: { createdAt: 'desc' } } },
        },
        client: { select: { id: true, fullName: true, username: true, avatarUrl: true } },
        freelancer: { select: { id: true, fullName: true, username: true, avatarUrl: true } },
        clientOrganization: { select: { id: true, name: true, slug: true } },
        freelancerOrganization: { select: { id: true, name: true, slug: true } },
        disputes: { where: { status: { in: [DisputeStatus.OPEN, DisputeStatus.UNDER_REVIEW] } } },
        reviews: {
          orderBy: { createdAt: 'desc' },
          include: {
            author: { select: { id: true, fullName: true, avatarUrl: true } },
          },
        },
      },
    });

    // Why: Expose a single convenience `organization` field, preferring the freelancer agency over the client organization when present.
    return toJsonSafe(
      contracts.map((c) => ({
        ...c,
        organization: c.freelancerOrganization ?? c.clientOrganization ?? null,
      })),
    );
  }

  /**
   * Returns complete contract workspace (milestones, deliverables, Kanban tasks, time logs, disputes).
   */
  async getContractDetail(contractId: string, actorId: string) {
    // Step 1: Verify contract participation before loading full workspace relations.
    await this.requireContractParticipant(contractId, actorId);

    // Step 2: Load milestones, deliverables, Kanban tasks, time logs, disputes, and reviews in one query.
    const contract = await this.prisma.contract.findUnique({
      where: { id: contractId },
      include: {
        milestones: {
          orderBy: { sequenceOrder: 'asc' },
          include: { deliverables: { orderBy: { createdAt: 'desc' } } },
        },
        tasks: {
          orderBy: { createdAt: 'asc' },
          include: {
            assignee: { select: { id: true, fullName: true, avatarUrl: true } },
          },
        },
        timeEntries: {
          orderBy: { startedAt: 'desc' },
          include: {
            user: { select: { id: true, fullName: true, avatarUrl: true } },
          },
        },
        disputes: { orderBy: { createdAt: 'desc' } },
        reviews: {
          include: {
            author: { select: { id: true, fullName: true, avatarUrl: true } },
          },
        },
        client: { select: { id: true, fullName: true, username: true, avatarUrl: true } },
        freelancer: { select: { id: true, fullName: true, username: true, avatarUrl: true } },
        clientOrganization: { select: { id: true, name: true, slug: true } },
        freelancerOrganization: { select: { id: true, name: true, slug: true } },
      },
    });

    return toJsonSafe(
      contract
        ? {
            ...contract,
            organization: contract.freelancerOrganization ?? contract.clientOrganization ?? null,
          }
        : null,
    );
  }

  /**
   * Moves a FUNDED or REVISION_REQUESTED milestone into active IN_PROGRESS execution.
   * Never permits direct jumps to FUNDED or SETTLED.
   */
  async startMilestoneWork(milestoneId: string, actorId: string) {
    const milestone = await this.prisma.milestone.findUnique({
      where: { id: milestoneId },
      include: { contract: true },
    });

    if (!milestone) {
      throw new NotFoundException('Milestone not found');
    }

    // Step 1: Ensure the contract is ACTIVE, the caller is on the freelancer side, and the milestone is in a workable state.
    if (milestone.contract.status && milestone.contract.status !== ContractStatus.ACTIVE) {
      throw new BadRequestException(
        `Contract is ${milestone.contract.status}; active contract status is required to start milestone work.`,
      );
    }

    const allowedFreelancer = await this.isFreelancerActor(milestone.contract, actorId);
    if (!allowedFreelancer) {
      throw new ForbiddenException('Only the assigned freelancer or agency team can start milestone work.');
    }

    if (
      milestone.status !== MilestoneStatus.FUNDED &&
      milestone.status !== MilestoneStatus.REVISION_REQUESTED
    ) {
      throw new BadRequestException(
        `Milestone must be FUNDED or REVISION_REQUESTED to start work (current: ${milestone.status}).`,
      );
    }

    const updated = await this.prisma.milestone.update({
      where: { id: milestoneId },
      data: { status: MilestoneStatus.IN_PROGRESS },
    });

    return toJsonSafe(updated);
  }

  /**
   * Freelancer deliverable submission; blocked unless milestone is FUNDED, IN_PROGRESS, or REVISION_REQUESTED.
   */
  async submitDeliverable(milestoneId: string, actorId: string, dto: SubmitDeliverableDto) {
    const milestone = await this.prisma.milestone.findUnique({
      where: { id: milestoneId },
      include: { contract: true },
    });

    if (!milestone) {
      throw new NotFoundException('Milestone not found');
    }

    // Step 1: Validate active contract status, freelancer authorization, and submittable milestone state.
    if (milestone.contract.status && milestone.contract.status !== ContractStatus.ACTIVE) {
      throw new BadRequestException(
        `Contract is ${milestone.contract.status}; deliverables cannot be submitted while frozen or closed.`,
      );
    }

    const allowedFreelancer = await this.isFreelancerActor(milestone.contract, actorId);
    if (!allowedFreelancer) {
      throw new ForbiddenException('Only the assigned freelancer or agency team can submit deliverables.');
    }

    const submittableStates: MilestoneStatus[] = [
      MilestoneStatus.FUNDED,
      MilestoneStatus.IN_PROGRESS,
      MilestoneStatus.REVISION_REQUESTED,
    ];
    if (!submittableStates.includes(milestone.status)) {
      throw new BadRequestException(
        `Deliverables cannot be submitted while milestone is ${milestone.status}. Fund milestone first.`,
      );
    }

    // Step 2: Atomically record the deliverable and set a 7-day auto-approval window on the milestone.
    const result = await this.prisma.$transaction(async (tx) => {
      const deliverable = await tx.deliverable.create({
        data: {
          milestoneId,
          submittedById: actorId,
          notes: dto.notes.trim(),
          ...(dto.fileRefs !== undefined
            ? { fileRefs: dto.fileRefs as Prisma.InputJsonValue }
            : {}),
          status: DeliverableStatus.SUBMITTED,
        },
      });

      const now = new Date();
      const autoApproveAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
      const updatedMilestone = await tx.milestone.update({
        where: { id: milestoneId },
        data: {
          status: MilestoneStatus.SUBMITTED,
          submittedAt: now,
          autoApproveAt,
        },
      });

      return {
        deliverable,
        milestoneStatus: updatedMilestone.status,
      };
    });

    return toJsonSafe(result);
  }

  /**
   * Client reviews a submitted deliverable and approves (ready for Finance payout release)
   * or requests revisions.
   */
  async reviewMilestoneDeliverable(
    milestoneId: string,
    actorId: string,
    dto: ReviewDeliverableDto,
  ) {
    const milestone = await this.prisma.milestone.findUnique({
      where: { id: milestoneId },
      include: { contract: true },
    });

    if (!milestone) {
      throw new NotFoundException('Milestone not found');
    }

    // Step 1: Verify the contract is ACTIVE, the caller is an authorized client actor, and the milestone awaits review.
    if (milestone.contract.status && milestone.contract.status !== ContractStatus.ACTIVE) {
      throw new BadRequestException(
        `Contract is ${milestone.contract.status}; deliverables cannot be reviewed while frozen or closed.`,
      );
    }

    const allowedClient = await this.isClientActor(milestone.contract, actorId);
    if (!allowedClient) {
      throw new ForbiddenException('Only the hiring client can approve or request milestone revisions.');
    }

    if (
      milestone.status !== MilestoneStatus.SUBMITTED &&
      milestone.status !== MilestoneStatus.UNDER_REVIEW
    ) {
      throw new BadRequestException(
        `Milestone is ${milestone.status}; review requires SUBMITTED or UNDER_REVIEW state.`,
      );
    }

    // Step 2: Atomically update the targeted deliverable (if provided) and transition the milestone status.
    const result = await this.prisma.$transaction(async (tx) => {
      if (dto.deliverableId) {
        const existingDeliverable = await tx.deliverable.findUnique({
          where: { id: dto.deliverableId },
          select: { id: true, milestoneId: true },
        });
        if (!existingDeliverable || existingDeliverable.milestoneId !== milestoneId) {
          throw new BadRequestException('Deliverable does not belong to this milestone.');
        }

        await tx.deliverable.update({
          where: { id: dto.deliverableId },
          data: {
            status:
              dto.decision === 'APPROVE'
                ? DeliverableStatus.ACCEPTED
                : DeliverableStatus.REVISION_REQUESTED,
            reviewFeedback: dto.feedback?.trim() || null,
          },
        });
      }

      const nextStatus =
        dto.decision === 'APPROVE'
          ? MilestoneStatus.APPROVED
          : MilestoneStatus.REVISION_REQUESTED;

      return tx.milestone.update({
        where: { id: milestoneId },
        data: {
          status: nextStatus,
          // Why: Increment revisionCount on REQUEST_REVISION so milestone revision history is tracked.
          ...(dto.decision === 'REQUEST_REVISION'
            ? { revisionCount: { increment: 1 } }
            : {}),
        },
      });
    });

    return toJsonSafe(result);
  }

  /**
   * Creates a Kanban task on a contract workspace after verifying the caller is a participant.
   */
  async createTask(contractId: string, actorId: string, dto: CreateProjectTaskDto) {
    await this.requireContractParticipant(contractId, actorId);
    const task = await this.prisma.projectTask.create({
      data: {
        contractId,
        title: dto.title.trim(),
        description: dto.description?.trim() || null,
        assigneeId: dto.assigneeId ?? null,
        priority: dto.priority ?? 'MEDIUM',
        status: TaskStatus.TODO,
        dueAt: dto.dueAt ? new Date(dto.dueAt) : null,
      },
    });
    return toJsonSafe(task);
  }

  /**
   * Updates status, priority, or assignee for an existing Kanban task scoped to the contract.
   */
  async updateTask(
    contractId: string,
    taskId: string,
    actorId: string,
    dto: UpdateProjectTaskDto,
  ) {
    await this.requireContractParticipant(contractId, actorId);
    const task = await this.prisma.projectTask.findUnique({ where: { id: taskId } });
    if (!task || task.contractId !== contractId) {
      throw new NotFoundException('Project task not found');
    }

    const updated = await this.prisma.projectTask.update({
      where: { id: taskId },
      data: {
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
        ...(dto.assigneeId !== undefined ? { assigneeId: dto.assigneeId } : {}),
      },
    });
    return toJsonSafe(updated);
  }

  /**
   * Records a work-time entry on the contract; restricted to the freelancer or active agency members.
   */
  async logTimeEntry(contractId: string, actorId: string, dto: LogTimeEntryDto) {
    const contract = await this.requireContractParticipant(contractId, actorId);
    const allowedFreelancer = await this.isFreelancerActor(contract, actorId);
    if (!allowedFreelancer) {
      throw new ForbiddenException('Only the contracted freelancer or agency member can log work time.');
    }

    // Step 1: Enforce chronological bounds so endedAt never precedes startedAt.
    const startedAt = new Date(dto.startedAt);
    const endedAt = dto.endedAt ? new Date(dto.endedAt) : null;
    if (endedAt && endedAt < startedAt) {
      throw new BadRequestException('endedAt cannot precede startedAt.');
    }

    const entry = await this.prisma.timeEntry.create({
      data: {
        contractId,
        userId: actorId,
        startedAt,
        endedAt,
        durationMinutes: dto.durationMinutes,
        isBillable: dto.isBillable ?? true,
        note: dto.note?.trim() || null,
      },
    });

    return toJsonSafe(entry);
  }

  /**
   * Allows verified contract parties to leave a single review once at least one milestone
   * has been approved/settled or the contract completed.
   */
  async submitReview(contractId: string, actorId: string, dto: SubmitContractReviewDto) {
    const contract = await this.requireContractParticipant(contractId, actorId);

    // Step 1: Require at least one approved/settled milestone (or completed contract) and block duplicate reviews per author.
    const hasVerifiedCompletion =
      contract.status === ContractStatus.COMPLETED ||
      contract.milestones.some(
        (m) => m.status === MilestoneStatus.APPROVED || m.status === MilestoneStatus.SETTLED,
      );

    if (!hasVerifiedCompletion) {
      throw new BadRequestException(
        'Reviews require at least one approved/settled milestone or a completed contract.',
      );
    }

    const existing = await this.prisma.review.findUnique({
      where: { contractId_authorId: { contractId, authorId: actorId } },
    });
    if (existing) {
      throw new ConflictException('You have already submitted a review for this contract.');
    }

    const targetUserId =
      contract.clientId === actorId ? contract.freelancerId : contract.clientId;

    // Step 2: Persist the review and recalculate non-moderated average ratings on the target profile.
    const review = await this.prisma.$transaction(async (tx) => {
      const created = await tx.review.create({
        data: {
          contractId,
          authorId: actorId,
          targetUserId,
          rating: dto.rating,
          comment: dto.comment.trim(),
        },
      });

      const stats = await tx.review.aggregate({
        where: { targetUserId, isModerated: false },
        _avg: { rating: true },
      });
      const avg = stats._avg.rating ?? dto.rating;

      if (targetUserId === contract.freelancerId) {
        await tx.freelancerProfile.updateMany({
          where: { userId: targetUserId },
          data: { averageRating: avg },
        });
        // Why: Service-catalog orders link to a Contract; keep the parent service listing's rating synchronized across its order contracts.
        const linkedOrder = await (tx as any).serviceOrder?.findFirst?.({
          where: { contractId },
          select: { serviceId: true },
        });
        if (linkedOrder?.serviceId) {
          const serviceOrders = await (tx as any).serviceOrder.findMany({
            where: { serviceId: linkedOrder.serviceId, contractId: { not: null } },
            select: { contractId: true },
          });
          const orderContractIds = serviceOrders
            .map((o: { contractId?: string | null }) => o.contractId)
            .filter((id: unknown): id is string => typeof id === 'string');
          const svcReviews = orderContractIds.length
            ? await tx.review.aggregate({
                where: {
                  contractId: { in: orderContractIds },
                  targetUserId,
                  isModerated: false,
                },
                _avg: { rating: true },
              })
            : { _avg: { rating: dto.rating } };
          await (tx as any).serviceListing?.update?.({
            where: { id: linkedOrder.serviceId },
            data: { ratingAvg: svcReviews._avg.rating ?? avg },
          });
        }
      } else {
        await tx.clientProfile.updateMany({
          where: { userId: targetUserId },
          data: { averageRating: avg },
        });
      }

      return created;
    });

    return toJsonSafe(review);
  }

  /**
   * Opens a formal dispute on a contract or milestone and freezes active progression.
   */
  async openDispute(contractId: string, actorId: string, dto: OpenDisputeDto) {
    const contract = await this.requireContractParticipant(contractId, actorId);

    // Step 1: Block disputes on finalized contracts or already-settled/refunded milestones.
    if (
      contract.status === ContractStatus.COMPLETED ||
      contract.status === ContractStatus.CANCELLED
    ) {
      throw new BadRequestException(
        `Cannot open a dispute on a ${contract.status} contract.`,
      );
    }

    if (dto.milestoneId) {
      const targetMilestone = await this.prisma.milestone.findUnique({
        where: { id: dto.milestoneId },
        select: { id: true, contractId: true, status: true },
      });
      if (!targetMilestone || targetMilestone.contractId !== contractId) {
        throw new BadRequestException('Milestone does not belong to this contract.');
      }
      if (
        targetMilestone.status === MilestoneStatus.SETTLED ||
        targetMilestone.status === MilestoneStatus.REFUNDED ||
        targetMilestone.status === MilestoneStatus.CANCELLED ||
        targetMilestone.status === MilestoneStatus.SETTLEMENT_PENDING
      ) {
        throw new BadRequestException(
          `Cannot dispute milestone in ${targetMilestone.status} state.`,
        );
      }
    }

    // Step 2: Atomically open the dispute, freeze the contract (and optional milestone) to DISPUTED, and record an audit log.
    const dispute = await this.prisma.$transaction(async (tx) => {
      const created = await tx.dispute.create({
        data: {
          contractId,
          milestoneId: dto.milestoneId ?? null,
          openedById: actorId,
          reason: dto.reason.trim(),
          evidenceNotes: dto.evidenceNotes.trim(),
          ...(dto.evidenceFiles !== undefined
            ? { evidenceFiles: dto.evidenceFiles as Prisma.InputJsonValue }
            : {}),
          status: DisputeStatus.OPEN,
        },
      });

      await tx.contract.update({
        where: { id: contract.id },
        data: { status: ContractStatus.DISPUTED },
      });

      if (dto.milestoneId) {
        await tx.milestone.update({
          where: { id: dto.milestoneId },
          data: { status: MilestoneStatus.DISPUTED },
        });
      }

      await tx.auditLog.create({
        data: {
          actorId,
          action: 'DISPUTE_OPENED',
          targetType: 'Dispute',
          targetId: created.id,
          metadata: { contractId, milestoneId: dto.milestoneId ?? null },
        },
      });

      return created;
    });

    return toJsonSafe(dispute);
  }
}
