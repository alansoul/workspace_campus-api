/**
 * @file admin.module.ts
 * @description NestJS module wiring for the Northstar Campus Admin Control Centre and support intake endpoints.
 * @architecture Registers `AdminGovernanceController` (`/admin/control`) and `SupportIntakeController` (`/support`),
 * importing `IamModule` (auth/guards/mail) and `FinanceModule` (ledger balances) and providing Prisma and cloud storage.
 */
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
import { AdminAuditArchiveStore } from './stores/admin-audit-archive.store.js';

/**
 * Bundles admin governance, platform moderation, support intake, and system health telemetry into one NestJS module.
 */
@Module({
  // IamModule supplies JWT/role guards and MailService; FinanceModule supplies LedgerService.
  imports: [IamModule, FinanceModule],
  controllers: [AdminGovernanceController, SupportIntakeController],
  providers: [
    AdminAuditArchiveStore,
    AdminGovernanceService,
    AdminSystemHealthService,
    CloudStorageService,
    PrismaService,
  ],
  // Exported so other modules (e.g., health or governance callers) can inject admin services if needed.
  exports: [AdminGovernanceService, AdminSystemHealthService, AdminAuditArchiveStore],
})
export class AdminModule {}
