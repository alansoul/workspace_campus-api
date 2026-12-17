/**
 * @file prisma.service.ts
 * @description NestJS database service wrapping PrismaClient with startup retry logic for
 * serverless Neon PostgreSQL wakeups and clean shutdown disconnection.
 * @architecture Core infrastructure provider (`src/prisma.service.ts`) injected into feature
 * modules across `campus-api` to execute database queries via Prisma ORM.
 */

import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Shared Prisma database client managed by NestJS lifecycle hooks.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  /**
   * Connects to Neon PostgreSQL when the module initializes, retrying up to 5 times
   * (with a 3-second pause between attempts) in case a suspended serverless DB is waking up.
   */
  async onModuleInit() {
    // Why: Serverless Neon databases auto-suspend after idle periods and may reject initial TCP connections while resuming.
    let retries = 5;
    while (retries > 0) {
      try {
        await this.$connect();
        this.logger.log('✅ Connected to Neon PostgreSQL');
        break;
      } catch (err) {
        retries -= 1;
        this.logger.warn(
          `⏳ Neon DB is waking up... retrying connection (${5 - retries}/5) in 3s`,
        );
        if (retries === 0) {
          this.logger.error('❌ Failed to connect to Neon PostgreSQL after multiple attempts');
          throw err;
        }
        // Pause 3 seconds before retrying the connection.
        await new Promise((res) => setTimeout(res, 3000));
      }
    }
  }

  /**
   * Closes the Prisma PostgreSQL connection pool gracefully when NestJS shuts down.
   */
  async onModuleDestroy() {
    await this.$disconnect();
  }
}