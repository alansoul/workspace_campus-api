import { Controller, Get, HttpStatus, Optional, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { PrismaService } from '../../prisma.service.js';
import { MailService } from '../iam/services/mail.service.js';
import { CloudStorageService } from '../../common/storage/cloud-storage.service.js';

@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailService: MailService,
    @Optional() private readonly cloudStorage?: CloudStorageService,
  ) {}

  @Get()
  @SkipThrottle()
  async checkHealth(@Res() res: Response) {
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

    const mail = this.mailService.getTransportStatus();
    const mem = process.memoryUsage();
    const status = dbOk ? 'ok' : 'degraded';

    return res.status(dbOk ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE).json({
      status,
      service: 'campus-api',
      environment: process.env.NODE_ENV || 'development',
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      checks: {
        database: { ok: dbOk, latencyMs: dbLatencyMs },
        redisConfigured: Boolean(
          process.env.UPSTASH_REDIS_REST_URL &&
            process.env.UPSTASH_REDIS_REST_TOKEN,
        ),
        sentryConfigured: Boolean(process.env.SENTRY_DSN),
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
}
