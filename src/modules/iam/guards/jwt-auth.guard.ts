/**
 * @file jwt-auth.guard.ts
 * @description Primary authentication guard that verifies JWT access tokens and enforces live account/session status.
 * @architecture Exported by `IamModule` and used globally across protected endpoints; reads `Session` and `User` via `PrismaService`.
 */
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { PrismaService } from '../../../prisma.service.js';
import { CacheService } from '../../../common/cache/cache.service.js';

/**
 * Shape of the verified JWT payload attached to `request.user` and returned by `@CurrentUser()`.
 */
export interface AuthenticatedUser {
  /** User UUID (`User.id`). */
  sub: string;
  /** Email address used for the active login session (primary, campus, or linked Gmail). */
  email: string;
  /** Current authorization role synchronized from the database on every request. */
  role: string;
  /** Linked university UUID, or `''` for individual accounts. */
  universityId: string;
  /** User display name. */
  fullName: string;
  /** Database `Session.id` bound to this token so individual device sessions can be revoked. */
  sid?: string;
}

/**
 * NestJS guard that authenticates incoming HTTP requests using cookie, Bearer,
 * or scoped file-download query tokens, then validates live user/campus/session state in Postgres.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  /** Injects `JwtService` to verify token signatures, `PrismaService` for live status checks, and optional `CacheService` to shield Neon on hot per-request checks. */
  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    @Optional() private readonly cache?: CacheService,
  ) {}

  /**
   * Validates the caller's JWT, verifies the user, university, and session are still active,
   * and attaches the synchronized `AuthenticatedUser` object to `request.user`.
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    
    // Step 1: Extract the JWT from the first valid source.
    // Enterprise Dual Extraction: Cookie first (web browser), Authorization header fallback (API/mobile),
    // plus signed query token specifically when opening protected chat media URLs in a browser tab.
    // Why: Browser `<img>`/`<a>` requests cannot attach custom Authorization headers, so query tokens are strictly scoped to file paths.
    const rawQueryToken =
      (request.path?.startsWith('/api/chat/files/') ||
        request.path?.startsWith('/api/universities/drive/files/') ||
        request.path?.startsWith('/api/university/drive/files/')) &&
      typeof request.query?.token === 'string'
        ? request.query.token
        : null;
    const bearerHeader = request.headers.authorization?.startsWith('Bearer ')
      ? request.headers.authorization.split(' ')[1]
      : null;
    const token =
      rawQueryToken ||
      bearerHeader ||
      request.cookies?.token ||
      request.cookies?.northstar_access_token;

    if (!token) {
      throw new UnauthorizedException('Authentication token required');
    }

    let payload: AuthenticatedUser;

    // Step 2: Verify JWT cryptographic signature and expiration.
    try {
      payload = await this.jwtService.verifyAsync(token);
    } catch {
      throw new UnauthorizedException('Invalid or expired authentication token');
    }

    // Step 3: Check live user and campus status in DB so suspensions take effect immediately (not after JWT expiry).
    // Real-time account and institutional security check against database
    const fetchUser = () =>
      this.prisma.user.findUnique({
        where: { id: payload.sub },
        select: {
          id: true,
          status: true,
          role: true,
          universityId: true,
          university: { select: { status: true } },
        },
      });
    const user =
      typeof this.cache?.getOrSet === 'function'
        ? await this.cache.getOrSet(`auth:user:${payload.sub}`, 25, fetchUser)
        : await fetchUser();

    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Your account has been deactivated or suspended.');
    }

    // ✅ NEW (safe check for both Gmail and University users):
    if (user.university && user.university.status !== 'ACTIVE') {
      throw new UnauthorizedException('Your university workspace is currently suspended.');
    }

    // Step 4: If the token is bound to a DB Session ID (`sid`), confirm that device session has not been revoked.
    // Why: Guarding on `typeof sessionDelegate?.findUnique === 'function'` keeps minimal unit-test Prisma mocks working.
    const sessionDelegate = (this.prisma as { session?: { findUnique?: unknown } } | undefined)
      ?.session;
    if (payload.sid && typeof sessionDelegate?.findUnique === 'function') {
      const fetchSession = async () => {
        const record = await this.prisma.session.findUnique({
          where: { id: payload.sid },
          select: { isRevoked: true, expiresAt: true },
        });
        if (!record) return null;
        const expiresAtMs =
          record.expiresAt instanceof Date
            ? record.expiresAt.getTime()
            : new Date(record.expiresAt).getTime();
        return { isRevoked: record.isRevoked, expiresAtMs };
      };
      const session =
        typeof this.cache?.getOrSetVersioned === 'function'
          ? await this.cache.getOrSetVersioned(
              `auth:sessver:${payload.sub}`,
              `auth:sess:${payload.sid}`,
              25,
              fetchSession,
            )
          : typeof this.cache?.getOrSet === 'function'
            ? await this.cache.getOrSet(`auth:sess:${payload.sid}`, 25, fetchSession)
            : await fetchSession();
      if (!session || session.isRevoked || session.expiresAtMs < Date.now()) {
        throw new UnauthorizedException('Session has been revoked or expired.');
      }
    }

    // Step 5: Sync role and universityId from Postgres and bind to `request.user` for `@CurrentUser()` and `RolesGuard`.
    // Keep payload role synchronized with current database record
    payload.role = user.role;
    payload.universityId = user.universityId ?? '';
    (request as Request & { user: AuthenticatedUser }).user = payload;

    return true;
  }
}