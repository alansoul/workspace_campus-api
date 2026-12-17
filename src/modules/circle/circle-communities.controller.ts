/**
 * @file circle-communities.controller.ts
 * @description Authenticated REST controller for Circle community spaces, channels, roles, permission overrides, invite links, moderation, threads, and forum posts.
 * @architecture Mounted at `/circle` behind `JwtAuthGuard`; delegates RBAC checks, persistence, and real-time broadcasts to `CircleCommunitiesService`.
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

/**
 * Exposes REST routes for managing Circle communities, channels, permissions, moderation, threads, and forums.
 */
@Controller('circle')
@UseGuards(JwtAuthGuard)
export class CircleCommunitiesController {
  constructor(private readonly communities: CircleCommunitiesService) {}

  /** Lists communities visible to the current user (joined, owned, public, or matching campus) with unread counts. */
  @Get('communities')
  listCommunities(@CurrentUser() user: AuthenticatedUser) {
    return this.communities.listCommunities(user);
  }

  /** Creates a new community space seeded with default roles, categories, and starter channels. */
  @Post('communities')
  createCommunity(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateCommunityDto,
  ) {
    return this.communities.createCommunity(user, body);
  }

  /** Joins a community using an invite code and returns the hydrated community detail payload. */
  @Post('communities/invites/:code/join')
  joinByInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('code') code: string,
  ) {
    return this.communities.joinByInviteCode(user, code);
  }

  /** Fetches full details for a community, including permission-filtered channels, roles, categories, and members. */
  @Get('communities/:communityId')
  getCommunityDetail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
  ) {
    return this.communities.getCommunityDetail(user, communityId);
  }

  /** Joins a public or eligible campus-only community directly without an invite code. */
  @Post('communities/:communityId/join')
  joinCommunity(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
  ) {
    return this.communities.joinCommunity(user, communityId);
  }

  /** Removes the current user from a community (owners must transfer ownership before leaving). */
  @Post('communities/:communityId/leave')
  leaveCommunity(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
  ) {
    return this.communities.leaveCommunity(user.sub, communityId);
  }

  /** Marks all active channels inside a community as read for the current user. */
  @Post('communities/:communityId/read')
  markCommunityRead(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
  ) {
    return this.communities.markCommunityRead(user.sub, communityId);
  }

  /** Creates a channel category folder inside a community (requires `MANAGE_CHANNELS`). */
  @Post('communities/:communityId/categories')
  createCategory(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Body() body: CreateCategoryDto,
  ) {
    return this.communities.createCategory(user.sub, communityId, body);
  }

  /** Creates a new channel inside a community (requires `MANAGE_CHANNELS`). */
  @Post('communities/:communityId/channels')
  createChannel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Body() body: CreateCommunityChannelDto,
  ) {
    return this.communities.createCommunityChannel(user.sub, communityId, body);
  }

  /** Updates a channel's name, topic, type, privacy, lock state, or slow-mode cooldown. */
  @Patch('channels/:channelId/settings')
  updateChannelSettings(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: UpdateChannelSettingsDto,
  ) {
    return this.communities.updateChannelSettings(user.sub, channelId, body);
  }

  /** Creates a custom role with normalized permission flags inside a community (requires `MANAGE_ROLES`). */
  @Post('communities/:communityId/roles')
  createRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Body() body: CreateCommunityRoleDto,
  ) {
    return this.communities.createRole(user.sub, communityId, body);
  }

  /** Updates a community role's display name, color, or granted permissions (requires `MANAGE_ROLES`). */
  @Patch('communities/:communityId/roles/:roleId')
  updateRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Param('roleId') roleId: string,
    @Body() body: UpdateCommunityRoleDto,
  ) {
    return this.communities.updateRole(user.sub, communityId, roleId, body);
  }

  /** Replaces the assigned community roles for a target member (requires `MANAGE_ROLES`). */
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

  /** Creates or updates a role's allow/deny permission override on a specific community channel. */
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

  /** Computes and returns the current user's resolved effective permissions for a channel. */
  @Get('channels/:channelId/effective-permissions')
  getEffectivePermissions(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
  ) {
    return this.communities.getEffectivePermissionsForChannel(user.sub, channelId);
  }

  /** Lists active (non-revoked) invite links for a community (requires `MANAGE_INVITES`). */
  @Get('communities/:communityId/invites')
  listInvites(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
  ) {
    return this.communities.listInvites(user.sub, communityId);
  }

  /** Generates a new invite code for a community with optional expiry and max-use cap. */
  @Post('communities/:communityId/invites')
  createInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Body() body: CreateCommunityInviteDto,
  ) {
    return this.communities.createInvite(user.sub, communityId, body);
  }

  /** Revokes an existing invite link so it can no longer be redeemed. */
  @Delete('communities/:communityId/invites/:inviteId')
  revokeInvite(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Param('inviteId') inviteId: string,
  ) {
    return this.communities.revokeInvite(user.sub, communityId, inviteId);
  }

  /** Kicks a member from a community (requires `KICK_MEMBERS`; cannot target the owner). */
  @Post('communities/:communityId/moderate/kick')
  kickMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Body() body: ModerateCommunityMemberDto,
  ) {
    return this.communities.kickMember(user.sub, communityId, body);
  }

  /** Bans a user from a community and removes their membership (requires `BAN_MEMBERS`). */
  @Post('communities/:communityId/moderate/ban')
  banMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Body() body: ModerateCommunityMemberDto,
  ) {
    return this.communities.banMember(user.sub, communityId, body);
  }

  /** Applies or clears a timed mute on a community member (requires `MUTE_MEMBERS`). */
  @Post('communities/:communityId/moderate/mute')
  muteMember(
    @CurrentUser() user: AuthenticatedUser,
    @Param('communityId') communityId: string,
    @Body() body: MuteCommunityMemberDto,
  ) {
    return this.communities.muteMember(user.sub, communityId, body);
  }

  /** Lists active (non-archived) message threads inside a channel. */
  @Get('channels/:channelId/threads')
  listThreads(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
  ) {
    return this.communities.listChannelThreads(user.sub, channelId);
  }

  /** Creates a new discussion thread in a channel (or returns the existing thread for `parentMessageId`). */
  @Post('channels/:channelId/threads')
  createThread(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: CreateThreadDto,
  ) {
    return this.communities.createThread(user.sub, channelId, body);
  }

  /** Fetches thread metadata and up to 100 hydrated messages in chronological order. */
  @Get('threads/:threadId/messages')
  getThreadMessages(
    @CurrentUser() user: AuthenticatedUser,
    @Param('threadId') threadId: string,
  ) {
    return this.communities.getThreadMessages(user.sub, threadId);
  }

  /** Posts a reply inside a thread and updates reply counters on both the thread and any linked forum post. */
  @Post('threads/:threadId/messages')
  sendThreadMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Param('threadId') threadId: string,
    @Body() body: SendThreadMessageDto,
  ) {
    return this.communities.sendThreadMessage(user.sub, threadId, body);
  }

  /** Locks/unlocks or archives/unarchives a thread (author or thread moderator only). */
  @Patch('threads/:threadId')
  updateThread(
    @CurrentUser() user: AuthenticatedUser,
    @Param('threadId') threadId: string,
    @Body() body: UpdateThreadDto,
  ) {
    return this.communities.updateThread(user.sub, threadId, body);
  }

  /** Lists forum posts in a channel with pinned posts first and parsed tag arrays. */
  @Get('channels/:channelId/forum-posts')
  listForumPosts(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
  ) {
    return this.communities.listForumPosts(user.sub, channelId);
  }

  /** Creates a structured forum post backed by its own discussion thread. */
  @Post('channels/:channelId/forum-posts')
  createForumPost(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: CreateForumPostDto,
  ) {
    return this.communities.createForumPost(user.sub, channelId, body);
  }

  /** Pins/unpins or locks/unlocks a forum post (author or thread moderator only). */
  @Patch('forum-posts/:postId')
  updateForumPost(
    @CurrentUser() user: AuthenticatedUser,
    @Param('postId') postId: string,
    @Body() body: UpdateForumPostDto,
  ) {
    return this.communities.updateForumPost(user.sub, postId, body);
  }
}
