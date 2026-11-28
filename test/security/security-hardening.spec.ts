import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ForbiddenException, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  maskEmail,
  SecurityAuditService,
} from '../../src/common/security/security-audit.service.js';
import { HttpExceptionFilter } from '../../src/common/filters/http-exception.filter.js';
import { RolesGuard } from '../../src/modules/iam/guards/roles.guard.js';
import { MailService } from '../../src/modules/iam/services/mail.service.js';
import { OtpService } from '../../src/modules/iam/services/otp.service.js';

describe('API Security Hardening', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    SecurityAuditService.resetForTests();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('masks email addresses before logging', () => {
    expect(maskEmail('alansoul796@gmail.com')).toBe('al***@gmail.com');
    expect(maskEmail('a@edu.in')).toBe('a***@edu.in');
    expect(maskEmail('invalid')).toBe('***');
  });

  it('never logs plaintext OTPs in production across OtpService and MailService', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.BREVO_API_KEY;
    delete process.env.GMAIL_WEBHOOK_URL;
    delete process.env.RESEND_API_KEY;
    delete process.env.GMAIL_USER;
    delete process.env.GMAIL_APP_PASSWORD;

    const logSpy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    const mailService = new MailService();
    (mailService as any).resend = {
      emails: { send: vi.fn().mockResolvedValue({ data: { id: 'ok' }, error: null }) },
    };

    const otpService = new OtpService(mailService);
    const otp = await otpService.generateAndSaveOtp('student@iiitnr.edu.in', 'LOGIN');

    const loggedText = logSpy.mock.calls.map((c) => String(c[0])).join('\n');
    expect(loggedText).not.toContain(otp);
    expect(loggedText).not.toContain('student@iiitnr.edu.in');
    expect(loggedText).toContain('st***@iiitnr.edu.in');
  });

  it('masks unhandled internal 500 error details in production', () => {
    process.env.NODE_ENV = 'production';
    const filter = new HttpExceptionFilter();

    const jsonMock = vi.fn();
    const statusMock = vi.fn().mockReturnValue({ json: jsonMock });
    const hostMock: any = {
      switchToHttp: () => ({
        getResponse: () => ({ status: statusMock }),
        getRequest: () => ({
          method: 'GET',
          url: '/api/health',
          ip: '127.0.0.1',
          requestId: 'req-sec-1',
        }),
      }),
    };

    filter.catch(new Error('SELECT * FROM secret_table failed'), hostMock);

    expect(statusMock).toHaveBeenCalledWith(500);
    expect(jsonMock).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 500,
        message: 'Internal server error',
        requestId: 'req-sec-1',
      }),
    );
  });

  it('raises security alerts on privilege escalation attempts and repeated auth failures', () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});

    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(['ADMIN']),
    } as unknown as Reflector;
    const guard = new RolesGuard(reflector);

    const ctx: any = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          ip: '203.0.113.10',
          originalUrl: '/api/admin/overview',
          user: { sub: 'u1', email: 'student@gmail.com', role: 'STUDENT' },
        }),
      }),
    };

    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('PRIVILEGE_ESCALATION'));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('[SECURITY_ALERT]'));

    for (let i = 1; i <= 5; i += 1) {
      const res = SecurityAuditService.recordEvent({
        type: 'AUTH_FAILURE',
        ip: '203.0.113.99',
        route: '/api/auth/login',
      });
      expect(res.alerted).toBe(i === 5);
    }
  });
});
