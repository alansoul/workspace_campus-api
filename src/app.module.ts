import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { SentryModule } from '@sentry/nestjs/setup';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaService } from './prisma.service.js';
import { RequestLoggerMiddleware } from './common/middleware/request-logger.middleware.js';
import { HealthController } from './modules/health/health.controller.js';
import { IamModule } from './modules/iam/iam.module.js';
import { UniversityModule } from './modules/university/university.module.js';
import { FreelanceModule } from './modules/freelance/freelance.module.js';
import { FinanceModule } from './modules/finance/finance.module.js';
import { ChatModule } from './modules/chat/chat.module.js';
import { CircleModule } from './modules/circle/circle.module.js';
import { AiModule } from './modules/ai/ai.module.js';
import { CopilotModule } from './modules/copilot/copilot.module.js';
import { AdminModule } from './modules/admin/admin.module.js';
import { McpModule } from './modules/mcp/mcp.module.js';
import { MongoModule } from './common/mongo/mongo.module.js';
import { CacheModule } from './common/cache/cache.module.js';

@Module({
  imports: [
    SentryModule.forRoot(),
    ThrottlerModule.forRoot([{
      ttl: 60000, // 1 minute window
      limit: 500, // resilient global ceiling per IP across dashboard/chat/mobile bursts
    }]),
    MongoModule,
    CacheModule,
    IamModule,
    UniversityModule,
    FreelanceModule,
    FinanceModule,
    ChatModule,
    CircleModule,
    AiModule,
    CopilotModule,
    AdminModule,
    McpModule,
  ],
  controllers: [AppController, HealthController],
  providers: [
    AppService,
    PrismaService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
  exports: [PrismaService],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestLoggerMiddleware).forRoutes('*');
  }
}
