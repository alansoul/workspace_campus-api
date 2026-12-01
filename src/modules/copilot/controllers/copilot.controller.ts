import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { CopilotService } from '../services/copilot.service.js';
import {
  QueryCopilotDto,
  CopilotResponseDto,
  CopilotSuggestionItem,
  CopilotModelCatalogItem,
} from '../dto/copilot.dto.js';
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';

@Controller('copilot')
export class CopilotController {
  constructor(private readonly copilotService: CopilotService) {}

  @Post('chat')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async chat(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: QueryCopilotDto,
  ): Promise<CopilotResponseDto> {
    return this.copilotService.processCopilotQuery(user.sub, dto);
  }

  @Get('suggestions')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async suggestions(
    @CurrentUser() user: AuthenticatedUser,
    @Query('focus') focus?: string,
    @Query('seed') seed?: string,
    @Query('mode') mode?: string,
  ): Promise<{ suggestions: CopilotSuggestionItem[]; generatedAt: string; source: string }> {
    return this.copilotService.getDynamicSuggestions(user.sub, { focus, seed, mode });
  }

  @Get('models')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  models(): { models: CopilotModelCatalogItem[] } {
    return { models: this.copilotService.getModelCatalog() };
  }
}
