/**
 * @file marketplace.controller.ts
 * @description Exposes job-board discovery, job posting/editing, job bookmarking, and proposal submission/management endpoints in Northstar Campus.
 * @architecture Mounted at `/freelance` inside `FreelanceModule`, combining public/optional-auth browsing (`OptionalJwtAuthGuard`) with authenticated mutations (`JwtAuthGuard`), backed by `MarketplaceService`.
 */
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ProposalStatus } from '@prisma/client';
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import { OptionalJwtAuthGuard } from '../../iam/guards/optional-jwt-auth.guard.js';
import { CurrentUser } from '../../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';
import { MarketplaceService } from '../services/marketplace.service.js';
import {
  CreateJobDto,
  ListJobsQueryDto,
  SubmitJobProposalDto,
  UpdateJobDto,
  UpdateProposalStatusDto,
} from '../dto/marketplace.dto.js';

/**
 * Manages the freelance job marketplace: category browsing, filtered job search,
 * saved jobs, job CRUD, and submitting or reviewing job proposals.
 */
@Controller('freelance')
export class MarketplaceController {
  /** Injects the marketplace service handling jobs, categories, and proposals. */
  constructor(private readonly marketplaceService: MarketplaceService) {}

  /** Returns available freelance job categories for discovery filters and job posting forms. */
  @Get('categories')
  async listCategories() {
    return this.marketplaceService.listCategories();
  }

  /** Lists and searches jobs; uses optional auth so signed-in users get campus-aware scoping and match context. */
  @Get('jobs')
  @UseGuards(OptionalJwtAuthGuard)
  async listJobs(
    @Query() query: ListJobsQueryDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.marketplaceService.listJobs(query, user);
  }

  /**
   * Lists jobs bookmarked by the signed-in user.
   * Declared before `jobs/:jobId` so `/freelance/jobs/saved` is never captured as a `:jobId` parameter.
   */
  @Get('jobs/saved')
  @UseGuards(JwtAuthGuard)
  async listSavedJobs(@CurrentUser() user: AuthenticatedUser) {
    return this.marketplaceService.listSavedJobs(user.sub);
  }

  /** Fetches full details for a single job posting, including viewer-specific context when signed in. */
  @Get('jobs/:jobId')
  @UseGuards(OptionalJwtAuthGuard)
  async getJobDetail(
    @Param('jobId') jobId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.marketplaceService.getJobDetail(jobId, user);
  }

  /** Publishes or drafts a new freelance job posting tied to the poster and (when present) their campus. */
  @Post('jobs')
  @UseGuards(JwtAuthGuard)
  async createJob(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateJobDto,
  ) {
    return this.marketplaceService.createJob(user.sub, user.universityId || null, dto);
  }

  /** Updates fields, skills, budget, or status of an existing job owned by the signed-in user. */
  @Patch('jobs/:jobId')
  @UseGuards(JwtAuthGuard)
  async updateJob(
    @CurrentUser() user: AuthenticatedUser,
    @Param('jobId') jobId: string,
    @Body() dto: UpdateJobDto,
  ) {
    return this.marketplaceService.updateJob(jobId, user.sub, dto);
  }

  /** Bookmarks a job for the signed-in user's saved-jobs list. */
  @Post('jobs/:jobId/save')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async saveJob(
    @CurrentUser() user: AuthenticatedUser,
    @Param('jobId') jobId: string,
  ) {
    return this.marketplaceService.saveJob(jobId, user.sub, user);
  }

  /** Removes a job from the signed-in user's saved-jobs list. */
  @Delete('jobs/:jobId/save')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async unsaveJob(
    @CurrentUser() user: AuthenticatedUser,
    @Param('jobId') jobId: string,
  ) {
    return this.marketplaceService.unsaveJob(jobId, user.sub);
  }

  /** Submits (or saves as draft) a freelancer proposal for a specific marketplace job. */
  @Post('jobs/:jobId/proposals')
  @UseGuards(JwtAuthGuard)
  async submitProposal(
    @CurrentUser() user: AuthenticatedUser,
    @Param('jobId') jobId: string,
    @Body() dto: SubmitJobProposalDto,
  ) {
    return this.marketplaceService.submitProposal(jobId, user.sub, dto, user);
  }

  /** Lists all proposals received on a job for the job owner/organization to review. */
  @Get('jobs/:jobId/proposals')
  @UseGuards(JwtAuthGuard)
  async listJobProposals(
    @CurrentUser() user: AuthenticatedUser,
    @Param('jobId') jobId: string,
  ) {
    return this.marketplaceService.listJobProposals(jobId, user.sub);
  }

  /** Lists proposals submitted by the signed-in user, optionally filtered by a validated `ProposalStatus` enum value. */
  @Get('proposals/mine')
  @UseGuards(JwtAuthGuard)
  async listMyProposals(
    @CurrentUser() user: AuthenticatedUser,
    @Query('status', new ParseEnumPipe(ProposalStatus, { optional: true }))
    status?: ProposalStatus,
  ) {
    return this.marketplaceService.listMyProposals(user.sub, status);
  }

  /** Updates the workflow status of a proposal (for example, shortlisting, rejecting, or withdrawing). */
  @Patch('proposals/:proposalId/status')
  @UseGuards(JwtAuthGuard)
  async updateProposalStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('proposalId') proposalId: string,
    @Body() dto: UpdateProposalStatusDto,
  ) {
    return this.marketplaceService.updateProposalStatus(proposalId, user.sub, dto);
  }
}
