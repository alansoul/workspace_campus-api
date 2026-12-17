/**
 * @file admin-finance.service.ts
 * @description Administrative finance and marketplace operations service handling dashboard metrics, KYC reviews, dispute adjudication, settlement reconciliation, payout reviews, refunds, webhook logs, and moderation.
 * @architecture Invoked by `AdminFinanceController`; coordinates `PrismaService`, `LedgerService`, and `RazorpayProvider`/`CashfreeProvider` with `AuditLog` tracking on mutating actions.
 */
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import {
  ContractStatus,
  DisputeStatus,
  KycStatus,
  LedgerAccountType,
  LedgerDirection,
  MilestoneStatus,
  PaymentOrderStatus,
  PaymentProviderType,
  PayoutStatus,
  Prisma,
  ReconciliationStatus,
  RefundStatus,
  TransferStatus,
} from '@prisma/client';
import { PrismaService } from '../../../prisma.service.js';
import { toJsonSafe, toMinorBigInt } from '../../../common/utils/bigint-json.util.js';
import { LedgerPostingInput, LedgerService } from './ledger.service.js';
import { RazorpayProvider } from '../providers/razorpay.provider.js';
import { CashfreeProvider } from '../providers/cashfree.provider.js';
import { PaymentProvider } from '../providers/payment-provider.interface.js';
import {
  ModerateEntityDto,
  ReconcileSettlementDto,
  ResolveDisputeDto,
  ReviewKycDto,
} from '../dto/admin-finance.dto.js';

/**
 * Executes privileged marketplace finance, compliance, dispute, reconciliation, and moderation operations.
 */
@Injectable()
export class AdminFinanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledgerService: LedgerService,
    private readonly razorpayProvider: RazorpayProvider,
    private readonly cashfreeProvider: CashfreeProvider,
  ) {}

  /**
   * Resolves the payment gateway adapter (`RazorpayProvider` or `CashfreeProvider`) for a given provider type.
   */
  private getProviderAdapter(provider: PaymentProviderType): PaymentProvider {
    return provider === PaymentProviderType.RAZORPAY_ROUTE
      ? this.razorpayProvider
      : this.cashfreeProvider;
  }

  /**
   * Computes live platform-wide marketplace metrics from PostgreSQL without synthetic numbers.
   */
  async getMarketplaceFinanceDashboard() {
    const [
      totalUsers,
      openJobs,
      activeContracts,
      openDisputes,
      platformFeeRevenueMinor,
      escrowLiabilityMinor,
      recentPayouts,
      pendingKycProfiles,
      pendingProviderAccounts,
      reconciliations,
      recentJobs,
      recentReviews,
    ] = await Promise.all([
      this.prisma.user.count(),
      this.prisma.job.count({ where: { status: 'OPEN', isModerated: false } }),
      this.prisma.contract.count({ where: { status: ContractStatus.ACTIVE } }),
      this.prisma.dispute.count({
        where: { status: { in: [DisputeStatus.OPEN, DisputeStatus.UNDER_REVIEW] } },
      }),
      this.ledgerService.getCreditMinusDebitBalanceMinor(
        this.prisma,
        'PLATFORM_FEE_REVENUE:INR',
      ),
      this.ledgerService.getCreditMinusDebitBalanceMinor(
        this.prisma,
        'ESCROW_LIABILITY:INR',
      ),
      this.prisma.payout.findMany({
        orderBy: { createdAt: 'desc' },
        take: 15,
        include: {
          user: { select: { id: true, fullName: true, email: true } },
        },
      }),
      this.prisma.freelancerProfile.findMany({
        where: { kycStatus: KycStatus.PENDING },
        take: 25,
        include: {
          user: { select: { id: true, fullName: true, email: true } },
        },
      }),
      this.prisma.providerAccount.findMany({
        where: { kycStatus: KycStatus.PENDING },
        take: 25,
        include: {
          user: { select: { id: true, fullName: true, email: true } },
        },
      }),
      this.prisma.reconciliationRecord.findMany({
        orderBy: { createdAt: 'desc' },
        take: 15,
      }),
      this.prisma.job.findMany({
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: {
          id: true,
          title: true,
          category: true,
          status: true,
          isModerated: true,
          proposalCount: true,
          createdAt: true,
          client: { select: { id: true, fullName: true } },
        },
      }),
      this.prisma.review.findMany({
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: {
          id: true,
          rating: true,
          comment: true,
          isModerated: true,
          createdAt: true,
          author: { select: { id: true, fullName: true } },
          targetUser: { select: { id: true, fullName: true } },
        },
      }),
    ]);

    return toJsonSafe({
      metrics: {
        totalUsers,
        openJobs,
        activeContracts,
        openDisputes,
        platformFeeRevenueMinor:
          platformFeeRevenueMinor > 0n ? platformFeeRevenueMinor : 0n,
        escrowLiabilityMinor: escrowLiabilityMinor > 0n ? escrowLiabilityMinor : 0n,
      },
      pendingKycProfiles,
      pendingProviderAccounts,
      recentPayouts,
      reconciliations,
      recentJobs,
      recentReviews,
    });
  }

  /**
   * Approves or rejects freelancer KYC or provider beneficiary payout accounts with AuditLog.
   */
  async reviewKycVerification(adminId: string, dto: ReviewKycDto) {
    return this.prisma.$transaction(async (tx) => {
      if (dto.targetType === 'FREELANCER') {
        const existing = await tx.freelancerProfile.findUnique({
          where: { id: dto.targetId },
          select: { id: true },
        });
        if (!existing) {
          throw new NotFoundException('Freelancer profile not found');
        }
        const updated = await tx.freelancerProfile.update({
          where: { id: dto.targetId },
          data: { kycStatus: dto.status },
        });
        await tx.auditLog.create({
          data: {
            actorId: adminId,
            action: 'KYC_REVIEWED',
            targetType: 'FreelancerProfile',
            targetId: dto.targetId,
            metadata: { status: dto.status, notes: dto.notes ?? null },
          },
        });
        return toJsonSafe(updated);
      }

      const existing = await tx.providerAccount.findUnique({
        where: { id: dto.targetId },
        select: { id: true },
      });
      if (!existing) {
        throw new NotFoundException('Provider payout account not found');
      }
      const updated = await tx.providerAccount.update({
        where: { id: dto.targetId },
        data: { kycStatus: dto.status },
      });
      await tx.auditLog.create({
        data: {
          actorId: adminId,
          action: 'KYC_REVIEWED',
          targetType: 'ProviderAccount',
          targetId: dto.targetId,
          metadata: { status: dto.status, notes: dto.notes ?? null },
        },
      });
      return toJsonSafe(updated);
    });
  }

  /**
   * Lists the 50 most recent disputes, optionally filtered by `DisputeStatus`.
   */
  async listDisputes(status?: DisputeStatus) {
    const disputes = await this.prisma.dispute.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        openedBy: { select: { id: true, fullName: true, email: true } },
        contract: {
          select: {
            id: true,
            title: true,
            clientId: true,
            freelancerId: true,
            agreedPriceMinor: true,
          },
        },
        milestone: {
          select: {
            id: true,
            title: true,
            amountMinor: true,
            currency: true,
            status: true,
          },
        },
      },
    });
    return toJsonSafe(disputes);
  }

  /**
   * Adjudicates an active dispute with balanced double-entry ledger settlement or refund
   * and an immutable AuditLog entry. Blocks duplicate adjudication of closed disputes.
   */
  async resolveDispute(disputeId: string, adminId: string, dto: ResolveDisputeDto) {
    // Step 1: Load the dispute, contract, and latest CAPTURED milestone payment, ensuring it is still OPEN or UNDER_REVIEW.
    const dispute = await this.prisma.dispute.findUnique({
      where: { id: disputeId },
      include: {
        contract: true,
        milestone: {
          include: {
            payments: {
              where: { status: PaymentOrderStatus.CAPTURED },
              orderBy: { createdAt: 'desc' },
              take: 1,
            },
          },
        },
      },
    });

    if (!dispute) {
      throw new NotFoundException('Dispute not found');
    }

    if (
      dispute.status !== DisputeStatus.OPEN &&
      dispute.status !== DisputeStatus.UNDER_REVIEW
    ) {
      throw new BadRequestException(
        `Dispute is already ${dispute.status} and cannot be adjudicated again.`,
      );
    }

    const milestone = dispute.milestone;
    const capturedPayment = milestone?.payments?.[0] ?? null;

    // Step 2A: Handle REFUND_TO_CLIENT — lock milestone, trigger gateway refund, update statuses, balance ledger, and audit.
    if (dto.decision === 'REFUND_TO_CLIENT') {
      if (!milestone || !capturedPayment) {
        throw new BadRequestException(
          'A captured milestone payment is required to execute a client refund.',
        );
      }
      if (
        milestone.status === MilestoneStatus.SETTLED ||
        milestone.status === MilestoneStatus.REFUNDED ||
        milestone.status === MilestoneStatus.CANCELLED ||
        milestone.status === MilestoneStatus.SETTLEMENT_PENDING
      ) {
        throw new BadRequestException(
          `Milestone is ${milestone.status} and cannot be refunded cleanly from dispute resolution.`,
        );
      }
      if (capturedPayment.status !== PaymentOrderStatus.CAPTURED) {
        throw new BadRequestException(
          `Payment ${capturedPayment.id} is ${capturedPayment.status} and cannot be refunded.`,
        );
      }

      // Why: Claim SETTLEMENT_PENDING before calling the external gateway so concurrent refund/release requests conflict cleanly.
      const claim = await this.prisma.milestone.updateMany({
        where: {
          id: milestone.id,
          status: {
            notIn: [
              MilestoneStatus.SETTLED,
              MilestoneStatus.REFUNDED,
              MilestoneStatus.CANCELLED,
              MilestoneStatus.SETTLEMENT_PENDING,
            ],
          },
        },
        data: { status: MilestoneStatus.SETTLEMENT_PENDING },
      });
      if (claim.count !== 1) {
        throw new ConflictException('Milestone refund is already in progress or settled.');
      }

      const adapter = this.getProviderAdapter(capturedPayment.provider);
      let gatewayRefund: Awaited<ReturnType<PaymentProvider['initiateRefund']>>;
      try {
        gatewayRefund = await adapter.initiateRefund({
          paymentOrderId: capturedPayment.providerOrderId,
          amountMinor: milestone.amountMinor,
          reason: dto.resolutionNotes,
        });
      } catch (err) {
        // Why: Restore the milestone's prior status if the external refund call fails before DB finalization.
        await this.prisma.milestone
          .updateMany({
            where: { id: milestone.id, status: MilestoneStatus.SETTLEMENT_PENDING },
            data: { status: milestone.status },
          })
          .catch(() => undefined);
        throw err;
      }

      const resolved = await this.prisma.$transaction(async (tx) => {
        // Why: Atomically claim OPEN/UNDER_REVIEW inside the transaction to prevent double resolution on concurrent admin clicks.
        const disputeClaim = await tx.dispute.updateMany({
          where: {
            id: dispute.id,
            status: { in: [DisputeStatus.OPEN, DisputeStatus.UNDER_REVIEW] },
          },
          data: { resolvedById: adminId },
        });
        if (disputeClaim.count !== 1) {
          throw new ConflictException('Dispute has already been resolved concurrently.');
        }

        await tx.refund.create({
          data: {
            paymentId: capturedPayment.id,
            amountMinor: milestone.amountMinor,
            currency: milestone.currency,
            reason: dto.resolutionNotes.trim(),
            providerRefundId: gatewayRefund.providerRefundId,
            status: gatewayRefund.processed
              ? RefundStatus.PROCESSED
              : RefundStatus.INITIATED,
          },
        });

        await tx.payment.update({
          where: { id: capturedPayment.id },
          data: { status: PaymentOrderStatus.REFUNDED },
        });

        await tx.milestone.update({
          where: { id: milestone.id },
          data: { status: MilestoneStatus.REFUNDED },
        });

        // Why: Recompute parent contract status from any other open disputes and active vs. settled milestones.
        const [openDisputes, remainingActive, settledCount] = await Promise.all([
          tx.dispute.count({
            where: {
              contractId: dispute.contractId,
              id: { not: dispute.id },
              status: { in: [DisputeStatus.OPEN, DisputeStatus.UNDER_REVIEW] },
            },
          }),
          tx.milestone.count({
            where: {
              contractId: dispute.contractId,
              id: { not: milestone.id },
              status: {
                notIn: [
                  MilestoneStatus.SETTLED,
                  MilestoneStatus.CANCELLED,
                  MilestoneStatus.REFUNDED,
                ],
              },
            },
          }),
          tx.milestone.count({
            where: {
              contractId: dispute.contractId,
              status: MilestoneStatus.SETTLED,
            },
          }),
        ]);

        const derivedContractStatus =
          openDisputes > 0
            ? ContractStatus.DISPUTED
            : remainingActive > 0
              ? ContractStatus.ACTIVE
              : settledCount > 0
                ? ContractStatus.COMPLETED
                : ContractStatus.CANCELLED;

        await tx.contract.update({
          where: { id: dispute.contractId },
          data: { status: derivedContractStatus },
        });

        await this.ledgerService.recordBalancedTransaction(tx, {
          idempotencyKey: `dispute_refund:${dispute.id}`,
          referenceType: 'REFUND',
          referenceId: dispute.id,
          description: `Dispute ${dispute.id} resolved with full client refund`,
          postings: [
            {
              accountCode: `ESCROW_LIABILITY:${milestone.currency}`,
              accountType: LedgerAccountType.LIABILITY,
              direction: LedgerDirection.DEBIT,
              amountMinor: milestone.amountMinor,
              currency: milestone.currency,
            },
            {
              accountCode: `REFUND_CLEARING:${milestone.currency}`,
              accountType: LedgerAccountType.EXPENSE,
              direction: LedgerDirection.CREDIT,
              amountMinor: milestone.amountMinor,
              currency: milestone.currency,
            },
          ],
        });

        const updatedDispute = await tx.dispute.update({
          where: { id: dispute.id },
          data: {
            status: DisputeStatus.RESOLVED_REFUND,
            resolutionNotes: dto.resolutionNotes.trim(),
            resolvedById: adminId,
          },
        });

        await tx.auditLog.create({
          data: {
            actorId: adminId,
            action: 'DISPUTE_RESOLVED_REFUND',
            targetType: 'Dispute',
            targetId: dispute.id,
            metadata: {
              paymentId: capturedPayment.id,
              amountMinor: milestone.amountMinor.toString(),
            },
          },
        });

        return updatedDispute;
      });

      return toJsonSafe(resolved);
    }

    // Step 2B: Handle RELEASE_TO_FREELANCER — settle milestone, split commission, create Invoice, balance ledger, and audit.
    if (dto.decision === 'RELEASE_TO_FREELANCER') {
      if (!milestone || !capturedPayment) {
        throw new BadRequestException(
          'A captured milestone payment is required to release escrow to freelancer.',
        );
      }
      if (
        milestone.status === MilestoneStatus.SETTLED ||
        milestone.status === MilestoneStatus.REFUNDED ||
        milestone.status === MilestoneStatus.CANCELLED ||
        milestone.status === MilestoneStatus.SETTLEMENT_PENDING
      ) {
        throw new BadRequestException(
          `Milestone is ${milestone.status} and cannot be released again.`,
        );
      }

      const amountMinor = milestone.amountMinor;
      const platformFeeMinor =
        (amountMinor * BigInt(dispute.contract.commissionBps)) / 10000n;
      const netMinor = amountMinor - platformFeeMinor;

      const resolved = await this.prisma.$transaction(async (tx) => {
        const disputeClaim = await tx.dispute.updateMany({
          where: {
            id: dispute.id,
            status: { in: [DisputeStatus.OPEN, DisputeStatus.UNDER_REVIEW] },
          },
          data: { resolvedById: adminId },
        });
        if (disputeClaim.count !== 1) {
          throw new ConflictException('Dispute has already been resolved concurrently.');
        }

        await tx.milestone.update({
          where: { id: milestone.id },
          data: { status: MilestoneStatus.SETTLED },
        });

        await tx.transfer.create({
          data: {
            paymentId: capturedPayment.id,
            providerTransferId: `tr_disp_${dispute.id.slice(0, 8)}`,
            amountMinor: netMinor,
            currency: milestone.currency,
            status: TransferStatus.SETTLED,
          },
        });

        await tx.invoice.create({
          data: {
            contractId: dispute.contractId,
            paymentId: capturedPayment.id,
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
          where: { userId: dispute.contract.clientId },
          data: { totalSpentMinor: { increment: amountMinor } },
        });

        const [openDisputes, remainingActive] = await Promise.all([
          tx.dispute.count({
            where: {
              contractId: dispute.contractId,
              id: { not: dispute.id },
              status: { in: [DisputeStatus.OPEN, DisputeStatus.UNDER_REVIEW] },
            },
          }),
          tx.milestone.count({
            where: {
              contractId: dispute.contractId,
              id: { not: milestone.id },
              status: {
                notIn: [
                  MilestoneStatus.SETTLED,
                  MilestoneStatus.CANCELLED,
                  MilestoneStatus.REFUNDED,
                ],
              },
            },
          }),
        ]);

        const derivedContractStatus =
          openDisputes > 0
            ? ContractStatus.DISPUTED
            : remainingActive === 0
              ? ContractStatus.COMPLETED
              : ContractStatus.ACTIVE;

        await tx.contract.update({
          where: { id: dispute.contractId },
          data: { status: derivedContractStatus },
        });

        if (openDisputes === 0 && remainingActive === 0) {
          await tx.freelancerProfile.updateMany({
            where: { userId: dispute.contract.freelancerId },
            data: { completedJobs: { increment: 1 } },
          });
        }

        const postings: LedgerPostingInput[] = [
          {
            accountCode: `ESCROW_LIABILITY:${milestone.currency}`,
            accountType: LedgerAccountType.LIABILITY,
            direction: LedgerDirection.DEBIT,
            amountMinor,
            currency: milestone.currency,
          },
          {
            accountCode: `USER_AVAILABLE:${dispute.contract.freelancerId}:${milestone.currency}`,
            accountType: LedgerAccountType.LIABILITY,
            ownerUserId: dispute.contract.freelancerId,
            direction: LedgerDirection.CREDIT,
            amountMinor: netMinor,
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
          idempotencyKey: `dispute_release:${dispute.id}`,
          referenceType: 'SETTLEMENT',
          referenceId: dispute.id,
          description: `Dispute ${dispute.id} resolved releasing escrow to freelancer`,
          postings,
        });

        const updatedDispute = await tx.dispute.update({
          where: { id: dispute.id },
          data: {
            status: DisputeStatus.RESOLVED_RELEASE,
            resolutionNotes: dto.resolutionNotes.trim(),
            resolvedById: adminId,
          },
        });

        await tx.auditLog.create({
          data: {
            actorId: adminId,
            action: 'DISPUTE_RESOLVED_RELEASE',
            targetType: 'Dispute',
            targetId: dispute.id,
            metadata: {
              amountMinor: amountMinor.toString(),
              netMinor: netMinor.toString(),
            },
          },
        });

        return updatedDispute;
      });

      return toJsonSafe(resolved);
    }

    // Step 2C: Handle CLOSE_NO_TRANSFER — close dispute without moving funds and restore disputed milestone/contract status.
    const closed = await this.prisma.$transaction(async (tx) => {
      const disputeClaim = await tx.dispute.updateMany({
        where: {
          id: dispute.id,
          status: { in: [DisputeStatus.OPEN, DisputeStatus.UNDER_REVIEW] },
        },
        data: { resolvedById: adminId },
      });
      if (disputeClaim.count !== 1) {
        throw new ConflictException('Dispute has already been resolved concurrently.');
      }

      const updated = await tx.dispute.update({
        where: { id: dispute.id },
        data: {
          status: DisputeStatus.CLOSED,
          resolutionNotes: dto.resolutionNotes.trim(),
          resolvedById: adminId,
        },
      });
      if (milestone && milestone.status === MilestoneStatus.DISPUTED) {
        await tx.milestone.update({
          where: { id: milestone.id },
          data: { status: MilestoneStatus.FUNDED },
        });
      }
      const remainingDisputes = await tx.dispute.count({
        where: {
          contractId: dispute.contractId,
          id: { not: dispute.id },
          status: { in: [DisputeStatus.OPEN, DisputeStatus.UNDER_REVIEW] },
        },
      });
      await tx.contract.update({
        where: { id: dispute.contractId },
        data: {
          status: remainingDisputes > 0 ? ContractStatus.DISPUTED : ContractStatus.ACTIVE,
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: adminId,
          action: 'DISPUTE_CLOSED',
          targetType: 'Dispute',
          targetId: dispute.id,
        },
      });
      return updated;
    });

    return toJsonSafe(closed);
  }

  /**
   * Compares captured provider payments for a settlement window against gateway settlement totals.
   */
  async reconcileDailySettlement(adminId: string, dto: ReconcileSettlementDto) {
    // Step 1: Construct a UTC 24-hour [start, end) window and sum all captured payments for that provider and currency.
    const start = new Date(dto.settlementDate);
    start.setUTCHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);

    const currency = dto.currency?.trim() || 'INR';
    const capturedPayments = await this.prisma.payment.findMany({
      where: {
        provider: dto.provider,
        currency,
        status: PaymentOrderStatus.CAPTURED,
        updatedAt: { gte: start, lt: end },
      },
      select: { amountMinor: true },
    });

    // Step 2: Calculate discrepancy against the gateway's reported total and persist ReconciliationRecord + AuditLog.
    const ledgerTotalMinor = capturedPayments.reduce((sum, p) => sum + p.amountMinor, 0n);
    const providerTotalMinor = toMinorBigInt(dto.providerTotalMinor, 'providerTotalMinor');
    const discrepancyMinor = providerTotalMinor - ledgerTotalMinor;
    const status =
      discrepancyMinor === 0n
        ? ReconciliationStatus.MATCHED
        : ReconciliationStatus.MISMATCH;

    const record = await this.prisma.reconciliationRecord.create({
      data: {
        provider: dto.provider,
        settlementDate: start,
        providerTotalMinor,
        ledgerTotalMinor,
        discrepancyMinor,
        status,
        notes: dto.notes?.trim() || null,
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: adminId,
        action: 'RECONCILIATION_RECORDED',
        targetType: 'ReconciliationRecord',
        targetId: record.id,
        metadata: {
          provider: dto.provider,
          status,
          discrepancyMinor: discrepancyMinor.toString(),
        },
      },
    });

    return toJsonSafe(record);
  }

  /**
   * Moderates (hides/suspends) or restores a Job, Review, or User inside a transaction with an AuditLog record.
   */
  async moderateEntity(adminId: string, dto: ModerateEntityDto) {
    const moderated = dto.action === 'MODERATE';
    return this.prisma.$transaction(async (tx) => {
      let updated: unknown;
      if (dto.entityType === 'JOB') {
        const existing = await tx.job.findUnique({ where: { id: dto.entityId }, select: { id: true } });
        if (!existing) throw new NotFoundException('Job not found');
        updated = await tx.job.update({
          where: { id: dto.entityId },
          data: { isModerated: moderated },
        });
      } else if (dto.entityType === 'REVIEW') {
        const existing = await tx.review.findUnique({
          where: { id: dto.entityId },
          select: { id: true, targetUserId: true },
        });
        if (!existing) throw new NotFoundException('Review not found');
        updated = await tx.review.update({
          where: { id: dto.entityId },
          data: { isModerated: moderated },
        });
        // Why: Recalculate the reviewed user's averageRating immediately whenever a review is hidden or restored.
        const agg = await tx.review.aggregate({
          where: { targetUserId: existing.targetUserId, isModerated: false },
          _avg: { rating: true },
        });
        const newAvg = agg._avg.rating ?? 0;
        await tx.freelancerProfile.updateMany({
          where: { userId: existing.targetUserId },
          data: { averageRating: newAvg },
        });
        await tx.clientProfile.updateMany({
          where: { userId: existing.targetUserId },
          data: { averageRating: newAvg },
        });
      } else {
        const existing = await tx.user.findUnique({ where: { id: dto.entityId }, select: { id: true } });
        if (!existing) throw new NotFoundException('User not found');
        updated = await tx.user.update({
          where: { id: dto.entityId },
          data: { status: moderated ? 'SUSPENDED' : 'ACTIVE' },
          select: { id: true, status: true },
        });
      }

      await tx.auditLog.create({
        data: {
          actorId: adminId,
          action: `ENTITY_${dto.action}`,
          targetType: dto.entityType,
          targetId: dto.entityId,
          metadata: { reason: dto.reason ?? null },
        },
      });

      return toJsonSafe(updated);
    });
  }

  /**
   * Returns the 100 most recent administrative AuditLog entries with actor metadata.
   */
  async listAuditLogs() {
    const logs = await this.prisma.auditLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        actor: { select: { id: true, fullName: true, email: true, role: true } },
      },
    });
    return toJsonSafe(logs);
  }

  /**
   * Lists up to 60 escrow payments (filterable by status and client/order search) plus global escrow and fee totals.
   */
  async listEscrowAndPayments(status?: string, search?: string) {
    const where: Prisma.PaymentWhereInput = {};
    if (
      status &&
      status !== 'ALL' &&
      Object.values(PaymentOrderStatus).includes(status as PaymentOrderStatus)
    ) {
      where.status = status as PaymentOrderStatus;
    }
    if (search?.trim()) {
      const q = search.trim();
      where.OR = [
        { providerOrderId: { contains: q, mode: 'insensitive' } },
        { client: { fullName: { contains: q, mode: 'insensitive' } } },
        { client: { email: { contains: q, mode: 'insensitive' } } },
      ];
    }

    const [payments, escrowLiabilityMinor, platformFeeRevenueMinor] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: 60,
        include: {
          client: { select: { id: true, fullName: true, email: true } },
          milestone: {
            select: {
              id: true,
              title: true,
              status: true,
              amountMinor: true,
              currency: true,
              contract: {
                select: {
                  id: true,
                  title: true,
                  freelancer: { select: { id: true, fullName: true, email: true } },
                },
              },
            },
          },
          refunds: { select: { id: true, status: true, amountMinor: true } },
        },
      }),
      this.ledgerService.getCreditMinusDebitBalanceMinor(
        this.prisma,
        'ESCROW_LIABILITY:INR',
      ),
      this.ledgerService.getCreditMinusDebitBalanceMinor(
        this.prisma,
        'PLATFORM_FEE_REVENUE:INR',
      ),
    ]);

    return toJsonSafe({
      summary: {
        escrowLiabilityMinor: escrowLiabilityMinor > 0n ? escrowLiabilityMinor : 0n,
        platformFeeRevenueMinor: platformFeeRevenueMinor > 0n ? platformFeeRevenueMinor : 0n,
      },
      items: payments,
    });
  }

  /**
   * Lists the 60 most recent payout requests, optionally filtered by `PayoutStatus`.
   */
  async listPayouts(status?: string) {
    const where: Prisma.PayoutWhereInput = {};
    if (status && status !== 'ALL' && Object.values(PayoutStatus).includes(status as PayoutStatus)) {
      where.status = status as PayoutStatus;
    }
    const items = await this.prisma.payout.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 60,
      include: {
        user: { select: { id: true, fullName: true, email: true } },
        providerAccount: {
          select: { id: true, provider: true, maskedBankLast4: true, kycStatus: true, isSandbox: true },
        },
      },
    });
    return toJsonSafe(items);
  }

  /**
   * Finalizes or fails+reverses an async payout using balanced double-entry ledger reversal and AuditLog.
   */
  async reviewPayout(
    adminId: string,
    payoutId: string,
    payload: { action: 'MARK_SETTLED' | 'MARK_FAILED_REVERSE'; reason: string; providerPayoutId?: string },
  ) {
    // Step 1: Verify the payout exists and is still in a mutable in-flight state (REQUESTED or PROCESSING).
    const payout = await this.prisma.payout.findUnique({
      where: { id: payoutId },
    });
    if (!payout) {
      throw new NotFoundException('Payout record not found.');
    }
    if (payout.status !== PayoutStatus.REQUESTED && payout.status !== PayoutStatus.PROCESSING) {
      throw new BadRequestException(
        `Payout is ${payout.status} and cannot be modified again.`,
      );
    }

    // Step 2: Atomically update status, reverse the ledger hold if failed, and append an AuditLog entry.
    return this.prisma.$transaction(async (tx) => {
      const claim = await tx.payout.updateMany({
        where: {
          id: payoutId,
          status: { in: [PayoutStatus.REQUESTED, PayoutStatus.PROCESSING] },
        },
        data: {
          status:
            payload.action === 'MARK_SETTLED'
              ? PayoutStatus.SETTLED
              : PayoutStatus.FAILED,
          ...(payload.providerPayoutId?.trim()
            ? { providerPayoutId: payload.providerPayoutId.trim() }
            : {}),
          failureReason:
            payload.action === 'MARK_FAILED_REVERSE' ? payload.reason.trim() : null,
        },
      });
      if (claim.count !== 1) {
        throw new ConflictException('Payout has already been updated concurrently.');
      }

      if (payload.action === 'MARK_FAILED_REVERSE') {
        // Why: Return reserved funds from USER_WITHDRAWN back to USER_AVAILABLE so the freelancer can retry later.
        await this.ledgerService.recordBalancedTransaction(tx, {
          idempotencyKey: `admin_payout_reversal:${payout.id}`,
          referenceType: 'PAYOUT_REVERSAL',
          referenceId: payout.id,
          description: `Admin reversed payout ${payout.id}: ${payload.reason.trim()}`,
          postings: [
            {
              accountCode: `USER_WITHDRAWN:${payout.userId}:${payout.currency}`,
              accountType: LedgerAccountType.ASSET,
              ownerUserId: payout.userId,
              direction: LedgerDirection.DEBIT,
              amountMinor: payout.amountMinor,
              currency: payout.currency,
            },
            {
              accountCode: `USER_AVAILABLE:${payout.userId}:${payout.currency}`,
              accountType: LedgerAccountType.LIABILITY,
              ownerUserId: payout.userId,
              direction: LedgerDirection.CREDIT,
              amountMinor: payout.amountMinor,
              currency: payout.currency,
            },
          ],
        });
      }

      await tx.auditLog.create({
        data: {
          actorId: adminId,
          action:
            payload.action === 'MARK_SETTLED' ? 'PAYOUT_MARKED_SETTLED' : 'PAYOUT_REVERSED',
          targetType: 'Payout',
          targetId: payout.id,
          metadata: {
            amountMinor: payout.amountMinor.toString(),
            currency: payout.currency,
            reason: payload.reason.trim(),
          },
        },
      });

      const updated = await tx.payout.findUnique({ where: { id: payout.id } });
      return toJsonSafe(updated);
    });
  }

  /**
   * Lists the 60 most recent refunds along with linked payment, client, milestone, and contract metadata.
   */
  async listRefunds() {
    const items = await this.prisma.refund.findMany({
      orderBy: { createdAt: 'desc' },
      take: 60,
      include: {
        payment: {
          select: {
            id: true,
            provider: true,
            providerOrderId: true,
            client: { select: { id: true, fullName: true, email: true } },
            milestone: {
              select: {
                id: true,
                title: true,
                contract: { select: { id: true, title: true } },
              },
            },
          },
        },
      },
    });
    return toJsonSafe(items);
  }

  /**
   * Issues an administrative refund for an unsettled captured milestone payment with ledger balancing & AuditLog.
   */
  async issueEscrowRefund(adminId: string, paymentId: string, reason: string) {
    // Step 1: Verify payment is CAPTURED and its milestone has not already been settled, refunded, or locked.
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: {
        milestone: {
          include: { contract: true },
        },
      },
    });
    if (!payment) throw new NotFoundException('Payment order not found.');
    if (payment.status !== PaymentOrderStatus.CAPTURED) {
      throw new BadRequestException(
        `Payment ${payment.id} is ${payment.status}; only CAPTURED escrow payments can be refunded.`,
      );
    }

    const milestone = payment.milestone;
    if (
      milestone.status === MilestoneStatus.SETTLED ||
      milestone.status === MilestoneStatus.REFUNDED ||
      milestone.status === MilestoneStatus.SETTLEMENT_PENDING
    ) {
      throw new BadRequestException(
        `Milestone is ${milestone.status} and cannot be refunded.`,
      );
    }

    // Step 2: Optimistically lock the milestone as SETTLEMENT_PENDING before calling the gateway refund API.
    const claim = await this.prisma.milestone.updateMany({
      where: {
        id: milestone.id,
        status: {
          notIn: [
            MilestoneStatus.SETTLED,
            MilestoneStatus.REFUNDED,
            MilestoneStatus.CANCELLED,
            MilestoneStatus.SETTLEMENT_PENDING,
          ],
        },
      },
      data: { status: MilestoneStatus.SETTLEMENT_PENDING },
    });
    if (claim.count !== 1) {
      throw new ConflictException('Milestone refund or settlement is already in progress.');
    }

    const adapter = this.getProviderAdapter(payment.provider);
    let gatewayRefund: Awaited<ReturnType<PaymentProvider['initiateRefund']>>;
    try {
      gatewayRefund = await adapter.initiateRefund({
        paymentOrderId: payment.providerOrderId,
        amountMinor: payment.amountMinor,
        reason: reason.trim(),
      });
    } catch (err) {
      // Why: Revert SETTLEMENT_PENDING if the gateway call errors so the milestone is not left stuck.
      await this.prisma.milestone
        .updateMany({
          where: { id: milestone.id, status: MilestoneStatus.SETTLEMENT_PENDING },
          data: { status: milestone.status },
        })
        .catch(() => undefined);
      throw err;
    }

    // Step 3: Record Refund, mark Payment/Milestone REFUNDED, balance ESCROW_LIABILITY via ledger, and write AuditLog.
    return this.prisma.$transaction(async (tx) => {
      const refund = await tx.refund.create({
        data: {
          paymentId: payment.id,
          amountMinor: payment.amountMinor,
          currency: payment.currency,
          reason: reason.trim(),
          providerRefundId: gatewayRefund.providerRefundId,
          status: gatewayRefund.processed ? RefundStatus.PROCESSED : RefundStatus.INITIATED,
        },
      });

      await tx.payment.update({
        where: { id: payment.id },
        data: { status: PaymentOrderStatus.REFUNDED },
      });

      await tx.milestone.update({
        where: { id: milestone.id },
        data: { status: MilestoneStatus.REFUNDED },
      });

      await this.ledgerService.recordBalancedTransaction(tx, {
        idempotencyKey: `admin_refund:${payment.id}`,
        referenceType: 'REFUND',
        referenceId: refund.id,
        description: `Admin refund for payment ${payment.id}: ${reason.trim()}`,
        postings: [
          {
            accountCode: `ESCROW_LIABILITY:${payment.currency}`,
            accountType: LedgerAccountType.LIABILITY,
            direction: LedgerDirection.DEBIT,
            amountMinor: payment.amountMinor,
            currency: payment.currency,
          },
          {
            accountCode: `REFUND_CLEARING:${payment.currency}`,
            accountType: LedgerAccountType.EXPENSE,
            direction: LedgerDirection.CREDIT,
            amountMinor: payment.amountMinor,
            currency: payment.currency,
          },
        ],
      });

      await tx.auditLog.create({
        data: {
          actorId: adminId,
          action: 'ADMIN_REFUND_ISSUED',
          targetType: 'Refund',
          targetId: refund.id,
          metadata: {
            paymentId: payment.id,
            amountMinor: payment.amountMinor.toString(),
            reason: reason.trim(),
          },
        },
      });

      return toJsonSafe(refund);
    });
  }

  /**
   * Lists the 60 most recent ProviderWebhookEvent audit records, optionally filtered by processing state.
   */
  async listWebhookEvents(state?: string) {
    const items = await this.prisma.providerWebhookEvent.findMany({
      where: state && state !== 'ALL' ? { processingState: state as any } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 60,
      select: {
        id: true,
        provider: true,
        externalEventId: true,
        eventType: true,
        signatureVerified: true,
        processingState: true,
        payloadHash: true,
        errorMessage: true,
        processedAt: true,
        createdAt: true,
      },
    });
    return toJsonSafe(items);
  }

  /**
   * Lists the 60 most recent invoices alongside aggregated platform fee totals and ledger fee revenue.
   */
  async listInvoicesAndCommissions() {
    const [invoices, platformFeeRevenueMinor, invoiceAgg] = await Promise.all([
      this.prisma.invoice.findMany({
        orderBy: { createdAt: 'desc' },
        take: 60,
        include: {
          contract: {
            select: {
              id: true,
              title: true,
              commissionBps: true,
              client: { select: { id: true, fullName: true, email: true } },
              freelancer: { select: { id: true, fullName: true, email: true } },
            },
          },
          payment: { select: { id: true, provider: true, providerOrderId: true } },
        },
      }),
      this.ledgerService.getCreditMinusDebitBalanceMinor(
        this.prisma,
        'PLATFORM_FEE_REVENUE:INR',
      ),
      this.prisma.invoice.aggregate({
        _sum: { subtotalMinor: true, platformFeeMinor: true, taxMinor: true, totalMinor: true },
        _count: { id: true },
      }),
    ]);

    return toJsonSafe({
      summary: {
        invoiceCount: invoiceAgg._count.id,
        grossSettledMinor: invoiceAgg._sum.totalMinor ?? 0n,
        platformFeeMinor: invoiceAgg._sum.platformFeeMinor ?? 0n,
        ledgerFeeRevenueMinor: platformFeeRevenueMinor > 0n ? platformFeeRevenueMinor : 0n,
      },
      items: invoices,
    });
  }
}
