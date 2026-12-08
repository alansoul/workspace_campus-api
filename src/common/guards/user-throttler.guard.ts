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
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const userId = req?.user?.sub || req?.user?.id;
    if (typeof userId === 'string' && userId.trim()) {
      return `user:${userId.trim()}`;
    }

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
      const digest = crypto
        .createHash('sha256')
        .update(sessionToken)
        .digest('hex')
        .slice(0, 16);
      return `sess:${digest}`;
    }

    const forwarded = req?.headers?.['x-forwarded-for'];
    const firstForwardedIp = Array.isArray(forwarded)
      ? forwarded[0]
      : typeof forwarded === 'string'
        ? forwarded.split(',')[0]?.trim()
        : undefined;

    return firstForwardedIp || req?.ip || 'anonymous';
  }
}
