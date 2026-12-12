// campus-api/src/modules/university/controllers/university.controller.ts
import {
  BadRequestException,
  Body,
  Controller,
  Delete, // 🟢 Add Delete here
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Res,
  Query,
  UseGuards,
  Optional,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { UniversityService } from '../services/university.service.js';
import { CampusEmailSyncService } from '../services/campus-email-sync.service.js';
import { AcademicSyncProfileService } from '../services/academic-sync-profile.service.js';
import {
  callGroqChatCompletion,
  callHuggingFaceVisionOrText,
  extractPdfOrDocumentReadableText,
  fetchAvailableGroqModels,
  markGeminiModelResult,
  probeAndSelectGeminiModels,
} from '../../ai/utils/ai-time-gateway.util.js';
import {
  computeIiitSubjectCredits,
  sanitizeTimetableDays,
} from '../utils/academic-text.utils.js';
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import { CurrentUser } from '../../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';
import { ChatGateway } from '../../chat/chat.gateway.js';
import {
  ClaimUniversityDto,
  RequestUniversityOtpDto,
  CreateNoteDto,
  CreateQuestionDto,
  CreateExamDto,
  CreatePracticalDto,
  CreateAssignmentDto,
  CreateStudentTaskDto,
  CreateComplaintDto,
  CreateFacultyDto,
  CreateLostFoundDto,
  CreateSubjectDto,
  UpdateSubjectDto,
  WhatsAppSelectiveSyncDto,
  UploadUniversityAssetDto,
  UpdateStudentProfileDto,
  SubmitStudentVerificationDto,
  RunDriveSyncDto,
  SyncCampusEmailsDto,
  CreateNoticeDto,
  CreateCampusEventDto,
  ToggleEventInterestDto,
  UpdateAssignmentStatusDto,
  LogAttendanceDto,
  AdjustAttendanceDto,
  SaveTimetableDto,
  ParseTimetableDocumentDto,
  AutoExtractFacultyDto,
  TogglePracticalCompleteDto,
  UpdateStudentTaskDto,
  UpdateComplaintStatusDto,
  UpdateLostFoundStatusDto,
} from '../dto/university.dto.js';
import type { Response } from 'express';

const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  maxAge: 7 * 24 * 60 * 60 * 1000,
  path: '/',
};

// Helper to sanitize variables and strip accidental wrapping quotes from .env
function getGoogleGmailCredentials() {
  const clean = (val?: string) => (val ? val.replace(/^"|"$/g, '').trim() : '');

  const clientId =
    clean(process.env.GOOGLE_GMAIL_CLIENT_ID) ||
    clean(process.env.GOOGLE_CLIENT_ID) ||
    '';

  const clientSecret =
    clean(process.env.GOOGLE_GMAIL_CLIENT_SECRET) ||
    clean(process.env.GOOGLE_CLIENT_SECRET) ||
    '';

  const defaultBackend =
    clean(process.env.BACKEND_URL) ||
    (process.env.NODE_ENV === 'production'
      ? 'https://workspace-campus-api-s0d3.onrender.com'
      : 'http://localhost:4000');

  const redirectUri =
    clean(process.env.GOOGLE_GMAIL_REDIRECT_URI) ||
    clean(process.env.GOOGLE_REDIRECT_URI) ||
    `${defaultBackend.replace(/\/+$/, '')}/api/universities/auth/google-gmail/callback`;

  return { clientId, clientSecret, redirectUri };
}

function getGoogleDriveCredentials() {
  const clean = (val?: string) => (val ? val.replace(/^"|"$/g, '').trim() : '');
  const clientId =
    clean(process.env.GOOGLE_DRIVE_CLIENT_ID) ||
    clean(process.env.GOOGLE_GMAIL_CLIENT_ID) ||
    clean(process.env.GOOGLE_CLIENT_ID) ||
    '';
  const clientSecret =
    clean(process.env.GOOGLE_DRIVE_CLIENT_SECRET) ||
    clean(process.env.GOOGLE_GMAIL_CLIENT_SECRET) ||
    clean(process.env.GOOGLE_CLIENT_SECRET) ||
    '';
  const defaultBackend =
    clean(process.env.BACKEND_URL) ||
    (process.env.NODE_ENV === 'production'
      ? 'https://workspace-campus-api-s0d3.onrender.com'
      : 'http://localhost:4000');
  const redirectUri =
    clean(process.env.GOOGLE_DRIVE_REDIRECT_URI) ||
    `${defaultBackend.replace(/\/+$/, '')}/api/universities/auth/google-drive/callback`;
  return { clientId, clientSecret, redirectUri };
}

function encodeGmailOAuthState(userId: string, returnTo?: string): string {
  const target = (returnTo || 'academics').trim().toLowerCase();
  if (target === 'academics' || !target) return userId;
  return Buffer.from(JSON.stringify({ u: userId, r: target }), 'utf8').toString('base64url');
}

function decodeGmailOAuthState(rawState?: string): { userId: string; returnTo: string } {
  const state = (rawState || '').trim();
  if (!state) return { userId: '', returnTo: 'academics' };
  try {
    const decoded = Buffer.from(state, 'base64url').toString('utf8');
    if (decoded.startsWith('{')) {
      const parsed = JSON.parse(decoded) as { u?: string; r?: string };
      if (parsed?.u) {
        return { userId: parsed.u, returnTo: parsed.r || 'academics' };
      }
    }
  } catch {
    // Plain userId state from legacy callers
  }
  return { userId: state, returnTo: 'academics' };
}

@Controller(['university', 'universities'])
export class UniversityController {
  constructor(
    private readonly universityService: UniversityService,
    private readonly emailSyncService: CampusEmailSyncService,
    @Optional() private readonly chatGateway?: ChatGateway,
    @Optional() private readonly academicSyncProfile?: AcademicSyncProfileService,
  ) {}


 // 1. Google Gmail Sync Status (Queried per-user from PostgreSQL + Domain Match Info)
  @Get('auth/google-gmail/status')
  @UseGuards(JwtAuthGuard)
  async getGmailStatus(@CurrentUser() user: AuthenticatedUser) {
    const credential = await this.universityService.getUserGmailCredential(user.sub);
    const expected = this.academicSyncProfile
      ? await this.academicSyncProfile.getUniversityExpectedDomains(
          user.sub,
          user.universityId,
        )
      : { domains: [] };
    return {
      connected: Boolean(credential?.accessToken || credential?.refreshToken),
      email: credential?.email || null,
      expectedDomains: expected.domains,
    };
  }

  // 1b. Google Drive Academic Sync OAuth Status & Flow
  @Get('auth/google-drive/status')
  @UseGuards(JwtAuthGuard)
  async getDriveStatus(@CurrentUser() user: AuthenticatedUser) {
    const credential = this.academicSyncProfile
      ? await this.academicSyncProfile.getUserDriveCredential(user.sub)
      : null;
    const expected = this.academicSyncProfile
      ? await this.academicSyncProfile.getUniversityExpectedDomains(
          user.sub,
          user.universityId,
        )
      : { domains: [] };
    return {
      connected: Boolean(credential?.accessToken || credential?.refreshToken),
      email: credential?.email || null,
      expectedDomains: expected.domains,
    };
  }

  @Get('auth/google-drive/connect-url')
  @UseGuards(JwtAuthGuard)
  getDriveConnectUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Query('returnTo') returnTo?: string,
  ) {
    const { clientId, redirectUri } = getGoogleDriveCredentials();
    const scopes = encodeURIComponent(
      [
        'https://www.googleapis.com/auth/drive.readonly',
        'https://www.googleapis.com/auth/userinfo.email',
      ].join(' '),
    );
    const loginHintParam = user.email ? `&login_hint=${encodeURIComponent(user.email)}` : '';
    const encodedState = encodeURIComponent(encodeGmailOAuthState(user.sub, returnTo));

    const url = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${clientId}&redirect_uri=${encodeURIComponent(
      redirectUri,
    )}&response_type=code&scope=${scopes}&access_type=offline&prompt=consent&state=${encodedState}${loginHintParam}`;
    return { url };
  }

  @Delete('auth/google-drive')
  @UseGuards(JwtAuthGuard)
  async disconnectDrive(@CurrentUser() user: AuthenticatedUser) {
    return this.academicSyncProfile?.disconnectDrive(user.sub) || { disconnected: true };
  }

  @Get('auth/google-drive/callback')
  async handleDriveCallback(
    @Query('code') code: string,
    @Query('state') rawState: string,
    @Res() res: Response,
  ) {
    const { clientId, clientSecret, redirectUri } = getGoogleDriveCredentials();
    const { userId: stateUserId, returnTo } = decodeGmailOAuthState(rawState);
    let oauthError = '';

    try {
      if (code && clientId && clientSecret && this.academicSyncProfile) {
        const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
          }),
        });
        const tokenData = (await tokenResponse.json()) as {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
        };

        if (tokenData.access_token && stateUserId) {
          let userEmail: string | undefined;
          const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
            headers: { Authorization: `Bearer ${tokenData.access_token}` },
          });
          if (profileRes.ok) {
            const profile = (await profileRes.json()) as { email?: string };
            userEmail = profile.email;
          }

          await this.academicSyncProfile.saveDriveCredentials(stateUserId, {
            email: userEmail,
            accessToken: tokenData.access_token,
            refreshToken: tokenData.refresh_token,
            expiresIn: tokenData.expires_in,
          });
        }
      }
    } catch (err: unknown) {
      oauthError = err instanceof Error ? err.message : 'Google Drive connection failed.';
    }

    if (returnTo === 'mobile' || returnTo === 'desktop') {
      const title = oauthError
        ? 'Institutional Domain Required'
        : 'Google Drive Connected to Northstar';
      const msg = oauthError
        ? oauthError
        : 'Your institutional Google Drive is connected. Return to the Northstar app.';
      return res
        .status(200)
        .type('html')
        .send(
          `<!doctype html><html><body style="font-family:system-ui,sans-serif;text-align:center;padding:48px;background:#0f172a;color:#fff">` +
            `<h2>${title}</h2><p style="color:#cbd5e1">${msg}</p>` +
            `<p style="margin-top:20px"><a href="northstar://auth/callback?drive_connected=${oauthError ? 'false' : 'true'}" style="display:inline-block;padding:12px 20px;background:#059669;color:#fff;border-radius:10px;text-decoration:none;font-weight:700">Return to Northstar App</a></p>` +
            `</body></html>`,
        );
    }

    let frontendUrl = (process.env.FRONTEND_URL || 'https://workspace-campus-web.vercel.app')
      .replace(/\/+$/, '');
    if (!frontendUrl.startsWith('http://') && !frontendUrl.startsWith('https://')) {
      frontendUrl = `https://${frontendUrl}`;
    }

    if (oauthError) {
      return res.redirect(
        `${frontendUrl}/academics?oauth_error=${encodeURIComponent(oauthError)}`,
      );
    }
    return res.redirect(`${frontendUrl}/academics?drive_connected=true`);
  }

  @Post('drive-sync/run')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async runDriveSync(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body?: RunDriveSyncDto,
  ) {
    if (!this.academicSyncProfile) {
      throw new BadRequestException('Drive sync service unavailable.');
    }
    const { clientId, clientSecret } = getGoogleDriveCredentials();
    return this.academicSyncProfile.runDriveSync(
      user.sub,
      user.universityId,
      body?.branch || 'CSE',
      Number(body?.semester || 1),
      { clientId, clientSecret },
    );
  }

  @Get('drive/files/:fileId/download')
  @UseGuards(JwtAuthGuard)
  async downloadDriveFile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('fileId') fileId: string,
    @Res() res: Response,
  ) {
    if (!this.academicSyncProfile) {
      throw new BadRequestException('Drive sync service unavailable.');
    }
    const { clientId, clientSecret } = getGoogleDriveCredentials();
    const file = await this.academicSyncProfile.fetchDriveFileBytes(user.sub, fileId, {
      clientId,
      clientSecret,
    });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${file.fileName.replace(/["\r\n]/g, '')}"`,
    );
    return res.send(file.buffer);
  }

  // 2. Generate Google OAuth URL (Dynamic user state, return target & hint)
  @Get('auth/google-gmail/connect-url')
  @UseGuards(JwtAuthGuard)
  getGmailConnectUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Query('returnTo') returnTo?: string,
  ) {
    const { clientId, redirectUri } = getGoogleGmailCredentials();

    const scopes = encodeURIComponent(
      [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/userinfo.email',
      ].join(' '),
    );

    const loginHintParam = user.email ? `&login_hint=${encodeURIComponent(user.email)}` : '';
    const encodedState = encodeURIComponent(encodeGmailOAuthState(user.sub, returnTo));

    const url = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${clientId}&redirect_uri=${encodeURIComponent(
      redirectUri,
    )}&response_type=code&scope=${scopes}&access_type=offline&prompt=consent&state=${encodedState}${loginHintParam}`;

    return { url };
  }

  @Delete('auth/google-gmail')
  @UseGuards(JwtAuthGuard)
  disconnectGmail(@CurrentUser() user: AuthenticatedUser) {
    return this.universityService.disconnectGmail(user.sub);
  }

  // 3. Google OAuth Redirect Callback: Native Token Exchange + Domain Check & Database Persistence
  @Get('auth/google-gmail/callback')
  async handleGmailCallback(
    @Query('code') code: string,
    @Query('state') rawState: string,
    @Res() res: Response,
  ) {
    const { clientId, clientSecret, redirectUri } = getGoogleGmailCredentials();
    const { userId: stateUserId, returnTo } = decodeGmailOAuthState(rawState);
    let oauthError = '';

    try {
      if (code && code !== 'mock_dev_code' && clientId && clientSecret) {
        const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: clientId,
            client_secret: clientSecret,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
          }),
        });

        const tokenData = (await tokenResponse.json()) as {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
        };

        if (tokenData.access_token && stateUserId) {
          // Fetch the actual authenticated email dynamically from Google API
          let userEmail: string | undefined;
          try {
            const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
              headers: { Authorization: `Bearer ${tokenData.access_token}` },
            });
            if (profileRes.ok) {
              const profile = (await profileRes.json()) as { email?: string };
              userEmail = profile.email;
            }
          } catch (e) {
            console.warn('Could not fetch user profile from Google:', e);
          }

          if (this.academicSyncProfile && userEmail) {
            await this.academicSyncProfile.assertInstitutionalDomainMatch(
              stateUserId,
              userEmail,
            );
          }

          // Persist credentials per-user in PostgreSQL
          await this.universityService.saveGmailCredentials(stateUserId, {
            email: userEmail,
            accessToken: tokenData.access_token,
            refreshToken: tokenData.refresh_token,
            expiresIn: tokenData.expires_in,
          });
        }
      }
    } catch (err: unknown) {
      oauthError = err instanceof Error ? err.message : 'OAuth code exchange failed.';
      console.error('OAuth code exchange / domain check failed:', err);
    }

    if (returnTo === 'mobile' || returnTo === 'desktop') {
      const title = oauthError
        ? 'Institutional Email Domain Required'
        : 'Gmail Connected to Northstar';
      const bodyMsg = oauthError
        ? oauthError
        : 'You can now close this browser tab and return to the Northstar app.';
      return res
        .status(200)
        .type('html')
        .send(
          `<!doctype html><html><body style="font-family:system-ui,sans-serif;text-align:center;padding:48px;background:#0f172a;color:#fff">` +
            `<h2>${title}</h2>` +
            `<p style="color:#cbd5e1">${bodyMsg}</p>` +
            `<p style="margin-top:20px"><a href="northstar://auth/callback?gmail_connected=${oauthError ? 'false' : 'true'}" style="display:inline-block;padding:12px 20px;background:#059669;color:#fff;border-radius:10px;text-decoration:none;font-weight:700">Return to Northstar App</a></p>` +
            `</body></html>`,
        );
    }

    let frontendUrl = process.env.FRONTEND_URL || 'https://workspace-campus-web.vercel.app';
    if (!frontendUrl.startsWith('http://') && !frontendUrl.startsWith('https://')) {
      frontendUrl = `https://${frontendUrl}`;
    }
    frontendUrl = frontendUrl.replace(/\/+$/, '');

    if (oauthError) {
      return res.redirect(
        `${frontendUrl}/academics?oauth_error=${encodeURIComponent(oauthError)}`,
      );
    }

    if (returnTo === 'chat' || returnTo === 'events') {
      return res.redirect(`${frontendUrl}/chat?section=events&gmail_connected=true`);
    }

    return res.redirect(`${frontendUrl}/academics?gmail_connected=true`);
  }

  // 4. Live Ingestion: Scans Past 30 Days using authenticated user's DB credentials + PDF Download + Extraction
  @Post('email-sync/run')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async syncUniversityEmail(
    @CurrentUser() user: AuthenticatedUser,
    @Body() _payload?: SyncCampusEmailsDto,
  ) {
    const credential = await this.universityService.getUserGmailCredential(user.sub);
    const accessToken = credential?.accessToken;
    const refreshToken = credential?.refreshToken;

    if (!accessToken && !refreshToken) {
      return {
        success: false,
        error: 'AUTH_REQUIRED',
        message: 'No Google OAuth token found. Please connect your university Gmail account in MCP & Plugins.',
        updates: [],
        extracted: [],
        scannedCount: 0,
        unreadCount: 0,
      };
    }

    if (this.academicSyncProfile) {
      const { clientId, clientSecret } = getGoogleGmailCredentials();
      return this.academicSyncProfile.processGmailMessages30Days({
        userId: user.sub,
        universityId: user.universityId,
        accessToken: accessToken || '',
        refreshToken,
        connectedEmail: credential?.email || null,
        oauthCreds: { clientId, clientSecret },
      });
    }

    return {
      success: false,
      error: 'SYNC_SERVICE_UNAVAILABLE',
      updates: [],
      extracted: [],
      scannedCount: 0,
      unreadCount: 0,
    };
  }


  // 5. Authentication & Verification
  @Post('request-otp')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  requestOtp(@Body() dto: RequestUniversityOtpDto) {
    return this.universityService.requestOtp(dto);
  }

  @Post('claim')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @HttpCode(HttpStatus.CREATED)
  async claim(
    @Body() dto: ClaimUniversityDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.universityService.claim(dto);
    res.cookie('token', result.accessToken, COOKIE_OPTIONS);
    return result;
  }

  // 6. Campus Notices & WhatsApp Ingestion
  @Get('notices')
  @UseGuards(JwtAuthGuard)
  getNotices(@CurrentUser() user: AuthenticatedUser) {
    this.academicSyncProfile?.triggerBackgroundSyncForUser?.(user.sub, user.universityId);
    return this.universityService.getNotices(user.universityId);
  }

  @Post('notices')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  createNotice(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateNoticeDto,
  ) {
    return this.universityService.createNotice(user.universityId, user.sub, body);
  }

 // 7. Campus Events
  @Get('events')
  @UseGuards(JwtAuthGuard)
  getEvents(@CurrentUser() user: AuthenticatedUser) {
    return this.universityService.getEvents(user.universityId, user.sub);
  }

  @Post('events')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  createEvent(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: CreateCampusEventDto,
  ) {
    return this.universityService.createEvent(user.universityId, user.sub, body);
  }

  @Post('events/:id/interest')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  toggleEventInterest(
    @Param('id') id: string,
    @Body() body: ToggleEventInterestDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.universityService.toggleEventInterest(
      id,
      body.interested,
      {
        id: user.sub,
        fullName: user.fullName,
        email: user.email,
      },
      user.universityId,
    );
  }

  // 8. Assignments & Coursework
  @Get('assignments')
  @UseGuards(JwtAuthGuard)
  getAssignments(@CurrentUser() user: AuthenticatedUser) {
    this.academicSyncProfile?.triggerBackgroundSyncForUser?.(user.sub, user.universityId);
    return this.universityService.getAssignments(user.universityId);
  }

  @Patch('assignments/:id/status')
  @UseGuards(JwtAuthGuard)
  updateAssignmentStatus(
    @Param('id') id: string,
    @Body() body: UpdateAssignmentStatusDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.universityService.updateAssignmentStatus(id, body.status, user?.universityId);
  }

  // 9. Attendance Tracking
  @Get('attendance')
  @UseGuards(JwtAuthGuard)
  getAttendance(@CurrentUser() user: AuthenticatedUser) {
    return this.universityService.getAttendance(user.universityId, user.sub);
  }

  @Post('attendance/log')
  @UseGuards(JwtAuthGuard)
  logAttendance(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: LogAttendanceDto,
  ) {
    return this.universityService.logAttendance(
      user.universityId,
      user.sub,
      body.subjectName,
      body.attended,
    );
  }

  @Post('attendance/adjust')
  @UseGuards(JwtAuthGuard)
  adjustAttendance(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AdjustAttendanceDto,
  ) {
    return this.universityService.adjustAttendance(
      user.universityId,
      user.sub,
      body.subjectName,
      body.attended,
      body.total,
    );
  }

  @Delete('attendance/:subjectName')
  @UseGuards(JwtAuthGuard)
  deleteAttendance(
    @CurrentUser() user: AuthenticatedUser,
    @Param('subjectName') subjectName: string,
  ) {
    return this.universityService.deleteAttendance(
      user.universityId,
      user.sub,
      decodeURIComponent(subjectName),
    );
  }

  // 10. Academic Notes & Question Forum
  @Get('notes')
  @UseGuards(JwtAuthGuard)
  getNotes(@CurrentUser() user: AuthenticatedUser) {
    return this.universityService.getNotes(user.universityId);
  }

  @Post('notes')
  @UseGuards(JwtAuthGuard)
  createNote(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateNoteDto) {
    return this.universityService.createNote(user.universityId, user.sub, dto);
  }

  @Get('questions')
  @UseGuards(JwtAuthGuard)
  getQuestions(@CurrentUser() user: AuthenticatedUser) {
    return this.universityService.getQuestions(user.universityId);
  }

  @Post('questions')
  @UseGuards(JwtAuthGuard)
  createQuestion(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateQuestionDto) {
    return this.universityService.createQuestion(user.universityId, user.sub, dto);
  }

  // 13. University Timetable Persistence & Real-time Live Broadcast
  @Get('timetable')
  @UseGuards(JwtAuthGuard)
  async getTimetable(
    @CurrentUser() user: AuthenticatedUser,
    @Query('branch') branch?: string,
    @Query('semester') semester?: string,
    @Query('batch') batch?: string,
  ) {
    if (!user?.universityId) {
      throw new BadRequestException('Institutional university workspace required.');
    }

    const selectedBranch = branch || 'CSE';
    const selectedSem = semester ? Number(semester) : 1;

    const timetable = await this.universityService.getTimetable(
      selectedBranch,
      selectedSem,
      user.universityId,
      batch,
    );

    return timetable || { schedule: [], roomNo: '', effectiveDate: '' };
  }

  @Post('timetable')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async saveTimetable(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SaveTimetableDto,
  ) {
    if (!user?.universityId) {
      throw new BadRequestException('Institutional university workspace required.');
    }

    const targetUniversityId = user.universityId;

    const saved = await this.universityService.saveTimetable({
      branch: dto.branch || 'CSE',
      semester: Number(dto.semester) || 1,
      batch: dto.batch,
      schedule: dto.schedule,
      subjects: dto.subjects,
      roomNo: dto.roomNo,
      effectiveDate: dto.effectiveDate,
      universityId: targetUniversityId,
    });

    // Broadcast live event via Socket.IO strictly to the tenant room
    if (this.chatGateway?.server) {
      this.chatGateway.server
        .to(`university:${targetUniversityId}`)
        .emit('timetable:updated', {
          branch: saved.branch || dto.branch || 'CSE',
          semester: Number(dto.semester) || 1,
          batch: dto.batch || 'All',
          roomNo: saved.roomNo || dto.roomNo || '',
          effectiveDate: saved.effectiveDate || dto.effectiveDate || '',
          universityId: targetUniversityId,
        });
    }

    return { success: true, data: saved };
  }

  private extractReadableTextFromBase64Document(cleanBase64: string): string {
    return extractPdfOrDocumentReadableText(cleanBase64);
  }

  private async tryGroqVisionOrTextExtraction(params: {
    prompt: string;
    cleanBase64: string;
    mimeType: string;
  }): Promise<{ rawText: string; modelUsed: string } | null> {
    const groqKey = (process.env.GROQ_API_KEY || '').trim();
    if (!groqKey) return null;

    if (params.mimeType.startsWith('image/')) {
      const visionModels = await fetchAvailableGroqModels(groqKey, {
        visionOnly: true,
      });
      for (const model of visionModels) {
        try {
          const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${groqKey}`,
            },
            signal: AbortSignal.timeout(18000),
            body: JSON.stringify({
              model,
              temperature: 0.1,
              max_tokens: 3200,
              response_format: { type: 'json_object' },
              messages: [
                {
                  role: 'user',
                  content: [
                    { type: 'text', text: params.prompt },
                    {
                      type: 'image_url',
                      image_url: {
                        url: `data:${params.mimeType};base64,${params.cleanBase64}`,
                      },
                    },
                  ],
                },
              ],
            }),
          });
          if (!res.ok) continue;
          const data = (await res.json()) as any;
          const text = data?.choices?.[0]?.message?.content;
          if (text) return { rawText: text, modelUsed: model };
        } catch {
          // try next model
        }
      }
      // Never feed binary image bytes as text to text-only LLMs (prevents "I'm unable..." gibberish errors)
      return null;
    }

    const isPdfOrText =
      params.mimeType === 'application/pdf' || params.mimeType.startsWith('text/');
    if (!isPdfOrText) {
      return null;
    }

    const extractedText = this.extractReadableTextFromBase64Document(params.cleanBase64);
    if (extractedText.length >= 60) {
      try {
        const res = await callGroqChatCompletion({
          apiKey: groqKey,
          messages: [
            {
              role: 'system',
              content:
                'You are a strict JSON API. Reply ONLY with a single raw valid JSON object matching the schema. Never include conversational prose.',
            },
            {
              role: 'user',
              content: `${params.prompt}\n\nDocument text content:\n${extractedText.slice(0, 12000)}`,
            },
          ],
          temperature: 0.1,
          maxTokens: 3200,
        });
        if (res?.text) {
          return { rawText: res.text, modelUsed: res.modelUsed };
        }
      } catch {
        // fall through
      }
    }
    return null;
  }

  // Dynamic AI Timetable Parser with Hugging Face Vision/PDF + Groq + Gemini fallback & IIIT credit normalization
  @Post('timetable/parse-document')
  @UseGuards(JwtAuthGuard)
  async parseTimetableDocument(@Body() body: ParseTimetableDocumentDto) {
    const hfKey = (process.env.HUGGINGFACE_API_KEY || '').trim();
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    const groqKey = (process.env.GROQ_API_KEY || '').trim();

    if (!hfKey && !apiKey && !groqKey) {
      return {
        success: false,
        error:
          'No AI provider key (HUGGINGFACE_API_KEY, GROQ_API_KEY, or GEMINI_API_KEY) is configured.',
      };
    }

    const branch = body.branch || 'CSE';
    const semester = body.semester || 1;
    const batchLabel = body.batch && body.batch !== 'All' ? ` (${body.batch})` : '';

    const prompt = `You are an academic schedule extractor. Analyze this uploaded timetable document.
Target: B.Tech Semester ${semester} - ${branch}${batchLabel}.
1. Match slot letters in the timetable grid (Slot A, Slot Z, Slot B, Slot L, Slot F, Slot P, Slot E, ILC, Music, Yoga, etc.) with the legend table at the bottom of the page.
2. If the document specifies batch splits (e.g. Batch A / Batch B / Lab B1 / Lab B2), extract the classes belonging to ${body.batch && body.batch !== 'All' ? body.batch : 'the primary active section'} and EXCLUDE Lunch / Recess / Break periods from slots.
3. Resolve each slot into its full Subject name, Course Code, Room, and Faculty name.
4. Include Monday through Friday (up to 8 teaching periods/day, 9 AM to 6 PM).
5. Derive unique subjects with code, faculty, classesPerWeek, and realistic IIIT credits (total ~22 credits/semester: core math/CS = 4, ECE/Verilog = 3, labs/IoT/workshop/ILC = 2, entrepreneurship = 1, Music/Yoga = 0).

Return ONLY a strict raw JSON object with this exact structure (no markdown fences, no backticks, no comments):
{
  "institution": "Dr. Shyama Prasad Mukherjee IIIT Naya Raipur",
  "roomNo": "Room 138",
  "effectiveDate": "24/08/2026",
  "batch": "${body.batch || 'All'}",
  "timetable": [
    {
      "day": "Monday",
      "dateStr": "Day 1",
      "isToday": false,
      "classCount": 8,
      "slots": [
        {
          "id": "slot-mon-1",
          "subjectName": "Music",
          "code": "CL101",
          "type": "Theory",
          "startTime": "09:00",
          "endTime": "09:55",
          "room": "Room 138",
          "faculty": "Dr. Darash",
          "isToday": false
        }
      ]
    }
  ],
  "subjects": [
    {
      "id": "sub-1",
      "name": "Linear Algebra & Matrix Analysis",
      "code": "MA102",
      "faculty": "Dr. Mithilesh",
      "classesPerWeek": 4,
      "credits": 4,
      "assignmentsCount": 2,
      "filesCount": 4,
      "unitsCompleted": 1,
      "totalUnits": 4,
      "attendancePct": 85
    }
  ]
}`;

    // Clean base64 string
    const cleanBase64 = (body.fileBase64 || '')
      .replace(/^data:.*?;base64,/, '')
      .replace(/[\r\n\s]/g, '');
    const mimeType = body.mimeType || 'application/pdf';

    const requestPayload = {
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType,
                data: cleanBase64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
      },
    };

    const normalizeExtractedTimetable = (rawText: string, modelUsed: string) => {
      try {
        const stripped = rawText
          .replace(/^```json\s*/i, '')
          .replace(/^```\s*/i, '')
          .replace(/```\s*$/g, '')
          .trim();
        const firstBrace = stripped.indexOf('{');
        const lastBrace = stripped.lastIndexOf('}');
        if (firstBrace < 0 || lastBrace <= firstBrace) {
          return null;
        }
        const candidateJson = stripped.slice(firstBrace, lastBrace + 1);
        const parsed = JSON.parse(candidateJson);
        if (!Array.isArray(parsed?.timetable) || parsed.timetable.length === 0) {
          return null;
        }
        parsed.timetable = sanitizeTimetableDays(parsed.timetable);
        if (Array.isArray(parsed?.subjects)) {
          parsed.subjects = parsed.subjects.map((sub: any, idx: number) => ({
            ...sub,
            id: sub?.id || `sub-${idx + 1}`,
            credits: computeIiitSubjectCredits(
              String(sub?.name || ''),
              String(sub?.code || ''),
              Number(sub?.classesPerWeek || 4),
            ),
          }));
        }
        return {
          success: true,
          data: parsed,
          modelUsed,
        };
      } catch {
        return null;
      }
    };

    const providerErrors: string[] = [];
    let lastError = 'Unable to extract timetable JSON from the uploaded file.';

    // 1. Hugging Face Vision / PDF Text extraction (primary when configured)
    if (hfKey) {
      try {
        const hfRes = await callHuggingFaceVisionOrText({
          apiKey: hfKey,
          prompt,
          cleanBase64,
          mimeType,
          systemPrompt:
            'You are a strict JSON academic timetable parser. Output ONLY a single valid JSON object matching the exact schema with no prose.',
          maxTokens: 3200,
        });
        if (hfRes?.text) {
          const normalized = normalizeExtractedTimetable(
            hfRes.text,
            `hf:${hfRes.modelUsed}`,
          );
          if (normalized) return normalized;
          lastError = `HuggingFace (${hfRes.modelUsed}) could not read structured timetable slots from this file.`;
          providerErrors.push(lastError);
        } else {
          providerErrors.push('HuggingFace: No Vision/PDF response returned.');
        }
      } catch (err: unknown) {
        lastError = err instanceof Error ? err.message : lastError;
        providerErrors.push(`HuggingFace: ${lastError}`);
      }
    }

    // 2. Groq Vision / PDF Text fallback
    if (groqKey) {
      try {
        const groqRes = await this.tryGroqVisionOrTextExtraction({
          prompt,
          cleanBase64,
          mimeType,
        });
        if (groqRes?.rawText) {
          const normalized = normalizeExtractedTimetable(groqRes.rawText, groqRes.modelUsed);
          if (normalized) return normalized;
          lastError = `Groq (${groqRes.modelUsed}) could not read structured timetable slots from this file.`;
          providerErrors.push(lastError);
        }
      } catch (err: unknown) {
        lastError = err instanceof Error ? err.message : lastError;
        providerErrors.push(`Groq: ${lastError}`);
      }
    }

    // 3. Google Gemini Vision / PDF fallback
    if (apiKey) {
      const candidateModels = await probeAndSelectGeminiModels(apiKey, {
        probeIfUncached: true,
      });
      for (const model of candidateModels) {
        try {
          const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey,
              },
              signal: AbortSignal.timeout(22000),
              body: JSON.stringify(requestPayload),
            },
          );

          const json = await response.json();

          if (!response.ok || json.error) {
            markGeminiModelResult(apiKey, model, false, response.status);
            const reason = json.error?.message || json.error?.status || response.statusText;
            lastError = `Google (${model}): ${reason}`;
            providerErrors.push(lastError);
            continue;
          }

          const rawText = json.candidates?.[0]?.content?.parts
            ?.map((p: any) => p?.text || '')
            .filter(Boolean)
            .join('');
          if (rawText) {
            markGeminiModelResult(apiKey, model, true, response.status);
            const normalized = normalizeExtractedTimetable(rawText, model);
            if (normalized) return normalized;
            lastError = `AI (${model}) could not read a clear timetable grid from this file.`;
          }
        } catch (err: unknown) {
          lastError = err instanceof Error ? err.message : 'Request failed';
          providerErrors.push(`Google (${model}): ${lastError}`);
        }
      }
    }

    const joined = `${lastError} ${providerErrors.join(' ')}`.toLowerCase();
    return {
      success: false,
      error:
        joined.includes('quota') || joined.includes('429') || joined.includes('resource_exhausted')
          ? 'AI Vision quota is temporarily busy. Please select a verified institution preset or retry in 30 seconds.'
          : providerErrors[0] || lastError,
    };
  }

  // 11. Faculty Directory & Lost & Found Resources
  @Get('resources')
  @UseGuards(JwtAuthGuard)
  async getResources(@CurrentUser() user: AuthenticatedUser) {
    return this.universityService.getResources(user.universityId);
  }

  // 12. Automated AI Extraction from Faculty Document (Image/PDF)
  @Post('faculty/auto-extract')
  @UseGuards(JwtAuthGuard)
  async autoExtractFaculty(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: AutoExtractFacultyDto,
  ) {
    const hfKey = (process.env.HUGGINGFACE_API_KEY || '').trim();
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    const groqKey = (process.env.GROQ_API_KEY || '').trim();
    if (!hfKey && !apiKey && !groqKey) {
      return {
        success: false,
        error: 'HUGGINGFACE_API_KEY, GROQ_API_KEY, and GEMINI_API_KEY are missing from environment variables.',
      };
    }

    const cleanBase64 = (body.fileBase64 || '')
      .replace(/^data:.*?;base64,/, '')
      .replace(/[\r\n\s]/g, '');
    const mimeType = body.mimeType || 'application/pdf';

    const prompt = `You are an academic roster parser. Extract all faculty staff, professors, and instructors from this document.
Return ONLY a valid JSON array of objects with this structure (no markdown fences, no backticks, no comments):
[
  {
    "name": "Full name with title (e.g. Dr. John Doe)",
    "department": "Department or subject (e.g. Computer Science)",
    "cabin": "Cabin or room number if available",
    "officeHours": "Visiting or office hours if available, otherwise 'By appointment'",
    "email": "Valid email address if present, otherwise empty string"
  }
]`;

    const requestPayload = {
      contents: [
        {
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType,
                data: cleanBase64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
      },
    };

    const trySaveFaculty = async (rawText: string) => {
      const cleanJson = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```\s*$/, '')
        .replace(/^[\s\S]*?(\[[\s\S]*\])[\s\S]*$/, '$1')
        .trim();

      const extractedList = JSON.parse(cleanJson);
      if (Array.isArray(extractedList) && extractedList.length > 0) {
        await this.universityService.saveExtractedFaculty(user.universityId, extractedList);
        return extractedList.length;
      }
      return 0;
    };

    if (hfKey) {
      try {
        const hfRes = await callHuggingFaceVisionOrText({
          apiKey: hfKey,
          prompt,
          cleanBase64,
          mimeType,
          maxTokens: 2048,
        });
        if (hfRes?.text) {
          const count = await trySaveFaculty(hfRes.text);
          if (count > 0) return { success: true, count, provider: 'huggingface', model: hfRes.modelUsed };
        }
      } catch (err: unknown) {
        console.warn('Faculty extraction Hugging Face failed, trying Groq/Gemini fallback:', err);
      }
    }

    if (groqKey) {
      try {
        const groqRes = await this.tryGroqVisionOrTextExtraction({
          prompt,
          cleanBase64,
          mimeType,
        });
        if (groqRes?.rawText) {
          const count = await trySaveFaculty(groqRes.rawText);
          if (count > 0) return { success: true, count, provider: 'groq', model: groqRes.modelUsed };
        }
      } catch (err: unknown) {
        console.warn('Faculty extraction Groq fallback failed:', err);
      }
    }

    if (apiKey) {
      const candidateModels = await probeAndSelectGeminiModels(apiKey, {
        probeIfUncached: true,
      });
      for (const model of candidateModels) {
        try {
          const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey,
              },
              signal: AbortSignal.timeout(16000),
              body: JSON.stringify(requestPayload),
            },
          );

          const json = await response.json();
          if (!response.ok || json.error) {
            markGeminiModelResult(apiKey, model, false, response.status);
            continue;
          }
          const rawText = json.candidates?.[0]?.content?.parts
            ?.map((p: any) => p?.text || '')
            .filter(Boolean)
            .join('');
          if (rawText) {
            markGeminiModelResult(apiKey, model, true, response.status);
            const count = await trySaveFaculty(rawText);
            if (count > 0) return { success: true, count, provider: 'gemini', model };
          }
        } catch (err: unknown) {
          console.warn(`Faculty extraction failed on model ${model}:`, err);
        }
      }
    }

    return { success: false, error: 'Failed to extract faculty from document.' };
  }

  // 14. Exam Schedules Persistence
  @Get('exams')
  @UseGuards(JwtAuthGuard)
  getExams(@CurrentUser() user: AuthenticatedUser) {
    this.academicSyncProfile?.triggerBackgroundSyncForUser?.(user.sub, user.universityId);
    return this.universityService.getExams(user.universityId);
  }

  @Post('exams')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  createExam(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateExamDto,
  ) {
    return this.universityService.createExam(user.universityId, dto);
  }

  // 15. Practicals Persistence
  @Get('practicals')
  @UseGuards(JwtAuthGuard)
  getPracticals(@CurrentUser() user: AuthenticatedUser) {
    return this.universityService.getPracticals(user.universityId);
  }

  @Post('practicals')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  createPractical(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePracticalDto,
  ) {
    return this.universityService.createPractical(user.universityId, dto);
  }

  @Patch('practicals/:id/complete')
  @UseGuards(JwtAuthGuard)
  togglePracticalComplete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: TogglePracticalCompleteDto,
  ) {
    if (!user?.universityId) {
      throw new BadRequestException('Institutional university workspace required.');
    }
    return this.universityService.togglePracticalComplete(
      id,
      body.completed,
      user.universityId,
    );
  }

  // 16. Assignments Create & Notes Download Counter
  @Post('assignments')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  createAssignment(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateAssignmentDto,
  ) {
    return this.universityService.createAssignment(user.universityId, user.sub, dto);
  }

  @Post('notes/:id/download')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  incrementNoteDownload(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.universityService.incrementNoteDownload(id, user.universityId);
  }

  // 17. Personal Student Tasks
  @Get('tasks')
  @UseGuards(JwtAuthGuard)
  getTasks(@CurrentUser() user: AuthenticatedUser) {
    return this.universityService.getTasks(user.sub, user.universityId);
  }

  @Post('tasks')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  createTask(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateStudentTaskDto,
  ) {
    return this.universityService.createTask(user.sub, user.universityId, dto);
  }

  @Patch('tasks/:id')
  @UseGuards(JwtAuthGuard)
  updateTask(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: UpdateStudentTaskDto,
  ) {
    return this.universityService.updateTask(id, user.sub, body);
  }

  @Delete('tasks/:id')
  @UseGuards(JwtAuthGuard)
  deleteTask(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.universityService.deleteTask(id, user.sub);
  }

  // 18. Hostel/Mess/Academic Complaints Desk
  @Get('complaints')
  @UseGuards(JwtAuthGuard)
  getComplaints(@CurrentUser() user: AuthenticatedUser) {
    return this.universityService.getComplaints(user.universityId, user.sub, user.role);
  }

  @Post('complaints')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  createComplaint(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateComplaintDto,
  ) {
    return this.universityService.createComplaint(user.universityId, user.sub, dto);
  }

  @Patch('complaints/:id/status')
  @UseGuards(JwtAuthGuard)
  updateComplaintStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: UpdateComplaintStatusDto,
  ) {
    return this.universityService.updateComplaintStatus(
      id,
      user.universityId,
      body.status,
    );
  }

  // 19. Faculty & Lost/Found Writes
  @Post('faculty')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  createFaculty(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateFacultyDto,
  ) {
    return this.universityService.createFaculty(user.universityId, dto);
  }

  @Post('lost-found')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  createLostFound(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateLostFoundDto,
  ) {
    if (this.academicSyncProfile) {
      return this.academicSyncProfile.createLostFoundEnhanced(
        user.universityId,
        user.sub,
        user.fullName || 'Campus Student',
        dto,
      );
    }
    return this.universityService.createLostFound(user.universityId, dto);
  }

  @Get('lost-found')
  @UseGuards(JwtAuthGuard)
  listLostFound(
    @CurrentUser() user: AuthenticatedUser,
    @Query('status') status?: string,
    @Query('category') category?: string,
    @Query('search') search?: string,
  ) {
    if (this.academicSyncProfile) {
      return this.academicSyncProfile.listLostFound(user.universityId, {
        status,
        category,
        search,
      });
    }
    return this.universityService.getResources(user.universityId);
  }

  @Patch('lost-found/:id/status')
  @UseGuards(JwtAuthGuard)
  updateLostFoundStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: UpdateLostFoundStatusDto,
  ) {
    if (this.academicSyncProfile) {
      return this.academicSyncProfile.updateLostFoundEnhanced(
        id,
        user.universityId,
        body.status,
        body.claimedByName,
      );
    }
    return this.universityService.updateLostFoundStatus(
      id,
      user.universityId,
      body.status,
    );
  }

  // 20. Student Academic Overview Summary
  @Get('summary')
  @UseGuards(JwtAuthGuard)
  getStudentSummary(@CurrentUser() user: AuthenticatedUser) {
    return this.universityService.getStudentSummary(user.universityId, user.sub);
  }

  // 21. Live Subjects Catalog CRUD
  @Get('subjects')
  @UseGuards(JwtAuthGuard)
  getSubjects(
    @CurrentUser() user: AuthenticatedUser,
    @Query('branch') branch?: string,
    @Query('semester') semester?: string,
  ) {
    return (
      this.academicSyncProfile?.getSubjects(
        user.universityId,
        user.sub,
        branch || 'CSE',
        semester ? Number(semester) : 1,
      ) || []
    );
  }

  @Post('subjects')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  createSubject(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateSubjectDto,
  ) {
    if (!this.academicSyncProfile) {
      throw new BadRequestException('Subject service unavailable.');
    }
    return this.academicSyncProfile.createSubject(user.universityId, dto);
  }

  @Patch('subjects/:id')
  @UseGuards(JwtAuthGuard)
  updateSubject(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateSubjectDto,
  ) {
    if (!this.academicSyncProfile) {
      throw new BadRequestException('Subject service unavailable.');
    }
    return this.academicSyncProfile.updateSubject(id, user.universityId, dto);
  }

  @Delete('subjects/:id')
  @UseGuards(JwtAuthGuard)
  deleteSubject(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    if (!this.academicSyncProfile) {
      throw new BadRequestException('Subject service unavailable.');
    }
    return this.academicSyncProfile.deleteSubject(id, user.universityId);
  }

  // 22. Delete endpoints for Exams, Practicals, Assignments
  @Delete('exams/:id')
  @UseGuards(JwtAuthGuard)
  deleteExam(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.universityService.deleteExam(id, user.universityId);
  }

  @Delete('practicals/:id')
  @UseGuards(JwtAuthGuard)
  deletePractical(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.universityService.deletePractical(id, user.universityId);
  }

  @Delete('assignments/:id')
  @UseGuards(JwtAuthGuard)
  deleteAssignment(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.universityService.deleteAssignment(id, user.universityId);
  }

  // 23. WhatsApp Selective Group Chat Sync
  @Post('whatsapp/parse-and-sync')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  parseAndSyncWhatsApp(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: WhatsAppSelectiveSyncDto,
  ) {
    if (!this.academicSyncProfile) {
      throw new BadRequestException('WhatsApp ingestion service unavailable.');
    }
    return this.academicSyncProfile.parseAndSyncWhatsApp(
      user.sub,
      user.universityId,
      dto,
    );
  }

  // 24. University Persistent Binary Assets (Lost & Found photos, ID cards, Resume, Banner, Portfolio)
  @Post('assets/upload')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  uploadUniversityAsset(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UploadUniversityAssetDto,
  ) {
    if (!this.academicSyncProfile) {
      throw new BadRequestException('Asset upload service unavailable.');
    }
    return this.academicSyncProfile.uploadUniversityAsset(user.sub, dto);
  }

  // 25. Northstar Campus Student Identity & 10-Section Portfolio Profile
  @Get('student-profile/me')
  @UseGuards(JwtAuthGuard)
  getMyStudentProfile(@CurrentUser() user: AuthenticatedUser) {
    if (!this.academicSyncProfile) {
      throw new BadRequestException('Student profile service unavailable.');
    }
    return this.academicSyncProfile.getMyStudentProfile(user.sub, user.universityId);
  }

  @Patch('student-profile/me')
  @Put('student-profile/me')
  @UseGuards(JwtAuthGuard)
  upsertMyStudentProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateStudentProfileDto,
  ) {
    if (!this.academicSyncProfile) {
      throw new BadRequestException('Student profile service unavailable.');
    }
    return this.academicSyncProfile.upsertMyStudentProfile(
      user.sub,
      user.universityId,
      dto,
    );
  }

  @Post('student-profile/verification/submit')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  submitStudentVerification(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SubmitStudentVerificationDto,
  ) {
    if (!this.academicSyncProfile) {
      throw new BadRequestException('Student verification service unavailable.');
    }
    return this.academicSyncProfile.submitStudentVerification(
      user.sub,
      user.universityId,
      dto,
    );
  }

  @Get('student-profile/public/:userId')
  @UseGuards(JwtAuthGuard)
  getPublicStudentProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId') targetUserId: string,
  ) {
    if (!this.academicSyncProfile) {
      throw new BadRequestException('Student profile service unavailable.');
    }
    return this.academicSyncProfile.getPublicStudentProfile(
      targetUserId,
      user.sub,
      user.universityId,
      user.role,
    );
  }
}