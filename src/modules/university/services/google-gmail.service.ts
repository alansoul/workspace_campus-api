/**
 * @file google-gmail.service.ts
 * @description Handles Google Gmail OAuth2 consent/callback flows, access-token refresh, and fetching filtered academic inbox emails with attachments.
 * @architecture NestJS injectable service in the university module; reads and updates Gmail OAuth fields on `PrismaService.user` and calls Google OAuth2 and Gmail v1 REST APIs.
 */

import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../prisma.service.js';

/**
 * Single RFC-2822 header entry returned in a Gmail message payload.
 */
interface GmailHeader {
  name: string;
  value: string;
}

/**
 * Recursive MIME part node inside a Gmail `format=full` message payload.
 */
interface GmailPart {
  filename?: string;
  mimeType?: string;
  body?: { data?: string; attachmentId?: string; size?: number };
  parts?: GmailPart[];
}

/**
 * Normalized attachment metadata extracted from a Gmail message.
 */
export interface ExtractedEmailAttachment {
  filename: string;
  mimeType: string;
  size: number;
  sizeFormatted: string;
  attachmentId?: string;
}

/**
 * Subset of fields returned by the Gmail `users.messages.get` endpoint.
 */
interface GmailMessageDetail {
  id: string;
  threadId?: string;
  internalDate: string;
  snippet?: string;
  labelIds?: string[];
  payload?: {
    headers?: GmailHeader[];
    body?: { data?: string };
    parts?: GmailPart[];
  };
}

/**
 * Manages student Gmail OAuth connections and fetches campus-related emails.
 */
@Injectable()
export class GoogleGmailService {
  private readonly logger = new Logger(GoogleGmailService.name);

  /**
   * Initializes the Gmail service with Prisma database access.
   */
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Helper to decode Base64URL encoded Gmail message body
   */
  private decodeBase64Url(data: string): string {
    try {
      // Why: Gmail returns URL-safe Base64 ('-' and '_') which must be normalized before decoding.
      const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
      return Buffer.from(base64, 'base64').toString('utf-8');
    } catch {
      return '';
    }
  }

  /**
   * Recursively extracts plain text body from nested Gmail payload parts
   */
  private extractBodyFromPayload(payload?: GmailMessageDetail['payload']): string {
    if (!payload) return '';
    // Step 1: Handle single-part emails whose body lives directly on the root payload.
    if (payload.body?.data) {
      return this.decodeBase64Url(payload.body.data);
    }
    if (payload.parts && payload.parts.length > 0) {
      // Step 2: Prefer plain-text parts first for cleaner downstream parsing.
      for (const part of payload.parts) {
        if (part.mimeType === 'text/plain' && part.body?.data) {
          return this.decodeBase64Url(part.body.data);
        }
      }
      // Step 3: Fall back to any top-level part containing body data (e.g., text/html).
      for (const part of payload.parts) {
        if (part.body?.data) {
          return this.decodeBase64Url(part.body.data);
        }
      }
    }
    return '';
  }

  /**
   * Cleans raw HTML entities returned by Gmail (e.g. &#39; -> ')
   */
  private cleanHtmlEntities(str: string): string {
    return str
      .replace(/&#39;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&nbsp;/g, ' ');
  }

  /**
   * Recursively parses payload parts to extract file attachments
   */
  private extractAttachmentsFromPayload(payload?: GmailMessageDetail['payload']): ExtractedEmailAttachment[] {
    if (!payload?.parts) return [];
    const attachments: ExtractedEmailAttachment[] = [];

    // Step 1: Walk nested MIME parts recursively to collect named file attachments.
    const traverse = (parts?: GmailPart[]) => {
      if (!parts) return;
      for (const part of parts) {
        if (part.filename && part.filename.trim().length > 0) {
          const rawBytes = part.body?.size || 0;
          // Why: Format byte counts into human-readable MB or KB (minimum 1 KB) for UI display.
          const sizeFormatted =
            rawBytes > 1024 * 1024
              ? `${(rawBytes / (1024 * 1024)).toFixed(1)} MB`
              : `${Math.round(rawBytes / 1024) || 1} KB`;

          attachments.push({
            filename: part.filename,
            mimeType: part.mimeType || 'application/octet-stream',
            size: rawBytes,
            sizeFormatted,
            attachmentId: part.body?.attachmentId,
          });
        }
        if (part.parts) {
          traverse(part.parts);
        }
      }
    };

    traverse(payload.parts);
    return attachments;
  }

  /**
   * Checks if user has a verified Gmail connection in database
   */
  async getConnectionStatus(userId: string) {
    // Why: Dynamic cast accesses Gmail OAuth columns stored on the User model.
    const user = (await (this.prisma.user as any).findUnique({
      where: { id: userId },
      select: {
        email: true,
        gmailRefreshToken: true,
        gmailConnectedAt: true,
      },
    })) as { email: string; gmailRefreshToken?: string; gmailConnectedAt?: Date } | null;

    // Why: A saved refresh token proves ongoing offline access was granted.
    const isConnected = Boolean(user?.gmailRefreshToken);
    return {
      connected: isConnected,
      email: isConnected ? user?.email : undefined,
      connectedAt: user?.gmailConnectedAt?.toISOString(),
    };
  }

  /**
   * Generates Google Consent URL with gmail.readonly scope
   */
  getAuthorizationUrl(userId: string): string {
    const clientId = process.env.GOOGLE_GMAIL_CLIENT_ID;
    const redirectUri = process.env.GOOGLE_GMAIL_REDIRECT_URI;
    const scope = encodeURIComponent('https://www.googleapis.com/auth/gmail.readonly');

    // Why: access_type=offline and prompt=consent force Google to return a refresh_token; state ties the callback back to userId.
    return (
      `https://accounts.google.com/o/oauth2/v2/auth?` +
      `client_id=${clientId}&` +
      `redirect_uri=${encodeURIComponent(redirectUri || '')}&` +
      `response_type=code&` +
      `scope=${scope}&` +
      `access_type=offline&` +
      `prompt=consent&` +
      `state=${userId}`
    );
  }

  /**
   * Exchanges authorization code for tokens and saves to User in database
   */
  async handleCallback(code: string, userId: string) {
    const tokenUrl = 'https://oauth2.googleapis.com/token';

    // Step 1: Exchange the one-time OAuth authorization code for access and refresh tokens.
    const response = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_GMAIL_CLIENT_ID || '',
        client_secret: process.env.GOOGLE_GMAIL_CLIENT_SECRET || '',
        redirect_uri: process.env.GOOGLE_GMAIL_REDIRECT_URI || '',
        grant_type: 'authorization_code',
      }),
    });

    if (!response.ok) {
      const err = await response.text();
      this.logger.error(`Failed to exchange Google OAuth code: ${err}`);
      throw new Error('Failed to exchange authorization code with Google');
    }

    const tokens = (await response.json()) as {
      access_token: string;
      refresh_token?: string;
    };

    // Step 2: Persist the fresh access token and update the refresh token only when Google sends one.
    const updateData: Record<string, unknown> = {
      gmailAccessToken: tokens.access_token,
      gmailConnectedAt: new Date(),
    };
    if (tokens.refresh_token) {
      updateData.gmailRefreshToken = tokens.refresh_token;
    }

    await (this.prisma.user as any).update({
      where: { id: userId },
      data: updateData,
    });

    this.logger.log(`Successfully connected real Gmail for user: ${userId}`);
    return true;
  }

  /**
   * Refreshes access token if expired
   */
  async getValidAccessToken(userId: string): Promise<string | null> {
    // Step 1: Load the user's stored Gmail tokens; bail out if Gmail is not linked.
    const user = (await (this.prisma.user as any).findUnique({
      where: { id: userId },
    })) as { gmailAccessToken?: string; gmailRefreshToken?: string } | null;

    if (!user?.gmailRefreshToken) return null;

    try {
      // Step 2: Mint a fresh short-lived access token using the long-lived refresh token.
      const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: process.env.GOOGLE_GMAIL_CLIENT_ID || '',
          client_secret: process.env.GOOGLE_GMAIL_CLIENT_SECRET || '',
          refresh_token: user.gmailRefreshToken,
          grant_type: 'refresh_token',
        }),
      });

      if (res.ok) {
        const data = (await res.json()) as { access_token: string };
        await (this.prisma.user as any).update({
          where: { id: userId },
          data: { gmailAccessToken: data.access_token },
        });
        return data.access_token;
      }
    } catch {
      // Why: Fall back to the cached access token when Google's token endpoint is briefly unreachable.
      this.logger.warn('Token refresh failed, using stored token');
    }

    return user.gmailAccessToken || null;
  }

  /**
   * Calls Google Gmail API and retrieves strictly campus and academic emails
   * Filters out personal services (GitHub, Google security alerts, social media)
   */
  async fetchRecentInboxEmails(userId: string, maxResults = 25) {
    const accessToken = await this.getValidAccessToken(userId);
    if (!accessToken) return [];

    try {
      // 1. Fetch user email ONCE to construct accurate authuser deep-links without loop overhead
      const userRecord = (await (this.prisma.user as any).findUnique({
        where: { id: userId },
        select: { email: true },
      })) as { email: string } | null;

      const userEmail = userRecord?.email?.toLowerCase().trim();
      const authUserQuery = userEmail ? `?authuser=${encodeURIComponent(userEmail)}` : '';

      // 2. Comprehensive academic query: includes lab, experiment, notes, and circular keywords
      const academicFilter = [
        'label:INBOX',
        '(from:(@iiitnr.edu.in) OR from:(edu.in) OR from:(ac.in) OR subject:(notice OR circular OR timetable OR assignment OR exam OR schedule OR quiz OR attendance OR coursework OR result OR seminar OR lecture OR lab OR experiment OR material OR notes OR syllabus OR project OR workshop))',
        '-from:(github.com)',
        '-from:(accounts.google.com)',
        '-from:(notifications.google.com)',
        '-from:(linkedin.com)',
        '-subject:("security alert")',
        '-subject:("OAuth application")',
      ].join(' ');

      const queryUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(
        academicFilter,
      )}&maxResults=${maxResults}`;

      const listRes = await fetch(queryUrl, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!listRes.ok) return [];

      const listData = (await listRes.json()) as { messages?: Array<{ id: string }> };
      if (!listData.messages || listData.messages.length === 0) return [];

      // 3. Fetch full detail for each email with secondary safety checks
      const emails = [];
      const excludedSenders = ['github.com', 'accounts.google.com', 'no-reply@', 'noreply@'];

      for (const msg of listData.messages) {
        const msgRes = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=full`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        );

        if (msgRes.ok) {
          const fullMsg = (await msgRes.json()) as GmailMessageDetail;
          const headers = fullMsg.payload?.headers || [];
          const subject =
            headers.find((h) => h.name.toLowerCase() === 'subject')?.value || 'No Subject';
          const sender =
            headers.find((h) => h.name.toLowerCase() === 'from')?.value || 'Unknown Sender';

          // In-memory guard: Skip if sender is an excluded commercial/system service
          // Why: Automated campus notices from iiitnr.edu.in may use noreply addresses, so exempt them.
          const lowerSender = sender.toLowerCase();
          const isSystemSpam = excludedSenders.some((domain) => lowerSender.includes(domain));
          if (isSystemSpam && !lowerSender.includes('iiitnr.edu.in')) {
            continue;
          }

          // Step 4: Decode email body, extract attachments, and normalize metadata for the UI.
          const rawBody =
            this.extractBodyFromPayload(fullMsg.payload) || fullMsg.snippet || '';
          const decodedBody = this.cleanHtmlEntities(rawBody);
          const attachments = this.extractAttachmentsFromPayload(fullMsg.payload);
          const isUnread = Boolean(fullMsg.labelIds?.includes('UNREAD'));

          // Why: threadId opens the full conversation thread in Gmail when available.
          const targetId = fullMsg.threadId || msg.id;

          // Valid universal Gmail URL: switches directly to the authenticated campus session
          const gmailUrl = `https://mail.google.com/mail/${authUserQuery}#all/${targetId}`;

          emails.push({
            id: msg.id,
            sender: this.cleanHtmlEntities(sender),
            subject: this.cleanHtmlEntities(subject),
            body: decodedBody,
            attachments,
            gmailUrl,
            isUnread,
            receivedAt: new Date(Number(fullMsg.internalDate) || Date.now()).toISOString(),
          });
        }
      }

      return emails;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to fetch academic emails via Gmail API: ${msg}`);
      return [];
    }
  }
}