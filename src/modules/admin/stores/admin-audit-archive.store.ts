/**
 * @file admin-audit-archive.store.ts
 * @description Optional MongoDB read/archive projection for immutable platform audit logs.
 * @architecture Uses `MongoService` when configured (`MONGODB_URI`) to index and serve recent
 * filtered `AuditLog` entries without scanning Neon PostgreSQL, falling back transparently to SQL.
 */
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import type { Collection, Db, Document } from 'mongodb';
import { MongoService } from '../../../common/mongo/mongo.service.js';

/** MongoDB collection name storing mirrored platform audit log documents. */
export const ADMIN_AUDIT_LOGS_COLLECTION = 'admin_audit_logs';
const SYNC_WATERMARKS_COLLECTION = 'sync_watermarks';

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** MongoDB document shape mirroring Prisma `AuditLog` entries plus optional actor metadata. */
export interface AdminAuditDoc extends Document {
  _id: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string;
  metadata: Record<string, unknown> | null;
  actor?: {
    id: string;
    fullName: string;
    email: string;
    role: string;
  } | null;
  createdAt: Date;
  v: 1;
}

/**
 * Circuit-broken MongoDB projection store accelerating Admin Control Centre audit feeds.
 */
@Injectable()
export class AdminAuditArchiveStore implements OnModuleInit {
  private readonly logger = new Logger(AdminAuditArchiveStore.name);

  constructor(@Optional() private readonly mongo?: MongoService) {}

  /** Lifecycle hook creating non-blocking indexes on startup when MongoDB is configured. */
  onModuleInit() {
    if (!this.mongo?.isConfigured()) return;
    void this.ensureIndexes();
  }

  /** Returns the typed MongoDB collection reference. */
  private col(db: Db): Collection<AdminAuditDoc> {
    return db.collection<AdminAuditDoc>(ADMIN_AUDIT_LOGS_COLLECTION);
  }

  /** Creates compound indexes for filtered and newest-first admin audit queries. */
  private async ensureIndexes() {
    await this.mongo?.run(async (db) => {
      const collection = this.col(db);
      try {
        await collection.createIndex(
          { createdAt: -1 },
          { name: 'admin_audit_created_v1' },
        );
        await collection.createIndex(
          { targetType: 1, action: 1, createdAt: -1 },
          { name: 'admin_audit_filter_v1' },
        );
      } catch (err: any) {
        this.logger.warn(`ensureIndexes: ${err?.message ?? 'unknown error'}`);
      }
    });
  }

  /**
   * Asynchronously projects a newly written PostgreSQL `AuditLog` row into MongoDB.
   * Never throws or blocks the caller's transactional response.
   */
  recordLog(entry: {
    id?: string;
    actorId?: string | null;
    action: string;
    targetType: string;
    targetId: string;
    metadata?: Record<string, unknown> | null;
    actor?: { id: string; fullName: string; email: string; role: string } | null;
    createdAt?: Date | string;
  }): void {
    if (!this.mongo?.isConfigured() || !entry?.id) return;
    const createdAt = entry.createdAt ? new Date(entry.createdAt) : new Date();
    this.mongo.fireAndForget('admin_audit_logs.upsert', async (db) => {
      await this.col(db).updateOne(
        { _id: entry.id! },
        {
          $set: {
            actorId: entry.actorId ?? null,
            action: entry.action,
            targetType: entry.targetType,
            targetId: entry.targetId,
            metadata: entry.metadata ?? null,
            actor: entry.actor ?? null,
            createdAt,
            v: 1,
          },
        },
        { upsert: true },
      );
    });
  }

  /** Batch-upserts historical SQL audit logs into MongoDB asynchronously. */
  async backfillLogs(
    entries: Array<{
      id: string;
      actorId?: string | null;
      action: string;
      targetType: string;
      targetId: string;
      metadata?: Record<string, unknown> | null;
      actor?: { id: string; fullName: string; email: string; role: string } | null;
      createdAt?: Date | string;
    }>,
    markComplete = false,
  ): Promise<void> {
    if (!this.mongo?.isAvailable()) return;
    await this.mongo.run(async (db) => {
      if (entries.length > 0) {
        const ops = entries.map((entry) => ({
          updateOne: {
            filter: { _id: entry.id },
            update: {
              $set: {
                actorId: entry.actorId ?? null,
                action: entry.action,
                targetType: entry.targetType,
                targetId: entry.targetId,
                metadata: entry.metadata ?? null,
                actor: entry.actor ?? null,
                createdAt: entry.createdAt ? new Date(entry.createdAt) : new Date(),
                v: 1 as const,
              },
            },
            upsert: true,
          },
        }));
        await this.col(db).bulkWrite(ops, { ordered: false });
      }
      if (markComplete) {
        await db.collection<{ _id: string }>(SYNC_WATERMARKS_COLLECTION).updateOne(
          { _id: ADMIN_AUDIT_LOGS_COLLECTION },
          { $set: { syncedAt: new Date(), count: entries.length } },
          { upsert: true },
        );
      }
    });
  }

  /** Returns whether historical Postgres audit rows have completed initial backfill into MongoDB. */
  async hasSyncedArchive(): Promise<boolean> {
    if (!this.mongo?.isAvailable()) return false;
    const ok = await this.mongo.run(async (db) => {
      const marker = await db
        .collection<{ _id: string }>(SYNC_WATERMARKS_COLLECTION)
        .findOne({ _id: ADMIN_AUDIT_LOGS_COLLECTION });
      return Boolean(marker);
    });
    return Boolean(ok);
  }

  /**
   * Reads paginated/filtered audit logs from MongoDB once backfilled; returns `null` if unavailable
   * or not yet synced so callers fall back seamlessly to Neon PostgreSQL without losing history.
   */
  async listLogs(params: {
    action?: string;
    targetType?: string;
    search?: string;
    skip?: number;
    take: number;
  }): Promise<{ logs: Array<Record<string, unknown>>; total: number } | null> {
    if (!this.mongo?.isAvailable()) return null;
    return this.mongo.run(async (db) => {
      const marker = await db
        .collection<{ _id: string }>(SYNC_WATERMARKS_COLLECTION)
        .findOne({ _id: ADMIN_AUDIT_LOGS_COLLECTION });
      if (!marker) return null;

      const collection = this.col(db);
      const filter: Record<string, unknown> = {};
      if (params.action?.trim()) {
        filter.action = { $regex: escapeRegex(params.action.trim()), $options: 'i' };
      }
      if (params.targetType?.trim() && params.targetType !== 'ALL') {
        filter.targetType = params.targetType.trim();
      }
      if (params.search?.trim()) {
        const rx = { $regex: escapeRegex(params.search.trim()), $options: 'i' };
        filter.$or = [{ action: rx }, { targetType: rx }, { targetId: rx }];
      }
      const skip = Math.max(0, Number(params.skip || 0));
      const [docs, total] = await Promise.all([
        collection.find(filter).sort({ createdAt: -1 }).skip(skip).limit(params.take).toArray(),
        collection.countDocuments(filter),
      ]);
      return {
        logs: docs.map((d) => ({
          id: d._id,
          actorId: d.actorId,
          action: d.action,
          targetType: d.targetType,
          targetId: d.targetId,
          metadata: d.metadata,
          actor: d.actor ?? null,
          createdAt: d.createdAt,
        })),
        total,
      };
    });
  }
}
