/**
 * @file freelance-notification.store.ts
 * @description Optional MongoDB read projection for high-churn freelance marketplace notifications.
 * @architecture Uses `MongoService` when configured (`MONGODB_URI`) to serve fast unread/feed
 * queries and archive notifications off Neon PostgreSQL while keeping Prisma canonical.
 */
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import type { Collection, Db, Document } from 'mongodb';
import { MongoService } from '../../../common/mongo/mongo.service.js';

/** MongoDB collection name storing mirrored freelance notifications. */
export const FREELANCE_NOTIFICATIONS_COLLECTION = 'freelance_notifications';
const SYNC_WATERMARKS_COLLECTION = 'sync_watermarks';

/** MongoDB document shape matching `FreelanceNotification`. */
export interface FreelanceNotificationDoc extends Document {
  _id: string;
  userId: string;
  kind: string;
  title: string;
  body: string;
  linkHref: string | null;
  isRead: boolean;
  metadataJson: Record<string, unknown> | null;
  createdAt: Date;
  v: 1;
}

/**
 * Circuit-broken MongoDB store for freelance notifications with PostgreSQL fallback.
 */
@Injectable()
export class FreelanceNotificationStore implements OnModuleInit {
  private readonly logger = new Logger(FreelanceNotificationStore.name);

  constructor(@Optional() private readonly mongo?: MongoService) {}

  onModuleInit() {
    if (!this.mongo?.isConfigured()) return;
    void this.ensureIndexes();
  }

  private col(db: Db): Collection<FreelanceNotificationDoc> {
    return db.collection<FreelanceNotificationDoc>(FREELANCE_NOTIFICATIONS_COLLECTION);
  }

  private async ensureIndexes() {
    await this.mongo?.run(async (db) => {
      const collection = this.col(db);
      try {
        await collection.createIndex(
          { userId: 1, createdAt: -1 },
          { name: 'freelance_notif_user_feed_v1' },
        );
        await collection.createIndex(
          { userId: 1, isRead: 1 },
          { name: 'freelance_notif_unread_v1' },
        );
      } catch (err: any) {
        this.logger.warn(`ensureIndexes: ${err?.message ?? 'unknown error'}`);
      }
    });
  }

  /** Asynchronously mirrors a notification record into MongoDB. */
  upsertNotification(item: {
    id: string;
    userId: string;
    kind: string;
    title: string;
    body: string;
    linkHref?: string | null;
    isRead?: boolean;
    metadataJson?: Record<string, unknown> | null;
    createdAt?: Date | string;
  }): void {
    if (!this.mongo?.isConfigured() || !item?.id || !item?.userId) return;
    this.mongo.fireAndForget('freelance_notifications.upsert', async (db) => {
      await this.col(db).updateOne(
        { _id: item.id },
        {
          $set: {
            userId: item.userId,
            kind: item.kind,
            title: item.title,
            body: item.body,
            linkHref: item.linkHref ?? null,
            isRead: Boolean(item.isRead),
            metadataJson: item.metadataJson ?? null,
            createdAt: item.createdAt ? new Date(item.createdAt) : new Date(),
            v: 1,
          },
        },
        { upsert: true },
      );
    });
  }

  /** Asynchronously backfills one user's recent notifications into MongoDB and records their watermark. */
  backfillUserNotifications(
    userId: string,
    items: Array<{
      id: string;
      userId: string;
      kind: string;
      title: string;
      body: string;
      linkHref?: string | null;
      isRead?: boolean;
      metadataJson?: Record<string, unknown> | null;
      createdAt?: Date | string;
    }>,
  ): void {
    if (!this.mongo?.isConfigured() || !userId) return;
    this.mongo.fireAndForget('freelance_notifications.backfill', async (db) => {
      if (items.length > 0) {
        const ops = items.slice(0, 60).map((item) => ({
          updateOne: {
            filter: { _id: item.id },
            update: {
              $set: {
                userId: item.userId,
                kind: item.kind,
                title: item.title,
                body: item.body,
                linkHref: item.linkHref ?? null,
                isRead: Boolean(item.isRead),
                metadataJson: item.metadataJson ?? null,
                createdAt: item.createdAt ? new Date(item.createdAt) : new Date(),
                v: 1 as const,
              },
            },
            upsert: true,
          },
        }));
        await this.col(db).bulkWrite(ops, { ordered: false });
      }
      await db.collection<{ _id: string }>(SYNC_WATERMARKS_COLLECTION).updateOne(
        { _id: `fl_notif:${userId}` },
        { $set: { syncedAt: new Date(), count: items.length } },
        { upsert: true },
      );
    });
  }

  /** Reads up to 40 notifications and unread count from MongoDB once backfilled for this user. */
  async listUserNotifications(userId: string): Promise<{
    items: Array<Record<string, unknown>>;
    unreadCount: number;
  } | null> {
    if (!this.mongo?.isAvailable() || !userId) return null;
    return this.mongo.run(async (db) => {
      const synced = await db
        .collection<{ _id: string }>(SYNC_WATERMARKS_COLLECTION)
        .findOne({ _id: `fl_notif:${userId}` });
      if (!synced) return null;
      const collection = this.col(db);
      const [docs, unreadCount] = await Promise.all([
        collection.find({ userId }).sort({ createdAt: -1 }).limit(40).toArray(),
        collection.countDocuments({ userId, isRead: false }),
      ]);
      return {
        items: docs.map((d) => ({
          id: d._id,
          userId: d.userId,
          kind: d.kind,
          title: d.title,
          body: d.body,
          linkHref: d.linkHref,
          isRead: d.isRead,
          metadataJson: d.metadataJson,
          createdAt: d.createdAt,
        })),
        unreadCount,
      };
    });
  }

  /** Asynchronously mirrors mark-all-read state into MongoDB. */
  markAllRead(userId: string): void {
    if (!this.mongo?.isConfigured() || !userId) return;
    this.mongo.fireAndForget('freelance_notifications.markAllRead', async (db) => {
      await this.col(db).updateMany(
        { userId, isRead: false },
        { $set: { isRead: true } },
      );
    });
  }
}
