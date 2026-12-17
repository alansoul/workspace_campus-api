/**
 * @file workflow-growth.controller.ts
 * @description Exposes freelance workflow & growth endpoints: secure file/folder uploads, portfolios, notifications, pre-hire chat, milestone auto-approve, invitations, saved searches, hourly work sessions, change orders, reputation, and AI workflow assistance.
 * @architecture Mounted at `/freelance` inside `FreelanceModule`; validates uploads with Multer allowlists/blocklists, optionally persists files to `CloudStorageService` (with local `/api/chat/files` fallback), and delegates domain operations to `WorkflowGrowthService`.
 */
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Optional,
  Param,
  Patch,
  Post,
  Put,
  UploadedFile,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import multer from 'multer';
import { existsSync, mkdirSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { CloudStorageService } from '../../../common/storage/cloud-storage.service.js';
import { CurrentUser } from '../../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import { WorkflowGrowthService } from '../services/workflow-growth.service.js';

// Ensure the local Multer staging directory exists before handling file uploads.
const uploadDir = resolve(process.cwd(), 'uploads');
if (!existsSync(uploadDir)) {
  mkdirSync(uploadDir, { recursive: true });
}

/** Executable and script file extensions rejected unconditionally to prevent malware/script uploads. */
export const BLOCKED_EXECUTABLE_EXTS = new Set([
  '.exe', '.msi', '.bat', '.cmd', '.com', '.scr', '.pif',
  '.vbs', '.vbe', '.ps1', '.sh', '.dll', '.sys', '.cpl',
  '.hta', '.jar', '.reg', '.lnk', '.dmg', '.pkg',
]);

/** Allowlisted file extensions permitted for freelance deliverables, proposals, portfolios, and profile media. */
export const FREELANCE_UPLOAD_EXTS = new Set([
  // Images
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg', '.avif', '.heic', '.heif', '.bmp', '.tif', '.tiff', '.ico',
  // Audio
  '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.flac', '.wma', '.aiff', '.mid', '.midi',
  // Video
  '.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi', '.mpeg', '.mpg', '.3gp',
  // Documents & PDFs
  '.pdf', '.doc', '.docx', '.odt', '.rtf', '.txt', '.md', '.markdown', '.pages', '.epub',
  // Spreadsheets & Data
  '.xls', '.xlsx', '.ods', '.csv', '.tsv', '.numbers', '.json', '.xml', '.yaml', '.yml', '.sql', '.ipynb',
  // Presentations
  '.ppt', '.pptx', '.odp', '.key',
  // Archives & Bundles
  '.zip', '.rar', '.7z', '.tar', '.gz', '.tgz', '.bz2', '.xz',
  // Design, Video Editing, 3D, Captions & Code
  '.psd', '.psb', '.ai', '.eps', '.fig', '.sketch', '.xd', '.indd',
  '.prproj', '.aep', '.drp', '.blend', '.obj', '.fbx', '.stl', '.glb', '.gltf',
  '.dwg', '.dxf', '.step', '.stp', '.srt', '.vtt', '.ass', '.lrc',
  '.html', '.css', '.scss', '.js', '.jsx', '.ts', '.tsx', '.py', '.java',
  '.kt', '.swift', '.dart', '.go', '.rs', '.c', '.cpp', '.h', '.php', '.rb',
  '.apk', '.ipa',
]);

/** Normalized media/file category tags used by the UI and metadata responses. */
export type DeliverableAttachmentKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'document'
  | 'archive'
  | 'code'
  | 'other';

/**
 * Classifies an uploaded file into a `DeliverableAttachmentKind` based on its file extension and MIME type.
 * @param fileName Original filename provided by the uploader.
 * @param mimeType Optional MIME type header from Multer.
 */
export function classifyAttachmentKind(
  fileName: string,
  mimeType?: string,
): DeliverableAttachmentKind {
  // Why: Strip optional MIME parameters (e.g., "; charset=utf-8") before comparing MIME prefixes.
  const ext = extname(fileName || '').toLowerCase();
  const mime = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (ext === '.pdf' || mime === 'application/pdf') return 'pdf';
  if (
    ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg', '.avif', '.heic', '.heif', '.bmp', '.tif', '.tiff', '.ico'].includes(ext) ||
    mime.startsWith('image/')
  ) {
    return 'image';
  }
  if (
    ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.flac', '.wma', '.aiff', '.mid', '.midi'].includes(ext) ||
    mime.startsWith('audio/')
  ) {
    return 'audio';
  }
  if (
    ['.mp4', '.webm', '.mov', '.m4v', '.mkv', '.avi', '.mpeg', '.mpg', '.3gp'].includes(ext) ||
    mime.startsWith('video/')
  ) {
    return 'video';
  }
  if (['.zip', '.rar', '.7z', '.tar', '.gz', '.tgz', '.bz2', '.xz'].includes(ext)) {
    return 'archive';
  }
  if (
    ['.doc', '.docx', '.odt', '.rtf', '.txt', '.md', '.markdown', '.pages', '.epub', '.xls', '.xlsx', '.ods', '.csv', '.tsv', '.numbers', '.ppt', '.pptx', '.odp', '.key'].includes(ext)
  ) {
    return 'document';
  }
  if (
    ['.json', '.xml', '.yaml', '.yml', '.sql', '.ipynb', '.html', '.css', '.scss', '.js', '.jsx', '.ts', '.tsx', '.py', '.java', '.kt', '.swift', '.dart', '.go', '.rs', '.c', '.cpp', '.h', '.php', '.rb', '.srt', '.vtt', '.ass'].includes(ext)
  ) {
    return 'code';
  }
  return 'other';
}

/**
 * Checks whether an uploaded filename passes both the executable blocklist and the freelance extension allowlist.
 * @param fileName Original filename to validate.
 */
export function isAllowedFreelanceUpload(fileName: string): boolean {
  const ext = extname(fileName || '').toLowerCase();
  if (!ext || BLOCKED_EXECUTABLE_EXTS.has(ext)) return false;
  return FREELANCE_UPLOAD_EXTS.has(ext);
}

/**
 * Cleans an optional folder relative path submitted with batch/folder uploads.
 * @param raw Untrusted relative path string from the client.
 */
function sanitizeRelativePath(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  // Why: Normalize Windows backslashes and strip '.' / '..' segments to prevent directory-traversal paths, then cap length.
  const cleaned = raw
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/')
    .slice(0, 240);
  return cleaned || undefined;
}

/** Shared Multer disk-storage configuration (unique `fl-*` filenames, 100 MB cap, extension allowlist filter). */
const freelanceMulterOptions = {
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (_req: unknown, file: Express.Multer.File, cb: (error: Error | null, filename: string) => void) => {
      // Why: Generate a collision-resistant filename while keeping the sanitized lowercase extension.
      const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
      cb(null, `fl-${unique}${extname(file.originalname).toLowerCase()}`);
    },
  }),
  // Cap individual uploaded files at 100 MB.
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (_req: unknown, file: Express.Multer.File, cb: (error: Error | null, acceptFile: boolean) => void) => {
    if (!isAllowedFreelanceUpload(file.originalname)) {
      cb(
        new BadRequestException(
          `Unsupported or unsafe file type (${extname(file.originalname) || 'no extension'}).`,
        ),
        false,
      );
      return;
    }
    cb(null, true);
  },
};

/**
 * Handles freelance workflow tooling and growth features: file uploads, portfolios, notifications,
 * pre-hire chat, milestone auto-approve, invitations, saved searches, hourly work logs, change orders, reputation, and AI assist.
 */
@Controller('freelance')
export class WorkflowGrowthController {
  /** Injects the workflow growth service and optional cloud object-storage adapter. */
  constructor(
    private readonly svc: WorkflowGrowthService,
    @Optional() private readonly cloudStorage?: CloudStorageService,
  ) {}

  /**
   * Moves/persists a Multer-staged file to cloud storage when configured, or falls back to a local API download URL.
   * @param file Uploaded Multer file metadata.
   * @param relativePath Optional client-supplied folder path preserved in the attachment metadata.
   */
  private async persistUploadedFile(
    file: Express.Multer.File,
    relativePath?: string,
  ) {
    // Step 1: Sanitize any relative folder path and determine attachment category + cloud folder destination.
    const safeRelPath = sanitizeRelativePath(relativePath);
    const kind = classifyAttachmentKind(file.originalname, file.mimetype);
    const cloudFolder =
      this.cloudStorage?.resolveDomainFolder?.(
        'freelance',
        file.originalname || file.filename,
        file.mimetype,
      ) || 'northstar/freelance';
    // Step 2: Upload to cloud storage (R2/Cloudinary) if `CloudStorageService` is available in this environment.
    const cloud = this.cloudStorage
      ? await this.cloudStorage.uploadFile({
          localPath: file.path,
          fileName: file.filename,
          mimeType: file.mimetype,
          folder: cloudFolder,
        })
      : null;

    if (cloud) {
      const deliveryUrl =
        this.cloudStorage?.resolveDeliveryUrl?.(
          cloud,
          file.originalname || file.filename,
          file.mimetype,
        ) || cloud.url;
      return {
        fileUrl: deliveryUrl,
        fileName: file.originalname,
        ...(safeRelPath ? { relativePath: safeRelPath } : {}),
        mimeType: file.mimetype || 'application/octet-stream',
        fileSize: file.size,
        kind,
        storageProvider: cloud.provider,
      };
    }

    // Step 3: Fall back to serving the locally staged Multer file when no cloud provider is configured.
    const backendUrl =
      process.env.BACKEND_URL ||
      (process.env.NODE_ENV === 'production'
        ? 'https://workspace-campus-api-s0d3.onrender.com'
        : 'http://localhost:4000');

    return {
      fileUrl: `${backendUrl}/api/chat/files/${file.filename}`,
      fileName: file.originalname,
      ...(safeRelPath ? { relativePath: safeRelPath } : {}),
      mimeType: file.mimetype || 'application/octet-stream',
      fileSize: file.size,
      kind,
      storageProvider: 'local',
    };
  }

  // P0: Authenticated Universal Deliverable / Proposal / Portfolio File Upload (R2 / Cloudinary / Local)
  /** Uploads a single freelance attachment (deliverable, proposal file, or portfolio item) and returns its storage metadata. */
  @Post('upload')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(FileInterceptor('file', freelanceMulterOptions))
  async uploadAttachment(
    @UploadedFile() file: Express.Multer.File,
    @Body('relativePath') relativePath?: string,
  ) {
    if (!file) {
      throw new BadRequestException('No attachment uploaded.');
    }
    return this.persistUploadedFile(file, relativePath);
  }

  // Universal Multi-File & Folder Deliverable Upload (up to 25 files per batch, preserving folder relativePaths)
  /** Uploads up to 25 files in one multipart request while preserving optional folder `relativePaths`. */
  @Post('upload-batch')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(FilesInterceptor('files', 25, freelanceMulterOptions))
  async uploadAttachmentBatch(
    @UploadedFiles() files: Express.Multer.File[],
    @Body('relativePaths') relativePathsRaw?: string | string[],
  ) {
    if (!files || files.length === 0) {
      throw new BadRequestException('Select at least one file or folder to upload.');
    }
    // Step 1: Parse `relativePaths` whether multipart clients send an array, a JSON-encoded array string, or a single string.
    let parsedPaths: string[] = [];
    if (Array.isArray(relativePathsRaw)) {
      parsedPaths = relativePathsRaw.map((p) => String(p));
    } else if (typeof relativePathsRaw === 'string' && relativePathsRaw.trim()) {
      try {
        const parsed = JSON.parse(relativePathsRaw);
        if (Array.isArray(parsed)) {
          parsedPaths = parsed.map((p) => String(p));
        } else {
          parsedPaths = [relativePathsRaw];
        }
      } catch {
        parsedPaths = [relativePathsRaw];
      }
    }

    // Step 2: Persist all uploaded files in parallel, matching each file to its corresponding relative path.
    const items = await Promise.all(
      files.map((file, idx) => this.persistUploadedFile(file, parsedPaths[idx])),
    );
    return { items };
  }

  /** Uploads profile media (such as avatar, banner, or resume) into a sanitized role subfolder. */
  @Post('profiles/media/upload')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(FileInterceptor('file', freelanceMulterOptions))
  async uploadProfileMedia(
    @UploadedFile() file: Express.Multer.File,
    @Body('mediaRole') mediaRole?: string,
  ) {
    if (!file) {
      throw new BadRequestException('No profile image or document uploaded.');
    }
    // Why: Restrict `mediaRole` to safe folder-name characters before constructing the relative path.
    const role = (mediaRole || 'media').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    return this.persistUploadedFile(file, role ? `profile/${role}/${file.originalname}` : undefined);
  }

  // P0: Portfolio Showcase
  /** Lists public portfolio showcase projects for a given user ID. */
  @Get('portfolio/:userId')
  async listPortfolio(@Param('userId') userId: string) {
    return this.svc.listPortfolio(userId);
  }

  /** Creates a new portfolio showcase project for the signed-in user. */
  @Post('portfolio')
  @UseGuards(JwtAuthGuard)
  async createPortfolio(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.createPortfolioProject(user.sub, body || {});
  }

  /** Updates an existing portfolio project owned by the signed-in user. */
  @Patch('portfolio/:id')
  @UseGuards(JwtAuthGuard)
  async updatePortfolio(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.svc.updatePortfolioProject(id, user.sub, body || {});
  }

  /** Reorders the signed-in user's portfolio showcase items using an ordered list of project IDs. */
  @Put('portfolio/reorder')
  @UseGuards(JwtAuthGuard)
  async reorderPortfolio(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.reorderPortfolioProjects(
      user.sub,
      Array.isArray(body?.orderedIds) ? body.orderedIds.map(String) : [],
    );
  }

  /** Deletes a portfolio showcase project owned by the signed-in user. */
  @Delete('portfolio/:id')
  @UseGuards(JwtAuthGuard)
  async deletePortfolio(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.svc.deletePortfolioProject(id, user.sub);
  }

  // P0: Freelance Notifications
  /** Lists freelance activity notifications for the signed-in user. */
  @Get('notifications')
  @UseGuards(JwtAuthGuard)
  async listNotifications(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listNotifications(user.sub);
  }

  /** Marks all freelance notifications as read for the signed-in user. */
  @Post('notifications/read-all')
  @UseGuards(JwtAuthGuard)
  async markAllRead(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.markAllNotificationsRead(user.sub);
  }

  // P0: Pre-Hire Chat
  /** Starts or retrieves a direct pre-hire chat thread between the signed-in user and a target user. */
  @Post('pre-hire-chat')
  @UseGuards(JwtAuthGuard)
  async startPreHireChat(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.startPreHireChat(user.sub, String(body?.targetUserId || ''));
  }

  // P0: Milestone Auto-Approve (7-Day Anti-Ghosting)
  /** Triggers the 7-day anti-ghosting auto-approval check on a submitted milestone. */
  @Post('milestones/:milestoneId/auto-approve')
  @UseGuards(JwtAuthGuard)
  async autoApproveMilestone(
    @CurrentUser() user: AuthenticatedUser,
    @Param('milestoneId') milestoneId: string,
  ) {
    return this.svc.triggerMilestoneAutoApprove(milestoneId, user.sub);
  }

  // P1: Direct Talent Invitations & Saved Searches
  /** Sends a direct invitation to a freelancer for a job or engagement. */
  @Post('invitations')
  @UseGuards(JwtAuthGuard)
  async sendInvitation(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.sendTalentInvitation(user.sub, body || {});
  }

  /** Lists talent invitations sent or received by the signed-in user. */
  @Get('invitations')
  @UseGuards(JwtAuthGuard)
  async listInvitations(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listInvitations(user.sub);
  }

  /** Accepts or declines a received talent invitation. */
  @Post('invitations/:id/respond')
  @UseGuards(JwtAuthGuard)
  async respondInvitation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    // Why: Default any non-'DECLINED' status payload to 'ACCEPTED' before invoking the service.
    const status = body?.status === 'DECLINED' ? 'DECLINED' : 'ACCEPTED';
    return this.svc.respondInvitation(id, user.sub, status);
  }

  /** Lists saved marketplace search filters belonging to the signed-in user. */
  @Get('saved-searches')
  @UseGuards(JwtAuthGuard)
  async listSavedSearches(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listSavedSearches(user.sub);
  }

  /** Saves a named marketplace filter query for quick re-use and alerts. */
  @Post('saved-searches')
  @UseGuards(JwtAuthGuard)
  async createSavedSearch(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.createSavedSearch(user.sub, body || {});
  }

  /** Deletes one of the signed-in user's saved searches. */
  @Delete('saved-searches/:id')
  @UseGuards(JwtAuthGuard)
  async deleteSavedSearch(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.svc.deleteSavedSearch(id, user.sub);
  }

  // P2: Privacy-First Hourly Work Tracker & Weekly Timesheets
  /** Starts an active hourly work tracking session on a contract. */
  @Post('contracts/:contractId/work-sessions/start')
  @UseGuards(JwtAuthGuard)
  async startWorkSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
    @Body() body: any,
  ) {
    return this.svc.startWorkSession(contractId, user.sub, body || {});
  }

  /** Stops an active hourly work session and attaches an optional work memo. */
  @Post('work-sessions/:id/stop')
  @UseGuards(JwtAuthGuard)
  async stopWorkSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.svc.stopWorkSession(id, user.sub, body?.memo);
  }

  /** Lists recorded hourly work sessions for a contract visible to the signed-in participant. */
  @Get('contracts/:contractId/work-sessions')
  @UseGuards(JwtAuthGuard)
  async listWorkSessions(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
  ) {
    return this.svc.listWorkSessions(contractId, user.sub);
  }

  /** Allows a client to approve or dispute a completed hourly work session. */
  @Post('work-sessions/:id/review')
  @UseGuards(JwtAuthGuard)
  async reviewWorkSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    // Why: Normalize any non-'DISPUTED' decision to 'APPROVED' so only valid review actions are forwarded.
    const decision = body?.decision === 'DISPUTED' ? 'DISPUTED' : 'APPROVED';
    return this.svc.reviewWorkSession(id, user.sub, decision);
  }

  // P2: Formal Contract Change Orders
  /** Proposes a formal scope, budget, or timeline change order on an active contract. */
  @Post('contracts/:contractId/change-orders')
  @UseGuards(JwtAuthGuard)
  async createChangeOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
    @Body() body: any,
  ) {
    return this.svc.createChangeOrder(contractId, user.sub, body || {});
  }

  /** Lists formal change orders associated with a contract. */
  @Get('contracts/:contractId/change-orders')
  @UseGuards(JwtAuthGuard)
  async listChangeOrders(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
  ) {
    return this.svc.listChangeOrders(contractId, user.sub);
  }

  /** Approves or rejects a pending formal contract change order. */
  @Post('change-orders/:id/respond')
  @UseGuards(JwtAuthGuard)
  async respondChangeOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    // Why: Map any non-'REJECT' decision to 'APPROVE' to keep the response binary.
    const decision = body?.decision === 'REJECT' ? 'REJECT' : 'APPROVE';
    return this.svc.respondChangeOrder(id, user.sub, decision);
  }

  // P2: Transparent Reputation Levels
  /** Returns the signed-in user's transparent reputation tier and score breakdown. */
  @Get('reputation/me')
  @UseGuards(JwtAuthGuard)
  async getMyReputation(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.getReputationSummary(user.sub);
  }

  /** Returns a public user's transparent reputation tier and score breakdown. */
  @Get('reputation/:userId')
  async getPublicReputation(@Param('userId') userId: string) {
    return this.svc.getReputationSummary(userId);
  }

  // P3: Context-Aware Workflow AI Assistant
  /** Generates context-aware freelance workflow suggestions (proposals, briefs, milestones) for the signed-in user. */
  @Post('ai/assist')
  @UseGuards(JwtAuthGuard)
  async aiAssist(@Body() body: any) {
    return this.svc.generateWorkflowAiAssist(body || {});
  }
}
