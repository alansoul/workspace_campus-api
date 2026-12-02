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

@Injectable()
export class AdminFinanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledgerService: LedgerService,
    private readonly razorpayProvider: RazorpayProvider,
    private readonly cashfreeProvider: CashfreeProvider,
  ) {}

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
        await this.prisma.milestone
          .updateMany({
            where: { id: milestone.id, status: MilestoneStatus.SETTLEMENT_PENDING },
            data: { status: milestone.status },
          })
          .catch(() => undefined);
        throw err;
      }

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
}
