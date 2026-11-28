import { describe, it, expect, vi, afterEach } from 'vitest';
import { MailService } from '../../../../src/modules/iam/services/mail.service.js';
import { OtpService } from '../../../../src/modules/iam/services/otp.service.js';
import { AuthService } from '../../../../src/modules/iam/services/auth.service.js';
import { JwtService } from '@nestjs/jwt';

describe('MailService & OtpService OTP delivery', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('always delivers OTP to actual recipient in production even with resend.dev sender', async () => {
    process.env.NODE_ENV = 'production';
    process.env.EMAIL_FROM = 'Northstar Workspace <onboarding@resend.dev>';
    process.env.DEV_OVERRIDE_EMAIL = 'dev-only@example.com';
    delete process.env.RESEND_API_KEY;
    delete process.env.BREVO_API_KEY;
    delete process.env.GMAIL_WEBHOOK_URL;
    delete process.env.GMAIL_USER;
    delete process.env.GMAIL_APP_PASSWORD;

    const mailService = new MailService();
    const sendSpy = vi.fn().mockResolvedValue({ data: { id: 'msg-1' }, error: null });
    (mailService as any).resend = { emails: { send: sendSpy } };

    const ok = await mailService.sendVerificationOtp('student@iiitnr.edu.in', '654321');
    expect(ok).toBe(true);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'student@iiitnr.edu.in',
        subject: '654321 is your Northstar Workspace verification code',
      }),
    );
  });

  it('routes OTP to DEV_OVERRIDE_EMAIL only in non-production sandbox mode', async () => {
    process.env.NODE_ENV = 'development';
    process.env.EMAIL_FROM = 'Northstar Workspace <onboarding@resend.dev>';
    process.env.DEV_OVERRIDE_EMAIL = 'dev-only@example.com';
    delete process.env.RESEND_API_KEY;
    delete process.env.BREVO_API_KEY;
    delete process.env.GMAIL_WEBHOOK_URL;
    delete process.env.GMAIL_USER;
    delete process.env.GMAIL_APP_PASSWORD;

    const mailService = new MailService();
    const sendSpy = vi.fn().mockResolvedValue({ data: { id: 'msg-2' }, error: null });
    (mailService as any).resend = { emails: { send: sendSpy } };

    const ok = await mailService.sendVerificationOtp('student@iiitnr.edu.in', '123456');
    expect(ok).toBe(true);
    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'dev-only@example.com',
      }),
    );
  });

  it('delivers directly to any user via Gmail SMTP without custom domain or Resend sandbox override', async () => {
    process.env.NODE_ENV = 'production';
    process.env.GMAIL_USER = 'northstar.sender@gmail.com';
    process.env.GMAIL_APP_PASSWORD = 'abcd efgh ijkl mnop';
    process.env.EMAIL_FROM = 'Northstar Workspace <onboarding@resend.dev>';

    const mailService = new MailService();
    const smtpSpy = vi.fn().mockResolvedValue({ messageId: 'smtp-1' });
    (mailService as any).smtpTransporter = { sendMail: smtpSpy };

    const ok = await mailService.sendVerificationOtp('otheruser@gmail.com', '789012');
    expect(ok).toBe(true);
    expect(smtpSpy).toHaveBeenCalledTimes(1);
    expect(smtpSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'Northstar Workspace <northstar.sender@gmail.com>',
        to: 'otheruser@gmail.com',
        subject: '789012 is your Northstar Workspace verification code',
      }),
    );
  });

  it('dispatches OTP email exactly once per requestOtp call and clears cooldown if delivery fails', async () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;

    const mailServiceMock = {
      sendVerificationOtp: vi.fn().mockResolvedValue(true),
    };
    const otpService = new OtpService(mailServiceMock as any);

    const prismaMock = {
      universityDomain: { findFirst: vi.fn().mockResolvedValue(null) },
      user: { findFirst: vi.fn().mockResolvedValue(null) },
    };

    const authService = new AuthService(
      prismaMock as any,
      {} as any,
      otpService,
      new JwtService({ secret: 'test' }),
    );

    await authService.requestOtp({
      email: 'alice@gmail.com',
      purpose: 'REGISTER',
    });
    expect(mailServiceMock.sendVerificationOtp).toHaveBeenCalledTimes(1);
    expect(mailServiceMock.sendVerificationOtp).toHaveBeenCalledWith(
      'alice@gmail.com',
      expect.stringMatching(/^\d{6}$/),
    );

    // Failure rolls back OTP and cooldown so user can retry immediately
    mailServiceMock.sendVerificationOtp.mockRejectedValueOnce(new Error('Resend 403'));
    await expect(
      otpService.generateAndSaveOtp('bob@gmail.com', 'REGISTER'),
    ).rejects.toThrow('Failed to deliver verification email');

    mailServiceMock.sendVerificationOtp.mockResolvedValueOnce(true);
    await expect(
      otpService.generateAndSaveOtp('bob@gmail.com', 'REGISTER'),
    ).resolves.toMatch(/^\d{6}$/);
  });

  it('prefers Brevo HTTPS API (port 443) over SMTP so Render Free Tier never times out', async () => {
    process.env.NODE_ENV = 'production';
    process.env.BREVO_API_KEY = 'xkeysib-test';
    process.env.BREVO_FROM_EMAIL = 'northstar.sender@gmail.com';
    process.env.GMAIL_USER = 'northstar.sender@gmail.com';
    process.env.GMAIL_APP_PASSWORD = 'abcd efgh';

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ messageId: 'brevo-1' }), { status: 201 }),
      );

    const mailService = new MailService();
    const ok = await mailService.sendVerificationOtp('other@gmail.com', '246810');
    expect(ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.brevo.com/v3/smtp/email',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(mailService.getTransportStatus().activeProvider).toBe('brevo-https');
  });

  it('falls back to Resend HTTPS API when SMTP times out on blocked Render ports', async () => {
    process.env.NODE_ENV = 'production';
    process.env.GMAIL_USER = 'northstar.sender@gmail.com';
    process.env.GMAIL_APP_PASSWORD = 'abcd efgh';
    delete process.env.BREVO_API_KEY;
    delete process.env.GMAIL_WEBHOOK_URL;
    delete process.env.RESEND_API_KEY;

    const mailService = new MailService();
    (mailService as any).smtpTransporter = {
      sendMail: vi.fn().mockRejectedValue(new Error('Connection timeout')),
    };
    const resendSpy = vi.fn().mockResolvedValue({ data: { id: 'resend-fallback' }, error: null });
    (mailService as any).resend = { emails: { send: resendSpy } };

    const ok = await mailService.sendVerificationOtp('alansoul796@gmail.com', '135790');
    expect(ok).toBe(true);
    expect(resendSpy).toHaveBeenCalledTimes(1);
  });

  it('falls back to Resend HTTPS API when Brevo returns 401 unauthorised_ips', async () => {
    process.env.NODE_ENV = 'production';
    process.env.BREVO_API_KEY = 'xkeysib-test';
    process.env.BREVO_FROM_EMAIL = 'northstar.sender@gmail.com';
    delete process.env.SMTP_HOST;
    delete process.env.GMAIL_USER;
    delete process.env.GMAIL_APP_PASSWORD;

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ code: 'unauthorized', message: 'authorised_ips' }), {
        status: 401,
      }),
    );

    const mailService = new MailService();
    const resendSpy = vi.fn().mockResolvedValue({ data: { id: 'resend-after-brevo' }, error: null });
    (mailService as any).resend = { emails: { send: resendSpy } };

    const ok = await mailService.sendVerificationOtp('alansoul796@gmail.com', '998877');
    expect(ok).toBe(true);
    expect(resendSpy).toHaveBeenCalledTimes(1);
  });
});
