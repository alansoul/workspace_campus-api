import { Module } from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { IamModule } from '../iam/iam.module.js';
import { FreelanceController } from './controllers/freelance.controller.js';
import { ProfilesController } from './controllers/profiles.controller.js';
import { OrganizationsController } from './controllers/organizations.controller.js';
import { FreelanceService } from './services/freelance.service.js';
import { ProfilesService } from './services/profiles.service.js';
import { OrganizationsService } from './services/organizations.service.js';

@Module({
  imports: [IamModule],
  controllers: [FreelanceController, ProfilesController, OrganizationsController],
  providers: [FreelanceService, ProfilesService, OrganizationsService, PrismaService],
  exports: [FreelanceService, ProfilesService, OrganizationsService],
})
export class FreelanceModule {}
