/**
 * @file admin-finance.controller.ts
 * @description Role-restricted administrative REST endpoints for marketplace finance oversight, KYC reviews, dispute adjudication, reconciliation, payouts, refunds, webhooks, and moderation.
 * @architecture Mounted at `/admin/marketplace`; guarded by `JwtAuthGuard` + `RolesGuard` with per-route `@Roles(...)` authorization; delegates business logic to `AdminFinanceService`.
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseEnumPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { DisputeStatus } from '@prisma/client';
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../iam/guards/roles.guard.js';
import { Roles } from '../../iam/decorators/roles.decorator.js';
import { CurrentUser } from '../../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';
import { AdminFinanceService } from '../services/admin-finance.service.js';
import {
  ModerateEntityDto,
  ReconcileSettlementDto,
  ResolveDisputeDto,
  ReviewKycDto,
} from '../dto/admin-finance.dto.js';

/**
 * Exposes administrative marketplace, compliance, and financial operations endpoints.
 */
@Controller('admin/marketplace')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AdminFinanceController {
  constructor(private readonly adminFinanceService: AdminFinanceService) {}

  /**
   * Returns live marketplace metrics, pending KYC queues, recent payouts, reconciliations, jobs, and reviews.
   */
  @Get('overview')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async getDashboard() {
    return this.adminFinanceService.getMarketplaceFinanceDashboard();
  }

  /**
   * Approves or rejects a freelancer profile or provider payout account KYC submission.
   */
  @Post('kyc/review')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async reviewKyc(
    @CurrentUser() admin: AuthenticatedUser,
    @Body() dto: ReviewKycDto,
  ) {
    return this.adminFinanceService.reviewKycVerification(admin.sub, dto);
  }

  /**
   * Lists marketplace disputes, optionally filtered by `DisputeStatus`.
   */
  @Get('disputes')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async listDisputes(
    @Query('status', new ParseEnumPipe(DisputeStatus, { optional: true }))
    status?: DisputeStatus,
  ) {
    return this.adminFinanceService.listDisputes(status);
  }

  /**
   * Resolves an active dispute by releasing escrow, refunding the client, or closing without transfer.
   */
  @Post('disputes/:disputeId/resolve')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR')
  async resolveDispute(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('disputeId') disputeId: string,
    @Body() dto: ResolveDisputeDto,
  ) {
    return this.adminFinanceService.resolveDispute(disputeId, admin.sub, dto);
  }

  /**
   * Records a daily settlement reconciliation comparing gateway totals against internal captured payments.
   */
  @Post('reconcile')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR')
  async reconcileDailySettlement(
    @CurrentUser() admin: AuthenticatedUser,
    @Body() dto: ReconcileSettlementDto,
  ) {
    return this.adminFinanceService.reconcileDailySettlement(admin.sub, dto);
  }

  /**
   * Moderates (hides/suspends) or restores a job, review, or user account.
   */
  @Post('moderate')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async moderateEntity(
    @CurrentUser() admin: AuthenticatedUser,
    @Body() dto: ModerateEntityDto,
  ) {
    return this.adminFinanceService.moderateEntity(admin.sub, dto);
  }

  /**
   * Returns the most recent administrative audit log entries with actor information.
   */
  @Get('audit-logs')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async listAuditLogs() {
    return this.adminFinanceService.listAuditLogs();
  }

  /**
   * Lists escrow payments filtered by optional status or search query, plus global escrow/revenue totals.
   */
  @Get('payments')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR')
  async listPayments(
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    return this.adminFinanceService.listEscrowAndPayments(status, search);
  }

  /**
   * Lists payout withdrawal requests, optionally filtered by status.
   */
  @Get('payouts')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR')
  async listPayouts(@Query('status') status?: string) {
    return this.adminFinanceService.listPayouts(status);
  }

  /**
   * Finalizes an async payout as settled or fails and reverses its ledger hold back to available balance.
   */
  @Post('payouts/:payoutId/review')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR')
  async reviewPayout(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('payoutId') payoutId: string,
    @Body()
    body: {
      action: 'MARK_SETTLED' | 'MARK_FAILED_REVERSE';
      reason: string;
      providerPayoutId?: string;
    },
  ) {
    return this.adminFinanceService.reviewPayout(admin.sub, payoutId, body);
  }

  /**
   * Lists issued escrow refunds along with linked payment, client, and milestone details.
   */
  @Get('refunds')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR')
  async listRefunds() {
    return this.adminFinanceService.listRefunds();
  }

  /**
   * Issues a full administrative refund for an unsettled `CAPTURED` escrow payment.
   */
  @Post('payments/:paymentId/refund')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR')
  async issueRefund(
    @CurrentUser() admin: AuthenticatedUser,
    @Param('paymentId') paymentId: string,
    @Body() body: { reason: string },
  ) {
    return this.adminFinanceService.issueEscrowRefund(admin.sub, paymentId, body?.reason || 'Admin escrow refund');
  }

  /**
   * Lists incoming gateway webhook audit events, optionally filtered by processing state.
   */
  @Get('webhooks')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR')
  async listWebhookEvents(@Query('state') state?: string) {
    return this.adminFinanceService.listWebhookEvents(state);
  }

  /**
   * Lists generated milestone invoices alongside aggregated platform commission totals.
   */
  @Get('invoices')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR')
  async listInvoicesAndCommissions() {
    return this.adminFinanceService.listInvoicesAndCommissions();
  }
}
