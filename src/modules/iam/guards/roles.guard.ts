import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../decorators/roles.decorator.js';
import { AuthenticatedUser } from './jwt-auth.guard.js';
import { SecurityAuditService } from '../../../common/security/security-audit.service.js';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user: AuthenticatedUser = request.user;

    if (!user || !user.role || !requiredRoles.includes(user.role)) {
      SecurityAuditService.recordEvent({
        type: 'PRIVILEGE_ESCALATION',
        actor: user?.email,
        ip: request.ip,
        route: request.originalUrl || request.url,
        details: `required=${requiredRoles.join(',')} actual=${user?.role || 'none'}`,
      });
      throw new ForbiddenException(
        'Access denied: You do not possess the required permissions for this action.',
      );
    }

    return true;
  }
}