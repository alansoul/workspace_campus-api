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

@Controller('admin/marketplace')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AdminFinanceController {
  constructor(private readonly adminFinanceService: AdminFinanceService) {}

  @Get('overview')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async getDashboard() {
    return this.adminFinanceService.getMarketplaceFinanceDashboard();
  }

  @Post('kyc/review')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async reviewKyc(
    @CurrentUser() admin: AuthenticatedUser,
    @Body() dto: ReviewKycDto,
  ) {
    return this.adminFinanceService.reviewKycVerification(admin.sub, dto);
  }

  @Get('disputes')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async listDisputes(
    @Query('status', new ParseEnumPipe(DisputeStatus, { optional: true }))
    status?: DisputeStatus,
  ) {
    return this.adminFinanceService.listDisputes(status);
  }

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

  @Post('reconcile')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR')
  async reconcileDailySettlement(
    @CurrentUser() admin: AuthenticatedUser,
    @Body() dto: ReconcileSettlementDto,
  ) {
    return this.adminFinanceService.reconcileDailySettlement(admin.sub, dto);
  }

  @Post('moderate')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async moderateEntity(
    @CurrentUser() admin: AuthenticatedUser,
    @Body() dto: ModerateEntityDto,
  ) {
    return this.adminFinanceService.moderateEntity(admin.sub, dto);
  }

  @Get('audit-logs')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async listAuditLogs() {
    return this.adminFinanceService.listAuditLogs();
  }
}
