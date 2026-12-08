import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../iam/guards/jwt-auth.guard.js';
import { JwtAuthGuard } from '../iam/guards/jwt-auth.guard.js';
import { CircleService } from './circle.service.js';
import {
  BlockUserDto,
  CursorMessagesQueryDto,
  EditCircleMessageDto,
  FilesQueryDto,
  ForwardMessageDto,
  MarkReadDto,
  RegisterCircleDeviceDto,
  ReverseLocationQueryDto,
  SaveMessageDto,
  SearchCircleQueryDto,
  SearchLocationQueryDto,
  SendCircleMessageDto,
  SendLocationShareDto,
  ToggleReactionDto,
  UpdateCirclePreferencesDto,
  UpdateCircleProfileDto,
  UpdateConversationStateDto,
  UpsertDraftDto,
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

  @Patch('conversations/:channelId/state')
  updateConversationState(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: UpdateConversationStateDto,
  ) {
    return this.circleService.updateConversationState(user.sub, channelId, body);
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

  @Post('conversations/:channelId/messages')
  sendMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: SendCircleMessageDto,
  ) {
    return this.circleService.sendMessage(user.sub, channelId, body);
  }

  @Get('conversations/:channelId/pins')
  listChannelPins(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
  ) {
    return this.circleService.listChannelPins(user.sub, channelId);
  }

  @Post('conversations/:channelId/read')
  markRead(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: MarkReadDto,
  ) {
    return this.circleService.markMessageRead(user.sub, channelId, body.messageId);
  }

  @Get('conversations/:channelId/draft')
  getDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
  ) {
    return this.circleService.getDraft(user.sub, channelId);
  }

  @Put('conversations/:channelId/draft')
  upsertDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: UpsertDraftDto,
  ) {
    return this.circleService.upsertDraft(
      user.sub,
      channelId,
      body.content,
      body.replyToId,
    );
  }

  @Post('messages/:messageId/reactions')
  toggleReaction(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
    @Body() body: ToggleReactionDto,
  ) {
    return this.circleService.toggleReaction(user.sub, messageId, body.emoji);
  }

  @Post('messages/:messageId/pin')
  pinMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
  ) {
    return this.circleService.pinMessage(user.sub, messageId);
  }

  @Delete('messages/:messageId/pin')
  unpinMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
  ) {
    return this.circleService.unpinMessage(user.sub, messageId);
  }

  @Get('saved')
  listSavedMessages(@CurrentUser() user: AuthenticatedUser) {
    return this.circleService.listSavedMessages(user.sub);
  }

  @Post('messages/:messageId/save')
  saveMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
    @Body() body: SaveMessageDto,
  ) {
    return this.circleService.saveMessage(user.sub, messageId, body?.note);
  }

  @Delete('messages/:messageId/save')
  unsaveMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
  ) {
    return this.circleService.unsaveMessage(user.sub, messageId);
  }

  @Patch('messages/:messageId')
  editMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
    @Body() body: EditCircleMessageDto,
  ) {
    return this.circleService.editMessage(user, messageId, body.content);
  }

  @Delete('messages/:messageId')
  deleteMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
  ) {
    return this.circleService.deleteMessage(user, messageId);
  }

  @Get('files')
  listFiles(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: FilesQueryDto,
  ) {
    return this.circleService.listFiles(
      user.sub,
      query.channelId,
      query.fileType,
      query.limit ?? 60,
    );
  }

  @Post('messages/:messageId/forward')
  forwardMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
    @Body() body: ForwardMessageDto,
  ) {
    return this.circleService.forwardMessage(
      user.sub,
      messageId,
      body.targetChannelId,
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

  @Get('locations/search')
  searchLocations(@Query() query: SearchLocationQueryDto) {
    return this.circleService.searchLocations(query.q, query.limit ?? 8);
  }

  @Get('locations/reverse')
  reverseLocation(@Query() query: ReverseLocationQueryDto) {
    return this.circleService.reverseLocation(query.lat, query.lng);
  }

  @Get('locations/me')
  detectMyLocation(@Req() req: Request) {
    const forwarded = req.headers['x-forwarded-for'];
    const rawIp = Array.isArray(forwarded)
      ? forwarded[0]
      : typeof forwarded === 'string'
        ? forwarded
        : req.ip;
    return this.circleService.detectMyLocationByIp(rawIp);
  }

  @Post('locations/send')
  sendLocationShare(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SendLocationShareDto,
  ) {
    return this.circleService.sendLocationShare(user.sub, dto);
  }
}
