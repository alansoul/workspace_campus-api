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

@Controller('freelance')
@UseGuards(JwtAuthGuard)
export class FreelanceController {
  constructor(private readonly freelanceService: FreelanceService) {}

  @Get('gigs')
  getGigs(@CurrentUser() user: AuthenticatedUser) {
    return this.freelanceService.getGigs(user.universityId);
  }

  @Post('gigs')
  @HttpCode(HttpStatus.CREATED)
  createGig(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateGigDto,
  ) {
    return this.freelanceService.createGig(user.universityId, user.sub, dto);
  }

  @Post('gigs/:id/proposals')
  @HttpCode(HttpStatus.CREATED)
  submitProposal(
    @Param('id') gigId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateProposalDto,
  ) {
    return this.freelanceService.submitProposal(gigId, user.universityId, user.sub, dto);
  }

  @Post('gigs/:id/proposals/:proposalId/accept')
  @HttpCode(HttpStatus.OK)
  acceptProposal(
    @Param('id') gigId: string,
    @Param('proposalId') proposalId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.freelanceService.acceptProposal(gigId, proposalId, user.universityId, user.sub);
  }

  @Get('legacy/contracts')
  getContracts(@CurrentUser() user: AuthenticatedUser) {
    return this.freelanceService.getContracts(user.universityId);
  }

  @Patch('escrow/:id/release')
  releaseEscrow(
    @Param('id') escrowId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.freelanceService.releaseEscrow(escrowId, user.universityId, user.sub);
  }
}