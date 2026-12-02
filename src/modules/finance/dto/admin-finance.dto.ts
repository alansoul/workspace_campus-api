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

export class ReviewKycDto {
  @IsString()
  @IsIn(['FREELANCER', 'PROVIDER_ACCOUNT'])
  targetType!: 'FREELANCER' | 'PROVIDER_ACCOUNT';

  @IsUUID('4')
  targetId!: string;

  @IsEnum(KycStatus)
  status!: KycStatus;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class ResolveDisputeDto {
  @IsString()
  @IsIn(['RELEASE_TO_FREELANCER', 'REFUND_TO_CLIENT', 'CLOSE_NO_TRANSFER'])
  decision!: 'RELEASE_TO_FREELANCER' | 'REFUND_TO_CLIENT' | 'CLOSE_NO_TRANSFER';

  @IsString()
  @IsNotEmpty()
  @MinLength(5)
  @MaxLength(4000)
  resolutionNotes!: string;
}

export class ReconcileSettlementDto {
  @IsEnum(PaymentProviderType)
  provider!: PaymentProviderType;

  @IsDateString()
  settlementDate!: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  currency?: string;

  @IsInt()
  @Min(0)
  @Max(10000000000)
  providerTotalMinor!: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class ModerateEntityDto {
  @IsString()
  @IsIn(['JOB', 'REVIEW', 'USER'])
  entityType!: 'JOB' | 'REVIEW' | 'USER';

  @IsUUID('4')
  entityId!: string;

  @IsString()
  @IsIn(['MODERATE', 'RESTORE'])
  action!: 'MODERATE' | 'RESTORE';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
