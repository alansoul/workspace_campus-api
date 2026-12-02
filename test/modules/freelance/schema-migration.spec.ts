import { describe, it, expect } from 'vitest';
import {
  Prisma,
  WorkspaceMode,
  MilestoneStatus,
  LedgerDirection,
  PaymentProviderType,
} from '@prisma/client';

describe('Northstar Workflow Multi-Schema Prisma Definitions', () => {
  it('exposes WorkspaceMode, MilestoneStatus, LedgerDirection, and PaymentProviderType enums', () => {
    expect(WorkspaceMode.CLIENT).toBe('CLIENT');
    expect(WorkspaceMode.FREELANCER).toBe('FREELANCER');
    expect(WorkspaceMode.AGENCY).toBe('AGENCY');
    expect(WorkspaceMode.ADMIN).toBe('ADMIN');

    expect(MilestoneStatus.CREATED).toBe('CREATED');
    expect(MilestoneStatus.FUNDING_PENDING).toBe('FUNDING_PENDING');
    expect(MilestoneStatus.FUNDED).toBe('FUNDED');
    expect(MilestoneStatus.REVISION_REQUESTED).toBe('REVISION_REQUESTED');
    expect(MilestoneStatus.SETTLED).toBe('SETTLED');

    expect(LedgerDirection.DEBIT).toBe('DEBIT');
    expect(LedgerDirection.CREDIT).toBe('CREDIT');

    expect(PaymentProviderType.RAZORPAY_ROUTE).toBe('RAZORPAY_ROUTE');
    expect(PaymentProviderType.CASHFREE_EASY_SPLIT).toBe('CASHFREE_EASY_SPLIT');
  });

  it('includes complete DMMF models across iam, freelance, and finance schemas with BigInt minor units', () => {
    const modelNames = Prisma.dmmf.datamodel.models.map((m) => m.name);
    const expectedModels = [
      'FreelancerProfile',
      'ClientProfile',
      'Organization',
      'OrganizationMember',
      'Category',
      'Skill',
      'Job',
      'SavedJob',
      'Contract',
      'Milestone',
      'Deliverable',
      'ProjectTask',
      'TimeEntry',
      'Review',
      'Dispute',
      'ProviderAccount',
      'Payment',
      'PaymentAttempt',
      'ProviderWebhookEvent',
      'Transfer',
      'Payout',
      'Refund',
      'LedgerAccount',
      'LedgerTransaction',
      'LedgerEntry',
      'Invoice',
      'ReconciliationRecord',
      'AuditLog',
    ];

    for (const model of expectedModels) {
      expect(modelNames).toContain(model);
    }

    const milestoneModel = Prisma.dmmf.datamodel.models.find((m) => m.name === 'Milestone');
    const amountField = milestoneModel?.fields.find((f) => f.name === 'amountMinor');
    expect(amountField?.type).toBe('BigInt');

    const proposalModel = Prisma.dmmf.datamodel.models.find((m) => m.name === 'Proposal');
    const proposalUpdatedAt = proposalModel?.fields.find((f) => f.name === 'updatedAt');
    expect(proposalUpdatedAt?.hasDefaultValue).toBe(true);
  });

  it('serializes nested Prisma BigInt minor currency fields safely for JSON responses', async () => {
    const { toJsonSafe } = await import('../../../src/common/utils/bigint-json.util.js');
    const now = new Date('2026-12-01T12:00:00.000Z');
    const payload = {
      id: 'ms-1',
      amountMinor: BigInt(125000),
      createdAt: now,
      nested: [{ feeMinor: BigInt(12500), hugeValue: BigInt('9007199254740993123') }],
    };

    const safe = toJsonSafe(payload) as Record<string, unknown>;
    expect(safe.amountMinor).toBe(125000);
    expect(safe.createdAt).toBe(now);
    expect((safe.nested as Array<Record<string, unknown>>)[0]?.hugeValue).toBe('9007199254740993123');
    expect(() => JSON.stringify(safe)).not.toThrow();
  });
});
