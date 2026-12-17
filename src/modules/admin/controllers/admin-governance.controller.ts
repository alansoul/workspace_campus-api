/**
 * @file admin-governance.controller.ts
 * @description HTTP endpoints for the Admin Control Centre (`/admin/control`) and user support/abuse intake (`/support`).
 * @architecture Enforces JWT authentication and role-based access control (`RolesGuard`) on admin routes,
 * delegating business rules to `AdminGovernanceService` and infrastructure probes to `AdminSystemHealthService`.
 */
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

/**
 * Protected Control Centre API for platform administrators, campus admins, finance operators, and support operators.
 */
@Controller('admin/control')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AdminGovernanceController {
  /** Injects governance business logic and system health probe services. */
  constructor(
    private readonly governanceService: AdminGovernanceService,
    private readonly systemHealthService: AdminSystemHealthService,
  ) {}

  /**
   * Returns KPI metrics, ledger summary balances, recent activity feed, and health status for the admin dashboard.
   */
  @Get('overview')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async getOverview(@CurrentUser() actor: AuthenticatedUser) {
    return this.governanceService.getPlatformOverview(actor);
  }

  /**
   * Returns a live infrastructure readiness snapshot (DB, Redis/cache, Mongo, mail, storage, gateways).
   */
  @Get('system-health')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async getSystemHealth() {
    return this.systemHealthService.getSystemHealthSnapshot();
  }

  // ---------------------------------------------------------------------------
  // PEOPLE & ORGANIZATIONS
  // ---------------------------------------------------------------------------

  /**
   * Lists paginated user accounts filtered by search term, role, status, segment, or verification state.
   */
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

  /**
   * Fetches full profile, sessions, payout accounts, activity counts, and recent audit logs for a single user.
   */
  @Get('users/:id')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR', 'FINANCE_OPERATOR')
  async getUserDetail(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.governanceService.getUserDetail(actor, id);
  }

  /**
   * Updates account status, marketplace/messaging/withdrawal restrictions, and internal admin notes for a user.
   */
  @Patch('users/:id/governance')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async updateUserGovernance(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateUserGovernanceDto,
  ) {
    return this.governanceService.updateUserGovernance(actor, id, dto);
  }

  /**
   * Manually marks or revokes a student account's verified email status.
   */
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

  /**
   * Lists student ID verification submissions, optionally filtered by verification status.
   */
  @Get('student-verifications')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listStudentVerifications(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('status') status?: string,
  ) {
    return this.governanceService.listStudentVerifications(actor, status);
  }

  /**
   * Approves, rejects, or expires a student's ID verification submission and syncs their verification status.
   */
  @Patch('student-verifications/:userId')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async reviewStudentVerification(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('userId') userId: string,
    @Body() dto: ReviewStudentVerificationDto,
  ) {
    return this.governanceService.reviewStudentVerification(actor, userId, dto);
  }

  /**
   * Revokes either one specific session or all active sessions belonging to the target user.
   */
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

  /**
   * Assigns a staff/admin RBAC role and optional university scope to a user (restricted to ADMIN/SUPER_ADMIN).
   */
  @Patch('users/:id/role')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async assignStaffRole(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AssignStaffRoleDto,
  ) {
    return this.governanceService.assignStaffRole(actor, id, dto);
  }

  /**
   * Lists agency organizations with owner info and member/contract/job counts.
   */
  @Get('agencies')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR', 'FINANCE_OPERATOR')
  async listAgencies(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('search') search?: string,
  ) {
    return this.governanceService.listAgencies(actor, search);
  }

  /**
   * Sets or removes the verified badge on an agency organization (global admins only).
   */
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

  /**
   * Lists universities, institutional domains, and user/job/complaint counts (campus-scoped for CAMPUS_ADMIN).
   */
  @Get('universities')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listUniversities(@CurrentUser() actor: AuthenticatedUser) {
    return this.governanceService.listUniversities(actor);
  }

  /**
   * Approves, suspends, or updates the onboarding status of a university record.
   */
  @Patch('universities/:id/status')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async updateUniversityStatus(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateUniversityStatusDto,
  ) {
    return this.governanceService.updateUniversityStatus(actor, id, dto);
  }

  /**
   * Registers an institutional email domain under a university for domain-based student auto-verification.
   */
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

  /**
   * Lists marketplace jobs filtered by optional search query and job status.
   */
  @Get('jobs')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listJobs(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('search') search?: string,
    @Query('status') status?: string,
  ) {
    return this.governanceService.listJobs(actor, search, status);
  }

  /**
   * Lists marketplace service listings along with packages and seller summaries.
   */
  @Get('services')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listServices(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('search') search?: string,
    @Query('status') status?: string,
  ) {
    return this.governanceService.listServices(actor, search, status);
  }

  /**
   * Lists recent marketplace reviews for moderation review.
   */
  @Get('reviews')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listReviews(@CurrentUser() actor: AuthenticatedUser) {
    return this.governanceService.listReviews(actor);
  }

  /**
   * Lists recent freelancer portfolio projects with owner metadata for moderation review.
   */
  @Get('portfolios')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listPortfolios(@CurrentUser() actor: AuthenticatedUser) {
    return this.governanceService.listPortfolioProjects(actor);
  }

  /**
   * Moderates or restores a job, service listing, review, or portfolio project with an audit log entry.
   */
  @Post('moderate')
  @HttpCode(HttpStatus.OK)
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async moderateEntity(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() dto: ModerateMarketplaceEntityDto,
  ) {
    return this.governanceService.moderateMarketplaceEntity(actor, dto);
  }

  /**
   * Lists all marketplace categories, their skills, and job counts.
   */
  @Get('categories')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listCategories() {
    return this.governanceService.listCategories();
  }

  /**
   * Creates or updates a marketplace category and links any supplied skills to it.
   */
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

  /**
   * Lists contracts filtered by status and title search, restricted to campus scope for CAMPUS_ADMIN.
   */
  @Get('contracts')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async listContracts(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('status') status?: string,
    @Query('search') search?: string,
  ) {
    return this.governanceService.listContracts(actor, status, search);
  }

  /**
   * Fetches full contract details including milestones, deliverables, payments, disputes, and invoices.
   */
  @Get('contracts/:id')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR', 'SUPPORT_OPERATOR')
  async getContractDetail(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.governanceService.getContractDetail(actor, id);
  }

  /**
   * Lists support tickets, optionally filtered by ticket status.
   */
  @Get('tickets')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR', 'FINANCE_OPERATOR')
  async listTickets(
    @CurrentUser() actor: AuthenticatedUser,
    @Query('status') status?: string,
  ) {
    return this.governanceService.listSupportTickets(actor, status);
  }

  /**
   * Updates support ticket status, priority, assignee, or resolution notes.
   */
  @Patch('tickets/:id')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR', 'FINANCE_OPERATOR')
  async updateTicket(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateSupportTicketDto,
  ) {
    return this.governanceService.updateSupportTicket(actor, id, dto);
  }

  /**
   * Lists user-submitted abuse and content reports, optionally filtered by review status.
   */
  @Get('reports')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR')
  async listReports(@Query('status') status?: string) {
    return this.governanceService.listContentReports(status);
  }

  /**
   * Records an admin resolution status and note for a content report.
   */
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

  /**
   * Aggregates active sessions, failed webhooks/payments, restricted users, and security-sensitive audit events.
   */
  @Get('security')
  @Roles('ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR', 'FINANCE_OPERATOR')
  async getSecurityOverview(@CurrentUser() actor: AuthenticatedUser) {
    return this.governanceService.listSecurityOverview(actor);
  }

  /**
   * Queries paginated immutable admin/platform audit log entries with optional action, target, and text filters.
   */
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

  /**
   * Returns merged platform settings and feature flags (default values overlaid with saved database records).
   */
  @Get('settings')
  @Roles('ADMIN', 'SUPER_ADMIN', 'FINANCE_OPERATOR')
  async getSettings(@CurrentUser() actor: AuthenticatedUser) {
    return this.governanceService.getPlatformSettings(actor);
  }

  /**
   * Creates or updates a platform setting or feature flag (non-secret configuration values only).
   */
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
  /** Injects governance service for persisting tickets and content reports. */
  constructor(private readonly governanceService: AdminGovernanceService) {}

  /**
   * Allows any signed-in user to submit a support ticket scoped to their university and optional contract.
   */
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

  /**
   * Allows any signed-in user to report a user, job, service, review, or portfolio item for moderation.
   */
  @Post('reports')
  async createReport(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateContentReportDto,
  ) {
    return this.governanceService.createContentReport(user.sub, dto);
  }
}
