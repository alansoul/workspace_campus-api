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

@Controller('circle/status')
@UseGuards(JwtAuthGuard)
export class CircleStatusController {
  constructor(private readonly statusService: CircleStatusService) {}

  @Get('feed')
  getStatusFeed(@CurrentUser() user: AuthenticatedUser) {
    return this.statusService.getStatusFeed(user.sub);
  }

  @Post()
  createStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateCircleStatusDto,
  ) {
    return this.statusService.createStatus(user.sub, body);
  }

  @Patch(':statusId')
  updateStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('statusId') statusId: string,
    @Body() body: UpdateCircleStatusDto,
  ) {
    return this.statusService.updateStatus(user.sub, statusId, body);
  }

  @Post(':statusId/view')
  markViewed(
    @CurrentUser() user: AuthenticatedUser,
    @Param('statusId') statusId: string,
  ) {
    return this.statusService.markStatusViewed(user.sub, statusId);
  }

  @Delete(':statusId')
  deleteStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('statusId') statusId: string,
  ) {
    return this.statusService.deleteStatus(user.sub, statusId);
  }

  @Post('mute/:targetUserId')
  muteAuthor(
    @CurrentUser() user: AuthenticatedUser,
    @Param('targetUserId') targetUserId: string,
  ) {
    return this.statusService.muteAuthor(user.sub, targetUserId);
  }

  @Delete('mute/:targetUserId')
  unmuteAuthor(
    @CurrentUser() user: AuthenticatedUser,
    @Param('targetUserId') targetUserId: string,
  ) {
    return this.statusService.unmuteAuthor(user.sub, targetUserId);
  }
}
