/**
 * @file chat-message-search.store.ts
 * @description Stores and queries a MongoDB full-text search index of chat messages for fast message lookup.
 * @architecture CQRS read-model projection invoked by `ChatService` via optional `MongoService`; callers fall back to PostgreSQL when MongoDB is unavailable.
 */
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import type { Collection, Db, Document } from 'mongodb';
import { MongoService } from '../../common/mongo/mongo.service.js';

/** Name of the MongoDB collection holding searchable chat message projections. */
export const CHAT_MESSAGE_SEARCH_COLLECTION = 'chat_messages_search';

/** Shape of a single chat message projection document stored in MongoDB for text search. */
export interface SearchableMessageDoc extends Document {
  _id: string; // Matches PostgreSQL ChatMessage.id for idempotent upserts
  channelId: string;
  senderId: string;
  senderName: string;
  content: string;
  messageType: string;
  fileName?: string | null;
  fileUrl?: string | null;
  isDeleted: boolean;
  isEdited: boolean;
  createdAt: Date;
  updatedAt: Date;
  v: 1;
}

/**
 * CQRS Read-Model Projection in MongoDB for fast Full-Text Chat Search.
 *
 * Why MongoDB here:
 *  - PostgreSQL `content ILIKE '%query%'` forces a sequential table scan as
 *    chat history grows.
 *  - Projecting messages asynchronously into MongoDB with a weighted `$text`
 *    index + `{ channelId: 1, createdAt: -1 }` compound index gives O(log N)
 *    relevance-ranked search across all accessible channels without adding
 *    write latency or touching Postgres foreign keys.
 *  - PostgreSQL stays the transactional system of record; if MongoDB is
 *    unconfigured or returns no hits (e.g., pre-backfill history), callers
 *    transparently fall back to SQL.
 */
@Injectable()
export class ChatMessageSearchStore implements OnModuleInit {
  private readonly logger = new Logger(ChatMessageSearchStore.name);

  constructor(@Optional() private readonly mongo?: MongoService) {}

  /** Returns true when MongoDB is configured and currently connected for search queries. */
  isEnabled(): boolean {
    return Boolean(this.mongo?.isAvailable());
  }

  /** NestJS lifecycle hook: kicks off background index creation if MongoDB is configured. */
  onModuleInit() {
    if (!this.mongo?.isConfigured()) return;
    void this.ensureIndexes();
  }

  /** Returns the typed MongoDB collection handle for chat search documents. */
  private col(db: Db): Collection<SearchableMessageDoc> {
    return db.collection<SearchableMessageDoc>(CHAT_MESSAGE_SEARCH_COLLECTION);
  }

  /** Ensures weighted full-text and channel-timeline indexes exist (idempotent on startup). */
  private async ensureIndexes() {
    await this.mongo?.run(async (db) => {
      const collection = this.col(db);
      try {
        // Step 1: Build weighted text index prioritizing message body over file names and sender names.
        await collection.createIndex(
          { content: 'text', fileName: 'text', senderName: 'text' },
          {
            name: 'chat_messages_fulltext_v1',
            weights: { content: 10, fileName: 5, senderName: 3 },
            default_language: 'english',
          },
        );
        // Step 2: Build compound index for filtering non-deleted messages within allowed channels.
        await collection.createIndex(
          { channelId: 1, isDeleted: 1, createdAt: -1 },
          { name: 'chat_messages_channel_timeline_v1' },
        );
      } catch (err: any) {
        this.logger.warn(`ensureIndexes: ${err?.message ?? 'unknown error'}`);
      }
    });
  }

  /** Fire-and-forget idempotent projection on create or edit. */
  indexMessage(msg: {
    id: string;
    channelId: string;
    senderId: string;
    senderName: string;
    content: string;
    messageType?: string;
    fileName?: string | null;
    fileUrl?: string | null;
    isDeleted?: boolean;
    isEdited?: boolean;
    createdAt?: Date | string;
  }): void {
    if (!this.mongo?.isConfigured() || !msg?.id || !msg?.channelId) return;
    const createdAt = msg.createdAt ? new Date(msg.createdAt) : new Date();
    // Why: Upsert by PostgreSQL message ID so repeated create/edit projections stay idempotent.
    this.mongo.fireAndForget('chat_messages_search.upsert', async (db) => {
      await this.col(db).updateOne(
        { _id: msg.id },
        {
          $set: {
            channelId: msg.channelId,
            senderId: msg.senderId,
            senderName: msg.senderName || 'Campus Peer',
            content: msg.content || '',
            messageType: msg.messageType || 'TEXT',
            fileName: msg.fileName ?? null,
            fileUrl: msg.fileUrl ?? null,
            isDeleted: Boolean(msg.isDeleted),
            isEdited: Boolean(msg.isEdited),
            createdAt,
            updatedAt: new Date(),
            v: 1,
          },
        },
        { upsert: true },
      );
    });
  }

  /** Fire-and-forget sync on soft/hard delete so removed messages never appear in search. */
  markDeleted(messageId: string, hard = false): void {
    if (!this.mongo?.isConfigured() || !messageId) return;
    this.mongo.fireAndForget('chat_messages_search.delete', async (db) => {
      if (hard) {
        // Hard delete removes the document completely from the search projection.
        await this.col(db).deleteOne({ _id: messageId });
      } else {
        // Soft delete scrubs text/file URL while marking the projection deleted so it stays excluded.
        await this.col(db).updateOne(
          { _id: messageId },
          {
            $set: {
              isDeleted: true,
              content: '',
              fileUrl: null,
              updatedAt: new Date(),
            },
          },
        );
      }
    });
  }

  /**
   * Relevance-ranked full-text search across authorized channelIds.
   * Returns null when MongoDB is unavailable so the caller falls back to SQL.
   */
  async search(
    channelIds: string[],
    query: string,
    limit = 25,
  ): Promise<SearchableMessageDoc[] | null> {
    if (!this.isEnabled() || channelIds.length === 0 || !query.trim()) {
      return null;
    }
    // Clamp result size to [1, 50] to keep search queries bounded.
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    // Query only the caller's authorized channels and sort by MongoDB text relevance score, then recency.
    return this.mongo!.run(async (db) => {
      return this.col(db)
        .find(
          {
            channelId: { $in: channelIds },
            isDeleted: false,
            $text: { $search: query.trim() },
          },
          {
            projection: { score: { $meta: 'textScore' } },
          },
        )
        .sort({ score: { $meta: 'textScore' }, createdAt: -1 })
        .limit(safeLimit)
        .toArray();
    });
  }
}
