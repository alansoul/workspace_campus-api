/**
 * @file security-audit.service.ts
 * @description In-memory sliding-window security event tracker, PII email masker, and Sentry alert escalator.
 * @architecture Static utility called by HttpExceptionFilter, IAM guards, and upload handlers; emits `[SECURITY_EVENT]` logs and escalates repeated anomalies to `[SECURITY_ALERT]` + Sentry.
 */
import { Logger } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';

/** Categorized security anomaly types tracked across auth, RBAC, throttling, and uploads. */
export type SecurityEventType =
  | 'AUTH_FAILURE'
  | 'ACCESS_DENIED'
  | 'RATE_LIMITED'
  | 'SUSPICIOUS_UPLOAD'
  | 'PRIVILEGE_ESCALATION'
  | 'TOKEN_INVALID';

/** Payload passed when recording a security event. */
export interface SecurityEventInput {
  type: SecurityEventType;
  ip?: string;
  actor?: string;
  route?: string;
  details?: string;
}

/** Fixed-window counter bucket for a single `(eventType, actor/ip)` key. */
interface Bucket {
  count: number;
  resetAt: number;
}

/** 5-minute aggregation window per actor/IP bucket. */
const WINDOW_MS = 5 * 60 * 1000;
/** Hard cap on tracked buckets so flood attacks cannot exhaust process memory. */
const MAX_BUCKETS = 2000;

/** Event count within `WINDOW_MS` that triggers an escalated security alert. */
const ALERT_THRESHOLDS: Record<SecurityEventType, number> = {
  AUTH_FAILURE: 5,
  ACCESS_DENIED: 5,
  RATE_LIMITED: 3,
  SUSPICIOUS_UPLOAD: 2,
  PRIVILEGE_ESCALATION: 1,
  TOKEN_INVALID: 5,
};

/**
 * Masks an email address before writing to application logs so PII is redacted.
 */
export function maskEmail(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const atIndex = trimmed.indexOf('@');
  // Return full redaction if the string is not a valid email shape.
  if (atIndex <= 0) {
    return '***';
  }
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  // Keep at most the first two characters of the local part for operator correlation.
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

/**
 * Emits structured [SECURITY_EVENT] warnings and escalates repeated anomalies
 * to [SECURITY_ALERT] + Sentry so operators detect probing and abuse early.
 */
export class SecurityAuditService {
  private static readonly logger = new Logger('SecurityAudit');
  private static readonly buckets = new Map<string, Bucket>();

  /**
   * Clears in-memory event buckets between unit test runs.
   */
  static resetForTests(): void {
    this.buckets.clear();
  }

  /**
   * Records a security event, logs a masked warning, and escalates to Sentry when thresholds are crossed.
   */
  static recordEvent(event: SecurityEventInput): {
    count: number;
    alerted: boolean;
  } {
    const now = Date.now();
    // Step 1: Remove expired buckets once the map grows, then increment this key's active window.
    this.pruneExpired(now);

    const key = `${event.type}:${event.ip || event.actor || 'unknown'}`;
    const existing = this.buckets.get(key);
    const bucket: Bucket =
      existing && existing.resetAt > now
        ? { count: existing.count + 1, resetAt: existing.resetAt }
        : { count: 1, resetAt: now + WINDOW_MS };

    // Step 2: Evict the oldest bucket when at capacity to bound memory under IP-spoofing floods.
    if (this.buckets.size >= MAX_BUCKETS && !this.buckets.has(key)) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey) {
        this.buckets.delete(oldestKey);
      }
    }
    this.buckets.set(key, bucket);

    // Step 3: Mask actor email PII and emit a structured warning line for log aggregation.
    const safeActor = event.actor ? maskEmail(event.actor) : undefined;
    const summary = [
      `type=${event.type}`,
      `count=${bucket.count}`,
      event.route ? `route=${event.route}` : null,
      event.ip ? `ip=${event.ip}` : null,
      safeActor ? `actor=${safeActor}` : null,
      event.details ? `details=${event.details}` : null,
    ]
      .filter(Boolean)
      .join(' ');

    this.logger.warn(`[SECURITY_EVENT] ${summary}`);

    // Step 4: Escalate on the first threshold crossing and every multiple thereafter to reduce alert noise.
    const threshold = ALERT_THRESHOLDS[event.type];
    const alerted =
      bucket.count === threshold ||
      (bucket.count > threshold && bucket.count % threshold === 0);

    if (alerted) {
      this.logger.error(`[SECURITY_ALERT] Threshold reached: ${summary}`);
      if (process.env.SENTRY_DSN) {
        Sentry.captureMessage(`[SECURITY_ALERT] ${event.type}`, {
          level: 'warning',
          tags: {
            securityEvent: event.type,
            route: event.route || 'unknown',
          },
          extra: {
            count: bucket.count,
            ip: event.ip,
            actor: safeActor,
            details: event.details,
          },
        });
      }
    }

    return { count: bucket.count, alerted };
  }

  /**
   * Sweeps expired buckets once the map passes 250 entries.
   */
  private static pruneExpired(now: number): void {
    // Why: Skip O(n) scans while the map is small so normal traffic stays fast.
    if (this.buckets.size < 250) {
      return;
    }
    for (const [k, v] of this.buckets.entries()) {
      if (v.resetAt <= now) {
        this.buckets.delete(k);
      }
    }
  }
}
