import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ContractStatus, ContractType, MilestoneStatus } from '@prisma/client';
import { PrismaService } from '../../../prisma.service.js';
import { ChatService } from '../../chat/chat.service.js';

function toJsonSafe<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? Number(v) : v)),
  ) as T;
}

function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
  return `${base || 'service'}-${Math.random().toString(36).slice(2, 7)}`;
}

@Injectable()
export class ServicesMarketplaceService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly chatService?: ChatService,
  ) {}

  private async notify(
    userId: string,
    kind: string,
    title: string,
    body: string,
    linkHref?: string,
  ) {
    try {
      await (this.prisma as any).freelanceNotification?.create?.({
        data: { userId, kind, title, body, linkHref: linkHref || '/freelance' },
      });
    } catch {
      // Non-fatal notification write
    }
  }

  private async hydrateUsersMap(userIds: string[]) {
    const unique = Array.from(new Set(userIds.filter(Boolean)));
    if (unique.length === 0) return new Map<string, any>();
    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: {
        id: true,
        fullName: true,
        username: true,
        avatarUrl: true,
        universityId: true,
        university: { select: { id: true, name: true, shortCode: true } },
      },
    });
    return new Map(users.map((u) => [u.id, u]));
  }

  private async hydrateRatingsMap(services: Array<{ id: string; sellerId: string }>) {
    const result = new Map<string, { ratingAvg: number; reviewCount: number }>();
    const reviewRepo = (this.prisma as any).review;
    if (!reviewRepo || typeof reviewRepo.findMany !== 'function' || services.length === 0) {
      return result;
    }

    const sellerIds = Array.from(new Set(services.map((s) => String(s.sellerId)).filter(Boolean)));
    const serviceIds = Array.from(new Set(services.map((s) => String(s.id)).filter(Boolean)));
    const orderRepo = (this.prisma as any).serviceOrder;

    const [orders, reviews] = await Promise.all([
      orderRepo && typeof orderRepo.findMany === 'function' && serviceIds.length > 0
        ? orderRepo.findMany({
            where: { serviceId: { in: serviceIds }, contractId: { not: null } },
            select: { serviceId: true, contractId: true },
          })
        : Promise.resolve([]),
      sellerIds.length > 0
        ? reviewRepo.findMany({
            where: { targetUserId: { in: sellerIds }, isModerated: false },
            select: { contractId: true, targetUserId: true, rating: true },
          })
        : Promise.resolve([]),
    ]);

    const serviceByContract = new Map<string, string>();
    for (const o of orders as Array<{ serviceId?: string; contractId?: string | null }>) {
      if (o.contractId && o.serviceId) serviceByContract.set(o.contractId, o.serviceId);
    }

    const serviceRatings = new Map<string, number[]>();
    const sellerRatings = new Map<string, number[]>();
    for (const r of reviews as Array<{ contractId?: string; targetUserId: string; rating: number }>) {
      const ratingVal = Number(r.rating || 0);
      if (ratingVal <= 0) continue;
      if (r.contractId && serviceByContract.has(r.contractId)) {
        const sid = serviceByContract.get(r.contractId)!;
        const arr = serviceRatings.get(sid) ?? [];
        arr.push(ratingVal);
        serviceRatings.set(sid, arr);
      }
      const sArr = sellerRatings.get(r.targetUserId) ?? [];
      sArr.push(ratingVal);
      sellerRatings.set(r.targetUserId, sArr);
    }

    for (const s of services) {
      const ratings = serviceRatings.get(s.id) ?? sellerRatings.get(s.sellerId) ?? [];
      if (ratings.length === 0) {
        result.set(s.id, { ratingAvg: 0, reviewCount: 0 });
      } else {
        const avg = ratings.reduce((sum, v) => sum + v, 0) / ratings.length;
        result.set(s.id, {
          ratingAvg: Number(avg.toFixed(1)),
          reviewCount: ratings.length,
        });
      }
    }
    return result;
  }

  async listServices(params: {
    search?: string;
    category?: string;
    scope?: string;
    sellerId?: string;
    viewerUniversityId?: string | null;
  }) {
    const where: Record<string, any> = {};
    if (params.sellerId) {
      where.sellerId = params.sellerId;
    } else {
      where.status = 'ACTIVE';
    }
    if (params.category && params.category !== 'All') {
      where.category = { equals: params.category, mode: 'insensitive' };
    }
    if (params.scope === 'CAMPUS_ONLY' && params.viewerUniversityId) {
      where.universityId = params.viewerUniversityId;
    }
    if (params.search?.trim()) {
      const q = params.search.trim();
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
        { skills: { has: q } },
      ];
    }

    const items = await (this.prisma as any).serviceListing.findMany({
      where,
      include: {
        packages: { orderBy: { priceMinor: 'asc' } },
        addons: true,
        requirements: { orderBy: { sortOrder: 'asc' } },
      },
      orderBy: [{ orderCount: 'desc' }, { createdAt: 'desc' }],
      take: 60,
    });

    const [sellerMap, ratingsMap] = await Promise.all([
      this.hydrateUsersMap(items.map((i: any) => String(i.sellerId))),
      this.hydrateRatingsMap(items.map((i: any) => ({ id: String(i.id), sellerId: String(i.sellerId) }))),
    ]);

    return toJsonSafe(
      items.map((item: any) => {
        const ratingStats = ratingsMap.get(String(item.id)) ?? { ratingAvg: 0, reviewCount: 0 };
        return {
          ...item,
          ratingAvg: ratingStats.ratingAvg,
          reviewCount: ratingStats.reviewCount,
          seller: sellerMap.get(item.sellerId) ?? {
            id: item.sellerId,
            fullName: 'Northstar Specialist',
            username: 'specialist',
            avatarUrl: null,
          },
        };
      }),
    );
  }

  async getServiceDetail(serviceId: string) {
    const item = await (this.prisma as any).serviceListing.findUnique({
      where: { id: serviceId },
      include: {
        packages: { orderBy: { priceMinor: 'asc' } },
        addons: true,
        requirements: { orderBy: { sortOrder: 'asc' } },
      },
    });
    if (!item) throw new NotFoundException('Service listing not found.');
    const [sellerMap, ratingsMap] = await Promise.all([
      this.hydrateUsersMap([item.sellerId]),
      this.hydrateRatingsMap([{ id: String(item.id), sellerId: String(item.sellerId) }]),
    ]);
    const ratingStats = ratingsMap.get(String(item.id)) ?? { ratingAvg: 0, reviewCount: 0 };
    return toJsonSafe({
      ...item,
      ratingAvg: ratingStats.ratingAvg,
      reviewCount: ratingStats.reviewCount,
      seller: sellerMap.get(item.sellerId) ?? null,
    });
  }

  async createService(
    sellerId: string,
    universityId: string | null | undefined,
    body: {
      title: string;
      category?: string;
      subcategory?: string;
      visibilityScope?: string;
      description: string;
      skills?: string[];
      thumbnailUrl?: string;
      currency?: string;
      faqs?: Array<{ question: string; answer: string }>;
      packages?: Array<{
        tier: 'BASIC' | 'STANDARD' | 'PREMIUM';
        name: string;
        description: string;
        priceMinor: number;
        deliveryDays: number;
        revisions: number;
        features?: string[];
      }>;
      addons?: Array<{
        title: string;
        description?: string;
        priceMinor: number;
        extraDays?: number;
      }>;
      requirements?: Array<{
        question: string;
        fieldType?: string;
        required?: boolean;
        options?: string[];
      }>;
    },
  ) {
    const title = body.title?.trim();
    const description = body.description?.trim();
    if (!title || title.length < 6) {
      throw new BadRequestException('Service title must be at least 6 characters.');
    }
    if (!description || description.length < 15) {
      throw new BadRequestException('Service description must be at least 15 characters.');
    }

    const packages =
      Array.isArray(body.packages) && body.packages.length > 0
        ? body.packages
        : [
            {
              tier: 'BASIC' as const,
              name: 'Starter',
              description: 'Core deliverable package',
              priceMinor: 99900,
              deliveryDays: 3,
              revisions: 2,
              features: ['Responsive deliverable', 'Source files included'],
            },
          ];

    const minPrice = Math.min(
      ...packages.map((p) => Math.max(10000, Math.round(Number(p.priceMinor) || 99900))),
    );
    const minDays = Math.min(
      ...packages.map((p) => Math.max(1, Math.round(Number(p.deliveryDays) || 3))),
    );

    const created = await (this.prisma as any).serviceListing.create({
      data: {
        sellerId,
        universityId: universityId ?? null,
        title,
        slug: slugify(title),
        category: body.category?.trim() || 'Development',
        subcategory: body.subcategory?.trim() || null,
        visibilityScope:
          body.visibilityScope === 'CAMPUS_ONLY' ? 'CAMPUS_ONLY' : 'GLOBAL',
        description,
        skills: Array.isArray(body.skills)
          ? body.skills.map((s) => s.trim()).filter(Boolean).slice(0, 12)
          : [],
        thumbnailUrl: body.thumbnailUrl?.trim() || null,
        faqsJson: Array.isArray(body.faqs) ? body.faqs.slice(0, 12) : [],
        currency: (body.currency || 'INR').toUpperCase().slice(0, 8),
        startingPriceMinor: BigInt(minPrice),
        deliveryDays: minDays,
        packages: {
          create: packages.map((p) => ({
            tier: p.tier || 'BASIC',
            name: (p.name || p.tier || 'Basic').slice(0, 80),
            description: (p.description || '').slice(0, 400),
            priceMinor: BigInt(Math.max(10000, Math.round(Number(p.priceMinor) || 99900))),
            deliveryDays: Math.max(1, Math.round(Number(p.deliveryDays) || 3)),
            revisions: Math.max(0, Math.round(Number(p.revisions) || 2)),
            features: Array.isArray(p.features)
              ? p.features.map((f) => f.trim()).filter(Boolean).slice(0, 12)
              : [],
          })),
        },
        addons: {
          create: (body.addons || []).slice(0, 10).map((a) => ({
            title: a.title.trim().slice(0, 120),
            description: a.description?.trim().slice(0, 260) || null,
            priceMinor: BigInt(Math.max(5000, Math.round(Number(a.priceMinor) || 50000))),
            extraDays: Math.max(0, Math.round(Number(a.extraDays) || 0)),
          })),
        },
        requirements: {
          create: (body.requirements || []).slice(0, 12).map((r, idx) => ({
            question: r.question.trim().slice(0, 260),
            fieldType: r.fieldType || 'TEXT',
            required: r.required !== false,
            options: Array.isArray(r.options) ? r.options.slice(0, 8) : [],
            sortOrder: idx,
          })),
        },
      },
      include: { packages: true, addons: true, requirements: true },
    });

    return toJsonSafe(created);
  }

  async updateServiceStatus(serviceId: string, sellerId: string, status: string) {
    const existing = await (this.prisma as any).serviceListing.findUnique({
      where: { id: serviceId },
    });
    if (!existing) throw new NotFoundException('Service not found.');
    if (existing.sellerId !== sellerId) {
      throw new ForbiddenException('Only the service owner can update this listing.');
    }
    const allowed = ['ACTIVE', 'PAUSED', 'DRAFT'];
    if (!allowed.includes(status)) {
      throw new BadRequestException('Invalid status.');
    }
    const updated = await (this.prisma as any).serviceListing.update({
      where: { id: serviceId },
      data: { status },
    });
    return toJsonSafe(updated);
  }

  async toggleSaveService(userId: string, serviceId: string, save: boolean) {
    if (save) {
      await (this.prisma as any).savedService.upsert({
        where: { userId_serviceId: { userId, serviceId } },
        update: {},
        create: { userId, serviceId },
      });
    } else {
      await (this.prisma as any).savedService.deleteMany({
        where: { userId, serviceId },
      });
    }
    return { saved: save, serviceId };
  }

  async listSavedServices(userId: string) {
    const rows = await (this.prisma as any).savedService.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    const ids = rows.map((r: any) => String(r.serviceId));
    if (ids.length === 0) return [];
    const services = await (this.prisma as any).serviceListing.findMany({
      where: { id: { in: ids } },
      include: { packages: true, addons: true, requirements: true },
    });
    const [sellerMap, ratingsMap] = await Promise.all([
      this.hydrateUsersMap(services.map((s: any) => String(s.sellerId))),
      this.hydrateRatingsMap(services.map((s: any) => ({ id: String(s.id), sellerId: String(s.sellerId) }))),
    ]);
    return toJsonSafe(
      services.map((s: any) => {
        const ratingStats = ratingsMap.get(String(s.id)) ?? { ratingAvg: 0, reviewCount: 0 };
        return {
          ...s,
          ratingAvg: ratingStats.ratingAvg,
          reviewCount: ratingStats.reviewCount,
          seller: sellerMap.get(s.sellerId) ?? null,
        };
      }),
    );
  }

  /**
   * Orders a Fiverr-style Service Package + Extras and links it directly into
   * the unified Northstar Contract + Milestone Escrow engine + private chat.
   */
  async createServiceOrder(
    buyerId: string,
    serviceId: string,
    body: {
      packageTier?: string;
      addonIds?: string[];
      requirementsResponses?: Record<string, unknown>;
    },
  ) {
    const service = await (this.prisma as any).serviceListing.findUnique({
      where: { id: serviceId },
      include: { packages: true, addons: true, requirements: true },
    });
    if (!service) throw new NotFoundException('Service not found.');
    if (service.sellerId === buyerId) {
      throw new BadRequestException('You cannot order your own service.');
    }

    const tier = (body.packageTier || 'BASIC').toUpperCase();
    const pkg =
      service.packages.find((p: any) => p.tier === tier) || service.packages[0];
    if (!pkg) {
      throw new BadRequestException('No package available for this service.');
    }

    const selectedAddonIds = new Set(body.addonIds || []);
    const selectedAddons = service.addons.filter((a: any) =>
      selectedAddonIds.has(a.id),
    );
    const addonsMinor = selectedAddons.reduce(
      (sum: bigint, a: any) => sum + BigInt(a.priceMinor),
      0n,
    );
    const extraDays = selectedAddons.reduce(
      (sum: number, a: any) => sum + Number(a.extraDays || 0),
      0,
    );
    const totalMinor = BigInt(pkg.priceMinor) + addonsMinor;
    const totalDays = Number(pkg.deliveryDays || 3) + extraDays;

    let chatChannelId: string | null = null;
    if (this.chatService?.startDirectChat) {
      try {
        const dm = await this.chatService.startDirectChat(buyerId, {
          targetUserId: service.sellerId,
        } as any);
        chatChannelId = dm?.id ?? null;
      } catch {
        // Optional chat link
      }
    }

    const hasRequiredReqs = (service.requirements || []).some((r: any) => r.required);
    const providedReqs =
      body.requirementsResponses && Object.keys(body.requirementsResponses).length > 0;
    const initialStatus =
      hasRequiredReqs && !providedReqs ? 'REQUIREMENTS_NEEDED' : 'IN_PROGRESS';
    const dueAt =
      initialStatus === 'IN_PROGRESS'
        ? new Date(Date.now() + totalDays * 86400 * 1000)
        : null;

    const result = await this.prisma.$transaction(async (tx) => {
      const contract = await tx.contract.create({
        data: {
          clientId: buyerId,
          freelancerId: service.sellerId,
          chatChannelId,
          title: `${service.title} (${pkg.tier})`,
          terms: `Service Order (${pkg.name}): ${pkg.description}`,
          contractType: ContractType.FIXED,
          agreedPriceMinor: totalMinor,
          currency: service.currency || 'INR',
          status: ContractStatus.ACTIVE,
          deadline: dueAt,
          milestones: {
            create: [
              {
                title: `${pkg.name} Package Delivery`,
                criteria: pkg.description,
                amountMinor: totalMinor,
                currency: service.currency || 'INR',
                sequenceOrder: 1,
                status: MilestoneStatus.CREATED,
                dueAt,
              },
            ],
          },
        },
        include: { milestones: true },
      });

      const order = await (tx as any).serviceOrder.create({
        data: {
          serviceId: service.id,
          contractId: contract.id,
          buyerId,
          sellerId: service.sellerId,
          packageTier: pkg.tier,
          basePriceMinor: BigInt(pkg.priceMinor),
          addonsJson: selectedAddons.map((a: any) => ({
            id: a.id,
            title: a.title,
            priceMinor: Number(a.priceMinor),
          })),
          totalMinor,
          currency: service.currency || 'INR',
          deliveryDays: totalDays,
          revisionsIncluded: Number(pkg.revisions || 2),
          requirementsJson: body.requirementsResponses ?? null,
          status: initialStatus,
          dueAt,
        },
      });

      await (tx as any).serviceListing.update({
        where: { id: service.id },
        data: { orderCount: { increment: 1 } },
      });

      return { order, contract };
    });

    await this.notify(
      service.sellerId,
      'SERVICE_ORDER',
      'New service order received!',
      `A client ordered "${service.title}" (${pkg.tier}).`,
      '/freelance',
    );

    return toJsonSafe(result);
  }

  async listServiceOrders(userId: string) {
    const orders = await (this.prisma as any).serviceOrder.findMany({
      where: { OR: [{ buyerId: userId }, { sellerId: userId }] },
      include: {
        service: {
          select: {
            id: true,
            title: true,
            category: true,
            thumbnailUrl: true,
            requirements: { orderBy: { sortOrder: 'asc' } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    const userMap = await this.hydrateUsersMap(
      orders.flatMap((o: any) => [String(o.buyerId), String(o.sellerId)]),
    );

    return toJsonSafe(
      orders.map((o: any) => ({
        ...o,
        buyer: userMap.get(o.buyerId) ?? null,
        seller: userMap.get(o.sellerId) ?? null,
      })),
    );
  }

  async submitOrderRequirements(
    orderId: string,
    buyerId: string,
    responses: Record<string, unknown>,
  ) {
    const order = await (this.prisma as any).serviceOrder.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new NotFoundException('Service order not found.');
    if (order.buyerId !== buyerId) {
      throw new ForbiddenException('Only the buyer can submit order requirements.');
    }
    const dueAt = new Date(Date.now() + Number(order.deliveryDays || 3) * 86400 * 1000);
    const updated = await (this.prisma as any).serviceOrder.update({
      where: { id: orderId },
      data: {
        requirementsJson: responses,
        status: 'IN_PROGRESS',
        dueAt,
      },
    });
    await this.notify(
      order.sellerId,
      'ORDER_REQUIREMENTS',
      'Client submitted order requirements',
      'Order is now In Progress and the delivery clock has started.',
      '/freelance',
    );
    return toJsonSafe(updated);
  }

  async deliverServiceOrder(
    orderId: string,
    sellerId: string,
    body: {
      notes: string;
      files?: Array<{
        name: string;
        url: string;
        relativePath?: string;
        mimeType?: string;
        size?: number;
        kind?: string;
        provider?: string;
      }>;
    },
  ) {
    const order = await (this.prisma as any).serviceOrder.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new NotFoundException('Service order not found.');
    if (order.sellerId !== sellerId) {
      throw new ForbiddenException('Only the seller can deliver this order.');
    }
    const updated = await (this.prisma as any).serviceOrder.update({
      where: { id: orderId },
      data: {
        deliveryNotes: body.notes?.trim() || 'Delivered work.',
        deliveryFilesJson: body.files || [],
        status: 'DELIVERED',
        deliveredAt: new Date(),
      },
    });
    await this.notify(
      order.buyerId,
      'ORDER_DELIVERED',
      'Your service order has been delivered',
      'Review the delivery and approve or request revisions.',
      '/freelance',
    );
    return toJsonSafe(updated);
  }

  async reviewServiceOrder(
    orderId: string,
    buyerId: string,
    decision: 'APPROVE' | 'REQUEST_REVISION',
  ) {
    const order = await (this.prisma as any).serviceOrder.findUnique({
      where: { id: orderId },
    });
    if (!order) throw new NotFoundException('Service order not found.');
    if (order.buyerId !== buyerId) {
      throw new ForbiddenException('Only the buyer can review this delivery.');
    }
    const nextStatus = decision === 'APPROVE' ? 'COMPLETED' : 'REVISION_REQUESTED';
    const updated = await (this.prisma as any).serviceOrder.update({
      where: { id: orderId },
      data: {
        status: nextStatus,
        ...(decision === 'APPROVE' ? { completedAt: new Date() } : {}),
      },
    });
    await this.notify(
      order.sellerId,
      decision === 'APPROVE' ? 'ORDER_COMPLETED' : 'ORDER_REVISION',
      decision === 'APPROVE' ? 'Order approved & completed!' : 'Client requested a revision',
      decision === 'APPROVE'
        ? 'The buyer accepted your service delivery.'
        : 'Check the order notes and submit an updated delivery.',
      '/freelance',
    );
    return toJsonSafe(updated);
  }

  // ---------------------------------------------------------------------------
  // Custom Offers (Chat + Workflow)
  // ---------------------------------------------------------------------------
  async createCustomOffer(
    senderId: string,
    body: {
      recipientId: string;
      channelId?: string;
      title: string;
      description: string;
      priceMinor: number;
      currency?: string;
      deliveryDays?: number;
      revisions?: number;
      milestones?: Array<{ title: string; amountMinor: number }>;
    },
  ) {
    const rawRecipient = String(body.recipientId || '').trim();
    if (!rawRecipient) {
      throw new BadRequestException('Select a valid recipient for your custom offer.');
    }
    const cleanHandle = rawRecipient.replace(/^@/, '');
    let recipientUser = await this.prisma.user.findFirst({
      where: {
        OR: [
          { id: rawRecipient },
          { email: { equals: rawRecipient, mode: 'insensitive' } },
          { username: { equals: cleanHandle, mode: 'insensitive' } },
        ],
      },
      select: { id: true, fullName: true, username: true, avatarUrl: true },
    });
    if (!recipientUser) {
      const byName = await this.prisma.user.findMany({
        where: {
          fullName: { equals: rawRecipient, mode: 'insensitive' },
          id: { not: senderId },
        },
        select: { id: true, fullName: true, username: true, avatarUrl: true },
        take: 2,
      });
      if (byName.length === 1) {
        recipientUser = byName[0];
      } else if (byName.length > 1) {
        throw new BadRequestException(
          'Multiple users share that name. Enter their exact email, @username, or User ID.',
        );
      }
    }
    if (!recipientUser) {
      throw new BadRequestException(
        'No registered user found matching that User ID, @username, email, or name.',
      );
    }
    if (recipientUser.id === senderId) {
      throw new BadRequestException('You cannot send a custom offer to yourself.');
    }

    const resolvedRecipientId = recipientUser.id;
    const created = await (this.prisma as any).customOffer.create({
      data: {
        senderId,
        recipientId: resolvedRecipientId,
        channelId: body.channelId || null,
        title: body.title.trim().slice(0, 160),
        description: body.description.trim(),
        priceMinor: BigInt(Math.max(10000, Math.round(Number(body.priceMinor) || 100000))),
        currency: (body.currency || 'INR').toUpperCase().slice(0, 8),
        deliveryDays: Math.max(1, Math.round(Number(body.deliveryDays) || 5)),
        revisions: Math.max(0, Math.round(Number(body.revisions) || 2)),
        milestonesJson: body.milestones || null,
      },
    });

    await this.notify(
      resolvedRecipientId,
      'CUSTOM_OFFER',
      `New Custom Offer: ${body.title.trim()}`,
      `Review and accept to automatically launch an escrow contract.`,
      '/freelance',
    );
    const userMap = await this.hydrateUsersMap([senderId, resolvedRecipientId]);
    return toJsonSafe({
      ...created,
      sender: userMap.get(senderId) ?? null,
      recipient: userMap.get(resolvedRecipientId) ?? recipientUser,
    });
  }

  async listCustomOffers(userId: string) {
    const rows = await (this.prisma as any).customOffer.findMany({
      where: { OR: [{ senderId: userId }, { recipientId: userId }] },
      orderBy: { createdAt: 'desc' },
      take: 40,
    });
    const userMap = await this.hydrateUsersMap(
      rows.flatMap((r: any) => [String(r.senderId), String(r.recipientId)]),
    );
    return toJsonSafe(
      rows.map((r: any) => ({
        ...r,
        sender: userMap.get(r.senderId) ?? null,
        recipient: userMap.get(r.recipientId) ?? null,
      })),
    );
  }

  async respondCustomOffer(
    offerId: string,
    actorId: string,
    decision: 'ACCEPT' | 'DECLINE',
  ) {
    const offer = await (this.prisma as any).customOffer.findUnique({
      where: { id: offerId },
    });
    if (!offer) throw new NotFoundException('Custom offer not found.');
    if (offer.recipientId !== actorId) {
      throw new ForbiddenException('Only the offer recipient can accept or decline.');
    }
    if (offer.status !== 'PENDING') {
      throw new BadRequestException(`Custom offer is already ${offer.status}.`);
    }

    if (decision === 'DECLINE') {
      const declined = await (this.prisma as any).customOffer.update({
        where: { id: offerId },
        data: { status: 'DECLINED' },
      });
      return toJsonSafe({ offer: declined, contract: null });
    }

    const milestonesList =
      Array.isArray(offer.milestonesJson) && offer.milestonesJson.length > 0
        ? offer.milestonesJson
        : [{ title: offer.title, amountMinor: Number(offer.priceMinor) }];

    const result = await this.prisma.$transaction(async (tx) => {
      const contract = await tx.contract.create({
        data: {
          clientId: actorId,
          freelancerId: offer.senderId,
          chatChannelId: offer.channelId || null,
          title: offer.title,
          terms: offer.description,
          contractType: ContractType.MILESTONE,
          agreedPriceMinor: BigInt(offer.priceMinor),
          currency: offer.currency || 'INR',
          status: ContractStatus.ACTIVE,
          deadline: new Date(Date.now() + Number(offer.deliveryDays || 5) * 86400 * 1000),
          milestones: {
            create: milestonesList.map((m: any, idx: number) => ({
              title: String(m.title || `Milestone ${idx + 1}`),
              amountMinor: BigInt(Math.max(10000, Math.round(Number(m.amountMinor) || 10000))),
              currency: offer.currency || 'INR',
              sequenceOrder: idx + 1,
              status: MilestoneStatus.CREATED,
            })),
          },
        },
        include: { milestones: true },
      });

      const updatedOffer = await (tx as any).customOffer.update({
        where: { id: offerId },
        data: { status: 'ACCEPTED', contractId: contract.id },
      });

      return { offer: updatedOffer, contract };
    });

    await this.notify(
      offer.senderId,
      'CUSTOM_OFFER_ACCEPTED',
      `Custom offer accepted: ${offer.title}`,
      'A new escrow contract room has been provisioned.',
      '/freelance',
    );
    return toJsonSafe(result);
  }

  // ---------------------------------------------------------------------------
  // Paid LiveKit Consultations & Recurring Subscriptions (P2)
  // ---------------------------------------------------------------------------
  async listConsultations() {
    const items = await (this.prisma as any).consultationOffering.findMany({
      where: { isActive: true },
      orderBy: { createdAt: 'desc' },
      take: 40,
    });
    const map = await this.hydrateUsersMap(items.map((i: any) => String(i.expertId)));
    return toJsonSafe(
      items.map((i: any) => ({ ...i, expert: map.get(i.expertId) ?? null })),
    );
  }

  async createConsultation(
    expertId: string,
    body: {
      title: string;
      description: string;
      durationMinutes?: number;
      priceMinor: number;
      currency?: string;
      topics?: string[];
      availabilityNote?: string;
    },
  ) {
    const created = await (this.prisma as any).consultationOffering.create({
      data: {
        expertId,
        title: body.title.trim().slice(0, 160),
        description: body.description.trim(),
        durationMinutes: Number(body.durationMinutes) === 60 ? 60 : 30,
        priceMinor: BigInt(Math.max(10000, Math.round(Number(body.priceMinor) || 49900))),
        currency: (body.currency || 'INR').toUpperCase().slice(0, 8),
        topics: (body.topics || []).slice(0, 8),
        availabilityNote: body.availabilityNote?.trim().slice(0, 200) || null,
      },
    });
    return toJsonSafe(created);
  }

  async bookConsultation(
    clientId: string,
    offeringId: string,
    body: { scheduledAt: string; clientNotes?: string },
  ) {
    const offering = await (this.prisma as any).consultationOffering.findUnique({
      where: { id: offeringId },
    });
    if (!offering) throw new NotFoundException('Consultation offering not found.');
    if (offering.expertId === clientId) {
      throw new BadRequestException('You cannot book your own consultation.');
    }
    const when = new Date(body.scheduledAt);
    if (Number.isNaN(when.getTime())) {
      throw new BadRequestException('Provide a valid scheduledAt date/time.');
    }
    const roomName = `consult-${offeringId.slice(0, 8)}-${Date.now().toString(36)}`;
    const booking = await (this.prisma as any).consultationBooking.create({
      data: {
        offeringId,
        expertId: offering.expertId,
        clientId,
        scheduledAt: when,
        durationMinutes: offering.durationMinutes,
        priceMinor: BigInt(offering.priceMinor),
        currency: offering.currency,
        clientNotes: body.clientNotes?.trim() || null,
        livekitRoomName: roomName,
      },
    });
    await this.notify(
      offering.expertId,
      'CONSULTATION_BOOKED',
      `Consultation booked: ${offering.title}`,
      `Scheduled for ${when.toLocaleString()} (LiveKit room ready).`,
      '/freelance',
    );
    return toJsonSafe(booking);
  }

  async listConsultationBookings(userId: string) {
    const rows = await (this.prisma as any).consultationBooking.findMany({
      where: { OR: [{ clientId: userId }, { expertId: userId }] },
      include: { offering: { select: { title: true, durationMinutes: true } } },
      orderBy: { scheduledAt: 'desc' },
      take: 40,
    });
    const map = await this.hydrateUsersMap(
      rows.flatMap((r: any) => [String(r.clientId), String(r.expertId)]),
    );
    return toJsonSafe(
      rows.map((r: any) => ({
        ...r,
        client: map.get(r.clientId) ?? null,
        expert: map.get(r.expertId) ?? null,
      })),
    );
  }

  async listSubscriptions(userId: string) {
    const rows = await (this.prisma as any).subscriptionContract.findMany({
      where: { OR: [{ clientId: userId }, { freelancerId: userId }] },
      orderBy: { createdAt: 'desc' },
      take: 40,
    });
    const map = await this.hydrateUsersMap(
      rows.flatMap((r: any) => [String(r.clientId), String(r.freelancerId)]),
    );
    return toJsonSafe(
      rows.map((r: any) => ({
        ...r,
        client: map.get(r.clientId) ?? null,
        freelancer: map.get(r.freelancerId) ?? null,
      })),
    );
  }

  async createSubscription(
    actorId: string,
    body: {
      freelancerId: string;
      serviceId?: string;
      title: string;
      billingCycle?: 'WEEKLY' | 'MONTHLY';
      priceMinor: number;
      currency?: string;
      deliverables?: string[];
    },
  ) {
    const cycle = body.billingCycle === 'WEEKLY' ? 'WEEKLY' : 'MONTHLY';
    const renewalDays = cycle === 'WEEKLY' ? 7 : 30;
    const created = await (this.prisma as any).subscriptionContract.create({
      data: {
        serviceId: body.serviceId || null,
        clientId: actorId,
        freelancerId: body.freelancerId,
        title: body.title.trim().slice(0, 160),
        billingCycle: cycle,
        priceMinor: BigInt(Math.max(10000, Math.round(Number(body.priceMinor) || 299900))),
        currency: (body.currency || 'INR').toUpperCase().slice(0, 8),
        deliverables: (body.deliverables || []).slice(0, 10),
        nextRenewalAt: new Date(Date.now() + renewalDays * 86400 * 1000),
      },
    });
    await this.notify(
      body.freelancerId,
      'SUBSCRIPTION_STARTED',
      `New ${cycle.toLowerCase()} retainer: ${body.title}`,
      'Recurring service contract is now active.',
      '/freelance',
    );
    return toJsonSafe(created);
  }

  async updateSubscriptionStatus(
    subId: string,
    actorId: string,
    status: 'ACTIVE' | 'PAUSED' | 'CANCELLED',
  ) {
    const sub = await (this.prisma as any).subscriptionContract.findUnique({
      where: { id: subId },
    });
    if (!sub) throw new NotFoundException('Subscription not found.');
    if (sub.clientId !== actorId && sub.freelancerId !== actorId) {
      throw new ForbiddenException('Not authorized to modify this subscription.');
    }
    const updated = await (this.prisma as any).subscriptionContract.update({
      where: { id: subId },
      data: { status },
    });
    return toJsonSafe(updated);
  }
}
