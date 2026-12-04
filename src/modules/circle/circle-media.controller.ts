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

@Controller('circle')
@UseGuards(JwtAuthGuard)
export class CircleMediaController {
  constructor(private readonly circleMediaService: CircleMediaService) {}

  @Get('media/gifs')
  searchGifs(@Query() query: GifSearchQueryDto) {
    return this.circleMediaService.searchGifs(query.q, query.limit ?? 16);
  }

  @Get('media/stickers')
  listStickers(@CurrentUser() user: AuthenticatedUser) {
    return this.circleMediaService.listStickers(user.sub);
  }

  @Post('media/stickers')
  createSticker(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateStickerDto,
  ) {
    return this.circleMediaService.createSticker(user.sub, body);
  }

  @Delete('media/stickers/:id')
  deleteSticker(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') stickerId: string,
  ) {
    return this.circleMediaService.deleteSticker(user.sub, stickerId);
  }

  @Post('channels/:channelId/polls')
  createPoll(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Body() body: CreatePollDto,
  ) {
    return this.circleMediaService.createPoll(user.sub, channelId, body);
  }

  @Post('polls/:pollId/vote')
  votePoll(
    @CurrentUser() user: AuthenticatedUser,
    @Param('pollId') pollId: string,
    @Body() body: VotePollDto,
  ) {
    return this.circleMediaService.votePoll(user.sub, pollId, body.optionId);
  }

  @Post('polls/:pollId/close')
  closePoll(
    @CurrentUser() user: AuthenticatedUser,
    @Param('pollId') pollId: string,
  ) {
    return this.circleMediaService.closePoll(user.sub, pollId);
  }
}
