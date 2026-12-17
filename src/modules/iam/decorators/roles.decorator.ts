/**
 * @file roles.decorator.ts
 * @description Defines the `@Roles()` decorator and metadata key for role-based access control (RBAC).
 * @architecture Applied to controller classes/handlers and enforced at runtime by `RolesGuard`.
 */
import { SetMetadata } from '@nestjs/common';

/** NestJS Reflector metadata key used by `RolesGuard` to read allowed roles. */
export const ROLES_KEY = 'roles';

/**
 * Attaches an allowlist of user roles (e.g., `'ADMIN'`, `'STUDENT'`) to a route or controller.
 */
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);