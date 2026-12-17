/**
 * @file finance.dto.ts
 * @description Request validation DTOs for client and freelancer finance endpoints (funding orders, payout accounts, and withdrawals).
 * @architecture Consumed by FinanceController (/finance/*) and validated by class-validator pipes before reaching FinanceService.
 */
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

/**
 * Request body for creating a gateway payment order to fund a contract milestone into escrow.
 */
export class CreateFundingOrderDto {
  /** Payment gateway to process this milestone escrow funding order. */
  @IsEnum(PaymentProviderType)
  provider!: PaymentProviderType;

  /** Optional client-generated key used to safely deduplicate retried order creation calls. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  idempotencyKey?: string;
}

/**
 * Request body for registering a freelancer's external payment-gateway beneficiary account for payouts.
 */
export class RegisterProviderAccountDto {
  /** Payment gateway where the external beneficiary account is hosted. */
  @IsEnum(PaymentProviderType)
  provider!: PaymentProviderType;

  /** Gateway-issued beneficiary or linked route account ID (e.g., Razorpay Route account ID). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  externalAccountId!: string;

  /** Optional last four digits of the linked bank account shown in the UI. */
  @IsOptional()
  @IsString()
  @MaxLength(8)
  maskedBankLast4?: string;
}

/**
 * Request body for withdrawing available ledger earnings to a KYC-verified payout account.
 */
export class RequestWithdrawalDto {
  /** UUID of the user's verified ProviderAccount record. */
  @IsUUID('4')
  providerAccountId!: string;

  /** Withdrawal amount in minor currency units (e.g., paise or cents; minimum 100). */
  @IsInt()
  @Min(100)
  @Max(1000000000)
  amountMinor!: number;

  /** Optional ISO currency code (`INR` or `USD`); defaults to `INR` if omitted. */
  @IsOptional()
  @IsString()
  @IsIn(['INR', 'USD'])
  currency?: 'INR' | 'USD';
}
