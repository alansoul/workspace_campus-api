/**
 * @file chat.controller.ts
 * @description REST API endpoints for campus channels, direct messages, LiveKit call tokens, file uploads, and SSRF-safe file proxying.
 * @architecture Mounted at `/chat` (under `/api/chat`); protected by `JwtAuthGuard`, delegates domain rules to `ChatService`, and stores media via `CloudStorageService` with PostgreSQL/local fallbacks.
 */
import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  UseInterceptors,
  UploadedFile,
  Res,
  BadRequestException,
  UnauthorizedException,
  UseGuards,
  HttpCode,
  HttpStatus,
  Optional,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import multer from 'multer';
import { basename, extname, resolve, sep } from 'path';
import { existsSync, mkdirSync, readFileSync } from 'fs';
import type { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { AccessToken } from 'livekit-server-sdk';
import { ChatService } from './chat.service.js';
import { JwtAuthGuard } from '../iam/guards/jwt-auth.guard.js';
import { CurrentUser } from '../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../iam/guards/jwt-auth.guard.js';
import { CreateChannelDto, StartDirectChatDto } from './dto/chat.dto.js';
import { SecurityAuditService } from '../../common/security/security-audit.service.js';
import { CloudStorageService } from '../../common/storage/cloud-storage.service.js';

/** Local staging and fallback directory for Multer disk uploads when cloud storage is absent. */
const uploadDir = resolve(process.cwd(), 'uploads');
if (!existsSync(uploadDir)) {
  mkdirSync(uploadDir, { recursive: true });
}

/** Allowlisted file extensions permitted for chat and campus media uploads. */
const ALLOWED_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.heic',
  '.heif',
    '.pdf',
    '.mp4',
    '.mov',
    '.webm',
  '.m4a',
  '.mp3',
  '.wav',
  '.ogg',
  '.txt',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
]);

/** Allowlisted MIME types paired with `ALLOWED_EXTENSIONS` to reject unsafe scripts or executables. */
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
  'application/pdf',
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/wav',
  'audio/aac',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

/**
 * Handles HTTP requests for chat channels, direct conversations, call tokens, uploads, and media delivery.
 */
@Controller('chat')
export class ChatController {
  constructor(
    private readonly chatService: ChatService,
    @Optional() private readonly cloudStorage?: CloudStorageService,
  ) {}

  /**
   * 🎟️ LIVEKIT SFU TOKEN GENERATION
   * Issues cryptographically signed JWT tokens for video/voice call rooms
   */
  @Get('livekit/token')
  @UseGuards(JwtAuthGuard)
  async getLiveKitToken(
    @CurrentUser() user: AuthenticatedUser,
    @Query('room') room: string,
    @Query('deviceKey') deviceKey?: string,
  ) {
    if (!room) {
      throw new BadRequestException('Room query parameter is required.');
    }

    if (!user?.sub) {
      throw new UnauthorizedException('Authenticated user identity required.');
    }

    if (room.startsWith('campus-')) {
      const channelId = room.slice('campus-'.length);
      if (channelId) {
        // Why: Prevent unauthorized users from minting LiveKit tokens for private channels or DMs.
        await this.chatService.assertChannelAccess(channelId, user.sub);
      }
    }

    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;

    if (!apiKey || !apiSecret) {
      throw new BadRequestException(
        'LiveKit credentials (LIVEKIT_API_KEY, LIVEKIT_API_SECRET) are not configured on the backend.',
      );
    }

    // Why: Append deviceKey so one user joining from multiple devices gets distinct LiveKit participant identities.
    const cleanDeviceKey = deviceKey?.trim();
    const identity = cleanDeviceKey ? `${user.sub}::${cleanDeviceKey}` : user.sub;
    const name = user.fullName || user.email?.split('@')[0] || 'Campus Peer';

    // Mint a short-lived (4h) LiveKit access token with room join and media publish/subscribe grants.
    const at = new AccessToken(apiKey, apiSecret, {
      identity,
      name,
      metadata: JSON.stringify({
        userId: user.sub,
        deviceKey: cleanDeviceKey || 'primary',
      }),
      ttl: '4h',
    });

    at.addGrant({
      room,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    return { token: await at.toJwt(), identity };
  }

  /** Lists standalone campus channels accessible to the authenticated user. */
  @Get('channels')
  @UseGuards(JwtAuthGuard)
  async getChannels(@CurrentUser() user: AuthenticatedUser) {
    if (!user?.sub) {
      throw new UnauthorizedException('Authenticated user identity required.');
    }
    return this.chatService.getUserChannels(user.sub);
  }

  /** Lists all 1-to-1 direct message conversations for the authenticated user, with peer profile info. */
  @Get('direct')
  @UseGuards(JwtAuthGuard)
  async getDirectChats(@CurrentUser() user: AuthenticatedUser) {
    if (!user?.sub) {
      throw new UnauthorizedException('Authenticated user identity required.');
    }
    return this.chatService.getDirectConversations(user.sub);
  }

  /** Opens an existing 1-to-1 direct conversation or creates a new one with a target user. */
  @Post('direct')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async startDirectChat(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: StartDirectChatDto,
  ) {
    if (!user?.sub) {
      throw new UnauthorizedException('Sender identity could not be verified.');
    }
    return this.chatService.startDirectChat(user.sub, dto);
  }

  /** Creates a new standalone campus channel and assigns the creator as its admin. */
  @Post('channels')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.CREATED)
  async createChannel(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateChannelDto,
  ) {
    if (!user?.sub) {
      throw new UnauthorizedException('User identity could not be verified.');
    }
    return this.chatService.createChannel(user.sub, dto.name, dto.description);
  }

  /** Fetches the most recent messages in a channel after verifying channel read access. */
  @Get('channels/:channelId/messages')
  @UseGuards(JwtAuthGuard)
  async getMessages(
    @CurrentUser() user: AuthenticatedUser,
    @Param('channelId') channelId: string,
    @Query('limit') limit?: string,
  ) {
    if (!user?.sub) {
      throw new UnauthorizedException('User identity required.');
    }
    return this.chatService.getMessages(
      channelId,
      user.sub,
      limit ? parseInt(limit, 10) : 50,
    );
  }

  /**
   * 📤 FILE UPLOAD ENDPOINT (Authenticated + MIME/extension allowlisted)
   */
  @Post('upload')
  @UseGuards(JwtAuthGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: multer.diskStorage({
        destination: uploadDir,
        filename: (_req, file, cb) => {
          const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
          const ext = extname(file.originalname).toLowerCase();
          cb(null, `${uniqueSuffix}${ext}`);
        },
      }),
      limits: { fileSize: 100 * 1024 * 1024 },
      fileFilter: (req, file, cb) => {
        const ext = extname(file.originalname).toLowerCase();
        const baseMime = (file.mimetype || '').split(';')[0].trim().toLowerCase();
        // Why: Enforce both extension and MIME allowlists so renamed executables or HTML/SVG scripts are blocked.
        if (!ALLOWED_EXTENSIONS.has(ext) || !ALLOWED_MIME_TYPES.has(baseMime)) {
          SecurityAuditService.recordEvent({
            type: 'SUSPICIOUS_UPLOAD',
            ip: req.ip,
            route: '/api/chat/upload',
            details: `ext=${ext || 'none'} mime=${file.mimetype}`,
          });
          cb(new BadRequestException('Unsupported or unsafe file type.'), false);
          return;
        }
        cb(null, true);
      },
    }),
  )
  async uploadFile(
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    if (!file) {
      throw new BadRequestException('No file uploaded or file exceeds the 100MB limit.');
    }

    if (user?.sub) {
      // Track who uploaded this filename so they can preview it before a chat message links to it.
      this.chatService.registerPendingUpload?.(file.filename, user.sub);
    }

    // Step 1: Classify the uploaded MIME type into a normalized UI attachment category.
    let fileType = 'DOCUMENT';
    if (file.mimetype.startsWith('image/')) {
      fileType = 'IMAGE';
    } else if (file.mimetype.startsWith('video/')) {
      fileType = 'VIDEO';
    } else if (file.mimetype.startsWith('audio/')) {
      fileType = 'AUDIO';
    } else if (file.mimetype === 'application/pdf') {
      fileType = 'PDF';
    }

    const backendUrl =
      process.env.BACKEND_URL ||
      (process.env.NODE_ENV === 'production'
        ? 'https://workspace-campus-api-s0d3.onrender.com'
        : 'http://localhost:4000');

    // Upload to persistent object storage (Cloudinary / R2) FIRST so binary blobs never bloat Neon PostgreSQL
    const cloudFolder =
      this.cloudStorage?.resolveDomainFolder?.(
        'chat',
        file.originalname || file.filename,
        file.mimetype,
      ) || `northstar/chat/${fileType.toLowerCase()}`;
    const cloudResult = this.cloudStorage
      ? await this.cloudStorage.uploadFile({
          localPath: file.path,
          fileName: file.filename,
          mimeType: file.mimetype,
          folder: cloudFolder,
        })
      : null;

    if (cloudResult) {
      // Why: Cloudinary raw PDFs/docs may need the authenticated backend proxy for proper inline headers.
      const isPdfOrDoc = fileType === 'PDF' || fileType === 'DOCUMENT';
      const resolvedUrl =
        this.cloudStorage?.resolveDeliveryUrl?.(
          cloudResult,
          file.originalname || file.filename,
          file.mimetype,
          backendUrl,
        ) ||
        (isPdfOrDoc && cloudResult.provider === 'cloudinary'
          ? `${backendUrl}/api/chat/proxy-file?url=${encodeURIComponent(cloudResult.url)}&name=${encodeURIComponent(file.originalname || file.filename)}`
          : cloudResult.url);
      return {
        fileUrl: resolvedUrl,
        fileName: file.originalname,
        fileType,
        fileSize: file.size,
        storageProvider: cloudResult.provider,
      };
    }

    // Fallback when cloud storage is unavailable: persist small files in PostgreSQL (<= 2MB) or local disk
    let persistedInDb = false;
    try {
      const fileBytes = readFileSync(file.path);
      if (fileBytes.byteLength <= 2 * 1024 * 1024) {
        persistedInDb = await this.chatService.saveStoredChatFile({
          fileName: file.filename,
          originalName: file.originalname,
          mimeType: file.mimetype || 'application/octet-stream',
          sizeBytes: file.size || fileBytes.length,
          data: fileBytes,
          uploadedById: user?.sub,
        });
      }
    } catch {
      persistedInDb = false;
    }

    return {
      fileUrl: `${backendUrl}/api/chat/files/${file.filename}`,
      fileName: file.originalname,
      fileType,
      fileSize: file.size,
      storageProvider: persistedInDb ? 'postgres' : 'local',
    };
  }

  /**
   * 📥 SERVE UPLOADED MEDIA FILES (Authenticated + Path Traversal Protected)
   */
  @Get('files/:filename')
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @UseGuards(JwtAuthGuard)
  async getFile(
    @Param('filename') filename: string,
    @Res() res: Response,
    @CurrentUser() user?: AuthenticatedUser,
    @Query('download') download?: string,
  ) {
    // Step 1: Reject path traversal attempts by ensuring the filename has no directory components.
    const safeName = basename(filename);
    if (!safeName || safeName !== filename || filename.includes('..')) {
      return res.status(400).send('Invalid file name');
    }

    // Step 2: Verify the caller is authorized to view this file (DM, channel, profile, or academic record).
    if (user?.sub && typeof this.chatService.assertFileAccess === 'function') {
      await this.chatService.assertFileAccess(safeName, user.sub);
    }

    const ext = extname(safeName).toLowerCase();
    const isSafeInline = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif', '.pdf', '.mp4', '.webm', '.m4a', '.mp3', '.wav', '.ogg', '.txt'].includes(ext);
    const forceDownload = download === '1' || download === 'true';

    const extMimeMap: Record<string, string> = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.heic': 'image/heic',
      '.heif': 'image/heif',
      '.pdf': 'application/pdf',
      '.mp4': 'video/mp4',
      '.webm': 'video/webm',
      '.m4a': 'audio/mp4',
      '.mp3': 'audio/mpeg',
      '.wav': 'audio/wav',
      '.ogg': 'audio/ogg',
      '.txt': 'text/plain; charset=utf-8',
      '.doc': 'application/msword',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.ppt': 'application/vnd.ms-powerpoint',
      '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    };

    // Step 3: Set security headers; sandbox untrusted document types so scripts cannot execute inline.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!isSafeInline || forceDownload) {
      res.setHeader('Content-Security-Policy', 'sandbox');
    }
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    if (!isSafeInline || forceDownload) {
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    }

    // Step 4: Serve directly from local disk if the file exists inside the canonical upload directory.
    const filePath = resolve(uploadDir, safeName);
    if (filePath.startsWith(`${uploadDir}${sep}`) && existsSync(filePath)) {
      return res.sendFile(filePath);
    }

    // Step 5: Fall back to PostgreSQL `storedChatFile` bytes (survives ephemeral container restarts).
    const stored = await this.chatService.getStoredChatFile(safeName);
    if (stored?.data) {
      const resolvedMime =
        stored.mimeType && stored.mimeType !== 'application/octet-stream'
          ? stored.mimeType
          : extMimeMap[ext] || stored.mimeType || 'application/octet-stream';
      res.setHeader('Content-Type', resolvedMime);
      const displayFileName = basename(stored.originalName || safeName).replace(/["\r\n]/g, '');
      if (isSafeInline && !forceDownload) {
        res.setHeader('Content-Disposition', `inline; filename="${displayFileName}"`);
      } else {
        res.setHeader('Content-Disposition', `attachment; filename="${displayFileName}"`);
      }
      return res.send(Buffer.from(stored.data));
    }

    // Stale legacy cached Gmail URL fallback: stream healed Cloudinary/cloud asset automatically
    const repairedUrl =
      typeof this.chatService.resolveRepairedAcademicAttachmentUrl === 'function'
        ? await this.chatService.resolveRepairedAcademicAttachmentUrl(
            safeName,
            user?.universityId,
          )
        : null;
    if (repairedUrl) {
      // Step 6: Legacy Gmail attachment fallback — fetch bytes from Cloudinary or repaired URL.
      let bytes: Buffer | null = null;
      let resolvedMime = extMimeMap[ext] || 'application/octet-stream';
      if (repairedUrl.includes('cloudinary.com')) {
        const asset = await this.cloudStorage?.fetchCloudinaryBytes(repairedUrl);
        if (asset?.bytes?.length) {
          bytes = asset.bytes;
          if (asset.contentType && asset.contentType !== 'application/octet-stream') {
            resolvedMime = asset.contentType;
          }
        }
      }
      if (!bytes) {
        try {
          const upstream = await fetch(repairedUrl, { signal: AbortSignal.timeout(20000) });
          if (upstream.ok) {
            const buf = Buffer.from(await upstream.arrayBuffer());
            if (buf.length > 0) {
              bytes = buf;
              const ct = upstream.headers.get('content-type');
              if (ct && !ct.includes('application/octet-stream')) resolvedMime = ct;
            }
          }
        } catch {
          bytes = null;
        }
      }
      if (bytes) {
        res.setHeader('Content-Type', resolvedMime);
        res.setHeader(
          'Content-Disposition',
          `${!isSafeInline || forceDownload ? 'attachment' : 'inline'}; filename="${safeName}"`,
        );
        return res.send(bytes);
      }
    }

    return res.status(404).json({
      error: 'FILE_NOT_FOUND',
      message: 'This uploaded file is no longer available on the server. Please re-upload and resend it.',
    });
  }

  /**
   * 🔄 AUTHENTICATED FILE PROXY (Handles Cloudinary raw PDFs, Google Drive links, & cross-origin downloads)
   */
  @Get('proxy-file')
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @UseGuards(JwtAuthGuard)
  async proxyExternalFile(
    @Res() res: Response,
    @Query('url') rawUrl?: string,
    @Query('name') requestedName?: string,
    @Query('download') download?: string,
  ) {
    const trimmed = (rawUrl || '').trim();
    if (!trimmed) {
      throw new BadRequestException('url query parameter is required');
    }

    // Step 1: Parse and validate URL syntax and HTTP/HTTPS protocol.
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new BadRequestException('Invalid url parameter');
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new BadRequestException('Unsupported URL protocol');
    }

    // Step 2: SSRF protection — block loopback, link-local metadata, and private RFC1918 IP ranges.
    const host = parsed.hostname.toLowerCase();
    const isPrivateOrLocal =
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);
    if (isPrivateOrLocal) {
      throw new BadRequestException('Private network URLs are not allowed');
    }

    const backendHost = (() => {
      try {
        return process.env.BACKEND_URL
          ? new URL(process.env.BACKEND_URL).hostname.toLowerCase()
          : '';
      } catch {
        return '';
      }
    })();

    // Step 3: SSRF host allowlist — restrict proxying to trusted storage/document providers only.
    const isAllowedHost =
      host.endsWith('.cloudinary.com') ||
      host === 'cloudinary.com' ||
      host.endsWith('.r2.cloudflarestorage.com') ||
      host === 'drive.google.com' ||
      host === 'docs.google.com' ||
      host.endsWith('.googleusercontent.com') ||
      host === 'storage.googleapis.com' ||
      host.endsWith('.amazonaws.com') ||
      (backendHost && host === backendHost);

    if (!isAllowedHost) {
      throw new BadRequestException('External host is not in the campus file allowlist');
    }

    // Step 4: Rewrite Google Drive/Docs view links into direct download endpoints.
    let targetUrl = parsed.toString();
    if (host === 'drive.google.com' || host === 'docs.google.com') {
      const fileMatch = parsed.pathname.match(/\/(?:file\/d|document\/d)\/([a-zA-Z0-9_-]+)/);
      const idParam = parsed.searchParams.get('id');
      const driveId = fileMatch?.[1] || idParam;
      if (driveId) {
        targetUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(driveId)}`;
      }
    }

    const forceDownload = download === '1' || download === 'true';
    const rawName = basename(requestedName || basename(parsed.pathname) || 'document');
    const safeDisplayName = rawName.replace(/["\r\n]/g, '') || 'document';
    const ext = extname(safeDisplayName).toLowerCase();
    const extMimeMap: Record<string, string> = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.pdf': 'application/pdf',
      '.mp4': 'video/mp4',
      '.webm': 'video/webm',
      '.m4a': 'audio/mp4',
      '.mp3': 'audio/mpeg',
      '.txt': 'text/plain; charset=utf-8',
      '.doc': 'application/msword',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      '.ppt': 'application/vnd.ms-powerpoint',
      '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      '.xls': 'application/vnd.ms-excel',
      '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };

    // Step 5: Fetch file bytes via Cloudinary signed helper, DB fallback, or direct upstream HTTP fetch.
    let bytes: Buffer | null = null;
    let contentType = extMimeMap[ext] || 'application/octet-stream';

    if (host.endsWith('.cloudinary.com') || host === 'cloudinary.com') {
      const cloudAsset = await this.cloudStorage?.fetchCloudinaryBytes(targetUrl);
      if (cloudAsset?.bytes?.length) {
        bytes = cloudAsset.bytes;
        if (
          cloudAsset.contentType &&
          cloudAsset.contentType !== 'application/octet-stream'
        ) {
          contentType = cloudAsset.contentType;
        }
      }
    }

    if (!bytes) {
      const storedFallback = await this.chatService.getStoredChatFile(
        basename(parsed.pathname),
      );
      if (storedFallback?.data) {
        bytes = Buffer.from(storedFallback.data);
        if (
          storedFallback.mimeType &&
          storedFallback.mimeType !== 'application/octet-stream'
        ) {
          contentType = storedFallback.mimeType;
        }
      }
    }

    if (!bytes) {
      try {
        const upstream = await fetch(targetUrl, {
          signal: AbortSignal.timeout(20000),
          redirect: 'follow',
        });
        if (upstream.ok) {
          const ab = await upstream.arrayBuffer();
          const buf = Buffer.from(ab);
          if (buf.length > 0) {
            bytes = buf;
            const hdr = upstream.headers.get('content-type');
            if (hdr && !hdr.includes('application/octet-stream')) {
              contentType = hdr;
            }
          }
        }
      } catch {
        bytes = null;
      }
    }

    if (!bytes) {
      return res.status(404).json({
        error: 'FILE_NOT_FOUND',
        message: 'Unable to fetch this file from external storage. Please re-upload it.',
      });
    }

    // Step 6: Stream bytes back with nosniff and safe inline/attachment disposition headers.
    if (ext === '.pdf' && contentType.includes('application/octet-stream')) {
      contentType = 'application/pdf';
    }

    const isSafeInline = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.pdf', '.mp4', '.webm', '.m4a', '.mp3', '.txt'].includes(ext);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Cache-Control', 'private, max-age=1800');
    res.setHeader('Content-Type', contentType);
    if (!isSafeInline || forceDownload) {
      res.setHeader('Content-Disposition', `attachment; filename="${safeDisplayName}"`);
    } else {
      res.setHeader('Content-Disposition', `inline; filename="${safeDisplayName}"`);
    }
    return res.send(bytes);
  }
}
