/**
 * @file freelance.dto.ts
 * @description Validation DTOs for the legacy campus-scoped gig creation and proposal submission endpoints in Northstar Campus.
 * @architecture Validated by NestJS `ValidationPipe` on requests to `FreelanceController` before reaching `FreelanceService`.
 */
import { IsInt, IsNotEmpty, IsString, MaxLength, Min } from 'class-validator';

/** Payload for creating a legacy campus-scoped freelance gig. */
export class CreateGigDto {
  /** Short title describing the campus gig. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  title!: string;

  /** Detailed gig requirements and deliverables. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(3000)
  description!: string;

  /** Fixed gig budget (minimum 50 units). */
  @IsInt()
  @Min(50)
  budget!: number;

  /** Category label used to group the gig. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  category!: string;
}

/** Payload for submitting a proposal on a legacy campus gig. */
export class CreateProposalDto {
  /** Proposed bid amount (minimum 50 units). */
  @IsInt()
  @Min(50)
  bidAmount!: number;

  /** Freelancer pitch explaining why they are a good fit for the gig. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  coverLetter!: string;

  /** Estimated number of days to complete the gig (minimum 1). */
  @IsInt()
  @Min(1)
  deliveryDays!: number;
}