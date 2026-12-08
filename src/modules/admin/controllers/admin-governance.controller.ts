import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../iam/guards/roles.guard.js';
import { Roles } from '../../iam/decorators/roles.decorator.js';
import { CurrentUser } from '../../iam/decorators/current-user.decorator.js';
import { AdminGovernanceService } from '../services/admin-governance.service.js';
import { AdminSystemHealthService } from '../services/admin-system-health.service.js';
import {
  AddUniversityDomainDto,
  AssignStaffRoleDto,
  CreateContentReportDto,
  CreateSupportTicketDto,
  ManageCategoryDto,
  ModerateMarketplaceEntityDto,
  UpdateContentReportDto,
  UpdateSupportTicketDto,
  UpdateUniversityStatusDto,
  UpdateUserGovernanceDto,
  UpsertPlatformSettingDto,
  VerifyStudentDto,
  ReviewStudentVerificationDto,
} from '../dto/admin-governance.dto.js';

@Controller('admin/control')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AdminGovernanceController {
  constructor(
    private readonly governanceService: AdminGovernanceService,
    private readonly systemHealthService: AdminSystemHealthService,
  ) {}

  @Get('overview')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async getOverview(@CurrentUser() actor: AuthenticatedUser) {
    return this.governanceService.getPlatformOverview(actor);
  }

  @Get('system-health')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async getSystemHealth() {
    return this.systemHealthService.getSystemHealthSnapshot();
  }

  // ---------------------------------------------------------------------------
  // PEOPLE & ORGANIZATIONS
  // ---------------------------------------------------------------------------

  @Get('users')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR', 'FINANCE_OPERATOR')
  async listUsers(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('search') search?: string,
    @Query('role') role?: string,
    @Query('status') status?: string,
    @Query('segment') segment?: 'ALL' | 'STUDENTS' | 'FREELANCERS' | 'CLIENTS' | 'STAFF',
    @Query('verified') verified?: string,
    @Query('page', new ParseIntPipe({ optional: true })) page?: number,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
  ) {
    return this.governanceService.listUsers(actor, {
      search,
      role,
      status,
      segment,
      verified,
      page,
      limit,
    });
  }

  @Get('users/:id')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR', 'FINANCE_OPERATOR')
  async getUserDetail(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.governanceService.getUserDetail(actor, id);
  }

  @Patch('users/:id/governance')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async updateUserGovernance(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateUserGovernanceDto,
  ) {
    return this.governanceService.updateUserGovernance(actor, id, dto);
  }

  @Post('users/:id/verify-student')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async verifyStudent(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: VerifyStudentDto,
  ) {
    return this.governanceService.verifyStudentAccount(actor, id, dto);
  }

  @Get('student-verifications')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listStudentVerifications(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('status') status?: string,
  ) {
    return this.governanceService.listStudentVerifications(actor, status);
  }

  @Patch('student-verifications/:userId')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async reviewStudentVerification(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('userId') userId: string,
    @Body() dto: ReviewStudentVerificationDto,
  ) {
    return this.governanceService.reviewStudentVerification(actor, userId, dto);
  }

  @Post('users/:id/revoke-sessions')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async revokeUserSessions(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body?: { sessionId?: string },
  ) {
    return this.governanceService.revokeUserSessions(actor, id, body?.sessionId);
  }

  @Patch('users/:id/role')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async assignStaffRole(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AssignStaffRoleDto,
  ) {
    return this.governanceService.assignStaffRole(actor, id, dto);
  }

  @Get('agencies')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR', 'FINANCE_OPERATOR')
  async listAgencies(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('search') search?: string,
  ) {
    return this.governanceService.listAgencies(actor, search);
  }

  @Post('agencies/:id/verify')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN', 'SUPER_ADMIN')
  async verifyAgency(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { verified: boolean },
  ) {
    return this.governanceService.verifyAgency(actor, id, Boolean(body?.verified));
  }

  @Get('universities')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listUniversities(@CurrentUser() actor: AuthenticatedUser) {
    return this.governanceService.listUniversities(actor);
  }

  @Patch('universities/:id/status')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async updateUniversityStatus(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateUniversityStatusDto,
  ) {
    return this.governanceService.updateUniversityStatus(actor, id, dto);
  }

  @Post('universities/:id/domains')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async addUniversityDomain(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AddUniversityDomainDto,
  ) {
    return this.governanceService.addUniversityDomain(actor, id, dto);
  }

  // ---------------------------------------------------------------------------
  // MARKETPLACE MANAGEMENT
  // ---------------------------------------------------------------------------

  @Get('jobs')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listJobs(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('search') search?: string,
    @Query('status') status?: string,
  ) {
    return this.governanceService.listJobs(actor, search, status);
  }

  @Get('services')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listServices(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('search') search?: string,
    @Query('status') status?: string,
  ) {
    return this.governanceService.listServices(actor, search, status);
  }

  @Get('reviews')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listReviews(@CurrentUser() actor: AuthenticatedUser) {
    return this.governanceService.listReviews(actor);
  }

  @Get('portfolios')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listPortfolios(@CurrentUser() actor: AuthenticatedUser) {
    return this.governanceService.listPortfolioProjects(actor);
  }

  @Post('moderate')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async moderateEntity(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: ModerateMarketplaceEntityDto,
  ) {
    return this.governanceService.moderateMarketplaceEntity(actor, dto);
  }

  @Get('categories')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listCategories() {
    return this.governanceService.listCategories();
  }

  @Post('categories')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async upsertCategory(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: ManageCategoryDto,
  ) {
    return this.governanceService.upsertCategory(actor, dto);
  }

  // ---------------------------------------------------------------------------
  // CONTRACTS, SUPPORT TICKETS & CONTENT REPORTS
  // ---------------------------------------------------------------------------

  @Get('contracts')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async listContracts(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    return this.governanceService.listContracts(actor, status, search);
  }

  @Get('contracts/:id')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async getContractDetail(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.governanceService.getContractDetail(actor, id);
  }

  @Get('tickets')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR', 'FINANCE_OPERATOR')
  async listTickets(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('status') status?: string,
  ) {
    return this.governanceService.listSupportTickets(actor, status);
  }

  @Patch('tickets/:id')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR', 'FINANCE_OPERATOR')
  async updateTicket(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateSupportTicketDto,
  ) {
    return this.governanceService.updateSupportTicket(actor, id, dto);
  }

  @Get('reports')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listReports(@Query('status') status?: string) {
    return this.governanceService.listContentReports(status);
  }

  @Patch('reports/:id')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async updateReport(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateContentReportDto,
  ) {
    return this.governanceService.updateContentReport(actor, id, dto);
  }

  // ---------------------------------------------------------------------------
  // SECURITY, AUDIT LOGS & PLATFORM SETTINGS
  // ---------------------------------------------------------------------------

  @Get('security')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR', 'FINANCE_OPERATOR')
  async getSecurityOverview(@CurrentUser() actor: AuthenticatedUser) {
    return this.governanceService.listSecurityOverview(actor);
  }

  @Get('audit-logs')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR', 'FINANCE_OPERATOR')
  async listAuditLogs(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('action') action?: string,
    @Query('targetType') targetType?: string,
    @Query('search') search?: string,
    @Query('page', new ParseIntPipe({ optional: true })) page?: number,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
  ) {
    return this.governanceService.listAuditLogs(actor, {
      action,
      targetType,
      search,
      page,
      limit,
    });
  }

  @Get('settings')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR')
  async getSettings(@CurrentUser() actor: AuthenticatedUser) {
    return this.governanceService.getPlatformSettings(actor);
  }

  @Post('settings')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async upsertSetting(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: UpsertPlatformSettingDto,
  ) {
    return this.governanceService.upsertPlatformSetting(actor, dto);
  }
}

/**
 * Authenticated user intake endpoints for support tickets & marketplace abuse reporting.
 */
@Controller('support')
@UseGuards(JwtAuthGuard)
export class SupportIntakeController {
  constructor(private readonly governanceService: AdminGovernanceService) {}

  @Post('tickets')
  async createTicket(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateSupportTicketDto,
  ) {
    return this.governanceService.createSupportTicket(
      user.sub,
      user.universityId || null,
      dto,
    );
  }

  @Post('reports')
  async createReport(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateContentReportDto,
  ) {
    return this.governanceService.createContentReport(user.sub, dto);
  }
}
