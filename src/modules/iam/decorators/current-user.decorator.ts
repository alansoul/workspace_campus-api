/**
 * @file current-user.decorator.ts
 * @description Defines the `@CurrentUser()` parameter decorator to read the authenticated user from HTTP requests.
 * @architecture Used by controllers in `iam` and across `campus-api` behind `JwtAuthGuard` or `OptionalJwtAuthGuard`.
 */
import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { AuthenticatedUser } from '../guards/jwt-auth.guard.js';

/**
 * Parameter decorator that extracts `request.user` (populated by JWT auth guards)
 * or a single property from it (e.g., `@CurrentUser('sub') userId: string`).
 */
export const CurrentUser = createParamDecorator(
  (data: keyof AuthenticatedUser | undefined, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    // Why: JwtAuthGuard / OptionalJwtAuthGuard attach the verified user object onto `request.user`.
    const user: AuthenticatedUser = request.user;
    return data ? user?.[data] : user;
  },
);