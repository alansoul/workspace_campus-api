import {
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
} from 'class-validator';
import { PaymentProviderType } from '@prisma/client';

export class CreateFundingOrderDto {
  @IsEnum(PaymentProviderType)
  provider!: PaymentProviderType;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  idempotencyKey?: string;
}

export class RegisterProviderAccountDto {
  @IsEnum(PaymentProviderType)
  provider!: PaymentProviderType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  externalAccountId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(8)
  maskedBankLast4?: string;
}

export class RequestWithdrawalDto {
  @IsUUID('4')
  providerAccountId!: string;

  @IsInt()
  @Min(100)
  @Max(1000000000)
  amountMinor!: number;

  @IsOptional()
  @IsString()
  @IsIn(['INR', 'USD'])
  currency?: 'INR' | 'USD';
}
