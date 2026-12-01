import { Module } from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { IamModule } from '../iam/iam.module.js';
import { RazorpayProvider } from './providers/razorpay.provider.js';
import { CashfreeProvider } from './providers/cashfree.provider.js';
import { LedgerService } from './services/ledger.service.js';
import { FinanceService } from './services/finance.service.js';
import { AdminFinanceService } from './services/admin-finance.service.js';
import { FinanceController } from './controllers/finance.controller.js';
import { WebhooksController } from './controllers/webhooks.controller.js';
import { AdminFinanceController } from './controllers/admin-finance.controller.js';

@Module({
  imports: [IamModule],
  controllers: [FinanceController, WebhooksController, AdminFinanceController],
  providers: [
    RazorpayProvider,
    CashfreeProvider,
    LedgerService,
    FinanceService,
    AdminFinanceService,
    PrismaService,
  ],
  exports: [
    RazorpayProvider,
    CashfreeProvider,
    LedgerService,
    FinanceService,
    AdminFinanceService,
  ],
})
export class FinanceModule {}
