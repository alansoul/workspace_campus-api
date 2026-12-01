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

@Controller('freelance')
@UseGuards(JwtAuthGuard)
export class ContractsController {
  constructor(private readonly contractsService: ContractsService) {}

  @Post('proposals/:proposalId/accept')
  async acceptProposalToContract(
    @CurrentUser() user: AuthenticatedUser,
    @Param('proposalId') proposalId: string,
    @Body() dto: AcceptProposalContractDto,
  ) {
    return this.contractsService.acceptProposalToContract(proposalId, user.sub, dto);
  }

  @Get('contracts')
  async listMyContracts(@CurrentUser() user: AuthenticatedUser) {
    return this.contractsService.listMyContracts(user.sub);
  }

  @Get('contracts/:contractId')
  async getContractDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
  ) {
    return this.contractsService.getContractDetail(contractId, user.sub);
  }

  @Post('milestones/:milestoneId/start')
  @HttpCode(HttpStatus.OK)
  async startMilestoneWork(
    @CurrentUser() user: AuthenticatedUser,
    @Param('milestoneId') milestoneId: string,
  ) {
    return this.contractsService.startMilestoneWork(milestoneId, user.sub);
  }

  @Post('milestones/:milestoneId/deliverables')
  async submitDeliverable(
    @CurrentUser() user: AuthenticatedUser,
    @Param('milestoneId') milestoneId: string,
    @Body() dto: SubmitDeliverableDto,
  ) {
    return this.contractsService.submitDeliverable(milestoneId, user.sub, dto);
  }

  @Post('milestones/:milestoneId/review')
  @HttpCode(HttpStatus.OK)
  async reviewMilestoneDeliverable(
    @CurrentUser() user: AuthenticatedUser,
    @Param('milestoneId') milestoneId: string,
    @Body() dto: ReviewDeliverableDto,
  ) {
    return this.contractsService.reviewMilestoneDeliverable(milestoneId, user.sub, dto);
  }

  @Post('contracts/:contractId/tasks')
  async createTask(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
    @Body() dto: CreateProjectTaskDto,
  ) {
    return this.contractsService.createTask(contractId, user.sub, dto);
  }

  @Patch('contracts/:contractId/tasks/:taskId')
  async updateTask(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
    @Param('taskId') taskId: string,
    @Body() dto: UpdateProjectTaskDto,
  ) {
    return this.contractsService.updateTask(contractId, taskId, user.sub, dto);
  }

  @Post('contracts/:contractId/time-entries')
  async logTimeEntry(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
    @Body() dto: LogTimeEntryDto,
  ) {
    return this.contractsService.logTimeEntry(contractId, user.sub, dto);
  }

  @Post('contracts/:contractId/reviews')
  async submitReview(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
    @Body() dto: SubmitContractReviewDto,
  ) {
    return this.contractsService.submitReview(contractId, user.sub, dto);
  }

  @Post('contracts/:contractId/disputes')
  async openDispute(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
    @Body() dto: OpenDisputeDto,
  ) {
    return this.contractsService.openDispute(contractId, user.sub, dto);
  }
}
