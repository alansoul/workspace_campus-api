// campus-api/src/modules/iam/services/mail.service.ts
import { Injectable, Logger } from '@nestjs/common';
import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { Resend } from 'resend';

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly resend: Resend | null = null;
  private readonly smtpTransporter: Transporter | null = null;
  private readonly fromEmail: string;

  constructor() {
    const smtpHost = process.env.SMTP_HOST?.trim();
    const smtpUser = process.env.SMTP_USER?.trim();
    const smtpPass = process.env.SMTP_PASS?.trim();
    const gmailUser = process.env.GMAIL_USER?.trim();
    const gmailPass = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, '').trim();
    const resendKey = process.env.RESEND_API_KEY?.trim();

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
      });
      this.fromEmail =
        process.env.EMAIL_FROM || `Northstar Workspace <${smtpUser}>`;
      this.logger.log(`✅ MailService initialized with SMTP (${smtpHost})`);
      return;
    }

    if (gmailUser && gmailPass) {
      this.smtpTransporter = nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: { user: gmailUser, pass: gmailPass },
      });
      this.fromEmail =
        process.env.EMAIL_FROM && !process.env.EMAIL_FROM.includes('resend.dev')
          ? process.env.EMAIL_FROM
          : `Northstar Workspace <${gmailUser}>`;
      this.logger.log(`✅ MailService initialized with Gmail SMTP (${gmailUser})`);
      return;
    }

    if (resendKey) {
      this.resend = new Resend(resendKey);
      this.logger.log('✅ MailService initialized with Resend');
    } else {
      this.logger.warn(
        '⚠️ No GMAIL_USER/GMAIL_APP_PASSWORD, SMTP_*, or RESEND_API_KEY found. OTPs will be logged to console only.',
      );
    }

    this.fromEmail =
      process.env.EMAIL_FROM || 'Northstar Workspace <onboarding@resend.dev>';
  }

  /**
   * Dispatches branded single-use verification OTP emails via SMTP/Gmail or Resend.
   */
  async sendVerificationOtp(
    email: string,
    otp: string,
    universityName?: string,
  ): Promise<boolean> {
    const orgTitle = universityName || 'Northstar Workspace';

    // 1. Audit log: Always record to secure backend terminal
    this.logger.log(`🔑 [SECURITY AUDIT] OTP for ${email}: ${otp}`);

    if (!this.smtpTransporter && !this.resend) {
      this.logger.warn(
        `Email dispatch skipped for ${email} (No mail provider configured). Use OTP from terminal.`,
      );
      return false;
    }

    // 2. Intelligent Delivery Routing:
    // SMTP / Gmail SMTP always delivers directly to every actual recipient without needing a custom domain.
    // Resend sandbox (onboarding@resend.dev) can only override in non-production dev when DEV_OVERRIDE_EMAIL is set.
    const isDevEnv = process.env.NODE_ENV !== 'production';
    const isResendSandbox =
      !this.smtpTransporter && this.fromEmail.includes('resend.dev');
    const recipient =
      isResendSandbox && isDevEnv && process.env.DEV_OVERRIDE_EMAIL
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

    if (this.smtpTransporter) {
      try {
        const info = await this.smtpTransporter.sendMail({
          from: this.fromEmail,
          to: recipient,
          subject,
          text: textContent,
          html: htmlContent,
        });
        this.logger.log(
          `✉️ Email delivered via SMTP to ${recipient} (Message ID: ${info.messageId})`,
        );
        return true;
      } catch (err: unknown) {
        this.logger.error(`❌ SMTP dispatch exception for ${email}:`, err);
        if (process.env.NODE_ENV === 'production') {
          throw err instanceof Error
            ? err
            : new Error('SMTP verification email delivery failed');
        }
        return false;
      }
    }

    try {
      const { data, error } = await this.resend!.emails.send({
        from: this.fromEmail,
        to: recipient,
        subject,
        text: textContent,
        html: htmlContent,
      });

      if (error) {
        this.logger.error(
          `❌ Resend Error: ${error.message} (Status: ${error.name})`,
        );
        if (process.env.NODE_ENV === 'production') {
          throw new Error(`Email delivery failed: ${error.message}`);
        }
        return false;
      }

      this.logger.log(
        `✉️ Email delivered via Resend to ${recipient}${recipient !== email ? ` [DEV OVERRIDE — actual: ${email}]` : ''} (Resend ID: ${data?.id})`,
      );
      return true;
    } catch (err: unknown) {
      this.logger.error(`❌ Dispatch exception for ${email}:`, err);
      throw err;
    }
  }
}

export default MailService;
