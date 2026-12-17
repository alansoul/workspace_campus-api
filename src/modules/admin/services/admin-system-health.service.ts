/**
 * @file admin-system-health.service.ts
 * @description Probes core infrastructure readiness and 24-hour operational anomalies for the Admin System Health view.
 * @architecture Checks PostgreSQL (`PrismaService`), cache/Redis (`CacheService`), MongoDB (`MongoService`),
 * outbound mail (`MailService`), object storage (`CloudStorageService`), and payment gateway env presence without leaking secrets.
 */
import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../../../prisma.service.js';
import { MailService } from '../../iam/services/mail.service.js';
import { CloudStorageService } from '../../../common/storage/cloud-storage.service.js';
import { MongoService } from '../../../common/mongo/mongo.service.js';
import { CacheService } from '../../../common/cache/cache.service.js';
import { isSandboxEnabled } from '../../finance/providers/payment-provider.interface.js';

/**
 * Collects non-sensitive runtime, dependency, and anomaly telemetry for platform operators.
 */
@Injectable()
export class AdminSystemHealthService {
  /** Injects required Prisma/Mail services and optional cache, MongoDB, and object storage services. */
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    @Optional() private readonly cloudStorage?: CloudStorageService,
    @Optional() private readonly mongo?: MongoService,
    @Optional() private readonly cache?: CacheService,
  ) {}

  /**
   * Probes infrastructure readiness for the Admin System Health module without exposing any secret values.
   */
  async getSystemHealthSnapshot() {
    // Step 1: Ping PostgreSQL with a lightweight query and measure round-trip latency in milliseconds.
    const dbStart = process.hrtime.bigint();
    let dbOk = false;
    let dbLatencyMs = 0;

    try {
      await this.prisma.$queryRawUnsafe('SELECT 1');
      dbOk = true;
      dbLatencyMs =
        Math.round((Number(process.hrtime.bigint() - dbStart) / 1e6) * 10) / 10;
    } catch {
      dbOk = false;
    }

    // Step 2: Gather Node process memory metrics and read subsystem status (falling back cleanly if optional services are absent).
    const mem = process.memoryUsage();
    const cacheStats = this.cache?.getStats() ?? {
      backend: 'memory',
      redisConfigured: Boolean(
        process.env.REDIS_URL ||
          (process.env.UPSTASH_REDIS_REST_URL &&
            process.env.UPSTASH_REDIS_REST_TOKEN),
      ),
      l1Entries: 0,
      l1Hits: 0,
      l2Hits: 0,
      misses: 0,
      hitRatePct: 0,
    };

    const mongoStatus = this.mongo?.getStatus() ?? {
      configured: false,
      connected: false,
      circuitOpen: false,
      database: null,
      lastError: null,
    };

    const mailStatus = this.mailService.getTransportStatus();
    const storageStatus = this.cloudStorage?.getStatus() ?? {
      activeProvider: 'local',
      persistent: false,
      r2Configured: false,
      cloudinaryConfigured: false,
    };

    // Step 3: Count failed webhooks and failed payments over the last 24 hours (guarded in case delegates are mocked/absent).
    const [failedWebhooks24h, failedPayments24h] = await Promise.all([
      typeof this.prisma.providerWebhookEvent?.count === 'function'
        ? this.prisma.providerWebhookEvent
            .count({
              where: {
                processingState: 'FAILED',
                createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
              },
            })
            .catch(() => 0)
        : Promise.resolve(0),
      typeof this.prisma.payment?.count === 'function'
        ? this.prisma.payment
            .count({
              where: {
                status: 'FAILED',
                createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
              },
            })
            .catch(() => 0)
        : Promise.resolve(0),
    ]);

    // Step 4: Return overall health snapshot with boolean gateway/service configuration flags only (no secret values).
    return {
      status: dbOk ? 'ok' : 'degraded',
      service: 'campus-api',
      environment: process.env.NODE_ENV || 'development',
      uptimeSeconds: Math.round(process.uptime()),
      checkedAt: new Date().toISOString(),
      memoryMb: {
        rss: Math.round(mem.rss / 1024 / 1024),
        heapUsed: Math.round(mem.heapUsed / 1024 / 1024),
      },
      services: {
        database: { ok: dbOk, latencyMs: dbLatencyMs },
        cache: cacheStats,
        mongo: mongoStatus,
        mail: mailStatus,
        storage: storageStatus,
        websocket: { ok: true, adapter: 'socket.io' },
        gateways: {
          sandboxMode: isSandboxEnabled(),
          razorpayConfigured: Boolean(
            process.env.RAZORPAY_KEY_ID?.trim() &&
              process.env.RAZORPAY_KEY_SECRET?.trim(),
          ),
          razorpayWebhookConfigured: Boolean(
            process.env.RAZORPAY_WEBHOOK_SECRET?.trim(),
          ),
          cashfreeConfigured: Boolean(
            process.env.CASHFREE_APP_ID?.trim() &&
              process.env.CASHFREE_SECRET_KEY?.trim(),
          ),
          cashfreeWebhookConfigured: Boolean(
            process.env.CASHFREE_WEBHOOK_SECRET?.trim(),
          ),
        },
        sentryConfigured: Boolean(process.env.SENTRY_DSN?.trim()),
        turnstileConfigured: Boolean(
          process.env.TURNSTILE_SECRET_KEY?.trim() ||
            process.env.TURNSTILE_SECRET?.trim(),
        ),
      },
      anomalies24h: {
        failedWebhooks24h,
        failedPayments24h,
      },
    };
  }
}
