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

@Controller('circle/calls')
@UseGuards(JwtAuthGuard)
export class CircleCallsController {
  constructor(private readonly callsService: CircleCallsService) {}

  @Get('active')
  listActiveCalls(@CurrentUser() user: AuthenticatedUser) {
    return this.callsService.listActiveCalls(user.sub);
  }

  @Get('history')
  listCallHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: CallHistoryQueryDto,
  ) {
    return this.callsService.listCallHistory(user.sub, query.filter ?? 'all');
  }

  @Get('links')
  listCallLinks(@CurrentUser() user: AuthenticatedUser) {
    return this.callsService.listCallLinks(user.sub);
  }

  @Post('links')
  createCallLink(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateCallLinkDto,
  ) {
    return this.callsService.createCallLink(user, body);
  }

  @Get('links/:code')
  resolveCallLink(@Param('code') code: string) {
    return this.callsService.resolveCallLink(code);
  }

  @Delete('links/:id')
  revokeCallLink(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') linkId: string,
  ) {
    return this.callsService.revokeCallLink(user.sub, linkId);
  }

  @Post('start')
  startOrJoinCall(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: StartCallDto,
  ) {
    return this.callsService.startOrJoinCall(user, body);
  }

  @Get(':channelId/token')
  getCallToken(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Query() query: CallTokenQueryDto,
  ) {
    return this.callsService.issueCallToken(user, channelId, query);
  }

  @Patch(':sessionId/participant')
  updateParticipant(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId') sessionId: string,
    @Body() body: UpdateCallParticipantDto,
  ) {
    return this.callsService.updateParticipantState(user.sub, sessionId, body);
  }

  @Post(':sessionId/transfer')
  transferCall(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId') sessionId: string,
    @Body() body: TransferCallDto,
  ) {
    return this.callsService.transferCallToDevice(user, sessionId, body);
  }

  @Post(':sessionId/leave')
  leaveCall(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId') sessionId: string,
    @Body() body: LeaveCallDto,
  ) {
    return this.callsService.leaveCall(user.sub, sessionId, body);
  }
}
