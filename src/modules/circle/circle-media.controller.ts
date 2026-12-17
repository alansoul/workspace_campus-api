/**
 * @file circle-media.controller.ts
 * @description Authenticated REST controller for Circle GIF search, built-in/custom sticker packs, and interactive channel polls.
 * @architecture Mounted at `/circle` behind `JwtAuthGuard`; delegates external GIF queries, sticker CRUD, and poll state broadcasts to `CircleMediaService`.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../iam/guards/jwt-auth.guard.js';
import { JwtAuthGuard } from '../iam/guards/jwt-auth.guard.js';
import { CircleMediaService } from './circle-media.service.js';
import {
  CreatePollDto,
  CreateStickerDto,
  GifSearchQueryDto,
  VotePollDto,
} from './dto/circle.dto.js';

/**
 * Exposes REST endpoints for GIFs, stickers, and polls inside Northstar Circle channels.
 */
@Controller('circle')
@UseGuards(JwtAuthGuard)
export class CircleMediaController {
  constructor(private readonly circleMediaService: CircleMediaService) {}

  /** Searches Tenor, Giphy, or the curated offline library for animated GIFs matching `q`. */
  @Get('media/gifs')
  searchGifs(@Query() query: GifSearchQueryDto) {
    return this.circleMediaService.searchGifs(query.q, query.limit ?? 16);
  }

  /** Lists built-in sticker packs along with custom stickers owned by or shared with the user. */
  @Get('media/stickers')
  listStickers(@CurrentUser() user: AuthenticatedUser) {
    return this.circleMediaService.listStickers(user.sub);
  }

  /** Creates a private custom sticker for the current user after validating its image URL. */
  @Post('media/stickers')
  createSticker(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateStickerDto,
  ) {
    return this.circleMediaService.createSticker(user.sub, body);
  }

  /** Deletes one of the current user's custom stickers. */
  @Delete('media/stickers/:id')
  deleteSticker(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') stickerId: string,
  ) {
    return this.circleMediaService.deleteSticker(user.sub, stickerId);
  }

  /** Creates an interactive poll card message inside the target channel. */
  @Post('channels/:channelId/polls')
  createPoll(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: CreatePollDto,
  ) {
    return this.circleMediaService.createPoll(user.sub, channelId, body);
  }

  /** Toggles or casts the current user's vote on an open poll option and broadcasts updated totals. */
  @Post('polls/:pollId/vote')
  votePoll(
    @CurrentUser() user: AuthenticatedUser,
    @Param('pollId') pollId: string,
    @Body() body: VotePollDto,
  ) {
    return this.circleMediaService.votePoll(user.sub, pollId, body.optionId);
  }

  /** Closes a poll so no further votes can be cast (creator only). */
  @Post('polls/:pollId/close')
  closePoll(
    @CurrentUser() user: AuthenticatedUser,
    @Param('pollId') pollId: string,
  ) {
    return this.circleMediaService.closePoll(user.sub, pollId);
  }
}
