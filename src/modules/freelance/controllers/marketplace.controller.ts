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

@Controller('freelance')
export class MarketplaceController {
  constructor(private readonly marketplaceService: MarketplaceService) {}

  @Get('categories')
  async listCategories() {
    return this.marketplaceService.listCategories();
  }

  @Get('jobs')
  @UseGuards(OptionalJwtAuthGuard)
  async listJobs(
    @Query() query: ListJobsQueryDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.marketplaceService.listJobs(query, user);
  }

  @Get('jobs/saved')
  @UseGuards(JwtAuthGuard)
  async listSavedJobs(@CurrentUser() user: AuthenticatedUser) {
    return this.marketplaceService.listSavedJobs(user.sub);
  }

  @Get('jobs/:jobId')
  @UseGuards(OptionalJwtAuthGuard)
  async getJobDetail(
    @Param('jobId') jobId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.marketplaceService.getJobDetail(jobId, user);
  }

  @Post('jobs')
  @UseGuards(JwtAuthGuard)
  async createJob(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateJobDto,
  ) {
    return this.marketplaceService.createJob(user.sub, user.universityId || null, dto);
  }

  @Patch('jobs/:jobId')
  @UseGuards(JwtAuthGuard)
  async updateJob(
    @CurrentUser() user: AuthenticatedUser,
    @Param('jobId') jobId: string,
    @Body() dto: UpdateJobDto,
  ) {
    return this.marketplaceService.updateJob(jobId, user.sub, dto);
  }

  @Post('jobs/:jobId/save')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async saveJob(
    @CurrentUser() user: AuthenticatedUser,
    @Param('jobId') jobId: string,
  ) {
    return this.marketplaceService.saveJob(jobId, user.sub, user);
  }

  @Delete('jobs/:jobId/save')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async unsaveJob(
    @CurrentUser() user: AuthenticatedUser,
    @Param('jobId') jobId: string,
  ) {
    return this.marketplaceService.unsaveJob(jobId, user.sub);
  }

  @Post('jobs/:jobId/proposals')
  @UseGuards(JwtAuthGuard)
  async submitProposal(
    @CurrentUser() user: AuthenticatedUser,
    @Param('jobId') jobId: string,
    @Body() dto: SubmitJobProposalDto,
  ) {
    return this.marketplaceService.submitProposal(jobId, user.sub, dto, user);
  }

  @Get('jobs/:jobId/proposals')
  @UseGuards(JwtAuthGuard)
  async listJobProposals(
    @CurrentUser() user: AuthenticatedUser,
    @Param('jobId') jobId: string,
  ) {
    return this.marketplaceService.listJobProposals(jobId, user.sub);
  }

  @Get('proposals/mine')
  @UseGuards(JwtAuthGuard)
  async listMyProposals(
    @CurrentUser() user: AuthenticatedUser,
    @Query('status', new ParseEnumPipe(ProposalStatus, { optional: true }))
    status?: ProposalStatus,
  ) {
    return this.marketplaceService.listMyProposals(user.sub, status);
  }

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
