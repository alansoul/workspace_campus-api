// campus-api/src/modules/ai/dto/ai.dto.ts
/**
 * @file ai.dto.ts
 * @description Request validation DTOs (Data Transfer Objects) for the `/ai` controller endpoints.
 * @architecture Used by NestJS `ValidationPipe` on incoming payloads in `AiController` (`POST /ai/chat`
 * and `POST /ai/validate-key`) to enforce shape, role enums, and length limits before reaching `AiService`.
 */
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/**
 * Represents a single turn in the chat conversation history sent to `/ai/chat`.
 */
export class ChatMessageItemDto {
  /**
   * Speaker role for this message (`assistant` and `model` are both accepted for OpenAI/Gemini compatibility).
   */
  @IsString()
  @IsIn(['user', 'assistant', 'model'], {
    message: 'Role must be user, assistant, or model.',
  })
  role!: 'user' | 'assistant' | 'model';

  /**
   * Plain-text or Markdown body of the message, capped at 8,000 characters to bound prompt size.
   */
  @IsString()
  @IsNotEmpty({ message: 'Message content cannot be empty.' })
  @MaxLength(8000, { message: 'Message content must not exceed 8,000 characters.' })
  content!: string;
}

/**
 * Request body for `POST /ai/chat`, containing conversation turns and optional routing/context overrides.
 */
export class ChatRequestDto {
  /**
   * Ordered chat history (1 to 50 messages); `AiService` trims to the most recent turns before inference.
   */
  @IsArray()
  @ArrayMinSize(1, { message: 'At least one message is required.' })
  @ArrayMaxSize(50, { message: 'Conversation history must not exceed 50 messages.' })
  @ValidateNested({ each: true })
  @Type(() => ChatMessageItemDto)
  messages!: ChatMessageItemDto[];

  /**
   * Optional target model identifier or alias (e.g. `gemini-2.5-flash` or `org/model` for HuggingFace).
   */
  @IsString()
  @IsOptional()
  @MaxLength(50)
  model?: string;

  /**
   * Optional human-readable display label echoed back to the UI in the chat response.
   */
  @IsString()
  @IsOptional()
  @MaxLength(50)
  modelName?: string;

  /**
   * Reasoning budget hint (`low` = disabled thinking, `medium` = 1024 tokens, `high` = 2048 tokens on Gemini 2.5).
   */
  @IsString()
  @IsOptional()
  @IsIn(['low', 'medium', 'high'], {
    message: 'Thinking level must be low, medium, or high.',
  })
  thinkingLevel?: 'low' | 'medium' | 'high';

  /**
   * Optional user-supplied ("Bring Your Own") API key for Gemini, Groq (`gsk_`), HuggingFace (`hf_`), or OpenAI (`sk-`).
   */
  @IsString()
  @IsOptional()
  @MaxLength(256)
  userApiKey?: string;

  /**
   * Optional snapshot of what the student currently sees on screen, injected into the AI system prompt.
   */
  @IsString()
  @IsOptional()
  @MaxLength(50000, { message: 'Screen context must not exceed 50,000 characters.' })
  pageContext?: string;
}

/**
 * Request body for `POST /ai/validate-key` to verify a user's personal AI provider API key.
 */
export class ValidateApiKeyDto {
  /**
   * Raw API key string to test against the matching provider (Groq, HuggingFace, OpenAI, or Gemini).
   */
  @IsString()
  @IsNotEmpty({ message: 'API key is required.' })
  @MaxLength(256, { message: 'API key must not exceed 256 characters.' })
  apiKey!: string;
}