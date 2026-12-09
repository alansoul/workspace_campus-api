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

export class CopilotAttachmentDto {
  @IsString()
  @MaxLength(200)
  name!: string;

  @IsString()
  @MaxLength(120)
  mimeType!: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  kind?: string;

  @IsOptional()
  @IsNumber()
  size?: number;

  @IsOptional()
  @IsString()
  @MaxLength(3500000)
  dataUrlOrBase64?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30000)
  extractedText?: string;
}

export class CopilotHistoryMessageDto {
  @IsString()
  @IsIn(['user', 'assistant', 'model'])
  role!: 'user' | 'assistant' | 'model';

  @IsString()
  @MaxLength(8000)
  content!: string;
}

export class CopilotQueryOptionsDto {
  @IsOptional()
  @IsBoolean()
  citations?: boolean;

  @IsOptional()
  @IsBoolean()
  includeCitations?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  model?: string;

  @IsOptional()
  @IsString()
  @IsIn(['system', 'gemini', 'groq', 'openai', 'local', 'huggingface'])
  provider?: 'system' | 'gemini' | 'groq' | 'openai' | 'local' | 'huggingface';

  @IsOptional()
  @IsString()
  @MaxLength(250)
  userApiKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  writingStyle?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  personality?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  persona?: string;

  @IsOptional()
  @IsString()
  @MaxLength(12000)
  attachedContext?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => CopilotAttachmentDto)
  attachments?: CopilotAttachmentDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => CopilotHistoryMessageDto)
  history?: CopilotHistoryMessageDto[];
}

export class QueryCopilotDto {
  @IsOptional()
  @IsString()
  @MaxLength(12000)
  message?: string;

  @IsOptional()
  @IsString()
  @MaxLength(12000)
  prompt?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => CopilotHistoryMessageDto)
  history?: CopilotHistoryMessageDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => CopilotQueryOptionsDto)
  options?: CopilotQueryOptionsDto;
}

export interface AgentStepResult {
  agentName: string;
  action: string;
  status: 'pending' | 'running' | 'completed';
  resultSnippet?: string;
}

export interface CopilotCitationItem {
  id: string;
  title: string;
  sourceType: 'attendance' | 'timetable' | 'assignments' | 'exams' | 'notices' | 'freelance' | 'attachment' | 'workspace' | 'web';
  summary: string;
  route?: string;
}

export interface CopilotSuggestionItem {
  id: string;
  text: string;
  category: string;
  domain: string;
  source: 'telemetry' | 'ai' | 'workspace';
}

export interface CopilotModelCatalogItem {
  id: string;
  label: string;
  provider: 'system' | 'gemini' | 'groq' | 'huggingface' | 'openai' | 'local';
  badge: string;
  supportsVision: boolean;
  description: string;
}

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
