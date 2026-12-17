/**
 * @file chat.dto.ts
 * @description Request body validation DTOs for starting direct messages and creating campus chat channels.
 * @architecture Consumed by `ChatController` POST routes and validated automatically via `class-validator` decorators.
 */
// campus-api/src/modules/chat/dto/chat.dto.ts
import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

/**
 * Request payload for opening or resuming a 1-to-1 direct conversation.
 * Callers provide at least one peer lookup field (`targetUserId`, `username`, or `friendEmail`).
 */
export class StartDirectChatDto {
  /** Direct user ID of the peer to message. */
  @IsOptional()
  @IsString()
  @MaxLength(128)
  targetUserId?: string;

  /** Peer's `@username` handle (with or without leading `@`). */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  username?: string;

  /** Peer's registered email address. */
  @IsOptional()
  @IsEmail({}, { message: 'Must be a valid email address.' })
  @MaxLength(255)
  friendEmail?: string;

  /** Optional legacy field; server always derives the acting user from the verified JWT. */
  @IsString()
  @IsOptional()
  currentUserId?: string;
}

/**
 * Request payload for creating a new standalone campus chat channel.
 */
export class CreateChannelDto {
  /** Channel slug/name (2–50 characters; letters, numbers, hyphens, and underscores only). */
  @IsString()
  @IsNotEmpty()
  @MinLength(2, { message: 'Channel name must be at least 2 characters.' })
  @MaxLength(50, { message: 'Channel name must not exceed 50 characters.' })
  @Matches(/^[a-zA-Z0-9_-]+$/, {
    message: 'Channel name can only contain letters, numbers, hyphens, and underscores.',
  })
  name!: string;

  /** Optional short summary of the channel's topic or purpose. */
  @IsString()
  @IsOptional()
  @MaxLength(255)
  description?: string;

  /** Optional legacy creator field; ignored in favor of the authenticated JWT user ID. */
  @IsString()
  @IsOptional()
  userId?: string;
}