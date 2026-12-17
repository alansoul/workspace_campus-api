/**
 * @file copilot.controller.ts
 * @description Exposes authenticated REST endpoints for the Northstar Campus AI Copilot.
 * @architecture Mounted at `/copilot`; enforces JWT auth via JwtAuthGuard and delegates
 *   chat, dynamic prompt suggestions, and model catalog queries to CopilotService.
 */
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
import { Throttle } from '@nestjs/throttler';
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

/**
 * HTTP controller handling AI Copilot chat queries, personalized suggestions, and available models.
 */
@Controller('copilot')
export class CopilotController {
  /**
   * Injects CopilotService to handle prompt processing, campus context loading, and model routing.
   */
  constructor(private readonly copilotService: CopilotService) {}

  /**
   * Processes a Copilot chat prompt (with optional attachments, history, and model settings)
   * for the currently authenticated user (`POST /copilot/chat`).
   */
  @Post('chat')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async chat(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: QueryCopilotDto,
  ): Promise<CopilotResponseDto> {
    return this.copilotService.processCopilotQuery(user.sub, dto);
  }

  /**
   * Returns 4 personalized starter prompt suggestions based on the user's live campus data
   * and optional query parameters (`GET /copilot/suggestions?focus=&seed=&mode=`).
   */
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

  /**
   * Lists all supported AI engines and models available in the Model Engine selector (`GET /copilot/models`).
   */
  @Get('models')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  models(): { models: CopilotModelCatalogItem[] } {
    return { models: this.copilotService.getModelCatalog() };
  }
}
