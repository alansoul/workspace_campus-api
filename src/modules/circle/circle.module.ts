/**
 * @file circle.module.ts
 * @description NestJS module definition that wires together all Circle messaging, community, media, call, status, and commerce features.
 * @architecture Imported by the root AppModule; depends on IamModule (JWT auth guards), ChatModule (shared WebSocket gateway, read-state, search, and core chat storage), and FinanceModule (payment split/settlement hooks).
 */
import { Module } from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { ChatModule } from '../chat/chat.module.js';
import { FinanceModule } from '../finance/finance.module.js';
import { IamModule } from '../iam/iam.module.js';
import { CircleCallsController } from './circle-calls.controller.js';
import { CircleCallsService } from './circle-calls.service.js';
import { CircleCommerceController } from './circle-commerce.controller.js';
import { CircleCommerceService } from './circle-commerce.service.js';
import { CircleCommunitiesController } from './circle-communities.controller.js';
import { CircleCommunitiesService } from './circle-communities.service.js';
import { CircleController } from './circle.controller.js';
import { CircleMediaController } from './circle-media.controller.js';
import { CircleMediaService } from './circle-media.service.js';
import { CircleStatusController } from './circle-status.controller.js';
import { CircleStatusService } from './circle-status.service.js';
import { CircleService } from './circle.service.js';

/**
 * Registers every Circle controller and service and exports the services so
 * sibling modules (like Chat or notifications) can inject them if needed.
 */
@Module({
  imports: [IamModule, ChatModule, FinanceModule],
  controllers: [
    CircleController,
    CircleCallsController,
    CircleCommerceController,
    CircleCommunitiesController,
    CircleMediaController,
    CircleStatusController,
  ],
  providers: [
    CircleService,
    CircleCallsService,
    CircleCommerceService,
    CircleCommunitiesService,
    CircleMediaService,
    CircleStatusService,
    PrismaService,
  ],
  exports: [
    CircleService,
    CircleCallsService,
    CircleCommerceService,
    CircleCommunitiesService,
    CircleMediaService,
    CircleStatusService,
  ],
})
export class CircleModule {}
