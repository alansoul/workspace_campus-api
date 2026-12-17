/**
 * @file circle-status.service.ts
 * @description Manages 24-hour ephemeral Circle status updates (stories), privacy filtering, view receipts, and per-author muting.
 * @architecture Called by `CircleStatusController`; persists stories, views, and mutes via `PrismaService` and emits real-time updates through `ChatGateway`.
 */
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { ChatGateway } from '../chat/chat.gateway.js';
import {
  CreateCircleStatusDto,
  UpdateCircleStatusDto,
} from './dto/circle.dto.js';

/** Time-to-live for status stories (24 hours in milliseconds). */
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

/**
 * Service handling lifecycle, privacy scoping, view tracking, and muting for Circle status stories.
 */
@Injectable()
export class CircleStatusService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly chatGateway?: ChatGateway,
  ) {}

  /**
   * Infers a user's "contacts" from peers who share at least one chat channel with them.
   * Used when evaluating `CONTACTS`-scoped status privacy.
   */
  private async getContactUserIds(userId: string): Promise<Set<string>> {
    const contactIds = new Set<string>();
    const channelMemberRepo = (this.prisma as any).channelMember;
    if (channelMemberRepo?.findMany) {
      // Step 1: Fetch up to 150 channels the viewer belongs to so contact lookup stays bounded.
      const myChannels = await channelMemberRepo.findMany({
        where: { userId },
        select: { channelId: true },
        take: 150,
      });
      const channelIds = (myChannels || []).map((c: { channelId: string }) => c.channelId);
      if (channelIds.length > 0) {
        // Step 2: Collect distinct co-members across those channels (excluding the viewer).
        const peerMembers = await channelMemberRepo.findMany({
          where: {
            channelId: { in: channelIds },
            userId: { not: userId },
          },
          select: { userId: true },
          take: 500,
        });
        for (const p of peerMembers || []) {
          if (p?.userId) contactIds.add(p.userId);
        }
      }
    }
    return contactIds;
  }

  /**
   * Validates that a status media URL uses an allowed web, internal upload, or raster data-URI scheme.
   * Why: Blocks unsafe schemes (like `javascript:` or `data:image/svg+xml`) from being stored and rendered.
   */
  private isSafeMediaUrl(url?: string | null): boolean {
    if (!url) return false;
    const trimmed = url.trim();
    return (
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('/chat/files/') ||
      trimmed.startsWith('/api/chat/files/') ||
      trimmed.startsWith('data:image/png;base64,') ||
      trimmed.startsWith('data:image/jpeg;base64,') ||
      trimmed.startsWith('data:image/webp;base64,')
    );
  }

  /**
   * Builds the viewer's status feed, enforcing blocks and privacy rules and grouping
   * peer stories into `recent`, `viewed`, and `muted` author rings.
   */
  async getStatusFeed(userId: string) {
    const statusRepo = (this.prisma as any).circleStatusUpdate;
    const muteRepo = (this.prisma as any).circleStatusMute;
    const blockRepo = (this.prisma as any).blockedUser;
    const userRepo = (this.prisma as any).user;

    if (!statusRepo?.findMany) {
      return { myStatuses: [], recent: [], viewed: [], muted: [] };
    }

    // Step 1: Load active (non-expired) statuses, user mute list, and bidirectional blocks in parallel.
    const now = new Date();
    const [activeStatuses, mutes, blocks] = await Promise.all([
      statusRepo.findMany({
        where: { expiresAt: { gt: now } },
        include: { views: true },
        orderBy: { createdAt: 'desc' },
        take: 150,
      }),
      muteRepo?.findMany
        ? muteRepo.findMany({
            where: { userId },
            select: { mutedUserId: true },
          })
        : [],
      blockRepo?.findMany
        ? blockRepo.findMany({
            where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
            select: { blockerId: true, blockedId: true },
          })
        : [],
    ]);

    // Step 2: Index muted and blocked user IDs for O(1) filtering below.
    const mutedSet = new Set<string>(
      (mutes || []).map((m: { mutedUserId: string }) => m.mutedUserId),
    );
    const blockedSet = new Set<string>(
      (blocks || []).map((b: { blockerId: string; blockedId: string }) =>
        b.blockerId === userId ? b.blockedId : b.blockerId,
      ),
    );

    // Why: Skip querying shared-channel contacts unless at least one peer story uses `CONTACTS` privacy.
    const hasContactsScoped = (activeStatuses || []).some(
      (st: any) => st.userId !== userId && st.privacy === 'CONTACTS',
    );
    const contactSet = hasContactsScoped
      ? await this.getContactUserIds(userId)
      : new Set<string>();

    // Step 3: Filter out blocked authors, private (`ONLY_ME`) stories, and non-contact stories.
    const visibleStatuses = (activeStatuses || []).filter((st: any) => {
      if (st.userId === userId) return true;
      if (blockedSet.has(st.userId)) return false;
      if (st.privacy === 'ONLY_ME') return false;
      if (st.privacy === 'CONTACTS' && !contactSet.has(st.userId)) return false;
      return true;
    });

    // Step 4: Batch-load profile metadata for all visible authors (and viewers of the caller's own stories) to avoid N+1 queries.
    const userIds = new Set<string>();
    for (const st of visibleStatuses) {
      userIds.add(st.userId);
      if (st.userId === userId && Array.isArray(st.views)) {
        for (const v of st.views) {
          userIds.add(v.viewerId);
        }
      }
    }

    const users =
      userIds.size > 0 && userRepo?.findMany
        ? await userRepo.findMany({
            where: { id: { in: Array.from(userIds) } },
            select: { id: true, fullName: true, username: true, avatarUrl: true },
          })
        : [];
    const userById = new Map<string, any>(users.map((u: any) => [u.id, u]));

    // Helper to shape a raw status row; viewer details are exposed only to the story's own author.
    const formatItem = (st: any) => {
      const author = userById.get(st.userId);
      const views: any[] = Array.isArray(st.views) ? st.views : [];
      const viewedByMe = views.some((v) => v.viewerId === userId);
      const isMine = st.userId === userId;

      return {
        id: st.id,
        userId: st.userId,
        authorName: author?.fullName || (author?.username ? `@${author.username}` : 'Campus Peer'),
        authorUsername: author?.username || '',
        authorAvatarUrl: author?.avatarUrl || null,
        mediaType: st.mediaType || 'TEXT',
        textContent: st.textContent ?? null,
        mediaUrl: st.mediaUrl ?? null,
        bgColor: st.bgColor || '#008069',
        privacy: st.privacy || 'EVERYONE',
        createdAt: st.createdAt,
        expiresAt: st.expiresAt,
        viewedByMe,
        viewCount: isMine ? views.length : undefined,
        viewers: isMine
          ? views.map((v) => {
              const vu = userById.get(v.viewerId);
              return {
                userId: v.viewerId,
                fullName: vu?.fullName || (vu?.username ? `@${vu.username}` : 'Peer'),
                username: vu?.username || '',
                viewedAt: v.viewedAt,
              };
            })
          : undefined,
      };
    };

    const myStatuses = visibleStatuses
      .filter((st: any) => st.userId === userId)
      .map(formatItem);

    // Group peer statuses by author so each peer appears in Recent, Viewed, or Muted
    const peerByAuthor = new Map<string, any[]>();
    for (const st of visibleStatuses) {
      if (st.userId === userId) continue;
      const list = peerByAuthor.get(st.userId) || [];
      list.push(formatItem(st));
      peerByAuthor.set(st.userId, list);
    }

    const recent: any[] = [];
    const viewed: any[] = [];
    const muted: any[] = [];

    // Step 5: Sort each peer's stories oldest-to-newest so story playback advances chronologically.
    for (const [authorId, items] of peerByAuthor.entries()) {
      const sorted = [...items].sort(
        (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
      );
      const latest = sorted[sorted.length - 1];
      const allViewed = sorted.every((i) => i.viewedByMe);
      const isMuted = mutedSet.has(authorId);
      const group = {
        userId: authorId,
        authorName: latest.authorName,
        authorUsername: latest.authorUsername,
        authorAvatarUrl: latest.authorAvatarUrl,
        latestAt: latest.createdAt,
        unviewedCount: sorted.filter((i) => !i.viewedByMe).length,
        isMuted,
        items: sorted,
      };

      if (isMuted) {
        muted.push(group);
      } else if (allViewed) {
        viewed.push(group);
      } else {
        recent.push(group);
      }
    }

    return { myStatuses, recent, viewed, muted };
  }

  /**
   * Validates and stores a new 24-hour status story, then notifies connected clients via WebSocket.
   */
  async createStatus(userId: string, dto: CreateCircleStatusDto) {
    const statusRepo = (this.prisma as any).circleStatusUpdate;
    if (!statusRepo?.create) {
      throw new BadRequestException('Status storage is unavailable.');
    }

    // Step 1: Validate text vs media payload depending on the chosen mediaType.
    const mediaType = dto.mediaType ?? 'TEXT';
    const text = dto.textContent?.trim() || null;
    const mediaUrl = dto.mediaUrl?.trim() || null;

    if (mediaType === 'TEXT' && !text) {
      throw new BadRequestException('Text status requires textContent.');
    }
    if ((mediaType === 'IMAGE' || mediaType === 'VIDEO') && !this.isSafeMediaUrl(mediaUrl)) {
      throw new BadRequestException('Valid mediaUrl is required for image/video status.');
    }

    // Step 2: Accept only valid 6-digit hex colors, falling back to Circle's default emerald.
    const bgColor =
      dto.bgColor && /^#[0-9a-fA-F]{6}$/.test(dto.bgColor.trim())
        ? dto.bgColor.trim()
        : '#008069';

    // Step 3: Persist with a 24-hour expiry and broadcast the update to live listeners.
    const created = await statusRepo.create({
      data: {
        userId,
        mediaType,
        textContent: text,
        mediaUrl,
        bgColor,
        privacy: dto.privacy ?? 'EVERYONE',
        expiresAt: new Date(Date.now() + TWENTY_FOUR_HOURS_MS),
      },
    });
    this.chatGateway?.server?.emit('circle:status:updated', { action: 'created', userId, statusId: created.id });
    return created;
  }

  /**
   * Edits the text, background color, or audience privacy of an existing status owned by `userId`.
   */
  async updateStatus(
    userId: string,
    statusId: string,
    dto: UpdateCircleStatusDto,
  ) {
    const statusRepo = (this.prisma as any).circleStatusUpdate;
    const status = await statusRepo.findUnique({ where: { id: statusId } });
    if (!status) {
      throw new NotFoundException('Status update not found.');
    }
    // Ownership check: prevent editing another user's story.
    if (status.userId !== userId) {
      throw new ForbiddenException('You can only edit your own status updates.');
    }

    const updateData: Record<string, unknown> = {};
    if (dto.textContent !== undefined) {
      const nextText = dto.textContent.trim();
      if ((status.mediaType ?? 'TEXT') === 'TEXT' && !nextText) {
        throw new BadRequestException('Text status cannot be empty.');
      }
      updateData.textContent = nextText || null;
    }
    if (dto.bgColor && /^#[0-9a-fA-F]{6}$/.test(dto.bgColor.trim())) {
      updateData.bgColor = dto.bgColor.trim();
    }
    if (dto.privacy) {
      updateData.privacy = dto.privacy;
    }

    const updated = await statusRepo.update({
      where: { id: statusId },
      data: updateData,
    });
    this.chatGateway?.server?.emit('circle:status:updated', { action: 'updated', userId, statusId });
    return updated;
  }

  /**
   * Records a peer's view on an active status story (idempotent via unique `(statusId, viewerId)` upsert).
   */
  async markStatusViewed(viewerId: string, statusId: string) {
    const statusRepo = (this.prisma as any).circleStatusUpdate;
    const viewRepo = (this.prisma as any).circleStatusView;
    const status = await statusRepo.findUnique({ where: { id: statusId } });
    if (!status) {
      throw new NotFoundException('Status update not found.');
    }
    if (status.expiresAt && new Date(status.expiresAt).getTime() <= Date.now()) {
      throw new NotFoundException('This status update has expired.');
    }
    // Why: Authors viewing their own story should not inflate their own viewer list.
    if (status.userId === viewerId) {
      return { viewed: true, statusId };
    }
    if (status.privacy === 'ONLY_ME') {
      throw new ForbiddenException('You do not have permission to view this status.');
    }
    if (viewRepo?.upsert) {
      await viewRepo.upsert({
        where: { statusId_viewerId: { statusId, viewerId } },
        create: { statusId, viewerId, viewedAt: new Date() },
        update: { viewedAt: new Date() },
      });
    }
    return { viewed: true, statusId };
  }

  /**
   * Deletes a status story after verifying the caller owns it, then broadcasts the removal.
   */
  async deleteStatus(userId: string, statusId: string) {
    const statusRepo = (this.prisma as any).circleStatusUpdate;
    const status = await statusRepo.findUnique({ where: { id: statusId } });
    if (!status) {
      throw new NotFoundException('Status update not found.');
    }
    if (status.userId !== userId) {
      throw new ForbiddenException('You can only delete your own status updates.');
    }
    await statusRepo.delete({ where: { id: statusId } });
    this.chatGateway?.server?.emit('circle:status:updated', { action: 'deleted', userId, statusId });
    return { deleted: true, statusId };
  }

  /**
   * Adds `targetUserId` to the caller's muted status authors list (idempotent upsert).
   */
  async muteAuthor(userId: string, targetUserId: string) {
    if (!targetUserId || targetUserId === userId) {
      throw new BadRequestException('Cannot mute your own status updates.');
    }
    const muteRepo = (this.prisma as any).circleStatusMute;
    if (muteRepo?.upsert) {
      await muteRepo.upsert({
        where: { userId_mutedUserId: { userId, mutedUserId: targetUserId } },
        create: { userId, mutedUserId: targetUserId },
        update: {},
      });
    }
    return { muted: true, targetUserId };
  }

  /**
   * Removes `targetUserId` from the caller's muted status authors list.
   */
  async unmuteAuthor(userId: string, targetUserId: string) {
    const muteRepo = (this.prisma as any).circleStatusMute;
    if (muteRepo?.deleteMany) {
      await muteRepo.deleteMany({
        where: { userId, mutedUserId: targetUserId },
      });
    }
    return { muted: false, targetUserId };
  }
}
