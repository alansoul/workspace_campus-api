/**
 * @file admin-finance.dto.ts
 * @description Request validation DTOs for administrative marketplace operations (KYC review, dispute resolution, reconciliation, and moderation).
 * @architecture Consumed by AdminFinanceController (/admin/marketplace/*) and validated before invoking AdminFinanceService.
 */
import {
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
} from 'class-validator';
import { KycStatus, PaymentProviderType } from '@prisma/client';

/**
 * Request body for approving or rejecting KYC on a freelancer profile or provider payout account.
 */
export class ReviewKycDto {
  /** Distinguishes whether the KYC decision targets a freelancer profile or a provider payout account. */
  @IsString()
  @IsIn(['FREELANCER', 'PROVIDER_ACCOUNT'])
  targetType!: 'FREELANCER' | 'PROVIDER_ACCOUNT';

  /** UUID of the FreelancerProfile or ProviderAccount being reviewed. */
  @IsUUID('4')
  targetId!: string;

  /** Resulting KYC verification status (e.g., VERIFIED, REJECTED). */
  @IsEnum(KycStatus)
  status!: KycStatus;

  /** Optional reviewer notes recorded in the administrative AuditLog. */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

/**
 * Request body for resolving an open contract or milestone dispute.
 */
export class ResolveDisputeDto {
  /** Binding financial outcome chosen by the admin/finance operator. */
  @IsString()
  @IsIn(['RELEASE_TO_FREELANCER', 'REFUND_TO_CLIENT', 'CLOSE_NO_TRANSFER'])
  decision!: 'RELEASE_TO_FREELANCER' | 'REFUND_TO_CLIENT' | 'CLOSE_NO_TRANSFER';

  /** Written justification for the dispute ruling, stored on the Dispute record and AuditLog. */
  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(4000)
  resolutionNotes!: string;
}

/**
 * Request body for comparing a payment gateway's daily settlement total against captured ledger payments.
 */
export class ReconcileSettlementDto {
  /** Payment gateway whose daily settlement report is being reconciled. */
  @IsEnum(PaymentProviderType)
  provider!: PaymentProviderType;

  /** ISO date string identifying the UTC calendar day to reconcile. */
  @IsDateString()
  settlementDate!: string;

  /** Optional ISO currency code (defaults to `INR` in AdminFinanceService). */
  @IsOptional()
  @IsString()
  @MaxLength(8)
  currency?: string;

  /** Total settled amount reported by the gateway in minor currency units. */
  @IsInt()
  @Min(0)
  @Max(10000000000)
  providerTotalMinor!: number;

  /** Optional operator notes explaining any discrepancy or settlement context. */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

/**
 * Request body for moderating (hiding/suspending) or restoring a job listing, review, or user account.
 */
export class ModerateEntityDto {
  /** Kind of marketplace record targeted by the moderation action. */
  @IsString()
  @IsIn(['JOB', 'REVIEW', 'USER'])
  entityType!: 'JOB' | 'REVIEW' | 'USER';

  /** UUID of the Job, Review, or User being moderated or restored. */
  @IsUUID('4')
  entityId!: string;

  /** Whether to hide/suspend (`MODERATE`) or reinstate (`RESTORE`) the target entity. */
  @IsString()
  @IsIn(['MODERATE', 'RESTORE'])
  action!: 'MODERATE' | 'RESTORE';

  /** Optional moderation reason recorded in the AuditLog metadata. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
