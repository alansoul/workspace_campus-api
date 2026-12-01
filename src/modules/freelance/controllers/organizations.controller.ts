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

@Controller('organizations')
@UseGuards(JwtAuthGuard)
export class OrganizationsController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Post()
  async createOrganization(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateOrganizationDto,
  ) {
    return this.organizationsService.createOrganization(user.sub, dto);
  }

  @Get('mine')
  async listMyOrganizations(@CurrentUser() user: AuthenticatedUser) {
    return this.organizationsService.listMyOrganizations(user.sub);
  }

  @Get(':orgId')
  async getOrganizationDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orgId') orgId: string,
  ) {
    return this.organizationsService.getOrganizationDetail(orgId, user.sub);
  }

  @Get(':orgId/overview')
  async getOrganizationOverview(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orgId') orgId: string,
  ) {
    return this.organizationsService.getOrganizationOverview(orgId, user.sub);
  }

  @Patch(':orgId')
  async updateOrganization(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orgId') orgId: string,
    @Body() dto: UpdateOrganizationDto,
  ) {
    return this.organizationsService.updateOrganization(orgId, user.sub, dto);
  }

  @Post(':orgId/members')
  async inviteMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('orgId') orgId: string,
    @Body() dto: InviteOrganizationMemberDto,
  ) {
    return this.organizationsService.inviteMember(orgId, user.sub, dto);
  }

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
