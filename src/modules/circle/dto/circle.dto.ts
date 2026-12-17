/**
 * @file circle.dto.ts
 * @description Request-body and query-parameter Data Transfer Objects (DTOs) with class-validator rules for all Circle endpoints.
 * @architecture Used by NestJS ValidationPipe across CircleController, CircleStatusController, CircleCallsController, CircleCommerceController, CircleCommunitiesController, and CircleMediaController.
 */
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

/** Allowed audience scopes for profile/presence privacy settings. */
export const VISIBILITY_OPTIONS = ['EVERYONE', 'CONTACTS', 'NOBODY'] as const;
/** Supported client device platforms for multi-device registration and call handoff. */
export const DEVICE_PLATFORMS = ['WEB', 'ANDROID', 'IOS', 'WINDOWS', 'MACOS', 'LINUX'] as const;
/** Supported Circle voice/video call room topologies. */
export const CALL_MODES = ['DIRECT_ONE_TO_ONE', 'GROUP_CALL', 'HUDDLE', 'STAGE'] as const;
/** Network quality presets clients can request when joining or updating a call. */
export const CALL_NETWORK_PROFILES = [
  'AUTO',
  'HIGH_HD',
  'BALANCED',
  'LOW_BANDWIDTH',
  'AUDIO_ONLY',
] as const;

/** Union type of valid call quality preset strings. */
export type CallNetworkProfile = (typeof CALL_NETWORK_PROFILES)[number];

/**
 * Payload for updating the signed-in user's Circle display profile, avatar, and live presence status.
 */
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

  /** Accepts an HTTPS/relative image URL or a base64 image data URI (hence the 150 KB cap). */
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

/**
 * Payload for updating privacy, notification, AI assist, and quiet-hours preferences.
 */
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

  /** Optional 24h start time string (e.g. "22:00") for silencing notifications. */
  @IsOptional()
  @IsString()
  @MaxLength(10)
  quietHoursStart?: string | null;

  /** Optional 24h end time string (e.g. "07:00") for silencing notifications. */
  @IsOptional()
  @IsString()
  @MaxLength(10)
  quietHoursEnd?: string | null;
}

/**
 * Payload for registering or refreshing a user's active device and push notification token.
 */
export class RegisterCircleDeviceDto {
  /** Stable client-generated identifier used to deduplicate this device across logins. */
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

/**
 * Optional reason payload when blocking another user in Circle.
 */
export class BlockUserDto {
  @IsOptional()
  @IsString()
  @MaxLength(250)
  reason?: string;
}

/**
 * Query parameters for cursor-based message pagination in a conversation.
 */
export class CursorMessagesQueryDto {
  /** Message ID to load older messages strictly before this anchor. */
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

/**
 * Query parameters for searching messages or users across Circle.
 */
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

/** Canonical message kinds supported in Circle conversations. */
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

/** Union type of supported Circle message kinds. */
export type CircleMessageType = (typeof CIRCLE_MESSAGE_TYPES)[number];

/**
 * Payload for sending a new message (text, attachment, sticker, location, etc.) to a channel.
 */
export class SendCircleMessageDto {
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  content?: string;

  @IsOptional()
  @IsString()
  @IsIn(CIRCLE_MESSAGE_TYPES)
  messageType?: CircleMessageType;

  /** Structured payload for rich messages (e.g. location coordinates, poll, or payment card). */
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;

  /** Client-side idempotency key so retries or socket echoes do not create duplicate messages. */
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

/**
 * Payload for adding a custom sticker to the user's or campus sticker library.
 */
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

/**
 * Payload for creating an interactive poll inside a conversation.
 */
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

/**
 * Payload for casting or toggling a vote on a specific poll option.
 */
export class VotePollDto {
  @IsString()
  @IsNotEmpty()
  optionId!: string;
}

/**
 * Query parameters for searching the GIF catalog.
 */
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

/**
 * Payload for adding or removing an emoji reaction on a message.
 */
export class ToggleReactionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  emoji!: string;
}

/**
 * Optional personal note attached when bookmarking a message to Saved Messages.
 */
export class SaveMessageDto {
  @IsOptional()
  @IsString()
  @MaxLength(240)
  note?: string;
}

/**
 * Payload specifying the destination channel when forwarding an existing message.
 */
export class ForwardMessageDto {
  @IsString()
  @IsNotEmpty()
  targetChannelId!: string;
}

/**
 * Payload identifying the latest message ID read by the user in a channel.
 */
export class MarkReadDto {
  @IsString()
  @IsNotEmpty()
  messageId!: string;
}

/**
 * Payload for saving or clearing an unsent message draft in a conversation.
 */
export class UpsertDraftDto {
  @IsString()
  @MaxLength(8000)
  content!: string;

  @IsOptional()
  @IsString()
  replyToId?: string | null;
}

/**
 * Payload for initiating or joining an active voice/video call in a channel.
 */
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

/**
 * Query parameters used when requesting a LiveKit/WebRTC call join token.
 */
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

/**
 * Payload for updating the current user's media/network state while in a call.
 */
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

/**
 * Payload for transferring an ongoing call seamlessly to another logged-in device.
 */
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

/**
 * Payload for leaving a call on one device or ending the call for every participant.
 */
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

/**
 * Payload for creating a new campus community (server/space).
 */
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

/**
 * Payload for creating a channel category group inside a community.
 */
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

/**
 * Payload for creating a new channel within a community.
 */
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

  /** Minimum cooldown (in seconds) between consecutive messages per member (0 disables slow mode). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(3600)
  slowModeSeconds?: number;
}

/**
 * Payload for updating an existing community channel's name, topic, lock, or slow-mode settings.
 */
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

/**
 * Payload for defining a custom permission role inside a community.
 */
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

/**
 * Payload for partially updating a community role's display properties or permission list.
 */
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

/**
 * Payload for assigning the full set of roles held by a community member.
 */
export class AssignMemberRolesDto {
  @IsArray()
  @IsString({ each: true })
  roleIds!: string[];
}

/**
 * Payload for setting per-channel permission allow/deny overrides for a role or member.
 */
export class UpsertChannelOverrideDto {
  @IsArray()
  @IsString({ each: true })
  allow!: string[];

  @IsArray()
  @IsString({ each: true })
  deny!: string[];
}

/**
 * Optional expiration and usage cap settings when generating a community invite link.
 */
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

/**
 * Payload for moderation actions (kick/ban) targeting a specific community member.
 */
export class ModerateCommunityMemberDto {
  @IsString()
  @IsNotEmpty()
  targetUserId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  reason?: string;
}

/**
 * Payload for temporarily muting (timeout) a community member for a number of minutes.
 */
export class MuteCommunityMemberDto {
  @IsString()
  @IsNotEmpty()
  targetUserId!: string;

  /** Timeout length in minutes (0 clears an active mute; max 30 days = 43,200 minutes). */
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(43200)
  durationMinutes!: number;
}

/**
 * Payload for starting a discussion thread off a channel or specific parent message.
 */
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

/**
 * Payload for posting a reply inside an existing thread.
 */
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

/**
 * Payload for locking or archiving a thread.
 */
export class UpdateThreadDto {
  @IsOptional()
  @IsBoolean()
  isLocked?: boolean;

  @IsOptional()
  @IsBoolean()
  isArchived?: boolean;
}

/**
 * Payload for publishing a structured topic post in a community forum channel.
 */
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

/**
 * Payload for pinning or locking a community forum post.
 */
export class UpdateForumPostDto {
  @IsOptional()
  @IsBoolean()
  isPinned?: boolean;

  @IsOptional()
  @IsBoolean()
  isLocked?: boolean;
}

/** Allowed filter tabs for the user's call history endpoint. */
export const CALL_HISTORY_FILTERS = ['all', 'missed', 'incoming', 'outgoing'] as const;
/** Media formats supported for 24-hour ephemeral Circle status updates. */
export const STATUS_MEDIA_TYPES = ['TEXT', 'IMAGE', 'VIDEO'] as const;
/** Audience visibility options for an individual Circle status update. */
export const STATUS_PRIVACY_OPTIONS = ['EVERYONE', 'CONTACTS', 'ONLY_ME'] as const;

/**
 * Query parameters for filtering call history records.
 */
export class CallHistoryQueryDto {
  @IsOptional()
  @IsString()
  @IsIn(CALL_HISTORY_FILTERS)
  filter?: (typeof CALL_HISTORY_FILTERS)[number];
}

/**
 * Payload for creating a shareable call link (instant or scheduled).
 */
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

/**
 * Payload for posting a new 24-hour Circle status story.
 */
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

/**
 * Payload for editing the text, background color, or privacy of an existing status update.
 */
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

/**
 * Payload for updating the text content of a previously sent Circle message.
 */
export class EditCircleMessageDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(8000)
  content!: string;
}

/**
 * Query parameters for listing shared files/media across accessible channels.
 */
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

/** Built-in visual theme identifiers available per conversation. */
export const CHAT_THEME_IDS = ['default', 'midnight', 'emerald', 'indigo', 'sunset'] as const;
/** Allowed RSVP statuses for an in-chat event card. */
export const EVENT_RSVP_RESPONSES = ['GOING', 'MAYBE', 'DECLINED'] as const;

/**
 * Payload for creating an in-chat UPI or gateway-backed payment request card.
 */
export class CreatePaymentRequestDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  upiId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  payeeName!: string;

  /** Amount in paise (100 = ₹1) to avoid floating-point rounding errors; capped at ₹500,000. */
  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(50000000)
  amountPaise!: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;

  /** Optional freelance escrow contract ID to link this chat payment to. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  escrowContractId?: string;
}

/**
 * Payload for submitting a UPI Transaction Reference (UTR) to confirm a manual payment.
 */
export class SubmitPaymentUtrDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  utrNumber!: string;
}

/**
 * Payload for creating a payment gateway checkout order for an in-chat payment request.
 */
export class CreateChatGatewayOrderDto {
  @IsOptional()
  @IsString()
  @IsIn(['RAZORPAY_ROUTE', 'CASHFREE_EASY_SPLIT'])
  provider?: 'RAZORPAY_ROUTE' | 'CASHFREE_EASY_SPLIT';
}

/**
 * Payload for scheduling an event card inside a Circle conversation.
 */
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

/**
 * Payload for recording a user's RSVP response to an in-chat event.
 */
export class RsvpChatEventDto {
  @IsString()
  @IsIn(EVENT_RSVP_RESPONSES)
  response!: (typeof EVENT_RSVP_RESPONSES)[number];
}

/**
 * Payload for toggling per-user conversation flags (pin, favorite, archive, mute, theme).
 */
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

/**
 * Query parameters for searching campus landmarks, addresses, or coordinate/map URLs.
 */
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

/**
 * Query parameters for reverse-geocoding a latitude/longitude pair into a readable address.
 */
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

/**
 * Payload for sharing a static or live location pin to one or more channels or DM recipients.
 */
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

  /** Single destination channel ID (combined with `channelIds` on the server). */
  @IsOptional()
  @IsString()
  channelId?: string;

  /** Additional destination channel IDs for multi-chat location sharing. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  channelIds?: string[];

  /** Single DM recipient user ID (auto-opens a DM channel if needed). */
  @IsOptional()
  @IsString()
  targetUserId?: string;

  /** Additional DM recipient user IDs for multi-user location sharing. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  recipientUserIds?: string[];

  @IsOptional()
  @IsString()
  replyToId?: string;
}
