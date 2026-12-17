/**
 * @file cache.service.ts
 * @description Provides a two-tier cache (L1 in-memory LRU + L2 Redis/Upstash) with single-flight stampede protection.
 * @architecture Exported globally by CacheModule; supports self-hosted TCP Redis (`REDIS_URL`), Upstash REST (`UPSTASH_REDIS_REST_*`), or local memory fallback, always failing open on Redis errors.
 */
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Redis as UpstashRedis } from '@upstash/redis';
import { Redis as IoRedis } from 'ioredis';

/**
 * Single entry stored in the local L1 Map with an epoch-millisecond expiration timestamp.
 */
interface L1Entry<T = unknown> {
  value: T;
  expiresAt: number;
}

/** Upper bound on L1 map entries to keep process heap usage predictable. */
const MAX_L1_ENTRIES = 250;

/**
 * Snapshot of active cache backend configuration and hit/miss counters exposed for diagnostics.
 */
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

  /**
   * Selects the L2 Redis transport from environment variables on Nest module startup.
   */
  onModuleInit() {
    const redisUrl = process.env.REDIS_URL?.trim();
    const upstashUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
    const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

    // Step 1: Prefer self-hosted TCP Redis when REDIS_URL is provided.
    if (redisUrl) {
      this.tcpRedis = new IoRedis(redisUrl, {
        // Why: Fail fast instead of queuing commands when Redis is offline so API latency stays bounded.
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        connectTimeout: 2500,
        lazyConnect: true,
      });
      this.tcpRedis.on('error', () => {
        /* fail open; logged on initial connect attempt if needed */
      });
      // Warm TCP connection asynchronously without blocking NestJS boot.
      void this.tcpRedis.connect().catch((err: Error) => {
        this.logger.warn(`TCP Redis initial connect deferred: ${err.message}`);
      });
      this.backend = 'ioredis';
      this.logger.log('Two-tier cache active (L1 LRU + L2 Self-Hosted TCP Redis).');
    } else if (upstashUrl && upstashToken) {
      // Step 2: Otherwise use Upstash HTTP REST client for serverless/managed cloud deployments.
      this.upstashRedis = new UpstashRedis({ url: upstashUrl, token: upstashToken });
      this.backend = 'upstash';
      this.logger.log('Two-tier cache active (L1 LRU + L2 Upstash Redis).');
    } else {
      // Step 3: Fall back to L1 in-memory LRU when no Redis credentials are configured.
      this.backend = 'memory';
      this.logger.log('Cache running in L1 in-memory mode (no Redis env configured).');
    }
  }

  /**
   * Gracefully closes any active TCP Redis connection and clears in-memory state on shutdown.
   */
  async onModuleDestroy() {
    try {
      await this.tcpRedis?.quit();
    } catch {
      // Force-close socket if graceful QUIT fails during shutdown.
      this.tcpRedis?.disconnect();
    }
    this.tcpRedis = null;
    this.l1.clear();
    this.inflight.clear();
  }

  /**
   * Inserts or refreshes a key in the bounded L1 LRU cache using Map insertion order.
   */
  private setL1<T>(key: string, value: T, ttlSeconds: number): void {
    if (ttlSeconds <= 0) return;
    const now = Date.now();
    if (this.l1.has(key)) {
      // Delete before re-inserting so JS Map keeps the key at the most-recently-used tail.
      this.l1.delete(key);
    } else if (this.l1.size >= MAX_L1_ENTRIES) {
      // Step 1: Purge already-expired entries before evicting live keys.
      for (const [k, entry] of this.l1.entries()) {
        if (entry.expiresAt <= now) {
          this.l1.delete(k);
        }
      }
      // Step 2: If still at capacity, evict the least-recently-used entry from the Map head.
      while (this.l1.size >= MAX_L1_ENTRIES) {
        const oldestKey = this.l1.keys().next().value;
        if (oldestKey === undefined) break;
        this.l1.delete(oldestKey);
      }
    }
    this.l1.set(key, { value, expiresAt: now + ttlSeconds * 1000 });
  }

  /**
   * Atomically increments an integer counter key in L1 and L2 Redis with a TTL in seconds.
   * Always returns at least `1`, failing open to process memory if Redis is unreachable.
   */
  async incr(key: string, ttlSeconds: number): Promise<number> {
    const ttl = Math.max(1, Math.round(ttlSeconds));
    let remoteVal: number | null = null;

    if (this.tcpRedis) {
      try {
        const next = await this.tcpRedis.incr(key);
        if (next === 1) {
          await this.tcpRedis.expire(key, ttl).catch(() => undefined);
        }
        remoteVal = next;
      } catch {
        /* fail open */
      }
    } else if (this.upstashRedis) {
      try {
        const next = await this.upstashRedis.incr(key);
        if (next === 1) {
          await this.upstashRedis.expire(key, ttl).catch(() => undefined);
        }
        remoteVal = next;
      } catch {
        /* fail open */
      }
    }

    if (remoteVal !== null) {
      this.setL1(key, remoteVal, ttl);
      return remoteVal;
    }

    const now = Date.now();
    const existing = this.l1.get(key);
    const prevNum =
      existing && existing.expiresAt > now && typeof existing.value === 'number'
        ? existing.value
        : 0;
    const nextLocal = prevNum + 1;
    this.setL1(key, nextLocal, ttl);
    return nextLocal;
  }

  /**
   * Reads a monotonic namespace generation counter (default `0`) used to invalidate
   * parameterized cache keys across L1 and L2 without scanning Redis keyspaces.
   */
  async getVersion(nsKey: string): Promise<number> {
    const raw = await this.get<number | string>(nsKey);
    if (raw === null || raw === undefined) {
      // Cache default baseline briefly in L1 so unbumped reads avoid redundant Redis GETs;
      // bumpVersion() immediately overwrites both L2 and L1 with >= 1.
      this.setL1(nsKey, 0, 10);
      return 0;
    }
    const parsed = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
  }

  /**
   * Bumps a namespace generation counter so all future reads compute fresh entries
   * immediately across every L1/L2 consumer.
   */
  async bumpVersion(nsKey: string, ttlSeconds = 7 * 24 * 3600): Promise<number> {
    const ver = await this.incr(nsKey, ttlSeconds);
    // Keep L1 cache consistent with the bumped version so local readers switch immediately.
    this.setL1(nsKey, ver, ttlSeconds);
    return ver;
  }

  /**
   * Cache-aside helper keyed by a namespace generation counter (`nsKey`) + `subKey`.
   * Ensures any mutation calling `bumpVersion(nsKey)` invalidates all parameterized views.
   */
  async getOrSetVersioned<T>(
    nsKey: string,
    subKey: string,
    ttlSeconds: number,
    loader: () => Promise<T>,
  ): Promise<T> {
    const ver = await this.getVersion(nsKey);
    const fullKey = `${subKey}:v${ver}`;
    return this.getOrSet(fullKey, ttlSeconds, loader);
  }

  /**
   * Reads a cached value by key from L1 first, then L2 Redis/Upstash, returning null on miss or error.
   */
  async get<T>(key: string): Promise<T | null> {
    const now = Date.now();
    // Step 1: Check process-local L1 cache first for sub-millisecond reads.
    const local = this.l1.get(key);
    if (local) {
      if (local.expiresAt > now) {
        // Refresh LRU position on hit by moving entry to the Map tail.
        this.l1.delete(key);
        this.l1.set(key, local);
        this.l1Hits += 1;
        return local.value as T;
      }
      // Remove stale expired entry lazily.
      this.l1.delete(key);
    }

    // Step 2: Fall back to L2 Redis and backfill L1 briefly (10s) to absorb hot read bursts.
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

    // Step 3: Record miss when neither L1 nor L2 returned a live entry.
    this.misses += 1;
    return null;
  }

  /**
   * Writes a value into both L1 and L2 (when configured) with a TTL in seconds.
   */
  async set<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
    this.setL1(key, value, ttlSeconds);
    if (ttlSeconds <= 0) return;
    // Redis EX/ex requires a positive integer >= 1 second.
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
    // Step 1: Return immediately if L1 or L2 already holds a fresh value.
    const cached = await this.get<T>(key);
    if (cached !== null) return cached;

    // Step 2: Join an already-running loader promise for the same key if one exists.
    const existing = this.inflight.get(key);
    if (existing) return existing as Promise<T>;

    // Step 3: Invoke loader once, cache non-nullish results, and clear inflight tracking afterward.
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

  /**
   * Deletes a single key from both L1 memory and L2 Redis (failing open on Redis errors).
   */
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
    // Why: Scans only the bounded L1 map to avoid expensive Redis KEYS scans in production.
    for (const key of this.l1.keys()) {
      if (key.startsWith(prefix)) {
        this.l1.delete(key);
      }
    }
  }

  /**
   * Returns current backend mode, entry count, and hit-rate metrics rounded to one decimal place.
   */
  getStats(): CacheStats {
    const total = this.l1Hits + this.l2Hits + this.misses;
    // Multiply by 1000 before rounding and dividing by 10 to yield a 0.1% precision percentage.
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
