/**
 * @file contracts.dto.ts
 * @description Validation DTOs for contract creation, milestone deliverables, tasks, time tracking, reviews, and disputes in Northstar Campus.
 * @architecture Validated automatically by NestJS `ValidationPipe` on requests handled by `ContractsController` before reaching `ContractsService`.
 */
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

/** Defines a single milestone when converting an accepted proposal into a funded contract. */
export class ContractMilestoneInputDto {
  /** Short title describing the milestone deliverable. */
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(160)
  title!: string;

  /** Optional acceptance criteria the deliverable must satisfy before approval. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  criteria?: string;

  /** Milestone payout amount in minor currency units (e.g., paise or cents; minimum 100). */
  @IsInt()
  @Min(100)
  @Max(1000000000)
  amountMinor!: number;

  /** Optional ISO-8601 target due date for completing this milestone. */
  @IsOptional()
  @IsDateString()
  dueAt?: string;
}

/** Optional overrides and milestone schedule provided when accepting a proposal into a contract. */
export class AcceptProposalContractDto {
  /** Optional custom title for the resulting contract. */
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(160)
  title?: string;

  /** Optional custom contract terms or scope notes. */
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  terms?: string;

  /** Optional overall contract deadline in ISO-8601 format. */
  @IsOptional()
  @IsDateString()
  deadline?: string;

  /** Optional custom list of up to 20 contract milestones overriding the proposal's defaults. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ContractMilestoneInputDto)
  milestones?: ContractMilestoneInputDto[];
}

/** Payload submitted by a freelancer when turning in work for a contract milestone. */
export class SubmitDeliverableDto {
  /** Summary notes describing what was completed and how to review it. */
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(8000)
  notes!: string;

  /** Optional uploaded file metadata/references attached to this deliverable. */
  @IsOptional()
  fileRefs?: unknown;
}

/** Client decision payload for approving a milestone deliverable or requesting revisions. */
export class ReviewDeliverableDto {
  /** Optional ID of the specific deliverable record being reviewed. */
  @IsOptional()
  @IsUUID('4')
  deliverableId?: string;

  /** Review outcome: approve and release milestone or request changes. */
  @IsString()
  @IsIn(['APPROVE', 'REQUEST_REVISION'])
  decision!: 'APPROVE' | 'REQUEST_REVISION';

  /** Optional written review notes or revision instructions for the freelancer. */
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  feedback?: string;
}

/** Payload for creating a work item on a contract's project task board. */
export class CreateProjectTaskDto {
  /** Short task title shown on the contract board. */
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(160)
  title!: string;

  /** Optional detailed instructions for the task. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  /** Optional UUID of the contract participant assigned to this task. */
  @IsOptional()
  @IsUUID('4')
  assigneeId?: string;

  /** Optional priority level from Prisma's `TaskPriority` enum. */
  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  /** Optional ISO-8601 due date for the task. */
  @IsOptional()
  @IsDateString()
  dueAt?: string;
}

/** Payload for updating a contract task's status, priority, or assignee. */
export class UpdateProjectTaskDto {
  /** Optional updated workflow status from Prisma's `TaskStatus` enum. */
  @IsOptional()
  @IsEnum(TaskStatus)
  status?: TaskStatus;

  /** Optional updated priority from Prisma's `TaskPriority` enum. */
  @IsOptional()
  @IsEnum(TaskPriority)
  priority?: TaskPriority;

  /** Optional UUID of the newly assigned participant. */
  @IsOptional()
  @IsUUID('4')
  assigneeId?: string;
}

/** Payload for logging a worked time entry against a contract. */
export class LogTimeEntryDto {
  /** ISO-8601 timestamp when work began. */
  @IsDateString()
  startedAt!: string;

  /** Optional ISO-8601 timestamp when work ended. */
  @IsOptional()
  @IsDateString()
  endedAt?: string;

  /** Logged duration in minutes (1 to 1440, i.e., up to 24 hours per entry). */
  @IsInt()
  @Min(1)
  @Max(1440)
  durationMinutes!: number;

  /** Whether the logged time counts as billable work. */
  @IsOptional()
  @IsBoolean()
  isBillable?: boolean;

  /** Optional short description of what was accomplished during this entry. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** Payload for submitting a 1–5 star rating and review on a contract. */
export class SubmitContractReviewDto {
  /** Integer star rating from 1 (lowest) to 5 (highest). */
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  /** Written review feedback (minimum 5 characters). */
  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(3000)
  comment!: string;
}

/** Payload for opening a formal contract or milestone dispute with supporting evidence. */
export class OpenDisputeDto {
  /** Optional UUID of the specific milestone under dispute. */
  @IsOptional()
  @IsUUID('4')
  milestoneId?: string;

  /** Short headline summarizing why the dispute is being opened. */
  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(200)
  reason!: string;

  /** Detailed explanation and timeline of the issue for dispute reviewers. */
  @IsString()
  @IsNotEmpty()
  @MinLength(10)
  @MaxLength(5000)
  evidenceNotes!: string;

  /** Optional uploaded evidence file references supporting the claim. */
  @IsOptional()
  evidenceFiles?: unknown;
}
