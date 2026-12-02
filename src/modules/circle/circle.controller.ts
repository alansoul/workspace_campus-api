import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../iam/guards/jwt-auth.guard.js';
import { JwtAuthGuard } from '../iam/guards/jwt-auth.guard.js';
import { CircleService } from './circle.service.js';
import {
  BlockUserDto,
  CursorMessagesQueryDto,
  RegisterCircleDeviceDto,
  SearchCircleQueryDto,
  UpdateCirclePreferencesDto,
  UpdateCircleProfileDto,
} from './dto/circle.dto.js';

@Controller('circle')
@UseGuards(JwtAuthGuard)
export class CircleController {
  constructor(private readonly circleService: CircleService) {}

  @Get('me')
  getMe(@CurrentUser() user: AuthenticatedUser) {
    return this.circleService.getMe(user.sub);
  }

  @Get('users/:id')
  getPublicProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') targetUserId: string,
  ) {
    return this.circleService.getPublicProfile(user.sub, targetUserId);
  }

  @Patch('profile')
  updateProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateCircleProfileDto,
  ) {
    return this.circleService.updateProfile(user.sub, body);
  }

  @Patch('preferences')
  updatePreferences(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateCirclePreferencesDto,
  ) {
    return this.circleService.updatePreferences(user.sub, body);
  }

  @Get('devices')
  listDevices(@CurrentUser() user: AuthenticatedUser) {
    return this.circleService.listDevices(user.sub);
  }

  @Post('devices')
  registerDevice(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RegisterCircleDeviceDto,
  ) {
    return this.circleService.registerDevice(user.sub, body);
  }

  @Delete('devices/:id')
  revokeDevice(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') deviceId: string,
  ) {
    return this.circleService.revokeDevice(user.sub, deviceId);
  }

  @Get('blocks')
  listBlockedUsers(@CurrentUser() user: AuthenticatedUser) {
    return this.circleService.listBlockedUsers(user.sub);
  }

  @Post('blocks/:userId')
  blockUser(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId') targetUserId: string,
    @Body() body: BlockUserDto,
  ) {
    return this.circleService.blockUser(user.sub, targetUserId, body?.reason);
  }

  @Delete('blocks/:userId')
  unblockUser(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId') targetUserId: string,
  ) {
    return this.circleService.unblockUser(user.sub, targetUserId);
  }

  @Get('conversations')
  listConversations(@CurrentUser() user: AuthenticatedUser) {
    return this.circleService.listConversations(user.sub);
  }

  @Get('conversations/:channelId/messages')
  getConversationMessages(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Query() query: CursorMessagesQueryDto,
  ) {
    return this.circleService.getConversationMessages(
      user.sub,
      channelId,
      query.cursor,
      query.limit ?? 30,
    );
  }

  @Get('search/messages')
  searchMessages(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: SearchCircleQueryDto,
  ) {
    return this.circleService.searchMessages(
      user.sub,
      query.q,
      query.channelId,
      query.limit ?? 25,
    );
  }

  @Get('search/users')
  searchUsers(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: SearchCircleQueryDto,
  ) {
    return this.circleService.searchUsers(user.sub, query.q, query.limit ?? 20);
  }
}
