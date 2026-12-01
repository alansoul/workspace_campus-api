import { BadRequestException, Injectable } from '@nestjs/common';
import { LedgerAccountType, LedgerDirection, Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma.service.js';

export interface LedgerPostingInput {
  accountCode: string;
  accountType: LedgerAccountType;
  ownerUserId?: string | null;
  direction: LedgerDirection;
  amountMinor: bigint;
  currency: string;
}

export interface RecordBalancedLedgerInput {
  idempotencyKey: string;
  referenceType: string;
  referenceId: string;
  description: string;
  postings: LedgerPostingInput[];
}

type PrismaExecutor = PrismaService | Prisma.TransactionClient;

@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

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

    const existing = await executor.ledgerTransaction.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      include: { entries: true },
    });
    if (existing) {
      return existing;
    }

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
