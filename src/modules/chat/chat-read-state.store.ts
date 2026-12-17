/**
 * @file chat-read-state.store.ts
 * @description Tracks each user's last-read timestamp and message pointer per chat channel in MongoDB.
 * @architecture High-frequency NoSQL store invoked by `ChatService` via optional `MongoService`, keeping per-scroll read tracking off PostgreSQL.
 */
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import type { AnyBulkWriteOperation, Collection, Document } from 'mongodb';
import { MongoService } from '../../common/mongo/mongo.service.js';

/** Name of the MongoDB collection storing per-user, per-channel read pointers. */
export const CHAT_READ_STATE_COLLECTION = 'chat_read_state';

/** Document schema representing the furthest message a user has read in a channel. */
export interface ReadStateDoc extends Document {
  _id: string; // `${userId}:${channelId}` -> primary-key lookups, no secondary index needed
  userId: string;
  channelId: string;
  lastReadAt: Date;
  lastReadMessageId?: string | null;
  updatedAt: Date;
  v: 1;
}

/**
 * Per-user, per-conversation read pointer (NoSQL side of the chat stack).
 *
 * Why Mongo: one tiny document per (user, conversation), written on every
 * chat open/scroll and read in bulk by the conversation list. It has no joins,
 * so it belongs off the transactional Postgres cluster. Unread = messages
 * newer than `lastReadAt`, counted with a bounded indexed query.
 *
 * Semantics are monotonic (`$max`), so retries and out-of-order writes from
 * several devices are always safe (idempotent).
 */
@Injectable()
export class ChatReadStateStore implements OnModuleInit {
  private readonly logger = new Logger(ChatReadStateStore.name);

  constructor(@Optional() private readonly mongo?: MongoService) {}

  /** Returns true when MongoDB is configured and currently connected for read-state lookups. */
  isEnabled(): boolean {
    return Boolean(this.mongo?.isAvailable());
  }

  /** NestJS lifecycle hook: creates the read-state collection and schema validator if MongoDB is configured. */
  onModuleInit() {
    if (!this.mongo?.isConfigured()) return;
    void this.ensureCollection();
  }

  /** Creates the collection with a lenient JSON-Schema validator (warn, never reject). */
  private async ensureCollection() {
    await this.mongo?.run(async (db) => {
      try {
        await db.createCollection(CHAT_READ_STATE_COLLECTION, {
          validator: {
            $jsonSchema: {
              bsonType: 'object',
              required: ['_id', 'userId', 'channelId', 'lastReadAt', 'v'],
              properties: {
                userId: { bsonType: 'string' },
                channelId: { bsonType: 'string' },
                lastReadAt: { bsonType: 'date' },
                v: { bsonType: 'int' },
              },
            },
          },
          validationLevel: 'moderate',
          validationAction: 'warn',
        });
      } catch (err: any) {
        // 48 = NamespaceExists (already created on a previous boot)
        if (err?.code !== 48) this.logger.warn(`ensureCollection: ${err?.message}`);
      }
    });
  }

  /** Returns the typed MongoDB collection handle for read-state documents. */
  private col(db: import('mongodb').Db): Collection<ReadStateDoc> {
    return db.collection<ReadStateDoc>(CHAT_READ_STATE_COLLECTION);
  }

  /** Builds the deterministic composite primary key (`userId:channelId`) for O(1) `_id` lookups. */
  static docId(userId: string, channelId: string): string {
    return `${userId}:${channelId}`;
  }

  /** Advance a user's read pointer (fire-and-forget, retried, monotonic). */
  advance(userId: string, channelId: string, readAt: Date, messageId?: string | null): void {
    if (!this.mongo?.isConfigured() || !userId || !channelId) return;
    // Why: `$max` guarantees out-of-order writes from multiple tabs/devices never move the read cursor backward.
    this.mongo.fireAndForget('chat_read_state.advance', async (db) => {
      await this.col(db).updateOne(
        { _id: ChatReadStateStore.docId(userId, channelId) },
        {
          $max: { lastReadAt: readAt },
          $set: {
            userId,
            channelId,
            lastReadMessageId: messageId ?? null,
            updatedAt: new Date(),
            v: 1,
          },
        },
        { upsert: true },
      );
    });
  }

  /**
   * Bulk-read pointers for many conversations in ONE primary-key query.
   * Returns null when Mongo is unavailable so the caller falls back to SQL.
   */
  async getMany(userId: string, channelIds: string[]): Promise<Map<string, Date> | null> {
    // Return empty Map if enabled with no channels, or null if MongoDB is down so callers fall back to SQL.
    if (!this.isEnabled() || channelIds.length === 0) return this.isEnabled() ? new Map() : null;
    // Step 1: Fetch all read pointers for this user in a single `_id: { $in: [...] }` primary-key query.
    const docs = await this.mongo!.run((db) =>
      this.col(db)
        .find(
          { _id: { $in: channelIds.map((id) => ChatReadStateStore.docId(userId, id)) } },
          { projection: { channelId: 1, lastReadAt: 1 } },
        )
        .toArray(),
    );
    if (!docs) return null;
    // Step 2: Index returned pointers by channelId for quick lookup when computing unread counts.
    const out = new Map<string, Date>();
    for (const d of docs) {
      if (d.channelId && d.lastReadAt) out.set(d.channelId, new Date(d.lastReadAt));
    }
    return out;
  }

  /** One-time lazy migration: seed pointers derived from legacy per-message receipts. */
  seed(userId: string, pointers: Map<string, Date>): void {
    if (!this.mongo?.isConfigured() || pointers.size === 0) return;
    // Why: Unordered bulkWrite with `$max` safely backfills legacy read timestamps without overwriting newer reads.
    this.mongo.fireAndForget('chat_read_state.seed', async (db) => {
      const ops: AnyBulkWriteOperation<ReadStateDoc>[] = [...pointers].map(([channelId, readAt]) => ({
        updateOne: {
          filter: { _id: ChatReadStateStore.docId(userId, channelId) },
          update: {
            $max: { lastReadAt: readAt },
            $setOnInsert: { userId, channelId, lastReadMessageId: null, v: 1 },
            $set: { updatedAt: new Date() },
          },
          upsert: true,
        },
      }));
      await this.col(db).bulkWrite(ops, { ordered: false });
    });
  }
}
