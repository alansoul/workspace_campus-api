/**
 * @file auth.controller.ts
 * @description HTTP endpoints for registration, OTP/password login, Google OAuth, token refresh, linked emails, workspace switching, and session management.
 * @architecture Exposed under `/api/auth/*` and `/api/iam/*`; delegates verification to `TurnstileService` and business logic to `AuthService`.
 */
// campus-api/src/modules/iam/controllers/auth.controller.ts
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from '../services/auth.service.js';
import { TurnstileService } from '../services/turnstile.service.js';
import {
  RequestOtpDto,
  VerifyOtpDto,
  VerifyAndRegisterDto,
  LoginDto,
  SetPasswordDto,
  ResetPasswordDto,
  LinkCampusRequestDto,
  LinkCampusVerifyDto,
  LinkSecondaryEmailRequestDto,
  LinkSecondaryEmailVerifyDto,
  UpdateProfileDto,
  SwitchWorkspaceModeDto,
} from '../dto/auth.dto.js';
import { JwtAuthGuard } from '../guards/jwt-auth.guard.js';
import {
  GoogleAuthGuard,
  isAllowedNativeRedirectUri,
} from '../guards/google-auth.guard.js';
import { CurrentUser } from '../decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../guards/jwt-auth.guard.js';

const isProd = process.env.NODE_ENV === 'production';

/** Shared cookie flags for HttpOnly session tokens (`secure` in prod, `lax` for OAuth redirects). */
const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: isProd,
  sameSite: 'lax' as const,
  maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  path: '/',
};

/** Normalizes `FRONTEND_URL` with an explicit HTTP(S) scheme and no trailing slashes for safe OAuth redirects. */
function sanitizeFrontendUrl(rawUrl?: string): string {
  let url = (rawUrl || 'http://localhost:3000').trim();
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    url = `https://${url}`;
  }
  return url.replace(/\/+$/, '');
}

/**
 * Exposes all identity and access management (IAM) routes under both `/auth` and `/iam` prefixes.
 */
@Controller(['auth', 'iam'])
export class AuthController {
  /** Injects auth orchestration (`AuthService`), Turnstile bot checks, and JWT helpers. */
  constructor(
    private readonly authService: AuthService,
    private readonly turnstileService: TurnstileService,
    private readonly jwtService: JwtService,
  ) {}

  /** Extracts the caller's originating IPv4/IPv6 address, honoring `x-forwarded-for` behind reverse proxies. */
  private extractClientIp(req: Request): string | undefined {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0].trim();
    }
    return req.ip;
  }

  /**
   * Enforces bot protection using Cloudflare Turnstile for browser requests or
   * a single-use SHA-256 Proof-of-Work challenge for native mobile/desktop clients.
   */
  private async verifyBotOrNativeChallenge(
    req: Request,
    action: string,
    turnstileToken?: string,
    nativeChallengeToken?: string,
    nativeChallengeSolution?: string,
  ): Promise<void> {
    const clientIp = this.extractClientIp(req);
    const hasBrowserOrigin = Boolean(
      req.headers.origin || req.headers.referer,
    );

    // Step 1: Browser requests (Origin/Referer present) or explicit Turnstile tokens go through Cloudflare siteverify.
    // Web requests and any caller supplying a Turnstile token must pass Cloudflare siteverify
    if (turnstileToken || hasBrowserOrigin) {
      await this.turnstileService.verifyToken(turnstileToken, action, clientIp);
      return;
    }

    // Step 2: Native apps without a browser widget solve a short-lived PoW challenge from `GET /auth/otp/challenge`.
    // Native mobile/desktop callers prove humanity invisibly via single-use signed server challenge
    if (nativeChallengeToken && nativeChallengeSolution) {
      await this.authService.verifyNativeOtpChallenge(
        nativeChallengeToken,
        nativeChallengeSolution,
        clientIp,
      );
      return;
    }

    // Step 3: Fall back to Turnstile verification (which fails closed in production if token is missing).
    await this.turnstileService.verifyToken(undefined, action, clientIp);
  }

  /**
   * Verifies the signed OAuth `state` JWT produced by `GoogleAuthGuard` and returns
   * an allowlisted native redirect URI if the login started from a desktop/mobile app.
   */
  private resolveNativeRedirect(rawState?: string): string | null {
    if (!rawState) return null;
    try {
      const payload = this.jwtService.verify<{
        type?: string;
        redirectUri?: string;
      }>(rawState);
      // Why: Re-check the allowlist even after JWT verification for defense-in-depth against open redirects.
      if (
        payload.type === 'google-native-oauth' &&
        isAllowedNativeRedirectUri(payload.redirectUri)
      ) {
        return payload.redirectUri;
      }
    } catch {
      return null;
    }
    return null;
  }

  /**
   * Checks whether an email address or domain belongs to Gmail or a registered university workspace.
   */
  @Get('resolve-domain')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  resolveDomain(
    @Query('email') email?: string,
    @Query('domain') domain?: string,
  ) {
    return this.authService.resolveDomain(email || domain || '');
  }

  /**
   * Initiates the Google OAuth2 redirect flow via `GoogleAuthGuard` and `GoogleStrategy`.
   */
  // 🌐 GOOGLE OAUTH: Step 1 - Redirect user to Google consent screen
  @Get('google')
  @UseGuards(GoogleAuthGuard)
  googleAuth() {}

  /**
   * Handles Google's OAuth callback, issues a user session, and redirects either to a native
   * loopback/deep-link callback or to the web frontend's `/api/auth/callback` cookie bridge.
   */
  // 🌐 GOOGLE OAUTH: Step 2 - Callback after user approves
  @Get('google/callback')
  @UseGuards(GoogleAuthGuard)
  async googleAuthCallback(@Req() req: any, @Res() res: Response) {
    const frontendUrl = sanitizeFrontendUrl(process.env.FRONTEND_URL);
    const nativeRedirect = this.resolveNativeRedirect(
      typeof req.query?.state === 'string' ? req.query.state : undefined,
    );

    try {
      // Step 1: Provision or load the user and mint session tokens + a one-time web bridge code.
      const { accessToken, refreshToken, bridgeCode, user } =
        await this.authService.handleGoogleOAuthLogin(req.user);

      this.applySessionCookies(res, accessToken, refreshToken);

      // Step 2: Native desktop/mobile apps receive tokens directly on their verified loopback/custom-scheme URL.
      if (nativeRedirect) {
        const nativeUrl = new URL(nativeRedirect);
        nativeUrl.searchParams.set('token', accessToken);
        if (refreshToken) {
          nativeUrl.searchParams.set('refreshToken', refreshToken);
        }
        return res.redirect(nativeUrl.toString());
      }

      // Step 3: Web clients pass `bridgeCode` (never `refreshToken`) to Next.js `/api/auth/callback`
      // so first-party HttpOnly cookies are set on the Vercel frontend origin.
      // Route through the frontend Next.js cookie bridge to set both cookies on vercel.app
      const targetUrl = new URL('/api/auth/callback', frontendUrl);
      if (bridgeCode) {
        targetUrl.searchParams.set('code', bridgeCode);
      }
      targetUrl.searchParams.set('token', accessToken);
      if (user?.role) {
        targetUrl.searchParams.set('role', user.role);
      }
      if (user?.accountType) {
        targetUrl.searchParams.set('accountType', user.accountType);
      }

      return res.redirect(targetUrl.toString());
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : 'Google authentication failed';
      if (nativeRedirect) {
        const errUrl = new URL(nativeRedirect);
        errUrl.searchParams.set('error', msg);
        return res.redirect(errUrl.toString());
      }
      return res.redirect(
        `${frontendUrl}/login?error=${encodeURIComponent(msg)}`,
      );
    }
  }

  /**
   * Issues a short-lived Proof-of-Work challenge for native clients requesting OTPs without Turnstile.
   */
  @Get('otp/challenge')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  getNativeOtpChallenge(@Req() req: Request) {
    return this.authService.issueNativeOtpChallenge(this.extractClientIp(req));
  }

  /**
   * Verifies human check (Turnstile or native PoW) and emails a 6-digit OTP for login, signup, reset, or campus linking.
   */
  @Post(['request-otp', 'otp/request'])
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async requestOtp(@Req() req: Request, @Body() dto: RequestOtpDto) {
    // Why: Map DTO purposes to the exact Turnstile widget action names expected by Cloudflare siteverify.
    const actionMap: Record<string, string> = {
      REGISTER: 'signup',
      LOGIN: 'otp_login',
      RESET_PASSWORD: 'forgot_password',
      LINK_CAMPUS: 'otp_request',
    };
    const action = actionMap[dto.purpose || ''] || 'otp_request';
    await this.verifyBotOrNativeChallenge(
      req,
      action,
      dto.turnstileToken,
      dto.nativeChallengeToken,
      dto.nativeChallengeSolution,
    );
    return this.authService.requestOtp(dto);
  }

  /**
   * Sets HttpOnly `token` and `refresh_token` cookies on the HTTP response.
   */
  private applySessionCookies(
    res: Response,
    accessToken?: string | null,
    refreshToken?: string | null,
  ) {
    if (accessToken) {
      res.cookie('token', accessToken, COOKIE_OPTIONS);
    }
    if (refreshToken) {
      res.cookie('refresh_token', refreshToken, {
        ...COOKIE_OPTIONS,
        maxAge: 7 * 24 * 60 * 60 * 1000,
        path: '/',
      });
    }
  }

  /**
   * Verifies a 6-digit email OTP; issues session cookies for returning users or signals password setup for new accounts.
   */
  @Post(['verify-otp', 'otp/verify'])
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async verifyOtp(
    @Body() dto: VerifyOtpDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.verifyOtp(dto);

    // Why: First-time passwordless accounts must finish `POST /auth/password/set` before receiving a session cookie.
    if (result.requiresPasswordSetup) {
      const {
        accessToken: _accessToken,
        token: _token,
        refreshToken: _refreshToken,
        ...safeData
      } = result as any;
      return safeData;
    }

    // Why: Strip raw tokens from the JSON response body so browser XSS scripts cannot read session credentials.
    const { accessToken, token: _token, refreshToken, ...safeData } = result as any;

    this.applySessionCookies(res, accessToken, refreshToken);

    return safeData;
  }

  /**
   * Sets an initial password for a newly OTP-verified account and sets HttpOnly session cookies.
   */
  @Post('password/set')
  @HttpCode(HttpStatus.OK)
  async setPassword(
    @Body() dto: SetPasswordDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.setPassword(dto);

    this.applySessionCookies(res, result.accessToken, (result as any).refreshToken);

    const {
      accessToken: _accessToken,
      token: _token,
      refreshToken: _refreshToken,
      ...safeData
    } = result as any;
    return safeData;
  }

  /**
   * Resets a forgotten password using an email OTP and signs the user in with fresh HttpOnly cookies.
   */
  @Post('password/reset')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async resetPassword(
    @Body() dto: ResetPasswordDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.resetPassword(dto);

    this.applySessionCookies(res, result.accessToken, (result as any).refreshToken);

    const {
      accessToken: _accessToken,
      token: _token,
      refreshToken: _refreshToken,
      ...safeData
    } = result as any;
    return safeData;
  }

  /**
   * Authenticates a user by email and password, recording client User-Agent/IP on the DB session.
   */
  @Post('login')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async login(
    @Req() req: Request,
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.login(
      dto,
      req.headers['user-agent'],
      this.extractClientIp(req),
    );

    this.applySessionCookies(res, result.accessToken, (result as any).refreshToken);

    const {
      accessToken: _accessToken,
      token: _token,
      refreshToken: _refreshToken,
      ...safeData
    } = result as any;
    return safeData;
  }

  /**
   * Sends a verification OTP to a university inbox so an authenticated user can link their campus identity.
   */
  @Post('campus/link/request')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  requestLinkCampus(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: LinkCampusRequestDto,
  ) {
    return this.authService.requestLinkCampus(
      user.sub,
      dto.institutionalEmail,
    );
  }

  /**
   * Verifies the campus OTP, links (or safely merges) the institutional account, and refreshes session tokens.
   */
  @Post('campus/link/verify')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async verifyLinkCampus(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: LinkCampusVerifyDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { accessToken, refreshToken, ...safeResult } =
      await this.authService.verifyLinkCampus(
        user.sub,
        dto.institutionalEmail,
        dto.otp,
      );

    this.applySessionCookies(res, accessToken, refreshToken);

    // Why: Mobile/desktop clients authenticating via Bearer header do not store cookies, so return rotated tokens in JSON for them.
    const isTokenClient = Boolean(req.headers.authorization?.startsWith('Bearer '));
    return {
      ...safeResult,
      ...(isTokenClient ? { accessToken, token: accessToken, refreshToken } : {}),
    };
  }

  /**
   * Lists the authenticated user's primary, institutional, and linked secondary sign-in email addresses.
   */
  @Get('linked-emails')
  @UseGuards(JwtAuthGuard)
  listLinkedEmails(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.listLinkedEmails(user.sub);
  }

  /**
   * Sends a 6-digit OTP to link an additional Gmail or university email alias to the current account.
   */
  @Post('linked-emails/request')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  requestAddLinkedEmail(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: LinkSecondaryEmailRequestDto,
  ) {
    return this.authService.requestAddLinkedEmail(user.sub, dto.email);
  }

  /**
   * Confirms ownership of a secondary email via OTP and attaches it to the user's account.
   */
  @Post('linked-emails/verify')
  @UseGuards(JwtAuthGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  verifyAddLinkedEmail(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: LinkSecondaryEmailVerifyDto,
  ) {
    return this.authService.verifyAddLinkedEmail(user.sub, dto.email, dto.otp);
  }

  /**
   * Removes a secondary linked email alias (cannot delete primary or active university email).
   */
  @Delete('linked-emails/:emailId')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  removeLinkedEmail(
    @CurrentUser() user: AuthenticatedUser,
    @Param('emailId') emailId: string,
  ) {
    return this.authService.removeLinkedEmail(user.sub, emailId);
  }

  /**
   * Completes one-step institutional student registration after validating bot protection and OTP.
   */
  @Post('verify-and-register')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(HttpStatus.CREATED)
  async verifyAndRegister(
    @Req() req: Request,
    @Body() dto: VerifyAndRegisterDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.verifyBotOrNativeChallenge(
      req,
      'signup',
      dto.turnstileToken,
      dto.nativeChallengeToken,
      dto.nativeChallengeSolution,
    );
    const { accessToken, token: _token, refreshToken, ...safeData } =
      await this.authService.verifyAndRegister(dto);

    this.applySessionCookies(res, accessToken, refreshToken);

    return safeData;
  }

  /**
   * Returns the authenticated user's profile, capabilities, academic details, and linked emails.
   */
  @Get('me')
  @Throttle({ default: { limit: 300, ttl: 60000 } })
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async getProfile(@CurrentUser() user: AuthenticatedUser) {
    const profile = await this.authService.getProfile(
      user.sub,
      user.email,
    );

    return { user: profile };
  }

  /**
   * Mints a short-lived (2h) JWT for authenticating Socket.IO handshakes from browser clients.
   */
  @Get('ws-token')
  @Throttle({ default: { limit: 300, ttl: 60000 } })
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async getWebSocketToken(@CurrentUser() user: AuthenticatedUser) {
    // Why: Browser JS cannot read the HttpOnly `token` cookie, so the frontend fetches this scoped token for Socket.IO auth.
    const token = await this.jwtService.signAsync(
      {
        sub: user.sub,
        email: user.email,
        role: user.role,
        universityId: user.universityId || null,
        fullName: user.fullName,
        ...(user.sid ? { sid: user.sid } : {}),
      },
      { expiresIn: '2h' },
    );

    return {
      token,
      expiresInSeconds: 7200,
    };
  }

  /**
   * Updates editable profile and academic fields for the currently authenticated user.
   */
  @Patch('me')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async updateProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateProfileDto,
  ) {
    const profile = await this.authService.updateProfile(
      user.sub,
      dto,
      user.email,
    );

    return {
      message: 'Profile updated successfully.',
      user: profile,
    };
  }

  
  /**
   * Exchanges a single-use Google OAuth bridge code from the Next.js server for HttpOnly session cookies.
   */
  @Post('oauth/bridge')
  @HttpCode(HttpStatus.OK)
  async bridgeOAuthSession(
    @Body('code') code: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { accessToken, refreshToken } =
      await this.authService.exchangeGoogleBridgeCode(
        code,
        req.headers['user-agent'],
        this.extractClientIp(req),
      );

    this.applySessionCookies(res, accessToken, refreshToken);
    return { accessToken, refreshToken };
  }

  /**
   * Rotates a refresh token cookie or `x-refresh-token` header into a new access/refresh token pair.
   */
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  async refreshSession(
    @Req() req: any,
    @Res({ passthrough: true }) res: Response,
  ) {
    const rawRefreshToken =
      req.cookies?.refresh_token ||
      (req.headers['x-refresh-token'] as string);

    const userAgent = req.headers['user-agent'];
    const ip = this.extractClientIp(req);

    const { accessToken, refreshToken } =
      await this.authService.rotateRefreshToken(
        rawRefreshToken,
        userAgent,
        ip,
      );

    this.applySessionCookies(res, accessToken, refreshToken);

    // Why: Non-cookie API/mobile clients pass tokens via headers and need the rotated tokens returned in JSON.
    const isTokenClient = Boolean(
      req.headers['x-refresh-token'] ||
        req.headers.authorization?.startsWith('Bearer '),
    );

    return {
      success: true,
      message: 'Session refreshed successfully',
      ...(isTokenClient
        ? { accessToken, token: accessToken, refreshToken }
        : {}),
    };
  }

  /**
   * Revokes every active DB session across all devices for the user and clears auth cookies.
   */
  @Post('logout-all')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async logoutAllDevices(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.authService.revokeAllUserSessions(user.sub);

    // Why: Clear both `/` and legacy `/api/auth/refresh` paths so stale cookies cannot linger in older browsers.
    res.clearCookie('token', { path: '/' });
    res.clearCookie('refresh_token', { path: '/' });
    res.clearCookie('refresh_token', { path: '/api/auth/refresh' });
    res.clearCookie('user_role', { path: '/' });
    res.clearCookie('account_type', { path: '/' });

    return { message: 'Logged out of all active devices successfully' };
  }

  /**
   * Signs out the current browser/device session on a best-effort basis and clears auth cookies.
   */
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  async logout(@Req() req: any, @Res({ passthrough: true }) res: Response) {
    // Step 1: Revoke the DB session matching the refresh token, if supplied.
    const rawRefreshToken =
      req.cookies?.refresh_token ||
      (req.headers?.['x-refresh-token'] as string | undefined);
    if (rawRefreshToken) {
      await this.authService.revokeSession(rawRefreshToken).catch(() => undefined);
    }

    // Step 2: Also decode any access token to revoke its bound `sid` even when no refresh cookie was sent.
    const token =
      req.cookies?.token ||
      (req.headers?.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.split(' ')[1]
        : null);
    if (token) {
      try {
        const decoded = this.jwtService.decode(token) as { sub?: string; sid?: string } | null;
        if (decoded?.sub && decoded?.sid) {
          await this.authService
            .revokeUserSessionById(decoded.sub, decoded.sid)
            .catch(() => undefined);
        }
      } catch {
        // Best-effort revocation for already-expired/malformed tokens
      }
    }

    // Step 3: Clear all session and UI-hint cookies across current and legacy cookie paths.
    res.clearCookie('token', { path: '/' });
    res.clearCookie('refresh_token', { path: '/' });
    res.clearCookie('refresh_token', { path: '/api/auth/refresh' });
    res.clearCookie('user_role', { path: '/' });
    res.clearCookie('account_type', { path: '/' });
    return { message: 'Signed out successfully' };
  }

  /**
   * Detaches the user's institutional campus email, downgrading them to an `INDIVIDUAL` account with fresh cookies.
   */
  @Post('campus/unlink')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async unlinkCampus(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { accessToken, refreshToken, ...safeResult } =
      await this.authService.unlinkCampus(user.sub);

    this.applySessionCookies(res, accessToken, refreshToken);

    // Why: Non-HttpOnly `account_type` cookie lets client-side routing immediately reflect the switch to INDIVIDUAL.
    res.cookie('account_type', 'INDIVIDUAL', {
      ...COOKIE_OPTIONS,
      httpOnly: false,
    });

    return safeResult;
  }

  /**
   * Switches the authenticated user's active workspace persona (`CLIENT`, `FREELANCER`, `AGENCY`, or `ADMIN`).
   */
  @Post('switch-mode')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async switchWorkspaceMode(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SwitchWorkspaceModeDto,
  ) {
    return this.authService.switchWorkspaceMode(user.sub, dto);
  }

  /**
   * Lists up to 25 recent active/revoked login sessions for the authenticated user's security settings UI.
   */
  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  async listSessions(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.listUserSessions(user.sub);
  }

  /**
   * Revokes a single device session owned by the authenticated user.
   */
  @Delete('sessions/:sessionId')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async revokeSessionById(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId') sessionId: string,
  ) {
    return this.authService.revokeUserSessionById(user.sub, sessionId);
  }
}

export default AuthController;