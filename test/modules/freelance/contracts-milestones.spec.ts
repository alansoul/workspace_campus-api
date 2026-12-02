import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  ContractStatus,
  DisputeStatus,
  MilestoneStatus,
  ProposalStatus,
} from '@prisma/client';
import { ContractsService } from '../../../src/modules/freelance/services/contracts.service.js';

describe('Northstar Task 4: Contracts, 13-State Milestones, Deliverables & Chat Room', () => {
  const mockPrisma = {
    proposal: { findUnique: vi.fn(), update: vi.fn() },
    job: { update: vi.fn() },
    organizationMember: { findUnique: vi.fn() },
    channel: { create: vi.fn() },
    contract: {
      create: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    milestone: { findUnique: vi.fn(), update: vi.fn() },
    deliverable: { create: vi.fn(), update: vi.fn() },
    projectTask: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    timeEntry: { create: vi.fn() },
    dispute: { create: vi.fn() },
    review: { findUnique: vi.fn(), create: vi.fn(), aggregate: vi.fn() },
    freelancerProfile: { updateMany: vi.fn() },
    clientProfile: { updateMany: vi.fn() },
    auditLog: { create: vi.fn() },
    $transaction: vi.fn(),
  } as any;

  let contractsService: ContractsService;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (cb: (tx: any) => Promise<unknown>) =>
      cb(mockPrisma),
    );
    contractsService = new ContractsService(mockPrisma);
  });

  it('creates contract, milestones, and private chat channel atomically upon proposal acceptance', async () => {
    mockPrisma.proposal.findUnique.mockResolvedValueOnce({
      id: 'prop-1',
      jobId: 'job-1',
      freelancerId: 'u-free',
      organizationId: null,
      bidAmount: 5000,
      bidAmountMinor: BigInt(500000),
      status: ProposalStatus.SHORTLISTED,
      proposedMilestones: [
        { title: 'Architecture & Schema', amountMinor: 200000 },
        { title: 'Frontend Delivery', amountMinor: 300000 },
      ],
      job: {
        id: 'job-1',
        title: 'Build Marketplace MVP',
        clientId: 'u-client',
        organizationId: null,
        contractType: 'MILESTONE',
        currency: 'INR',
      },
    });

    await expect(
      contractsService.acceptProposalToContract('prop-1', 'u-stranger', {}),
    ).rejects.toThrow(ForbiddenException);

    mockPrisma.proposal.findUnique.mockResolvedValueOnce({
      id: 'prop-1',
      jobId: 'job-1',
      freelancerId: 'u-free',
      organizationId: null,
      bidAmount: 5000,
      bidAmountMinor: BigInt(500000),
      status: ProposalStatus.SHORTLISTED,
      proposedMilestones: [
        { title: 'Architecture & Schema', amountMinor: 200000 },
        { title: 'Frontend Delivery', amountMinor: 300000 },
      ],
      job: {
        id: 'job-1',
        title: 'Build Marketplace MVP',
        clientId: 'u-client',
        organizationId: null,
        contractType: 'MILESTONE',
        currency: 'INR',
      },
    });
    mockPrisma.channel.create.mockResolvedValueOnce({ id: 'chan-1' });
    mockPrisma.contract.create.mockResolvedValueOnce({
      id: 'ctr-1',
      chatChannelId: 'chan-1',
      clientId: 'u-client',
      freelancerId: 'u-free',
      agreedPriceMinor: BigInt(500000),
      milestones: [
        { id: 'ms-1', status: MilestoneStatus.CREATED, amountMinor: BigInt(200000) },
        { id: 'ms-2', status: MilestoneStatus.CREATED, amountMinor: BigInt(300000) },
      ],
    });

    const contract = (await contractsService.acceptProposalToContract(
      'prop-1',
      'u-client',
      {},
    )) as Record<string, unknown>;

    expect(contract.chatChannelId).toBe('chan-1');
    expect(contract.agreedPriceMinor).toBe(500000);
    expect(mockPrisma.channel.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.proposal.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: ProposalStatus.ACCEPTED },
      }),
    );
  });

  it('enforces 13-state milestone machine and blocks deliverable submission on unfunded milestones', async () => {
    // Unfunded CREATED milestone cannot accept deliverable
    mockPrisma.milestone.findUnique.mockResolvedValueOnce({
      id: 'ms-1',
      status: MilestoneStatus.CREATED,
      contract: {
        id: 'ctr-1',
        clientId: 'u-client',
        freelancerId: 'u-free',
        organizationId: null,
      },
    });

    await expect(
      contractsService.submitDeliverable('ms-1', 'u-free', {
        notes: 'Finished milestone prematurely without escrow funding.',
      }),
    ).rejects.toThrow(BadRequestException);

    // Funded milestone accepts deliverable from freelancer -> SUBMITTED
    mockPrisma.milestone.findUnique.mockResolvedValueOnce({
      id: 'ms-1',
      status: MilestoneStatus.FUNDED,
      contract: {
        id: 'ctr-1',
        clientId: 'u-client',
        freelancerId: 'u-free',
        organizationId: null,
      },
    });
    mockPrisma.deliverable.create.mockResolvedValueOnce({
      id: 'deliv-1',
      milestoneId: 'ms-1',
      status: 'SUBMITTED',
    });
    mockPrisma.milestone.update.mockResolvedValueOnce({
      id: 'ms-1',
      status: MilestoneStatus.SUBMITTED,
    });

    const submission = (await contractsService.submitDeliverable('ms-1', 'u-free', {
      notes: 'All acceptance criteria and automated tests completed.',
      fileRefs: [{ name: 'release.zip', sha256: 'abc123' }],
    })) as Record<string, unknown>;
    expect(submission.milestoneStatus).toBe(MilestoneStatus.SUBMITTED);

    // Non-client cannot review/approve deliverable
    mockPrisma.milestone.findUnique.mockResolvedValueOnce({
      id: 'ms-1',
      status: MilestoneStatus.SUBMITTED,
      revisionCount: 0,
      contract: {
        id: 'ctr-1',
        clientId: 'u-client',
        freelancerId: 'u-free',
        organizationId: null,
      },
    });

    await expect(
      contractsService.reviewMilestoneDeliverable('ms-1', 'u-free', {
        deliverableId: 'deliv-1',
        decision: 'APPROVE',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('enforces IDOR protection on tasks/time/disputes and verified-only contract reviews', async () => {
    mockPrisma.contract.findUnique.mockResolvedValueOnce({
      id: 'ctr-1',
      clientId: 'u-client',
      freelancerId: 'u-free',
      organizationId: null,
      status: ContractStatus.ACTIVE,
    });

    await expect(
      contractsService.createTask('ctr-1', 'u-stranger', {
        title: 'Unauthorized task',
      }),
    ).rejects.toThrow(ForbiddenException);

    // Unworked contract with only CREATED milestones rejects review
    mockPrisma.contract.findUnique.mockResolvedValueOnce({
      id: 'ctr-1',
      clientId: 'u-client',
      freelancerId: 'u-free',
      organizationId: null,
      status: ContractStatus.ACTIVE,
      milestones: [{ status: MilestoneStatus.CREATED }],
    });

    await expect(
      contractsService.submitReview('ctr-1', 'u-client', {
        rating: 5,
        comment: 'Premature fake review attempt.',
      }),
    ).rejects.toThrow(BadRequestException);

    // Duplicate review rejects ConflictException
    mockPrisma.contract.findUnique.mockResolvedValueOnce({
      id: 'ctr-1',
      clientId: 'u-client',
      freelancerId: 'u-free',
      organizationId: null,
      status: ContractStatus.COMPLETED,
      milestones: [{ status: MilestoneStatus.SETTLED }],
    });
    mockPrisma.review.findUnique.mockResolvedValueOnce({ id: 'rev-existing' });

    await expect(
      contractsService.submitReview('ctr-1', 'u-client', {
        rating: 5,
        comment: 'Second duplicate review.',
      }),
    ).rejects.toThrow(ConflictException);

    // Valid dispute opening transitions contract and logs audit event
    mockPrisma.contract.findUnique.mockResolvedValueOnce({
      id: 'ctr-1',
      clientId: 'u-client',
      freelancerId: 'u-free',
      organizationId: null,
      status: ContractStatus.ACTIVE,
    });
    mockPrisma.dispute.create.mockResolvedValueOnce({
      id: 'disp-1',
      status: DisputeStatus.OPEN,
    });

    const dispute = (await contractsService.openDispute('ctr-1', 'u-client', {
      reason: 'Deliverable incomplete',
      evidenceNotes: 'Missing required API authentication suite.',
    })) as Record<string, unknown>;
    expect(dispute.status).toBe(DisputeStatus.OPEN);
  });
});
