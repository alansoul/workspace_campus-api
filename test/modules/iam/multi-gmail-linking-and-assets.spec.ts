import { BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../../src/modules/iam/services/auth.service.js';
import { AcademicSyncProfileService } from '../../../src/modules/university/services/academic-sync-profile.service.js';

describe('Multi-Gmail University Email Linking & Resilient Asset Uploads', () => {
  it('uploads student images via CloudStorageService without failing when StoredChatFile DB throws', async () => {
    const prismaMock = {
      storedChatFile: {
        upsert: vi
          .fn()
          .mockRejectedValue(new Error('PrismaClientUnknownRequestError: bytea write failed')),
      },
    };
    const cloudStorageMock = {
      uploadBuffer: vi.fn().mockResolvedValue({
        provider: 'cloudinary',
        url: 'https://res.cloudinary.com/demo/image/upload/v1/northstar/banner.png',
      }),
    };

    const service = new AcademicSyncProfileService(
      prismaMock as any,
      cloudStorageMock as any,
    );

    const pngBase64 = Buffer.from('fake-png-header-bytes').toString('base64');
    const result = await service.uploadUniversityAsset('user-rohan-1', {
      fileName: 'banner.png',
      mimeType: 'image/png',
      kind: 'student_banner',
      base64Data: `data:image/png;base64,${pngBase64}`,
    });

    expect(cloudStorageMock.uploadBuffer).toHaveBeenCalledTimes(1);
    expect(result.fileUrl).toBe(
      'https://res.cloudinary.com/demo/image/upload/v1/northstar/banner.png',
    );
    expect(prismaMock.storedChatFile.upsert).not.toHaveBeenCalled();
  });

  it('uploads PDFs to CloudStorage first without bloating PostgreSQL, and falls back to disk if DB throws', async () => {
    const prismaMock = {
      storedChatFile: {
        upsert: vi
          .fn()
          .mockRejectedValue(new Error('PrismaClientUnknownRequestError')),
      },
    };
    const cloudStorageMock = {
      uploadBuffer: vi
        .fn()
        .mockResolvedValueOnce({
          provider: 'cloudinary',
          url: 'https://res.cloudinary.com/demo/raw/upload/v1/northstar/resume.pdf',
        })
        .mockResolvedValueOnce(null),
    };

    const service = new AcademicSyncProfileService(
      prismaMock as any,
      cloudStorageMock as any,
    );

    const pdfBase64 = Buffer.from('%PDF-1.4\nhello world').toString('base64');
    const cloudResult = await service.uploadUniversityAsset('user-rohan-1', {
      fileName: 'resume.pdf',
      mimeType: 'application/pdf',
      kind: 'student_resume',
      base64Data: pdfBase64,
    });

    expect(cloudStorageMock.uploadBuffer).toHaveBeenCalledTimes(1);
    expect(prismaMock.storedChatFile.upsert).not.toHaveBeenCalled();
    expect(cloudResult.fileUrl).toContain('/api/chat/proxy-file?url=');

    const fallbackResult = await service.uploadUniversityAsset('user-rohan-1', {
      fileName: 'resume2.pdf',
      mimeType: 'application/pdf',
      kind: 'student_resume',
      base64Data: pdfBase64,
    });

    expect(prismaMock.storedChatFile.upsert).toHaveBeenCalledTimes(1);
    expect(fallbackResult.fileUrl).toContain('/api/chat/files/');
  });

  it('allows the rightful owner to link a second Gmail via campus inbox OTP and blocks invalid OTPs', async () => {
    const linkedUpserts: Array<{ userId: string; email: string }> = [];
    const updatedUsers: Array<{ where: any; data: any }> = [];

    const existingCampusOwner = {
      id: 'user-primary',
      email: 'rohan.primary@gmail.com',
      username: 'rohan_primary',
      fullName: 'Rohan Singh Bhandari',
      avatarUrl: 'https://cdn.example.com/rohan.jpg',
      role: 'STUDENT',
      status: 'ACTIVE',
      universityId: 'uni-iiitnr',
      institutionalEmail: 'rohan26100@iiitnr.edu.in',
      university: { id: 'uni-iiitnr', name: 'IIIT Naya Raipur', shortCode: 'IIITNR' },
    };

    const secondGmailStub = {
      id: 'user-second-gmail',
      email: 'rohan.backup@gmail.com',
      username: 'rohan_backup',
      fullName: 'Rohan',
      avatarUrl: null,
      role: 'STUDENT',
      status: 'ACTIVE',
      universityId: null,
      institutionalEmail: null,
      university: null,
    };

    const txMock = {
      userLinkedEmail: {
        findMany: vi.fn().mockResolvedValue([]),
        upsert: vi.fn().mockImplementation(async ({ create }: any) => {
          linkedUpserts.push({ userId: create.userId, email: create.email });
          return create;
        }),
      },
      user: {
        update: vi.fn().mockImplementation(async ({ where, data }: any) => {
          updatedUsers.push({ where, data });
          if (where.id === 'user-primary') {
            return { ...existingCampusOwner, ...data };
          }
          return { ...secondGmailStub, ...data };
        }),
      },
      session: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      studentProfile: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
    };

    const prismaMock = {
      universityDomain: {
        findFirst: vi.fn().mockResolvedValue({
          domain: 'iiitnr.edu.in',
          university: { id: 'uni-iiitnr', name: 'IIIT Naya Raipur', shortCode: 'IIITNR' },
        }),
      },
      user: {
        findUnique: vi.fn().mockImplementation(async ({ where }: any) => {
          if (where?.id === 'user-second-gmail') return secondGmailStub;
          if (where?.id === 'user-primary') return existingCampusOwner;
          return null;
        }),
        findFirst: vi.fn().mockImplementation(async ({ where }: any) => {
          if (where?.OR?.some((c: any) => c.institutionalEmail === 'rohan26100@iiitnr.edu.in')) {
            return where?.NOT?.id === 'user-second-gmail' ? existingCampusOwner : null;
          }
          return null;
        }),
      },
      $transaction: vi.fn().mockImplementation(async (fn: any) => fn(txMock)),
    };

    const otpServiceMock = {
      generateAndSaveOtp: vi.fn().mockResolvedValue('654321'),
      verifyOtp: vi.fn().mockImplementation(async (_email: string, otp: string) => otp === '654321'),
    };

    const authService = new AuthService(
      prismaMock as any,
      {} as any,
      otpServiceMock as any,
      new JwtService({ secret: 'test-secret' }),
    );

    // 1. Sends OTP strictly to the campus email even though another Gmail already registered it
    const reqRes = await authService.requestLinkCampus(
      'user-second-gmail',
      'rohan26100@iiitnr.edu.in',
    );
    expect(otpServiceMock.generateAndSaveOtp).toHaveBeenCalledWith(
      'rohan26100@iiitnr.edu.in',
      'LINK_CAMPUS',
    );
    expect(reqRes.existingCampusAccountFound).toBe(true);

    // 2. Another user guessing wrong OTP is blocked cleanly
    await expect(
      authService.verifyLinkCampus(
        'user-second-gmail',
        'rohan26100@iiitnr.edu.in',
        '000000',
      ),
    ).rejects.toThrow(BadRequestException);

    // 3. Real owner entering the campus OTP unifies both Gmails onto the canonical account
    const verifyRes = await authService.verifyLinkCampus(
      'user-second-gmail',
      'rohan26100@iiitnr.edu.in',
      '654321',
    );

    expect(verifyRes.mergedAccount).toBe(true);
    expect(verifyRes.user.id).toBe('user-primary');
    expect(verifyRes.user.institutionalEmail).toBe('rohan26100@iiitnr.edu.in');
    expect(linkedUpserts).toEqual(
      expect.arrayContaining([
        { userId: 'user-primary', email: 'rohan.primary@gmail.com' },
        { userId: 'user-primary', email: 'rohan.backup@gmail.com' },
        { userId: 'user-primary', email: 'rohan26100@iiitnr.edu.in' },
      ]),
    );
    expect(
      updatedUsers.some(
        (u) => u.where.id === 'user-second-gmail' && u.data.status === 'DEACTIVATED',
      ),
    ).toBe(true);
  });

  it('resolves secondary linked Gmail during Google OAuth instead of creating duplicate user', async () => {
    const unifiedUser = {
      id: 'user-primary',
      email: 'rohan.primary@gmail.com',
      fullName: 'Rohan Singh Bhandari',
      avatarUrl: null,
      role: 'STUDENT',
      status: 'ACTIVE',
      universityId: 'uni-iiitnr',
      institutionalEmail: 'rohan26100@iiitnr.edu.in',
      university: { id: 'uni-iiitnr', name: 'IIIT Naya Raipur', shortCode: 'IIITNR' },
    };

    const prismaMock = {
      universityDomain: { findFirst: vi.fn() },
      user: {
        findFirst: vi.fn().mockResolvedValue(unifiedUser),
        create: vi.fn(),
      },
    };

    const authService = new AuthService(
      prismaMock as any,
      {} as any,
      {} as any,
      new JwtService({ secret: 'test-secret' }),
    );

    const loginRes = await authService.handleGoogleOAuthLogin({
      email: 'rohan.backup@gmail.com',
      fullName: 'Rohan Backup',
    });

    expect(prismaMock.user.create).not.toHaveBeenCalled();
    expect(loginRes.user.id).toBe('user-primary');
    expect(loginRes.user.institutionalEmail).toBe('rohan26100@iiitnr.edu.in');
    expect(loginRes.user.email).toBe('rohan.backup@gmail.com');
  });
});
