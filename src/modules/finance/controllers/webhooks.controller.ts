import { Controller, Headers, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { PaymentProviderType } from '@prisma/client';
import { FinanceService } from '../services/finance.service.js';

type RawBodyRequest = Request & { rawBody?: Buffer };

@Controller('finance/webhooks')
export class WebhooksController {
  constructor(private readonly financeService: FinanceService) {}

  @Post('razorpay')
  @HttpCode(HttpStatus.OK)
  async handleRazorpayWebhook(
    @Req() req: RawBodyRequest,
    @Headers('x-razorpay-signature') signature?: string,
    @Headers('x-razorpay-event-id') eventId?: string,
  ) {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    return this.financeService.handleWebhook(
      PaymentProviderType.RAZORPAY_ROUTE,
      rawBody,
      signature,
      eventId,
    );
  }

  @Post('cashfree')
  @HttpCode(HttpStatus.OK)
  async handleCashfreeWebhook(
    @Req() req: RawBodyRequest,
    @Headers('x-webhook-signature') signature?: string,
    @Headers('x-webhook-timestamp') timestamp?: string,
    @Headers('x-webhook-id') eventId?: string,
  ) {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    return this.financeService.handleWebhook(
      PaymentProviderType.CASHFREE_EASY_SPLIT,
      rawBody,
      signature,
      eventId,
      timestamp,
    );
  }
}
