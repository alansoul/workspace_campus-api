/**
 * @file google-auth.guard.ts
 * @description Passport guard for initiating and completing Google OAuth2 login, with native app redirect support.
 * @architecture Protects `/auth/google` and `/auth/google/callback` in `AuthController`, backed by `GoogleStrategy` and `JwtService`.
 */
import { ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { AuthGuard } from '@nestjs/passport';

/**
 * Strict allowlist of redirect URIs accepted for native desktop/mobile Google OAuth flows
 * to prevent open-redirect vulnerabilities.
 */
const ALLOWED_NATIVE_REDIRECT_PATTERNS = [
  /^http:\/\/127\.0\.0\.1:\d{2,5}\/callback$/,
  /^http:\/\/localhost:\d{2,5}\/callback$/,
  /^northstar:\/\/auth\/callback$/,
];

/**
 * Type guard verifying that an incoming `redirect_uri` is a bounded string matching
 * one of the approved local loopback or custom-scheme native app callback patterns.
 */
export function isAllowedNativeRedirectUri(uri: unknown): uri is string {
  if (typeof uri !== 'string' || uri.length > 256) return false;
  return ALLOWED_NATIVE_REDIRECT_PATTERNS.some((pattern) => pattern.test(uri));
}

/**
 * NestJS Passport guard for the `'google'` strategy that forwards validated native
 * redirect targets inside a short-lived signed OAuth `state` parameter.
 */
@Injectable()
export class GoogleAuthGuard extends AuthGuard('google') {
  /** Injects `JwtService` to sign the temporary OAuth `state` payload for native clients. */
  constructor(private readonly jwtService: JwtService) {
    super();
  }

  /**
   * Supplies extra Passport authentication options per request, embedding an allowlisted
   * native `redirect_uri` inside a 10-minute signed JWT `state` when present.
   */
  override getAuthenticateOptions(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<{
      query?: { redirect_uri?: string };
    }>();
    const rawRedirectUri = req.query?.redirect_uri;

    // Why: Google echoes `state` back to `/auth/google/callback`; signing it prevents tampering
    // and lets the callback redirect desktop/mobile apps back to their local callback URI.
    if (isAllowedNativeRedirectUri(rawRedirectUri)) {
      const signedState = this.jwtService.sign(
        {
          type: 'google-native-oauth',
          redirectUri: rawRedirectUri,
        },
        { expiresIn: '10m' },
      );
      return { state: signedState };
    }

    return undefined;
  }
}
