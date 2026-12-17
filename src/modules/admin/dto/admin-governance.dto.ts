/**
 * @file admin-governance.dto.ts
 * @description Validated request payload DTOs (Data Transfer Objects) for admin governance and support intake endpoints.
 * @architecture Uses `class-validator` decorators enforced by NestJS `ValidationPipe` before requests reach `AdminGovernanceController` and `SupportIntakeController`.
 */
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  AccountStatus,
  ReportStatus,
  Role,
  TicketPriority,
  TicketStatus,
  UniversityStatus,
} from '@prisma/client';

/**
 * Payload for updating a user's account status, capability restrictions, and internal admin notes.
 */
export class UpdateUserGovernanceDto {
  /** Target account lifecycle status (e.g., ACTIVE, SUSPENDED, BANNED, DEACTIVATED). */
  @IsOptional()
  @IsEnum(AccountStatus)
  status?: AccountStatus;

  /** When true, blocks the user from posting jobs, proposals, or marketplace services. */
  @IsOptional()
  @IsBoolean()
  isMarketplaceRestricted?: boolean;

  /** When true, blocks the user from sending direct messages. */
  @IsOptional()
  @IsBoolean()
  isMessagingRestricted?: boolean;

  /** When true, freezes payout withdrawals from the user's wallet. */
  @IsOptional()
  @IsBoolean()
  isWithdrawalFrozen?: boolean;

  /** Internal staff-only notes saved on the user record. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  adminNotes?: string;

  /** Mandatory justification recorded in the immutable audit log. */
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

/**
 * Payload for toggling a student account's email verification flag directly.
 */
export class VerifyStudentDto {
  /** Whether the student account should be marked verified (`true`) or unverified (`false`). */
  @IsBoolean()
  verified!: boolean;

  /** Optional explanation stored in the audit log. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/**
 * Payload for reviewing a submitted student ID verification request.
 */
export class ReviewStudentVerificationDto {
  /** Review decision for the student's submitted ID proof. */
  @IsString()
  @IsIn(['APPROVED', 'REJECTED', 'EXPIRED'])
  status!: 'APPROVED' | 'REJECTED' | 'EXPIRED';

  /** Optional reviewer feedback or rejection reason. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  /** Optional ISO date string overriding the default 1-year approval expiration. */
  @IsOptional()
  @IsString()
  expiresAt?: string;
}

/**
 * Payload for assigning an RBAC role and optional campus affiliation to a user.
 */
export class AssignStaffRoleDto {
  /** New Prisma `Role` value to assign. */
  @IsEnum(Role)
  role!: Role;

  /** Optional university ID binding (used for campus-scoped roles like `CAMPUS_ADMIN`), or null to clear. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  universityId?: string | null;

  /** Mandatory justification recorded in the immutable audit log. */
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

/**
 * Payload for moderating (hiding/flagging) or restoring a marketplace listing, review, or portfolio item.
 */
export class ModerateMarketplaceEntityDto {
  /** Kind of marketplace record being moderated. */
  @IsString()
  @IsIn(['JOB', 'SERVICE', 'REVIEW', 'PORTFOLIO'])
  entityType!: 'JOB' | 'SERVICE' | 'REVIEW' | 'PORTFOLIO';

  /** UUID v4 primary key of the target entity. */
  @IsUUID('4')
  entityId!: string;

  /** Moderation action to apply (`MODERATE` hides/flags the item; `RESTORE` makes it visible again). */
  @IsString()
  @IsIn(['MODERATE', 'RESTORE'])
  action!: 'MODERATE' | 'RESTORE';

  /** Explanation saved on the record and audit log. */
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(400)
  reason!: string;
}

/**
 * Payload for creating or updating a marketplace category and its associated skills.
 */
export class ManageCategoryDto {
  /** Existing category ID when updating; omit to create or upsert by slug. */
  @IsOptional()
  @IsUUID('4')
  id?: string;

  /** Human-readable category display name. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  /** Optional URL slug override; derived from `name` when omitted. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  slug?: string;

  /** Optional short summary describing the category. */
  @IsOptional()
  @IsString()
  @MaxLength(400)
  description?: string;

  /** Optional list of skill names to upsert and link to this category. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  skills?: string[];
}

/**
 * Payload for updating a university's platform approval status.
 */
export class UpdateUniversityStatusDto {
  /** New `UniversityStatus` lifecycle value. */
  @IsEnum(UniversityStatus)
  status!: UniversityStatus;

  /** Mandatory justification recorded in the audit log. */
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(400)
  reason!: string;
}

/**
 * Payload for adding an institutional email domain to a university.
 */
export class AddUniversityDomainDto {
  /** Institutional domain name (e.g., `iitb.ac.in`), normalized to lowercase on save. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  domain!: string;

  /** Whether the domain is immediately trusted for student email verification (defaults to `true`). */
  @IsOptional()
  @IsBoolean()
  isVerified?: boolean;
}

/**
 * Payload for admin payout settlement or failure-reversal decisions.
 */
export class ReviewPayoutDto {
  /** Settlement resolution action. */
  @IsString()
  @IsIn(['MARK_SETTLED', 'MARK_FAILED_REVERSE'])
  action!: 'MARK_SETTLED' | 'MARK_FAILED_REVERSE';

  /** Mandatory reason describing why the payout was settled or reversed. */
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;

  /** Optional external payment-gateway payout reference ID. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  providerPayoutId?: string;
}

/**
 * Payload for triggering an administrative payment refund.
 */
export class AdminRefundPaymentDto {
  /** Detailed justification for issuing the refund. */
  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

/**
 * Payload for triaging or resolving a support ticket in the admin console.
 */
export class UpdateSupportTicketDto {
  /** Updated ticket workflow status. */
  @IsOptional()
  @IsEnum(TicketStatus)
  status?: TicketStatus;

  /** Updated urgency level. */
  @IsOptional()
  @IsEnum(TicketPriority)
  priority?: TicketPriority;

  /** Staff user ID assigned to handle the ticket, or null to unassign. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  assignedToId?: string | null;

  /** Summary of actions taken to resolve the ticket. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  resolutionNotes?: string;
}

/**
 * Payload for closing or updating a user-submitted content report.
 */
export class UpdateContentReportDto {
  /** Updated report review status. */
  @IsEnum(ReportStatus)
  status!: ReportStatus;

  /** Mandatory explanation of the moderation outcome. */
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(500)
  resolutionNote!: string;
}

/**
 * Payload for creating or updating a non-secret platform setting or feature flag entry.
 */
export class UpsertPlatformSettingDto {
  /** Unique setting identifier (e.g., `platform.feature_flags`); secret-like keys are rejected. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  key!: string;

  /** JSON configuration object stored for this setting key. */
  @IsObject()
  valueJson!: Record<string, unknown>;

  /** Logical grouping label (e.g., `FINANCE`, `OPERATIONS`, `FEATURES`). */
  @IsOptional()
  @IsString()
  @MaxLength(48)
  category?: string;

  /** Optional note explaining why the setting was changed. */
  @IsOptional()
  @IsString()
  @MaxLength(400)
  reason?: string;
}

/**
 * Payload submitted by an authenticated user to open a new support ticket.
 */
export class CreateSupportTicketDto {
  /** Short ticket title summarizing the issue. */
  @IsString()
  @IsNotEmpty()
  @MinLength(4)
  @MaxLength(200)
  subject!: string;

  /** Detailed explanation of the support request. */
  @IsString()
  @IsNotEmpty()
  @MinLength(10)
  @MaxLength(4000)
  description!: string;

  /** Optional category tag (defaults to `'GENERAL'` in the service). */
  @IsOptional()
  @IsString()
  @MaxLength(48)
  category?: string;

  /** Optional requested ticket priority (defaults to `NORMAL`). */
  @IsOptional()
  @IsEnum(TicketPriority)
  priority?: TicketPriority;

  /** Optional contract UUID v4 if the ticket relates to a specific engagement. */
  @IsOptional()
  @IsUUID('4')
  contractId?: string;
}

/**
 * Payload submitted by an authenticated user to report abusive or policy-violating marketplace content.
 */
export class CreateContentReportDto {
  /** Type of marketplace entity being reported. */
  @IsString()
  @IsIn(['USER', 'JOB', 'SERVICE', 'REVIEW', 'PORTFOLIO'])
  entityType!: 'USER' | 'JOB' | 'SERVICE' | 'REVIEW' | 'PORTFOLIO';

  /** UUID v4 primary key of the reported entity. */
  @IsUUID('4')
  entityId!: string;

  /** Short summary reason for the report. */
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(160)
  reason!: string;

  /** Optional extended context or evidence description. */
  @IsOptional()
  @IsString()
  @MaxLength(1500)
  details?: string;
}

/**
 * Reusable query DTO for paginated and text-searchable admin list endpoints.
 */
export class PaginationSearchQuery {
  /** Optional case-insensitive search term. */
  @IsOptional()
  @IsString()
  search?: string;

  /** 1-based page number (1..500). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  page?: number;

  /** Maximum items returned per page (1..100). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
