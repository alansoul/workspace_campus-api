/**
 * @file mail.service.ts
 * @description Multi-provider transactional email service for sending OTP verification emails with HTTPS-first failover.
 * @architecture Exported by `IamModule` and injected into `OtpService`; cascades across Brevo HTTPS, Gmail Webhook, Resend, and SMTP.
 */
// campus-api/src/modules/iam/services/mail.service.ts
import { Injectable, Logger } from '@nestjs/common';
import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { Resend } from 'resend';
import { maskEmail } from '../../../common/security/security-audit.service.js';

/**
 * Parses an RFC-5322 style `"Display Name <user@domain>"` address into separate name and email fields.
 */
function parseEmailAddress(raw: string): { name: string; email: string } {
  const match = raw.match(/^\s*(?:"?([^"<]+)"?\s*)?<([^>]+)>\s*$/);
  if (match) {
    return {
      name: (match[1] || 'Northstar Workspace').trim(),
      email: match[2].trim(),
    };
  }
  return { name: 'Northstar Workspace', email: raw.trim() };
}

/**
 * Dispatches verification emails using an ordered fallback chain of HTTPS APIs and SMTP transports.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly resend: Resend | null = null;
  private readonly smtpTransporter: Transporter | null = null;
  private readonly brevoApiKey: string | null = null;
  private readonly brevoSenderEmail: string | null = null;
  private readonly gmailWebhookUrl: string | null = null;
  private readonly gmailWebhookSecret: string | null = null;
  private readonly hasVerifiedResendDomain: boolean = false;
  private readonly fromEmail: string;

  /**
   * Initializes all configured email providers (Brevo, Gmail Webhook, SMTP, Resend) and resolves the sender address.
   */
  constructor() {
    // Step 1: Read optional provider credentials from environment variables.
    const brevoKey = process.env.BREVO_API_KEY?.trim();
    const webhookUrl = process.env.GMAIL_WEBHOOK_URL?.trim();
    const webhookSecret = process.env.GMAIL_WEBHOOK_SECRET?.trim();
    const smtpHost = process.env.SMTP_HOST?.trim();
    const smtpUser = process.env.SMTP_USER?.trim();
    const smtpPass = process.env.SMTP_PASS?.trim();
    const gmailUser = process.env.GMAIL_USER?.trim();
    const gmailPass = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, '').trim();
    const resendKey = process.env.RESEND_API_KEY?.trim();

    // Step 2: Configure HTTPS providers first (port 443 works reliably on cloud hosts that block outbound SMTP).
    if (brevoKey) {
      this.brevoApiKey = brevoKey;
      const rawBrevoFrom =
        process.env.BREVO_FROM_EMAIL?.trim() ||
        (process.env.EMAIL_FROM && !process.env.EMAIL_FROM.includes('resend.dev')
          ? parseEmailAddress(process.env.EMAIL_FROM).email
          : gmailUser || smtpUser || '');
      this.brevoSenderEmail = rawBrevoFrom || null;
      this.logger.log('✅ MailService initialized Brevo HTTPS API (port 443)');
    }

    if (webhookUrl) {
      this.gmailWebhookUrl = webhookUrl;
      this.gmailWebhookSecret = webhookSecret || null;
      this.logger.log('✅ MailService initialized HTTPS Gmail Webhook bridge');
    }

    // Step 3: Configure direct SMTP fallback with short timeouts so blocked ports fail fast to the next provider.
    if (smtpHost && smtpUser && smtpPass) {
      const port = Number(process.env.SMTP_PORT || 465);
      const secure = process.env.SMTP_SECURE
        ? process.env.SMTP_SECURE === 'true'
        : port === 465;
      this.smtpTransporter = nodemailer.createTransport({
        host: smtpHost,
        port,
        secure,
        auth: { user: smtpUser, pass: smtpPass },
        connectionTimeout: 6000,
        greetingTimeout: 6000,
        socketTimeout: 8000,
      });
      this.logger.log(`✅ MailService configured SMTP (${smtpHost}:${port})`);
    } else if (gmailUser && gmailPass) {
      this.smtpTransporter = nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: { user: gmailUser, pass: gmailPass },
        connectionTimeout: 6000,
        greetingTimeout: 6000,
        socketTimeout: 8000,
      });
      this.logger.log(`✅ MailService configured Gmail SMTP (${gmailUser})`);
    }

    if (resendKey) {
      this.resend = new Resend(resendKey);
      this.logger.log('✅ MailService initialized Resend HTTPS API');
    }

    // Step 4: Select the best non-sandbox sender identity; `resend.dev` is only used as a last resort.
    const customFrom = process.env.EMAIL_FROM?.trim();
    const hasVerifiedCustomFrom = Boolean(customFrom && !customFrom.includes('resend.dev'));
    this.hasVerifiedResendDomain = Boolean(resendKey && hasVerifiedCustomFrom);
    if (hasVerifiedCustomFrom) {
      this.fromEmail = customFrom!;
    } else if (this.brevoSenderEmail) {
      this.fromEmail = `Northstar Workspace <${this.brevoSenderEmail}>`;
    } else if (gmailUser) {
      this.fromEmail = `Northstar Workspace <${gmailUser}>`;
    } else if (smtpUser) {
      this.fromEmail = `Northstar Workspace <${smtpUser}>`;
    } else {
      this.fromEmail = customFrom || 'Northstar Workspace <onboarding@resend.dev>';
    }

    if (
      !this.brevoApiKey &&
      !this.gmailWebhookUrl &&
      !this.smtpTransporter &&
      !this.resend
    ) {
      this.logger.warn(
        '⚠️ No BREVO_API_KEY, GMAIL_WEBHOOK_URL, SMTP_*, or RESEND_API_KEY found. OTPs will be logged to console only.',
      );
    }
  }

  /**
   * Reports configured mail transports and the highest-priority active provider for diagnostics.
   */
  getTransportStatus() {
    const configuredProviders: string[] = [];
    if (this.brevoApiKey) configuredProviders.push('brevo-https');
    if (this.gmailWebhookUrl) configuredProviders.push('gmail-webhook-https');
    if (this.resend) configuredProviders.push('resend-https');
    if (this.smtpTransporter) configuredProviders.push('smtp');

    // Why: Reflect the same priority order used in `sendVerificationOtp` (`console-only` when nothing is configured).
    const activeProvider = this.brevoApiKey
      ? 'brevo-https'
      : this.gmailWebhookUrl
        ? 'gmail-webhook-https'
        : this.hasVerifiedResendDomain
          ? 'resend-https'
          : this.smtpTransporter
            ? 'smtp'
            : this.resend
              ? 'resend-sandbox'
              : 'console-only';

    return {
      activeProvider,
      configuredProviders,
      fromEmail: this.fromEmail,
    };
  }

  /**
   * Dispatches single-use verification OTP emails prioritizing HTTPS APIs (port 443,
   * never blocked by Render Free Tier) before falling back to short-timeout SMTP.
   */
  async sendVerificationOtp(
    email: string,
    otp: string,
    universityName?: string,
  ): Promise<boolean> {
    const orgTitle = universityName || 'Northstar Workspace';

    // 1. Audit log: never expose plaintext OTPs in production logs
    const allowPlaintextDevOtp =
      process.env.NODE_ENV !== 'production' && !process.env.RENDER;
    this.logger.log(
      allowPlaintextDevOtp
        ? `🔑 [DEV_MAIL_OTP] OTP for ${maskEmail(email)}: ${otp}`
        : `🔐 [MAIL_AUDIT] Dispatching verification OTP to ${maskEmail(email)}`,
    );

    if (
      !this.brevoApiKey &&
      !this.gmailWebhookUrl &&
      !this.smtpTransporter &&
      !this.resend
    ) {
      this.logger.warn(
        `Email dispatch skipped for ${email} (No mail provider configured). Use OTP from terminal.`,
      );
      return false;
    }

    // Step 2: Allow Resend sandbox mode in local dev to redirect mail to a single developer inbox.
    const isDevEnv = process.env.NODE_ENV !== 'production';
    const usingResendSandboxOnly =
      !this.brevoApiKey &&
      !this.gmailWebhookUrl &&
      !this.smtpTransporter &&
      this.fromEmail.includes('resend.dev');

    const recipient =
      usingResendSandboxOnly && isDevEnv && process.env.DEV_OVERRIDE_EMAIL
        ? process.env.DEV_OVERRIDE_EMAIL
        : email;

    const htmlContent = `
    <!DOCTYPE html>
    <html lang="en">
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Verify your Northstar Workspace account</title>
        <style>
          body { margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f8fafc; color: #1e293b; }
          .wrapper { max-width: 560px; margin: 40px auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 20px; overflow: hidden; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05); }
          .header { background: #0b57d0; padding: 32px 28px; text-align: center; color: #ffffff; }
          .header h1 { margin: 0; font-size: 22px; font-weight: 600; letter-spacing: -0.02em; }
          .header p { margin: 6px 0 0 0; font-size: 13px; opacity: 0.9; }
          .content { padding: 36px 32px; }
          .greeting { font-size: 15px; font-weight: 600; color: #0f172a; margin-bottom: 12px; }
          .desc { font-size: 14px; color: #475569; line-height: 1.6; margin: 0 0 28px 0; }
          .otp-card { background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 14px; padding: 22px; text-align: center; margin-bottom: 28px; }
          .otp-code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 36px; font-weight: 700; letter-spacing: 8px; color: #0b57d0; display: inline-block; }
          .notice { font-size: 12px; color: #64748b; line-height: 1.5; margin-bottom: 8px; }
          .footer { background: #f8fafc; border-top: 1px solid #e2e8f0; padding: 20px; text-align: center; font-size: 11px; color: #94a3b8; }
        </style>
      </head>
      <body>
        <div class="wrapper">
          <div class="header">
            <h1>${orgTitle}</h1>
            <p>Account Security Verification</p>
          </div>
          <div class="content">
            <div class="greeting">Hello,</div>
            <p class="desc">
              Use the single-use 6-digit verification code below to verify <strong>${email}</strong>:
            </p>
            
            <div class="otp-card">
              <span class="otp-code">${otp}</span>
            </div>

            <p class="notice">⏱️ <strong>Expires in 10 minutes:</strong> This code can only be used once.</p>
            <p class="notice">🔒 If you did not initiate this request, you can safely ignore this email.</p>
          </div>
          <div class="footer">
            © 2026 Northstar Workspace. Multi-tenant Institutional Architecture.<br>
            Protected with end-to-end domain isolation.
          </div>
        </div>
      </body>
    </html>
    `;

    const subject = `${otp} is your ${orgTitle} verification code`;
    const textContent = `${otp} is your ${orgTitle} verification code. This code expires in 10 minutes.`;

    // Step 3: Build ordered delivery attempts (HTTPS APIs first, then SMTP, then Resend sandbox).
    const attempts: Array<{ name: string; run: () => Promise<boolean> }> = [];
    if (this.brevoApiKey) {
      attempts.push({
        name: 'Brevo HTTPS',
        run: () => this.sendViaBrevo(recipient, subject, textContent, htmlContent),
      });
    }
    if (this.gmailWebhookUrl) {
      attempts.push({
        name: 'Gmail Webhook',
        run: () => this.sendViaWebhook(recipient, subject, textContent, htmlContent),
      });
    }
    if (this.hasVerifiedResendDomain && this.resend) {
      attempts.push({
        name: 'Resend HTTPS',
        run: () => this.sendViaResend(email, recipient, subject, textContent, htmlContent),
      });
    }
    if (this.smtpTransporter) {
      attempts.push({
        name: 'SMTP',
        run: async () => {
          const info = await this.smtpTransporter!.sendMail({
            from: this.fromEmail,
            to: recipient,
            subject,
            text: textContent,
            html: htmlContent,
          });
          this.logger.log(
            `✉️ Email delivered via SMTP to ${maskEmail(recipient)} (Message ID: ${info.messageId})`,
          );
          return true;
        },
      });
    }
    if (this.resend && !this.hasVerifiedResendDomain) {
      attempts.push({
        name: 'Resend sandbox',
        run: () => this.sendViaResend(email, recipient, subject, textContent, htmlContent),
      });
    }

    // Step 4: Try providers sequentially and fail over on error until one succeeds or all fail.
    let lastError: unknown = null;
    for (let i = 0; i < attempts.length; i += 1) {
      const attempt = attempts[i];
      try {
        const ok = await attempt.run();
        if (ok) return true;
      } catch (err: unknown) {
        lastError = err;
        const hasNext = i < attempts.length - 1;
        this.logger.error(
          `❌ ${attempt.name} dispatch failed for ${maskEmail(email)}${hasNext ? ' — trying next configured mail provider' : ''}:`,
          err,
        );
      }
    }

    if (lastError) {
      if (process.env.NODE_ENV === 'production' || !(lastError instanceof Error)) {
        throw lastError instanceof Error
          ? lastError
          : new Error('Verification email delivery failed');
      }
      throw lastError;
    }

    return false;
  }

  /**
   * Sends a transactional email through Brevo's v3 HTTPS REST API with a 10s request timeout.
   */
  private async sendViaBrevo(
    recipient: string,
    subject: string,
    textContent: string,
    htmlContent: string,
  ): Promise<boolean> {
    const sender = this.brevoSenderEmail
      ? { name: 'Northstar Workspace', email: this.brevoSenderEmail }
      : parseEmailAddress(this.fromEmail);

    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'api-key': this.brevoApiKey!,
      },
      body: JSON.stringify({
        sender,
        to: [{ email: recipient }],
        subject,
        textContent,
        htmlContent,
      }),
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      // Why: Brevo IP allowlisting rejects PaaS hosts with rotating egress IPs; log an actionable hint.
      if (response.status === 401 && body.includes('authorised_ips')) {
        this.logger.error(
          '🔒 Brevo blocked this server IP. Disable "Authorized IPs" at https://app.brevo.com/security/authorised_ips for dynamic Render Free Tier hosting.',
        );
      }
      throw new Error(`Brevo delivery failed (${response.status}): ${body}`);
    }

    const data = (await response.json().catch(() => ({}))) as { messageId?: string };
    this.logger.log(
      `✉️ Email delivered via Brevo HTTPS API to ${maskEmail(recipient)} (Message ID: ${data.messageId || 'ok'})`,
    );
    return true;
  }

  /**
   * Forwards the email payload over HTTPS to a custom Gmail Apps Script / webhook bridge.
   */
  private async sendViaWebhook(
    recipient: string,
    subject: string,
    text: string,
    html: string,
  ): Promise<boolean> {
    const response = await fetch(this.gmailWebhookUrl!, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        secret: this.gmailWebhookSecret || undefined,
        to: recipient,
        subject,
        text,
        html,
      }),
      signal: AbortSignal.timeout(12000),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(`Gmail webhook delivery failed (${response.status}): ${body}`);
    }

    this.logger.log(`✉️ Email delivered via HTTPS Gmail Webhook to ${maskEmail(recipient)}`);
    return true;
  }

  /**
   * Sends an email via the Resend SDK, enforcing strict failure in production while allowing non-prod fallback.
   */
  private async sendViaResend(
    originalEmail: string,
    recipient: string,
    subject: string,
    textContent: string,
    htmlContent: string,
  ): Promise<boolean> {
    const resendFrom = this.fromEmail.includes('resend.dev')
      ? this.fromEmail
      : process.env.EMAIL_FROM || 'Northstar Workspace <onboarding@resend.dev>';

    try {
      const { data, error } = await this.resend!.emails.send({
        from: resendFrom,
        to: recipient,
        subject,
        text: textContent,
        html: htmlContent,
      });

      if (error) {
        this.logger.error(
          `❌ Resend Error: ${error.message} (Status: ${error.name})`,
        );
        // Why: Sandbox errors (e.g., unverified recipient in dev) should fall through cleanly outside production.
        if (process.env.NODE_ENV === 'production') {
          throw new Error(`Email delivery failed: ${error.message}`);
        }
        return false;
      }

      this.logger.log(
        `✉️ Email delivered via Resend to ${maskEmail(recipient)}${recipient !== originalEmail ? ` [DEV OVERRIDE — actual: ${maskEmail(originalEmail)}]` : ''} (Resend ID: ${data?.id})`,
      );
      return true;
    } catch (err: unknown) {
      this.logger.error(`❌ Dispatch exception for ${maskEmail(originalEmail)}:`, err);
      throw err;
    }
  }
}

export default MailService;
