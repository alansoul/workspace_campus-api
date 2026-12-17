/**
 * @file profiles-organizations.dto.ts
 * @description Validation DTOs for freelancer/client profiles, talent discovery/bookmarking, and agency organization management in Northstar Campus.
 * @architecture Validated by NestJS `ValidationPipe` on `ProfilesController` and `OrganizationsController` routes before reaching `ProfilesService` and `OrganizationsService`.
 */
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { OrganizationMemberStatus, OrganizationRole } from '@prisma/client';

/** Payload for creating or updating the signed-in user's freelancer profile and visibility preferences. */
export class UpsertFreelancerProfileDto {
  /** Optional public display name shown on the talent card and portfolio. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  displayName?: string;

  /** Custom URL-safe slug for the public portfolio link (2–79 alphanumeric, hyphen, or underscore characters). */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  @Matches(/^[a-z0-9][a-z0-9-_]{1,78}$/i, {
    message: 'Profile slug may only contain letters, numbers, hyphens, and underscores.',
  })
  profileSlug?: string;

  /** Uploaded avatar image URL. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  avatarUrl?: string;

  /** Uploaded profile header banner image URL. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  bannerUrl?: string;

  /** Named preset banner style key when not using a custom image. */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  bannerPreset?: string;

  /** Vertical focal point percentage (0–100) used when cropping the profile banner. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  bannerFocalY?: number;

  /** City or campus location label. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  location?: string;

  /** Country name or label. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  country?: string;

  /** Preferred working timezone (e.g., `Asia/Kolkata` or `UTC`). */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  timezone?: string;

  /** Concise elevator pitch (up to 280 characters) shown in search previews. */
  @IsOptional()
  @IsString()
  @MaxLength(280)
  shortIntro?: string;

  /** Primary freelance discipline category. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  primaryCategory?: string;

  /** Required profile headline summarizing the freelancer's core offering. */
  @IsString()
  @MinLength(3)
  @MaxLength(160)
  headline!: string;

  /** Full long-form freelancer biography (up to 8000 characters). */
  @IsOptional()
  @IsString()
  @MaxLength(8000)
  bio?: string;

  /** Primary area of technical or creative specialization. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  mainSpecialization?: string;

  /** Secondary area of specialization. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  secondarySpecialization?: string;

  /** Total years of relevant experience (0–60). */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(60)
  yearsExperience?: number;

  /** Up to 20 preferred client industries. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  preferredIndustries?: string[];

  /** Up to 20 types of projects or engagements preferred. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  workTypes?: string[];

  /** Up to 30 software tools, frameworks, or platforms used. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  tools?: string[];

  /** Summary of key achievements and outcomes delivered for clients. */
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  achievementsSummary?: string;

  /** What sets this freelancer apart from peers. */
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  differentiators?: string;

  /** Narrative summary of services offered. */
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  servicesOfferedSummary?: string;

  /** Hourly rate in minor currency units (e.g., paise or cents). */
  @IsInt()
  @Min(0)
  @Max(100000000)
  hourlyRateMinor!: number;

  /** Currency used for `hourlyRateMinor` and `minBudgetMinor` (`INR` or `USD`). */
  @IsOptional()
  @IsString()
  @IsIn(['INR', 'USD'])
  currency?: 'INR' | 'USD';

  /** Current booking availability state. */
  @IsOptional()
  @IsString()
  @IsIn(['AVAILABLE', 'FULL_TIME', 'PART_TIME', 'UNAVAILABLE'])
  availability?: 'AVAILABLE' | 'FULL_TIME' | 'PART_TIME' | 'UNAVAILABLE';

  /** Self-reported experience tier. */
  @IsOptional()
  @IsString()
  @IsIn(['ENTRY', 'INTERMEDIATE', 'EXPERT'])
  experienceLevel?: 'ENTRY' | 'INTERMEDIATE' | 'EXPERT';

  /** Preferred work setting (`REMOTE`, `HYBRID`, `ONSITE`, or `ANY`). */
  @IsOptional()
  @IsString()
  @IsIn(['REMOTE', 'HYBRID', 'ONSITE', 'ANY'])
  workPreference?: 'REMOTE' | 'HYBRID' | 'ONSITE' | 'ANY';

  /** Preferred engagement structure (`FREELANCE`, `PART_TIME`, `FULL_TIME`, `INTERNSHIP`, or `CONTRACT`). */
  @IsOptional()
  @IsString()
  @IsIn(['FREELANCE', 'PART_TIME', 'FULL_TIME', 'INTERNSHIP', 'CONTRACT'])
  employmentPref?: 'FREELANCE' | 'PART_TIME' | 'FULL_TIME' | 'INTERNSHIP' | 'CONTRACT';

  /** Minimum acceptable project budget in minor currency units. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000000)
  minBudgetMinor?: number;

  /** Weekly hours available for new client work (0–168). */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(168)
  weeklyHours?: number;

  /** Human-readable or date string indicating earliest start availability. */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  earliestStartDate?: string;

  /** Preferred project duration label. */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  preferredDuration?: string;

  /** Preferred client profile (e.g., startups, student clubs, agencies). */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  preferredClientType?: string;

  /** Up to 15 spoken/written languages. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(15)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  languages?: string[];

  /** Up to 50 searchable skill tags. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  skills?: string[];

  /** Structured JSON describing skill proficiency levels or years per skill. */
  @IsOptional()
  skillsDetailJson?: unknown;

  /** Structured JSON list of portfolio showcase items. */
  @IsOptional()
  portfolioItems?: unknown;

  /** Structured JSON list of educational background entries. */
  @IsOptional()
  education?: unknown;

  /** Structured JSON list of prior work experience entries. */
  @IsOptional()
  workHistory?: unknown;

  /** Structured JSON list of certifications and credentials. */
  @IsOptional()
  certificationsJson?: unknown;

  /** Structured JSON mapping external portfolio/social profile links. */
  @IsOptional()
  socialLinksJson?: unknown;

  /** Uploaded resume/CV file URL. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  resumeUrl?: string;

  /** Whether visitors on the public profile may download the attached resume. */
  @IsOptional()
  @IsBoolean()
  allowResumeDownload?: boolean;

  /** Audience allowed to view the profile (`PUBLIC`, `CAMPUS_ONLY`, or `PRIVATE`). */
  @IsOptional()
  @IsString()
  @IsIn(['PUBLIC', 'CAMPUS_ONLY', 'PRIVATE'])
  profileVisibility?: 'PUBLIC' | 'CAMPUS_ONLY' | 'PRIVATE';

  /** Whether the freelancer profile is published in talent search. */
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  /** Per-section visibility toggles stored as JSON. */
  @IsOptional()
  sectionVisibilityJson?: unknown;

  /** Whether to display location on the public profile. */
  @IsOptional()
  @IsBoolean()
  showLocation?: boolean;

  /** Whether to display social links on the public profile. */
  @IsOptional()
  @IsBoolean()
  showSocialLinks?: boolean;

  /** Whether to display the current availability status badge. */
  @IsOptional()
  @IsBoolean()
  showAvailabilityBadge?: boolean;

  /** Whether to display the user's verified campus/university badge. */
  @IsOptional()
  @IsBoolean()
  showUniversityBadge?: boolean;
}

/** Payload for toggling a freelancer profile's published status or audience visibility. */
export class PublishFreelancerProfileDto {
  /** Whether the profile should be published (`true`) or unpublished (`false`). */
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  /** Target visibility scope (`PUBLIC`, `CAMPUS_ONLY`, or `PRIVATE`). */
  @IsOptional()
  @IsString()
  @IsIn(['PUBLIC', 'CAMPUS_ONLY', 'PRIVATE'])
  profileVisibility?: 'PUBLIC' | 'CAMPUS_ONLY' | 'PRIVATE';
}

/** Payload for creating or updating the signed-in user's client/hiring profile. */
export class UpsertClientProfileDto {
  /** Company, club, or organization display name (required). */
  @IsString()
  @MinLength(2)
  @MaxLength(140)
  companyName!: string;

  /** Overview of the client organization and what it builds or hires for. */
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  companyDescription?: string;

  /** Primary industry sector. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  industry?: string;

  /** Team or company size bracket label. */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  companySize?: string;

  /** Public company website URL (requires `http://` or `https://` protocol). */
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(255)
  website?: string;

  /** Headquarters or campus location label. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  location?: string;
}

/** Query parameters for filtering and paginating the public talent directory. */
export class ListTalentQueryDto {
  /** Free-text search across names, headlines, and bios. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  /** Filter talent matching a specific skill tag. */
  @IsOptional()
  @IsString()
  @MaxLength(50)
  skill?: string;

  /** Filter by experience tier (`ENTRY`, `INTERMEDIATE`, or `EXPERT`). */
  @IsOptional()
  @IsString()
  @IsIn(['ENTRY', 'INTERMEDIATE', 'EXPERT'])
  experienceLevel?: string;

  /** Filter by booking availability (`AVAILABLE`, `FULL_TIME`, or `PART_TIME`). */
  @IsOptional()
  @IsString()
  @IsIn(['AVAILABLE', 'FULL_TIME', 'PART_TIME'])
  availability?: string;

  /** Restrict directory results to global public talent or the viewer's campus. */
  @IsOptional()
  @IsString()
  @IsIn(['GLOBAL', 'CAMPUS'])
  scope?: 'GLOBAL' | 'CAMPUS';

  /** Filter talent affiliated with a specific university UUID. */
  @IsOptional()
  @IsUUID('4')
  universityId?: string;

  /** 1-based page number (1 to 500). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  page?: number;

  /** Maximum talent profiles returned per page (1 to 50). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

/** Payload for creating a new agency or team organization. */
export class CreateOrganizationDto {
  /** Display name of the organization (2–120 characters). */
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  /** Optional custom URL slug for the organization. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  slug?: string;

  /** Optional description of the organization's services or mission. */
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  description?: string;

  /** Optional logo image URL (must include protocol). */
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(255)
  logoUrl?: string;

  /** Optional organization website URL (must include protocol). */
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(255)
  website?: string;

  /** Up to 20 areas of agency specialization. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  specializations?: string[];
}

/** Partial update payload for an existing agency or team organization. */
export class UpdateOrganizationDto {
  /** Updated organization display name. */
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  /** Updated organization description. */
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  description?: string;

  /** Updated logo URL (must include protocol). */
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(255)
  logoUrl?: string;

  /** Updated website URL (must include protocol). */
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(255)
  website?: string;

  /** Replacement list of up to 20 agency specializations. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  specializations?: string[];
}

/** Payload for inviting a user (by UUID or email) to join an organization. */
export class InviteOrganizationMemberDto {
  /** Target user UUID when inviting an existing account directly. */
  @IsOptional()
  @IsUUID('4')
  userId?: string;

  /** Target email address when inviting by email. */
  @IsOptional()
  @IsEmail()
  email?: string;

  /** Assigned role inside the organization (`OrganizationRole` enum). */
  @IsEnum(OrganizationRole)
  role!: OrganizationRole;

  /** Optional revenue split in basis points (0–10000, where 10000 equals 100%). */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  revenueShareBps?: number;
}

/** Payload for updating an organization member's role, status, or revenue share. */
export class UpdateOrganizationMemberDto {
  /** Optional updated member role (`OrganizationRole` enum). */
  @IsOptional()
  @IsEnum(OrganizationRole)
  role?: OrganizationRole;

  /** Optional updated membership status (`OrganizationMemberStatus` enum). */
  @IsOptional()
  @IsEnum(OrganizationMemberStatus)
  status?: OrganizationMemberStatus;

  /** Optional updated revenue split in basis points (0–10000, where 10000 equals 100%). */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  revenueShareBps?: number;
}

/** Payload for bookmarking a freelancer profile with an optional private note. */
export class SaveTalentDto {
  /** Optional personal note attached to the saved freelancer bookmark. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
