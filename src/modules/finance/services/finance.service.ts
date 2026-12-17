/**
 * @file finance.service.ts
 * @description Core escrow, payment order creation, webhook capture, milestone settlement, withdrawal, and financial overview logic.
 * @architecture Invoked by `FinanceController` and `WebhooksController`; orchestrates `RazorpayProvider`/`CashfreeProvider` alongside PostgreSQL via `PrismaService` and `LedgerService`.
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import {
  ContractStatus,
  KycStatus,
  LedgerAccountType,
  LedgerDirection,
  MilestoneStatus,
  OrganizationMemberStatus,
  OrganizationRole,
  PaymentOrderStatus,
  PaymentProviderType,
  PayoutStatus,
  Prisma,
  TransferStatus,
  WebhookProcessingState,
} from '@prisma/client';
import { PrismaService } from '../../../prisma.service.js';
import { toJsonSafe, toMinorBigInt } from '../../../common/utils/bigint-json.util.js';
import { LedgerPostingInput, LedgerService } from './ledger.service.js';
import { RazorpayProvider } from '../providers/razorpay.provider.js';
import { CashfreeProvider } from '../providers/cashfree.provider.js';
import { isSandboxEnabled, PaymentProvider } from '../providers/payment-provider.interface.js';
import {
  CreateFundingOrderDto,
  RegisterProviderAccountDto,
  RequestWithdrawalDto,
} from '../dto/finance.dto.js';

/**
 * Manages client escrow funding, webhook verification/capture, milestone releases, payout accounts, and withdrawals.
 */
@Injectable()
export class FinanceService {
  private readonly logger = new Logger(FinanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledgerService: LedgerService,
    private readonly razorpayProvider: RazorpayProvider,
    private readonly cashfreeProvider: CashfreeProvider,
  ) {}

  /**
   * Resolves the concrete payment gateway adapter (`RazorpayProvider` or `CashfreeProvider`) for a provider enum value.
   */
  private getProviderAdapter(provider: PaymentProviderType): PaymentProvider {
    if (provider === PaymentProviderType.RAZORPAY_ROUTE) {
      return this.razorpayProvider;
    }
    return this.cashfreeProvider;
  }

  /**
   * Checks whether `userId` is an active `OWNER` or `MANAGER` of the client's hiring organization.
   */
  private async isOrgManager(orgId: string | null, userId: string): Promise<boolean> {
    if (!orgId) return false;
    const member = await this.prisma.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId: orgId, userId } },
      select: { role: true, status: true },
    });
    return (
      member !== null &&
      member.status === OrganizationMemberStatus.ACTIVE &&
      (member.role === OrganizationRole.OWNER || member.role === OrganizationRole.MANAGER)
    );
  }

  /**
   * Summarizes sandbox vs. live mode and credential/webhook configuration status for supported payment gateways.
   */
  getGatewayStatus() {
    const sandboxFlag = isSandboxEnabled();
    const razorpayKeysPresent =
      Boolean(process.env.RAZORPAY_KEY_ID?.trim()) &&
      Boolean(process.env.RAZORPAY_KEY_SECRET?.trim());
    const razorpayWebhookPresent = Boolean(process.env.RAZORPAY_WEBHOOK_SECRET?.trim());
    const cashfreeKeysPresent =
      Boolean(process.env.CASHFREE_APP_ID?.trim()) &&
      Boolean(process.env.CASHFREE_SECRET_KEY?.trim());
    const cashfreeWebhookPresent = Boolean(process.env.CASHFREE_WEBHOOK_SECRET?.trim());

    return {
      sandboxModeForced: sandboxFlag,
      upiP2pReady: true,
      razorpay: {
        mode: !sandboxFlag && razorpayKeysPresent ? 'LIVE' : 'SANDBOX',
        keysConfigured: razorpayKeysPresent,
        webhookConfigured: razorpayWebhookPresent,
      },
      cashfree: {
        mode: !sandboxFlag && cashfreeKeysPresent ? 'LIVE' : 'SANDBOX',
        keysConfigured: cashfreeKeysPresent,
        webhookConfigured: cashfreeWebhookPresent,
      },
    };
  }

  /**
   * Creates a standalone payment gateway checkout order (defaulting to Razorpay) without creating a milestone Payment row.
   */
  async createDirectGatewayOrder(input: {
    amountMinor: bigint;
    currency: string;
    receipt: string;
    provider?: PaymentProviderType;
    notes?: Record<string, string>;
  }) {
    const providerType = input.provider ?? PaymentProviderType.RAZORPAY_ROUTE;
    const adapter = this.getProviderAdapter(providerType);
    const created = await adapter.createFundingOrder({
      amountMinor: input.amountMinor,
      currency: input.currency || 'INR',
      receipt: input.receipt,
      notes: input.notes ?? {},
    });
    return {
      provider: providerType,
      ...created,
    };
  }

  /**
   * Authoritatively creates a gateway funding order using the database-persisted Milestone amount.
   * Never trusts client-supplied amounts and never marks a milestone FUNDED during order creation.
   */
  async createMilestoneFundingOrder(
    milestoneId: string,
    clientId: string,
    dto: CreateFundingOrderDto,
  ) {
    // Step 1: Load the milestone + contract and verify the caller is the hiring client or an active org manager.
    const milestone = await this.prisma.milestone.findUnique({
      where: { id: milestoneId },
      include: { contract: true },
    });

    if (!milestone) {
      throw new NotFoundException('Milestone not found');
    }

    const isOrgMgr = await this.isOrgManager(
      milestone.contract.clientOrganizationId ?? null,
      clientId,
    );
    if (milestone.contract.clientId !== clientId && !isOrgMgr) {
      throw new ForbiddenException('Only the hiring client can fund this milestone.');
    }

    // Step 2: Verify contract and milestone states permit funding into escrow.
    if (milestone.contract.status && milestone.contract.status !== ContractStatus.ACTIVE) {
      throw new BadRequestException(
        `Contract is ${milestone.contract.status}; milestone funding requires an ACTIVE contract.`,
      );
    }

    if (
      milestone.status !== MilestoneStatus.CREATED &&
      milestone.status !== MilestoneStatus.FUNDING_PENDING
    ) {
      throw new BadRequestException(
        `Milestone is ${milestone.status} and does not require initial funding.`,
      );
    }

    // Step 3: Deduplicate retries via client idempotencyKey, or reuse a matching open pending order.
    const idempotencyKey =
      dto.idempotencyKey?.trim() ||
      `fund:${milestoneId}:${dto.provider}:${crypto.randomUUID()}`;

    const existing = await this.prisma.payment.findUnique({
      where: { idempotencyKey },
    });
    if (existing) {
      return toJsonSafe(existing);
    }

    if (!dto.idempotencyKey && this.prisma.payment.findFirst) {
      const reusablePending = await this.prisma.payment.findFirst({
        where: {
          milestoneId: milestone.id,
          provider: dto.provider,
          currency: milestone.currency,
          status: { in: [PaymentOrderStatus.CREATED, PaymentOrderStatus.PENDING] },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (reusablePending) {
        return toJsonSafe({
          payment: reusablePending,
          checkout: {
            gateway: reusablePending.provider,
            orderId: reusablePending.providerOrderId,
            amountMinor: Number(reusablePending.amountMinor),
            currency: reusablePending.currency,
          },
          reused: true,
        });
      }
    }

    // Step 4: Create a gateway order using the authoritative DB milestone.amountMinor (never a client-supplied price).
    const adapter = this.getProviderAdapter(dto.provider);
    const order = await adapter.createFundingOrder({
      amountMinor: milestone.amountMinor,
      currency: milestone.currency,
      receipt: `ms_${milestone.id.slice(0, 18)}`,
      notes: {
        milestoneId: milestone.id,
        contractId: milestone.contractId,
        clientId,
      },
    });

    // Step 5: Supersede prior pending intents, insert the new PENDING payment, and mark Milestone FUNDING_PENDING atomically.
    const payment = await this.prisma.$transaction(async (tx) => {
      if (tx.payment.updateMany) {
        await tx.payment.updateMany({
          where: {
            milestoneId: milestone.id,
            status: { in: [PaymentOrderStatus.CREATED, PaymentOrderStatus.PENDING] },
          },
          data: { status: PaymentOrderStatus.FAILED },
        });
      }

      const created = await tx.payment.create({
        data: {
          milestoneId: milestone.id,
          clientId,
          provider: dto.provider,
          providerOrderId: order.providerOrderId,
          amountMinor: milestone.amountMinor,
          currency: milestone.currency,
          status: PaymentOrderStatus.PENDING,
          idempotencyKey,
          isSandbox: order.isSandbox,
        },
      });

      await tx.milestone.update({
        where: { id: milestone.id },
        data: { status: MilestoneStatus.FUNDING_PENDING },
      });

      return created;
    });

    return toJsonSafe({
      payment,
      checkout: order.checkoutPayload,
    });
  }

  /**
   * Verifies gateway HMAC signature, deduplicates webhook replays by externalEventId,
   * captures payment, funds milestone escrow, and writes balanced double-entry ledger rows.
   */
  async handleWebhook(
    provider: PaymentProviderType,
    rawBody: Buffer | string,
    signature: string | undefined,
    headerEventId?: string,
    timestamp?: string,
  ) {
    // Step 1: Verify the gateway's HMAC signature against the raw payload bytes before parsing JSON.
    const adapter = this.getProviderAdapter(provider);
    const verified = adapter.verifyWebhookSignature(rawBody, signature, timestamp);

    if (!verified) {
      throw new UnauthorizedException('Invalid payment provider webhook signature');
    }

    // Step 2: Parse the authenticated JSON body and hand off to the idempotent webhook processor.
    const rawString = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(rawString) as Record<string, unknown>;
    } catch {
      throw new BadRequestException('Malformed JSON webhook payload');
    }

    return this.processVerifiedWebhook(provider, rawBody, payload, headerEventId);
  }

  /**
   * Processes a verified or internally authenticated sandbox payment webhook payload.
   */
  private async processVerifiedWebhook(
    provider: PaymentProviderType,
    rawBody: Buffer | string,
    payload: Record<string, unknown>,
    headerEventId?: string,
  ) {
    // Step 1: Normalize the provider payload, hash raw bytes for auditing, and short-circuit already-handled event IDs.
    const adapter = this.getProviderAdapter(provider);
    const parsed = adapter.parseWebhookEvent(payload, headerEventId);
    const payloadHash = crypto.createHash('sha256').update(rawBody).digest('hex');

    const existingEvent = await this.prisma.providerWebhookEvent.findUnique({
      where: { externalEventId: parsed.externalEventId },
    });

    if (existingEvent) {
      if (existingEvent.processingState === WebhookProcessingState.PROCESSED) {
        return {
          status: 'duplicate_ignored',
          externalEventId: parsed.externalEventId,
        };
      }
      if (existingEvent.processingState === WebhookProcessingState.IGNORED) {
        return {
          status: 'ignored',
          externalEventId: parsed.externalEventId,
        };
      }
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Step 2: Ignore non-capture events (e.g., failed/unrelated callbacks) while still logging them for auditability.
        if (parsed.eventType !== 'PAYMENT_CAPTURED' || !parsed.providerOrderId) {
          await tx.providerWebhookEvent.create({
            data: {
              provider,
              externalEventId: parsed.externalEventId,
              eventType: parsed.eventType,
              signatureVerified: true,
              processingState: WebhookProcessingState.IGNORED,
              payloadHash,
              rawPayload: payload as any,
              processedAt: new Date(),
            },
          });
          return {
            status: 'ignored',
            externalEventId: parsed.externalEventId,
          };
        }

        // Step 3: Look up the matching milestone Payment (or fall back to a ChatPaymentRequest if no milestone payment matches).
        const payment = await tx.payment.findUnique({
          where: { providerOrderId: parsed.providerOrderId },
          include: {
            milestone: { select: { id: true, status: true } },
          },
        });

        if (!payment) {
          const chatPayRepo = (tx as any).chatPaymentRequest;
          const chatPayment = chatPayRepo?.findFirst
            ? await chatPayRepo.findFirst({
                where: { gatewayOrderId: parsed.providerOrderId },
              })
            : null;

          if (chatPayment && chatPayment.status !== 'PAID' && chatPayment.status !== 'CANCELLED') {
            if (
              parsed.amountMinor !== undefined &&
              parsed.amountMinor !== BigInt(chatPayment.amountPaise)
            ) {
              throw new BadRequestException(
                'Captured webhook amount does not match chat payment request.',
              );
            }
            await tx.providerWebhookEvent.create({
              data: {
                provider,
                externalEventId: parsed.externalEventId,
                eventType: parsed.eventType,
                signatureVerified: true,
                processingState: WebhookProcessingState.PROCESSED,
                payloadHash,
                rawPayload: payload as any,
                processedAt: new Date(),
              },
            });
            await chatPayRepo.update({
              where: { id: chatPayment.id },
              data: {
                status: 'PAID',
                verifiedMethod:
                  provider === PaymentProviderType.RAZORPAY_ROUTE
                    ? 'RAZORPAY_WEBHOOK'
                    : 'CASHFREE_WEBHOOK',
                gatewayPaymentId: parsed.providerPaymentId ?? null,
                paidAt: new Date(),
              },
            });
            return {
              status: 'processed_chat_payment',
              externalEventId: parsed.externalEventId,
              chatPaymentId: chatPayment.id,
            };
          }

          await tx.providerWebhookEvent.create({
            data: {
              provider,
              externalEventId: parsed.externalEventId,
              eventType: parsed.eventType,
              signatureVerified: true,
              processingState: WebhookProcessingState.IGNORED,
              payloadHash,
              errorMessage: 'Referenced provider order does not match any payment record',
              processedAt: new Date(),
            },
          });
          return {
            status: 'ignored',
            externalEventId: parsed.externalEventId,
          };
        }

        // Step 4: Enforce exact amount parity and verify both payment and milestone are eligible for capture.
        if (parsed.amountMinor !== undefined && parsed.amountMinor !== payment.amountMinor) {
          throw new BadRequestException('Captured webhook amount does not match expected milestone amount.');
        }

        const isPendingOrder =
          payment.status === PaymentOrderStatus.CREATED ||
          payment.status === PaymentOrderStatus.PENDING;
        const milestoneNeedsFunding =
          !payment.milestone ||
          payment.milestone.status === MilestoneStatus.CREATED ||
          payment.milestone.status === MilestoneStatus.FUNDING_PENDING;

        if (!isPendingOrder || !milestoneNeedsFunding) {
          await tx.providerWebhookEvent.create({
            data: {
              provider,
              externalEventId: parsed.externalEventId,
              eventType: parsed.eventType,
              signatureVerified: true,
              processingState: WebhookProcessingState.IGNORED,
              payloadHash,
              errorMessage: `Payment (${payment.status}) or milestone (${payment.milestone?.status}) is not eligible for capture`,
              processedAt: new Date(),
            },
          });
          return {
            status: 'ignored',
            externalEventId: parsed.externalEventId,
            paymentId: payment.id,
            milestoneId: payment.milestoneId,
          };
        }

        // Step 5: Atomically record webhook + attempt, mark Payment CAPTURED and Milestone FUNDED, and credit escrow liability.
        await tx.providerWebhookEvent.create({
          data: {
            provider,
            externalEventId: parsed.externalEventId,
            eventType: parsed.eventType,
            signatureVerified: true,
            processingState: WebhookProcessingState.PROCESSED,
            payloadHash,
            rawPayload: payload as any,
            processedAt: new Date(),
          },
        });

        await tx.paymentAttempt.create({
          data: {
            paymentId: payment.id,
            providerPaymentId: parsed.providerPaymentId ?? null,
            status: 'CAPTURED',
            method: parsed.method ?? null,
            rawMeta: parsed.rawMeta as any,
          },
        });

        await tx.payment.update({
          where: { id: payment.id },
          data: { status: PaymentOrderStatus.CAPTURED },
        });

        await tx.milestone.update({
          where: { id: payment.milestoneId },
          data: { status: MilestoneStatus.FUNDED },
        });

        await this.ledgerService.recordBalancedTransaction(tx, {
          idempotencyKey: `payment_capture:${payment.id}`,
          referenceType: 'PAYMENT',
          referenceId: payment.id,
          description: `Escrow funded via ${provider} (${payment.providerOrderId})`,
          postings: [
            {
              accountCode: `ESCROW_ASSET:${payment.currency}`,
              accountType: LedgerAccountType.ASSET,
              direction: LedgerDirection.DEBIT,
              amountMinor: payment.amountMinor,
              currency: payment.currency,
            },
            {
              accountCode: `ESCROW_LIABILITY:${payment.currency}`,
              accountType: LedgerAccountType.LIABILITY,
              direction: LedgerDirection.CREDIT,
              amountMinor: payment.amountMinor,
              currency: payment.currency,
            },
          ],
        });

        return {
          status: 'processed',
          externalEventId: parsed.externalEventId,
          paymentId: payment.id,
          milestoneId: payment.milestoneId,
        };
      });
    } catch (err) {
      // Why: Handle concurrent webhook race where another worker inserted the same unique externalEventId first.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return {
          status: 'duplicate_ignored',
          externalEventId: parsed.externalEventId,
        };
      }
      throw err;
    }
  }

  /**
   * Releases an APPROVED milestone to the freelancer's ledger balance, splits commission,
   * triggers provider transfer, creates an invoice, and completes contract when all milestones settle.
   */
  async releaseMilestoneEscrow(milestoneId: string, clientId: string) {
    // Step 1: Load milestone with contract + latest CAPTURED payment and verify client authorization and state.
    const milestone = await this.prisma.milestone.findUnique({
      where: { id: milestoneId },
      include: {
        contract: true,
        payments: {
          where: { status: PaymentOrderStatus.CAPTURED },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    if (!milestone) {
      throw new NotFoundException('Milestone not found');
    }

    const isOrgMgr = await this.isOrgManager(
      milestone.contract.clientOrganizationId ?? null,
      clientId,
    );
    if (milestone.contract.clientId !== clientId && !isOrgMgr) {
      throw new ForbiddenException('Only the hiring client can release milestone escrow.');
    }

    if (milestone.contract.status && milestone.contract.status !== ContractStatus.ACTIVE) {
      throw new BadRequestException(
        `Contract is ${milestone.contract.status}; escrow release requires an ACTIVE contract.`,
      );
    }

    if (milestone.status !== MilestoneStatus.APPROVED) {
      throw new BadRequestException(
        `Milestone must be APPROVED before escrow release (current: ${milestone.status}).`,
      );
    }

    const payment = milestone.payments[0];
    if (!payment) {
      throw new BadRequestException('No captured escrow payment exists for this milestone.');
    }

    // Step 2: Compute exact platform commission (basis points) and net freelancer payout using BigInt integer math.
    const amountMinor = milestone.amountMinor;
    const platformFeeMinor =
      (amountMinor * BigInt(milestone.contract.commissionBps)) / 10000n;
    const netFreelancerMinor = amountMinor - platformFeeMinor;

    // Atomically lock APPROVED -> SETTLEMENT_PENDING before triggering external transfer
    const lockClaim = await this.prisma.milestone.updateMany({
      where: {
        id: milestone.id,
        status: MilestoneStatus.APPROVED,
      },
      data: { status: MilestoneStatus.SETTLEMENT_PENDING },
    });
    if (lockClaim.count !== 1) {
      throw new ConflictException('Milestone escrow release is already in progress or completed.');
    }

    // Step 3: Look up the freelancer's linked gateway account and execute the transfer; roll back lock on gateway error.
    const adapter = this.getProviderAdapter(payment.provider);
    const linkedAccount = await Promise.resolve(
      this.prisma.providerAccount?.findMany?.({
        where: {
          userId: milestone.contract.freelancerId,
          provider: payment.provider,
        },
        take: 1,
      }),
    )
      .then((rows) => (Array.isArray(rows) && rows.length > 0 ? rows[0] : null))
      .catch(() => null);

    let transferResult: Awaited<ReturnType<PaymentProvider['executeTransfer']>>;
    try {
      transferResult = await adapter.executeTransfer({
        paymentOrderId: payment.providerOrderId,
        linkedAccountId: linkedAccount?.externalAccountId ?? milestone.contract.freelancerId,
        amountMinor: netFreelancerMinor,
        currency: milestone.currency,
      });
    } catch (err) {
      // Why: Release the SETTLEMENT_PENDING lock back to APPROVED so the client can safely retry later.
      await this.prisma.milestone
        .updateMany({
          where: {
            id: milestone.id,
            status: MilestoneStatus.SETTLEMENT_PENDING,
          },
          data: { status: MilestoneStatus.APPROVED },
        })
        .catch(() => undefined);
      throw err;
    }

    // Step 4: Atomically finalize SETTLED state, record Transfer, post double-entry ledger legs, issue Invoice, and check contract completion.
    const releaseSummary = await this.prisma.$transaction(async (tx) => {
      const finalized = await tx.milestone.updateMany({
        where: {
          id: milestone.id,
          status: MilestoneStatus.SETTLEMENT_PENDING,
        },
        data: { status: MilestoneStatus.SETTLED },
      });
      if (finalized.count !== 1) {
        throw new ConflictException('Milestone settlement state conflict.');
      }

      const transfer = await tx.transfer.create({
        data: {
          paymentId: payment.id,
          providerAccountId: linkedAccount?.id ?? null,
          providerTransferId: transferResult.providerTransferId,
          amountMinor: netFreelancerMinor,
          currency: milestone.currency,
          status: transferResult.settled
            ? TransferStatus.SETTLED
            : TransferStatus.PENDING,
        },
      });

      const postings: LedgerPostingInput[] = [
        {
          accountCode: `ESCROW_LIABILITY:${milestone.currency}`,
          accountType: LedgerAccountType.LIABILITY,
          direction: LedgerDirection.DEBIT,
          amountMinor,
          currency: milestone.currency,
        },
        {
          accountCode: `USER_AVAILABLE:${milestone.contract.freelancerId}:${milestone.currency}`,
          accountType: LedgerAccountType.LIABILITY,
          ownerUserId: milestone.contract.freelancerId,
          direction: LedgerDirection.CREDIT,
          amountMinor: netFreelancerMinor,
          currency: milestone.currency,
        },
      ];

      if (platformFeeMinor > 0n) {
        postings.push({
          accountCode: `PLATFORM_FEE_REVENUE:${milestone.currency}`,
          accountType: LedgerAccountType.REVENUE,
          direction: LedgerDirection.CREDIT,
          amountMinor: platformFeeMinor,
          currency: milestone.currency,
        });
      }

      await this.ledgerService.recordBalancedTransaction(tx, {
        idempotencyKey: `milestone_release:${milestone.id}`,
        referenceType: 'SETTLEMENT',
        referenceId: milestone.id,
        description: `Released milestone ${milestone.title} (${milestone.contract.commissionBps} bps fee)`,
        postings,
      });

      const invoice = await tx.invoice.create({
        data: {
          contractId: milestone.contractId,
          paymentId: payment.id,
          invoiceNumber: `INV-${new Date().getUTCFullYear()}-${crypto
            .randomBytes(4)
            .toString('hex')
            .toUpperCase()}`,
          subtotalMinor: amountMinor,
          platformFeeMinor,
          taxMinor: 0n,
          totalMinor: amountMinor,
          currency: milestone.currency,
        },
      });

      await tx.clientProfile.updateMany({
        where: { userId: milestone.contract.clientId },
        data: { totalSpentMinor: { increment: amountMinor } },
      });

      const remainingOpen = await tx.milestone.count({
        where: {
          contractId: milestone.contractId,
          status: { notIn: [MilestoneStatus.SETTLED, MilestoneStatus.CANCELLED, MilestoneStatus.REFUNDED] },
        },
      });

      if (remainingOpen === 0) {
        await tx.contract.update({
          where: { id: milestone.contractId },
          data: { status: ContractStatus.COMPLETED },
        });
        await tx.freelancerProfile.updateMany({
          where: { userId: milestone.contract.freelancerId },
          data: { completedJobs: { increment: 1 } },
        });
      }

      return {
        milestoneId: milestone.id,
        contractId: milestone.contractId,
        transferId: transfer.id,
        invoiceId: invoice.id,
        grossAmountMinor: amountMinor,
        platformFeeMinor,
        netFreelancerMinor,
      };
    });

    return toJsonSafe(releaseSummary);
  }

  /**
   * Registers a beneficiary payout account for withdrawals (auto-verified only in non-prod sandbox).
   */
  async registerProviderAccount(userId: string, dto: RegisterProviderAccountDto) {
    const existing = await this.prisma.providerAccount.findUnique({
      where: { externalAccountId: dto.externalAccountId.trim() },
    });
    if (existing) {
      throw new ConflictException('Provider beneficiary account is already registered.');
    }

    // Why: Auto-verify only in non-production or explicit sandbox mode; real production accounts require admin KYC review.
    const sandboxAutoVerify =
      (process.env.NODE_ENV !== 'production' ||
        process.env.FINANCE_SANDBOX_MODE === 'true') &&
      isSandboxEnabled();

    const account = await this.prisma.providerAccount.create({
      data: {
        userId,
        provider: dto.provider,
        externalAccountId: dto.externalAccountId.trim(),
        maskedBankLast4: dto.maskedBankLast4?.trim() || '4242',
        kycStatus: sandboxAutoVerify ? KycStatus.VERIFIED : KycStatus.PENDING,
        isSandbox: isSandboxEnabled(),
      },
    });

    return toJsonSafe(account);
  }

  /**
   * Requests a withdrawal strictly bounded by immutable ledger available balance inside a DB transaction.
   */
  async requestWithdrawal(userId: string, dto: RequestWithdrawalDto) {
    const currency = dto.currency ?? 'INR';
    const requestedMinor = toMinorBigInt(dto.amountMinor, 'amountMinor');
    if (requestedMinor <= 0n) {
      throw new BadRequestException('Withdrawal amount must be positive.');
    }

    // Verify ownership and KYC approval before attempting any ledger reservation.
    const providerAccount = await this.prisma.providerAccount.findUnique({
      where: { id: dto.providerAccountId },
    });

    if (!providerAccount || providerAccount.userId !== userId) {
      throw new NotFoundException('Beneficiary payout account not found.');
    }

    if (providerAccount.kycStatus !== KycStatus.VERIFIED) {
      throw new ForbiddenException('Payout account must pass KYC verification before withdrawals.');
    }

    const payoutId = crypto.randomUUID();

    // Step 1: Reserve funds inside a Serializable transaction before calling payment gateway
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this.prisma.$transaction(
          async (tx) => {
            const availableMinor = await this.ledgerService.getCreditMinusDebitBalanceMinor(
              tx,
              `USER_AVAILABLE:${userId}:${currency}`,
            );

            if (availableMinor < requestedMinor) {
              throw new BadRequestException(
                `Insufficient available balance (${availableMinor.toString()} minor units available).`,
              );
            }

            await tx.payout.create({
              data: {
                id: payoutId,
                userId,
                providerAccountId: providerAccount.id,
                amountMinor: requestedMinor,
                currency,
                providerPayoutId: `pending_${payoutId}`,
                status: PayoutStatus.REQUESTED,
              },
            });

            await this.ledgerService.recordBalancedTransaction(tx, {
              idempotencyKey: `payout:${payoutId}`,
              referenceType: 'PAYOUT',
              referenceId: payoutId,
              description: `Withdrawal to ${providerAccount.provider} (*${providerAccount.maskedBankLast4 || '0000'})`,
              postings: [
                {
                  accountCode: `USER_AVAILABLE:${userId}:${currency}`,
                  accountType: LedgerAccountType.LIABILITY,
                  ownerUserId: userId,
                  direction: LedgerDirection.DEBIT,
                  amountMinor: requestedMinor,
                  currency,
                },
                {
                  accountCode: `USER_WITHDRAWN:${userId}:${currency}`,
                  accountType: LedgerAccountType.ASSET,
                  ownerUserId: userId,
                  direction: LedgerDirection.CREDIT,
                  amountMinor: requestedMinor,
                  currency,
                },
              ],
            });
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        );
        break;
      } catch (err) {
        // Why: Retry up to 3 times on PostgreSQL serialization conflicts (P2034) when concurrent withdrawals race.
        const isSerializationConflict =
          err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2034';
        if (isSerializationConflict && attempt < 2) {
          continue;
        }
        throw err;
      }
    }

    // Step 2: Initiate external payout with the gateway; if it fails, write a compensating ledger reversal.
    const adapter = this.getProviderAdapter(providerAccount.provider);
    try {
      const gatewayResult = await adapter.initiatePayout({
        payoutId,
        beneficiaryAccountId: providerAccount.externalAccountId,
        amountMinor: requestedMinor,
        currency,
      });

      const finalized = await this.prisma.payout.update({
        where: { id: payoutId },
        data: {
          providerPayoutId: gatewayResult.providerPayoutId,
          status: gatewayResult.settled ? PayoutStatus.SETTLED : PayoutStatus.PROCESSING,
        },
      });
      return toJsonSafe(finalized);
    } catch (err) {
      // Why: Restore reserved funds back to USER_AVAILABLE so failed gateway calls never lock user earnings.
      await this.prisma.$transaction(async (tx) => {
        await tx.payout.update({
          where: { id: payoutId },
          data: { status: PayoutStatus.FAILED },
        });
        await this.ledgerService.recordBalancedTransaction(tx, {
          idempotencyKey: `payout_reversal:${payoutId}`,
          referenceType: 'PAYOUT_REVERSAL',
          referenceId: payoutId,
          description: `Reversed failed payout ${payoutId}`,
          postings: [
            {
              accountCode: `USER_WITHDRAWN:${userId}:${currency}`,
              accountType: LedgerAccountType.ASSET,
              ownerUserId: userId,
              direction: LedgerDirection.DEBIT,
              amountMinor: requestedMinor,
              currency,
            },
            {
              accountCode: `USER_AVAILABLE:${userId}:${currency}`,
              accountType: LedgerAccountType.LIABILITY,
              ownerUserId: userId,
              direction: LedgerDirection.CREDIT,
              amountMinor: requestedMinor,
              currency,
            },
          ],
        });
      });
      throw err;
    }
  }

  /**
   * Executes an authentic server-signed sandbox webhook capture for local development or
   * deployments with FINANCE_SANDBOX_MODE=true explicitly enabled (and no live gateway keys).
   * Blocked in production when FINANCE_SANDBOX_MODE is unset/'false' or when live keys exist.
   */
  async simulateSandboxCaptureForClient(paymentId: string, clientId: string) {
    // Step 1: Block sandbox capture simulation in production unless explicit sandbox mode is set without live keys.
    const isProd = process.env.NODE_ENV === 'production';
    const explicitProdSandbox = process.env.FINANCE_SANDBOX_MODE === 'true';
    const hasLiveGatewayKeys = Boolean(
      (process.env.RAZORPAY_KEY_ID?.trim() && process.env.RAZORPAY_KEY_SECRET?.trim()) ||
      (process.env.CASHFREE_APP_ID?.trim() && process.env.CASHFREE_SECRET_KEY?.trim()),
    );

    if ((isProd && (!explicitProdSandbox || hasLiveGatewayKeys)) || !isSandboxEnabled()) {
      throw new ForbiddenException(
        'Sandbox payment simulation is disabled in production unless FINANCE_SANDBOX_MODE=true is set without live gateway keys.',
      );
    }

    // Step 2: Verify the target Payment exists, is sandbox-flagged, and belongs to the authenticated client.
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
    });

    if (!payment || payment.clientId !== clientId || !payment.isSandbox) {
      throw new NotFoundException('Sandbox payment intent not found.');
    }

    // Step 3: Build a provider-specific capture payload and route it through the real webhook handler.
    const eventId = `evt_sandbox_${payment.id}`;
    if (payment.provider === PaymentProviderType.RAZORPAY_ROUTE) {
      const payload = {
        event: 'payment.captured',
        event_id: eventId,
        payload: {
          payment: {
            entity: {
              id: `pay_sandbox_${payment.id.slice(0, 8)}`,
              order_id: payment.providerOrderId,
              amount: Number(payment.amountMinor),
              currency: payment.currency,
              method: 'sandbox_upi',
            },
          },
        },
      };
      const body = JSON.stringify(payload);
      const configuredSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
      if (configuredSecret || !isProd) {
        const secret = configuredSecret || 'dev-sandbox-razorpay-webhook-secret';
        const sig = crypto.createHmac('sha256', secret).update(body).digest('hex');
        return this.handleWebhook(PaymentProviderType.RAZORPAY_ROUTE, body, sig, eventId);
      }
      // Explicit FINANCE_SANDBOX_MODE=true without external webhook secrets processes after JWT & ownership verification.
      return this.processVerifiedWebhook(PaymentProviderType.RAZORPAY_ROUTE, body, payload, eventId);
    }

    const ts = `${Math.floor(Date.now() / 1000)}`;
    const payload = {
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      event_time: ts,
      data: {
        order: { order_id: payment.providerOrderId },
        payment: {
          cf_payment_id: `cf_sandbox_${payment.id.slice(0, 8)}`,
          payment_amount: Number(payment.amountMinor) / 100,
          payment_group: 'sandbox_upi',
        },
      },
    };
    const body = JSON.stringify(payload);
    const configuredSecret = process.env.CASHFREE_WEBHOOK_SECRET;
    if (configuredSecret || !isProd) {
      const secret = configuredSecret || 'dev-sandbox-cashfree-webhook-secret';
      const sig = crypto
        .createHmac('sha256', secret)
        .update(`${ts}${body}`)
        .digest('base64');
      return this.handleWebhook(PaymentProviderType.CASHFREE_EASY_SPLIT, body, sig, eventId, ts);
    }
    return this.processVerifiedWebhook(PaymentProviderType.CASHFREE_EASY_SPLIT, body, payload, eventId);
  }

  /**
   * Returns complete ledger-backed balances, payouts, payments, 10% commission totals,
   * and enriched GST tax invoices. Each sub-query degrades safely instead of failing
   * the entire overview if any relation is transiently unavailable.
   */
  async getFinancialOverview(userId: string, preferredCurrency = 'INR') {
    const degradedSections: string[] = [];
    // Why: Isolate optional/non-critical sub-queries so transient query failures degrade only that section.
    const safeRun = async <T>(label: string, fallback: T, fn: () => Promise<T>): Promise<T> => {
      try {
        const res = await fn();
        return res ?? fallback;
      } catch (err) {
        degradedSections.push(label);
        this.logger.warn(
          `getFinancialOverview.${label} fallback for user=${userId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return fallback;
      }
    };

    const zeroBalance = (currency: string) => ({
      currency,
      availableBalanceMinor: 0n,
      withdrawnTotalMinor: 0n,
    });

    // Step 1: Load INR/USD ledger balances, payment history, payouts, invoices, and payout accounts concurrently.
    const [inrBalances, usdBalances, payments, payouts, invoices, providerAccounts] =
      await Promise.all([
        safeRun('inrBalances', zeroBalance('INR'), () =>
          this.ledgerService.getUserFinancialBalances(userId, 'INR'),
        ),
        safeRun('usdBalances', zeroBalance('USD'), () =>
          this.ledgerService.getUserFinancialBalances(userId, 'USD'),
        ),
        safeRun('payments', [], () =>
          this.prisma.payment.findMany({
            where: {
              OR: [
                { clientId: userId },
                { milestone: { contract: { freelancerId: userId } } },
              ],
            },
            orderBy: { createdAt: 'desc' },
            take: 30,
            include: {
              milestone: {
                select: {
                  id: true,
                  title: true,
                  status: true,
                  contractId: true,
                  contract: {
                    select: { id: true, title: true, commissionBps: true },
                  },
                },
              },
            },
          }),
        ),
        safeRun('payouts', [], () =>
          this.prisma.payout.findMany({
            where: { userId },
            orderBy: { createdAt: 'desc' },
            take: 30,
          }),
        ),
        safeRun('invoices', [], () =>
          this.prisma.invoice.findMany({
            where: {
              contract: {
                OR: [{ clientId: userId }, { freelancerId: userId }],
              },
            },
            orderBy: { createdAt: 'desc' },
            take: 30,
            include: {
              contract: {
                select: {
                  id: true,
                  title: true,
                  commissionBps: true,
                  clientId: true,
                  freelancerId: true,
                  client: { select: { id: true, fullName: true } },
                  freelancer: { select: { id: true, fullName: true } },
                },
              },
              payment: {
                select: {
                  id: true,
                  provider: true,
                  providerOrderId: true,
                  isSandbox: true,
                },
              },
            },
          }),
        ),
        safeRun('providerAccounts', [], () =>
          this.prisma.providerAccount.findMany({
            where: { userId },
            orderBy: { createdAt: 'desc' },
          }),
        ),
      ]);

    // Step 2: Enrich invoices with computed net payout and aggregate gross, commission, net, and escrow totals.
    const balances = preferredCurrency === 'USD' ? usdBalances : inrBalances;
    const enrichedInvoices = invoices.map((inv: any) => {
      const total = BigInt(inv.totalMinor ?? 0);
      const fee = BigInt(inv.platformFeeMinor ?? 0);
      const netMinor = total > fee ? total - fee : 0n;
      const commissionBps = inv.contract?.commissionBps ?? 1000;
      return {
        ...inv,
        commissionBps,
        netPayoutMinor: netMinor,
      };
    });

    const grossSettledMinor = enrichedInvoices.reduce(
      (sum: bigint, inv: any) => sum + BigInt(inv.totalMinor ?? 0),
      0n,
    );
    const totalCommissionMinor = enrichedInvoices.reduce(
      (sum: bigint, inv: any) => sum + BigInt(inv.platformFeeMinor ?? 0),
      0n,
    );
    const netSettledMinor =
      grossSettledMinor > totalCommissionMinor ? grossSettledMinor - totalCommissionMinor : 0n;
    const escrowCapturedMinor = payments
      .filter((p: any) => p.status === PaymentOrderStatus.CAPTURED)
      .reduce((sum: bigint, p: any) => sum + BigInt(p.amountMinor ?? 0), 0n);

    return toJsonSafe({
      balances: { ...balances },
      balancesByCurrency: {
        INR: { ...inrBalances },
        USD: { ...usdBalances },
      },
      summary: {
        grossSettledMinor,
        totalCommissionMinor,
        netSettledMinor,
        escrowCapturedMinor,
        invoiceCount: enrichedInvoices.length,
        paymentCount: payments.length,
        payoutCount: payouts.length,
      },
      payments,
      payouts,
      invoices: enrichedInvoices,
      providerAccounts,
      diagnostics: {
        degradedSections,
      },
    });
  }
}
