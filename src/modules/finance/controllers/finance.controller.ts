/**
 * @file finance.controller.ts
 * @description Authenticated REST endpoints for clients and freelancers to check gateway status, view financial balances, fund/release milestone escrow, link payout accounts, and request withdrawals.
 * @architecture Mounted at `/finance`; protected by `JwtAuthGuard`; delegates all persistence, gateway calls, and double-entry ledger updates to `FinanceService`.
 */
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

/**
 * Exposes JWT-protected finance routes for clients and freelancers.
 */
@Controller('finance')
@UseGuards(JwtAuthGuard)
export class FinanceController {
  constructor(private readonly financeService: FinanceService) {}

  /**
   * Returns live vs. sandbox status and credential readiness for Razorpay and Cashfree.
   */
  @Get('gateway-status')
  getGatewayStatus() {
    return this.financeService.getGatewayStatus();
  }

  /**
   * Returns the authenticated user's ledger balances, payments, payouts, invoices, and registered payout accounts.
   */
  @Get('overview')
  async getFinancialOverview(@CurrentUser() user: AuthenticatedUser) {
    return this.financeService.getFinancialOverview(user.sub);
  }

  /**
   * Creates a gateway checkout order to fund a contract milestone into escrow.
   */
  @Post('milestones/:milestoneId/fund-order')
  async createMilestoneFundingOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('milestoneId') milestoneId: string,
    @Body() dto: CreateFundingOrderDto,
  ) {
    return this.financeService.createMilestoneFundingOrder(milestoneId, user.sub, dto);
  }

  /**
   * Releases an approved milestone's escrow funds to the freelancer and deducts platform commission.
   */
  @Post('milestones/:milestoneId/release')
  @HttpCode(HttpStatus.OK)
  async releaseMilestoneEscrow(
    @CurrentUser() user: AuthenticatedUser,
    @Param('milestoneId') milestoneId: string,
  ) {
    return this.financeService.releaseMilestoneEscrow(milestoneId, user.sub);
  }

  /**
   * Registers an external payment-gateway beneficiary account so a freelancer can withdraw earnings.
   */
  @Post('provider-accounts')
  async registerProviderAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RegisterProviderAccountDto,
  ) {
    return this.financeService.registerProviderAccount(user.sub, dto);
  }

  /**
   * Requests a payout withdrawal bounded by the user's immutable ledger available balance.
   */
  @Post('payouts/withdraw')
  async requestWithdrawal(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RequestWithdrawalDto,
  ) {
    return this.financeService.requestWithdrawal(user.sub, dto);
  }

  /**
   * Triggers a server-signed sandbox webhook capture for testing milestone funding in non-live environments.
   */
  @Post('sandbox/payments/:paymentId/capture')
  @HttpCode(HttpStatus.OK)
  async simulateSandboxCapture(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
  ) {
    return this.financeService.simulateSandboxCaptureForClient(paymentId, user.sub);
  }
}
