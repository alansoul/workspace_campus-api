import { Module } from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { IamModule } from '../iam/iam.module.js';
import { FinanceModule } from '../finance/finance.module.js';
import { CloudStorageService } from '../../common/storage/cloud-storage.service.js';
import {
  AdminGovernanceController,
  SupportIntakeController,
} from './controllers/admin-governance.controller.js';
import { AdminGovernanceService } from './services/admin-governance.service.js';
import { AdminSystemHealthService } from './services/admin-system-health.service.js';

@Module({
  imports: [IamModule, FinanceModule],
  controllers: [AdminGovernanceController, SupportIntakeController],
  providers: [
    AdminGovernanceService,
    AdminSystemHealthService,
    CloudStorageService,
    PrismaService,
  ],
  exports: [AdminGovernanceService, AdminSystemHealthService],
})
export class AdminModule {}
