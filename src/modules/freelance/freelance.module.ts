import { Module } from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { IamModule } from '../iam/iam.module.js';
import { FreelanceController } from './controllers/freelance.controller.js';
import { ProfilesController } from './controllers/profiles.controller.js';
import { OrganizationsController } from './controllers/organizations.controller.js';
import { MarketplaceController } from './controllers/marketplace.controller.js';
import { ContractsController } from './controllers/contracts.controller.js';
import { FreelanceService } from './services/freelance.service.js';
import { ProfilesService } from './services/profiles.service.js';
import { OrganizationsService } from './services/organizations.service.js';
import { MatchingService } from './services/matching.service.js';
import { MarketplaceService } from './services/marketplace.service.js';
import { ContractsService } from './services/contracts.service.js';

@Module({
  imports: [IamModule],
  controllers: [
    FreelanceController,
    ProfilesController,
    OrganizationsController,
    MarketplaceController,
    ContractsController,
  ],
  providers: [
    FreelanceService,
    ProfilesService,
    OrganizationsService,
    MatchingService,
    MarketplaceService,
    ContractsService,
    PrismaService,
  ],
  exports: [
    FreelanceService,
    ProfilesService,
    OrganizationsService,
    MatchingService,
    MarketplaceService,
    ContractsService,
  ],
})
export class FreelanceModule {}
