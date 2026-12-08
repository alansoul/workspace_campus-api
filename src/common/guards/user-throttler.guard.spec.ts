import { describe, it, expect } from 'vitest';
import { UserAwareThrottlerGuard } from './user-throttler.guard.js';

describe('UserAwareThrottlerGuard tracker isolation', () => {
  it('separates rate-limit buckets by verified user or session token hash instead of shared Vercel proxy IP', async () => {
    const guard = new (UserAwareThrottlerGuard as any)();
    const bucketA = await guard.getTracker({
      headers: { authorization: 'Bearer token-alpha', 'x-forwarded-for': '76.76.21.1' },
      ip: '76.76.21.1',
    });
    const bucketB = await guard.getTracker({
      headers: { authorization: 'Bearer token-beta', 'x-forwarded-for': '76.76.21.1' },
      ip: '76.76.21.1',
    });
    expect(bucketA).toMatch(/^sess:[a-f0-9]{16}$/);
    expect(bucketB).toMatch(/^sess:[a-f0-9]{16}$/);
    expect(bucketA).not.toBe(bucketB);

    const userBucket = await guard.getTracker({
      user: { sub: 'u-123' },
      ip: '127.0.0.1',
    });
    expect(userBucket).toBe('user:u-123');

    const anonBucket = await guard.getTracker({
      headers: { 'x-forwarded-for': '203.0.113.5, 76.76.21.22' },
      ip: '76.76.21.22',
    });
    expect(anonBucket).toBe('203.0.113.5');
  });
});
