/**
 * @file university-notice-search.store.ts
 * @description Optional MongoDB read-model projection indexing university notices for fast `$text` keyword search without scanning Neon PostgreSQL.
 * @architecture Uses `MongoService` when configured (`MONGODB_URI`); PostgreSQL `Notice` remains the authoritative store and fallback.
 */
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import type { Collection, Db, Document } from 'mongodb';
import { MongoService } from '../../../common/mongo/mongo.service.js';

/** MongoDB collection name storing searchable campus notices. */
export const UNIVERSITY_NOTICE_SEARCH_COLLECTION = 'university_notices_search';

/** MongoDB document schema mirroring searchable university circular/notice fields. */
export interface SearchableNoticeDoc extends Document {
  _id: string;
  universityId: string;
  title: string;
  summary: string;
  category: string;
  isImportant: boolean;
  dateStr: string;
  createdAt: Date;
  v: 1;
}

/**
 * Circuit-broken MongoDB `$text` search projection for university notices.
 */
@Injectable()
export class UniversityNoticeSearchStore implements OnModuleInit {
  private readonly logger = new Logger(UniversityNoticeSearchStore.name);

  constructor(@Optional() private readonly mongo?: MongoService) {}

  /** Creates compound timeline and weighted text indexes in MongoDB on startup. */
  onModuleInit() {
    if (!this.mongo?.isConfigured()) return;
    void this.ensureIndexes();
  }

  private col(db: Db): Collection<SearchableNoticeDoc> {
    return db.collection<SearchableNoticeDoc>(UNIVERSITY_NOTICE_SEARCH_COLLECTION);
  }

  private async ensureIndexes() {
    await this.mongo?.run(async (db) => {
      const collection = this.col(db);
      try {
        await collection.createIndex(
          { title: 'text', summary: 'text', category: 'text' },
          {
            name: 'university_notices_fulltext_v1',
            weights: { title: 10, summary: 4, category: 2 },
            default_language: 'english',
          },
        );
        await collection.createIndex(
          { universityId: 1, createdAt: -1 },
          { name: 'university_notices_campus_timeline_v1' },
        );
      } catch (err: any) {
        this.logger.warn(`ensureIndexes: ${err?.message ?? 'unknown error'}`);
      }
    });
  }

  /** Asynchronously indexes or updates a campus notice document in MongoDB. */
  indexNotice(notice: {
    id?: string;
    universityId: string;
    title: string;
    summary: string;
    category?: string;
    isImportant?: boolean;
    dateStr?: string;
    createdAt?: Date | string;
  }): void {
    if (!this.mongo?.isConfigured() || !notice?.id || !notice?.universityId) return;
    const createdAt = notice.createdAt ? new Date(notice.createdAt) : new Date();
    this.mongo.fireAndForget('university_notices_search.upsert', async (db) => {
      await this.col(db).updateOne(
        { _id: notice.id! },
        {
          $set: {
            universityId: notice.universityId,
            title: notice.title || '',
            summary: notice.summary || '',
            category: notice.category || 'General',
            isImportant: Boolean(notice.isImportant),
            dateStr: notice.dateStr || '',
            createdAt,
            v: 1,
          },
        },
        { upsert: true },
      );
    });
  }

    /** Batch-indexes up to 250 notices asynchronously so Mongo search stays warm across recent campus notices. */
    indexMany(notices: Array<{
    id: string;
    universityId: string;
    title: string;
    summary: string;
    category?: string;
    isImportant?: boolean;
    dateStr?: string;
    createdAt?: Date | string;
  }>): void {
    if (!this.mongo?.isConfigured() || !Array.isArray(notices) || notices.length === 0) return;
    this.mongo.fireAndForget('university_notices_search.bulkUpsert', async (db) => {
      const ops = notices.slice(0, 250).map((n) => ({
        updateOne: {
          filter: { _id: n.id },
          update: {
            $set: {
              universityId: n.universityId,
              title: n.title || '',
              summary: n.summary || '',
              category: n.category || 'General',
              isImportant: Boolean(n.isImportant),
              dateStr: n.dateStr || '',
              createdAt: n.createdAt ? new Date(n.createdAt) : new Date(),
              v: 1 as const,
            },
          },
          upsert: true,
        },
      }));
      if (ops.length > 0) {
        await this.col(db).bulkWrite(ops, { ordered: false });
      }
    });
  }

  /** Searches university notices via MongoDB regex/$text once populated; returns null if unavailable or empty so PostgreSQL fallback handles it cleanly. */
  async searchNotices(universityId: string, query: string, limit = 25): Promise<SearchableNoticeDoc[] | null> {
    if (!this.mongo?.isAvailable() || !query.trim()) return null;
    const escaped = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return this.mongo.run(async (db) => {
      const rx = { $regex: escaped, $options: 'i' };
      const docs = await this.col(db)
        .find({
          universityId,
          $or: [{ title: rx }, { summary: rx }, { category: rx }],
        })
        .sort({ createdAt: -1 })
        .limit(limit)
        .toArray();
      return docs.length > 0 ? docs : null;
    });
  }
}
