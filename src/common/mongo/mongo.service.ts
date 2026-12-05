import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { MongoClient, type Db } from 'mongodb';

export interface MongoStatus {
  configured: boolean;
  connected: boolean;
  circuitOpen: boolean;
  database: string | null;
  lastError: string | null;
}

const FAILURE_THRESHOLD = 3;
const CIRCUIT_OPEN_MS = 30_000;
const MAX_INFLIGHT_RETRIES = 1000;
const RETRY_DELAYS_MS = [300, 1500, 6000];

/**
 * Polyglot-persistence gateway to MongoDB (NoSQL side of the platform).
 *
 * Design rules:
 *  - PostgreSQL stays the transactional system of record. MongoDB holds
 *    high-churn, key-addressed documents (per-user chat read state).
 *  - MongoDB is OPTIONAL. Without MONGODB_URI the service is inert and every
 *    caller transparently falls back to PostgreSQL. It never blocks API boot.
 *  - A circuit breaker stops requests from waiting on a dead cluster: after
 *    3 consecutive failures calls short-circuit to `null` for 30s.
 */
@Injectable()
export class MongoService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MongoService.name);
  private client: MongoClient | null = null;
  private db: Db | null = null;
  private connecting: Promise<Db | null> | null = null;
  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;
  private lastError: string | null = null;
  private inflightRetries = 0;

  private readonly uri = process.env.MONGODB_URI?.trim() || '';
  private readonly dbName = process.env.MONGODB_DB?.trim() || 'northstar';
  private readonly enabled = process.env.MONGODB_ENABLED?.trim().toLowerCase() !== 'false';

  isConfigured(): boolean {
    return this.enabled && this.uri.length > 0;
  }

  isAvailable(): boolean {
    return this.isConfigured() && Date.now() >= this.circuitOpenUntil;
  }

  onModuleInit() {
    if (!this.isConfigured()) {
      this.logger.log('MONGODB_URI not set: chat read-state runs on PostgreSQL only.');
      return;
    }
    // Warm the connection in the background; never block or fail boot.
    void this.getDb();
  }

  async onModuleDestroy() {
    try {
      await this.client?.close();
    } catch {
      /* shutting down */
    }
    this.client = null;
    this.db = null;
  }

  /** Returns a connected Db, or null when Mongo is unconfigured/unreachable. */
  async getDb(): Promise<Db | null> {
    if (!this.isAvailable()) return null;
    if (this.db) return this.db;
    if (!this.connecting) {
      this.connecting = this.connect().finally(() => {
        this.connecting = null;
      });
    }
    return this.connecting;
  }

  private async connect(): Promise<Db | null> {
    try {
      const client = new MongoClient(this.uri, {
        maxPoolSize: 5,
        minPoolSize: 0,
        serverSelectionTimeoutMS: 3000,
        connectTimeoutMS: 3000,
        socketTimeoutMS: 8000,
        retryWrites: true,
        appName: 'northstar-campus-api',
      });
      await client.connect();
      this.client = client;
      this.db = client.db(this.dbName);
      this.recordSuccess();
      this.logger.log(`Connected to MongoDB database "${this.dbName}".`);
      return this.db;
    } catch (err) {
      this.recordFailure(err);
      return null;
    }
  }

  /**
   * Runs `fn` against Mongo. Returns null (never throws) if Mongo is
   * unavailable or the operation fails, so callers can fall back to SQL.
   */
  async run<T>(fn: (db: Db) => Promise<T>): Promise<T | null> {
    const db = await this.getDb();
    if (!db) return null;
    try {
      const result = await fn(db);
      this.recordSuccess();
      return result;
    } catch (err) {
      this.recordFailure(err);
      return null;
    }
  }

  /**
   * Fire-and-forget write with bounded exponential retry (idempotent ops only).
   * Never throws and never delays the HTTP response that triggered it.
   */
  fireAndForget(label: string, fn: (db: Db) => Promise<unknown>, attempt = 0): void {
    if (!this.isConfigured()) return;
    void (async () => {
      const db = await this.getDb();
      let ok = false;
      if (db) {
        try {
          await fn(db);
          this.recordSuccess();
          ok = true;
        } catch (err) {
          this.recordFailure(err);
        }
      }
      if (ok) return;
      if (attempt >= RETRY_DELAYS_MS.length || this.inflightRetries >= MAX_INFLIGHT_RETRIES) {
        this.logger.warn(`Mongo write "${label}" dropped after ${attempt + 1} attempt(s); will self-heal on next write.`);
        return;
      }
      this.inflightRetries += 1;
      const timer = setTimeout(() => {
        this.inflightRetries -= 1;
        this.fireAndForget(label, fn, attempt + 1);
      }, RETRY_DELAYS_MS[attempt]);
      timer.unref?.();
    })();
  }

  getStatus(): MongoStatus {
    return {
      configured: this.isConfigured(),
      connected: this.db !== null,
      circuitOpen: this.isConfigured() && Date.now() < this.circuitOpenUntil,
      database: this.isConfigured() ? this.dbName : null,
      lastError: this.lastError,
    };
  }

  private recordSuccess() {
    this.consecutiveFailures = 0;
    this.circuitOpenUntil = 0;
    this.lastError = null;
  }

  private recordFailure(err: unknown) {
    this.consecutiveFailures += 1;
    this.lastError = err instanceof Error ? err.message.slice(0, 200) : 'unknown error';
    if (this.consecutiveFailures >= FAILURE_THRESHOLD) {
      this.circuitOpenUntil = Date.now() + CIRCUIT_OPEN_MS;
      this.consecutiveFailures = 0;
      // Drop a possibly poisoned client so the next probe reconnects cleanly.
      const stale = this.client;
      this.client = null;
      this.db = null;
      void stale?.close().catch(() => undefined);
      this.logger.warn(`MongoDB circuit opened for ${CIRCUIT_OPEN_MS / 1000}s: ${this.lastError}`);
    }
  }
}
