/**
 * @file freelance.controller.ts
 * @description Exposes the original campus-scoped gig, proposal, legacy contract, and escrow-release endpoints for Northstar Campus.
 * @architecture Mounted at `/freelance` inside `FreelanceModule`, requires `JwtAuthGuard`, scopes requests by `user.universityId`, and delegates to `FreelanceService`.
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { FreelanceService } from '../services/freelance.service.js';
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';
import { CreateGigDto, CreateProposalDto } from '../dto/freelance.dto.js';

/**
 * Serves legacy campus-scoped freelance gig, proposal, contract listing, and escrow release routes.
 * Newer marketplace and milestone contract endpoints live in `MarketplaceController` and `ContractsController`.
 */
@Controller('freelance')
@UseGuards(JwtAuthGuard)
export class FreelanceController {
  /** Injects the legacy campus freelance service. */
  constructor(private readonly freelanceService: FreelanceService) {}

  /** Lists freelance gigs belonging to the signed-in user's university campus. */
  @Get('gigs')
  getGigs(@CurrentUser() user: AuthenticatedUser) {
    return this.freelanceService.getGigs(user.universityId);
  }

  /** Creates a new campus-scoped gig posted by the signed-in user. */
  @Post('gigs')
  @HttpCode(HttpStatus.CREATED)
  createGig(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateGigDto,
  ) {
    return this.freelanceService.createGig(user.universityId, user.sub, dto);
  }

  /** Submits a freelancer proposal and bid against an existing campus gig. */
  @Post('gigs/:id/proposals')
  @HttpCode(HttpStatus.CREATED)
  submitProposal(
    @Param('id') gigId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateProposalDto,
  ) {
    return this.freelanceService.submitProposal(gigId, user.universityId, user.sub, dto);
  }

  /** Accepts a proposal on a gig, transitioning the engagement into a contract. */
  @Post('gigs/:id/proposals/:proposalId/accept')
  @HttpCode(HttpStatus.OK)
  acceptProposal(
    @Param('id') gigId: string,
    @Param('proposalId') proposalId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.freelanceService.acceptProposal(gigId, proposalId, user.universityId, user.sub);
  }

  /** Lists contracts created through the legacy gig workflow for the user's campus. */
  @Get('legacy/contracts')
  getContracts(@CurrentUser() user: AuthenticatedUser) {
    return this.freelanceService.getContracts(user.universityId);
  }

  /** Releases held escrow funds for a legacy freelance contract once work is complete. */
  @Patch('escrow/:id/release')
  releaseEscrow(
    @Param('id') escrowId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.freelanceService.releaseEscrow(escrowId, user.universityId, user.sub);
  }
}