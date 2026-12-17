/**
 * @file copilot.dto.ts
 * @description Defines validated request DTOs and TypeScript response shapes for the AI Copilot API.
 * @architecture Consumed by CopilotController (class-validator payloads) and CopilotService
 *   (query processing, citations, suggestions, and model catalog responses).
 */
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

/**
 * Validated metadata and optional payload for a file or media item attached to a Copilot chat turn.
 */
export class CopilotAttachmentDto {
  /** Original filename of the uploaded attachment (max 200 characters). */
  @IsString()
  @MaxLength(200)
  name!: string;

  /** MIME content type such as `image/png` or `application/pdf` (max 120 characters). */
  @IsString()
  @MaxLength(120)
  mimeType!: string;

  /** Optional UI category tag (for example `image`, `pdf`, `audio`, or `code`). */
  @IsOptional()
  @IsString()
  @MaxLength(32)
  kind?: string;

  /** Optional attachment file size in bytes. */
  @IsOptional()
  @IsNumber()
  size?: number;

  /** Optional base64 string or data URL payload sent to multimodal vision/document models. */
  @IsOptional()
  @IsString()
  @MaxLength(3500000)
  dataUrlOrBase64?: string;

  /** Optional client-extracted plain text from uploaded documents or source files (max 30,000 chars). */
  @IsOptional()
  @IsString()
  @MaxLength(30000)
  extractedText?: string;
}

/**
 * Represents one prior conversation turn passed into the Copilot for multi-turn context.
 */
export class CopilotHistoryMessageDto {
  /** Speaker role for this turn (`user`, `assistant`, or Gemini-style `model`). */
  @IsString()
  @IsIn(['user', 'assistant', 'model'])
  role!: 'user' | 'assistant' | 'model';

  /** Text body of the historical message (max 8,000 characters). */
  @IsString()
  @MaxLength(8000)
  content!: string;
}

/**
 * Optional configuration controlling model routing, BYOK credentials, tone, citations, and context.
 */
export class CopilotQueryOptionsDto {
  /** Whether to include structured source citations in the response (defaults to true). */
  @IsOptional()
  @IsBoolean()
  citations?: boolean;

  /** Alternate client flag for toggling citations when `citations` is omitted. */
  @IsOptional()
  @IsBoolean()
  includeCitations?: boolean;

  /** Specific model ID requested by the caller (for example `gemini-2.5-flash` or `gpt-4o-mini`). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  model?: string;

  /** Target AI provider engine (`system` uses the server cascade; others support BYOK/local). */
  @IsOptional()
  @IsString()
  @IsIn(['system', 'gemini', 'groq', 'openai', 'local', 'huggingface'])
  provider?: 'system' | 'gemini' | 'groq' | 'openai' | 'local' | 'huggingface';

  /** Optional Bring-Your-Own-Key API token supplied by the user to bypass shared daily quota. */
  @IsOptional()
  @IsString()
  @MaxLength(250)
  userApiKey?: string;

  /** Formatting preset (`balanced`, `concise`, `academic`, `deep`, `coding`, `tutor`, or `exam`). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  writingStyle?: string;

  /** Tone modifier injected into the Copilot system prompt (defaults to `playful`). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  personality?: string;

  /** Companion persona selector (`mochi` selects Mochi AI Copilot; otherwise Atlas). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  persona?: string;

  /** Optional client-pinned academic snapshot or text snippet appended to verified context. */
  @IsOptional()
  @IsString()
  @MaxLength(12000)
  attachedContext?: string;

  /** Up to 6 uploaded files or media items included with this query. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => CopilotAttachmentDto)
  attachments?: CopilotAttachmentDto[];

  /** Up to 20 prior conversation turns when supplied nested inside `options`. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => CopilotHistoryMessageDto)
  history?: CopilotHistoryMessageDto[];
}

/**
 * Top-level request DTO accepted by `POST /copilot/chat`.
 */
export class QueryCopilotDto {
  /** Primary user question or instruction (max 12,000 characters). */
  @IsOptional()
  @IsString()
  @MaxLength(12000)
  message?: string;

  /** Alternate prompt field used when `message` is omitted (max 12,000 characters). */
  @IsOptional()
  @IsString()
  @MaxLength(12000)
  prompt?: string;

  /** Top-level conversation history (up to 20 turns); overridden by `options.history` if provided. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => CopilotHistoryMessageDto)
  history?: CopilotHistoryMessageDto[];

  /** Optional nested model routing, style, attachment, and citation settings. */
  @IsOptional()
  @ValidateNested()
  @Type(() => CopilotQueryOptionsDto)
  options?: CopilotQueryOptionsDto;
}

/**
 * Represents one stage in the Copilot's execution trace (e.g., Triage Router, Context Aggregator).
 */
export interface AgentStepResult {
  agentName: string;
  action: string;
  status: 'pending' | 'running' | 'completed';
  resultSnippet?: string;
}

/**
 * Structured source citation linking an answer to a campus database domain, file, or web URL.
 */
export interface CopilotCitationItem {
  id: string;
  title: string;
  sourceType: 'attendance' | 'timetable' | 'assignments' | 'exams' | 'notices' | 'freelance' | 'attachment' | 'workspace' | 'web';
  summary: string;
  route?: string;
}

/**
 * Starter prompt chip returned by `GET /copilot/suggestions`.
 */
export interface CopilotSuggestionItem {
  id: string;
  text: string;
  category: string;
  domain: string;
  source: 'telemetry' | 'ai' | 'workspace';
}

/**
 * Catalog entry describing an available Copilot model or routing mode returned by `GET /copilot/models`.
 */
export interface CopilotModelCatalogItem {
  id: string;
  label: string;
  provider: 'system' | 'gemini' | 'groq' | 'huggingface' | 'openai' | 'local';
  badge: string;
  supportsVision: boolean;
  description: string;
}

/**
 * Full response payload returned by `POST /copilot/chat`.
 */
export interface CopilotResponseDto {
  content: string;
  agentSteps: AgentStepResult[];
  citations: string[];
  citationDetails?: CopilotCitationItem[];
  suggestedFollowUps: string[];
  activeModel?: string;
  clarityApplied?: string;
  quotaExceeded?: boolean;
  quotaRemaining?: number;
}
