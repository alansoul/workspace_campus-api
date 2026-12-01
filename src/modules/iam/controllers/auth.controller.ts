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

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: isProd,
  sameSite: 'lax' as const,
  maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  path: '/',
};

function sanitizeFrontendUrl(rawUrl?: string): string {
  let url = (rawUrl || 'http://localhost:3000').trim();
  if (!url.startsWith('http://') && !url.startsWith('https://')) {
    url = `https://${url}`;
  }
  return url.replace(/\/+$/, '');
}

@Controller(['auth', 'iam'])
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly turnstileService: TurnstileService,
    private readonly jwtService: JwtService,
  ) {}

  private extractClientIp(req: Request): string | undefined {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return forwarded.split(',')[0].trim();
    }
    return req.ip;
  }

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

    // Web requests and any caller supplying a Turnstile token must pass Cloudflare siteverify
    if (turnstileToken || hasBrowserOrigin) {
      await this.turnstileService.verifyToken(turnstileToken, action, clientIp);
      return;
    }

    // Native mobile/desktop callers prove humanity invisibly via single-use signed server challenge
    if (nativeChallengeToken && nativeChallengeSolution) {
      await this.authService.verifyNativeOtpChallenge(
        nativeChallengeToken,
        nativeChallengeSolution,
        clientIp,
      );
      return;
    }

    await this.turnstileService.verifyToken(undefined, action, clientIp);
  }

  private resolveNativeRedirect(rawState?: string): string | null {
    if (!rawState) return null;
    try {
      const payload = this.jwtService.verify<{
        type?: string;
        redirectUri?: string;
      }>(rawState);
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

  @Get('resolve-domain')
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  resolveDomain(
    @Query('email') email?: string,
    @Query('domain') domain?: string,
  ) {
    return this.authService.resolveDomain(email || domain || '');
  }

  // 🌐 GOOGLE OAUTH: Step 1 - Redirect user to Google consent screen
  @Get('google')
  @UseGuards(GoogleAuthGuard)
  googleAuth() {}

  // 🌐 GOOGLE OAUTH: Step 2 - Callback after user approves
  @Get('google/callback')
  @UseGuards(GoogleAuthGuard)
  async googleAuthCallback(@Req() req: any, @Res() res: Response) {
    const frontendUrl = sanitizeFrontendUrl(process.env.FRONTEND_URL);
    const nativeRedirect = this.resolveNativeRedirect(
      typeof req.query?.state === 'string' ? req.query.state : undefined,
    );

    try {
      const result = await this.authService.handleGoogleOAuthLogin(req.user);

      // Set cookie on the backend domain
      res.cookie('token', result.accessToken, COOKIE_OPTIONS);

      if (nativeRedirect) {
        const nativeUrl = new URL(nativeRedirect);
        nativeUrl.searchParams.set('token', result.accessToken);
        return res.redirect(nativeUrl.toString());
      }

      // Route through the frontend Next.js cookie bridge to set the cookie on vercel.app
      const targetUrl = new URL('/api/auth/callback', frontendUrl);
      targetUrl.searchParams.set('token', result.accessToken);
      if (result.user?.role) {
        targetUrl.searchParams.set('role', result.user.role);
      }
      if (result.user?.accountType) {
        targetUrl.searchParams.set('accountType', result.user.accountType);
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

  @Get('otp/challenge')
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  getNativeOtpChallenge(@Req() req: Request) {
    return this.authService.issueNativeOtpChallenge(this.extractClientIp(req));
  }

  @Post(['request-otp', 'otp/request'])
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async requestOtp(@Req() req: Request, @Body() dto: RequestOtpDto) {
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

  @Post(['verify-otp', 'otp/verify'])
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async verifyOtp(
    @Body() dto: VerifyOtpDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.verifyOtp(dto);

    if (result.requiresPasswordSetup) {
      const {
        accessToken: _accessToken,
        token: _token,
        ...safeData
      } = result as any;
      return safeData;
    }

    const { accessToken, token: _token, ...safeData } = result as any;

    if (accessToken) {
      res.cookie('token', accessToken, COOKIE_OPTIONS);
    }

    return safeData;
  }

  @Post('password/set')
  @HttpCode(HttpStatus.OK)
  async setPassword(
    @Body() dto: SetPasswordDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.setPassword(dto);

    if (result.accessToken) {
      res.cookie('token', result.accessToken, COOKIE_OPTIONS);
    }

    const {
      accessToken: _accessToken,
      token: _token,
      ...safeData
    } = result as any;
    return safeData;
  }

  @Post('password/reset')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async resetPassword(
    @Body() dto: ResetPasswordDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.resetPassword(dto);

    if (result.accessToken) {
      res.cookie('token', result.accessToken, COOKIE_OPTIONS);
    }

    const {
      accessToken: _accessToken,
      token: _token,
      ...safeData
    } = result as any;
    return safeData;
  }

  @Post('login')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.login(dto);

    if (result.accessToken) {
      res.cookie('token', result.accessToken, COOKIE_OPTIONS);
    }

    const {
      accessToken: _accessToken,
      token: _token,
      ...safeData
    } = result as any;
    return safeData;
  }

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

  @Post('campus/link/verify')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async verifyLinkCampus(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: LinkCampusVerifyDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { accessToken, ...safeResult } =
      await this.authService.verifyLinkCampus(
        user.sub,
        dto.institutionalEmail,
        dto.otp,
      );

    if (accessToken) {
      res.cookie('token', accessToken, COOKIE_OPTIONS);
    }

    return safeResult;
  }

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
    const { accessToken, token: _token, ...safeData } =
      await this.authService.verifyAndRegister(dto);

    res.cookie('token', accessToken, COOKIE_OPTIONS);

    return safeData;
  }

     @Get('me')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async getProfile(@CurrentUser() user: AuthenticatedUser) {
    const profile = await this.authService.getProfile(
      user.sub,
      user.email,
    );

    return { user: profile };
  }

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
    const ip = req.ip;

    const { accessToken, refreshToken } =
      await this.authService.rotateRefreshToken(
        rawRefreshToken,
        userAgent,
        ip,
      );

    res.cookie('token', accessToken, COOKIE_OPTIONS);
    res.cookie('refresh_token', refreshToken, {
      ...COOKIE_OPTIONS,
      maxAge: 7 * 24 * 60 * 60 * 1000,
      path: '/api/auth/refresh',
    });

    return { success: true, message: 'Session refreshed successfully' };
  }

  @Post('logout-all')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async logoutAllDevices(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.authService.revokeAllUserSessions(user.sub);

    res.clearCookie('token', { path: '/' });
    res.clearCookie('refresh_token', { path: '/api/auth/refresh' });
    res.clearCookie('user_role', { path: '/' });
    res.clearCookie('account_type', { path: '/' });

    return { message: 'Logged out of all active devices successfully' };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie('token', { path: '/' });
    res.clearCookie('user_role', { path: '/' });
    res.clearCookie('account_type', { path: '/' });
    return { message: 'Signed out successfully' };
  }

  @Post('campus/unlink')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async unlinkCampus(
    @CurrentUser() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { accessToken, ...safeResult } =
      await this.authService.unlinkCampus(user.sub);

    if (accessToken) {
      res.cookie('token', accessToken, COOKIE_OPTIONS);
    }

    res.cookie('account_type', 'INDIVIDUAL', {
      ...COOKIE_OPTIONS,
      httpOnly: false,
    });

    return safeResult;
  }

  @Post('switch-mode')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async switchWorkspaceMode(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SwitchWorkspaceModeDto,
  ) {
    return this.authService.switchWorkspaceMode(user.sub, dto);
  }

  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  async listSessions(@CurrentUser() user: AuthenticatedUser) {
    return this.authService.listUserSessions(user.sub);
  }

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