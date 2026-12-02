import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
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
import { TaskPriority, TaskStatus } from '@prisma/client';

export class ContractMilestoneInputDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(160)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  criteria?: string;

  @IsInt()
  @Min(100)
  @Max(1000000000)
  amountMinor!: number;

  @IsOptional()
  @IsDateString()
  dueAt?: string;
}

export class AcceptProposalContractDto {
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(160)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  terms?: string;

  @IsOptional()
  @IsDateString()
  deadline?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ContractMilestoneInputDto)
  milestones?: ContractMilestoneInputDto[];
}

export class SubmitDeliverableDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(5000)
  notes!: string;

  @IsOptional()
  fileRefs?: unknown;
}

export class ReviewDeliverableDto {
  @IsOptional()
  @IsUUID('4')
  deliverableId?: string;

  @IsString()
  @IsIn(['APPROVE', 'REQUEST_REVISION'])
  decision!: 'APPROVE' | 'REQUEST_REVISION';

  @IsOptional()
  @IsString()
  @MaxLength(3000)
  feedback?: string;
}

export class CreateProjectTaskDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(160)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsUUID('4')
  assigneeId?: string;

  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @IsOptional()
  @IsDateString()
  dueAt?: string;
}

export class UpdateProjectTaskDto {
  @IsOptional()
  @IsEnum(TaskStatus)
  status?: TaskStatus;

  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  @IsOptional()
  @IsUUID('4')
  assigneeId?: string;
}

export class LogTimeEntryDto {
  @IsDateString()
  startedAt!: string;

  @IsOptional()
  @IsDateString()
  endedAt?: string;

  @IsInt()
  @Min(1)
  @Max(1440)
  durationMinutes!: number;

  @IsOptional()
  @IsBoolean()
  isBillable?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class SubmitContractReviewDto {
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(3000)
  comment!: string;
}

export class OpenDisputeDto {
  @IsOptional()
  @IsUUID('4')
  milestoneId?: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(200)
  reason!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(10)
  @MaxLength(5000)
  evidenceNotes!: string;

  @IsOptional()
  evidenceFiles?: unknown;
}
