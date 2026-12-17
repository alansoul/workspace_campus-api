/**
 * @file auth.dto.ts
 * @description Class-validator Data Transfer Objects (DTOs) for all IAM authentication, linking, profile, and workspace endpoints.
 * @architecture Validated automatically by NestJS `ValidationPipe` on requests to `AuthController` before reaching `AuthService`.
 */
// campus-api/src/modules/iam/dto/auth.dto.ts
import {
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  IsArray,
  ArrayMaxSize,
  IsUrl,
} from 'class-validator';
import { WorkspaceMode } from '@prisma/client';

/**
 * Request body for `POST /auth/request-otp` (`otp/request`) to send a 6-digit email verification code.
 */
export class RequestOtpDto {
  /** Target Gmail or registered university email address. */
  @IsEmail({}, { message: 'Must be a valid email address.' })
  @IsNotEmpty()
  @MaxLength(255, { message: 'Email address must not exceed 255 characters.' })
  email!: string;

  /** Intended auth flow so the server can apply the right account-existence rules and Turnstile action. */
  @IsOptional()
  @IsString()
  @IsIn(['LOGIN', 'REGISTER', 'RESET_PASSWORD', 'LINK_CAMPUS'], {
    message: 'Purpose must be LOGIN, REGISTER, RESET_PASSWORD, or LINK_CAMPUS.',
  })
  purpose?: 'LOGIN' | 'REGISTER' | 'RESET_PASSWORD' | 'LINK_CAMPUS';

  /** Single-use Cloudflare Turnstile token supplied by web browsers. */
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  turnstileToken?: string;

  /** Signed Proof-of-Work challenge JWT issued by `GET /auth/otp/challenge` for native mobile/desktop apps. */
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  nativeChallengeToken?: string;

  /** Nonce suffix that hashes with the challenge nonce to a `000...` SHA-256 digest. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  nativeChallengeSolution?: string;
}

/**
 * Request body for `POST /auth/verify-otp` (`otp/verify`) to verify a 6-digit OTP and sign in or enter password setup.
 */
export class VerifyOtpDto {
  /** Email address that received the OTP. */
  @IsEmail({}, { message: 'Must be a valid email address.' })
  @IsNotEmpty()
  @MaxLength(255, { message: 'Email address must not exceed 255 characters.' })
  email!: string;

  /** 6-digit numeric verification code from the user's inbox. */
  @IsString()
  @Matches(/^\d{6}$/, { message: 'OTP must be exactly 6 numeric digits.' })
  otp!: string;

  /** Optional display name used when creating a brand-new Gmail account during signup. */
  @IsString()
  @IsOptional()
  @MinLength(2, { message: 'Full name must be at least 2 characters.' })
  @MaxLength(100, { message: 'Full name must not exceed 100 characters.' })
  fullName?: string;
}

/**
 * Request body for `POST /auth/verify-and-register` to verify an institutional OTP and create a passworded student account in one step.
 */
export class VerifyAndRegisterDto {
  /** Official college email belonging to a registered university domain. */
  @IsEmail({}, { message: 'Must be a valid official college email.' })
  @IsNotEmpty()
  @MaxLength(255, { message: 'Email address must not exceed 255 characters.' })
  email!: string;

  /** 6-digit verification code sent to the college email. */
  @IsString()
  @Matches(/^\d{6}$/, { message: 'OTP must be exactly 6 numeric digits.' })
  otp!: string;

  /** New account password (hashed with Argon2id on the server). */
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters long.' })
  @MaxLength(128, { message: 'Password must not exceed 128 characters.' })
  password!: string;

  /** Unique public handle (letters, numbers, and underscores only). */
  @IsString()
  @IsNotEmpty()
  @MinLength(3, { message: 'Username must be at least 3 characters long.' })
  @MaxLength(30, { message: 'Username must not exceed 30 characters.' })
  @Matches(/^[a-zA-Z0-9_]+$/, {
    message: 'Username can only contain letters, numbers, and underscores.',
  })
  username!: string;

  /** User's full display name. */
  @IsString()
  @IsNotEmpty()
  @MinLength(2, { message: 'Full name must be at least 2 characters.' })
  @MaxLength(100, { message: 'Full name must not exceed 100 characters.' })
  fullName!: string;

  /** Optional academic branch or department (e.g., `'CSE'`). */
  @IsString()
  @IsOptional()
  @MaxLength(50, { message: 'Branch must not exceed 50 characters.' })
  branch?: string;

  /** Single-use Cloudflare Turnstile token supplied by web browsers. */
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  turnstileToken?: string;

  /** Signed Proof-of-Work challenge JWT for native clients. */
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  nativeChallengeToken?: string;

  /** Proof-of-Work solution string for native clients. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  nativeChallengeSolution?: string;
}

/**
 * Request body for `POST /auth/login` using email and password.
 */
export class LoginDto {
  /** Primary, institutional, or linked Gmail address. */
  @IsEmail({}, { message: 'Must be a valid email address.' })
  @IsNotEmpty()
  @MaxLength(255, { message: 'Email address must not exceed 255 characters.' })
  email!: string;

  /** Plaintext password checked against the stored Argon2id hash. */
  @IsString()
  @IsNotEmpty({ message: 'Password is required.' })
  @MaxLength(128, { message: 'Password must not exceed 128 characters.' })
  password!: string;
}

/**
 * Request body for `POST /auth/password/set` to create an initial password right after OTP verification.
 */
export class SetPasswordDto {
  /** Verified email address completing initial password setup. */
  @IsEmail({}, { message: 'Must be a valid email address.' })
  @IsNotEmpty()
  @MaxLength(255, { message: 'Email address must not exceed 255 characters.' })
  email!: string;

  /** New password (8–128 characters). */
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters long.' })
  @MaxLength(128, { message: 'Password must not exceed 128 characters.' })
  password!: string;

  /** Optional updated display name for the new account. */
  @IsString()
  @IsOptional()
  @MinLength(2, { message: 'Full name must be at least 2 characters.' })
  @MaxLength(100, { message: 'Full name must not exceed 100 characters.' })
  fullName?: string;
}

/**
 * Request body for `POST /auth/campus/link/request` to start linking a university email to an existing account.
 */
export class LinkCampusRequestDto {
  /** Official institutional email address to verify and attach. */
  @IsEmail({}, { message: 'Must be a valid official campus email address.' })
  @IsNotEmpty()
  @MaxLength(255, { message: 'Email address must not exceed 255 characters.' })
  institutionalEmail!: string;
}

/**
 * Request body for `POST /auth/campus/link/verify` to confirm university inbox ownership with an OTP.
 */
export class LinkCampusVerifyDto {
  /** Official institutional email address that received the OTP. */
  @IsEmail({}, { message: 'Must be a valid official campus email address.' })
  @IsNotEmpty()
  @MaxLength(255, { message: 'Email address must not exceed 255 characters.' })
  institutionalEmail!: string;

  /** 6-digit numeric OTP sent to the university inbox. */
  @IsString()
  @Matches(/^\d{6}$/, { message: 'OTP must be exactly 6 numeric digits.' })
  otp!: string;
}

/**
 * Request body for `POST /auth/linked-emails/request` to request an OTP for adding a secondary sign-in email.
 */
export class LinkSecondaryEmailRequestDto {
  /** Secondary Gmail or registered campus email address to connect. */
  @IsEmail({}, { message: 'Must be a valid email address.' })
  @IsNotEmpty()
  @MaxLength(255, { message: 'Email address must not exceed 255 characters.' })
  email!: string;
}

/**
 * Request body for `POST /auth/linked-emails/verify` to confirm and attach a secondary sign-in email.
 */
export class LinkSecondaryEmailVerifyDto {
  /** Secondary email address that received the verification code. */
  @IsEmail({}, { message: 'Must be a valid email address.' })
  @IsNotEmpty()
  @MaxLength(255, { message: 'Email address must not exceed 255 characters.' })
  email!: string;

  /** 6-digit numeric OTP confirming inbox ownership. */
  @IsString()
  @Matches(/^\d{6}$/, { message: 'OTP must be exactly 6 numeric digits.' })
  otp!: string;
}

/**
 * Request body for `POST /auth/password/reset` to replace a forgotten password using an email OTP.
 */
export class ResetPasswordDto {
  /** Account email address (primary, institutional, or linked Gmail). */
  @IsEmail({}, { message: 'Must be a valid email address.' })
  @IsNotEmpty()
  @MaxLength(255, { message: 'Email address must not exceed 255 characters.' })
  email!: string;

  /** 6-digit numeric reset OTP. */
  @IsString()
  @Matches(/^\d{6}$/, { message: 'OTP must be exactly 6 numeric digits.' })
  otp!: string;

  /** Replacement password (8–128 characters). */
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters long.' })
  @MaxLength(128, { message: 'Password must not exceed 128 characters.' })
  newPassword!: string;
}

/**
 * Request body for `PATCH /auth/me` containing optional profile and academic fields to update.
 */
export class UpdateProfileDto {
  /** Updated full display name. */
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  fullName?: string;

  /** Short profile bio (`null` clears the existing bio). */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  bio?: string | null;

  /** Contact phone number (`null` clears it). */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phone?: string | null;

  /** List of up to 30 skill tags (trimmed and deduplicated in `AuthService`). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  skills?: string[];

  /** Public GitHub profile URL requiring `http://` or `https://`. */
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(255)
  githubUrl?: string | null;

  /** Public LinkedIn profile URL requiring `http://` or `https://`. */
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(255)
  linkedinUrl?: string | null;

  /** Academic branch or department (e.g., `'ECE'`). */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  branch?: string | null;

  /** Current semester number (1–12). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  semester?: number | null;

  /** Class section identifier. */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  section?: string | null;

  /** University roll number or student ID. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  rollNumber?: string | null;

  /** Cumulative Grade Point Average on a 0–10 scale. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10)
  cgpa?: number | null;
}

/**
 * Request body for `POST /auth/switch-mode` to change the user's active workspace mode or agency organization.
 */
export class SwitchWorkspaceModeDto {
  /** Target workspace persona (`CLIENT`, `FREELANCER`, `AGENCY`, or `ADMIN`). */
  @IsEnum(WorkspaceMode, {
    message: 'Workspace mode must be CLIENT, FREELANCER, AGENCY, or ADMIN.',
  })
  mode!: WorkspaceMode;

  /** Required or optional agency organization UUID when switching into `AGENCY` workspace mode. */
  @IsOptional()
  @IsUUID('4', { message: 'organizationId must be a valid UUID.' })
  organizationId?: string;
}