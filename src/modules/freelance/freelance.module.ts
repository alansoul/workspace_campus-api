/**
 * @file freelance.module.ts
 * @description NestJS feature module wiring together all freelance marketplace controllers, services, and cross-module dependencies in Northstar Campus.
 * @architecture Imports `IamModule` (JWT guards/auth) and `ChatModule` (pre-hire messaging), registers 7 controllers and 8 domain services + `PrismaService`, and exports the freelance services for reuse.
 */
import { Module } from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { ChatModule } from '../chat/chat.module.js';
import { IamModule } from '../iam/iam.module.js';
import { FreelanceController } from './controllers/freelance.controller.js';
import { ProfilesController } from './controllers/profiles.controller.js';
import { OrganizationsController } from './controllers/organizations.controller.js';
import { MarketplaceController } from './controllers/marketplace.controller.js';
import { ContractsController } from './controllers/contracts.controller.js';
import { ServicesMarketplaceController } from './controllers/services-marketplace.controller.js';
import { WorkflowGrowthController } from './controllers/workflow-growth.controller.js';
import { FreelanceService } from './services/freelance.service.js';
import { ProfilesService } from './services/profiles.service.js';
import { OrganizationsService } from './services/organizations.service.js';
import { MatchingService } from './services/matching.service.js';
import { MarketplaceService } from './services/marketplace.service.js';
import { ContractsService } from './services/contracts.service.js';
import { ServicesMarketplaceService } from './services/services-marketplace.service.js';
import { WorkflowGrowthService } from './services/workflow-growth.service.js';
import { FreelanceNotificationStore } from './stores/freelance-notification.store.js';

/** Bundles the legacy gig endpoints, unified job/service marketplaces, contracts, profiles, organizations, and growth workflows. */
@Module({
  imports: [IamModule, ChatModule],
  controllers: [
    FreelanceController,
    ProfilesController,
    OrganizationsController,
    MarketplaceController,
    ContractsController,
    ServicesMarketplaceController,
    WorkflowGrowthController,
  ],
  providers: [
    FreelanceNotificationStore,
    FreelanceService,
    ProfilesService,
    OrganizationsService,
    MatchingService,
    MarketplaceService,
    ContractsService,
    ServicesMarketplaceService,
    WorkflowGrowthService,
    PrismaService,
  ],
  exports: [
    FreelanceNotificationStore,
    FreelanceService,
    ProfilesService,
    OrganizationsService,
    MatchingService,
    MarketplaceService,
    ContractsService,
    ServicesMarketplaceService,
    WorkflowGrowthService,
  ],
})
export class FreelanceModule {}
