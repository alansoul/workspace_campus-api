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
