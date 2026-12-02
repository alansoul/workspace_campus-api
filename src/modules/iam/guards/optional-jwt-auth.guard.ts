import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { PrismaService } from '../../../prisma.service.js';
import type { AuthenticatedUser } from './jwt-auth.guard.js';

@Injectable()
export class OptionalJwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>();
    let token = request.cookies?.token as string | undefined;

    if (!token && request.headers.authorization?.startsWith('Bearer ')) {
      token = request.headers.authorization.split(' ')[1];
    }

    if (!token) {
      return true;
    }

    try {
      const payload = await this.jwtService.verifyAsync<AuthenticatedUser>(token);
      if (!payload?.sub) {
        return true;
      }

      const user = await this.prisma.user.findUnique({
        where: { id: payload.sub },
        select: {
          id: true,
          status: true,
          role: true,
          universityId: true,
        },
      });

      if (!user || user.status !== 'ACTIVE') {
        return true;
      }

      payload.role = user.role;
      payload.universityId = user.universityId ?? '';
      request.user = payload;
    } catch {
      // Invalid or expired optional tokens degrade cleanly to anonymous public access
    }

    return true;
  }
}
