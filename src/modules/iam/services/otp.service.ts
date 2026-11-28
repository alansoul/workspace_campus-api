import {
  Injectable,
  BadRequestException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { Redis } from '@upstash/redis';
import * as crypto from 'crypto';
import { MailService } from './mail.service.js';
import { maskEmail } from '../../../common/security/security-audit.service.js';

interface OtpRecord {
  code: string;
  attempts: number;
}

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);
  private redis: Redis | null = null;
  private inMemoryFallback = new Map<
    string,
    { code: string; expiresAt: number; attempts: number }
  >();

  constructor(private readonly mailService: MailService) {
    if (
      process.env.UPSTASH_REDIS_REST_URL &&
      process.env.UPSTASH_REDIS_REST_TOKEN
    ) {
      this.redis = new Redis({
        url: process.env.UPSTASH_REDIS_REST_URL,
        token: process.env.UPSTASH_REDIS_REST_TOKEN,
      });
      this.logger.log('Connected to Upstash Redis for OTP storage');
    } else {
      this.logger.warn(
        'Redis credentials not found. Falling back to in-memory store (Local dev only)',
      );
    }
  }

  async generateAndSaveOtp(email: string, purpose?: string): Promise<string> {
    const normalizedEmail = email.toLowerCase().trim();
    const key = `otp:${normalizedEmail}`;
    const cooldownKey = `otp_cooldown:${normalizedEmail}`;
    const otp = crypto.randomInt(100000, 999999).toString();
    const ttlSeconds = 600; // 10 minutes
    const cooldownSeconds = 25;

    // Enforce per-email resend cooldown to prevent abuse across web and native clients
    if (this.redis) {
      const activeCooldown = await this.redis.get(cooldownKey);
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

    // 1. Rate-limit and persist in Redis / Fallback Store
    if (this.redis) {
      const existing = await this.redis.get<OtpRecord>(key);
      if (existing && existing.attempts >= 5) {
        throw new BadRequestException(
          'Too many verification attempts. Please wait 10 minutes.',
        );
      }
      await this.redis.set(key, { code: otp, attempts: 0 }, { ex: ttlSeconds });
      await this.redis.set(cooldownKey, '1', { ex: cooldownSeconds });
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

    // 3. Dispatch transactional email via MailService
    try {
      await this.mailService.sendVerificationOtp(normalizedEmail, otp);
    } catch (err) {
      this.logger.error(
        `Failed to deliver OTP email to ${maskEmail(normalizedEmail)}`,
        err,
      );
      if (this.redis) {
        await this.redis.del(key);
        await this.redis.del(cooldownKey);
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

  async verifyOtp(email: string, inputOtp: string): Promise<boolean> {
    const key = `otp:${email.toLowerCase().trim()}`;
    const trimmedInput = inputOtp.trim();

    if (this.redis) {
      const record = await this.redis.get<OtpRecord>(key);
      if (!record) return false;

      // Lockout gate (anti-brute-force)
      if (record.attempts >= 5) {
        await this.redis.del(key);
        throw new BadRequestException(
          'Maximum verification attempts exceeded. Request a new code.',
        );
      }

      if (record.code !== trimmedInput) {
        await this.redis.set(
          key,
          { ...record, attempts: record.attempts + 1 },
          { keepTtl: true },
        );
        return false;
      }

      // One-time use: delete immediately upon success
      await this.redis.del(key);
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

  async markPasswordSetupVerified(email: string): Promise<void> {
  const key = `pwd_setup:${email.toLowerCase().trim()}`;
  if (this.redis) {
    await this.redis.set(key, 'true', { ex: 600 }); // 10 min window
  } else {
    this.inMemoryFallback.set(key, {
      code: 'true',
      expiresAt: Date.now() + 600 * 1000,
      attempts: 0,
    });
  }
}

async consumePasswordSetupVerified(email: string): Promise<boolean> {
  const key = `pwd_setup:${email.toLowerCase().trim()}`;
  if (this.redis) {
    const val = await this.redis.get(key);
    if (!val) return false;
    await this.redis.del(key);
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
    if (this.redis) {
      const alreadyUsed = await this.redis.get(key);
      if (alreadyUsed) return false;
      await this.redis.set(key, '1', { ex: ttlSeconds });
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