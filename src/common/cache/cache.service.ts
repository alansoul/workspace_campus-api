import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Redis } from '@upstash/redis';

interface L1Entry<T = unknown> {
  value: T;
  expiresAt: number;
}

const MAX_L1_ENTRIES = 2000;

export interface CacheStats {
  redisConfigured: boolean;
  l1Entries: number;
  l1Hits: number;
  l2Hits: number;
  misses: number;
  hitRatePct: number;
}

/**
 * Two-tier Cache-Aside service (L1 bounded in-memory LRU + L2 Upstash Redis)
 * with single-flight stampede coalescing.
 *
 * - L1 serves sub-millisecond reads within the current Node process.
 * - L2 (Upstash Redis) shares cached state across horizontal API instances
 *   whenever UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN are configured.
 * - Every Redis error fails open (returns null) so cache issues never break requests.
 */
@Injectable()
export class CacheService implements OnModuleInit {
  private readonly logger = new Logger(CacheService.name);
  private redis: Redis | null = null;
  private readonly l1 = new Map<string, L1Entry>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private l1Hits = 0;
  private l2Hits = 0;
  private misses = 0;

  onModuleInit() {
    const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
    const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
    if (url && token) {
      this.redis = new Redis({ url, token });
      this.logger.log('Two-tier cache active (L1 LRU + L2 Upstash Redis).');
    } else {
      this.logger.log('Cache running in L1 in-memory mode (Upstash Redis env not set).');
    }
  }

  private setL1<T>(key: string, value: T, ttlSeconds: number): void {
    if (ttlSeconds <= 0) return;
    if (this.l1.has(key)) {
      this.l1.delete(key);
    } else if (this.l1.size >= MAX_L1_ENTRIES) {
      const oldestKey = this.l1.keys().next().value;
      if (oldestKey !== undefined) this.l1.delete(oldestKey);
    }
    this.l1.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
  }

  async get<T>(key: string): Promise<T | null> {
    const now = Date.now();
    const local = this.l1.get(key);
    if (local) {
      if (local.expiresAt > now) {
        // Refresh LRU recency
        this.l1.delete(key);
        this.l1.set(key, local);
        this.l1Hits += 1;
        return local.value as T;
      }
      this.l1.delete(key);
    }

    if (this.redis) {
      try {
        const remote = await this.redis.get<T>(key);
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
    if (this.redis && ttlSeconds > 0) {
      try {
        await this.redis.set(key, value, { ex: Math.max(1, Math.round(ttlSeconds)) });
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
    if (this.redis) {
      try {
        await this.redis.del(key);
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
      redisConfigured: this.redis !== null,
      l1Entries: this.l1.size,
      l1Hits: this.l1Hits,
      l2Hits: this.l2Hits,
      misses: this.misses,
      hitRatePct,
    };
  }
}
