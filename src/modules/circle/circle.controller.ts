/**
 * @file circle.controller.ts
 * @description Core HTTP controller for Circle messaging: profile, privacy preferences, devices, blocks, conversations, messages, pins, drafts, saved items, search, and location sharing.
 * @architecture Mounted at `/circle` behind `JwtAuthGuard`; delegates all database, cache, and WebSocket operations to `CircleService`.
 */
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

/**
 * Primary Circle REST controller exposing authenticated endpoints for user
 * messaging, conversation state, search, and location sharing.
 */
@Controller('circle')
@UseGuards(JwtAuthGuard)
export class CircleController {
  constructor(private readonly circleService: CircleService) {}

  /**
   * Returns the signed-in user's profile, live presence, Circle preferences, and account counts.
   */
  @Get('me')
  getMe(@CurrentUser() user: AuthenticatedUser) {
    return this.circleService.getMe(user.sub);
  }

  /**
   * Returns a peer user's public profile with presence/avatar fields masked per their privacy settings and block state.
   */
  @Get('users/:id')
  getPublicProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') targetUserId: string,
  ) {
    return this.circleService.getPublicProfile(user.sub, targetUserId);
  }

  /**
   * Updates the signed-in user's display name, bio, avatar, and/or live presence status.
   */
  @Patch('profile')
  updateProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateCircleProfileDto,
  ) {
    return this.circleService.updateProfile(user.sub, body);
  }

  /**
   * Updates the signed-in user's Circle privacy, read-receipt, notification, and quiet-hours preferences.
   */
  @Patch('preferences')
  updatePreferences(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: UpdateCirclePreferencesDto,
  ) {
    return this.circleService.updatePreferences(user.sub, body);
  }

  /**
   * Lists all active (non-revoked) devices registered by the signed-in user.
   */
  @Get('devices')
  listDevices(@CurrentUser() user: AuthenticatedUser) {
    return this.circleService.listDevices(user.sub);
  }

  /**
   * Registers or refreshes a client device and optional push notification token for the signed-in user.
   */
  @Post('devices')
  registerDevice(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: RegisterCircleDeviceDto,
  ) {
    return this.circleService.registerDevice(user.sub, body);
  }

  /**
   * Marks one of the signed-in user's registered devices as revoked.
   */
  @Delete('devices/:id')
  revokeDevice(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') deviceId: string,
  ) {
    return this.circleService.revokeDevice(user.sub, deviceId);
  }

  /**
   * Lists all users currently blocked by the signed-in user.
   */
  @Get('blocks')
  listBlockedUsers(@CurrentUser() user: AuthenticatedUser) {
    return this.circleService.listBlockedUsers(user.sub);
  }

  /**
   * Blocks a target user so neither party can message or view each other's presence in Circle.
   */
  @Post('blocks/:userId')
  blockUser(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId') targetUserId: string,
    @Body() body: BlockUserDto,
  ) {
    return this.circleService.blockUser(user.sub, targetUserId, body?.reason);
  }

  /**
   * Removes an existing block against a target user.
   */
  @Delete('blocks/:userId')
  unblockUser(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId') targetUserId: string,
  ) {
    return this.circleService.unblockUser(user.sub, targetUserId);
  }

  /**
   * Lists the signed-in user's non-community channels and direct conversations with unread counts and per-user state.
   */
  @Get('conversations')
  listConversations(@CurrentUser() user: AuthenticatedUser) {
    return this.circleService.listConversations(user.sub);
  }

  /**
   * Updates per-user conversation flags (pin, favorite, archive, mute, or chat theme) for a channel.
   */
  @Patch('conversations/:channelId/state')
  updateConversationState(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: UpdateConversationStateDto,
  ) {
    return this.circleService.updateConversationState(user.sub, channelId, body);
  }

  /**
   * Fetches a cursor-paginated slice of top-level messages in a conversation (oldest-to-newest within the page).
   */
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

  /**
   * Sends a new message or attachment to a conversation and broadcasts it over WebSockets.
   */
  @Post('conversations/:channelId/messages')
  sendMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: SendCircleMessageDto,
  ) {
    return this.circleService.sendMessage(user.sub, channelId, body);
  }

  /**
   * Lists all pinned non-deleted messages in a conversation.
   */
  @Get('conversations/:channelId/pins')
  listChannelPins(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
  ) {
    return this.circleService.listChannelPins(user.sub, channelId);
  }

  /**
   * Records that the signed-in user has read up to a given message ID in a conversation.
   */
  @Post('conversations/:channelId/read')
  markRead(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: MarkReadDto,
  ) {
    return this.circleService.markMessageRead(user.sub, channelId, body.messageId);
  }

  /**
   * Retrieves the signed-in user's saved unsent message draft for a conversation, if any.
   */
  @Get('conversations/:channelId/draft')
  getDraft(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
  ) {
    return this.circleService.getDraft(user.sub, channelId);
  }

  /**
   * Saves, updates, or clears (when empty) the signed-in user's draft for a conversation.
   */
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

  /**
   * Adds or removes an emoji reaction from the signed-in user on a message and broadcasts the updated counts.
   */
  @Post('messages/:messageId/reactions')
  toggleReaction(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
    @Body() body: ToggleReactionDto,
  ) {
    return this.circleService.toggleReaction(user.sub, messageId, body.emoji);
  }

  /**
   * Pins a message in its conversation and broadcasts the pin state change.
   */
  @Post('messages/:messageId/pin')
  pinMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
  ) {
    return this.circleService.pinMessage(user.sub, messageId);
  }

  /**
   * Unpins a message from its conversation and broadcasts the change.
   */
  @Delete('messages/:messageId/pin')
  unpinMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
  ) {
    return this.circleService.unpinMessage(user.sub, messageId);
  }

  /**
   * Lists all messages bookmarked to Saved Messages by the signed-in user.
   */
  @Get('saved')
  listSavedMessages(@CurrentUser() user: AuthenticatedUser) {
    return this.circleService.listSavedMessages(user.sub);
  }

  /**
   * Bookmarks a message (with an optional personal note) to the signed-in user's Saved Messages.
   */
  @Post('messages/:messageId/save')
  saveMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
    @Body() body: SaveMessageDto,
  ) {
    return this.circleService.saveMessage(user.sub, messageId, body?.note);
  }

  /**
   * Removes a message from the signed-in user's Saved Messages.
   */
  @Delete('messages/:messageId/save')
  unsaveMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
  ) {
    return this.circleService.unsaveMessage(user.sub, messageId);
  }

  /**
   * Edits the text of a message sent by the signed-in user and emits a real-time edit event.
   */
  @Patch('messages/:messageId')
  editMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
    @Body() body: EditCircleMessageDto,
  ) {
    return this.circleService.editMessage(user, messageId, body.content);
  }

  /**
   * Soft-deletes a message (if permitted) and emits a real-time deletion event.
   */
  @Delete('messages/:messageId')
  deleteMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('messageId') messageId: string,
  ) {
    return this.circleService.deleteMessage(user, messageId);
  }

  /**
   * Lists shared files and media attachments across a specific channel or all accessible conversations.
   */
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

  /**
   * Copies an existing message (and any attachment/metadata) into another accessible conversation.
   */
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

  /**
   * Searches messages across a specific channel or all accessible channels using MongoDB text search or Postgres fallback.
   */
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

  /**
   * Searches active Circle users by full name or username while excluding self and blocked accounts.
   */
  @Get('search/users')
  searchUsers(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: SearchCircleQueryDto,
  ) {
    return this.circleService.searchUsers(user.sub, query.q, query.limit ?? 20);
  }

  /**
   * Searches campus landmarks, pasted coordinates/map URLs, and external geocoding providers.
   */
  @Get('locations/search')
  searchLocations(@Query() query: SearchLocationQueryDto) {
    return this.circleService.searchLocations(query.q, query.limit ?? 8);
  }

  /**
   * Converts a latitude/longitude coordinate pair into a readable label and street address.
   */
  @Get('locations/reverse')
  reverseLocation(@Query() query: ReverseLocationQueryDto) {
    return this.circleService.reverseLocation(query.lat, query.lng);
  }

  /**
   * Estimates the caller's coarse city-level location from their client IP address as a GPS fallback.
   */
  @Get('locations/me')
  detectMyLocation(@Req() req: Request) {
    // Prefer X-Forwarded-For when running behind a reverse proxy or load balancer.
    const forwarded = req.headers['x-forwarded-for'];
    const rawIp = Array.isArray(forwarded)
      ? forwarded[0]
      : typeof forwarded === 'string'
        ? forwarded
        : req.ip;
    return this.circleService.detectMyLocationByIp(rawIp);
  }

  /**
   * Sends a validated static or live location pin to one or more channels and/or DM recipients.
   */
  @Post('locations/send')
  sendLocationShare(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SendLocationShareDto,
  ) {
    return this.circleService.sendLocationShare(user.sub, dto);
  }
}
