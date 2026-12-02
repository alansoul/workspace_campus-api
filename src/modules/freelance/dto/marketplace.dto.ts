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

export class CreateJobDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(160)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(20)
  @MaxLength(10000)
  description!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  category?: string;

  @IsOptional()
  @IsUUID('4')
  categoryId?: string;

  @IsEnum(ContractType)
  contractType!: ContractType;

  @IsInt()
  @Min(0)
  @Max(1000000000)
  budgetMinMinor!: number;

  @IsInt()
  @Min(0)
  @Max(1000000000)
  budgetMaxMinor!: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000000)
  hourlyRateMinor?: number;

  @IsOptional()
  @IsString()
  @IsIn(['INR', 'USD'])
  currency?: 'INR' | 'USD';

  @IsOptional()
  @IsEnum(ExperienceLevel)
  experienceLevel?: ExperienceLevel;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  estimatedDuration?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(80)
  weeklyHoursLimit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  location?: string;

  @IsOptional()
  @IsEnum(VisibilityScope)
  visibilityScope?: VisibilityScope;

  @IsArray()
  @ArrayMaxSize(25)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  requiredSkills!: string[];

  @IsOptional()
  screeningQuestions?: unknown;

  @IsOptional()
  milestoneTemplates?: unknown;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  @IsOptional()
  @IsEnum(JobStatus)
  status?: JobStatus;
}

export class UpdateJobDto {
  @IsOptional()
  @IsString()
  @MinLength(5)
  @MaxLength(160)
  title?: string;

  @IsOptional()
  @IsString()
  @MinLength(20)
  @MaxLength(10000)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  category?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000000000)
  budgetMinMinor?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000000000)
  budgetMaxMinor?: number;

  @IsOptional()
  @IsEnum(JobStatus)
  status?: JobStatus;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  requiredSkills?: string[];
}

export class ListJobsQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  category?: string;

  @IsOptional()
  @IsEnum(ContractType)
  contractType?: ContractType;

  @IsOptional()
  @IsEnum(ExperienceLevel)
  experienceLevel?: ExperienceLevel;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  skill?: string;

  @IsOptional()
  @IsIn(['ALL', 'GLOBAL', 'CAMPUS'])
  scope?: 'ALL' | 'GLOBAL' | 'CAMPUS';

  @IsOptional()
  @IsEnum(JobStatus)
  status?: JobStatus;

  @IsOptional()
  @IsBoolean()
  @Type(() => Boolean)
  mine?: boolean;

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  budgetMinMinor?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  budgetMaxMinor?: number;

  @IsOptional()
  @IsIn(['newest', 'budget_desc', 'match'])
  sortBy?: 'newest' | 'budget_desc' | 'match';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}

export class ProposedMilestoneItemDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(160)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  criteria?: string;

  @Type(() => Number)
  @IsInt()
  @Min(100)
  @Max(1000000000)
  amountMinor!: number;
}

export class SubmitJobProposalDto {
  @IsInt()
  @Min(100)
  @Max(1000000000)
  bidAmountMinor!: number;

  @IsString()
  @IsNotEmpty()
  @MinLength(20)
  @MaxLength(8000)
  coverLetter!: string;

  @IsInt()
  @Min(1)
  @Max(365)
  deliveryDays!: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @ValidateNested({ each: true })
  @Type(() => ProposedMilestoneItemDto)
  proposedMilestones?: ProposedMilestoneItemDto[];

  @IsOptional()
  screeningAnswers?: unknown;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  attachmentUrls?: string[];

  @IsOptional()
  @IsUUID('4')
  organizationId?: string;

  @IsOptional()
  @IsBoolean()
  saveAsDraft?: boolean;
}

export class UpdateProposalStatusDto {
  @IsEnum(ProposalStatus)
  status!: ProposalStatus;
}
