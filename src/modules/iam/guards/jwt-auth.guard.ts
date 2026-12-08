import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { PrismaService } from '../../../prisma.service.js';

export interface AuthenticatedUser {
  sub: string;
  email: string;
  role: string;
  universityId: string;
  fullName: string;
  sid?: string;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    
    // Enterprise Dual Extraction: Cookie first (web browser), Authorization header fallback (API/mobile),
    // plus signed query token specifically when opening protected chat media URLs in a browser tab.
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

    try {
      payload = await this.jwtService.verifyAsync(token);
    } catch {
      throw new UnauthorizedException('Invalid or expired authentication token');
    }

    // Real-time account and institutional security check against database
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        status: true,
        role: true,
        universityId: true,
        university: { select: { status: true } },
      },
    });

    if (!user || user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Your account has been deactivated or suspended.');
    }

    // ✅ NEW (safe check for both Gmail and University users):
    if (user.university && user.university.status !== 'ACTIVE') {
      throw new UnauthorizedException('Your university workspace is currently suspended.');
    }

    const sessionDelegate = (this.prisma as { session?: { findUnique?: unknown } } | undefined)
      ?.session;
    if (payload.sid && typeof sessionDelegate?.findUnique === 'function') {
      const session = await this.prisma.session.findUnique({
        where: { id: payload.sid },
        select: { isRevoked: true, expiresAt: true },
      });
      if (!session || session.isRevoked || session.expiresAt < new Date()) {
        throw new UnauthorizedException('Session has been revoked or expired.');
      }
    }

    // Keep payload role synchronized with current database record
    payload.role = user.role;
    payload.universityId = user.universityId ?? '';
    (request as Request & { user: AuthenticatedUser }).user = payload;

    return true;
  }
}