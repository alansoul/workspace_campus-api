import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';
import { FinanceService } from '../services/finance.service.js';
import {
  CreateFundingOrderDto,
  RegisterProviderAccountDto,
  RequestWithdrawalDto,
} from '../dto/finance.dto.js';

@Controller('finance')
@UseGuards(JwtAuthGuard)
export class FinanceController {
  constructor(private readonly financeService: FinanceService) {}

  @Get('gateway-status')
  getGatewayStatus() {
    return this.financeService.getGatewayStatus();
  }

  @Get('overview')
  async getFinancialOverview(@CurrentUser() user: AuthenticatedUser) {
    return this.financeService.getFinancialOverview(user.sub);
  }

  @Post('milestones/:milestoneId/fund-order')
  async createMilestoneFundingOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('milestoneId') milestoneId: string,
    @Body() dto: CreateFundingOrderDto,
  ) {
    return this.financeService.createMilestoneFundingOrder(milestoneId, user.sub, dto);
  }

  @Post('milestones/:milestoneId/release')
  @HttpCode(HttpStatus.OK)
  async releaseMilestoneEscrow(
    @CurrentUser() user: AuthenticatedUser,
    @Param('milestoneId') milestoneId: string,
  ) {
    return this.financeService.releaseMilestoneEscrow(milestoneId, user.sub);
  }

  @Post('provider-accounts')
  async registerProviderAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RegisterProviderAccountDto,
  ) {
    return this.financeService.registerProviderAccount(user.sub, dto);
  }

  @Post('payouts/withdraw')
  async requestWithdrawal(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RequestWithdrawalDto,
  ) {
    return this.financeService.requestWithdrawal(user.sub, dto);
  }

  @Post('sandbox/payments/:paymentId/capture')
  @HttpCode(HttpStatus.OK)
  async simulateSandboxCapture(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
  ) {
    return this.financeService.simulateSandboxCaptureForClient(paymentId, user.sub);
  }
}
