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
      {} as any,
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
      {} as any,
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
});
