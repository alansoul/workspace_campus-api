import { Body, Controller, Get, Param, Put, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import { OptionalJwtAuthGuard } from '../../iam/guards/optional-jwt-auth.guard.js';
import { CurrentUser } from '../../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';
import { ProfilesService } from '../services/profiles.service.js';
import {
  ListTalentQueryDto,
  UpsertClientProfileDto,
  UpsertFreelancerProfileDto,
} from '../dto/profiles-organizations.dto.js';

@Controller('freelance')
export class ProfilesController {
  constructor(private readonly profilesService: ProfilesService) {}

  @Get('profiles/me')
  @UseGuards(JwtAuthGuard)
  async getMyProfiles(@CurrentUser() user: AuthenticatedUser) {
    return this.profilesService.getMyProfiles(user.sub);
  }

  @Put('profiles/freelancer')
  @UseGuards(JwtAuthGuard)
  async upsertFreelancerProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpsertFreelancerProfileDto,
  ) {
    return this.profilesService.upsertFreelancerProfile(user.sub, dto);
  }

  @Put('profiles/client')
  @UseGuards(JwtAuthGuard)
  async upsertClientProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpsertClientProfileDto,
  ) {
    return this.profilesService.upsertClientProfile(user.sub, dto);
  }

  @Get('talent')
  @UseGuards(OptionalJwtAuthGuard)
  async listPublicTalent(
    @Query() query: ListTalentQueryDto,
    @CurrentUser() user?: AuthenticatedUser | null,
  ) {
    return this.profilesService.listPublicTalent(query, user?.universityId ?? null);
  }

  @Get('talent/:userId')
  async getPublicTalentByUserId(@Param('userId') userId: string) {
    return this.profilesService.getPublicTalentByUserId(userId);
  }
}
