import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Optional,
  Param,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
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

const FREELANCE_UPLOAD_EXTS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.pdf',
  '.zip',
  '.tar',
  '.gz',
  '.mp4',
  '.webm',
  '.txt',
  '.md',
  '.doc',
  '.docx',
  '.ppt',
  '.pptx',
  '.xls',
  '.xlsx',
  '.csv',
]);

@Controller('freelance')
export class WorkflowGrowthController {
  constructor(
    private readonly svc: WorkflowGrowthService,
    @Optional() private readonly cloudStorage?: CloudStorageService,
  ) {}

  // P0: Authenticated Deliverable / Proposal / Portfolio File Upload (R2 / Cloudinary / Local)
  @Post('upload')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: multer.diskStorage({
        destination: uploadDir,
        filename: (_req, file, cb) => {
          const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
          cb(null, `fl-${unique}${extname(file.originalname).toLowerCase()}`);
        },
      }),
      limits: { fileSize: 50 * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        const ext = extname(file.originalname).toLowerCase();
        if (!FREELANCE_UPLOAD_EXTS.has(ext)) {
          cb(new BadRequestException('Unsupported freelance attachment type.'), false);
          return;
        }
        cb(null, true);
      },
    }),
  )
  async uploadAttachment(@UploadedFile() file: Express.Multer.File) {
    if (!file) {
      throw new BadRequestException('No attachment uploaded.');
    }
    const cloud = this.cloudStorage
      ? await this.cloudStorage.uploadFile({
          localPath: file.path,
          fileName: file.filename,
          mimeType: file.mimetype,
          folder: 'northstar/freelance',
        })
      : null;

    if (cloud) {
      return {
        fileUrl: cloud.url,
        fileName: file.originalname,
        fileSize: file.size,
        storageProvider: cloud.provider,
      };
    }

    const backendUrl =
      process.env.BACKEND_URL ||
      (process.env.NODE_ENV === 'production'
        ? 'https://workspace-campus-api.onrender.com'
        : 'http://localhost:4000');

    return {
      fileUrl: `${backendUrl}/api/chat/files/${file.filename}`,
      fileName: file.originalname,
      fileSize: file.size,
      storageProvider: 'local',
    };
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
