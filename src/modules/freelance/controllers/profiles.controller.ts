/**
 * @file profiles.controller.ts
 * @description Exposes HTTP endpoints for freelancer/client profiles, analytics, reviews, public talent directory discovery, and talent bookmarking in Northstar Campus.
 * @architecture Mounted at `/freelance` inside `FreelanceModule`, mixes `JwtAuthGuard` for account-private mutations with `OptionalJwtAuthGuard` for public/campus-aware talent browsing, and delegates to `ProfilesService`.
 */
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

/**
 * Manages freelancer and client profile setup, publishing state, personal analytics/reviews,
 * public talent discovery, and saved-talent shortlists.
 */
@Controller('freelance')
export class ProfilesController {
  /** Injects the profiles and talent directory service. */
  constructor(private readonly profilesService: ProfilesService) {}

  /** Returns both the freelancer and client profiles owned by the signed-in user. */
  @Get('profiles/me')
  @UseGuards(JwtAuthGuard)
  async getMyProfiles(@CurrentUser() user: AuthenticatedUser) {
    return this.profilesService.getMyProfiles(user.sub);
  }

  /** Creates or updates the signed-in user's freelancer profile, skills, rates, and visibility preferences. */
  @Put('profiles/freelancer')
  @UseGuards(JwtAuthGuard)
  async upsertFreelancerProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpsertFreelancerProfileDto,
  ) {
    return this.profilesService.upsertFreelancerProfile(user.sub, dto);
  }

  /** Updates the published state and visibility scope (`PUBLIC`, `CAMPUS_ONLY`, `PRIVATE`) of the user's freelancer profile. */
  @Post('profiles/freelancer/publish')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async publishFreelancerProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: PublishFreelancerProfileDto,
  ) {
    return this.profilesService.updatePublishState(user.sub, dto);
  }

  /** Creates or updates the signed-in user's client/company hiring profile. */
  @Put('profiles/client')
  @UseGuards(JwtAuthGuard)
  async upsertClientProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpsertClientProfileDto,
  ) {
    return this.profilesService.upsertClientProfile(user.sub, dto);
  }

  /** Fetches freelance earnings, proposal, and contract analytics for the signed-in user. */
  @Get('analytics/me')
  @UseGuards(JwtAuthGuard)
  async getMyAnalytics(@CurrentUser() user: AuthenticatedUser) {
    return this.profilesService.getMyAnalytics(user.sub);
  }

  /** Lists contract reviews received by the signed-in user. */
  @Get('reviews/me')
  @UseGuards(JwtAuthGuard)
  async getMyReviews(@CurrentUser() user: AuthenticatedUser) {
    return this.profilesService.getMyReviews(user.sub);
  }

  /**
   * Lists public/campus-visible talent profiles with filters and pagination.
   * Uses `OptionalJwtAuthGuard` so guests see global talent while signed-in users also match campus-only talent in their university.
   */
  @Get('talent')
  @UseGuards(OptionalJwtAuthGuard)
  async listPublicTalent(
    @Query() query: ListTalentQueryDto,
    @CurrentUser() user?: AuthenticatedUser | null,
  ) {
    return this.profilesService.listPublicTalent(query, user?.universityId ?? null);
  }

  // Declared before talent/:userId so /talent/saved never collides with :userId
  /** Lists freelancer profiles bookmarked by the signed-in user. */
  @Get('talent/saved')
  @UseGuards(JwtAuthGuard)
  async listSavedTalent(@CurrentUser() user: AuthenticatedUser) {
    return this.profilesService.listSavedTalent(user.sub);
  }

  /** Bookmarks a freelancer profile to the signed-in user's saved talent list with an optional note. */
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

  /** Removes a freelancer profile from the signed-in user's saved talent list. */
  @Delete('talent/:userId/save')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async unsaveTalent(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId') freelancerUserId: string,
  ) {
    return this.profilesService.unsaveTalent(user.sub, freelancerUserId);
  }

  /** Fetches a freelancer's public portfolio profile by custom URL slug or user ID (viewer context is optional). */
  @Get('profile/public/:slugOrUserId')
  @UseGuards(OptionalJwtAuthGuard)
  async getPublicPortfolioProfile(
    @Param('slugOrUserId') slugOrUserId: string,
    @CurrentUser() user?: AuthenticatedUser | null,
  ) {
    return this.profilesService.getPublicTalentByUserId(slugOrUserId, user ?? null);
  }

  /** Fetches a freelancer's public talent profile by user ID, respecting campus/public visibility rules. */
  @Get('talent/:userId')
  @UseGuards(OptionalJwtAuthGuard)
  async getPublicTalentByUserId(
    @Param('userId') userId: string,
    @CurrentUser() user?: AuthenticatedUser | null,
  ) {
    return this.profilesService.getPublicTalentByUserId(userId, user ?? null);
  }
}
