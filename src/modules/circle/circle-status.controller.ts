/**
 * @file circle-status.controller.ts
 * @description HTTP endpoints for Circle's 24-hour ephemeral Status updates (stories): viewing the feed, posting, editing, marking views, deleting, and muting authors.
 * @architecture Mounted at `/circle/status` behind `JwtAuthGuard`; delegates all business logic and real-time broadcasts to `CircleStatusService`.
 */
import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../iam/guards/jwt-auth.guard.js';
import { JwtAuthGuard } from '../iam/guards/jwt-auth.guard.js';
import { CircleStatusService } from './circle-status.service.js';
import {
  CreateCircleStatusDto,
  UpdateCircleStatusDto,
} from './dto/circle.dto.js';

/**
 * Controller exposing authenticated routes for 24-hour Circle status stories.
 * Every route reads the caller's user ID (`user.sub`) from the verified JWT.
 */
@Controller('circle/status')
@UseGuards(JwtAuthGuard)
export class CircleStatusController {
  constructor(private readonly statusService: CircleStatusService) {}

  /**
   * Returns the caller's active status updates along with peer stories grouped
   * into `recent`, `viewed`, and `muted` buckets.
   */
  @Get('feed')
  getStatusFeed(@CurrentUser() user: AuthenticatedUser) {
    return this.statusService.getStatusFeed(user.sub);
  }

  /**
   * Publishes a new 24-hour text, image, or video status update for the caller.
   */
  @Post()
  createStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateCircleStatusDto,
  ) {
    return this.statusService.createStatus(user.sub, body);
  }

  /**
   * Updates the text, background color, or privacy scope of an existing status owned by the caller.
   */
  @Patch(':statusId')
  updateStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('statusId') statusId: string,
    @Body() body: UpdateCircleStatusDto,
  ) {
    return this.statusService.updateStatus(user.sub, statusId, body);
  }

  /**
   * Records that the caller has viewed a peer's status update (used for seen rings and viewer counts).
   */
  @Post(':statusId/view')
  markViewed(
    @CurrentUser() user: AuthenticatedUser,
    @Param('statusId') statusId: string,
  ) {
    return this.statusService.markStatusViewed(user.sub, statusId);
  }

  /**
   * Permanently deletes a status update owned by the caller.
   */
  @Delete(':statusId')
  deleteStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('statusId') statusId: string,
  ) {
    return this.statusService.deleteStatus(user.sub, statusId);
  }

  /**
   * Mutes a peer's status updates so their future stories appear under the collapsed `muted` section.
   */
  @Post('mute/:targetUserId')
  muteAuthor(
    @CurrentUser() user: AuthenticatedUser,
    @Param('targetUserId') targetUserId: string,
  ) {
    return this.statusService.muteAuthor(user.sub, targetUserId);
  }

  /**
   * Unmutes a previously muted peer's status updates.
   */
  @Delete('mute/:targetUserId')
  unmuteAuthor(
    @CurrentUser() user: AuthenticatedUser,
    @Param('targetUserId') targetUserId: string,
  ) {
    return this.statusService.unmuteAuthor(user.sub, targetUserId);
  }
}
