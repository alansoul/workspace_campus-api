import { Controller, Get, HttpStatus, Optional, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { PrismaService } from '../../prisma.service.js';
import { MailService } from '../iam/services/mail.service.js';
import { CloudStorageService } from '../../common/storage/cloud-storage.service.js';
import { MongoService } from '../../common/mongo/mongo.service.js';
import { CacheService } from '../../common/cache/cache.service.js';

@Controller()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    @Optional() private readonly cloudStorage?: CloudStorageService,
    @Optional() private readonly mongo?: MongoService,
    @Optional() private readonly cache?: CacheService,
  ) {}

  private async probePostgres(): Promise<{ ok: boolean; latencyMs: number }> {
    const dbStart = process.hrtime.bigint();
    try {
      await this.prisma.$queryRawUnsafe('SELECT 1');
      const latencyMs =
        Math.round((Number(process.hrtime.bigint() - dbStart) / 1e6) * 10) / 10;
      return { ok: true, latencyMs };
    } catch {
      return { ok: false, latencyMs: 0 };
    }
  }

  @Get('health')
  @SkipThrottle()
  async checkHealth(@Res() res: Response) {
    const db = await this.probePostgres();
    const mail = this.mailService.getTransportStatus();
    const mem = process.memoryUsage();
    const status = db.ok ? 'ok' : 'degraded';

    return res.status(db.ok ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE).json({
      status,
      service: 'campus-api',
      environment: process.env.NODE_ENV || 'development',
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      checks: {
        database: { ok: db.ok, latencyMs: db.latencyMs },
        redisConfigured: Boolean(
          process.env.REDIS_URL ||
            (process.env.UPSTASH_REDIS_REST_URL &&
              process.env.UPSTASH_REDIS_REST_TOKEN),
        ),
        sentryConfigured: Boolean(process.env.SENTRY_DSN),
        ollamaConfigured: Boolean(process.env.OLLAMA_BASE_URL),
        mongo: this.mongo?.getStatus() ?? {
          configured: false,
          connected: false,
          circuitOpen: false,
          database: null,
          lastError: null,
        },
        cache: this.cache?.getStats() ?? {
          backend: 'memory',
          redisConfigured: false,
          l1Entries: 0,
          l1Hits: 0,
          l2Hits: 0,
          misses: 0,
          hitRatePct: 0,
        },
        mail,
        storage: this.cloudStorage?.getStatus() ?? {
          activeProvider: 'local',
          persistent: false,
          r2Configured: false,
          cloudinaryConfigured: false,
        },
      },
      memoryMb: {
        rss: Math.round(mem.rss / 1024 / 1024),
        heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
      },
    });
  }

  /**
   * Prometheus text exposition endpoint for self-hosted Prometheus + Grafana monitoring.
   */
  @Get('metrics')
  @SkipThrottle()
  async getMetrics(@Res() res: Response) {
    const db = await this.probePostgres();
    const mem = process.memoryUsage();
    const mongo = this.mongo?.getStatus() ?? {
      configured: false,
      connected: false,
      circuitOpen: false,
    };
    const cache = this.cache?.getStats() ?? {
      backend: 'memory',
      redisConfigured: false,
      l1Entries: 0,
      l1Hits: 0,
      l2Hits: 0,
      misses: 0,
      hitRatePct: 0,
    };
    const storage = this.cloudStorage?.getStatus() ?? { persistent: false };

    const lines = [
      '# HELP northstar_process_uptime_seconds Process uptime in seconds',
      '# TYPE northstar_process_uptime_seconds gauge',
      `northstar_process_uptime_seconds ${Math.round(process.uptime())}`,
      '# HELP northstar_process_memory_rss_bytes Resident Set Size memory in bytes',
      '# TYPE northstar_process_memory_rss_bytes gauge',
      `northstar_process_memory_rss_bytes ${mem.rss}`,
      '# HELP northstar_process_memory_heap_used_bytes V8 heap used in bytes',
      '# TYPE northstar_process_memory_heap_used_bytes gauge',
      `northstar_process_memory_heap_used_bytes ${mem.heapUsed}`,
      '# HELP northstar_postgres_up 1 if PostgreSQL responded to SELECT 1',
      '# TYPE northstar_postgres_up gauge',
      `northstar_postgres_up ${db.ok ? 1 : 0}`,
      '# HELP northstar_postgres_latency_ms PostgreSQL SELECT 1 latency in ms',
      '# TYPE northstar_postgres_latency_ms gauge',
      `northstar_postgres_latency_ms ${db.latencyMs}`,
      '# HELP northstar_mongo_connected 1 if MongoDB client is connected',
      '# TYPE northstar_mongo_connected gauge',
      `northstar_mongo_connected ${mongo.connected ? 1 : 0}`,
      '# HELP northstar_mongo_circuit_open 1 if MongoDB circuit breaker is open',
      '# TYPE northstar_mongo_circuit_open gauge',
      `northstar_mongo_circuit_open ${mongo.circuitOpen ? 1 : 0}`,
      '# HELP northstar_cache_l1_entries Active entries in L1 in-memory LRU cache',
      '# TYPE northstar_cache_l1_entries gauge',
      `northstar_cache_l1_entries ${cache.l1Entries}`,
      '# HELP northstar_cache_l1_hits_total Total L1 cache hits',
      '# TYPE northstar_cache_l1_hits_total counter',
      `northstar_cache_l1_hits_total ${cache.l1Hits}`,
      '# HELP northstar_cache_l2_hits_total Total L2 Redis cache hits',
      '# TYPE northstar_cache_l2_hits_total counter',
      `northstar_cache_l2_hits_total ${cache.l2Hits}`,
      '# HELP northstar_cache_misses_total Total cache misses',
      '# TYPE northstar_cache_misses_total counter',
      `northstar_cache_misses_total ${cache.misses}`,
      '# HELP northstar_cache_hit_rate_pct Cache hit rate percentage',
      '# TYPE northstar_cache_hit_rate_pct gauge',
      `northstar_cache_hit_rate_pct ${cache.hitRatePct}`,
      '# HELP northstar_storage_persistent 1 if cloud or S3/MinIO object storage is active',
      '# TYPE northstar_storage_persistent gauge',
      `northstar_storage_persistent ${storage.persistent ? 1 : 0}`,
      '',
    ];

    return res
      .status(HttpStatus.OK)
      .setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
      .send(lines.join('\n'));
  }
}
