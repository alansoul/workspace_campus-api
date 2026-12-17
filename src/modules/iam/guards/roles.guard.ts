/**
 * @file roles.guard.ts
 * @description Role-based access control (RBAC) guard that restricts routes decorated with `@Roles(...)`.
 * @architecture Exported by `IamModule`; runs after `JwtAuthGuard` and logs unauthorized attempts via `SecurityAuditService`.
 */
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

/**
 * NestJS authorization guard that verifies `request.user.role` against the roles
 * declared via `@Roles(...)` on the route handler or its controller class.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  /** Injects NestJS `Reflector` to read `@Roles()` metadata from handlers and classes. */
  constructor(private readonly reflector: Reflector) {}

  /**
   * Checks whether the authenticated user holds one of the required roles,
   * recording a `PRIVILEGE_ESCALATION` security audit event and throwing 403 otherwise.
   */
  canActivate(context: ExecutionContext): boolean {
    // Step 1: Check method-level `@Roles` first, falling back to controller-level metadata.
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // Why: Routes without `@Roles(...)` only require authentication, not a specific role.
    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user: AuthenticatedUser = request.user;

    // Step 2: Reject callers missing a matching role and log the blocked escalation attempt.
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