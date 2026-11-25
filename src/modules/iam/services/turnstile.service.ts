import { ForbiddenException, Injectable, Logger } from '@nestjs/common';

interface TurnstileSiteverifyResponse {
  success: boolean;
  action?: string;
  hostname?: string;
  'error-codes'?: string[];
}

@Injectable()
export class TurnstileService {
  private readonly logger = new Logger(TurnstileService.name);

  private getExpectedHostnames(): Set<string> {
    return new Set(
      (process.env.TURNSTILE_HOSTNAMES ?? '')
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean),
    );
  }

  /**
   * Verifies a single-use Cloudflare Turnstile token server-side against siteverify.
   * Fails closed in production if TURNSTILE_SECRET or TURNSTILE_HOSTNAMES is unconfigured.
   */
  async verifyToken(
    token: string | undefined,
    expectedAction: string,
    remoteIp?: string,
  ): Promise<void> {
    const secret = process.env.TURNSTILE_SECRET?.trim();
    const isProd = process.env.NODE_ENV === 'production';

    if (!secret) {
      if (isProd) {
        this.logger.error('TURNSTILE_SECRET is missing in production.');
        throw new ForbiddenException('Human verification is unavailable.');
      }
      this.logger.warn(
        'TURNSTILE_SECRET not configured in non-production; skipping Turnstile check.',
      );
      return;
    }

    const expectedHostnames = this.getExpectedHostnames();
    if (
      expectedHostnames.size === 0 ||
      typeof token !== 'string' ||
      token.length === 0 ||
      token.length > 2048
    ) {
      throw new ForbiddenException(
        'Human verification failed. Please complete the verification check.',
      );
    }

    const params = new URLSearchParams({
      secret,
      response: token,
    });
    if (remoteIp) {
      params.set('remoteip', remoteIp);
    }

    let result: TurnstileSiteverifyResponse;
    try {
      const response = await fetch(
        'https://challenges.cloudflare.com/turnstile/v0/siteverify',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          signal: AbortSignal.timeout(10_000),
          body: params,
        },
      );
      if (!response.ok) {
        throw new Error(`siteverify returned HTTP ${response.status}`);
      }
      result = (await response.json()) as TurnstileSiteverifyResponse;
    } catch (err) {
      this.logger.warn(
        `Turnstile siteverify request failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new ForbiddenException(
        'Human verification failed. Please try again.',
      );
    }

    const verifiedHostname = result.hostname?.toLowerCase() ?? '';
    if (
      result.success !== true ||
      result.action !== expectedAction ||
      !expectedHostnames.has(verifiedHostname)
    ) {
      this.logger.warn(
        `Turnstile rejected (action=${result.action}, expected=${expectedAction}, host=${verifiedHostname}, codes=${(result['error-codes'] ?? []).join(',')})`,
      );
      throw new ForbiddenException(
        'Human verification failed. Please refresh the check and try again.',
      );
    }
  }
}
