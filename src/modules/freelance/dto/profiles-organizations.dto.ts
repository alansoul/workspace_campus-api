import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { OrganizationMemberStatus, OrganizationRole } from '@prisma/client';

export class UpsertFreelancerProfileDto {
  @IsString()
  @MinLength(3)
  @MaxLength(160)
  headline!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  bio?: string;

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
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(40, { each: true })
  languages?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  skills?: string[];

  @IsOptional()
  portfolioItems?: unknown;

  @IsOptional()
  education?: unknown;

  @IsOptional()
  workHistory?: unknown;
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
