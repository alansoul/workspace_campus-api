import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { CIRCLE_PRESENCE_STATUSES } from '../../chat/chat.service.js';

export const VISIBILITY_OPTIONS = ['EVERYONE', 'CONTACTS', 'NOBODY'] as const;
export const DEVICE_PLATFORMS = ['WEB', 'ANDROID', 'IOS', 'WINDOWS', 'MACOS', 'LINUX'] as const;

export class UpdateCircleProfileDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  fullName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  bio?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  avatarUrl?: string;

  @IsOptional()
  @IsString()
  @IsIn(CIRCLE_PRESENCE_STATUSES)
  status?: (typeof CIRCLE_PRESENCE_STATUSES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(120)
  customText?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  customEmoji?: string | null;
}

export class UpdateCirclePreferencesDto {
  @IsOptional()
  @IsString()
  @IsIn(VISIBILITY_OPTIONS)
  lastSeenVisibility?: (typeof VISIBILITY_OPTIONS)[number];

  @IsOptional()
  @IsString()
  @IsIn(VISIBILITY_OPTIONS)
  onlineStatusVisibility?: (typeof VISIBILITY_OPTIONS)[number];

  @IsOptional()
  @IsBoolean()
  readReceiptsEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  typingIndicatorsEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  allowDmFromNonCampus?: boolean;

  @IsOptional()
  @IsBoolean()
  aiAssistEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  voiceTranscriptionEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  privateNotificationPreview?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  quietHoursStart?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  quietHoursEnd?: string | null;
}

export class RegisterCircleDeviceDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  deviceKey!: string;

  @IsOptional()
  @IsString()
  @IsIn(DEVICE_PLATFORMS)
  platform?: (typeof DEVICE_PLATFORMS)[number];

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  deviceName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  pushToken?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  appVersion?: string;
}

export class BlockUserDto {
  @IsOptional()
  @IsString()
  @MaxLength(250)
  reason?: string;
}

export class CursorMessagesQueryDto {
  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class SearchCircleQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @IsOptional()
  @IsString()
  channelId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}
