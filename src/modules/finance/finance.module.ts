import { Module } from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { IamModule } from '../iam/iam.module.js';
import { RazorpayProvider } from './providers/razorpay.provider.js';
import { CashfreeProvider } from './providers/cashfree.provider.js';
import { LedgerService } from './services/ledger.service.js';
import { FinanceService } from './services/finance.service.js';
import { FinanceController } from './controllers/finance.controller.js';
import { WebhooksController } from './controllers/webhooks.controller.js';

@Module({
  imports: [IamModule],
  controllers: [FinanceController, WebhooksController],
  providers: [
    RazorpayProvider,
    CashfreeProvider,
    LedgerService,
    FinanceService,
    PrismaService,
  ],
  exports: [RazorpayProvider, CashfreeProvider, LedgerService, FinanceService],
})
export class FinanceModule {}
