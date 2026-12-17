/**
 * @file circle-calls.controller.ts
 * @description Authenticated REST controller for Circle voice/video calls, LiveKit tokens, multi-device handoff, call history, and shareable call links.
 * @architecture Mounted at `/circle/calls` behind `JwtAuthGuard`; delegates all call state, token signing, and socket events to `CircleCallsService`.
 */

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
import { CircleCallsService } from './circle-calls.service.js';
import {
  CallHistoryQueryDto,
  CallTokenQueryDto,
  CreateCallLinkDto,
  LeaveCallDto,
  StartCallDto,
  TransferCallDto,
  UpdateCallParticipantDto,
} from './dto/circle.dto.js';

/**
 * Exposes REST endpoints for starting, joining, transferring, and managing Circle voice/video calls.
 */
@Controller('circle/calls')
@UseGuards(JwtAuthGuard)
export class CircleCallsController {
  constructor(private readonly callsService: CircleCallsService) {}

  /** Returns all active or ringing call sessions in channels the current user can access. */
  @Get('active')
  listActiveCalls(@CurrentUser() user: AuthenticatedUser) {
    return this.callsService.listActiveCalls(user.sub);
  }

  /** Lists recent call history for the user, optionally filtered by `all`, `missed`, `incoming`, or `outgoing`. */
  @Get('history')
  listCallHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: CallHistoryQueryDto,
  ) {
    return this.callsService.listCallHistory(user.sub, query.filter ?? 'all');
  }

  /** Lists active (non-revoked) shareable call links created by the current user. */
  @Get('links')
  listCallLinks(@CurrentUser() user: AuthenticatedUser) {
    return this.callsService.listCallLinks(user.sub);
  }

  /** Creates a new shareable (optionally scheduled) call link with a short join code. */
  @Post('links')
  createCallLink(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateCallLinkDto,
  ) {
    return this.callsService.createCallLink(user, body);
  }

  /** Resolves a shareable call code into room metadata and join path if valid and unexpired. */
  @Get('links/:code')
  resolveCallLink(@Param('code') code: string) {
    return this.callsService.resolveCallLink(code);
  }

  /** Revokes one of the current user's shareable call links so it can no longer be used. */
  @Delete('links/:id')
  revokeCallLink(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') linkId: string,
  ) {
    return this.callsService.revokeCallLink(user.sub, linkId);
  }

  /** Starts a new call session in a channel or joins an active one on a specific device. */
  @Post('start')
  startOrJoinCall(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: StartCallDto,
  ) {
    return this.callsService.startOrJoinCall(user, body);
  }

  /** Ensures the user is joined to the channel's call and returns a signed LiveKit JWT plus RTC presets. */
  @Get(':channelId/token')
  getCallToken(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Query() query: CallTokenQueryDto,
  ) {
    return this.callsService.issueCallToken(user, channelId, query);
  }

  /** Updates the current device's audio mute, video, screen-share, hold, or network quality state. */
  @Patch(':sessionId/participant')
  updateParticipant(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId') sessionId: string,
    @Body() body: UpdateCallParticipantDto,
  ) {
    return this.callsService.updateParticipantState(user.sub, sessionId, body);
  }

  /** Moves an active call from one of the user's devices to another and returns a fresh LiveKit token. */
  @Post(':sessionId/transfer')
  transferCall(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId') sessionId: string,
    @Body() body: TransferCallDto,
  ) {
    return this.callsService.transferCallToDevice(user, sessionId, body);
  }

  /** Leaves the call on one or all devices, or ends the entire session when `endForAll` is requested. */
  @Post(':sessionId/leave')
  leaveCall(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId') sessionId: string,
    @Body() body: LeaveCallDto,
  ) {
    return this.callsService.leaveCall(user.sub, sessionId, body);
  }
}
