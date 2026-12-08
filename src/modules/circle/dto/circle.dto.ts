import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { CIRCLE_PRESENCE_STATUSES } from '../../chat/chat.service.js';
import {
  CIRCLE_CHANNEL_TYPES,
  COMMUNITY_VISIBILITIES,
} from '../circle-permissions.js';

export const VISIBILITY_OPTIONS = ['EVERYONE', 'CONTACTS', 'NOBODY'] as const;
export const DEVICE_PLATFORMS = ['WEB', 'ANDROID', 'IOS', 'WINDOWS', 'MACOS', 'LINUX'] as const;
export const CALL_MODES = ['DIRECT_ONE_TO_ONE', 'GROUP_CALL', 'HUDDLE', 'STAGE'] as const;
export const CALL_NETWORK_PROFILES = [
  'AUTO',
  'HIGH_HD',
  'BALANCED',
  'LOW_BANDWIDTH',
  'AUDIO_ONLY',
] as const;

export type CallNetworkProfile = (typeof CALL_NETWORK_PROFILES)[number];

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
  @MaxLength(150000)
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
  @IsString()
  @IsIn(VISIBILITY_OPTIONS)
  profilePhotoVisibility?: (typeof VISIBILITY_OPTIONS)[number];

  @IsOptional()
  @IsString()
  @IsIn(VISIBILITY_OPTIONS)
  statusVisibility?: (typeof VISIBILITY_OPTIONS)[number];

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

export const CIRCLE_MESSAGE_TYPES = [
  'TEXT',
  'IMAGE',
  'VIDEO',
  'AUDIO',
  'FILE',
  'STICKER',
  'GIF',
  'LOCATION',
  'CONTACT',
  'POLL',
  'PAYMENT_REQUEST',
  'EVENT',
] as const;

export type CircleMessageType = (typeof CIRCLE_MESSAGE_TYPES)[number];

export class SendCircleMessageDto {
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  content?: string;

  @IsOptional()
  @IsString()
  @IsIn(CIRCLE_MESSAGE_TYPES)
  messageType?: CircleMessageType;

  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  clientMessageId?: string;

  @IsOptional()
  @IsString()
  replyToId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  fileUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  fileType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  fileName?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  fileSize?: number;
}

export class CreateStickerDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  label!: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  packName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  emoji?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(350000)
  imageUrl!: string;
}

export class CreatePollDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(280)
  question!: string;

  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(8)
  @IsString({ each: true })
  options!: string[];

  @IsOptional()
  @IsBoolean()
  allowMultiple?: boolean;
}

export class VotePollDto {
  @IsString()
  @IsNotEmpty()
  optionId!: string;
}

export class GifSearchQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(36)
  limit?: number;
}

export class ToggleReactionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  emoji!: string;
}

export class SaveMessageDto {
  @IsOptional()
  @IsString()
  @MaxLength(240)
  note?: string;
}

export class ForwardMessageDto {
  @IsString()
  @IsNotEmpty()
  targetChannelId!: string;
}

export class MarkReadDto {
  @IsString()
  @IsNotEmpty()
  messageId!: string;
}

export class UpsertDraftDto {
  @IsString()
  @MaxLength(8000)
  content!: string;

  @IsOptional()
  @IsString()
  replyToId?: string | null;
}

export class StartCallDto {
  @IsString()
  @IsNotEmpty()
  channelId!: string;

  @IsOptional()
  @IsBoolean()
  isVideo?: boolean;

  @IsOptional()
  @IsString()
  @IsIn(CALL_MODES)
  mode?: (typeof CALL_MODES)[number];

  @IsOptional()
  @IsString()
  @IsIn(CALL_NETWORK_PROFILES)
  qualityMode?: CallNetworkProfile;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  deviceKey?: string;

  @IsOptional()
  @IsString()
  @IsIn(DEVICE_PLATFORMS)
  platform?: (typeof DEVICE_PLATFORMS)[number];

  @IsOptional()
  @IsString()
  targetUserId?: string;
}

export class CallTokenQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  deviceKey?: string;

  @IsOptional()
  @IsString()
  @IsIn(DEVICE_PLATFORMS)
  platform?: (typeof DEVICE_PLATFORMS)[number];

  @IsOptional()
  @IsString()
  @IsIn(CALL_NETWORK_PROFILES)
  networkProfile?: CallNetworkProfile;
}

export class UpdateCallParticipantDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  deviceKey?: string;

  @IsOptional()
  @IsString()
  @IsIn(CALL_NETWORK_PROFILES)
  networkProfile?: CallNetworkProfile;

  @IsOptional()
  @IsBoolean()
  audioMuted?: boolean;

  @IsOptional()
  @IsBoolean()
  videoEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  screenSharing?: boolean;

  @IsOptional()
  @IsBoolean()
  isOnHold?: boolean;
}

export class TransferCallDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  targetDeviceKey!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  fromDeviceKey?: string;

  @IsOptional()
  @IsString()
  @IsIn(DEVICE_PLATFORMS)
  platform?: (typeof DEVICE_PLATFORMS)[number];
}

export class LeaveCallDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  deviceKey?: string;

  @IsOptional()
  @IsBoolean()
  endForAll?: boolean;
}

// -----------------------------------------------------------------------------
// Phase 3: Communities, Categories, 8 Channel Types, Roles, Overrides, Threads & Forums
// -----------------------------------------------------------------------------

export class CreateCommunityDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsString()
  @IsIn(COMMUNITY_VISIBILITIES)
  visibility?: (typeof COMMUNITY_VISIBILITIES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  iconUrl?: string;
}

export class CreateCategoryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  position?: number;
}

export class CreateCommunityChannelDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  topic?: string;

  @IsOptional()
  @IsString()
  @IsIn(CIRCLE_CHANNEL_TYPES)
  type?: (typeof CIRCLE_CHANNEL_TYPES)[number];

  @IsOptional()
  @IsString()
  categoryId?: string;

  @IsOptional()
  @IsBoolean()
  isPrivate?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(3600)
  slowModeSeconds?: number;
}

export class UpdateChannelSettingsDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  topic?: string;

  @IsOptional()
  @IsString()
  @IsIn(CIRCLE_CHANNEL_TYPES)
  type?: (typeof CIRCLE_CHANNEL_TYPES)[number];

  @IsOptional()
  @IsBoolean()
  isPrivate?: boolean;

  @IsOptional()
  @IsBoolean()
  isLocked?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(3600)
  slowModeSeconds?: number;
}

export class CreateCommunityRoleDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  color?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(500)
  position?: number;

  @IsArray()
  @IsString({ each: true })
  permissions!: string[];
}

export class UpdateCommunityRoleDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  color?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  permissions?: string[];
}

export class AssignMemberRolesDto {
  @IsArray()
  @IsString({ each: true })
  roleIds!: string[];
}

export class UpsertChannelOverrideDto {
  @IsArray()
  @IsString({ each: true })
  allow!: string[];

  @IsArray()
  @IsString({ each: true })
  deny!: string[];
}

export class CreateCommunityInviteDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  expiresInHours?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  maxUses?: number;
}

export class ModerateCommunityMemberDto {
  @IsString()
  @IsNotEmpty()
  targetUserId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  reason?: string;
}

export class MuteCommunityMemberDto {
  @IsString()
  @IsNotEmpty()
  targetUserId!: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(43200)
  durationMinutes!: number;
}

export class CreateThreadDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  title!: string;

  @IsOptional()
  @IsString()
  parentMessageId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  initialMessage?: string;
}

export class SendThreadMessageDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(8000)
  content!: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  clientMessageId?: string;
}

export class UpdateThreadDto {
  @IsOptional()
  @IsBoolean()
  isLocked?: boolean;

  @IsOptional()
  @IsBoolean()
  isArchived?: boolean;
}

export class CreateForumPostDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(12000)
  content!: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];
}

export class UpdateForumPostDto {
  @IsOptional()
  @IsBoolean()
  isPinned?: boolean;

  @IsOptional()
  @IsBoolean()
  isLocked?: boolean;
}

export const CALL_HISTORY_FILTERS = ['all', 'missed', 'incoming', 'outgoing'] as const;
export const STATUS_MEDIA_TYPES = ['TEXT', 'IMAGE', 'VIDEO'] as const;
export const STATUS_PRIVACY_OPTIONS = ['EVERYONE', 'CONTACTS', 'ONLY_ME'] as const;

export class CallHistoryQueryDto {
  @IsOptional()
  @IsString()
  @IsIn(CALL_HISTORY_FILTERS)
  filter?: (typeof CALL_HISTORY_FILTERS)[number];
}

export class CreateCallLinkDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(140)
  title!: string;

  @IsOptional()
  @IsBoolean()
  isVideo?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  channelId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  scheduledFor?: string;
}

export class CreateCircleStatusDto {
  @IsOptional()
  @IsString()
  @IsIn(STATUS_MEDIA_TYPES)
  mediaType?: (typeof STATUS_MEDIA_TYPES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  textContent?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  mediaUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(24)
  bgColor?: string;

  @IsOptional()
  @IsString()
  @IsIn(STATUS_PRIVACY_OPTIONS)
  privacy?: (typeof STATUS_PRIVACY_OPTIONS)[number];
}

export class UpdateCircleStatusDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  textContent?: string;

  @IsOptional()
  @IsString()
  @MaxLength(24)
  bgColor?: string;

  @IsOptional()
  @IsString()
  @IsIn(STATUS_PRIVACY_OPTIONS)
  privacy?: (typeof STATUS_PRIVACY_OPTIONS)[number];
}

export class EditCircleMessageDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(8000)
  content!: string;
}

export class FilesQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  channelId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  fileType?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export const CHAT_THEME_IDS = ['default', 'midnight', 'emerald', 'indigo', 'sunset'] as const;
export const EVENT_RSVP_RESPONSES = ['GOING', 'MAYBE', 'DECLINED'] as const;

export class CreatePaymentRequestDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  upiId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  payeeName!: string;

  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(50000000)
  amountPaise!: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  escrowContractId?: string;
}

export class SubmitPaymentUtrDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  utrNumber!: string;
}

export class CreateChatGatewayOrderDto {
  @IsOptional()
  @IsString()
  @IsIn(['RAZORPAY_ROUTE', 'CASHFREE_EASY_SPLIT'])
  provider?: 'RAZORPAY_ROUTE' | 'CASHFREE_EASY_SPLIT';
}

export class CreateChatEventDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  location?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  startsAt!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  endsAt?: string;
}

export class RsvpChatEventDto {
  @IsString()
  @IsIn(EVENT_RSVP_RESPONSES)
  response!: (typeof EVENT_RSVP_RESPONSES)[number];
}

export class UpdateConversationStateDto {
  @IsOptional()
  @IsBoolean()
  isPinned?: boolean;

  @IsOptional()
  @IsBoolean()
  isFavorite?: boolean;

  @IsOptional()
  @IsBoolean()
  isArchived?: boolean;

  @IsOptional()
  @IsBoolean()
  isMuted?: boolean;

  @IsOptional()
  @IsString()
  @IsIn(CHAT_THEME_IDS)
  chatTheme?: (typeof CHAT_THEME_IDS)[number];
}

export class SearchLocationQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(15)
  limit?: number;
}

export class ReverseLocationQueryDto {
  @Type(() => Number)
  @Min(-90)
  @Max(90)
  lat!: number;

  @Type(() => Number)
  @Min(-180)
  @Max(180)
  lng!: number;
}

export class SendLocationShareDto {
  @IsOptional()
  @IsString()
  @MaxLength(140)
  label?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string;

  @Type(() => Number)
  @Min(-90)
  @Max(90)
  lat!: number;

  @Type(() => Number)
  @Min(-180)
  @Max(180)
  lng!: number;

  @IsOptional()
  @IsBoolean()
  isLive?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  accuracyMeters?: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  source?: string;

  @IsOptional()
  @IsString()
  channelId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  channelIds?: string[];

  @IsOptional()
  @IsString()
  targetUserId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  recipientUserIds?: string[];

  @IsOptional()
  @IsString()
  replyToId?: string;
}
