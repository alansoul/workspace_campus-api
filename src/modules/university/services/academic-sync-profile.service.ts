import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { PrismaService } from '../../../prisma.service.js';
import { CloudStorageService } from '../../../common/storage/cloud-storage.service.js';
import {
  callHuggingFaceVisionOrText,
  markGeminiModelResult,
  probeAndSelectGeminiModels,
} from '../../ai/utils/ai-time-gateway.util.js';
import {
  cleanAcademicMessageText,
  computeIiitSubjectCredits,
} from '../utils/academic-text.utils.js';
import {
  CreateLostFoundDto,
  CreateSubjectDto,
  SubmitStudentVerificationDto,
  UpdateStudentProfileDto,
  UpdateSubjectDto,
  UploadUniversityAssetDto,
  WhatsAppSelectiveSyncDto,
} from '../dto/university.dto.js';

const PERSONAL_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'icloud.com',
  'proton.me',
  'protonmail.com',
  'aol.com',
  'live.com',
]);

interface GmailMessagePart {
  mimeType?: string;
  filename?: string;
  body?: { attachmentId?: string; size?: number; data?: string };
  headers?: Array<{ name?: string; value?: string }>;
  parts?: GmailMessagePart[];
}

interface ExtractedAttachmentMeta {
  attachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
}

export interface ParsedWhatsAppGroup {
  name: string;
  messageCount: number;
  participants: string[];
  sampleMessages: string[];
  hasAcademicContent: boolean;
  messages: Array<{ sender: string; timestamp: string; text: string }>;
}

function getBackendBaseUrl(): string {
  const raw =
    (process.env.BACKEND_URL || '').trim() ||
    (process.env.NODE_ENV === 'production'
      ? 'https://workspace-campus-api-s0d3.onrender.com'
      : 'http://localhost:4000');
  return raw.replace(/\/+$/, '');
}

function sanitizeUrl(raw?: string | null): string | null | undefined {
  if (raw === undefined) return undefined;
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('/api/')) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (
    /^data:image\/(jpeg|jpg|png|webp|gif);base64,/i.test(trimmed) &&
    trimmed.length <= 450_000
  ) {
    return trimmed;
  }
  throw new BadRequestException(
    `Invalid URL "${trimmed.slice(0, 60)}". Only http://, https://, or internal /api/ URLs are allowed.`,
  );
}

function extractEmailDomain(email?: string | null): string {
  const parts = (email || '').trim().toLowerCase().split('@');
  return parts.length === 2 ? parts[1] : '';
}

function isDomainMatch(connectedDomain: string, expectedDomain: string): boolean {
  const a = connectedDomain.trim().toLowerCase();
  const b = expectedDomain.trim().toLowerCase();
  if (!a || !b) return false;
  return a === b || a.endsWith(`.${b}`);
}

function decodeBase64UrlToBuffer(raw: string): Buffer {
  const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64');
}

function extractTextAndAttachmentsFromGmailPayload(
  payload?: GmailMessagePart,
): { bodyText: string; attachments: ExtractedAttachmentMeta[] } {
  let plainParts: string[] = [];
  let htmlParts: string[] = [];
  const attachments: ExtractedAttachmentMeta[] = [];

  const visit = (part?: GmailMessagePart) => {
    if (!part) return;
    const mime = (part.mimeType || '').toLowerCase();
    const fname = (part.filename || '').trim();

    if (
      fname &&
      part.body?.attachmentId &&
      (mime === 'application/pdf' ||
        fname.toLowerCase().endsWith('.pdf') ||
        mime.startsWith('image/') ||
        mime.includes('document') ||
        mime.includes('presentation') ||
        mime.includes('spreadsheet'))
    ) {
      attachments.push({
        attachmentId: part.body.attachmentId,
        filename: fname,
        mimeType: mime || 'application/octet-stream',
        size: Number(part.body.size || 0),
      });
    }

    if (part.body?.data) {
      const text = decodeBase64UrlToBuffer(part.body.data).toString('utf8');
      if (mime === 'text/plain') {
        plainParts.push(text);
      } else if (mime === 'text/html') {
        htmlParts.push(
          text
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' '),
        );
      }
    }

    if (Array.isArray(part.parts)) {
      for (const child of part.parts) {
        visit(child);
      }
    }
  };

  visit(payload);

  const bodyText = (plainParts.join('\n').trim() || htmlParts.join('\n').trim()).slice(
    0,
    8000,
  );
  return { bodyText, attachments };
}

function guessSubjectFromText(text: string): string {
  const subjectPatterns: Array<[RegExp, string]> = [
    [/\b(cs\d{3}|ma\d{3}|ec\d{3}|de\d{3}|it\d{3}|ph\d{3}|cy\d{3}|hs\d{3})\b/i, 'Course'],
    [/\b(data structures|dsa)\b/i, 'Data Structures'],
    [/\b(operating systems?|os)\b/i, 'Operating Systems'],
    [/\b(dbms|database management)\b/i, 'Database Management'],
    [/\b(calcul[au]s|linear algebra|mathematics)\b/i, 'Mathematics'],
    [/\b(programming with c|c programming)\b/i, 'Programming with C'],
    [/\b(verilog|digital electronics|iot|internet of things)\b/i, 'Electronics & IoT'],
    [/\b(computer networks?|cn)\b/i, 'Computer Networks'],
    [/\b(software engineering|se)\b/i, 'Software Engineering'],
    [/\b(machine learning|artificial intelligence|ai|ml)\b/i, 'AI & ML'],
  ];

  for (const [pattern, label] of subjectPatterns) {
    const match = text.match(pattern);
    if (match) {
      if (label === 'Course') return match[1].toUpperCase();
      return label;
    }
  }
  return 'Academic';
}

function extractDateStringFromText(text: string, fallbackDate: Date): string {
  const isoMatch = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoMatch) return isoMatch[1];

  const slashMatch = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/);
  if (slashMatch) {
    const d = Number(slashMatch[1]);
    const m = Number(slashMatch[2]);
    const y = Number(slashMatch[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  const monthMatch = text.match(
    /\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*[\s,]*(20\d{2})?\b/i,
  );
  if (monthMatch) {
    const day = String(Number(monthMatch[1])).padStart(2, '0');
    const monMap: Record<string, string> = {
      jan: '01',
      feb: '02',
      mar: '03',
      apr: '04',
      may: '05',
      jun: '06',
      jul: '07',
      aug: '08',
      sep: '09',
      sept: '09',
      oct: '10',
      nov: '11',
      dec: '12',
    };
    const mon = monMap[monthMatch[2].slice(0, 4).toLowerCase()] || monMap[monthMatch[2].slice(0, 3).toLowerCase()];
    const year = monthMatch[3] || String(fallbackDate.getFullYear());
    if (mon) return `${year}-${mon}-${day}`;
  }

  return fallbackDate.toISOString().slice(0, 10);
}

@Injectable()
export class AcademicSyncProfileService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AcademicSyncProfileService.name);
  private autoSyncBootTimer: ReturnType<typeof setTimeout> | null = null;
  private autoSyncInterval: ReturnType<typeof setInterval> | null = null;
  private autoSyncInFlight = false;
  private readonly lastUserSyncAt = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly cloudStorage?: CloudStorageService,
  ) {}

  onModuleInit() {
    if (
      process.env.VITEST ||
      process.env.NODE_ENV === 'test' ||
      process.env.ENABLE_AUTO_ACADEMIC_SYNC === 'false'
    ) {
      return;
    }

    // 1. Auto-heal & sync all connected campus accounts 12s after backend boot (zero manual clicks)
    this.autoSyncBootTimer = setTimeout(() => {
      void this.runAutomaticWorkspaceSync();
    }, 12_000);
    this.autoSyncBootTimer.unref?.();

    // 2. Keep all connected Gmail & Drive notices/exams/assignments/PDFs fresh every 30 minutes
    this.autoSyncInterval = setInterval(() => {
      void this.runAutomaticWorkspaceSync();
    }, 30 * 60 * 1000);
    this.autoSyncInterval.unref?.();
  }

  onModuleDestroy() {
    if (this.autoSyncBootTimer) {
      clearTimeout(this.autoSyncBootTimer);
      this.autoSyncBootTimer = null;
    }
    if (this.autoSyncInterval) {
      clearInterval(this.autoSyncInterval);
      this.autoSyncInterval = null;
    }
  }

  private getGmailEnvCreds() {
    const clean = (v?: string) => (v ? v.replace(/^"|"$/g, '').trim() : '');
    return {
      clientId: clean(process.env.GOOGLE_GMAIL_CLIENT_ID) || clean(process.env.GOOGLE_CLIENT_ID),
      clientSecret:
        clean(process.env.GOOGLE_GMAIL_CLIENT_SECRET) || clean(process.env.GOOGLE_CLIENT_SECRET),
    };
  }

  private getDriveEnvCreds() {
    const clean = (v?: string) => (v ? v.replace(/^"|"$/g, '').trim() : '');
    return {
      clientId:
        clean(process.env.GOOGLE_DRIVE_CLIENT_ID) ||
        clean(process.env.GOOGLE_GMAIL_CLIENT_ID) ||
        clean(process.env.GOOGLE_CLIENT_ID),
      clientSecret:
        clean(process.env.GOOGLE_DRIVE_CLIENT_SECRET) ||
        clean(process.env.GOOGLE_GMAIL_CLIENT_SECRET) ||
        clean(process.env.GOOGLE_CLIENT_SECRET),
    };
  }

  triggerBackgroundSyncForUser(userId: string, universityId?: string | null) {
    if (
      !userId ||
      process.env.VITEST ||
      process.env.NODE_ENV === 'test' ||
      process.env.ENABLE_AUTO_ACADEMIC_SYNC === 'false'
    ) {
      return;
    }
    const now = Date.now();
    const prev = this.lastUserSyncAt.get(userId) || 0;
    if (now - prev < 15 * 60 * 1000) return;

    this.lastUserSyncAt.set(userId, now);
    void this.syncSingleUserIntegrations(userId, universityId).catch((err) => {
      this.logger.warn(
        `Background user auto-sync skipped for ${userId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }

  async syncSingleUserIntegrations(
    userId: string,
    explicitUniversityId?: string | null,
  ): Promise<{ gmailSynced: boolean; driveSynced: boolean }> {
    const integrationRepo = (this.prisma as any).universityIntegration;
    if (!integrationRepo?.findMany) {
      return { gmailSynced: false, driveSynced: false };
    }

    const [user, creds] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { universityId: true, branch: true, semester: true },
      }),
      integrationRepo.findMany({
        where: { userId, provider: { in: ['google_gmail', 'google_drive'] } },
      }),
    ]);

    const universityId = explicitUniversityId || user?.universityId;
    if (!universityId || !Array.isArray(creds) || creds.length === 0) {
      return { gmailSynced: false, driveSynced: false };
    }

    let gmailSynced = false;
    let driveSynced = false;

    const gmailCred = creds.find((c: any) => c.provider === 'google_gmail');
    if (gmailCred && (gmailCred.accessToken || gmailCred.refreshToken)) {
      try {
        const gmailRes = await this.processGmailMessages30Days({
          userId,
          universityId,
          accessToken: gmailCred.accessToken || '',
          refreshToken: gmailCred.refreshToken,
          connectedEmail: gmailCred.email || null,
          oauthCreds: this.getGmailEnvCreds(),
        });
        gmailSynced = Boolean(gmailRes?.success);
      } catch (err) {
        this.logger.warn(
          `Auto Gmail sync failed for ${userId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const driveCred = creds.find((c: any) => c.provider === 'google_drive');
    if (driveCred && (driveCred.accessToken || driveCred.refreshToken)) {
      try {
        const driveRes = await this.runDriveSync(
          userId,
          universityId,
          user?.branch || 'CSE',
          user?.semester || 1,
          this.getDriveEnvCreds(),
        );
        driveSynced = Boolean(driveRes?.success);
      } catch (err) {
        this.logger.warn(
          `Auto Drive sync failed for ${userId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    this.lastUserSyncAt.set(userId, Date.now());
    return { gmailSynced, driveSynced };
  }

  async runAutomaticWorkspaceSync(): Promise<{
    ran: boolean;
    usersProcessed: number;
    gmailSyncedCount: number;
    driveSyncedCount: number;
  }> {
    if (this.autoSyncInFlight) {
      return { ran: false, usersProcessed: 0, gmailSyncedCount: 0, driveSyncedCount: 0 };
    }
    const integrationRepo = (this.prisma as any).universityIntegration;
    if (!integrationRepo?.findMany) {
      return { ran: false, usersProcessed: 0, gmailSyncedCount: 0, driveSyncedCount: 0 };
    }

    this.autoSyncInFlight = true;
    let usersProcessed = 0;
    let gmailSyncedCount = 0;
    let driveSyncedCount = 0;

    try {
      const integrations = await integrationRepo.findMany({
        where: { provider: { in: ['google_gmail', 'google_drive'] } },
        select: { userId: true },
        take: 40,
      });
      const uniqueUserIds = Array.from(
        new Set((integrations || []).map((row: any) => row.userId).filter(Boolean)),
      ) as string[];

      for (const uid of uniqueUserIds) {
        usersProcessed += 1;
        const result = await this.syncSingleUserIntegrations(uid);
        if (result.gmailSynced) gmailSyncedCount += 1;
        if (result.driveSynced) driveSyncedCount += 1;
      }

      if (usersProcessed > 0) {
        this.logger.log(
          `Auto-sync completed across ${usersProcessed} user(s): gmail=${gmailSyncedCount}, drive=${driveSyncedCount}`,
        );
      }
      return { ran: true, usersProcessed, gmailSyncedCount, driveSyncedCount };
    } catch (err) {
      this.logger.warn(
        `Automatic workspace sync sweep failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { ran: false, usersProcessed, gmailSyncedCount, driveSyncedCount };
    } finally {
      this.autoSyncInFlight = false;
    }
  }

  // ==========================================================
  // 1. INSTITUTIONAL DOMAIN VALIDATION (STRICT CAMPUS MATCH)
  // ==========================================================

  async getUniversityExpectedDomains(
    userId: string,
    universityId?: string | null,
  ): Promise<{ domains: string[]; userEmail: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, universityId: true },
    });

    const targetUniId = universityId || user?.universityId || null;
    const domainsSet = new Set<string>();

    if (targetUniId) {
      const uniDomains = await this.prisma.universityDomain.findMany({
        where: { universityId: targetUniId },
        select: { domain: true },
      });
      for (const row of uniDomains) {
        if (row.domain) domainsSet.add(row.domain.trim().toLowerCase());
      }
    }

    const userDomain = extractEmailDomain(user?.email);
    if (userDomain && !PERSONAL_EMAIL_DOMAINS.has(userDomain)) {
      domainsSet.add(userDomain);
    }

    return {
      domains: Array.from(domainsSet),
      userEmail: user?.email || '',
    };
  }

  async assertInstitutionalDomainMatch(
    userId: string,
    connectedEmail?: string | null,
    universityId?: string | null,
  ): Promise<{
    verified: boolean;
    connectedDomain: string;
    expectedDomains: string[];
  }> {
    const connectedDomain = extractEmailDomain(connectedEmail);
    const { domains: expectedDomains } = await this.getUniversityExpectedDomains(
      userId,
      universityId,
    );

    if (!connectedDomain) {
      throw new BadRequestException(
        'Google account email address could not be verified.',
      );
    }

    // If university domains are configured on the tenant or user's account uses an institutional domain,
    // strictly require the connected Google Workspace domain to match.
    if (expectedDomains.length > 0) {
      const matched = expectedDomains.some((d) => isDomainMatch(connectedDomain, d));
      if (!matched) {
        throw new ForbiddenException(
          `University domain mismatch: connected "${connectedEmail}" (@${connectedDomain}), but Academic Sync requires your institutional campus domain (${expectedDomains.map((d) => `@${d}`).join(', ')}).`,
        );
      }
      return { verified: true, connectedDomain, expectedDomains };
    }

    if (PERSONAL_EMAIL_DOMAINS.has(connectedDomain)) {
      throw new ForbiddenException(
        `Academic Sync only permits verified university Google Workspace emails. "${connectedEmail}" is a personal address.`,
      );
    }

    return { verified: true, connectedDomain, expectedDomains };
  }

  // ==========================================================
  // 2. GOOGLE DRIVE OAUTH CREDENTIALS & SYNC (MCP CONNECTOR 2)
  // ==========================================================

  async getUserDriveCredential(userId: string) {
    return (this.prisma as any).universityIntegration.findUnique({
      where: {
        userId_provider: {
          userId,
          provider: 'google_drive',
        },
      },
    });
  }

  async saveDriveCredentials(
    userId: string,
    tokens: {
      email?: string;
      accessToken: string;
      refreshToken?: string;
      expiresIn?: number;
      universityId?: string;
    },
  ) {
    if (tokens.email) {
      await this.assertInstitutionalDomainMatch(
        userId,
        tokens.email,
        tokens.universityId,
      );
    }

    const expiresAt = tokens.expiresIn
      ? new Date(Date.now() + tokens.expiresIn * 1000)
      : undefined;

    return (this.prisma as any).universityIntegration.upsert({
      where: {
        userId_provider: {
          userId,
          provider: 'google_drive',
        },
      },
      update: {
        ...(tokens.email ? { email: tokens.email } : {}),
        ...(tokens.universityId ? { universityId: tokens.universityId } : {}),
        accessToken: tokens.accessToken,
        ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
        expiresAt,
      },
      create: {
        userId,
        universityId: tokens.universityId || 'iiitnr',
        provider: 'google_drive',
        email: tokens.email || null,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt,
      },
    });
  }

  async disconnectDrive(userId: string) {
    const repo = (this.prisma as any).universityIntegration;
    if (repo?.deleteMany) {
      await repo.deleteMany({
        where: { userId, provider: 'google_drive' },
      });
    }
    return { disconnected: true };
  }

  private async refreshGoogleTokenWithEnv(
    refreshToken: string,
    clientId: string,
    clientSecret: string,
  ): Promise<string | null> {
    if (!clientId || !clientSecret || !refreshToken) return null;
    try {
      const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { access_token?: string };
      return data.access_token || null;
    } catch {
      return null;
    }
  }

  async runDriveSync(
    userId: string,
    universityId: string,
    branch = 'CSE',
    semester = 1,
    oauthCreds?: { clientId: string; clientSecret: string },
  ) {
    if (!universityId) {
      throw new BadRequestException('Institutional university workspace required.');
    }
    const credential = await this.getUserDriveCredential(userId);
    if (!credential?.accessToken && !credential?.refreshToken) {
      return {
        success: false,
        error: 'AUTH_REQUIRED',
        message: 'Google Drive is not connected. Connect your institutional Google Drive first.',
        syncedCount: 0,
        notes: [],
      };
    }

    // Strict institutional domain guard on sync run too
    if (credential.email) {
      await this.assertInstitutionalDomainMatch(userId, credential.email, universityId);
    }

    let accessToken = credential.accessToken as string;
    const driveUrl =
      'https://www.googleapis.com/drive/v3/files?' +
      new URLSearchParams({
        pageSize: '40',
        q: "trashed=false and (mimeType='application/pdf' or mimeType='application/vnd.google-apps.document' or mimeType='application/vnd.google-apps.presentation' or mimeType contains 'officedocument')",
        fields: 'files(id,name,mimeType,size,modifiedTime,webViewLink)',
        orderBy: 'modifiedTime desc',
      }).toString();

    let listRes = await fetch(driveUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (listRes.status === 401 && credential.refreshToken && oauthCreds) {
      const refreshed = await this.refreshGoogleTokenWithEnv(
        credential.refreshToken,
        oauthCreds.clientId,
        oauthCreds.clientSecret,
      );
      if (refreshed) {
        accessToken = refreshed;
        await this.saveDriveCredentials(userId, {
          email: credential.email || undefined,
          accessToken: refreshed,
          refreshToken: credential.refreshToken,
          universityId,
        });
        listRes = await fetch(driveUrl, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
      }
    }

    if (!listRes.ok) {
      const msg = await listRes.text();
      return {
        success: false,
        error: 'DRIVE_API_ERROR',
        message: msg,
        syncedCount: 0,
        notes: [],
      };
    }

    const data = (await listRes.json()) as {
      files?: Array<{
        id: string;
        name: string;
        mimeType?: string;
        size?: string;
        modifiedTime?: string;
      }>;
    };
    const files = data.files || [];
    const backendUrl = getBackendBaseUrl();
    const createdOrUpdated: any[] = [];

    for (const file of files) {
      const cleanTitle = (file.name || 'Academic Document').slice(0, 145);
      const inferredSubject = guessSubjectFromText(cleanTitle);
      const proxyUrl = `${backendUrl}/api/universities/drive/files/${encodeURIComponent(file.id)}/download`;

      const existing = await this.prisma.note.findFirst({
        where: {
          universityId,
          externalId: file.id,
        },
      });

      if (existing) {
        const updated = await this.prisma.note.update({
          where: { id: existing.id },
          data: {
            title: cleanTitle,
            subject: inferredSubject,
            fileUrl: proxyUrl,
            mimeType: file.mimeType || 'application/pdf',
            fileSize: file.size ? Number(file.size) : null,
          },
          include: { author: { select: { fullName: true } } },
        });
        createdOrUpdated.push(updated);
      } else {
        const created = await this.prisma.note.create({
          data: {
            universityId,
            authorId: userId,
            title: cleanTitle,
            subject: inferredSubject,
            semester: Number(semester) || 1,
            branch: branch || 'CSE',
            fileUrl: proxyUrl,
            source: 'google_drive',
            externalId: file.id,
            mimeType: file.mimeType || 'application/pdf',
            fileSize: file.size ? Number(file.size) : null,
          },
          include: { author: { select: { fullName: true } } },
        });
        createdOrUpdated.push(created);
      }
    }

    return {
      success: true,
      email: credential.email || null,
      scannedCount: files.length,
      syncedCount: createdOrUpdated.length,
      notes: createdOrUpdated,
    };
  }

  async fetchDriveFileBytes(
    userId: string,
    fileId: string,
    oauthCreds?: { clientId: string; clientSecret: string },
  ): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
    const credential = await this.getUserDriveCredential(userId);
    if (!credential?.accessToken && !credential?.refreshToken) {
      throw new ForbiddenException('Google Drive must be connected to open Drive files.');
    }

    let accessToken = credential.accessToken as string;
    let metaRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );

    if (metaRes.status === 401 && credential.refreshToken && oauthCreds) {
      const refreshed = await this.refreshGoogleTokenWithEnv(
        credential.refreshToken,
        oauthCreds.clientId,
        oauthCreds.clientSecret,
      );
      if (refreshed) {
        accessToken = refreshed;
        await this.saveDriveCredentials(userId, {
          email: credential.email || undefined,
          accessToken: refreshed,
          refreshToken: credential.refreshToken,
        });
        metaRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        );
      }
    }

    if (!metaRes.ok) {
      throw new NotFoundException('Google Drive file not found or access denied.');
    }

    const meta = (await metaRes.json()) as { name?: string; mimeType?: string };
    const isGoogleDoc = (meta.mimeType || '').startsWith('application/vnd.google-apps.');

    const downloadEndpoint = isGoogleDoc
      ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=application/pdf`
      : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;

    const fileRes = await fetch(downloadEndpoint, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!fileRes.ok) {
      throw new NotFoundException('Unable to download file from Google Drive.');
    }

    const arrayBuf = await fileRes.arrayBuffer();
    const rawName = (meta.name || 'drive-document').replace(/[^\w.\- ()]/g, '_');
    const fileName = isGoogleDoc && !rawName.toLowerCase().endsWith('.pdf')
      ? `${rawName}.pdf`
      : rawName;

    return {
      buffer: Buffer.from(arrayBuf),
      mimeType: isGoogleDoc ? 'application/pdf' : meta.mimeType || 'application/pdf',
      fileName,
    };
  }

  // ==========================================================
  // 3. GMAIL 30-DAY DEEP SYNC + AUTOMATIC PDF STORAGE & EXTRACTION
  // ==========================================================

  async storeDownloadedBinaryFile(input: {
    fileName: string;
    originalName: string;
    mimeType: string;
    data: Buffer;
    uploadedById: string;
    folder?: string;
    domain?: 'chat' | 'academics' | 'profiles' | 'freelance' | 'university';
    subBucket?: string;
  }): Promise<string> {
    if (input.data.byteLength > 20 * 1024 * 1024) {
      throw new BadRequestException('Attachment exceeds maximum 20MB limit.');
    }

    const cleanMime = input.mimeType.slice(0, 150) || 'application/octet-stream';

    // 1. Upload directly to persistent object storage (R2 / Cloudinary) FIRST so binary blobs stay off Neon PostgreSQL
    if (this.cloudStorage) {
      const targetFolder =
        input.folder ||
        this.cloudStorage.resolveDomainFolder?.(
          input.domain || 'academics',
          input.originalName || input.fileName,
          cleanMime,
          input.subBucket,
        ) ||
        `northstar/${input.domain || 'academics'}/${input.subBucket || 'documents'}`;
      const cloudRes = await this.cloudStorage.uploadBuffer({
        buffer: input.data,
        fileName: input.fileName,
        mimeType: cleanMime,
        folder: targetFolder,
      });
      if (cloudRes?.url) {
        if (typeof this.cloudStorage.resolveDeliveryUrl === 'function') {
          return this.cloudStorage.resolveDeliveryUrl(
            cloudRes,
            input.originalName || input.fileName,
            cleanMime,
            getBackendBaseUrl(),
          );
        }
        const isPdf =
          cleanMime === 'application/pdf' ||
          input.fileName.toLowerCase().endsWith('.pdf');
        return isPdf && cloudRes.provider === 'cloudinary'
          ? `${getBackendBaseUrl()}/api/chat/proxy-file?url=${encodeURIComponent(cloudRes.url)}&name=${encodeURIComponent(input.originalName || input.fileName)}`
          : cloudRes.url;
      }
    }

    // 2. Fallback to PostgreSQL StoredChatFile ONLY if cloud storage is unavailable/failed (capped <= 2MB)
    const storedRepo = (this.prisma as any).storedChatFile;
    if (storedRepo?.upsert && input.data.byteLength <= 2 * 1024 * 1024) {
      try {
        await storedRepo.upsert({
          where: { fileName: input.fileName },
          create: {
            fileName: input.fileName,
            originalName: input.originalName.slice(0, 250),
            mimeType: cleanMime,
            sizeBytes: input.data.byteLength,
            data: input.data,
            uploadedById: input.uploadedById,
          },
          update: {
            originalName: input.originalName.slice(0, 250),
            mimeType: cleanMime,
            sizeBytes: input.data.byteLength,
            data: input.data,
            uploadedById: input.uploadedById,
          },
        });
        return `${getBackendBaseUrl()}/api/chat/files/${encodeURIComponent(input.fileName)}`;
      } catch (err) {
        this.logger.warn(
          `StoredChatFile DB upsert failed for ${input.fileName}, falling back to disk: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // 3. Local disk fallback matching ChatController's /api/chat/files/:name route
    const safeDiskName = basename(input.fileName).replace(/[^a-zA-Z0-9._-]/g, '_');
    const uploadDir = resolve(process.cwd(), 'uploads', 'chat');
    await mkdir(uploadDir, { recursive: true });
    await writeFile(resolve(uploadDir, safeDiskName), input.data);

    return `${getBackendBaseUrl()}/api/chat/files/${encodeURIComponent(safeDiskName)}`;
  }

  async processGmailMessages30Days(input: {
    userId: string;
    universityId: string;
    accessToken: string;
    refreshToken?: string | null;
    connectedEmail?: string | null;
    oauthCreds?: { clientId: string; clientSecret: string };
  }) {
    if (input.connectedEmail) {
      await this.assertInstitutionalDomainMatch(
        input.userId,
        input.connectedEmail,
        input.universityId,
      );
    }

    let accessToken = input.accessToken;
    const gmailQuery = encodeURIComponent('in:inbox newer_than:30d');

    let listRes = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=60&q=${gmailQuery}`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );

    if (listRes.status === 401 && input.refreshToken && input.oauthCreds) {
      const refreshed = await this.refreshGoogleTokenWithEnv(
        input.refreshToken,
        input.oauthCreds.clientId,
        input.oauthCreds.clientSecret,
      );
      if (refreshed) {
        accessToken = refreshed;
        await (this.prisma as any).universityIntegration.updateMany({
          where: { userId: input.userId, provider: 'google_gmail' },
          data: { accessToken: refreshed },
        });
        listRes = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=60&q=${gmailQuery}`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        );
      }
    }

    if (!listRes.ok) {
      const errorBody = await listRes.text();
      return {
        success: false,
        error: 'GMAIL_API_ERROR',
        message: errorBody,
        updates: [],
        extracted: [],
        scannedCount: 0,
        unreadCount: 0,
      };
    }

    const listData = (await listRes.json()) as { messages?: Array<{ id: string }> };
    const messages = listData.messages || [];
    const cutoffTime = Date.now() - 30 * 24 * 60 * 60 * 1000;

    const updates: any[] = [];
    const downloadedFiles: Array<{ fileName: string; fileUrl: string; messageId: string }> = [];
    const createdCounts = {
      exams: 0,
      practicals: 0,
      assignments: 0,
      notices: 0,
      events: 0,
      tasks: 0,
      pdfs: 0,
    };

    for (const msg of messages) {
      const detailRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=full`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (!detailRes.ok) continue;

      const detailData = (await detailRes.json()) as {
        id: string;
        snippet?: string;
        internalDate?: string;
        labelIds?: string[];
        payload?: GmailMessagePart;
      };

      const msgTimeMs = detailData.internalDate
        ? Number(detailData.internalDate)
        : Date.now();
      if (msgTimeMs < cutoffTime) continue;

      const headers = detailData.payload?.headers || [];
      const subject =
        headers.find((h) => h.name?.toLowerCase() === 'subject')?.value ||
        'Campus Circular';
      const fromRaw =
        headers.find((h) => h.name?.toLowerCase() === 'from')?.value ||
        'Academic Office';
      const sender = fromRaw.replace(/<.*?>/, '').trim() || fromRaw;
      const snippet = detailData.snippet || '';
      const { bodyText, attachments } = extractTextAndAttachmentsFromGmailPayload(
        detailData.payload,
      );

      const cleanSubject = cleanAcademicMessageText(subject) || subject;
      const cleanSnippet = cleanAcademicMessageText(snippet);
      const cleanBodyText = cleanAcademicMessageText(bodyText);
      const fullContext = `${cleanSubject}\n${cleanSnippet}\n${cleanBodyText.slice(0, 2500)}`;
      const msgDate = new Date(msgTimeMs);
      const inferredDate = extractDateStringFromText(fullContext, msgDate);
      const inferredSubject = guessSubjectFromText(fullContext);
      const gmailUrl = `https://mail.google.com/mail/u/0/#inbox/${detailData.id}`;
      const isUnread = detailData.labelIds?.includes('UNREAD') ?? false;
      const externalId = `gmail-${detailData.id}`;

      const isExam = /\b(exam|examination|mid[\s-]?sem|end[\s-]?sem|datesheet|date sheet|viva|quiz schedule|hall ticket|seating arrangement)\b/i.test(
        fullContext,
      );
      const isPractical = /\b(practical|lab exam|lab manual|experiment|viva voce)\b/i.test(
        fullContext,
      );
      const isAssignment = /\b(assignment|problem sheet|homework|submission deadline|lab record|upload solution)\b/i.test(
        fullContext,
      );
      const isEvent = /\b(hackathon|workshop|seminar|webinar|fest|celebration|orientation|meetup|rsvp|registration|cultural|sports meet|symposium|conference|event)\b/i.test(
        fullContext,
      );
      const isTimetable = /\b(timetable|time table|class schedule|rescheduled|lecture hall|room change)\b/i.test(
        fullContext,
      );

      let actionType: 'EXAM' | 'PRACTICAL' | 'TASK' | 'EVENT' | 'TIMETABLE_UPDATE' | 'NOTICE' =
        'NOTICE';
      if (isExam) actionType = 'EXAM';
      else if (isPractical) actionType = 'PRACTICAL';
      else if (isAssignment) actionType = 'TASK';
      else if (isEvent) actionType = 'EVENT';
      else if (isTimetable) actionType = 'TIMETABLE_UPDATE';

      const [existingExam, existingPractical, existingAssignment, existingEvent, existingNotice] =
        input.universityId
          ? await Promise.all([
              isExam
                ? (this.prisma as any).exam.findFirst({
                    where: { universityId: input.universityId, externalId },
                  })
                : Promise.resolve(null),
              isPractical && !isExam
                ? (this.prisma as any).practical.findFirst({
                    where: { universityId: input.universityId, externalId },
                  })
                : Promise.resolve(null),
              isAssignment
                ? (this.prisma as any).assignment.findFirst({
                    where: { universityId: input.universityId, externalId },
                  })
                : Promise.resolve(null),
              isEvent
                ? (this.prisma as any).campusEvent.findFirst({
                    where: { universityId: input.universityId, externalId },
                  })
                : Promise.resolve(null),
              (this.prisma as any).notice.findFirst({
                where: { universityId: input.universityId, externalId },
              }),
            ])
          : [null, null, null, null, null];

      const isDeadAttachment = (url?: string | null) =>
        !url ||
        url.includes('/api/chat/files/') ||
        url.startsWith('data:');

      const needsAttachmentDownload =
        attachments.length > 0 &&
        (!input.universityId ||
          (isExam && (!existingExam || isDeadAttachment(existingExam.attachmentUrl))) ||
          (isPractical && !isExam && (!existingPractical || isDeadAttachment(existingPractical.attachmentUrl))) ||
          (isAssignment && (!existingAssignment || isDeadAttachment(existingAssignment.attachmentUrl))) ||
          (isEvent && (!existingEvent || isDeadAttachment(existingEvent.attachmentUrl))) ||
          !existingNotice ||
          isDeadAttachment(existingNotice.attachmentUrl));

      // Download up to 2 PDF / document / image attachments into persistent cloud storage ONLY when new or needing repair
      const savedAttachments: Array<{
        name: string;
        url: string;
        mimeType: string;
        size: number;
      }> = [];

      if (needsAttachmentDownload) {
        for (const att of attachments.slice(0, 2)) {
          if (att.size > 15 * 1024 * 1024) continue;
          try {
            const attRes = await fetch(
              `https://gmail.googleapis.com/gmail/v1/users/me/messages/${detailData.id}/attachments/${att.attachmentId}`,
              { headers: { Authorization: `Bearer ${accessToken}` } },
            );
            if (!attRes.ok) continue;
            const attJson = (await attRes.json()) as { data?: string };
            if (!attJson.data) continue;
            const buf = decodeBase64UrlToBuffer(attJson.data);
            const safeOriginal = att.filename.replace(/[^\w.\- ()]/g, '_');
            const safeFileName = `gmail-${detailData.id.slice(0, 12)}-${Date.now()}-${safeOriginal}`;
            const fileUrl = await this.storeDownloadedBinaryFile({
              fileName: safeFileName,
              originalName: att.filename,
              mimeType: att.mimeType,
              data: buf,
              uploadedById: input.userId,
              domain: 'academics',
            });
            savedAttachments.push({
              name: att.filename,
              url: fileUrl,
              mimeType: att.mimeType,
              size: buf.byteLength,
            });
            downloadedFiles.push({
              fileName: att.filename,
              fileUrl,
              messageId: detailData.id,
            });
            createdCounts.pdfs += 1;
          } catch {
            // Continue scanning other attachments cleanly
          }
        }
      }

      const primaryAtt = savedAttachments[0];

      // Persist structured DB entities scoped to universityId (and repair dead ephemeral /api/chat/files URLs on existing rows)
      if (input.universityId) {
        if (isExam) {
          if (!existingExam) {
            await (this.prisma as any).exam.create({
              data: {
                universityId: input.universityId,
                title: cleanSubject.slice(0, 145),
                subject: inferredSubject,
                type: /\b(lab|practical|viva)\b/i.test(fullContext) ? 'Practical' : 'Theory',
                dateStr: inferredDate,
                timeStr:
                  fullContext.match(/\b(\d{1,2}:\d{2}\s*(?:AM|PM)?)\b/i)?.[1] || '09:30 AM',
                room:
                  fullContext.match(/\b(Room\s*\d+|Hall\s*[A-Z0-9-]+|Auditorium|Block\s*[A-Z])\b/i)?.[1] ||
                  'As per Datesheet',
                syllabus: (cleanSnippet || cleanBodyText).slice(0, 400),
                attachmentName: primaryAtt?.name || null,
                attachmentUrl: primaryAtt?.url || null,
                source: 'gmail',
                externalId,
              },
            });
            createdCounts.exams += 1;
          } else if (primaryAtt?.url && isDeadAttachment(existingExam.attachmentUrl)) {
            await (this.prisma as any).exam.update({
              where: { id: existingExam.id },
              data: { attachmentName: primaryAtt.name, attachmentUrl: primaryAtt.url },
            });
          }
        }

        if (isPractical && !isExam) {
          if (!existingPractical) {
            await (this.prisma as any).practical.create({
              data: {
                universityId: input.universityId,
                title: subject.slice(0, 145),
                subject: inferredSubject,
                labName:
                  fullContext.match(/\b([A-Za-z0-9 ]+ Lab)\b/i)?.[1] || 'Academic Lab',
                faculty: sender.slice(0, 95),
                dueInDaysText: `Due ${inferredDate}`,
                dueDateStr: inferredDate,
                completed: false,
                tags: ['Gmail Sync', ...(primaryAtt ? ['PDF'] : [])],
                attachmentName: primaryAtt?.name || null,
                attachmentUrl: primaryAtt?.url || null,
                source: 'gmail',
                externalId,
              },
            });
            createdCounts.practicals += 1;
          } else if (primaryAtt?.url && isDeadAttachment(existingPractical.attachmentUrl)) {
            await (this.prisma as any).practical.update({
              where: { id: existingPractical.id },
              data: { attachmentName: primaryAtt.name, attachmentUrl: primaryAtt.url },
            });
          }
        }

        if (isAssignment) {
          if (!existingAssignment) {
            await (this.prisma as any).assignment.create({
              data: {
                universityId: input.universityId,
                authorId: input.userId,
                title: cleanSubject.slice(0, 175),
                subject: inferredSubject,
                dueDate: inferredDate,
                priority: /\b(urgent|tomorrow|final|mandatory)\b/i.test(fullContext)
                  ? 'High'
                  : 'Medium',
                description: (cleanBodyText || cleanSnippet).slice(0, 1500),
                faculty: sender.slice(0, 95),
                attachments: savedAttachments.map((a) => a.name),
                attachmentUrl: primaryAtt?.url || null,
                source: 'gmail',
                externalId,
              },
            });
            createdCounts.assignments += 1;
          } else if (primaryAtt?.url && isDeadAttachment(existingAssignment.attachmentUrl)) {
            await (this.prisma as any).assignment.update({
              where: { id: existingAssignment.id },
              data: {
                attachments: savedAttachments.map((a) => a.name),
                attachmentUrl: primaryAtt.url,
              },
            });
          }
        }

        if (isEvent) {
          if (!existingEvent) {
            await (this.prisma as any).campusEvent.create({
              data: {
                universityId: input.universityId,
                authorId: input.userId,
                title: subject.slice(0, 160),
                category: /\bhackathon|code\b/i.test(fullContext)
                  ? 'Hackathon'
                  : /\bworkshop|seminar\b/i.test(fullContext)
                    ? 'Workshop'
                    : 'Campus Event',
                description: (bodyText || snippet || `Event synced from ${sender}`).slice(0, 1800),
                dateTimeStr: inferredDate,
                venue:
                  fullContext.match(/\b(Auditorium|Seminar Hall|Room\s*\d+|SAC|Online|Meet)\b/i)?.[1] ||
                  'Campus Venue / Online',
                organizer: sender.slice(0, 120),
                source: 'gmail',
                externalId,
                attachmentName: primaryAtt?.name || null,
                attachmentUrl: primaryAtt?.url || null,
                attendees: [],
              },
            });
            createdCounts.events += 1;
          } else if (primaryAtt?.url && isDeadAttachment(existingEvent.attachmentUrl)) {
            await (this.prisma as any).campusEvent.update({
              where: { id: existingEvent.id },
              data: { attachmentName: primaryAtt.name, attachmentUrl: primaryAtt.url },
            });
          }
        }

        // Persist circular Notice with persistent downloadable attachment URL
        if (!existingNotice) {
          await (this.prisma as any).notice.create({
            data: {
              universityId: input.universityId,
              authorId: input.userId,
              authorName: sender.slice(0, 100),
              sender: sender.slice(0, 120),
              title: cleanSubject.slice(0, 180),
              category: isExam
                ? 'Examination'
                : isTimetable
                  ? 'Timetable'
                  : isEvent
                    ? 'Events'
                    : isAssignment
                      ? 'Academic'
                      : 'Circular',
              summary: (cleanBodyText || cleanSnippet || `Sent by ${sender}`).slice(0, 2000),
              attachmentName: primaryAtt?.name || null,
              attachmentUrl: primaryAtt?.url || null,
              attachmentsJson: savedAttachments,
              source: 'gmail',
              externalId,
              gmailUrl,
              isImportant: /\b(urgent|important|exam|mandatory|datesheet|deadline)\b/i.test(
                fullContext,
              ),
              isUnread,
              dateStr: msgDate.toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
              }),
            },
          });
          createdCounts.notices += 1;
        } else if (primaryAtt?.url && isDeadAttachment(existingNotice.attachmentUrl)) {
          await (this.prisma as any).notice.update({
            where: { id: existingNotice.id },
            data: {
              attachmentName: primaryAtt.name,
              attachmentUrl: primaryAtt.url,
              attachmentsJson: savedAttachments,
            },
          });
        }
      }

      if (isEvent) {
        await (this.prisma as any).syncedExternalEvent.upsert({
          where: {
            userId_source_externalId: {
              userId: input.userId,
              source: 'gmail',
              externalId: externalId.slice(0, 190),
            },
          },
          create: {
            userId: input.userId,
            source: 'gmail',
            externalId: externalId.slice(0, 190),
            title: subject.slice(0, 235),
            description: (snippet || bodyText).slice(0, 1000),
            venue:
              fullContext.match(/\b(Auditorium|Hall\s*[A-Z0-9-]+|Room\s*\d+)\b/i)?.[1] ||
              null,
            organizer: sender.slice(0, 155),
            sourceUrl: primaryAtt?.url || gmailUrl,
            startsAt: msgDate,
            isUnread,
          },
          update: {
            title: subject.slice(0, 235),
            description: (snippet || bodyText).slice(0, 1000),
            sourceUrl: primaryAtt?.url || gmailUrl,
            isUnread,
            syncedAt: new Date(),
          },
        });
      }

      updates.push({
        id: externalId,
        title: subject,
        summary: snippet || bodyText.slice(0, 260) || `Received from ${sender}`,
        sender,
        receivedAt: msgDate.toISOString(),
        actionType,
        urgency: /\b(urgent|important|due tomorrow|schedule|exam|final|compulsory)\b/i.test(
          fullContext,
        )
          ? 'HIGH'
          : 'NORMAL',
        isUnread,
        gmailUrl,
        attachments: savedAttachments,
        extractedData: {
          dueDate: inferredDate,
          subject: inferredSubject,
          venue:
            fullContext.match(/\b(Auditorium|Room\s*\d+|Lab|Hall\s*[A-Z0-9-]+|Online)\b/i)?.[1] ||
            undefined,
        },
      });
    }

    return {
      success: true,
      email: input.connectedEmail || null,
      domainVerified: true,
      scannedCount: messages.length,
      syncedEventsCount: createdCounts.events,
      pdfDownloadedCount: createdCounts.pdfs,
      createdCounts,
      downloadedFiles,
      unreadCount: updates.filter((u) => u.isUnread).length,
      updates,
      extracted: updates,
    };
  }

  // ==========================================================
  // 4. WHATSAPP SELECTIVE GROUP CHAT PARSER & INGESTION
  // ==========================================================

  parseWhatsAppExportIntoGroups(rawText: string): {
    groups: ParsedWhatsAppGroup[];
    personalChatsExcluded: number;
  } {
    const lines = rawText.split(/\r?\n/);
    const chatBuckets = new Map<
      string,
      {
        name: string;
        explicitGroup: boolean;
        participants: Set<string>;
        messages: Array<{ sender: string; timestamp: string; text: string }>;
      }
    >();

    let currentBucketKey = 'Campus Announcements Group';
    let currentExplicitGroup = false;

    const getBucket = (key: string, explicitGroup = false) => {
      if (!chatBuckets.has(key)) {
        chatBuckets.set(key, {
          name: key,
          explicitGroup,
          participants: new Set<string>(),
          messages: [],
        });
      } else if (explicitGroup) {
        chatBuckets.get(key)!.explicitGroup = true;
      }
      return chatBuckets.get(key)!;
    };

    const msgLineRegex =
      /^\[?(\d{1,2}[/-]\d{1,2}[/-]\d{2,4},?\s+\d{1,2}:\d{2}(?:\s*[ap]m)?)\]?\s*[-–]\s*([^:]+):\s*(.+)$/i;
    const headerGroupRegex =
      /^(?:===|---|##)?\s*(?:Group|Chat)\s*:\s*([^=\-#\r\n]+?)(?:===|---)?$/i;
    const createdGroupRegex = /created group\s+"([^"]+)"|changed the subject .* to\s+"([^"]+)"/i;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      const hdrMatch = line.match(headerGroupRegex);
      if (hdrMatch) {
        currentBucketKey = hdrMatch[1].trim();
        currentExplicitGroup = /group/i.test(line);
        getBucket(currentBucketKey, currentExplicitGroup);
        continue;
      }

      const grpEventMatch = line.match(createdGroupRegex);
      if (grpEventMatch) {
        currentBucketKey = (grpEventMatch[1] || grpEventMatch[2] || currentBucketKey).trim();
        currentExplicitGroup = true;
        getBucket(currentBucketKey, true);
        continue;
      }

      const m = line.match(msgLineRegex);
      if (m) {
        const [, ts, senderRaw, msgBody] = m;
        const sender = senderRaw.trim();
        const bucket = getBucket(currentBucketKey, currentExplicitGroup);
        bucket.participants.add(sender);
        bucket.messages.push({ sender, timestamp: ts.trim(), text: msgBody.trim() });
      } else {
        const bucket = getBucket(currentBucketKey, currentExplicitGroup);
        if (bucket.messages.length > 0) {
          bucket.messages[bucket.messages.length - 1].text += `\n${line}`;
        } else {
          bucket.messages.push({
            sender: 'Group Update',
            timestamp: new Date().toLocaleDateString(),
            text: line,
          });
        }
      }
    }

    const groups: ParsedWhatsAppGroup[] = [];
    let personalChatsExcluded = 0;

    for (const bucket of chatBuckets.values()) {
      const lowerName = bucket.name.toLowerCase();
      const looksLikeGroup =
        bucket.explicitGroup ||
        bucket.participants.size >= 2 ||
        /\b(group|batch|cse|ece|club|official|cr|notice|class|dept|council|hostel)\b/i.test(
          lowerName,
        );

      const isExplicitPersonalDM =
        !looksLikeGroup ||
        /\b(personal|dm|mom|dad|family|private chat)\b/i.test(lowerName);

      if (isExplicitPersonalDM && bucket.participants.size <= 1 && !bucket.explicitGroup) {
        personalChatsExcluded += 1;
        continue;
      }

      const combined = bucket.messages.map((x) => x.text).join('\n');
      const hasAcademicContent =
        /\b(exam|quiz|assignment|lab|practical|event|hackathon|workshop|notice|circular|deadline|tomorrow|schedule|timetable|room)\b/i.test(
          combined,
        );

      groups.push({
        name: bucket.name,
        messageCount: bucket.messages.length,
        participants: Array.from(bucket.participants),
        sampleMessages: bucket.messages.slice(0, 3).map((x) => `${x.sender}: ${x.text.slice(0, 120)}`),
        hasAcademicContent,
        messages: bucket.messages,
      });
    }

    return { groups, personalChatsExcluded };
  }

  async parseAndSyncWhatsApp(
    userId: string,
    universityId: string,
    dto: WhatsAppSelectiveSyncDto,
  ) {
    if (!universityId) {
      throw new BadRequestException('Institutional university workspace required.');
    }

    const { groups, personalChatsExcluded } = this.parseWhatsAppExportIntoGroups(
      dto.rawText,
    );

    if (dto.previewOnly) {
      return {
        previewOnly: true,
        groups: groups.map((g) => ({
          name: g.name,
          messageCount: g.messageCount,
          participants: g.participants,
          sampleMessages: g.sampleMessages,
          hasAcademicContent: g.hasAcademicContent,
        })),
        personalChatsExcluded,
      };
    }

    const selectedSet = new Set(
      (dto.selectedGroups && dto.selectedGroups.length > 0
        ? dto.selectedGroups
        : groups.map((g) => g.name)
      ).map((n) => n.trim().toLowerCase()),
    );

    const chosenGroups = groups.filter((g) =>
      selectedSet.has(g.name.trim().toLowerCase()),
    );

    let noticesCreated = 0;
    let eventsCreated = 0;
    let examsCreated = 0;
    let assignmentsCreated = 0;

    for (const grp of chosenGroups) {
      for (const msg of grp.messages) {
        const text = msg.text.trim();
        if (text.length < 10) continue;

        const isExam = /\b(exam|midsem|endsem|quiz|viva|datesheet)\b/i.test(text);
        const isEvent = /\b(event|workshop|hackathon|seminar|fest|orientation|meetup|rsvp|webinar)\b/i.test(
          text,
        );
        const isAssignment = /\b(assignment|submit|submission|deadline|lab|practical|homework)\b/i.test(
          text,
        );
        const isNotice =
          isExam ||
          isEvent ||
          isAssignment ||
          /\b(notice|circular|important|cancelled|rescheduled|holiday|venue|room)\b/i.test(
            text,
          );

        if (!isNotice) continue;

        const hash = crypto
          .createHash('sha1')
          .update(`${grp.name}:${msg.sender}:${text.slice(0, 160)}`)
          .digest('hex')
          .slice(0, 16);
        const externalId = `wa-${hash}`;
        const inferredDate = extractDateStringFromText(text, new Date());
        const inferredSubject = guessSubjectFromText(text);
        const firstLine = text.split('\n')[0].slice(0, 140);

        if (isExam) {
          const exists = await (this.prisma as any).exam.findFirst({
            where: { universityId, externalId },
          });
          if (!exists) {
            await (this.prisma as any).exam.create({
              data: {
                universityId,
                title: firstLine,
                subject: inferredSubject,
                type: /\blab|practical|viva\b/i.test(text) ? 'Practical' : 'Theory',
                dateStr: inferredDate,
                timeStr: text.match(/\b(\d{1,2}:\d{2}\s*(?:AM|PM)?)\b/i)?.[1] || 'TBD',
                room:
                  text.match(/\b(Room\s*\d+|Hall\s*[A-Z0-9-]+|Lab\s*\d+)\b/i)?.[1] || 'TBD',
                syllabus: `[WhatsApp • ${grp.name}] ${text.slice(0, 350)}`,
                source: 'whatsapp',
                externalId,
              },
            });
            examsCreated += 1;
          }
        }

        if (isAssignment) {
          const exists = await (this.prisma as any).assignment.findFirst({
            where: { universityId, externalId },
          });
          if (!exists) {
            await (this.prisma as any).assignment.create({
              data: {
                universityId,
                authorId: userId,
                title: firstLine,
                subject: inferredSubject,
                dueDate: inferredDate,
                priority: /\b(urgent|tomorrow|today)\b/i.test(text) ? 'High' : 'Medium',
                description: `[WhatsApp Group: ${grp.name} · ${msg.sender}] ${text.slice(0, 1000)}`,
                faculty: `${msg.sender} (${grp.name})`.slice(0, 95),
                source: 'whatsapp',
                externalId,
              },
            });
            assignmentsCreated += 1;
          }
        }

        if (isEvent) {
          const exists = await (this.prisma as any).campusEvent.findFirst({
            where: { universityId, externalId },
          });
          if (!exists) {
            await (this.prisma as any).campusEvent.create({
              data: {
                universityId,
                authorId: userId,
                title: firstLine,
                category: /\bworkshop|seminar\b/i.test(text) ? 'Workshop' : 'Club',
                description: `[WhatsApp Group: ${grp.name}] ${text.slice(0, 1200)}`,
                dateTimeStr: inferredDate,
                venue:
                  text.match(/\b(Auditorium|Hall|Room\s*\d+|Ground|Online)\b/i)?.[1] ||
                  'Campus',
                organizer: `${msg.sender} • ${grp.name}`.slice(0, 110),
                source: 'whatsapp',
                externalId,
                attendees: [],
              },
            });
            eventsCreated += 1;
          }
        }

        const noticeExists = await (this.prisma as any).notice.findFirst({
          where: { universityId, externalId },
        });
        if (!noticeExists) {
          await (this.prisma as any).notice.create({
            data: {
              universityId,
              authorId: userId,
              authorName: `${msg.sender} (${grp.name})`,
              sender: `WhatsApp · ${grp.name}`,
              title: firstLine,
              category: isExam ? 'Examination' : isEvent ? 'Events' : 'WhatsApp Group',
              summary: text.slice(0, 1800),
              source: 'whatsapp',
              externalId,
              isImportant: /\b(urgent|important|exam|mandatory|tomorrow)\b/i.test(text),
              isUnread: true,
              dateStr: msg.timestamp || new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
            },
          });
          noticesCreated += 1;
        }
      }
    }

    return {
      success: true,
      groupsProcessed: chosenGroups.map((g) => g.name),
      personalChatsExcluded,
      noticesCreated,
      eventsCreated,
      examsCreated,
      assignmentsCreated,
    };
  }

  // ==========================================================
  // 5. LIVE SUBJECT CATALOG CRUD + TIMETABLE/DB AGGREGATION
  // ==========================================================

  async getSubjects(
    universityId: string,
    userId: string,
    branch = 'CSE',
    semester = 1,
  ) {
    if (!universityId) return [];
    const semNum = Number(semester) || 1;
    const cleanBranch = (branch || 'CSE').trim().toUpperCase();

    let catalog: any[] = await (this.prisma as any).subjectCatalog.findMany({
      where: { universityId, branch: cleanBranch, semester: semNum },
      orderBy: [{ code: 'asc' }, { name: 'asc' }],
    });

    // If SubjectCatalog is empty for this branch/sem, auto-derive dynamically from saved Timetable (never hardcoded!)
    if (catalog.length === 0) {
      const timetable = await (this.prisma as any).timetable.findFirst({
        where: {
          universityId,
          semester: semNum,
          OR: [{ branch: cleanBranch }, { branch: { startsWith: `${cleanBranch}::` } }],
        },
        orderBy: { updatedAt: 'desc' },
      });
      const schedule = Array.isArray(timetable?.schedule) ? timetable.schedule : [];
      const derivedMap = new Map<
        string,
        { code: string; name: string; faculty?: string; room?: string; weeklyHours: number }
      >();

      for (const day of schedule) {
        const slots = Array.isArray(day?.slots) ? day.slots : [];
        for (const slot of slots) {
          const name = (slot?.subjectName || '').trim();
          const code = (slot?.code || name.slice(0, 6).toUpperCase()).trim();
          if (!name) continue;
          const key = `${code}:${name.toLowerCase()}`;
          const prev = derivedMap.get(key);
          if (prev) {
            prev.weeklyHours += 1;
          } else {
            derivedMap.set(key, {
              code: code.slice(0, 30),
              name: name.slice(0, 155),
              faculty: slot?.faculty ? String(slot.faculty).slice(0, 115) : undefined,
              room: slot?.room ? String(slot.room).slice(0, 55) : undefined,
              weeklyHours: 1,
            });
          }
        }
      }

      if (derivedMap.size > 0) {
        for (const item of derivedMap.values()) {
          await (this.prisma as any).subjectCatalog.upsert({
            where: {
              universityId_branch_semester_code: {
                universityId,
                branch: cleanBranch,
                semester: semNum,
                code: item.code,
              },
            },
            create: {
              universityId,
              branch: cleanBranch,
              semester: semNum,
              code: item.code,
              name: item.name,
              faculty: item.faculty || null,
              room: item.room || null,
              weeklyHours: item.weeklyHours,
              credits: computeIiitSubjectCredits(
                item.name,
                item.code,
                item.weeklyHours,
              ),
              source: 'timetable',
            },
            update: {
              weeklyHours: item.weeklyHours,
              credits: computeIiitSubjectCredits(
                item.name,
                item.code,
                item.weeklyHours,
              ),
              ...(item.faculty ? { faculty: item.faculty } : {}),
            },
          });
        }
        catalog = await (this.prisma as any).subjectCatalog.findMany({
          where: { universityId, branch: cleanBranch, semester: semNum },
          orderBy: [{ code: 'asc' }, { name: 'asc' }],
        });
      }
    }

    const [assignments, notes, attendance, exams] = await Promise.all([
      (this.prisma as any).assignment.findMany({ where: { universityId } }),
      this.prisma.note.findMany({ where: { universityId } }),
      (this.prisma as any).attendanceRecord.findMany({
        where: { universityId, studentId: userId },
      }),
      (this.prisma as any).exam.findMany({ where: { universityId } }),
    ]);

    return catalog.map((sub: any) => {
      const subLower = sub.name.toLowerCase();
      const codeLower = sub.code.toLowerCase();
      const match = (s?: string | null) => {
        const val = (s || '').toLowerCase();
        return val === subLower || val.includes(codeLower) || val.includes(subLower.split(' ')[0]);
      };

      const matchedAtt = attendance.find((a: any) => match(a.subject));
      const matchedExam = exams.find((e: any) => match(e.subject) || match(e.title));

      return {
        ...sub,
        credits:
          sub.source === 'manual' && typeof sub.credits === 'number'
            ? sub.credits
            : computeIiitSubjectCredits(
                sub.name,
                sub.code,
                Number(sub.weeklyHours || 4),
              ),
        assignmentsCount: assignments.filter((a: any) => match(a.subject)).length,
        notesCount: notes.filter((n: any) => match(n.subject)).length,
        attendancePct: matchedAtt ? matchedAtt.attendancePct : null,
        totalClasses: matchedAtt ? matchedAtt.totalClasses : 0,
        attendedClasses: matchedAtt ? matchedAtt.attended : 0,
        nextExam: matchedExam ? `${matchedExam.title} (${matchedExam.dateStr})` : null,
      };
    });
  }

  async createSubject(universityId: string, dto: CreateSubjectDto) {
    if (!universityId) {
      throw new BadRequestException('Institutional university workspace required.');
    }
    const cleanBranch = (dto.branch || 'CSE').trim().toUpperCase();
    const sem = Number(dto.semester || 1);
    const code = dto.code.trim().toUpperCase();

    return (this.prisma as any).subjectCatalog.upsert({
      where: {
        universityId_branch_semester_code: {
          universityId,
          branch: cleanBranch,
          semester: sem,
          code,
        },
      },
      create: {
        universityId,
        code,
        name: dto.name.trim(),
        branch: cleanBranch,
        semester: sem,
        credits: dto.credits ?? 4,
        faculty: dto.faculty?.trim() || null,
        room: dto.room?.trim() || null,
        weeklyHours: dto.weeklyHours ?? 4,
        syllabusTotal: dto.syllabusTotal ?? 4,
        syllabusDone: dto.syllabusDone ?? 0,
        source: 'manual',
      },
      update: {
        name: dto.name.trim(),
        credits: dto.credits ?? 4,
        faculty: dto.faculty?.trim() || null,
        room: dto.room?.trim() || null,
        weeklyHours: dto.weeklyHours ?? 4,
        syllabusTotal: dto.syllabusTotal ?? 4,
        syllabusDone: dto.syllabusDone ?? 0,
      },
    });
  }

  async updateSubject(id: string, universityId: string, dto: UpdateSubjectDto) {
    const existing = await (this.prisma as any).subjectCatalog.findFirst({
      where: { id, universityId },
    });
    if (!existing) {
      throw new NotFoundException('Subject not found.');
    }
    return (this.prisma as any).subjectCatalog.update({
      where: { id },
      data: {
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(dto.credits !== undefined && { credits: dto.credits }),
        ...(dto.faculty !== undefined && { faculty: dto.faculty.trim() }),
        ...(dto.room !== undefined && { room: dto.room.trim() }),
        ...(dto.weeklyHours !== undefined && { weeklyHours: dto.weeklyHours }),
        ...(dto.syllabusTotal !== undefined && { syllabusTotal: dto.syllabusTotal }),
        ...(dto.syllabusDone !== undefined && { syllabusDone: dto.syllabusDone }),
      },
    });
  }

  async deleteSubject(id: string, universityId: string) {
    const deleted = await (this.prisma as any).subjectCatalog.deleteMany({
      where: { id, universityId },
    });
    if (!deleted.count) throw new NotFoundException('Subject not found.');
    return { deleted: true, id };
  }

  // ==========================================================
  // 6. ENHANCED LOST & FOUND (PHOTOS, FILTERS, STUDENT DETAILS)
  // ==========================================================

  async listLostFound(
    universityId: string,
    filters?: { status?: string; category?: string; search?: string },
  ) {
    if (!universityId) return [];
    const where: any = { universityId };
    if (filters?.status && filters.status !== 'All') {
      where.status = filters.status;
    }
    if (filters?.category && filters.category !== 'All') {
      where.category = filters.category;
    }
    if (filters?.search?.trim()) {
      const q = filters.search.trim();
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { location: { contains: q, mode: 'insensitive' } },
        { description: { contains: q, mode: 'insensitive' } },
        { reporterName: { contains: q, mode: 'insensitive' } },
      ];
    }

    return this.prisma.lostFoundItem.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
  }

  async createLostFoundEnhanced(
    universityId: string,
    reporterId: string,
    fallbackReporterName: string,
    dto: CreateLostFoundDto,
  ) {
    if (!universityId) {
      throw new BadRequestException('Institutional university workspace required.');
    }
    const today = new Date().toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
    const sanitizedPhoto = sanitizeUrl(dto.photoUrl);
    const resolvedPhotoUrl =
      (await this.cloudStorage?.materializeUrlOrUploadDataUri?.(sanitizedPhoto, {
        domain: 'academics',
        subBucket: 'lost-found',
        filePrefix: `lostfound-${reporterId.slice(0, 8)}`,
      })) ?? sanitizedPhoto ?? null;
    return (this.prisma as any).lostFoundItem.create({
      data: {
        universityId,
        title: dto.title.trim(),
        location: dto.location.trim(),
        status: dto.status || 'Found',
        reportedDate: dto.reportedDate?.trim() || today,
        category: dto.category?.trim() || 'Other',
        description: dto.description?.trim() || null,
        photoUrl: resolvedPhotoUrl,
        reporterId,
        reporterName: dto.reporterName?.trim() || fallbackReporterName || 'Campus Student',
        reporterContact: dto.reporterContact?.trim() || null,
        reporterDetails: dto.reporterDetails?.trim() || null,
      },
    });
  }

  async updateLostFoundEnhanced(
    id: string,
    universityId: string,
    status: 'Found' | 'Lost' | 'Claimed',
    claimedByName?: string,
  ) {
    const existing = await this.prisma.lostFoundItem.findFirst({
      where: { id, universityId },
    });
    if (!existing) {
      throw new NotFoundException('Lost & Found item not found in your university workspace.');
    }
    return (this.prisma as any).lostFoundItem.update({
      where: { id },
      data: {
        status,
        ...(status === 'Claimed'
          ? {
              claimedByName: claimedByName?.trim() || 'Verified Student',
              resolvedAt: new Date(),
            }
          : { resolvedAt: null }),
      },
    });
  }

  // ==========================================================
  // 7. SECURE ASSET UPLOAD + STUDENT PROFILE (ALL 10 SECTIONS + VERIFICATION)
  // ==========================================================

  async uploadUniversityAsset(userId: string, dto: UploadUniversityAssetDto) {
    const cleanBase64 = (dto.base64Data || '')
      .replace(/^data:.*?;base64,/, '')
      .replace(/[\r\n\s]/g, '');

    const buf = Buffer.from(cleanBase64, 'base64');
    if (buf.byteLength === 0) {
      throw new BadRequestException('Uploaded file is empty.');
    }
    if (buf.byteLength > 10 * 1024 * 1024) {
      throw new BadRequestException('Uploaded file exceeds 10MB size limit.');
    }

    const mime = (dto.mimeType || '').toLowerCase();
    const isPdf = mime === 'application/pdf' || dto.fileName.toLowerCase().endsWith('.pdf');
    const isImage =
      mime.startsWith('image/') &&
      ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic'].includes(mime);

    if (dto.kind === 'student_resume' && !isPdf) {
      throw new BadRequestException('Resume must be uploaded as a PDF file.');
    }
    if (
      ['student_id_front', 'student_id_back', 'student_avatar', 'student_banner', 'lost_found_photo', 'portfolio_screenshot'].includes(
        dto.kind,
      ) &&
      !isImage &&
      !(isPdf && (dto.kind === 'student_id_front' || dto.kind === 'student_id_back'))
    ) {
      throw new BadRequestException('Unsupported file format. Please upload JPG, PNG, WEBP, or PDF.');
    }

    const prefixMap: Record<string, string> = {
      lost_found_photo: 'lostfound',
      student_id_front: 'idcard-front',
      student_id_back: 'idcard-back',
      student_resume: 'resume',
      student_avatar: 'avatar',
      student_banner: 'banner',
      portfolio_screenshot: 'portfolio',
      academic_pdf: 'academic',
    };

    const folderMap: Record<string, { domain: 'profiles' | 'academics'; subBucket: string }> = {
      lost_found_photo: { domain: 'academics', subBucket: 'lost-found' },
      student_id_front: { domain: 'profiles', subBucket: 'id-cards' },
      student_id_back: { domain: 'profiles', subBucket: 'id-cards' },
      student_resume: { domain: 'profiles', subBucket: 'resumes' },
      student_avatar: { domain: 'profiles', subBucket: 'avatars' },
      student_banner: { domain: 'profiles', subBucket: 'banners' },
      portfolio_screenshot: { domain: 'profiles', subBucket: 'portfolio' },
      academic_pdf: { domain: 'academics', subBucket: 'documents' },
    };
    const route = folderMap[dto.kind] || { domain: 'academics', subBucket: 'documents' };

    const safeExt = dto.fileName
      .split('.')
      .pop()
      ?.replace(/[^a-zA-Z0-9]/g, '')
      .toLowerCase() || (isPdf ? 'pdf' : 'png');
    const safeFileName = `${prefixMap[dto.kind] || 'asset'}-${userId.slice(0, 8)}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${safeExt}`;

    const fileUrl = await this.storeDownloadedBinaryFile({
      fileName: safeFileName,
      originalName: dto.fileName,
      mimeType: mime || (isPdf ? 'application/pdf' : 'image/png'),
      data: buf,
      uploadedById: userId,
      domain: route.domain,
      subBucket: route.subBucket,
    });

    return {
      fileUrl,
      fileName: dto.fileName,
      storedName: safeFileName,
      mimeType: mime,
      sizeBytes: buf.byteLength,
    };
  }

  private computeProfileCompleteness(profile: any): number {
    let score = 0;
    if (profile.fullName) score += 10;
    if (profile.avatarUrl) score += 5;
    if (profile.bio) score += 5;
    if (profile.universityName || profile.branch) score += 15;
    if (profile.enrollmentNumber) score += 5;
    if (profile.verificationStatus === 'APPROVED') score += 15;
    else if (profile.idCardFrontUrl) score += 8;
    if (Array.isArray(profile.skills) && profile.skills.length > 0) score += 10;
    if (Array.isArray(profile.portfolioJson) && profile.portfolioJson.length > 0) score += 10;
    if (Array.isArray(profile.experienceJson) && profile.experienceJson.length > 0) score += 10;
    if (Array.isArray(profile.achievementsJson) && profile.achievementsJson.length > 0) score += 5;
    if (profile.socialLinksJson && Object.values(profile.socialLinksJson).some(Boolean)) score += 5;
    if (profile.resumeUrl) score += 5;
    return Math.min(100, score);
  }

  async getMyStudentProfile(userId: string, universityId?: string | null) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        fullName: true,
        email: true,
        avatarUrl: true,
        role: true,
        isEmailVerified: true,
        universityId: true,
        university: { select: { id: true, name: true, shortCode: true } },
      },
    });
    if (!user) throw new NotFoundException('User not found.');

    let profile = await (this.prisma as any).studentProfile.findUnique({
      where: { userId },
    });

    if (!profile) {
      profile = await (this.prisma as any).studentProfile.create({
        data: {
          userId,
          universityId: universityId || user.universityId || null,
          fullName: user.fullName || '',
          avatarUrl: user.avatarUrl || null,
          universityName: user.university?.name || null,
          branch: 'CSE',
          semester: 1,
          languages: ['English'],
          skills: [],
          skillsJson: {
            programming: [],
            frameworks: [],
            tools: [],
            softSkills: [],
          },
          portfolioJson: [],
          experienceJson: [],
          achievementsJson: [],
          socialLinksJson: {},
          jobPreferencesJson: {},
          completenessScore: 20,
        },
      });
    } else if (
      profile.verificationStatus === 'APPROVED' &&
      profile.verificationExpiresAt &&
      new Date(profile.verificationExpiresAt).getTime() < Date.now()
    ) {
      profile = await (this.prisma as any).studentProfile.update({
        where: { userId },
        data: { verificationStatus: 'EXPIRED' },
      });
    }

    return {
      ...profile,
      account: {
        id: user.id,
        email: user.email,
        role: user.role,
        isEmailVerified: user.isEmailVerified,
        universityShortCode: user.university?.shortCode || null,
      },
    };
  }

  async upsertMyStudentProfile(
    userId: string,
    universityId: string | null | undefined,
    dto: UpdateStudentProfileDto,
  ) {
    const existing = await this.getMyStudentProfile(userId, universityId);

    const validatedSocials: Record<string, unknown> | undefined = dto.socialLinksJson
      ? Object.fromEntries(
          Object.entries(dto.socialLinksJson).map(([k, v]) => {
            if (Array.isArray(v)) {
              return [
                k,
                v.map((item: any) => ({
                  ...item,
                  url: sanitizeUrl(item?.url) ?? item?.url,
                })),
              ];
            }
            if (typeof v === 'string') {
              return [k, sanitizeUrl(v) ?? ''];
            }
            return [k, v];
          }),
        )
      : undefined;

    const validatedPortfolio = dto.portfolioJson
      ? dto.portfolioJson.map((item) => ({
          ...item,
          screenshotUrl:
            typeof item.screenshotUrl === 'string'
              ? sanitizeUrl(item.screenshotUrl) ?? null
              : item.screenshotUrl,
          githubUrl:
            typeof item.githubUrl === 'string'
              ? sanitizeUrl(item.githubUrl) ?? null
              : item.githubUrl,
          liveUrl:
            typeof item.liveUrl === 'string'
              ? sanitizeUrl(item.liveUrl) ?? null
              : item.liveUrl,
        }))
      : undefined;

    const flatSkills =
      dto.skills ??
      (dto.skillsJson
        ? Array.from(
            new Set(
              Object.values(dto.skillsJson)
                .flatMap((arr) => (Array.isArray(arr) ? arr : []))
                .map((item: any) =>
                  typeof item === 'string' ? item : item?.name || '',
                )
                .filter(Boolean),
            ),
          )
        : undefined);

    const materializedAvatar =
      dto.avatarUrl !== undefined
        ? await this.cloudStorage?.materializeUrlOrUploadDataUri?.(
            sanitizeUrl(dto.avatarUrl),
            { domain: 'profiles', subBucket: 'avatars', filePrefix: `avatar-${userId.slice(0, 8)}` },
          )
        : undefined;
    const materializedBanner =
      dto.coverBannerUrl !== undefined
        ? await this.cloudStorage?.materializeUrlOrUploadDataUri?.(
            sanitizeUrl(dto.coverBannerUrl),
            { domain: 'profiles', subBucket: 'banners', filePrefix: `banner-${userId.slice(0, 8)}` },
          )
        : undefined;
    const materializedIdFront =
      dto.idCardFrontUrl !== undefined
        ? await this.cloudStorage?.materializeUrlOrUploadDataUri?.(
            sanitizeUrl(dto.idCardFrontUrl),
            { domain: 'profiles', subBucket: 'id-cards', filePrefix: `idfront-${userId.slice(0, 8)}` },
          )
        : undefined;
    const materializedIdBack =
      dto.idCardBackUrl !== undefined
        ? await this.cloudStorage?.materializeUrlOrUploadDataUri?.(
            sanitizeUrl(dto.idCardBackUrl),
            { domain: 'profiles', subBucket: 'id-cards', filePrefix: `idback-${userId.slice(0, 8)}` },
          )
        : undefined;
    const materializedResume =
      dto.resumeUrl !== undefined
        ? await this.cloudStorage?.materializeUrlOrUploadDataUri?.(
            sanitizeUrl(dto.resumeUrl),
            { domain: 'profiles', subBucket: 'resumes', filePrefix: `resume-${userId.slice(0, 8)}` },
          )
        : undefined;

    const nextPayload: any = {
      ...(dto.fullName !== undefined && { fullName: dto.fullName.trim() }),
      ...(dto.avatarUrl !== undefined && { avatarUrl: materializedAvatar ?? sanitizeUrl(dto.avatarUrl) }),
      ...(dto.coverBannerUrl !== undefined && {
        coverBannerUrl: materializedBanner ?? sanitizeUrl(dto.coverBannerUrl),
      }),
      ...(dto.bannerPreset !== undefined && { bannerPreset: dto.bannerPreset }),
      ...(dto.headline !== undefined && { headline: dto.headline.trim() }),
      ...(dto.bio !== undefined && { bio: dto.bio.trim() }),
      ...(dto.phone !== undefined && { phone: dto.phone.trim() }),
      ...(dto.personalEmail !== undefined && {
        personalEmail: dto.personalEmail.trim(),
      }),
      ...(dto.address !== undefined && { address: dto.address.trim() }),
      ...(dto.city !== undefined && { city: dto.city.trim() }),
      ...(dto.state !== undefined && { state: dto.state.trim() }),
      ...(dto.country !== undefined && { country: dto.country.trim() }),
      ...(dto.languages !== undefined && { languages: dto.languages }),
      ...(dto.universityName !== undefined && {
        universityName: dto.universityName.trim(),
      }),
      ...(dto.department !== undefined && { department: dto.department.trim() }),
      ...(dto.degree !== undefined && { degree: dto.degree.trim() }),
      ...(dto.branch !== undefined && { branch: dto.branch.trim() }),
      ...(dto.semester !== undefined && { semester: dto.semester }),
      ...(dto.academicYear !== undefined && {
        academicYear: dto.academicYear.trim(),
      }),
      ...(dto.section !== undefined && { section: dto.section.trim() }),
      ...(dto.enrollmentNumber !== undefined && {
        enrollmentNumber: dto.enrollmentNumber.trim(),
      }),
      ...(dto.admissionYear !== undefined && { admissionYear: dto.admissionYear }),
      ...(dto.graduationYear !== undefined && {
        graduationYear: dto.graduationYear,
      }),
      ...(dto.cgpa !== undefined && { cgpa: dto.cgpa }),
      ...(dto.facultyMentor !== undefined && {
        facultyMentor: dto.facultyMentor.trim(),
      }),
      ...(dto.idCardFrontUrl !== undefined && {
        idCardFrontUrl: materializedIdFront ?? sanitizeUrl(dto.idCardFrontUrl),
      }),
      ...(dto.idCardBackUrl !== undefined && {
        idCardBackUrl: materializedIdBack ?? sanitizeUrl(dto.idCardBackUrl),
      }),
      ...(flatSkills !== undefined && { skills: flatSkills }),
      ...(dto.skillsJson !== undefined && { skillsJson: dto.skillsJson }),
      ...(validatedPortfolio !== undefined && { portfolioJson: validatedPortfolio }),
      ...(dto.experienceJson !== undefined && {
        experienceJson: dto.experienceJson,
      }),
      ...(dto.achievementsJson !== undefined && {
        achievementsJson: dto.achievementsJson,
      }),
      ...(validatedSocials !== undefined && { socialLinksJson: validatedSocials }),
      ...(dto.resumeUrl !== undefined && { resumeUrl: materializedResume ?? sanitizeUrl(dto.resumeUrl) }),
      ...(dto.resumeFileName !== undefined && {
        resumeFileName: dto.resumeFileName.trim(),
      }),
      ...(dto.careerInterests !== undefined && {
        careerInterests: dto.careerInterests,
      }),
      ...(dto.jobPreferencesJson !== undefined && {
        jobPreferencesJson: dto.jobPreferencesJson,
      }),
      ...(dto.availability !== undefined && { availability: dto.availability }),
      ...(dto.profileVisibility !== undefined && {
        profileVisibility: dto.profileVisibility,
      }),
      ...(dto.showContactDetails !== undefined && {
        showContactDetails: dto.showContactDetails,
      }),
      ...(dto.showAddress !== undefined && { showAddress: dto.showAddress }),
      ...(dto.showAcademicDetails !== undefined && {
        showAcademicDetails: dto.showAcademicDetails,
      }),
      ...(dto.showCgpa !== undefined && { showCgpa: dto.showCgpa }),
      ...(dto.allowResumeDownload !== undefined && {
        allowResumeDownload: dto.allowResumeDownload,
      }),
      ...(dto.allowPublicPreview !== undefined && {
        allowPublicPreview: dto.allowPublicPreview,
      }),
    };

    const completenessScore = this.computeProfileCompleteness({
      ...existing,
      ...nextPayload,
    });

    const updated = await (this.prisma as any).studentProfile.update({
      where: { userId },
      data: {
        ...nextPayload,
        completenessScore,
      },
    });

    // Keep core User identity aligned when fullName, avatarUrl, branch, or semester updates
    if (
      dto.fullName !== undefined ||
      dto.avatarUrl !== undefined ||
      dto.branch !== undefined ||
      dto.semester !== undefined
    ) {
      await this.prisma.user.update({
        where: { id: userId },
        data: {
          ...(dto.fullName !== undefined && dto.fullName.trim()
            ? { fullName: dto.fullName.trim() }
            : {}),
          ...(dto.avatarUrl !== undefined ? { avatarUrl: materializedAvatar ?? sanitizeUrl(dto.avatarUrl) } : {}),
          ...(dto.branch !== undefined && dto.branch.trim()
            ? { branch: dto.branch.trim() }
            : {}),
          ...(dto.semester !== undefined ? { semester: dto.semester } : {}),
        },
      });
    }

    return {
      ...updated,
      account: existing.account,
    };
  }

  private async runIdCardOcr(
    frontUrl?: string | null,
    backUrl?: string | null,
    fallback?: { fullName?: string; enrollmentNumber?: string; universityName?: string },
  ): Promise<Record<string, unknown>> {
    const hfKey = (process.env.HUGGINGFACE_API_KEY || '').trim();
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    const parts: any[] = [];

    for (const url of [frontUrl, backUrl].filter(Boolean) as string[]) {
      if (url.startsWith('data:') && url.includes(';base64,')) {
        const header = url.slice(5, url.indexOf(';base64,')).trim() || 'image/jpeg';
        const base64Body = url.slice(url.indexOf(';base64,') + 8);
        if (base64Body.length <= 7_000_000) {
          parts.push({ inlineData: { mimeType: header, data: base64Body } });
        }
        continue;
      }

      const safeName = decodeURIComponent(url.split('/').pop()?.split('?')[0] || '');
      let loadedFromDb = false;
      if (safeName) {
        try {
          const stored = await (this.prisma as any).storedChatFile?.findUnique?.({
            where: { fileName: safeName },
          });
          if (stored?.data && Buffer.byteLength(stored.data) <= 5 * 1024 * 1024) {
            parts.push({
              inlineData: {
                mimeType: stored.mimeType || 'image/jpeg',
                data: Buffer.from(stored.data).toString('base64'),
              },
            });
            loadedFromDb = true;
          }
        } catch {
          loadedFromDb = false;
        }
      }

      if (!loadedFromDb && (url.startsWith('https://') || url.startsWith('http://'))) {
        try {
          const remoteRes = await fetch(url, { signal: AbortSignal.timeout(4500) });
          if (remoteRes.ok) {
            const buf = Buffer.from(await remoteRes.arrayBuffer());
            if (buf.length > 0 && buf.length <= 5 * 1024 * 1024) {
              const mime =
                remoteRes.headers.get('content-type')?.split(';')[0]?.trim() ||
                'image/jpeg';
              if (mime.startsWith('image/') || mime === 'application/pdf') {
                parts.push({
                  inlineData: { mimeType: mime, data: buf.toString('base64') },
                });
              }
            }
          }
        } catch {
          // Non-fatal fallback: Admin Console can still inspect the uploaded card URL
        }
      }
    }

    if (parts.length > 0 && (hfKey || apiKey)) {
      const prompt = `Extract student identity fields carefully from the uploaded university ID card image(s). Read the exact printed student name and roll/enrollment number visible on the card — do NOT copy any external name.
Return ONLY raw JSON (no markdown):
{
  "fullName": "exact printed student name on ID card or empty string",
  "enrollmentNumber": "printed roll/enrollment number or empty string",
  "universityName": "printed university/college name or empty string",
  "branch": "printed department/branch or empty string",
  "validThrough": "printed expiry/valid date or empty string",
  "confidence": "HIGH" | "MEDIUM" | "LOW"
}`;

      if (hfKey) {
        try {
          const primaryPart = parts[0]?.inlineData;
          if (primaryPart?.data) {
            const hfRes = await callHuggingFaceVisionOrText({
              apiKey: hfKey,
              prompt,
              cleanBase64: primaryPart.data,
              mimeType: primaryPart.mimeType || 'image/jpeg',
              maxTokens: 800,
            });
            if (hfRes?.text) {
              const cleaned = hfRes.text
                .replace(/^```json\s*/i, '')
                .replace(/^```\s*/i, '')
                .replace(/```\s*$/, '')
                .replace(/^[\s\S]*?(\{[\s\S]*\})[\s\S]*$/, '$1')
                .trim();
              return {
                ...JSON.parse(cleaned),
                extractedAt: new Date().toISOString(),
                engine: `hf-ocr:${hfRes.modelUsed}`,
              };
            }
          }
        } catch {
          // Fall through cleanly to Gemini OCR or manual review queue
        }
      }

      if (apiKey) {
        const candidateModels = await probeAndSelectGeminiModels(apiKey, {
          probeIfUncached: false,
        });
        for (const model of candidateModels.slice(0, 3)) {
          try {
            const res = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'x-goog-api-key': apiKey,
                },
                signal: AbortSignal.timeout(6000),
                body: JSON.stringify({
                  contents: [{ parts: [{ text: prompt }, ...parts] }],
                  generationConfig: { responseMimeType: 'application/json' },
                }),
              },
            );
            if (!res.ok) {
              markGeminiModelResult(apiKey, model, false, res.status);
              continue;
            }
            const json = (await res.json()) as any;
            const raw = json?.candidates?.[0]?.content?.parts?.[0]?.text;
            if (raw) {
              markGeminiModelResult(apiKey, model, true, res.status);
              const cleaned = raw.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
              return {
                ...JSON.parse(cleaned),
                extractedAt: new Date().toISOString(),
                engine: `gemini-ocr:${model}`,
              };
            }
          } catch {
            // Try next Gemini model in cascade cleanly
          }
        }
      }
    }

    // Do NOT fabricate account fullName as if OCR read it from the physical card
    return {
      fullName: '',
      enrollmentNumber: fallback?.enrollmentNumber || '',
      universityName: fallback?.universityName || '',
      confidence: parts.length > 0 ? 'MEDIUM' : 'LOW',
      extractedAt: new Date().toISOString(),
      engine: 'manual-admin-queue',
    };
  }

  async submitStudentVerification(
    userId: string,
    universityId: string | null | undefined,
    dto: SubmitStudentVerificationDto,
  ) {
    const existing = await this.getMyStudentProfile(userId, universityId);
    const frontUrl = sanitizeUrl(dto.idCardFrontUrl) ?? existing.idCardFrontUrl;
    const backUrl = sanitizeUrl(dto.idCardBackUrl) ?? existing.idCardBackUrl;

    if (!frontUrl) {
      throw new BadRequestException(
        'Please upload the front image/PDF of your university ID card before submitting.',
      );
    }

    const ocrRaw = await this.runIdCardOcr(frontUrl, backUrl, {
      fullName: dto.fullName || existing.fullName,
      enrollmentNumber: dto.enrollmentNumber || existing.enrollmentNumber,
      universityName: existing.universityName,
    });

    const detectedName = String(ocrRaw.fullName || '').trim();
    const accountName = String(dto.fullName || existing.fullName || '').trim();
    const nameMismatch =
      Boolean(detectedName) &&
      Boolean(accountName) &&
      detectedName.toLowerCase() !== accountName.toLowerCase();

    const ocrExtractedJson = {
      ...ocrRaw,
      accountName,
      nameMismatch,
    };

    const verificationNotes = nameMismatch
      ? `ID card submitted and queued for Campus Admin review. Detected name on ID ("${detectedName}") differs from your logged-in profile name ("${accountName}") — an admin can verify manually, or you can sync your profile name to match your card.`
      : detectedName
        ? `ID card uploaded and OCR verified ("${detectedName}"). Queued for final Campus Admin approval.`
        : 'ID card uploaded and queued for Campus Admin review (Admin Console -> Student Verifications).';

    const updated = await (this.prisma as any).studentProfile.update({
      where: { userId },
      data: {
        idCardFrontUrl: frontUrl,
        ...(backUrl !== undefined ? { idCardBackUrl: backUrl } : {}),
        ...(dto.enrollmentNumber
          ? { enrollmentNumber: dto.enrollmentNumber.trim() }
          : {}),
        ocrExtractedJson,
        verificationStatus: 'PENDING',
        verificationSubmittedAt: new Date(),
        verificationNotes,
      },
    });

    return updated;
  }

  async getPublicStudentProfile(
    targetUserId: string,
    viewerUserId: string,
    viewerUniversityId?: string | null,
    viewerRole?: string | null,
  ) {
    const profile = await (this.prisma as any).studentProfile.findUnique({
      where: { userId: targetUserId },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            isEmailVerified: true,
            universityId: true,
            university: { select: { name: true, shortCode: true } },
          },
        },
      },
    });

    if (!profile) {
      throw new NotFoundException('Student profile not found.');
    }

    const isOwner = targetUserId === viewerUserId;
    const isAdmin = ['ADMIN', 'CAMPUS_ADMIN', 'SUPER_ADMIN', 'SUPPORT_OPERATOR'].includes(
      viewerRole || '',
    );

    if (!isOwner && !isAdmin) {
      if (profile.profileVisibility === 'PRIVATE' || !profile.allowPublicPreview) {
        throw new ForbiddenException('This student profile is private.');
      }
      if (
        profile.profileVisibility === 'CAMPUS_ONLY' &&
        viewerUniversityId !== profile.user?.universityId
      ) {
        throw new ForbiddenException(
          'This profile is visible only to verified peers from the same university.',
        );
      }
    }

    // Strictly scrub private ID documents, OCR payloads, and enrollment numbers from public views
    return {
      userId: profile.userId,
      fullName: profile.fullName,
      avatarUrl: profile.avatarUrl,
      coverBannerUrl: profile.coverBannerUrl,
      bannerPreset: profile.bannerPreset,
      headline: profile.headline,
      bio: profile.bio,
      languages: profile.languages || [],
      verifiedStudentBadge: profile.verificationStatus === 'APPROVED',
      verificationStatus: profile.verificationStatus,
      universityName: profile.universityName || profile.user?.university?.name || null,
      universityShortCode: profile.user?.university?.shortCode || null,
      // Conditional privacy fields
      ...(profile.showContactDetails
        ? { phone: profile.phone, personalEmail: profile.personalEmail }
        : {}),
      ...(profile.showAddress
        ? {
            address: profile.address,
            city: profile.city,
            state: profile.state,
            country: profile.country,
          }
        : { city: profile.city, country: profile.country }),
      ...(profile.showAcademicDetails
        ? {
            department: profile.department,
            degree: profile.degree,
            branch: profile.branch,
            semester: profile.semester,
            academicYear: profile.academicYear,
            section: profile.section,
            admissionYear: profile.admissionYear,
            graduationYear: profile.graduationYear,
            facultyMentor: profile.facultyMentor,
            ...(profile.showCgpa ? { cgpa: profile.cgpa } : {}),
          }
        : {}),
      skills: profile.skills || [],
      skillsJson: profile.skillsJson || null,
      portfolioJson: profile.portfolioJson || [],
      experienceJson: profile.experienceJson || [],
      achievementsJson: profile.achievementsJson || [],
      socialLinksJson: profile.socialLinksJson || {},
      ...(profile.allowResumeDownload
        ? { resumeUrl: profile.resumeUrl, resumeFileName: profile.resumeFileName }
        : {}),
      careerInterests: profile.careerInterests || [],
      availability: profile.availability,
      completenessScore: profile.completenessScore,
      profileVisibility: profile.profileVisibility,
    };
  }
}
