/**
 * @file user-throttler.guard.ts
 * @description Custom NestJS rate-limiter guard that keys throttling buckets by user ID or hashed session token before falling back to IP.
 * @architecture Registered globally as `APP_GUARD` in AppModule on top of `@nestjs/throttler`.
 */
import * as crypto from 'crypto';
import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Tracks rate limits per authenticated session (`sess:<hash>`) or verified user
 * so students behind shared Vercel rewrites or campus Wi-Fi NAT do not exhaust
 * a single proxy IP bucket, while unauthenticated routes still track real client IPs.
 */
@Injectable()
export class UserAwareThrottlerGuard extends ThrottlerGuard {
  /**
   * Computes the rate-limit bucket key for an incoming request (`user:*`, `sess:*`, or client IP).
   */
  protected async getTracker(req: Record<string, any>): Promise<string> {
    // Step 1: Use authenticated user ID when an upstream auth guard already populated req.user.
    const userId = req?.user?.sub || req?.user?.id;
    if (typeof userId === 'string' && userId.trim()) {
      return `user:${userId.trim()}`;
    }

    // Step 2: Hash Bearer or cookie session tokens when guarding routes before Passport populates req.user.
    const authHeader = req?.headers?.authorization;
    const bearerToken =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : '';
    const cookieToken =
      typeof req?.cookies?.northstar_access_token === 'string'
        ? req.cookies.northstar_access_token.trim()
        : '';
    const sessionToken = bearerToken || cookieToken;
    if (sessionToken) {
      // Why: Store only a truncated SHA-256 digest so raw JWTs never sit in throttler bucket keys.
      const digest = crypto
        .createHash('sha256')
        .update(sessionToken)
        .digest('hex')
        .slice(0, 16);
      return `sess:${digest}`;
    }

    // Step 3: Fall back to the first forwarded client IP (behind Vercel/Render proxies) or socket IP.
    const forwarded = req?.headers?.['x-forwarded-for'];
    const firstForwardedIp = Array.isArray(forwarded)
      ? forwarded[0]
      : typeof forwarded === 'string'
        ? forwarded.split(',')[0]?.trim()
        : undefined;

    return firstForwardedIp || req?.ip || 'anonymous';
  }
}
