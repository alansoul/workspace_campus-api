import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Redis as UpstashRedis } from '@upstash/redis';
import { Redis as IoRedis } from 'ioredis';

interface L1Entry<T = unknown> {
  value: T;
  expiresAt: number;
}

const MAX_L1_ENTRIES = 250;

export interface CacheStats {
  backend: 'ioredis' | 'upstash' | 'memory';
  redisConfigured: boolean;
  l1Entries: number;
  l1Hits: number;
  l2Hits: number;
  misses: number;
  hitRatePct: number;
}

/**
 * Two-tier Cache-Aside service (L1 bounded in-memory LRU + L2 Redis)
 * with single-flight stampede coalescing.
 *
 * 12-Factor Zero-Code-Change Transport Selection:
 *  1. REDIS_URL (self-hosted TCP Redis 7 on University Linux / Docker)
 *  2. UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (Upstash Cloud on Render)
 *  3. L1 in-memory LRU only (local development)
 *
 * Every Redis error fails open so cache issues never break requests.
 */
@Injectable()
export class CacheService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CacheService.name);
  private tcpRedis: IoRedis | null = null;
  private upstashRedis: UpstashRedis | null = null;
  private backend: 'ioredis' | 'upstash' | 'memory' = 'memory';
  private readonly l1 = new Map<string, L1Entry>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private l1Hits = 0;
  private l2Hits = 0;
  private misses = 0;

  onModuleInit() {
    const redisUrl = process.env.REDIS_URL?.trim();
    const upstashUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
    const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

    if (redisUrl) {
      this.tcpRedis = new IoRedis(redisUrl, {
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        connectTimeout: 2500,
        lazyConnect: true,
      });
      this.tcpRedis.on('error', () => {
        /* fail open; logged on initial connect attempt if needed */
      });
      void this.tcpRedis.connect().catch((err: Error) => {
        this.logger.warn(`TCP Redis initial connect deferred: ${err.message}`);
      });
      this.backend = 'ioredis';
      this.logger.log('Two-tier cache active (L1 LRU + L2 Self-Hosted TCP Redis).');
    } else if (upstashUrl && upstashToken) {
      this.upstashRedis = new UpstashRedis({ url: upstashUrl, token: upstashToken });
      this.backend = 'upstash';
      this.logger.log('Two-tier cache active (L1 LRU + L2 Upstash Redis).');
    } else {
      this.backend = 'memory';
      this.logger.log('Cache running in L1 in-memory mode (no Redis env configured).');
    }
  }

  async onModuleDestroy() {
    try {
      await this.tcpRedis?.quit();
    } catch {
      this.tcpRedis?.disconnect();
    }
    this.tcpRedis = null;
    this.l1.clear();
    this.inflight.clear();
  }

  private setL1<T>(key: string, value: T, ttlSeconds: number): void {
    if (ttlSeconds <= 0) return;
    const now = Date.now();
    if (this.l1.has(key)) {
      this.l1.delete(key);
    } else if (this.l1.size >= MAX_L1_ENTRIES) {
      for (const [k, entry] of this.l1.entries()) {
        if (entry.expiresAt <= now) {
          this.l1.delete(k);
        }
      }
      while (this.l1.size >= MAX_L1_ENTRIES) {
        const oldestKey = this.l1.keys().next().value;
        if (oldestKey === undefined) break;
        this.l1.delete(oldestKey);
      }
    }
    this.l1.set(key, { value, expiresAt: now + ttlSeconds * 1000 });
  }

  async get<T>(key: string): Promise<T | null> {
    const now = Date.now();
    const local = this.l1.get(key);
    if (local) {
      if (local.expiresAt > now) {
        this.l1.delete(key);
        this.l1.set(key, local);
        this.l1Hits += 1;
        return local.value as T;
      }
      this.l1.delete(key);
    }

    if (this.tcpRedis) {
      try {
        const raw = await this.tcpRedis.get(key);
        if (raw !== null) {
          const parsed = JSON.parse(raw) as T;
          this.l2Hits += 1;
          this.setL1(key, parsed, 10);
          return parsed;
        }
      } catch {
        /* fail open */
      }
    } else if (this.upstashRedis) {
      try {
        const remote = await this.upstashRedis.get<T>(key);
        if (remote !== null && remote !== undefined) {
          this.l2Hits += 1;
          this.setL1(key, remote, 10);
          return remote;
        }
      } catch {
        /* fail open */
      }
    }

    this.misses += 1;
    return null;
  }

  async set<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    this.setL1(key, value, ttlSeconds);
    if (ttlSeconds <= 0) return;
    const ttl = Math.max(1, Math.round(ttlSeconds));
    if (this.tcpRedis) {
      try {
        await this.tcpRedis.set(key, JSON.stringify(value), 'EX', ttl);
      } catch {
        /* fail open */
      }
    } else if (this.upstashRedis) {
      try {
        await this.upstashRedis.set(key, value, { ex: ttl });
      } catch {
        /* fail open */
      }
    }
  }

  /**
   * Cache-aside helper with single-flight deduplication: concurrent misses for
   * the same key share ONE loader invocation instead of stampeding the DB.
   */
  async getOrSet<T>(key: string, ttlSeconds: number, loader: () => Promise<T>): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached !== null) return cached;

    const existing = this.inflight.get(key);
    if (existing) return existing as Promise<T>;

    const promise = loader()
      .then(async (value) => {
        if (value !== null && value !== undefined) {
          await this.set(key, value, ttlSeconds);
        }
        return value;
      })
      .finally(() => {
        this.inflight.delete(key);
      });

    this.inflight.set(key, promise);
    return promise;
  }

  async del(key: string): Promise<void> {
    this.l1.delete(key);
    if (this.tcpRedis) {
      try {
        await this.tcpRedis.del(key);
      } catch {
        /* fail open */
      }
    } else if (this.upstashRedis) {
      try {
        await this.upstashRedis.del(key);
      } catch {
        /* fail open */
      }
    }
  }

  /** Clears matching keys in L1 immediately (prefix invalidation). */
  invalidatePrefix(prefix: string): void {
    for (const key of this.l1.keys()) {
      if (key.startsWith(prefix)) {
        this.l1.delete(key);
      }
    }
  }

  getStats(): CacheStats {
    const total = this.l1Hits + this.l2Hits + this.misses;
    const hitRatePct = total > 0 ? Math.round(((this.l1Hits + this.l2Hits) / total) * 1000) / 10 : 0;
    return {
      backend: this.backend,
      redisConfigured: this.backend !== 'memory',
      l1Entries: this.l1.size,
      l1Hits: this.l1Hits,
      l2Hits: this.l2Hits,
      misses: this.misses,
      hitRatePct,
    };
  }
}
