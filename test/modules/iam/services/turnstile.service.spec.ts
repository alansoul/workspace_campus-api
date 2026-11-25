import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { TurnstileService } from '../../../../src/modules/iam/services/turnstile.service.js';

describe('TurnstileService', () => {
  const originalEnv = { ...process.env };
  let service: TurnstileService;

  beforeEach(() => {
    service = new TurnstileService();
    process.env.NODE_ENV = 'production';
    process.env.TURNSTILE_SECRET = 'test-secret';
    process.env.TURNSTILE_HOSTNAMES = 'workspace-campus-web.vercel.app';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('rejects missing token in production', async () => {
    await expect(service.verifyToken(undefined, 'signup')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('rejects when siteverify reports success=false', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          success: false,
          'error-codes': ['invalid-input-response'],
        }),
      }),
    );

    await expect(
      service.verifyToken('bad-token', 'signup', '1.2.3.4'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects mismatched action or unexpected hostname', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          action: 'other_action',
          hostname: 'evil.example.com',
        }),
      }),
    );

    await expect(
      service.verifyToken('valid-token', 'signup', '1.2.3.4'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('passes when siteverify confirms success, action, and allowed hostname', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        action: 'signup',
        hostname: 'workspace-campus-web.vercel.app',
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      service.verifyToken('good-token', 'signup', '1.2.3.4'),
    ).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
