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
