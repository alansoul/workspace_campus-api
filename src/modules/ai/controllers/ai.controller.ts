// campus-api/src/modules/ai/controllers/ai.controller.ts
/**
 * @file ai.controller.ts
 * @description HTTP controller exposing Campus AI chat, BYO API key validation, and capability checks.
 * @architecture Mounted at `/ai` inside `AiModule`. All routes require a valid JWT (`JwtAuthGuard`),
 * apply per-IP rate limiting via `@Throttle`, and delegate business logic to `AiService`.
 */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AiService } from '../services/ai.service.js';
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import { ChatRequestDto, ValidateApiKeyDto } from '../dto/ai.dto.js';

/**
 * Handles `/ai/*` HTTP endpoints for Atlas AI chat, key validation, and server capability checks.
 */
@Controller('ai')
export class AiController {
  /** Injects AiService for chat completion, key verification, and provider status auditing. */
  constructor(private readonly aiService: AiService) {}

  /**
   * Main chat endpoint supporting live models, user API keys, and screen context.
   * Throttled to 20 queries/min per IP to prevent Gemini API quota drain.
   */
  @Post('chat')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async chatWithCampusAi(@Body() payload: ChatRequestDto) {
    // Step 1: Forward validated messages and optional overrides (model, thinking depth, BYO key, screen context) to AiService.
    // Why: Apply friendly fallback defaults when optional client fields are omitted.
    const reply = await this.aiService.chat(
      payload.messages,
      payload.model || 'gemini-2.5-flash',
      payload.thinkingLevel || 'low',
      payload.modelName || '3.5 Flash-Lite',
      payload.userApiKey,
      payload.pageContext,
    );

    // Step 2: Return the normalized response shape expected by the frontend chat drawer.
    return {
      success: true,
      model: payload.modelName || '3.5 Flash-Lite',
      reply,
    };
  }

  /**
   * Validates whether a user's custom Gemini API key is active.
   * Throttled to 10 attempts/min.
   */
  @Post('validate-key')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async validateKey(@Body() dto: ValidateApiKeyDto) {
    return this.aiService.validateApiKey(dto.apiKey);
  }

  /**
   * Non-secret live audit of server AI, Google Search grounding, storage, and email APIs.
   */
  @Get('capabilities')
  @UseGuards(JwtAuthGuard)
  getCapabilities() {
    return this.aiService.getCapabilities();
  }
}