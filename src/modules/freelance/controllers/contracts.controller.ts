/**
 * @file contracts.controller.ts
 * @description Exposes HTTP endpoints for managing freelance contracts, milestones, deliverables, project tasks, time logs, reviews, and disputes in Northstar Campus.
 * @architecture Mounted at `/freelance` inside `FreelanceModule`, guarded by `JwtAuthGuard`, and delegates business and Prisma transaction logic to `ContractsService`.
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
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';
import { ContractsService } from '../services/contracts.service.js';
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
 * Handles authenticated contract lifecycle actions after a proposal is accepted:
 * milestone execution, deliverable submissions/reviews, task boards, time tracking, reviews, and disputes.
 */
@Controller('freelance')
@UseGuards(JwtAuthGuard)
export class ContractsController {
  /** Injects the contract workflow service. */
  constructor(private readonly contractsService: ContractsService) {}

  /** Converts an accepted job proposal into an active contract with optional custom terms and milestones. */
  @Post('proposals/:proposalId/accept')
  async acceptProposalToContract(
    @CurrentUser() user: AuthenticatedUser,
    @Param('proposalId') proposalId: string,
    @Body() dto: AcceptProposalContractDto,
  ) {
    return this.contractsService.acceptProposalToContract(proposalId, user.sub, dto);
  }

  /** Lists all contracts where the signed-in user is either the client or the freelancer. */
  @Get('contracts')
  async listMyContracts(@CurrentUser() user: AuthenticatedUser) {
    return this.contractsService.listMyContracts(user.sub);
  }

  /** Fetches full details, milestones, tasks, and activity for a single contract visible to the signed-in user. */
  @Get('contracts/:contractId')
  async getContractDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
  ) {
    return this.contractsService.getContractDetail(contractId, user.sub);
  }

  /** Marks a funded/pending milestone as started by the assigned freelancer. */
  @Post('milestones/:milestoneId/start')
  @HttpCode(HttpStatus.OK)
  async startMilestoneWork(
    @CurrentUser() user: AuthenticatedUser,
    @Param('milestoneId') milestoneId: string,
  ) {
    return this.contractsService.startMilestoneWork(milestoneId, user.sub);
  }

  /** Submits deliverable notes and optional file references for a contract milestone. */
  @Post('milestones/:milestoneId/deliverables')
  async submitDeliverable(
    @CurrentUser() user: AuthenticatedUser,
    @Param('milestoneId') milestoneId: string,
    @Body() dto: SubmitDeliverableDto,
  ) {
    return this.contractsService.submitDeliverable(milestoneId, user.sub, dto);
  }

  /** Allows the client to approve a submitted milestone deliverable or request revisions with feedback. */
  @Post('milestones/:milestoneId/review')
  @HttpCode(HttpStatus.OK)
  async reviewMilestoneDeliverable(
    @CurrentUser() user: AuthenticatedUser,
    @Param('milestoneId') milestoneId: string,
    @Body() dto: ReviewDeliverableDto,
  ) {
    return this.contractsService.reviewMilestoneDeliverable(milestoneId, user.sub, dto);
  }

  /** Creates a project task inside the contract workspace for tracking work items. */
  @Post('contracts/:contractId/tasks')
  async createTask(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
    @Body() dto: CreateProjectTaskDto,
  ) {
    return this.contractsService.createTask(contractId, user.sub, dto);
  }

  /** Updates a contract task's status, priority, or assignee. */
  @Patch('contracts/:contractId/tasks/:taskId')
  async updateTask(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
    @Param('taskId') taskId: string,
    @Body() dto: UpdateProjectTaskDto,
  ) {
    return this.contractsService.updateTask(contractId, taskId, user.sub, dto);
  }

  /** Records a worked time entry (billable or non-billable) on a contract. */
  @Post('contracts/:contractId/time-entries')
  async logTimeEntry(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
    @Body() dto: LogTimeEntryDto,
  ) {
    return this.contractsService.logTimeEntry(contractId, user.sub, dto);
  }

  /** Submits a star rating and written review for the counterparty on a contract. */
  @Post('contracts/:contractId/reviews')
  async submitReview(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
    @Body() dto: SubmitContractReviewDto,
  ) {
    return this.contractsService.submitReview(contractId, user.sub, dto);
  }

  /** Opens a formal dispute on a contract or specific milestone with supporting notes and evidence files. */
  @Post('contracts/:contractId/disputes')
  async openDispute(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
    @Body() dto: OpenDisputeDto,
  ) {
    return this.contractsService.openDispute(contractId, user.sub, dto);
  }
}
