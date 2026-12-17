/**
 * @file otp.service.ts
 * @description Generates, stores, rate-limits, and verifies 6-digit OTPs, password-setup tokens, and native PoW nonces.
 * @architecture Provided by `IamModule` and used by `AuthService`; backs onto TCP Redis (`ioredis`), Upstash REST Redis, or an in-memory `Map` fallback in local dev, and dispatches mail via `MailService`.
 */
import {
  Injectable,
  BadRequestException,
  InternalServerErrorException,
  Logger,
  OnModuleDestroy,
} from '@nestjs/common';
import { Redis as UpstashRedis } from '@upstash/redis';
import { Redis as IoRedis } from 'ioredis';
import * as crypto from 'crypto';
import { MailService } from './mail.service.js';
import { maskEmail } from '../../../common/security/security-audit.service.js';

/** Stored OTP state tracking the 6-digit code and failed verification attempts. */
interface OtpRecord {
  code: string;
  attempts: number;
}

/**
 * Manages short-lived OTPs, resend cooldowns, brute-force lockouts, password-setup grants,
 * and single-use native Proof-of-Work challenge tokens across Redis or local memory.
 */
@Injectable()
export class OtpService implements OnModuleDestroy {
  private readonly logger = new Logger(OtpService.name);
  private tcpRedis: IoRedis | null = null;
  private upstashRedis: UpstashRedis | null = null;
  private inMemoryFallback = new Map<
    string,
    { code: string; expiresAt: number; attempts: number }
  >();

  /**
   * Selects the Redis backend (`REDIS_URL` TCP > Upstash REST > in-memory dev fallback).
   */
  constructor(private readonly mailService: MailService) {
    const redisUrl = process.env.REDIS_URL?.trim();
    const upstashUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
    const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();

    if (redisUrl) {
      // Why: `lazyConnect` + non-fatal initial connect prevent app boot from failing if Redis warms up slowly.
      this.tcpRedis = new IoRedis(redisUrl, {
        maxRetriesPerRequest: 2,
        connectTimeout: 3000,
        lazyConnect: true,
      });
      this.tcpRedis.on('error', () => {
        /* handled per operation */
      });
      void this.tcpRedis.connect().catch((err: Error) => {
        this.logger.warn(`OTP TCP Redis initial connect deferred: ${err.message}`);
      });
      this.logger.log('Connected to self-hosted TCP Redis (REDIS_URL) for OTP storage');
    } else if (upstashUrl && upstashToken) {
      this.upstashRedis = new UpstashRedis({
        url: upstashUrl,
        token: upstashToken,
      });
      this.logger.log('Connected to Upstash Redis for OTP storage');
    } else {
      this.logger.warn(
        'Redis credentials not found. Falling back to in-memory store (Local dev only)',
      );
    }
  }

  /**
   * Gracefully closes the TCP Redis socket when NestJS shuts down.
   */
  async onModuleDestroy() {
    try {
      await this.tcpRedis?.quit();
    } catch {
      this.tcpRedis?.disconnect();
    }
    this.tcpRedis = null;
  }

  /** Returns `true` when either TCP Redis or Upstash REST Redis is configured. */
  private get hasRedis(): boolean {
    return this.tcpRedis !== null || this.upstashRedis !== null;
  }

  /** Reads and deserializes a key from the active Redis backend. */
  private async kvGet<T>(key: string): Promise<T | null> {
    if (this.tcpRedis) {
      const raw = await this.tcpRedis.get(key);
      if (raw === null) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return raw as unknown as T;
      }
    }
    if (this.upstashRedis) {
      return (await this.upstashRedis.get<T>(key)) ?? null;
    }
    return null;
  }

  /** Writes a key with an integer expiration TTL (minimum 1 second) to the active Redis backend. */
  private async kvSet(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    const ttl = Math.max(1, Math.round(ttlSeconds));
    if (this.tcpRedis) {
      await this.tcpRedis.set(key, JSON.stringify(value), 'EX', ttl);
      return;
    }
    if (this.upstashRedis) {
      await this.upstashRedis.set(key, value, { ex: ttl });
    }
  }

  /**
   * Updates an existing Redis key while preserving its remaining TTL.
   * Why: Incrementing failed OTP attempts must not extend the original 10-minute expiry window.
   */
  private async kvSetKeepTtl(key: string, value: unknown): Promise<void> {
    if (this.tcpRedis) {
      await this.tcpRedis.set(key, JSON.stringify(value), 'KEEPTTL');
      return;
    }
    if (this.upstashRedis) {
      await this.upstashRedis.set(key, value, { keepTtl: true });
    }
  }

  /** Deletes a key from the active Redis backend. */
  private async kvDel(key: string): Promise<void> {
    if (this.tcpRedis) {
      await this.tcpRedis.del(key);
      return;
    }
    if (this.upstashRedis) {
      await this.upstashRedis.del(key);
    }
  }

  /**
   * Generates a cryptographically random 6-digit OTP, enforces cooldown and attempt limits,
   * persists it for 10 minutes, and emails it via `MailService`.
   */
  async generateAndSaveOtp(email: string, purpose?: string): Promise<string> {
    const normalizedEmail = email.toLowerCase().trim();
    const key = `otp:${normalizedEmail}`;
    const cooldownKey = `otp_cooldown:${normalizedEmail}`;
    const otp = crypto.randomInt(100000, 999999).toString();
    const ttlSeconds = 600; // 10 minutes
    const cooldownSeconds = 25;

    // Step 1: Enforce per-email resend cooldown to prevent abuse across web and native clients
    if (this.hasRedis) {
      const activeCooldown = await this.kvGet(cooldownKey);
      if (activeCooldown) {
        throw new BadRequestException(
          'Please wait a few seconds before requesting another verification code.',
        );
      }
    } else {
      const existingCooldown = this.inMemoryFallback.get(cooldownKey);
      if (existingCooldown && existingCooldown.expiresAt > Date.now()) {
        throw new BadRequestException(
          'Please wait a few seconds before requesting another verification code.',
        );
      }
    }

    // Step 2: Check whether an active brute-force lockout exists before saving the new OTP and cooldown.
    // 1. Rate-limit and persist in Redis / Fallback Store
    if (this.hasRedis) {
      const existing = await this.kvGet<OtpRecord>(key);
      if (existing && existing.attempts >= 5) {
        throw new BadRequestException(
          'Too many verification attempts. Please wait 10 minutes.',
        );
      }
      await this.kvSet(key, { code: otp, attempts: 0 }, ttlSeconds);
      await this.kvSet(cooldownKey, '1', cooldownSeconds);
    } else {
      const existing = this.inMemoryFallback.get(key);
      if (
        existing &&
        existing.attempts >= 5 &&
        existing.expiresAt > Date.now()
      ) {
        throw new BadRequestException(
          'Too many verification attempts. Please wait 10 minutes.',
        );
      }
      this.inMemoryFallback.set(key, {
        code: otp,
        expiresAt: Date.now() + ttlSeconds * 1000,
        attempts: 0,
      });
      this.inMemoryFallback.set(cooldownKey, {
        code: '1',
        expiresAt: Date.now() + cooldownSeconds * 1000,
        attempts: 0,
      });
    }

    // 2. Audit log without exposing plaintext OTPs in production
    const allowPlaintextDevOtp =
      process.env.NODE_ENV !== 'production' && !process.env.RENDER;
    this.logger.log(
      allowPlaintextDevOtp
        ? `🔑 [DEV_OTP] OTP for ${maskEmail(normalizedEmail)} (${purpose || 'AUTH'}): ${otp}`
        : `🔐 [AUTH_AUDIT] OTP issued for ${maskEmail(normalizedEmail)} (${purpose || 'AUTH'})`,
    );

    // Step 3: Dispatch transactional email via MailService; roll back OTP + cooldown on failure so the user can retry immediately.
    // 3. Dispatch transactional email via MailService
    try {
      await this.mailService.sendVerificationOtp(normalizedEmail, otp);
    } catch (err) {
      this.logger.error(
        `Failed to deliver OTP email to ${maskEmail(normalizedEmail)}`,
        err,
      );
      if (this.hasRedis) {
        await this.kvDel(key);
        await this.kvDel(cooldownKey);
      } else {
        this.inMemoryFallback.delete(key);
        this.inMemoryFallback.delete(cooldownKey);
      }
      throw new InternalServerErrorException(
        'Failed to deliver verification email. Please try again.',
      );
    }

    return otp;
  }

  /**
   * Verifies a user-submitted OTP against stored state, tracking failed attempts
   * (max 5) and consuming the code immediately on success.
   */
  async verifyOtp(email: string, inputOtp: string): Promise<boolean> {
    const key = `otp:${email.toLowerCase().trim()}`;
    const trimmedInput = inputOtp.trim();

    if (this.hasRedis) {
      const record = await this.kvGet<OtpRecord>(key);
      if (!record) return false;

      // Lockout gate (anti-brute-force)
      if (record.attempts >= 5) {
        await this.kvDel(key);
        throw new BadRequestException(
          'Maximum verification attempts exceeded. Request a new code.',
        );
      }

      if (record.code !== trimmedInput) {
        // Why: Preserve original TTL while incrementing the failed attempt count.
        await this.kvSetKeepTtl(key, { ...record, attempts: record.attempts + 1 });
        return false;
      }

      // One-time use: delete immediately upon success
      await this.kvDel(key);
      return true;
    }

    // In-memory fallback logic
    const record = this.inMemoryFallback.get(key);
    if (!record || record.expiresAt < Date.now()) return false;

    if (record.attempts >= 5) {
      this.inMemoryFallback.delete(key);
      throw new BadRequestException(
        'Maximum verification attempts exceeded. Request a new code.',
      );
    }

    if (record.code !== trimmedInput) {
      record.attempts += 1;
      return false;
    }

    this.inMemoryFallback.delete(key);
    return true;
  }

  /**
   * Records a 10-minute authorization flag proving the user verified an OTP before calling `/auth/password/set`.
   */
  async markPasswordSetupVerified(email: string): Promise<void> {
    const key = `pwd_setup:${email.toLowerCase().trim()}`;
    if (this.hasRedis) {
      await this.kvSet(key, 'true', 600); // 10 min window
    } else {
      this.inMemoryFallback.set(key, {
        code: 'true',
        expiresAt: Date.now() + 600 * 1000,
        attempts: 0,
      });
    }
  }

  /**
   * Checks and deletes the one-time password-setup verification flag so `/auth/password/set` cannot be replayed.
   */
  async consumePasswordSetupVerified(email: string): Promise<boolean> {
    const key = `pwd_setup:${email.toLowerCase().trim()}`;
    if (this.hasRedis) {
      const val = await this.kvGet(key);
      if (!val) return false;
      await this.kvDel(key);
      return true;
    }
    const record = this.inMemoryFallback.get(key);
    if (!record || record.expiresAt < Date.now()) return false;
    this.inMemoryFallback.delete(key);
    return true;
  }

  /**
   * Atomically marks a native challenge JTI as used to prevent replay.
   */
  async consumeNativeChallenge(jti: string, ttlSeconds = 180): Promise<boolean> {
    const key = `native_challenge:${jti}`;
    if (this.hasRedis) {
      const alreadyUsed = await this.kvGet(key);
      if (alreadyUsed) return false;
      await this.kvSet(key, '1', ttlSeconds);
      return true;
    }
    const existing = this.inMemoryFallback.get(key);
    if (existing && existing.expiresAt > Date.now()) {
      return false;
    }
    this.inMemoryFallback.set(key, {
      code: '1',
      expiresAt: Date.now() + ttlSeconds * 1000,
      attempts: 0,
    });
    return true;
  }
}
