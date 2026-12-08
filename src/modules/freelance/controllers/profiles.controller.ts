import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import { OptionalJwtAuthGuard } from '../../iam/guards/optional-jwt-auth.guard.js';
import { CurrentUser } from '../../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';
import { ProfilesService } from '../services/profiles.service.js';
import {
  ListTalentQueryDto,
  PublishFreelancerProfileDto,
  SaveTalentDto,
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

  @Post('profiles/freelancer/publish')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async publishFreelancerProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: PublishFreelancerProfileDto,
  ) {
    return this.profilesService.updatePublishState(user.sub, dto);
  }

  @Put('profiles/client')
  @UseGuards(JwtAuthGuard)
  async upsertClientProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpsertClientProfileDto,
  ) {
    return this.profilesService.upsertClientProfile(user.sub, dto);
  }

  @Get('analytics/me')
  @UseGuards(JwtAuthGuard)
  async getMyAnalytics(@CurrentUser() user: AuthenticatedUser) {
    return this.profilesService.getMyAnalytics(user.sub);
  }

  @Get('reviews/me')
  @UseGuards(JwtAuthGuard)
  async getMyReviews(@CurrentUser() user: AuthenticatedUser) {
    return this.profilesService.getMyReviews(user.sub);
  }

  @Get('talent')
  @UseGuards(OptionalJwtAuthGuard)
  async listPublicTalent(
    @Query() query: ListTalentQueryDto,
    @CurrentUser() user?: AuthenticatedUser | null,
  ) {
    return this.profilesService.listPublicTalent(query, user?.universityId ?? null);
  }

  // Declared before talent/:userId so /talent/saved never collides with :userId
  @Get('talent/saved')
  @UseGuards(JwtAuthGuard)
  async listSavedTalent(@CurrentUser() user: AuthenticatedUser) {
    return this.profilesService.listSavedTalent(user.sub);
  }

  @Post('talent/:userId/save')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async saveTalent(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId') freelancerUserId: string,
    @Body() dto: SaveTalentDto,
  ) {
    return this.profilesService.saveTalent(user.sub, freelancerUserId, dto?.note);
  }

  @Delete('talent/:userId/save')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async unsaveTalent(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId') freelancerUserId: string,
  ) {
    return this.profilesService.unsaveTalent(user.sub, freelancerUserId);
  }

  @Get('profile/public/:slugOrUserId')
  @UseGuards(OptionalJwtAuthGuard)
  async getPublicPortfolioProfile(
    @Param('slugOrUserId') slugOrUserId: string,
    @CurrentUser() user?: AuthenticatedUser | null,
  ) {
    return this.profilesService.getPublicTalentByUserId(slugOrUserId, user ?? null);
  }

  @Get('talent/:userId')
  @UseGuards(OptionalJwtAuthGuard)
  async getPublicTalentByUserId(
    @Param('userId') userId: string,
    @CurrentUser() user?: AuthenticatedUser | null,
  ) {
    return this.profilesService.getPublicTalentByUserId(userId, user ?? null);
  }
}
