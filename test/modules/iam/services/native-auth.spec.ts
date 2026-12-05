import { describe, it, expect, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as crypto from 'crypto';
import { AuthService } from '../../../../src/modules/iam/services/auth.service.js';
import { isAllowedNativeRedirectUri } from '../../../../src/modules/iam/guards/google-auth.guard.js';

describe('Native Auth Challenge & Account Resolution', () => {
  it('validates only safe loopback and app-scheme Google OAuth callbacks', () => {
    expect(isAllowedNativeRedirectUri('http://127.0.0.1:54321/callback')).toBe(
      true,
    );
    expect(isAllowedNativeRedirectUri('http://localhost:43210/callback')).toBe(
      true,
    );
    expect(isAllowedNativeRedirectUri('northstar://auth/callback')).toBe(true);
    expect(isAllowedNativeRedirectUri('https://evil.example.com/callback')).toBe(
      false,
    );
    expect(isAllowedNativeRedirectUri('http://127.0.0.1:54321/other')).toBe(
      false,
    );
  });

  it('issues and verifies single-use native OTP challenge tokens', async () => {
    const jwtService = new JwtService({ secret: 'test-jwt-secret' });
    const used = new Set<string>();
    const otpServiceMock = {
      consumeNativeChallenge: vi.fn(async (jti: string) => {
        if (used.has(jti)) return false;
        used.add(jti);
        return true;
      }),
    };

    const service = new AuthService(
      {} as any,
      {} as any,
      otpServiceMock as any,
      jwtService,
    );

    const challenge = await service.issueNativeOtpChallenge('10.0.0.1');
    expect(challenge.difficulty).toBe(3);

    let counter = 0;
    while (true) {
      const digest = crypto
        .createHash('sha256')
        .update(`${challenge.nonce}:${counter}`)
        .digest('hex');
      if (digest.startsWith('000')) break;
      counter += 1;
    }

    await expect(
      service.verifyNativeOtpChallenge(
        challenge.challengeToken,
        String(counter),
        '10.0.0.1',
      ),
    ).resolves.toBeUndefined();

    // Replay with the same challenge token must be rejected
    await expect(
      service.verifyNativeOtpChallenge(
        challenge.challengeToken,
        String(counter),
        '10.0.0.1',
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('returns safe account existence and university admin flags on resolveDomain', async () => {
    const prismaMock = {
      universityDomain: {
        findFirst: vi.fn().mockResolvedValue({
          domain: 'iiitnr.edu.in',
          university: {
            id: 'uni-1',
            name: 'IIIT Naya Raipur',
            shortCode: 'IIITNR',
          },
        }),
      },
      user: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'u-1',
          email: 'admin@iiitnr.edu.in',
          role: 'ADMIN',
          status: 'ACTIVE',
          password: { passwordHash: 'hashed' },
          university: { id: 'uni-1', name: 'IIIT Naya Raipur' },
        }),
      },
    };

    const service = new AuthService(
      prismaMock as any,
      {} as any,
      {} as any,
      new JwtService({ secret: 'test' }),
    );

    const res = await service.resolveDomain('admin@iiitnr.edu.in');
    expect(res).toMatchObject({
      allowed: true,
      isUniversity: true,
      universityName: 'IIIT Naya Raipur',
      accountExists: true,
      hasPassword: true,
      isUniversityAdmin: true,
      accountRole: 'ADMIN',
    });
  });

  it('uses minimal column select on resolveDomain and requestLinkCampus without fetching unreferenced user columns', async () => {
    const prismaMock = {
      universityDomain: {
        findFirst: vi.fn().mockResolvedValue({
          domain: 'iiitnr.edu.in',
          university: {
            id: 'uni-1',
            name: 'IIIT Naya Raipur',
            shortCode: 'IIITNR',
          },
        }),
      },
      user: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(null) // getSafeAccountFlags in resolveDomain
          .mockResolvedValueOnce(null), // conflict check in requestLinkCampus
        findUnique: vi.fn().mockResolvedValue({
          id: 'u-gmail',
          universityId: null,
          institutionalEmail: null,
        }),
      },
    };
    const otpServiceMock = {
      generateAndSaveOtp: vi.fn().mockResolvedValue('123456'),
    };

    const service = new AuthService(
      prismaMock as any,
      {} as any,
      otpServiceMock as any,
      new JwtService({ secret: 'test' }),
    );

    const res = await service.requestLinkCampus(
      'u-gmail',
      'rohan25100@iiitnr.edu.in',
    );
    expect(res).toEqual({
      message: 'Verification code sent to rohan25100@iiitnr.edu.in',
      universityName: 'IIIT Naya Raipur',
    });

    const resolveDomainUserQuery = prismaMock.user.findFirst.mock.calls[0]?.[0];
    expect(resolveDomainUserQuery?.select).toEqual({
      id: true,
      role: true,
      password: { select: { id: true } },
    });

    const meQuery = prismaMock.user.findUnique.mock.calls[0]?.[0];
    expect(meQuery?.select).toEqual({
      id: true,
      universityId: true,
      institutionalEmail: true,
    });

    const conflictQuery = prismaMock.user.findFirst.mock.calls[1]?.[0];
    expect(conflictQuery?.select).toEqual({ id: true });
  });

  it('includes consistent name and workspace fields in login response payload', async () => {
    const prismaMock = {
      user: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'u-1',
          email: 'alan@gmail.com',
          username: 'alan',
          fullName: 'Alan Scholar',
          branch: null,
          role: 'STUDENT',
          status: 'ACTIVE',
          isEmailVerified: true,
          universityId: null,
          institutionalEmail: null,
          activeWorkspaceMode: 'FREELANCER',
          activeOrganizationId: null,
          isClientEnabled: true,
          isFreelancerEnabled: true,
          isTwoFactorEnabled: false,
          university: null,
          password: { userId: 'u-1', passwordHash: 'hashed' },
        }),
      },
    };
    const passwordServiceMock = {
      verify: vi.fn().mockResolvedValue(true),
    };

    const service = new AuthService(
      prismaMock as any,
      passwordServiceMock as any,
      {} as any,
      new JwtService({ secret: 'test' }),
    );

    const result = await service.login({
      email: 'alan@gmail.com',
      password: 'Password123!',
    });

    expect(result.user).toMatchObject({
      id: 'u-1',
      email: 'alan@gmail.com',
      fullName: 'Alan Scholar',
      name: 'Alan Scholar',
      activeWorkspaceMode: 'FREELANCER',
      isClientEnabled: true,
      isFreelancerEnabled: true,
    });
  });

  it('issues 24h access tokens bound to session sid and coalesces concurrent refresh calls within 15s grace window', async () => {
    const jwtService = new JwtService({ secret: 'test-grace-secret' });
    const rawRefresh = 'rt_concurrent_raw_token_01';
    const incomingHash = crypto.createHash('sha256').update(rawRefresh).digest('hex');

    let updateCalls = 0;
    let createCalls = 0;
    const prismaMock = {
      session: {
        findUnique: vi.fn(async ({ where }: any) => {
          if (where.refreshTokenHash !== incomingHash) return null;
          return {
            id: 'sess-1',
            userId: 'u-1',
            isRevoked: false,
            expiresAt: new Date(Date.now() + 86400_000),
            user: {
              id: 'u-1',
              email: 'alan@gmail.com',
              role: 'STUDENT',
              universityId: null,
              fullName: 'Alan Scholar',
            },
          };
        }),
        update: vi.fn(async () => {
          updateCalls += 1;
          return { id: 'sess-1', isRevoked: true };
        }),
        updateMany: vi.fn(),
        create: vi.fn(async () => {
          createCalls += 1;
          return { id: `sess-rotated-${createCalls}` };
        }),
      },
    };

    const service = new AuthService(
      prismaMock as any,
      {} as any,
      {} as any,
      jwtService,
    );

    const [first, second] = await Promise.all([
      service.rotateRefreshToken(rawRefresh, 'Chrome', '1.1.1.1'),
      service.rotateRefreshToken(rawRefresh, 'Chrome', '1.1.1.1'),
    ]);

    expect(first.sessionId).toBe(second.sessionId);
    expect(createCalls).toBe(1);
    expect(updateCalls).toBe(1);
    expect(prismaMock.session.updateMany).not.toHaveBeenCalled();

    const decoded = jwtService.decode(first.accessToken) as { exp: number; iat: number; sid: string };
    expect(decoded.sid).toBe(first.sessionId);
    expect(decoded.exp - decoded.iat).toBeGreaterThanOrEqual(23 * 3600);
  });
});
