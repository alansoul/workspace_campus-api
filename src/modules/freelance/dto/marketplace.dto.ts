/**
 * @file marketplace.dto.ts
 * @description Validation DTOs for marketplace job creation, updates, search filtering, and proposal submissions in Northstar Campus.
 * @architecture Validated by NestJS `ValidationPipe` on `MarketplaceController` routes before delegating to `MarketplaceService`.
 */
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  ContractType,
  ExperienceLevel,
  JobStatus,
  ProposalStatus,
  VisibilityScope,
} from '@prisma/client';

/** Payload for posting or drafting a freelance job on the marketplace. */
export class CreateJobDto {
  /** Job headline shown in search results and detail pages. */
  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(160)
  title!: string;

  /** Full project brief, scope, and expectations. */
  @IsString()
  @IsNotEmpty()
  @MinLength(20)
  @MaxLength(10000)
  description!: string;

  /** Optional category slug or name when not passing `categoryId`. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  category?: string;

  /** Optional UUID referencing a catalog category record. */
  @IsOptional()
  @IsUUID('4')
  categoryId?: string;

  /** Billing/engagement model (`ContractType` enum, e.g., fixed-price or hourly). */
  @IsEnum(ContractType)
  contractType!: ContractType;

  /** Minimum budget in minor currency units (e.g., paise or cents). */
  @IsInt()
  @Min(0)
  @Max(1000000000)
  budgetMinMinor!: number;

  /** Maximum budget in minor currency units. */
  @IsInt()
  @Min(0)
  @Max(1000000000)
  budgetMaxMinor!: number;

  /** Optional target hourly rate in minor currency units for hourly contracts. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000000)
  hourlyRateMinor?: number;

  /** Currency code for all budget fields (`INR` or `USD`). */
  @IsOptional()
  @IsString()
  @IsIn(['INR', 'USD'])
  currency?: 'INR' | 'USD';

  /** Optional target freelancer seniority (`ExperienceLevel` enum). */
  @IsOptional()
  @IsEnum(ExperienceLevel)
  experienceLevel?: ExperienceLevel;

  /** Optional human-readable project length estimate (e.g., "2-4 weeks"). */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  estimatedDuration?: string;

  /** Optional expected weekly commitment cap (1 to 80 hours). */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(80)
  weeklyHoursLimit?: number;

  /** Optional location label for hybrid/on-site work. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  location?: string;

  /** Optional campus vs. global visibility setting (`VisibilityScope` enum). */
  @IsOptional()
  @IsEnum(VisibilityScope)
  visibilityScope?: VisibilityScope;

  /** List of up to 25 required skill tags used for search and matching. */
  @IsArray()
  @ArrayMaxSize(25)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  requiredSkills!: string[];

  /** Optional custom screening questions applicants must answer. */
  @IsOptional()
  screeningQuestions?: unknown;

  /** Optional suggested milestone structure shown to applicants. */
  @IsOptional()
  milestoneTemplates?: unknown;

  /** Optional organization UUID when posting on behalf of a team or company. */
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  /** Optional initial job lifecycle status (`JobStatus` enum, e.g., draft vs. open). */
  @IsOptional()
  @IsEnum(JobStatus)
  status?: JobStatus;
}

/** Partial update payload for editing an existing marketplace job. */
export class UpdateJobDto {
  /** Updated job headline. */
  @IsOptional()
  @IsString()
  @MinLength(5)
  @MaxLength(160)
  title?: string;

  /** Updated project brief. */
  @IsOptional()
  @IsString()
  @MinLength(20)
  @MaxLength(10000)
  description?: string;

  /** Updated category name or slug. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  category?: string;

  /** Updated minimum budget in minor currency units. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000000000)
  budgetMinMinor?: number;

  /** Updated maximum budget in minor currency units. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000000000)
  budgetMaxMinor?: number;

  /** Updated lifecycle status (`JobStatus` enum). */
  @IsOptional()
  @IsEnum(JobStatus)
  status?: JobStatus;

  /** Replacement list of up to 25 required skill tags. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  requiredSkills?: string[];
}

/** Query parameters for filtering, sorting, and paginating marketplace job listings. */
export class ListJobsQueryDto {
  /** Free-text search query across job titles and descriptions. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  /** Filter by category slug or name. */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  category?: string;

  /** Filter by contract billing type (`ContractType` enum). */
  @IsOptional()
  @IsEnum(ContractType)
  contractType?: ContractType;

  /** Filter by target experience level (`ExperienceLevel` enum). */
  @IsOptional()
  @IsEnum(ExperienceLevel)
  experienceLevel?: ExperienceLevel;

  /** Filter jobs requiring a specific skill tag. */
  @IsOptional()
  @IsString()
  @MaxLength(50)
  skill?: string;

  /** Restrict results to all visible, global-only, or campus-only jobs. */
  @IsOptional()
  @IsIn(['ALL', 'GLOBAL', 'CAMPUS'])
  scope?: 'ALL' | 'GLOBAL' | 'CAMPUS';

  /** Filter by job status (`JobStatus` enum). */
  @IsOptional()
  @IsEnum(JobStatus)
  status?: JobStatus;

  /** When true, returns only jobs posted by the signed-in user. */
  @IsOptional()
  @IsBoolean()
  @Type(() => Boolean)
  mine?: boolean;

  /** Filter jobs posted under a specific organization UUID. */
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  /** Minimum budget threshold in minor currency units. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  budgetMinMinor?: number;

  /** Maximum budget threshold in minor currency units. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  budgetMaxMinor?: number;

  /** Result ordering mode: newest, highest budget, or personalized skill match. */
  @IsOptional()
  @IsIn(['newest', 'budget_desc', 'match'])
  sortBy?: 'newest' | 'budget_desc' | 'match';

  /** 1-based page number (1 to 500). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  page?: number;

  /** Maximum number of jobs returned per page (1 to 50). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

/** Single milestone breakdown item proposed by a freelancer inside a job bid. */
export class ProposedMilestoneItemDto {
  /** Short title for the proposed milestone. */
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(160)
  title!: string;

  /** Optional deliverable details or acceptance criteria. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  criteria?: string;

  /** Proposed milestone price in minor currency units (minimum 100). */
  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(1000000000)
  amountMinor!: number;
}

/** Payload for submitting (or drafting) a proposal on a marketplace job. */
export class SubmitJobProposalDto {
  /** Total proposed bid amount in minor currency units (minimum 100). */
  @IsInt()
  @Min(100)
  @Max(1000000000)
  bidAmountMinor!: number;

  /** Proposal pitch explaining approach, qualifications, and timeline (20–8000 chars). */
  @IsString()
  @IsNotEmpty()
  @MinLength(20)
  @MaxLength(8000)
  coverLetter!: string;

  /** Estimated delivery timeline in days (1 to 365). */
  @IsInt()
  @Min(1)
  @Max(365)
  deliveryDays!: number;

  /** Optional breakdown of up to 25 milestone deliverables. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @ValidateNested({ each: true })
  @Type(() => ProposedMilestoneItemDto)
  proposedMilestones?: ProposedMilestoneItemDto[];

  /** Optional answers corresponding to the job's screening questions. */
  @IsOptional()
  screeningAnswers?: unknown;

  /** Optional list of up to 10 uploaded attachment URLs supporting the proposal. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  attachmentUrls?: string[];

  /** Optional organization UUID when applying as an agency/team. */
  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  /** When true, stores the proposal as an unsubmitted draft instead of sending it to the client. */
  @IsOptional()
  @IsBoolean()
  saveAsDraft?: boolean;
}

/** Payload for updating a proposal's workflow status. */
export class UpdateProposalStatusDto {
  /** Target proposal status from Prisma's `ProposalStatus` enum. */
  @IsEnum(ProposalStatus)
  status!: ProposalStatus;
}
