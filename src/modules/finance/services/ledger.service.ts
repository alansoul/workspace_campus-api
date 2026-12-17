/**
 * @file ledger.service.ts
 * @description Immutable double-entry accounting ledger service managing ledger accounts, balanced multi-leg transactions, and exact balance queries.
 * @architecture Used inside Prisma transactions by `FinanceService` and `AdminFinanceService` to write `LedgerAccount`, `LedgerTransaction`, and `LedgerEntry` rows in PostgreSQL.
 */
import { BadRequestException, Injectable } from '@nestjs/common';
import { LedgerAccountType, LedgerDirection, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma.service.js';

/**
 * Represents a single debit or credit leg within a double-entry ledger transaction.
 */
export interface LedgerPostingInput {
  accountCode: string;
  accountType: LedgerAccountType;
  ownerUserId?: string | null;
  direction: LedgerDirection;
  amountMinor: bigint;
  currency: string;
}

/**
 * Payload required to append an idempotent, balanced transaction to the ledger.
 */
export interface RecordBalancedLedgerInput {
  idempotencyKey: string;
  referenceType: string;
  referenceId: string;
  description: string;
  postings: LedgerPostingInput[];
}

/** Accepts either the root PrismaService or an interactive transaction client so callers can compose atomic ledger writes. */
type PrismaExecutor = PrismaService | Prisma.TransactionClient;

/**
 * Provides double-entry ledger primitives ensuring every financial movement sums to zero (DEBIT == CREDIT).
 */
@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Finds a ledger account by its unique `code` or lazily creates it if missing.
   */
  async ensureAccount(
    executor: PrismaExecutor,
    code: string,
    accountType: LedgerAccountType,
    ownerUserId?: string | null,
    currency = 'INR',
  ) {
    const existing = await executor.ledgerAccount.findUnique({
      where: { code },
    });
    if (existing) {
      return existing;
    }

    return executor.ledgerAccount.create({
      data: {
        code,
        accountType,
        ownerUserId: ownerUserId ?? null,
        currency,
      },
    });
  }

  /**
   * Appends an immutable double-entry ledger transaction. Rejects any posting set whose
   * DEBIT sum does not equal its CREDIT sum and deduplicates via `idempotencyKey`.
   */
  async recordBalancedTransaction(
    executor: PrismaExecutor,
    input: RecordBalancedLedgerInput,
  ) {
    // Step 1: Validate that at least two legs exist, all amounts are positive, and DEBITs equal CREDITs.
    if (input.postings.length < 2) {
      throw new BadRequestException('A double-entry ledger transaction requires at least two legs.');
    }

    let debitTotal = 0n;
    let creditTotal = 0n;

    for (const leg of input.postings) {
      if (leg.amountMinor <= 0n) {
        throw new BadRequestException('All ledger posting amounts must be strictly positive.');
      }
      if (leg.direction === LedgerDirection.DEBIT) {
        debitTotal += leg.amountMinor;
      } else {
        creditTotal += leg.amountMinor;
      }
    }

    if (debitTotal !== creditTotal) {
      throw new BadRequestException(
        `Double-entry ledger imbalance rejected: DEBIT=${debitTotal.toString()} CREDIT=${creditTotal.toString()}.`,
      );
    }

    // Step 2: Deduplicate using idempotencyKey so retried webhooks or settlements never double-post.
    const existing = await executor.ledgerTransaction.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      include: { entries: true },
    });
    if (existing) {
      return existing;
    }

    // Step 3: Ensure every referenced LedgerAccount row exists before creating the transaction and its entries.
    const resolvedAccounts: Array<{ accountId: string; leg: LedgerPostingInput }> = [];
    for (const leg of input.postings) {
      const account = await this.ensureAccount(
        executor,
        leg.accountCode,
        leg.accountType,
        leg.ownerUserId,
        leg.currency,
      );
      resolvedAccounts.push({ accountId: account.id, leg });
    }

    return executor.ledgerTransaction.create({
      data: {
        idempotencyKey: input.idempotencyKey,
        referenceType: input.referenceType,
        referenceId: input.referenceId,
        description: input.description,
        entries: {
          create: resolvedAccounts.map(({ accountId, leg }) => ({
            accountId,
            direction: leg.direction,
            amountMinor: leg.amountMinor,
            currency: leg.currency,
          })),
        },
      },
      include: { entries: true },
    });
  }

  /**
   * Derives exact signed account balance from immutable LedgerEntry rows (`CREDIT - DEBIT`).
   */
  async getCreditMinusDebitBalanceMinor(
    executor: PrismaExecutor,
    accountCode: string,
  ): Promise<bigint> {
    const account = await executor.ledgerAccount.findUnique({
      where: { code: accountCode },
      select: { id: true },
    });
    if (!account) {
      return 0n;
    }

    const entries = await executor.ledgerEntry.findMany({
      where: { accountId: account.id },
      select: { direction: true, amountMinor: true },
    });

    // Why: Computing balance from immutable LedgerEntry rows avoids drift from mutable cached balance columns.
    let balance = 0n;
    for (const entry of entries) {
      if (entry.direction === LedgerDirection.CREDIT) {
        balance += entry.amountMinor;
      } else {
        balance -= entry.amountMinor;
      }
    }
    return balance;
  }

  /**
   * Returns a user's non-negative available and withdrawn balances for a given currency (`INR` by default).
   */
  async getUserFinancialBalances(userId: string, currency = 'INR') {
    const [availableMinor, withdrawnMinor] = await Promise.all([
      this.getCreditMinusDebitBalanceMinor(this.prisma, `USER_AVAILABLE:${userId}:${currency}`),
      this.getCreditMinusDebitBalanceMinor(this.prisma, `USER_WITHDRAWN:${userId}:${currency}`),
    ]);

    return {
      currency,
      availableBalanceMinor: availableMinor > 0n ? availableMinor : 0n,
      withdrawnTotalMinor: withdrawnMinor > 0n ? withdrawnMinor : 0n,
    };
  }
}
