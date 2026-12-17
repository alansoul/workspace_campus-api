/**
 * @file organizations.controller.ts
 * @description Exposes HTTP endpoints for creating and managing freelance agency/team organizations and their members in Northstar Campus.
 * @architecture Mounted at `/organizations` inside `FreelanceModule`, guarded by `JwtAuthGuard`, and delegates all operations to `OrganizationsService`.
 */
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';
import { OrganizationsService } from '../services/organizations.service.js';
import {
  CreateOrganizationDto,
  InviteOrganizationMemberDto,
  UpdateOrganizationDto,
  UpdateOrganizationMemberDto,
} from '../dto/profiles-organizations.dto.js';

/**
 * Manages agency and team organizations used by freelancers or clients to collaborate,
 * share revenue, and submit/manage work under a shared organization identity.
 */
@Controller('organizations')
@UseGuards(JwtAuthGuard)
export class OrganizationsController {
  /** Injects the organizations service. */
  constructor(private readonly organizationsService: OrganizationsService) {}

  /** Creates a new freelance organization with the signed-in user as its founding member. */
  @Post()
  async createOrganization(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateOrganizationDto,
  ) {
    return this.organizationsService.createOrganization(user.sub, dto);
  }

  /** Lists all organizations that the signed-in user belongs to. */
  @Get('mine')
  async listMyOrganizations(@CurrentUser() user: AuthenticatedUser) {
    return this.organizationsService.listMyOrganizations(user.sub);
  }

  /** Retrieves full details and membership info for a specific organization. */
  @Get(':orgId')
  async getOrganizationDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orgId') orgId: string,
  ) {
    return this.organizationsService.getOrganizationDetail(orgId, user.sub);
  }

  /** Returns summary metrics and activity overview for an organization. */
  @Get(':orgId/overview')
  async getOrganizationOverview(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orgId') orgId: string,
  ) {
    return this.organizationsService.getOrganizationOverview(orgId, user.sub);
  }

  /** Updates an organization's profile metadata such as name, description, logo, website, or specializations. */
  @Patch(':orgId')
  async updateOrganization(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orgId') orgId: string,
    @Body() dto: UpdateOrganizationDto,
  ) {
    return this.organizationsService.updateOrganization(orgId, user.sub, dto);
  }

  /** Invites a user (by user ID or email) to join an organization with a role and optional revenue share. */
  @Post(':orgId/members')
  async inviteMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orgId') orgId: string,
    @Body() dto: InviteOrganizationMemberDto,
  ) {
    return this.organizationsService.inviteMember(orgId, user.sub, dto);
  }

  /** Updates an existing organization member's role, membership status, or revenue share in basis points. */
  @Patch(':orgId/members/:memberId')
  async updateMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orgId') orgId: string,
    @Param('memberId') memberId: string,
    @Body() dto: UpdateOrganizationMemberDto,
  ) {
    return this.organizationsService.updateMember(orgId, user.sub, memberId, dto);
  }
}
