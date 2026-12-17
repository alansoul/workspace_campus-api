/**
 * @file google.strategy.ts
 * @description Passport OAuth 2.0 strategy for "Continue with Google" authentication.
 * @architecture Registered in `IamModule` and invoked by `GoogleAuthGuard` on `/auth/google` and `/auth/google/callback`.
 */
import { Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, VerifyCallback, Profile } from 'passport-google-oauth20';

/**
 * Configures Passport's `google` OAuth2 strategy to authenticate Gmail and Google Workspace campus accounts.
 */
@Injectable()
export class GoogleStrategy extends PassportStrategy(Strategy, 'google') {
  /**
   * Initializes Google OAuth client credentials and callback URL from environment variables.
   */
  constructor() {
    // Why: Resolve the backend base URL so the default OAuth callback works in both local dev and Render production.
    const backendUrl =
      process.env.BACKEND_URL ||
      (process.env.NODE_ENV === 'production'
        ? 'https://workspace-campus-api-s0d3.onrender.com'
        : 'http://localhost:4000');

    // Why: Placeholder fallbacks let the API boot locally even when Google OAuth env vars are not configured.
    super({
      clientID: process.env.GOOGLE_CLIENT_ID || 'missing-client-id',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || 'missing-client-secret',
      callbackURL:
        process.env.GOOGLE_CALLBACK_URL ||
        `${backendUrl.replace(/\/+$/, '')}/api/auth/google/callback`,
      scope: ['email', 'profile'],
    });
  }

  /**
   * Appends extra query params to Google's authorization URL so users can pick an account cleanly.
   */
  // ⚡ FORCES GOOGLE TO SHOW ACCOUNT PICKER & CONSENT SCREEN EVERY TIME
  override authorizationParams(): { [key: string]: string } {
    return {
      prompt: 'select_account consent', // 'select_account' opens the picker; 'consent' forces the permissions screen
      access_type: 'offline',
    };
  }

  /**
   * Normalizes the Google OAuth profile returned by Passport into the `req.user` object
   * expected by `AuthService.handleGoogleOAuthLogin`.
   */
  async validate(
    _accessToken: string,
    _refreshToken: string,
    profile: Profile,
    done: VerifyCallback,
  ): Promise<void> {
    const { name, emails, photos } = profile;
    // Why: Fallback to the email prefix or 'Northstar User' when Google omits structured name fields.
    const user = {
      email: emails?.[0]?.value,
      fullName:
        `${name?.givenName || ''} ${name?.familyName || ''}`.trim() ||
        emails?.[0]?.value?.split('@')[0] ||
        'Northstar User',
      avatarUrl: photos?.[0]?.value || null,
    };
    done(null, user);
  }
}