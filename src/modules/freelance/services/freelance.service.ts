/**
 * @file freelance.service.ts
 * @description Handles campus-scoped freelance gigs, proposals, and single-escrow transactions within a university workspace.
 * @architecture Service in the Freelance module (`campus-api/src/modules/freelance`); reads and writes `Gig`, `Proposal`, and `EscrowTransaction` records via `PrismaService`.
 */

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../../prisma.service.js';
import { CacheService } from '../../../common/cache/cache.service.js';
import { CreateGigDto, CreateProposalDto } from '../dto/freelance.dto.js';

/**
 * Manages campus-scoped gig listings, freelancer proposals, and atomic escrow creation and release flows.
 */
@Injectable()
export class FreelanceService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly cache?: CacheService,
  ) {}

  /**
   * Lists OPEN and IN_PROGRESS gigs inside a university workspace along with proposals and escrow status.
   */
  async getGigs(universityId: string) {
    const loadGigs = () =>
      this.prisma.gig.findMany({
        where: { universityId, status: { in: ['OPEN', 'IN_PROGRESS'] } },
        include: {
          client: { select: { fullName: true } },
          proposals: {
            include: { freelancer: { select: { id: true, fullName: true } } },
            orderBy: { createdAt: 'desc' },
          },
          escrow: true,
        },
        orderBy: { createdAt: 'desc' },
      });
    if (typeof this.cache?.getOrSetVersioned === 'function' && universityId) {
      return this.cache.getOrSetVersioned(
        `gig:ver:${universityId}`,
        `gig:list:${universityId}`,
        30,
        loadGigs,
      );
    }
    return loadGigs();
  }

  /**
   * Publishes a new gig inside the specified university workspace on behalf of a client.
   */
  async createGig(universityId: string, clientId: string, dto: CreateGigDto) {
    const created = await this.prisma.gig.create({
      data: {
        title: dto.title,
        description: dto.description,
        budget: dto.budget,
        category: dto.category,
        clientId,
        universityId,
      },
      include: { client: { select: { fullName: true } }, proposals: true },
    });
    await Promise.all([
      this.cache?.bumpVersion?.(`gig:ver:${universityId}`) ?? Promise.resolve(),
      this.cache?.del?.(`univ:admin:overview:${universityId}`) ?? Promise.resolve(),
    ]);
    return created;
  }

  /**
   * Submits a freelancer proposal on a campus gig after verifying workspace membership and preventing self-bidding.
   */
  async submitProposal(
    gigId: string,
    universityId: string,
    freelancerId: string,
    dto: CreateProposalDto,
  ) {
    // Step 1: Verify the gig exists within the caller's university and block self-bidding.
    const gig = await this.prisma.gig.findFirst({
      where: { id: gigId, universityId },
    });
    if (!gig) {
      throw new NotFoundException('Gig not found in your university workspace.');
    }
    if (gig.clientId === freelancerId) {
      throw new BadRequestException('Cannot submit a proposal to your own gig.');
    }
    const created = await this.prisma.proposal.create({
      data: {
        gigId,
        freelancerId,
        bidAmount: dto.bidAmount,
        coverLetter: dto.coverLetter.trim(),
        deliveryDays: dto.deliveryDays,
      },
      include: { freelancer: { select: { id: true, fullName: true } } },
    });
    await this.cache?.bumpVersion?.(`gig:ver:${universityId}`);
    return created;
  }

  /**
   * Accepts a proposal for a gig and atomically marks the gig IN_PROGRESS while locking funds into escrow.
   */
  async acceptProposal(
    gigId: string,
    proposalId: string,
    universityId: string,
    userId: string,
  ) {
    // Step 1: Verify gig existence, client ownership, absence of an existing escrow record, and proposal membership.
    const gig = await this.prisma.gig.findFirst({
      where: { id: gigId, universityId },
      include: { escrow: true },
    });
    if (!gig) {
      throw new NotFoundException('Gig not found in your university workspace.');
    }
    if (gig.clientId !== userId) {
      throw new ForbiddenException('Only the gig owner can accept a proposal and lock escrow.');
    }
    if (gig.escrow) {
      throw new BadRequestException('Escrow contract already active for this gig.');
    }
    const proposal = await this.prisma.proposal.findFirst({
      where: { id: proposalId, gigId },
    });
    if (!proposal) {
      throw new NotFoundException('Proposal not found for this gig.');
    }

    // Step 2: Atomically transition the gig to IN_PROGRESS and lock the bid amount into a FUNDS_HELD escrow record.
    const result = await this.prisma.$transaction(async (tx) => {
      await tx.gig.update({
        where: { id: gigId },
        data: { status: 'IN_PROGRESS' },
      });
      return tx.escrowTransaction.create({
        data: {
          gigId,
          amount: proposal.bidAmount,
          status: 'FUNDS_HELD',
        },
        include: {
          gig: {
            include: { client: { select: { id: true, fullName: true } } },
          },
        },
      });
    });
    await this.cache?.bumpVersion?.(`gig:ver:${universityId}`);
    return result;
  }

  /**
   * Lists all escrow-backed gig contracts scoped to a university workspace.
   */
  async getContracts(universityId: string) {
    return this.prisma.escrowTransaction.findMany({
      where: { gig: { universityId } },
      include: {
        gig: {
          include: {
            client: { select: { id: true, fullName: true } },
            proposals: {
              include: { freelancer: { select: { id: true, fullName: true } } },
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Releases held escrow funds to the freelancer and atomically marks the parent gig COMPLETED.
   */
  async releaseEscrow(escrowId: string, universityId: string, userId: string) {
    // Step 1: Verify the escrow transaction belongs to the university and only the funding client can release it.
    const escrow = await this.prisma.escrowTransaction.findFirst({
      where: { id: escrowId, gig: { universityId } },
      include: { gig: true },
    });
    if (!escrow) {
      throw new NotFoundException('Escrow contract not found.');
    }
    if (escrow.gig.clientId !== userId) {
      throw new ForbiddenException('Only the client who funded escrow can release payment.');
    }
    // Step 2: Atomically complete the gig and transition the escrow transaction to RELEASED.
    const released = await this.prisma.$transaction(async (tx) => {
      await tx.gig.update({
        where: { id: escrow.gigId },
        data: { status: 'COMPLETED' },
      });
      return tx.escrowTransaction.update({
        where: { id: escrowId },
        data: { status: 'RELEASED' },
        include: {
          gig: { include: { client: { select: { id: true, fullName: true } } } },
        },
      });
    });
    await this.cache?.bumpVersion?.(`gig:ver:${universityId}`);
    return released;
  }
}