import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import { ServicesMarketplaceService } from '../services/services-marketplace.service.js';

@Controller('freelance')
export class ServicesMarketplaceController {
  constructor(private readonly svc: ServicesMarketplaceService) {}

  // Public Fiverr-style Service Discovery
  @Get('services')
  async listServices(
    @Query('search') search?: string,
    @Query('category') category?: string,
    @Query('scope') scope?: string,
    @Query('sellerId') sellerId?: string,
    @Query('universityId') universityId?: string,
  ) {
    return this.svc.listServices({
      search,
      category,
      scope,
      sellerId,
      viewerUniversityId: universityId || null,
    });
  }

  @Get('services/:id')
  async getServiceDetail(@Param('id') id: string) {
    return this.svc.getServiceDetail(id);
  }

  @Post('services')
  @UseGuards(JwtAuthGuard)
  async createService(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.createService(user.sub, user.universityId, body);
  }

  @Patch('services/:id/status')
  @UseGuards(JwtAuthGuard)
  async updateServiceStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.svc.updateServiceStatus(id, user.sub, String(body?.status || 'ACTIVE'));
  }

  @Post('services/:id/save')
  @UseGuards(JwtAuthGuard)
  async saveService(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.svc.toggleSaveService(user.sub, id, true);
  }

  @Delete('services/:id/save')
  @UseGuards(JwtAuthGuard)
  async unsaveService(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.svc.toggleSaveService(user.sub, id, false);
  }

  @Get('saved-services')
  @UseGuards(JwtAuthGuard)
  async listSavedServices(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listSavedServices(user.sub);
  }

  // Service Orders (linked into unified Contract + Milestone Escrow)
  @Post('services/:id/order')
  @UseGuards(JwtAuthGuard)
  async createServiceOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.svc.createServiceOrder(user.sub, id, body || {});
  }

  @Get('service-orders')
  @UseGuards(JwtAuthGuard)
  async listServiceOrders(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listServiceOrders(user.sub);
  }

  @Post('service-orders/:id/requirements')
  @UseGuards(JwtAuthGuard)
  async submitRequirements(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.svc.submitOrderRequirements(id, user.sub, body?.responses || body || {});
  }

  @Post('service-orders/:id/deliver')
  @UseGuards(JwtAuthGuard)
  async deliverOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.svc.deliverServiceOrder(id, user.sub, body || {});
  }

  @Post('service-orders/:id/review')
  @UseGuards(JwtAuthGuard)
  async reviewOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    const decision =
      body?.decision === 'REQUEST_REVISION' ? 'REQUEST_REVISION' : 'APPROVE';
    return this.svc.reviewServiceOrder(id, user.sub, decision);
  }

  // Custom Offers
  @Get('custom-offers')
  @UseGuards(JwtAuthGuard)
  async listCustomOffers(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listCustomOffers(user.sub);
  }

  @Post('custom-offers')
  @UseGuards(JwtAuthGuard)
  async createCustomOffer(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.createCustomOffer(user.sub, body || {});
  }

  @Post('custom-offers/:id/respond')
  @UseGuards(JwtAuthGuard)
  async respondCustomOffer(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    const decision = body?.decision === 'DECLINE' ? 'DECLINE' : 'ACCEPT';
    return this.svc.respondCustomOffer(id, user.sub, decision);
  }

  // Paid LiveKit Consultations & Recurring Subscriptions
  @Get('consultations')
  async listConsultations() {
    return this.svc.listConsultations();
  }

  @Post('consultations')
  @UseGuards(JwtAuthGuard)
  async createConsultation(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.createConsultation(user.sub, body || {});
  }

  @Post('consultations/:id/book')
  @UseGuards(JwtAuthGuard)
  async bookConsultation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.svc.bookConsultation(user.sub, id, body || {});
  }

  @Get('consultation-bookings')
  @UseGuards(JwtAuthGuard)
  async listConsultationBookings(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listConsultationBookings(user.sub);
  }

  @Get('subscriptions')
  @UseGuards(JwtAuthGuard)
  async listSubscriptions(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listSubscriptions(user.sub);
  }

  @Post('subscriptions')
  @UseGuards(JwtAuthGuard)
  async createSubscription(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.createSubscription(user.sub, body || {});
  }

  @Patch('subscriptions/:id')
  @UseGuards(JwtAuthGuard)
  async updateSubscription(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    const status =
      body?.status === 'PAUSED'
        ? 'PAUSED'
        : body?.status === 'CANCELLED'
          ? 'CANCELLED'
          : 'ACTIVE';
    return this.svc.updateSubscriptionStatus(id, user.sub, status);
  }
}
