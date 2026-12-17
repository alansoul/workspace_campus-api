/**
 * @file services-marketplace.controller.ts
 * @description Exposes Fiverr-style productized service listings, service orders, custom offers, paid LiveKit consultations, and recurring service subscriptions in Northstar Campus.
 * @architecture Mounted at `/freelance` inside `FreelanceModule`, combines public discovery routes with `JwtAuthGuard`-protected order/booking mutations, and delegates to `ServicesMarketplaceService`.
 */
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

/**
 * Handles productized freelance offerings: service catalog discovery, service orders tied to contract escrow,
 * direct custom offers, paid consultation bookings, and recurring retainers/subscriptions.
 */
@Controller('freelance')
export class ServicesMarketplaceController {
  /** Injects the productized services marketplace service. */
  constructor(private readonly svc: ServicesMarketplaceService) {}

  // Public Fiverr-style Service Discovery
  /** Lists discoverable freelance service packages filtered by search query, category, visibility scope, seller, or university. */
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

  /** Fetches full details, packages, and seller information for a single service listing. */
  @Get('services/:id')
  async getServiceDetail(@Param('id') id: string) {
    return this.svc.getServiceDetail(id);
  }

  /** Publishes a new productized freelance service listing for the signed-in seller. */
  @Post('services')
  @UseGuards(JwtAuthGuard)
  async createService(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.createService(user.sub, user.universityId, body);
  }

  /** Updates a service listing's active/paused status (defaults to `'ACTIVE'` if omitted). */
  @Patch('services/:id/status')
  @UseGuards(JwtAuthGuard)
  async updateServiceStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.svc.updateServiceStatus(id, user.sub, String(body?.status || 'ACTIVE'));
  }

  /** Bookmarks a service listing for the signed-in user. */
  @Post('services/:id/save')
  @UseGuards(JwtAuthGuard)
  async saveService(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.svc.toggleSaveService(user.sub, id, true);
  }

  /** Removes a service listing from the signed-in user's saved services. */
  @Delete('services/:id/save')
  @UseGuards(JwtAuthGuard)
  async unsaveService(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.svc.toggleSaveService(user.sub, id, false);
  }

  /** Lists all service packages bookmarked by the signed-in user. */
  @Get('saved-services')
  @UseGuards(JwtAuthGuard)
  async listSavedServices(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listSavedServices(user.sub);
  }

  // Service Orders (linked into unified Contract + Milestone Escrow)
  /** Places an order on a service listing, creating the linked contract and milestone escrow flow. */
  @Post('services/:id/order')
  @UseGuards(JwtAuthGuard)
  async createServiceOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.svc.createServiceOrder(user.sub, id, body || {});
  }

  /** Lists service orders where the signed-in user is either the buyer or the seller. */
  @Get('service-orders')
  @UseGuards(JwtAuthGuard)
  async listServiceOrders(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listServiceOrders(user.sub);
  }

  /** Submits buyer onboarding requirements for an active service order. */
  @Post('service-orders/:id/requirements')
  @UseGuards(JwtAuthGuard)
  async submitRequirements(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.svc.submitOrderRequirements(id, user.sub, body?.responses || body || {});
  }

  /** Submits completed service order deliverables from the seller to the buyer. */
  @Post('service-orders/:id/deliver')
  @UseGuards(JwtAuthGuard)
  async deliverOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.svc.deliverServiceOrder(id, user.sub, body || {});
  }

  /** Reviews a delivered service order by approving it or requesting a revision. */
  @Post('service-orders/:id/review')
  @UseGuards(JwtAuthGuard)
  async reviewOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    // Why: Constrain any unrecognized or omitted decision value to 'APPROVE' before calling the service.
    const decision =
      body?.decision === 'REQUEST_REVISION' ? 'REQUEST_REVISION' : 'APPROVE';
    return this.svc.reviewServiceOrder(id, user.sub, decision);
  }

  // Custom Offers
  /** Lists custom freelance offers sent or received by the signed-in user. */
  @Get('custom-offers')
  @UseGuards(JwtAuthGuard)
  async listCustomOffers(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listCustomOffers(user.sub);
  }

  /** Creates a tailored custom offer sent directly to a client. */
  @Post('custom-offers')
  @UseGuards(JwtAuthGuard)
  async createCustomOffer(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.createCustomOffer(user.sub, body || {});
  }

  /** Accepts or declines a custom offer addressed to the signed-in user. */
  @Post('custom-offers/:id/respond')
  @UseGuards(JwtAuthGuard)
  async respondCustomOffer(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    // Why: Normalize any non-'DECLINE' response to 'ACCEPT' so only valid offer decisions reach the service.
    const decision = body?.decision === 'DECLINE' ? 'DECLINE' : 'ACCEPT';
    return this.svc.respondCustomOffer(id, user.sub, decision);
  }

  // Paid LiveKit Consultations & Recurring Subscriptions
  /** Lists publicly available paid consultation offerings. */
  @Get('consultations')
  async listConsultations() {
    return this.svc.listConsultations();
  }

  /** Creates a new paid consultation slot/offering hosted by the signed-in user. */
  @Post('consultations')
  @UseGuards(JwtAuthGuard)
  async createConsultation(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.createConsultation(user.sub, body || {});
  }

  /** Books a paid LiveKit consultation session with a freelancer. */
  @Post('consultations/:id/book')
  @UseGuards(JwtAuthGuard)
  async bookConsultation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.svc.bookConsultation(user.sub, id, body || {});
  }

  /** Lists consultation bookings where the signed-in user is a participant. */
  @Get('consultation-bookings')
  @UseGuards(JwtAuthGuard)
  async listConsultationBookings(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listConsultationBookings(user.sub);
  }

  /** Lists recurring freelance service subscriptions involving the signed-in user. */
  @Get('subscriptions')
  @UseGuards(JwtAuthGuard)
  async listSubscriptions(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listSubscriptions(user.sub);
  }

  /** Creates a recurring freelance service subscription/retainer. */
  @Post('subscriptions')
  @UseGuards(JwtAuthGuard)
  async createSubscription(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.createSubscription(user.sub, body || {});
  }

  /** Updates a recurring subscription's lifecycle status (`ACTIVE`, `PAUSED`, or `CANCELLED`). */
  @Patch('subscriptions/:id')
  @UseGuards(JwtAuthGuard)
  async updateSubscription(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    // Why: Map the request status onto the three supported subscription states, defaulting unknown values to 'ACTIVE'.
    const status =
      body?.status === 'PAUSED'
        ? 'PAUSED'
        : body?.status === 'CANCELLED'
          ? 'CANCELLED'
          : 'ACTIVE';
    return this.svc.updateSubscriptionStatus(id, user.sub, status);
  }
}
