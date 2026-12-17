/**
 * @file optional-jwt-auth.guard.ts
 * @description Authentication guard for public endpoints that behave differently when a logged-in user is present.
 * @architecture Exported by `IamModule`; verifies optional cookie/Bearer JWTs against `PrismaService` without rejecting guests.
 */
import { CanActivate, ExecutionContext, Injectable, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { PrismaService } from '../../../prisma.service.js';
import { CacheService } from '../../../common/cache/cache.service.js';
import type { AuthenticatedUser } from './jwt-auth.guard.js';

/**
 * Guard that populates `request.user` when a valid active user's JWT is provided,
 * but always returns `true` so anonymous visitors can still access public routes.
 */
@Injectable()
export class OptionalJwtAuthGuard implements CanActivate {
  /** Injects `JwtService` for token verification, `PrismaService` for active-user lookup, and optional `CacheService` to reduce DB hits. */
  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    @Optional() private readonly cache?: CacheService,
  ) {}

  /**
   * Attempts to authenticate the caller from cookie or Bearer token; silently leaves
   * `request.user` unset if no valid, active user token is found.
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    // Step 1: Extract optional JWT from web cookie first, falling back to Authorization header.
    let token = request.cookies?.token as string | undefined;

    if (!token && request.headers.authorization?.startsWith('Bearer ')) {
      token = request.headers.authorization.split(' ')[1];
    }

    if (!token) {
      return true;
    }

    try {
      // Step 2: Verify the JWT signature and check that the user exists and is still ACTIVE.
      const payload = await this.jwtService.verifyAsync<AuthenticatedUser>(token);
      if (!payload?.sub) {
        return true;
      }

      const fetchUser = () =>
        this.prisma.user.findUnique({
          where: { id: payload.sub },
          select: {
            id: true,
            status: true,
            role: true,
            universityId: true,
          },
        });
      const user =
        typeof this.cache?.getOrSet === 'function'
          ? await this.cache.getOrSet(`auth:optuser:${payload.sub}`, 25, fetchUser)
          : await fetchUser();

      if (!user || user.status !== 'ACTIVE') {
        return true;
      }

      // Step 3: Sync role and tenant ID from DB so downstream handlers see current permissions.
      payload.role = user.role;
      payload.universityId = user.universityId ?? '';
      request.user = payload;
    } catch {
      // Invalid or expired optional tokens degrade cleanly to anonymous public access
    }

    return true;
  }
}
