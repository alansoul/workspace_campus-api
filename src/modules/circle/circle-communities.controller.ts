import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../iam/guards/jwt-auth.guard.js';
import { JwtAuthGuard } from '../iam/guards/jwt-auth.guard.js';
import { CircleCommunitiesService } from './circle-communities.service.js';
import {
  AssignMemberRolesDto,
  CreateCategoryDto,
  CreateCommunityChannelDto,
  CreateCommunityDto,
  CreateCommunityInviteDto,
  CreateCommunityRoleDto,
  CreateForumPostDto,
  CreateThreadDto,
  ModerateCommunityMemberDto,
  MuteCommunityMemberDto,
  SendThreadMessageDto,
  UpdateChannelSettingsDto,
  UpdateCommunityRoleDto,
  UpdateForumPostDto,
  UpdateThreadDto,
  UpsertChannelOverrideDto,
} from './dto/circle.dto.js';

@Controller('circle')
@UseGuards(JwtAuthGuard)
export class CircleCommunitiesController {
  constructor(private readonly communities: CircleCommunitiesService) {}

  @Get('communities')
  listCommunities(@CurrentUser() user: AuthenticatedUser) {
    return this.communities.listCommunities(user);
  }

  @Post('communities')
  createCommunity(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateCommunityDto,
  ) {
    return this.communities.createCommunity(user, body);
  }

  @Post('communities/invites/:code/join')
  joinByInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('code') code: string,
  ) {
    return this.communities.joinByInviteCode(user, code);
  }

  @Get('communities/:communityId')
  getCommunityDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
  ) {
    return this.communities.getCommunityDetail(user, communityId);
  }

  @Post('communities/:communityId/join')
  joinCommunity(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
  ) {
    return this.communities.joinCommunity(user, communityId);
  }

  @Post('communities/:communityId/leave')
  leaveCommunity(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
  ) {
    return this.communities.leaveCommunity(user.sub, communityId);
  }

  @Post('communities/:communityId/read')
  markCommunityRead(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
  ) {
    return this.communities.markCommunityRead(user.sub, communityId);
  }

  @Post('communities/:communityId/categories')
  createCategory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Body() body: CreateCategoryDto,
  ) {
    return this.communities.createCategory(user.sub, communityId, body);
  }

  @Post('communities/:communityId/channels')
  createChannel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Body() body: CreateCommunityChannelDto,
  ) {
    return this.communities.createCommunityChannel(user.sub, communityId, body);
  }

  @Patch('channels/:channelId/settings')
  updateChannelSettings(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: UpdateChannelSettingsDto,
  ) {
    return this.communities.updateChannelSettings(user.sub, channelId, body);
  }

  @Post('communities/:communityId/roles')
  createRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Body() body: CreateCommunityRoleDto,
  ) {
    return this.communities.createRole(user.sub, communityId, body);
  }

  @Patch('communities/:communityId/roles/:roleId')
  updateRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Param('roleId') roleId: string,
    @Body() body: UpdateCommunityRoleDto,
  ) {
    return this.communities.updateRole(user.sub, communityId, roleId, body);
  }

  @Put('communities/:communityId/members/:userId/roles')
  assignMemberRoles(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Param('userId') targetUserId: string,
    @Body() body: AssignMemberRolesDto,
  ) {
    return this.communities.assignMemberRoles(
      user.sub,
      communityId,
      targetUserId,
      body,
    );
  }

  @Put('channels/:channelId/overrides/:roleId')
  upsertChannelOverride(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Param('roleId') roleId: string,
    @Body() body: UpsertChannelOverrideDto,
  ) {
    return this.communities.upsertChannelOverride(
      user.sub,
      channelId,
      roleId,
      body,
    );
  }

  @Get('channels/:channelId/effective-permissions')
  getEffectivePermissions(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
  ) {
    return this.communities.getEffectivePermissionsForChannel(user.sub, channelId);
  }

  @Get('communities/:communityId/invites')
  listInvites(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
  ) {
    return this.communities.listInvites(user.sub, communityId);
  }

  @Post('communities/:communityId/invites')
  createInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Body() body: CreateCommunityInviteDto,
  ) {
    return this.communities.createInvite(user.sub, communityId, body);
  }

  @Delete('communities/:communityId/invites/:inviteId')
  revokeInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Param('inviteId') inviteId: string,
  ) {
    return this.communities.revokeInvite(user.sub, communityId, inviteId);
  }

  @Post('communities/:communityId/moderate/kick')
  kickMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Body() body: ModerateCommunityMemberDto,
  ) {
    return this.communities.kickMember(user.sub, communityId, body);
  }

  @Post('communities/:communityId/moderate/ban')
  banMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Body() body: ModerateCommunityMemberDto,
  ) {
    return this.communities.banMember(user.sub, communityId, body);
  }

  @Post('communities/:communityId/moderate/mute')
  muteMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Body() body: MuteCommunityMemberDto,
  ) {
    return this.communities.muteMember(user.sub, communityId, body);
  }

  @Get('channels/:channelId/threads')
  listThreads(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
  ) {
    return this.communities.listChannelThreads(user.sub, channelId);
  }

  @Post('channels/:channelId/threads')
  createThread(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: CreateThreadDto,
  ) {
    return this.communities.createThread(user.sub, channelId, body);
  }

  @Get('threads/:threadId/messages')
  getThreadMessages(
    @CurrentUser() user: AuthenticatedUser,
    @Param('threadId') threadId: string,
  ) {
    return this.communities.getThreadMessages(user.sub, threadId);
  }

  @Post('threads/:threadId/messages')
  sendThreadMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('threadId') threadId: string,
    @Body() body: SendThreadMessageDto,
  ) {
    return this.communities.sendThreadMessage(user.sub, threadId, body);
  }

  @Patch('threads/:threadId')
  updateThread(
    @CurrentUser() user: AuthenticatedUser,
    @Param('threadId') threadId: string,
    @Body() body: UpdateThreadDto,
  ) {
    return this.communities.updateThread(user.sub, threadId, body);
  }

  @Get('channels/:channelId/forum-posts')
  listForumPosts(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
  ) {
    return this.communities.listForumPosts(user.sub, channelId);
  }

  @Post('channels/:channelId/forum-posts')
  createForumPost(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: CreateForumPostDto,
  ) {
    return this.communities.createForumPost(user.sub, channelId, body);
  }

  @Patch('forum-posts/:postId')
  updateForumPost(
    @CurrentUser() user: AuthenticatedUser,
    @Param('postId') postId: string,
    @Body() body: UpdateForumPostDto,
  ) {
    return this.communities.updateForumPost(user.sub, postId, body);
  }
}
