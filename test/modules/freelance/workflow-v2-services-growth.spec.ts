import { describe, it, expect, vi } from 'vitest';
import { ServicesMarketplaceService } from '../../../src/modules/freelance/services/services-marketplace.service.js';
import { WorkflowGrowthService } from '../../../src/modules/freelance/services/workflow-growth.service.js';
import {
  classifyAttachmentKind,
  isAllowedFreelanceUpload,
} from '../../../src/modules/freelance/controllers/workflow-growth.controller.js';
import { CloudStorageService } from '../../../src/common/storage/cloud-storage.service.js';

describe('Northstar Workflow V2 — Services Marketplace, Orders, Change Orders, Reputation & AI', () => {
  it('orders a Fiverr-style service package + extras into the unified Contract + Milestone engine', async () => {
    const createdContract = { id: 'ctr-svc-1', milestones: [{ id: 'ms-1' }] };
    const createdOrder = {
      id: 'ord-1',
      serviceId: 'svc-1',
      contractId: 'ctr-svc-1',
      status: 'REQUIREMENTS_NEEDED',
      totalMinor: 700000n,
    };

    const prismaMock: any = {
      serviceListing: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'svc-1',
          sellerId: 'seller-1',
          title: 'I will build a React SaaS website',
          currency: 'INR',
          packages: [
            {
              id: 'pkg-std',
              tier: 'STANDARD',
              name: 'Standard',
              description: '5-page responsive site',
              priceMinor: 500000n,
              deliveryDays: 5,
              revisions: 3,
            },
          ],
          addons: [
            { id: 'add-1', title: 'Backend Integration', priceMinor: 200000n, extraDays: 2 },
          ],
          requirements: [{ id: 'req-1', question: 'Share brand logo', required: true }],
        }),
      },
      freelanceNotification: { create: vi.fn().mockResolvedValue({}) },
      $transaction: vi.fn().mockImplementation(async (cb: any) =>
        cb({
          contract: { create: vi.fn().mockResolvedValue(createdContract) },
          serviceOrder: { create: vi.fn().mockResolvedValue(createdOrder) },
          serviceListing: { update: vi.fn().mockResolvedValue({}) },
        }),
      ),
    };

    const svc = new ServicesMarketplaceService(prismaMock);
    const res = await svc.createServiceOrder('buyer-1', 'svc-1', {
      packageTier: 'STANDARD',
      addonIds: ['add-1'],
    });

    expect(res.contract.id).toBe('ctr-svc-1');
    expect(res.order.status).toBe('REQUIREMENTS_NEEDED');
    expect(res.order.totalMinor).toBe(700000);
  });

  it('auto-adds a milestone when both client and freelancer approve a Change Order', async () => {
    const milestoneCreate = vi.fn().mockResolvedValue({ id: 'ms-co-1' });
    const contractUpdate = vi.fn().mockResolvedValue({});
    const changeOrderUpdate = vi.fn().mockResolvedValue({
      id: 'co-1',
      status: 'APPROVED',
      createdMilestoneId: 'ms-co-1',
    });

    const prismaMock: any = {
      changeOrder: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'co-1',
          contractId: 'ctr-1',
          title: 'Add 5 extra pages',
          requestedScope: '5 extra marketing pages',
          additionalPriceMinor: 250000n,
          clientApproved: true,
          freelancerApproved: false,
          status: 'PENDING',
        }),
      },
      contract: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'ctr-1',
          clientId: 'client-1',
          freelancerId: 'fl-1',
          currency: 'INR',
          agreedPriceMinor: 500000n,
          milestones: [{ id: 'ms-1' }],
        }),
      },
      $transaction: vi.fn().mockImplementation(async (cb: any) =>
        cb({
          milestone: { create: milestoneCreate },
          contract: { update: contractUpdate },
          changeOrder: { update: changeOrderUpdate },
        }),
      ),
    };

    const growth = new WorkflowGrowthService(prismaMock);
    const res = await growth.respondChangeOrder('co-1', 'fl-1', 'APPROVE');

    expect(milestoneCreate).toHaveBeenCalledTimes(1);
    expect(contractUpdate).toHaveBeenCalledTimes(1);
    expect(res.status).toBe('APPROVED');
    expect(res.createdMilestoneId).toBe('ms-co-1');
  });

  it('computes transparent Northstar Reputation levels and generates Workflow AI drafts', async () => {
    const prismaMock: any = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'fl-1',
          fullName: 'Alan Soul',
          avatarUrl: null,
          universityId: 'uni-1',
          university: { name: 'IIIT Naya Raipur', shortCode: 'IIITNR' },
          isEmailVerified: true,
        }),
      },
      freelancerProfile: {
        findUnique: vi.fn().mockResolvedValue({
          completedJobs: 6,
          averageRating: 4.8,
          kycStatus: 'VERIFIED',
        }),
      },
      contract: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'c1', clientId: 'cl-1', status: 'COMPLETED' },
          { id: 'c2', clientId: 'cl-1', status: 'COMPLETED' },
        ]),
      },
      review: {
        findMany: vi.fn().mockResolvedValue([{ rating: 5 }, { rating: 5 }]),
      },
      portfolioProject: { count: vi.fn().mockResolvedValue(3) },
      serviceListing: { count: vi.fn().mockResolvedValue(2) },
    };

    const growth = new WorkflowGrowthService(prismaMock);
    const rep = await growth.getReputationSummary('fl-1');
    expect(rep.level).toBe('EXPERT');
    expect(rep.badges.some((b: any) => b.id === 'VERIFIED_UNIVERSITY')).toBe(true);
    expect(rep.badges.some((b: any) => b.id === 'IDENTITY_VERIFIED')).toBe(true);

    const ai = await growth.generateWorkflowAiAssist({
      mode: 'SERVICE_COPY',
      prompt: 'build a modern Next.js portfolio website',
      budgetRupees: 3000,
    });
    expect(ai.output).toContain('Basic');
    expect(ai.output).toContain('Standard');
    expect(ai.output).toContain('Premium');
  });

  it('hydrates real verified service review counts instead of faking 5.0 on zero-review services', async () => {
    const prismaMock: any = {
      serviceListing: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'svc-new',
            sellerId: 'seller-new',
            title: 'Brand New Video Editing Gig',
            category: 'Video Editing',
            status: 'ACTIVE',
            ratingAvg: 5.0,
            packages: [],
            addons: [],
            requirements: [],
          },
          {
            id: 'svc-rated',
            sellerId: 'seller-rated',
            title: 'Battle-Tested React SaaS Setup',
            category: 'Software & Web Development',
            status: 'ACTIVE',
            ratingAvg: 5.0,
            packages: [],
            addons: [],
            requirements: [],
          },
        ]),
      },
      user: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'seller-new', fullName: 'New Seller', username: 'newseller', avatarUrl: null },
          { id: 'seller-rated', fullName: 'Pro Seller', username: 'proseller', avatarUrl: null },
        ]),
      },
      serviceOrder: {
        findMany: vi.fn().mockResolvedValue([{ serviceId: 'svc-rated', contractId: 'ctr-r-1' }]),
      },
      review: {
        findMany: vi.fn().mockResolvedValue([
          { contractId: 'ctr-r-1', targetUserId: 'seller-rated', rating: 4 },
          { contractId: 'ctr-r-2', targetUserId: 'seller-rated', rating: 5 },
        ]),
      },
    };

    const svc = new ServicesMarketplaceService(prismaMock);
    const list = (await svc.listServices({})) as Array<Record<string, unknown>>;

    const brandNew = list.find((item) => item.id === 'svc-new');
    const rated = list.find((item) => item.id === 'svc-rated');
    expect(brandNew?.ratingAvg).toBe(0);
    expect(brandNew?.reviewCount).toBe(0);
    expect(rated?.ratingAvg).toBe(4);
    expect(rated?.reviewCount).toBe(1);
  });

  it('resolves custom offer recipients by @username/email/name and rejects unknown recipients', async () => {
    const customOfferCreate = vi.fn().mockImplementation(async ({ data }: any) => ({
      id: 'offer-1',
      status: 'PENDING',
      ...data,
    }));
    const prismaMock: any = {
      user: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce({
            id: 'client-uuid-99',
            fullName: 'Rohan Bhandari',
            username: 'rohanb',
            avatarUrl: null,
          })
          .mockResolvedValueOnce(null),
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            {
              id: 'seller-1',
              fullName: 'Alan Soul',
              username: 'alansoul',
              avatarUrl: null,
            },
            {
              id: 'client-uuid-99',
              fullName: 'Rohan Bhandari',
              username: 'rohanb',
              avatarUrl: null,
            },
          ])
          .mockResolvedValueOnce([]), // unknown name lookup
      },
      customOffer: { create: customOfferCreate },
      freelanceNotification: { create: vi.fn().mockResolvedValue({}) },
    };

    const svc = new ServicesMarketplaceService(prismaMock);
    const created = (await svc.createCustomOffer('seller-1', {
      recipientId: '@rohanb',
      title: '2-Week Social Media Reel Bundle (4 Videos)',
      description: 'Four 45-second edited reels with hooks, captions & thumbnails.',
      priceMinor: 350000,
    })) as Record<string, any>;

    expect(created.recipientId).toBe('client-uuid-99');
    expect(customOfferCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ recipientId: 'client-uuid-99' }),
      }),
    );

    await expect(
      svc.createCustomOffer('seller-1', {
        recipientId: 'nonexistent-user',
        title: 'Custom Reel Package',
        description: 'Should fail cleanly when user does not exist.',
        priceMinor: 250000,
      }),
    ).rejects.toThrow('No registered user found');
  });

  it('allows daily media, audio, PDF, archive, and creative files while blocking executables', () => {
    expect(isAllowedFreelanceUpload('voiceover-final.mp3')).toBe(true);
    expect(isAllowedFreelanceUpload('podcast-master.wav')).toBe(true);
    expect(isAllowedFreelanceUpload('client-brief.pdf')).toBe(true);
    expect(isAllowedFreelanceUpload('promo-reel.mov')).toBe(true);
    expect(isAllowedFreelanceUpload('project-assets.7z')).toBe(true);
    expect(isAllowedFreelanceUpload('brand-kit.psd')).toBe(true);
    expect(isAllowedFreelanceUpload('captions.srt')).toBe(true);
    expect(isAllowedFreelanceUpload('report.docx')).toBe(true);

    expect(isAllowedFreelanceUpload('malware.exe')).toBe(false);
    expect(isAllowedFreelanceUpload('payload.bat')).toBe(false);
    expect(isAllowedFreelanceUpload('script.ps1')).toBe(false);

    expect(classifyAttachmentKind('voiceover-final.mp3', 'audio/mpeg')).toBe('audio');
    expect(classifyAttachmentKind('client-brief.pdf', 'application/pdf')).toBe('pdf');
    expect(classifyAttachmentKind('promo-reel.mov', 'video/quicktime')).toBe('video');
    expect(classifyAttachmentKind('project-assets.zip', 'application/zip')).toBe('archive');
    expect(classifyAttachmentKind('hero.webp', 'image/webp')).toBe('image');

    const storage = new CloudStorageService() as unknown as {
      resolveCloudinaryResourceType: (name: string, mime: string) => string;
    };
    expect(storage.resolveCloudinaryResourceType('brief.pdf', 'application/pdf')).toBe('raw');
    expect(storage.resolveCloudinaryResourceType('bundle.zip', 'application/zip')).toBe('raw');
    expect(storage.resolveCloudinaryResourceType('audio.mp3', 'audio/mpeg')).toBe('video');
    expect(storage.resolveCloudinaryResourceType('shot.png', 'image/png')).toBe('image');
  });
});
