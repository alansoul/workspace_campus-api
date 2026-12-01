import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../../prisma.service.js';
import { CreateGigDto, CreateProposalDto } from '../dto/freelance.dto.js';

@Injectable()
export class FreelanceService {
  constructor(private readonly prisma: PrismaService) {}

  async getGigs(universityId: string) {
    return this.prisma.gig.findMany({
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
  }

  async createGig(universityId: string, clientId: string, dto: CreateGigDto) {
    return this.prisma.gig.create({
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
  }

  async submitProposal(
    gigId: string,
    universityId: string,
    freelancerId: string,
    dto: CreateProposalDto,
  ) {
    const gig = await this.prisma.gig.findFirst({
      where: { id: gigId, universityId },
    });
    if (!gig) {
      throw new NotFoundException('Gig not found in your university workspace.');
    }
    if (gig.clientId === freelancerId) {
      throw new BadRequestException('Cannot submit a proposal to your own gig.');
    }
    return this.prisma.proposal.create({
      data: {
        gigId,
        freelancerId,
        bidAmount: dto.bidAmount,
        coverLetter: dto.coverLetter.trim(),
        deliveryDays: dto.deliveryDays,
      },
      include: { freelancer: { select: { id: true, fullName: true } } },
    });
  }

  async acceptProposal(
    gigId: string,
    proposalId: string,
    universityId: string,
    userId: string,
  ) {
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

    return this.prisma.$transaction(async (tx) => {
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
  }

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

  async releaseEscrow(escrowId: string, universityId: string, userId: string) {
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
    return this.prisma.$transaction(async (tx) => {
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
  }
}