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

export class UpdateUserGovernanceDto {
  @IsOptional()
  @IsEnum(AccountStatus)
  status?: AccountStatus;

  @IsOptional()
  @IsBoolean()
  isMarketplaceRestricted?: boolean;

  @IsOptional()
  @IsBoolean()
  isMessagingRestricted?: boolean;

  @IsOptional()
  @IsBoolean()
  isWithdrawalFrozen?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  adminNotes?: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class VerifyStudentDto {
  @IsBoolean()
  verified!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class ReviewStudentVerificationDto {
  @IsString()
  @IsIn(['APPROVED', 'REJECTED', 'EXPIRED'])
  status!: 'APPROVED' | 'REJECTED' | 'EXPIRED';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @IsOptional()
  @IsString()
  expiresAt?: string;
}

export class AssignStaffRoleDto {
  @IsEnum(Role)
  role!: Role;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  universityId?: string | null;

  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class ModerateMarketplaceEntityDto {
  @IsString()
  @IsIn(['JOB', 'SERVICE', 'REVIEW', 'PORTFOLIO'])
  entityType!: 'JOB' | 'SERVICE' | 'REVIEW' | 'PORTFOLIO';

  @IsUUID('4')
  entityId!: string;

  @IsString()
  @IsIn(['MODERATE', 'RESTORE'])
  action!: 'MODERATE' | 'RESTORE';

  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(400)
  reason!: string;
}

export class ManageCategoryDto {
  @IsOptional()
  @IsUUID('4')
  id?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  slug?: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  description?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  skills?: string[];
}

export class UpdateUniversityStatusDto {
  @IsEnum(UniversityStatus)
  status!: UniversityStatus;

  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(400)
  reason!: string;
}

export class AddUniversityDomainDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  domain!: string;

  @IsOptional()
  @IsBoolean()
  isVerified?: boolean;
}

export class ReviewPayoutDto {
  @IsString()
  @IsIn(['MARK_SETTLED', 'MARK_FAILED_REVERSE'])
  action!: 'MARK_SETTLED' | 'MARK_FAILED_REVERSE';

  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  providerPayoutId?: string;
}

export class AdminRefundPaymentDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(500)
  reason!: string;
}

export class UpdateSupportTicketDto {
  @IsOptional()
  @IsEnum(TicketStatus)
  status?: TicketStatus;

  @IsOptional()
  @IsEnum(TicketPriority)
  priority?: TicketPriority;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  assignedToId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  resolutionNotes?: string;
}

export class UpdateContentReportDto {
  @IsEnum(ReportStatus)
  status!: ReportStatus;

  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(500)
  resolutionNote!: string;
}

export class UpsertPlatformSettingDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  key!: string;

  @IsObject()
  valueJson!: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MaxLength(48)
  category?: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  reason?: string;
}

export class CreateSupportTicketDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(4)
  @MaxLength(200)
  subject!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(10)
  @MaxLength(4000)
  description!: string;

  @IsOptional()
  @IsString()
  @MaxLength(48)
  category?: string;

  @IsOptional()
  @IsEnum(TicketPriority)
  priority?: TicketPriority;

  @IsOptional()
  @IsUUID('4')
  contractId?: string;
}

export class CreateContentReportDto {
  @IsString()
  @IsIn(['USER', 'JOB', 'SERVICE', 'REVIEW', 'PORTFOLIO'])
  entityType!: 'USER' | 'JOB' | 'SERVICE' | 'REVIEW' | 'PORTFOLIO';

  @IsUUID('4')
  entityId!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(160)
  reason!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1500)
  details?: string;
}

export class PaginationSearchQuery {
  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  page?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
