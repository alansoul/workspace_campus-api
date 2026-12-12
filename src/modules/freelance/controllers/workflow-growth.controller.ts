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

const uploadDir = resolve(process.cwd(), 'uploads');
if (!existsSync(uploadDir)) {
  mkdirSync(uploadDir, { recursive: true });
}

export const BLOCKED_EXECUTABLE_EXTS = new Set([
  '.exe', '.msi', '.bat', '.cmd', '.com', '.scr', '.pif',
  '.vbs', '.vbe', '.ps1', '.sh', '.dll', '.sys', '.cpl',
  '.hta', '.jar', '.reg', '.lnk', '.dmg', '.pkg',
]);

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

export type DeliverableAttachmentKind =
  | 'image'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'document'
  | 'archive'
  | 'code'
  | 'other';

export function classifyAttachmentKind(
  fileName: string,
  mimeType?: string,
): DeliverableAttachmentKind {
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

export function isAllowedFreelanceUpload(fileName: string): boolean {
  const ext = extname(fileName || '').toLowerCase();
  if (!ext || BLOCKED_EXECUTABLE_EXTS.has(ext)) return false;
  return FREELANCE_UPLOAD_EXTS.has(ext);
}

function sanitizeRelativePath(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const cleaned = raw
    .replace(/\\/g, '/')
    .split('/')
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .join('/')
    .slice(0, 240);
  return cleaned || undefined;
}

const freelanceMulterOptions = {
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (_req: unknown, file: Express.Multer.File, cb: (error: Error | null, filename: string) => void) => {
      const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
      cb(null, `fl-${unique}${extname(file.originalname).toLowerCase()}`);
    },
  }),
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

@Controller('freelance')
export class WorkflowGrowthController {
  constructor(
    private readonly svc: WorkflowGrowthService,
    @Optional() private readonly cloudStorage?: CloudStorageService,
  ) {}

  private async persistUploadedFile(
    file: Express.Multer.File,
    relativePath?: string,
  ) {
    const safeRelPath = sanitizeRelativePath(relativePath);
    const kind = classifyAttachmentKind(file.originalname, file.mimetype);
    const cloudFolder =
      this.cloudStorage?.resolveDomainFolder?.(
        'freelance',
        file.originalname || file.filename,
        file.mimetype,
      ) || 'northstar/freelance';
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

    const items = await Promise.all(
      files.map((file, idx) => this.persistUploadedFile(file, parsedPaths[idx])),
    );
    return { items };
  }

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
    const role = (mediaRole || 'media').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
    return this.persistUploadedFile(file, role ? `profile/${role}/${file.originalname}` : undefined);
  }

  // P0: Portfolio Showcase
  @Get('portfolio/:userId')
  async listPortfolio(@Param('userId') userId: string) {
    return this.svc.listPortfolio(userId);
  }

  @Post('portfolio')
  @UseGuards(JwtAuthGuard)
  async createPortfolio(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.createPortfolioProject(user.sub, body || {});
  }

  @Patch('portfolio/:id')
  @UseGuards(JwtAuthGuard)
  async updatePortfolio(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.svc.updatePortfolioProject(id, user.sub, body || {});
  }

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

  @Delete('portfolio/:id')
  @UseGuards(JwtAuthGuard)
  async deletePortfolio(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.svc.deletePortfolioProject(id, user.sub);
  }

  // P0: Freelance Notifications
  @Get('notifications')
  @UseGuards(JwtAuthGuard)
  async listNotifications(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listNotifications(user.sub);
  }

  @Post('notifications/read-all')
  @UseGuards(JwtAuthGuard)
  async markAllRead(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.markAllNotificationsRead(user.sub);
  }

  // P0: Pre-Hire Chat
  @Post('pre-hire-chat')
  @UseGuards(JwtAuthGuard)
  async startPreHireChat(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.startPreHireChat(user.sub, String(body?.targetUserId || ''));
  }

  // P0: Milestone Auto-Approve (7-Day Anti-Ghosting)
  @Post('milestones/:milestoneId/auto-approve')
  @UseGuards(JwtAuthGuard)
  async autoApproveMilestone(
    @CurrentUser() user: AuthenticatedUser,
    @Param('milestoneId') milestoneId: string,
  ) {
    return this.svc.triggerMilestoneAutoApprove(milestoneId, user.sub);
  }

  // P1: Direct Talent Invitations & Saved Searches
  @Post('invitations')
  @UseGuards(JwtAuthGuard)
  async sendInvitation(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.sendTalentInvitation(user.sub, body || {});
  }

  @Get('invitations')
  @UseGuards(JwtAuthGuard)
  async listInvitations(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listInvitations(user.sub);
  }

  @Post('invitations/:id/respond')
  @UseGuards(JwtAuthGuard)
  async respondInvitation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    const status = body?.status === 'DECLINED' ? 'DECLINED' : 'ACCEPTED';
    return this.svc.respondInvitation(id, user.sub, status);
  }

  @Get('saved-searches')
  @UseGuards(JwtAuthGuard)
  async listSavedSearches(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.listSavedSearches(user.sub);
  }

  @Post('saved-searches')
  @UseGuards(JwtAuthGuard)
  async createSavedSearch(
    @CurrentUser() user: AuthenticatedUser,
    @Body() body: any,
  ) {
    return this.svc.createSavedSearch(user.sub, body || {});
  }

  @Delete('saved-searches/:id')
  @UseGuards(JwtAuthGuard)
  async deleteSavedSearch(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.svc.deleteSavedSearch(id, user.sub);
  }

  // P2: Privacy-First Hourly Work Tracker & Weekly Timesheets
  @Post('contracts/:contractId/work-sessions/start')
  @UseGuards(JwtAuthGuard)
  async startWorkSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
    @Body() body: any,
  ) {
    return this.svc.startWorkSession(contractId, user.sub, body || {});
  }

  @Post('work-sessions/:id/stop')
  @UseGuards(JwtAuthGuard)
  async stopWorkSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    return this.svc.stopWorkSession(id, user.sub, body?.memo);
  }

  @Get('contracts/:contractId/work-sessions')
  @UseGuards(JwtAuthGuard)
  async listWorkSessions(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
  ) {
    return this.svc.listWorkSessions(contractId, user.sub);
  }

  @Post('work-sessions/:id/review')
  @UseGuards(JwtAuthGuard)
  async reviewWorkSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    const decision = body?.decision === 'DISPUTED' ? 'DISPUTED' : 'APPROVED';
    return this.svc.reviewWorkSession(id, user.sub, decision);
  }

  // P2: Formal Contract Change Orders
  @Post('contracts/:contractId/change-orders')
  @UseGuards(JwtAuthGuard)
  async createChangeOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
    @Body() body: any,
  ) {
    return this.svc.createChangeOrder(contractId, user.sub, body || {});
  }

  @Get('contracts/:contractId/change-orders')
  @UseGuards(JwtAuthGuard)
  async listChangeOrders(
    @CurrentUser() user: AuthenticatedUser,
    @Param('contractId') contractId: string,
  ) {
    return this.svc.listChangeOrders(contractId, user.sub);
  }

  @Post('change-orders/:id/respond')
  @UseGuards(JwtAuthGuard)
  async respondChangeOrder(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    const decision = body?.decision === 'REJECT' ? 'REJECT' : 'APPROVE';
    return this.svc.respondChangeOrder(id, user.sub, decision);
  }

  // P2: Transparent Reputation Levels
  @Get('reputation/me')
  @UseGuards(JwtAuthGuard)
  async getMyReputation(@CurrentUser() user: AuthenticatedUser) {
    return this.svc.getReputationSummary(user.sub);
  }

  @Get('reputation/:userId')
  async getPublicReputation(@Param('userId') userId: string) {
    return this.svc.getReputationSummary(userId);
  }

  // P3: Context-Aware Workflow AI Assistant
  @Post('ai/assist')
  @UseGuards(JwtAuthGuard)
  async aiAssist(@Body() body: any) {
    return this.svc.generateWorkflowAiAssist(body || {});
  }
}
