import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ProfilesService } from '../../../src/modules/freelance/services/profiles.service.js';
import { WorkflowGrowthService } from '../../../src/modules/freelance/services/workflow-growth.service.js';
import {
  computeFreelancerCompleteness,
  normalizeProfileSlug,
  sanitizeCertifications,
  sanitizeSafeHttpUrl,
  sanitizeSkillsDetail,
  sanitizeSocialLinks,
} from '../../../src/modules/freelance/utils/profile-sanitizer.js';

describe('Northstar Full Freelancer Profile & Privacy Engine', () => {
  it('sanitizes external URLs and blocks javascript/example placeholder links', () => {
    expect(sanitizeSafeHttpUrl('https://github.com/northstar-dev')).toBe(
      'https://github.com/northstar-dev',
    );
    expect(sanitizeSafeHttpUrl('/api/chat/files/banner.webp')).toBe(
      '/api/chat/files/banner.webp',
    );
    expect(sanitizeSafeHttpUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeSafeHttpUrl('file:///etc/passwd')).toBeNull();
    expect(sanitizeSafeHttpUrl('https://drive.google.com/example-service-delivery')).toBeNull();
    expect(sanitizeSafeHttpUrl('https://example.com/demo')).toBeNull();
    expect(normalizeProfileSlug('  Ada Lovelace!!  ')).toBe('ada-lovelace');
  });

  it('normalizes structured skills, certifications, 24+ social platforms, and completeness score', () => {
    const skills = sanitizeSkillsDetail([
      {
        name: 'Flutter',
        category: 'Mobile Development',
        proficiency: 'EXPERT',
        yearsUsed: 4,
        lastUsedYear: 2026,
        featured: true,
        evidenceUrl: 'https://github.com/ada/flutter-kit',
      },
      { name: 'flutter', category: 'Duplicate', proficiency: 'BEGINNER' },
    ]);
    expect(skills).toHaveLength(1);
    expect(skills[0].proficiency).toBe('EXPERT');

    const links = sanitizeSocialLinks([
      { platform: 'GitHub', label: 'GitHub', url: 'https://github.com/ada', sortOrder: 2 },
      { platform: 'Behance', label: 'Behance', url: 'https://behance.net/ada', sortOrder: 1 },
      { platform: 'X', label: 'Bad', url: 'javascript:void(0)', sortOrder: 0 },
    ]);
    expect(links.map((l) => l.platform)).toEqual(['behance', 'github']);

    const certs = sanitizeCertifications([
      {
        title: 'AWS Certified Developer',
        issuer: 'Amazon Web Services',
        credentialUrl: 'https://aws.amazon.com/verify/123',
        skills: ['AWS', 'Serverless'],
        achievementType: 'CERTIFICATION',
      },
    ]);
    expect(certs).toHaveLength(1);

    const score = computeFreelancerCompleteness({
      avatarUrl: 'https://cdn.example-cdn.dev/a.png',
      bannerPreset: 'midnight-lime',
      headline: 'Principal Flutter & Full-Stack Architect',
      bio: 'Architecting responsive multi-platform products across mobile, desktop, and web.',
      skillsCount: 5,
      portfolioCount: 2,
      experienceCount: 1,
      educationCount: 1,
      certificationsCount: 1,
      socialLinksCount: 3,
      hourlyRateMinor: 250000,
      servicesCount: 1,
      isPublished: true,
    });
    expect(score.score).toBe(100);
  });

  it('enforces PUBLIC / CAMPUS_ONLY / PRIVATE gates and scrubs PII on public portfolio lookups', async () => {
    const mockPrisma: any = {
      freelancerProfile: {
        findFirst: vi.fn(),
        findUnique: vi.fn(),
      },
      portfolioProject: {
        findMany: vi.fn().mockResolvedValue([
          { id: 'proj-1', title: 'Escrow Studio', isPinned: true, isVisible: true },
        ]),
      },
      serviceListing: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      contract: {
        findMany: vi.fn().mockResolvedValue([{ id: 'c1', clientId: 'cli-1', status: 'COMPLETED' }]),
      },
      serviceOrder: {
        findMany: vi.fn().mockResolvedValue([]),
      },
    };
    const service = new ProfilesService(mockPrisma);

    const campusProfile = {
      id: 'fp-1',
      userId: 'u-free',
      profileSlug: 'alan-dev',
      headline: 'Full-Stack Architect',
      profileVisibility: 'CAMPUS_ONLY',
      isPublished: true,
      showLocation: false,
      showSocialLinks: true,
      allowResumeDownload: false,
      showUniversityBadge: true,
      location: 'Mumbai, India',
      resumeUrl: 'https://cdn.example-cdn.dev/cv.pdf',
      socialLinksJson: [
        { id: 's1', platform: 'github', label: 'GitHub', url: 'https://github.com/alan', visible: true },
        { id: 's2', platform: 'discord', label: 'Hidden', url: 'https://discord.com/users/1', visible: false },
      ],
      kycStatus: 'VERIFIED',
      completedJobs: 3,
      averageRating: 4.9,
      user: {
        id: 'u-free',
        fullName: 'Alan Soul',
        username: 'alan',
        avatarUrl: 'https://cdn.example-cdn.dev/avatar.png',
        isEmailVerified: true,
        universityId: 'uni-1',
        university: { id: 'uni-1', name: 'IIT Bombay', shortCode: 'IITB' },
        receivedReviews: [{ id: 'rev-1', rating: 5, comment: 'Excellent delivery' }],
      },
    };

    mockPrisma.freelancerProfile.findFirst.mockResolvedValueOnce(campusProfile);
    await expect(service.getPublicTalentByUserId('alan-dev', null)).rejects.toThrow(
      ForbiddenException,
    );

    mockPrisma.freelancerProfile.findFirst.mockResolvedValueOnce({
      ...campusProfile,
      profileVisibility: 'PRIVATE',
    });
    await expect(
      service.getPublicTalentByUserId('alan-dev', { sub: 'u-other', universityId: 'uni-1' }),
    ).rejects.toThrow(NotFoundException);

    mockPrisma.freelancerProfile.findFirst.mockResolvedValueOnce(campusProfile);
    const sameCampus = (await service.getPublicTalentByUserId('alan-dev', {
      sub: 'u-client',
      universityId: 'uni-1',
    })) as Record<string, any>;

    expect(sameCampus.location).toBeNull();
    expect(sameCampus.resumeUrl).toBeNull();
    expect(sameCampus.socialLinksJson).toHaveLength(1);
    expect(sameCampus.stats.totalReviews).toBe(1);
    expect(sameCampus.verifiedCredentials.universityVerified).toBe(true);
    expect(sameCampus.user.email).toBeUndefined();
    expect(sameCampus.user.role).toBeUndefined();
  });

  it('prevents non-owners from editing portfolio projects and supports reordering owned projects', async () => {
    const prismaMock: any = {
      portfolioProject: {
        findUnique: vi.fn().mockResolvedValue({ id: 'p-1', userId: 'u-owner' }),
        update: vi.fn().mockResolvedValue({ id: 'p-1', title: 'Updated' }),
        findMany: vi.fn().mockResolvedValue([{ id: 'p-2' }, { id: 'p-1' }]),
      },
    };
    const svc = new WorkflowGrowthService(prismaMock);

    await expect(
      svc.updatePortfolioProject('p-1', 'u-attacker', { title: 'Hijack' }),
    ).rejects.toThrow(ForbiddenException);

    const updated = await svc.updatePortfolioProject('p-1', 'u-owner', { title: 'Updated' });
    expect((updated as any).title).toBe('Updated');

    await svc.reorderPortfolioProjects('u-owner', ['p-2', 'p-1', 'p-stranger']);
    expect(prismaMock.portfolioProject.update).toHaveBeenCalledWith({
      where: { id: 'p-2' },
      data: { sortOrder: 0 },
    });
  });
});
