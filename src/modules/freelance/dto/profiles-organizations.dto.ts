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

export class UpsertFreelancerProfileDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  displayName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  @Matches(/^[a-z0-9][a-z0-9-_]{1,78}$/i, {
    message: 'Profile slug may only contain letters, numbers, hyphens, and underscores.',
  })
  profileSlug?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  avatarUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  bannerUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  bannerPreset?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  bannerFocalY?: number;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  location?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  timezone?: string;

  @IsOptional()
  @IsString()
  @MaxLength(280)
  shortIntro?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  primaryCategory?: string;

  @IsString()
  @MinLength(3)
  @MaxLength(160)
  headline!: string;

  @IsOptional()
  @IsString()
  @MaxLength(8000)
  bio?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  mainSpecialization?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  secondarySpecialization?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(60)
  yearsExperience?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  preferredIndustries?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  workTypes?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  tools?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  achievementsSummary?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  differentiators?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  servicesOfferedSummary?: string;

  @IsInt()
  @Min(0)
  @Max(100000000)
  hourlyRateMinor!: number;

  @IsOptional()
  @IsString()
  @IsIn(['INR', 'USD'])
  currency?: 'INR' | 'USD';

  @IsOptional()
  @IsString()
  @IsIn(['AVAILABLE', 'FULL_TIME', 'PART_TIME', 'UNAVAILABLE'])
  availability?: 'AVAILABLE' | 'FULL_TIME' | 'PART_TIME' | 'UNAVAILABLE';

  @IsOptional()
  @IsString()
  @IsIn(['ENTRY', 'INTERMEDIATE', 'EXPERT'])
  experienceLevel?: 'ENTRY' | 'INTERMEDIATE' | 'EXPERT';

  @IsOptional()
  @IsString()
  @IsIn(['REMOTE', 'HYBRID', 'ONSITE', 'ANY'])
  workPreference?: 'REMOTE' | 'HYBRID' | 'ONSITE' | 'ANY';

  @IsOptional()
  @IsString()
  @IsIn(['FREELANCE', 'PART_TIME', 'FULL_TIME', 'INTERNSHIP', 'CONTRACT'])
  employmentPref?: 'FREELANCE' | 'PART_TIME' | 'FULL_TIME' | 'INTERNSHIP' | 'CONTRACT';

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100000000)
  minBudgetMinor?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(168)
  weeklyHours?: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  earliestStartDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  preferredDuration?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  preferredClientType?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(15)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  languages?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  skills?: string[];

  @IsOptional()
  skillsDetailJson?: unknown;

  @IsOptional()
  portfolioItems?: unknown;

  @IsOptional()
  education?: unknown;

  @IsOptional()
  workHistory?: unknown;

  @IsOptional()
  certificationsJson?: unknown;

  @IsOptional()
  socialLinksJson?: unknown;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  resumeUrl?: string;

  @IsOptional()
  @IsBoolean()
  allowResumeDownload?: boolean;

  @IsOptional()
  @IsString()
  @IsIn(['PUBLIC', 'CAMPUS_ONLY', 'PRIVATE'])
  profileVisibility?: 'PUBLIC' | 'CAMPUS_ONLY' | 'PRIVATE';

  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @IsOptional()
  sectionVisibilityJson?: unknown;

  @IsOptional()
  @IsBoolean()
  showLocation?: boolean;

  @IsOptional()
  @IsBoolean()
  showSocialLinks?: boolean;

  @IsOptional()
  @IsBoolean()
  showAvailabilityBadge?: boolean;

  @IsOptional()
  @IsBoolean()
  showUniversityBadge?: boolean;
}

export class PublishFreelancerProfileDto {
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  @IsOptional()
  @IsString()
  @IsIn(['PUBLIC', 'CAMPUS_ONLY', 'PRIVATE'])
  profileVisibility?: 'PUBLIC' | 'CAMPUS_ONLY' | 'PRIVATE';
}

export class UpsertClientProfileDto {
  @IsString()
  @MinLength(2)
  @MaxLength(140)
  companyName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  companyDescription?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  industry?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  companySize?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(255)
  website?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  location?: string;
}

export class ListTalentQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsString()
  @MaxLength(50)
  skill?: string;

  @IsOptional()
  @IsString()
  @IsIn(['ENTRY', 'INTERMEDIATE', 'EXPERT'])
  experienceLevel?: string;

  @IsOptional()
  @IsString()
  @IsIn(['AVAILABLE', 'FULL_TIME', 'PART_TIME'])
  availability?: string;

  @IsOptional()
  @IsString()
  @IsIn(['GLOBAL', 'CAMPUS'])
  scope?: 'GLOBAL' | 'CAMPUS';

  @IsOptional()
  @IsUUID('4')
  universityId?: string;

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

export class CreateOrganizationDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  slug?: string;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  description?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(255)
  logoUrl?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(255)
  website?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  specializations?: string[];
}

export class UpdateOrganizationDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  description?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(255)
  logoUrl?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(255)
  website?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  specializations?: string[];
}

export class InviteOrganizationMemberDto {
  @IsOptional()
  @IsUUID('4')
  userId?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsEnum(OrganizationRole)
  role!: OrganizationRole;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  revenueShareBps?: number;
}

export class UpdateOrganizationMemberDto {
  @IsOptional()
  @IsEnum(OrganizationRole)
  role?: OrganizationRole;

  @IsOptional()
  @IsEnum(OrganizationMemberStatus)
  status?: OrganizationMemberStatus;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  revenueShareBps?: number;
}

export class SaveTalentDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
