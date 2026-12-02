import {
  Injectable,
  OnModuleInit,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';

export const CIRCLE_PRESENCE_STATUSES = [
  'ONLINE',
  'IDLE',
  'DND',
  'INVISIBLE',
  'OFFLINE',
  'IN_CALL',
  'IN_MEETING',
  'FOCUS',
] as const;

export type CirclePresenceStatus = (typeof CIRCLE_PRESENCE_STATUSES)[number];

@Injectable()
export class ChatService implements OnModuleInit {
  private readonly pendingUploadOwners = new Map<string, string>();

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit() {
    const defaultChannels = ['general', 'announcements', 'random'];
    for (const name of defaultChannels) {
      const existing = await (this.prisma as any).channel.findFirst({
        where: { name },
      });
      if (!existing) {
        await (this.prisma as any).channel.create({
          data: {
            name,
            description: `The #${name} channel for everyone on campus`,
            createdById: 'system',
            isDirect: false,
          },
        });
      }
    }
  }

  // 1. Get standard campus channels
  async getUserChannels(userId: string) {
    return (this.prisma as any).channel.findMany({
      where: {
        isDirect: false,
        OR: [
          { createdById: 'system' },
          { createdById: userId },
          { members: { some: { userId } } },
        ],
      },
      include: { members: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  // 2. Get direct 1-to-1 conversations for a user
  async getDirectConversations(userId: string) {
    const dmChannels = await (this.prisma as any).channel.findMany({
      where: {
        isDirect: true,
        members: { some: { userId } },
      },
      include: {
        members: true,
        messages: {
          take: 1,
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return Promise.all(
      dmChannels.map(async (channel: any) => {
        const otherMember = channel.members.find((m: any) => m.userId !== userId);
        let friend = { id: otherMember?.userId || 'unknown', name: 'Campus Peer', email: '' };

        if (otherMember?.userId && (this.prisma as any).user) {
          const userRec = await (this.prisma as any).user.findUnique({
            where: { id: otherMember.userId },
            select: { id: true, fullName: true, email: true },
          });
          if (userRec) {
            friend = {
              id: userRec.id,
              name: userRec.fullName || userRec.email.split('@')[0],
              email: userRec.email,
            };
          }
        }

        return {
          ...channel,
          friend,
        };
      }),
    );
  }

  // 3. Start or return an existing 1-on-1 direct conversation with a friend by email
  async startDirectChat(currentUserId: string, friendEmail: string) {
    const normalizedEmail = friendEmail.trim().toLowerCase();

    const friend = await (this.prisma as any).user.findFirst({
      where: {
        email: { equals: normalizedEmail, mode: 'insensitive' },
      },
      select: { id: true, fullName: true, email: true },
    });

    if (!friend) {
      throw new NotFoundException(`No registered campus user found with email: ${friendEmail}`);
    }

    if (friend.id === currentUserId) {
      throw new BadRequestException('You cannot create a direct chat with yourself.');
    }

    if (await this.isBlockedBetween(currentUserId, friend.id)) {
      throw new ForbiddenException('Direct messaging is unavailable while a block is active.');
    }

    const sortedIds = [currentUserId, friend.id].sort();
    const dmName = `dm:${sortedIds.join(':')}`;

    let channel = await (this.prisma as any).channel.findFirst({
      where: { name: dmName },
      include: { members: true },
    });

    if (!channel) {
      channel = await (this.prisma as any).channel.create({
        data: {
          name: dmName,
          description: `Direct message with ${friend.fullName || friend.email}`,
          isDirect: true,
          createdById: currentUserId,
          members: {
            create: [
              { userId: currentUserId, role: 'MEMBER' },
              { userId: friend.id, role: 'MEMBER' },
            ],
          },
        },
        include: { members: true },
      });
    }

    return {
      ...channel,
      friend: {
        id: friend.id,
        name: friend.fullName || friend.email.split('@')[0],
        email: friend.email,
      },
    };
  }

  async createChannel(userId: string, name: string, description?: string) {
    const slug = name.toLowerCase().trim().replace(/\s+/g, '-');
    return (this.prisma as any).channel.create({
      data: {
        name: slug,
        description,
        isDirect: false,
        createdById: userId,
        members: {
          create: { userId, role: 'ADMIN' },
        },
      },
      include: { members: true },
    });
  }

  async assertChannelAccess(channelId: string, userId: string): Promise<void> {
    if (!channelId || !userId) {
      throw new ForbiddenException('Channel access denied.');
    }

    const channel = await (this.prisma as any).channel.findUnique({
      where: { id: channelId },
      include: { members: { where: { userId } } },
    });

    if (!channel) {
      throw new NotFoundException('Channel not found.');
    }

    const isDefaultPublic = !channel.isDirect && channel.createdById === 'system';
    const isCreator = channel.createdById === userId;
    const isMember = Array.isArray(channel.members) && channel.members.length > 0;

    if (!isDefaultPublic && !isCreator && !isMember) {
      throw new ForbiddenException('You do not have access to this channel.');
    }
  }

  async getMessages(channelId: string, userId?: string, limit = 50) {
    if (userId) {
      await this.assertChannelAccess(channelId, userId);
    }
    return (this.prisma as any).chatMessage.findMany({
      where: { channelId },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
  }

  // Creates text, image, PDF, or document messages
  async createMessage(data: {
    channelId: string;
    senderId: string;
    senderName: string;
    content: string;
    replyToId?: string;
    fileUrl?: string;
    fileType?: string;
    fileName?: string;
    fileSize?: number;
  }) {
    if ((this.prisma as any).channel?.findUnique) {
      const channel = await (this.prisma as any).channel.findUnique({
        where: { id: data.channelId },
        include: { members: true },
      });
      if (channel?.isDirect && Array.isArray(channel.members)) {
        const peer = channel.members.find((m: { userId: string }) => m.userId !== data.senderId);
        if (peer && (await this.isBlockedBetween(data.senderId, peer.userId))) {
          throw new ForbiddenException('You cannot send messages while a block is active.');
        }
      }
    }

    return (this.prisma as any).chatMessage.create({ data });
  }

  /**
   * Verifies admin powers strictly against the live database record.
   * Never trusts unverified client-supplied role claims.
   */
  private async isUserAdmin(user: { id?: string; sub?: string; email?: string; role?: string }): Promise<boolean> {
    const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    const userId = user?.sub || user?.id;
    if (!userId) return false;

    if ((this.prisma as any).user) {
      const dbUser = await (this.prisma as any).user.findUnique({
        where: { id: userId },
        select: { role: true, email: true, status: true },
      });
      if (!dbUser || (dbUser.status && dbUser.status !== 'ACTIVE')) return false;
      if (dbUser.role === 'ADMIN' || dbUser.role === 'SUPER_ADMIN' || dbUser.role === 'SUPERADMIN') {
        return true;
      }
      if (adminEmail && dbUser.email?.trim().toLowerCase() === adminEmail) {
        return true;
      }
      return false;
    }

    return false;
  }

  // DELETE: Users delete their own; Admins delete ANY message
  async deleteMessage(
    messageId: string,
    currentUser: { id?: string; sub?: string; email?: string; role?: string },
    mode: 'SOFT' | 'HARD' = 'SOFT',
  ) {
    const message = await (this.prisma as any).chatMessage.findUnique({
      where: { id: messageId },
    });

    if (!message) {
      throw new NotFoundException('Message not found');
    }

    const currentUserId = currentUser.sub || currentUser.id;
    const isOwner = message.senderId === currentUserId;
    const isAdmin = await this.isUserAdmin(currentUser);

    if (!isOwner && !isAdmin) {
      throw new BadRequestException('You do not have permission to delete this message.');
    }

    if (mode === 'SOFT') {
      const replacementText = isAdmin && !isOwner
        ? '🚫 This message was deleted by Admin'
        : '🚫 This message was deleted';

      let updated;
      try {
        // Attempt update with isDeleted + status flags
        updated = await (this.prisma as any).chatMessage.update({
          where: { id: messageId },
          data: {
            content: replacementText,
            isDeleted: true,
            status: 'DELETED',
            fileUrl: null,
          },
        });
      } catch {
        // Fallback update if newer columns do not exist in a test mock
        updated = await (this.prisma as any).chatMessage.update({
          where: { id: messageId },
          data: {
            content: replacementText,
            fileUrl: null,
          },
        });
      }

      return { success: true, message: updated, isSoftDeleted: true, channelId: message.channelId };
    } else {
      await (this.prisma as any).chatMessage.delete({
        where: { id: messageId },
      });
      return { success: true, messageId, isSoftDeleted: false, channelId: message.channelId };
    }
  }

  // EDIT: Users edit their own messages; Admins can edit if needed
  async editMessage(
    messageId: string,
    newContent: string,
    currentUser: { id?: string; sub?: string; email?: string; role?: string },
  ) {
    const message = await (this.prisma as any).chatMessage.findUnique({
      where: { id: messageId },
    });

    if (!message) {
      throw new NotFoundException('Message not found');
    }

    const currentUserId = currentUser.sub || currentUser.id;
    if (!currentUserId) {
      throw new ForbiddenException('Authenticated user required.');
    }

    const isOwner = message.senderId === currentUserId;
    const isAdmin = await this.isUserAdmin(currentUser);

    if (!isOwner && !isAdmin) {
      throw new ForbiddenException('You can only edit your own messages.');
    }

    let updated;
    try {
      updated = await (this.prisma as any).chatMessage.update({
        where: { id: messageId },
        data: {
          content: newContent.trim(),
          isEdited: true,
          editedAt: new Date(),
          status: 'EDITED',
        },
      });
    } catch {
      updated = await (this.prisma as any).chatMessage.update({
        where: { id: messageId },
        data: {
          content: newContent.trim(),
          isEdited: true,
        },
      });
    }

    return { success: true, message: updated, channelId: message.channelId };
  }

  registerPendingUpload(safeName: string, userId: string): void {
    if (!safeName || !userId) return;
    if (this.pendingUploadOwners.size >= 5000) {
      const oldestKey = this.pendingUploadOwners.keys().next().value;
      if (oldestKey) {
        this.pendingUploadOwners.delete(oldestKey);
      }
    }
    this.pendingUploadOwners.set(safeName, userId);
  }

  async isBlockedBetween(userAId: string, userBId: string): Promise<boolean> {
    if (!userAId || !userBId || userAId === userBId) return false;
    const blockedRepo = (this.prisma as any).blockedUser;
    if (!blockedRepo?.findFirst) return false;

    const existing = await blockedRepo.findFirst({
      where: {
        OR: [
          { blockerId: userAId, blockedId: userBId },
          { blockerId: userBId, blockedId: userAId },
        ],
      },
      select: { id: true },
    });
    return Boolean(existing);
  }

  async assertFileAccess(safeName: string, userId: string): Promise<void> {
    if (!safeName || !userId) {
      throw new ForbiddenException('File access denied.');
    }

    const pendingOwner = this.pendingUploadOwners.get(safeName);
    const chatMessageRepo = (this.prisma as any).chatMessage;

    if (chatMessageRepo?.findFirst) {
      const linkedMessage = await chatMessageRepo.findFirst({
        where: {
          OR: [
            { fileUrl: { endsWith: `/${safeName}` } },
            { fileUrl: { endsWith: safeName } },
          ],
        },
        orderBy: { createdAt: 'desc' },
        select: { channelId: true, senderId: true },
      });

      if (linkedMessage) {
        if (linkedMessage.senderId === userId) return;
        await this.assertChannelAccess(linkedMessage.channelId, userId);
        return;
      }
    }

    if (pendingOwner && pendingOwner !== userId) {
      throw new ForbiddenException('You do not have access to this file.');
    }
  }

  normalizePresenceStatus(rawStatus?: string | null): CirclePresenceStatus {
    const normalized = rawStatus?.trim().toUpperCase();
    if (
      normalized === 'ONLINE' ||
      normalized === 'IDLE' ||
      normalized === 'DND' ||
      normalized === 'INVISIBLE' ||
      normalized === 'OFFLINE' ||
      normalized === 'IN_CALL' ||
      normalized === 'IN_MEETING' ||
      normalized === 'FOCUS'
    ) {
      return normalized;
    }
    return 'ONLINE';
  }

  async getPresence(userId: string): Promise<{
    userId: string;
    status: CirclePresenceStatus;
    customText: string | null;
    customEmoji: string | null;
    customStatus: string | null;
    activeSocketCount: number;
    lastSeenAt: Date | null;
  }> {
    const repo = (this.prisma as any).userPresence;
    if (!repo?.findUnique) {
      return {
        userId,
        status: 'ONLINE',
        customText: null,
        customEmoji: null,
        customStatus: null,
        activeSocketCount: 0,
        lastSeenAt: null,
      };
    }
    const record = await repo.findUnique({ where: { userId } });
    if (!record) {
      return {
        userId,
        status: 'ONLINE',
        customText: null,
        customEmoji: null,
        customStatus: null,
        activeSocketCount: 0,
        lastSeenAt: null,
      };
    }
    const text = record.customText ?? null;
    return {
      userId,
      status: this.normalizePresenceStatus(record.status),
      customText: text,
      customEmoji: record.customEmoji ?? null,
      customStatus: text,
      activeSocketCount: record.activeSocketCount ?? 0,
      lastSeenAt: record.lastSeenAt ?? null,
    };
  }

  async updatePresence(
    userId: string,
    status?: string,
    customText?: string | null,
    customEmoji?: string | null,
    activeSocketCount?: number,
  ): Promise<{
    userId: string;
    status: CirclePresenceStatus;
    customText: string | null;
    customEmoji: string | null;
    customStatus: string | null;
    activeSocketCount: number;
    lastSeenAt: Date;
  }> {
    const normalizedStatus = status ? this.normalizePresenceStatus(status) : undefined;
    const trimmedCustom =
      customText === undefined
        ? undefined
        : customText === null || !customText.trim()
          ? null
          : customText.trim().slice(0, 120);
    const trimmedEmoji =
      customEmoji === undefined
        ? undefined
        : customEmoji === null || !customEmoji.trim()
          ? null
          : customEmoji.trim().slice(0, 16);

    const repo = (this.prisma as any).userPresence;
    const now = new Date();
    if (!repo?.upsert) {
      const text = trimmedCustom ?? null;
      return {
        userId,
        status: normalizedStatus ?? 'ONLINE',
        customText: text,
        customEmoji: trimmedEmoji ?? null,
        customStatus: text,
        activeSocketCount: activeSocketCount ?? 0,
        lastSeenAt: now,
      };
    }

    const updated = await repo.upsert({
      where: { userId },
      create: {
        userId,
        status: normalizedStatus ?? 'ONLINE',
        customText: trimmedCustom ?? null,
        customEmoji: trimmedEmoji ?? null,
        activeSocketCount: activeSocketCount ?? 0,
        lastSeenAt: now,
      },
      update: {
        ...(normalizedStatus ? { status: normalizedStatus } : {}),
        ...(trimmedCustom !== undefined ? { customText: trimmedCustom } : {}),
        ...(trimmedEmoji !== undefined ? { customEmoji: trimmedEmoji } : {}),
        ...(activeSocketCount !== undefined ? { activeSocketCount } : {}),
        lastSeenAt: now,
      },
    });

    const text = updated.customText ?? null;
    return {
      userId,
      status: this.normalizePresenceStatus(updated.status),
      customText: text,
      customEmoji: updated.customEmoji ?? null,
      customStatus: text,
      activeSocketCount: updated.activeSocketCount ?? 0,
      lastSeenAt: updated.lastSeenAt ?? now,
    };
  }

  async touchOfflinePresence(userId: string, preserveInvisible = false): Promise<void> {
    const repo = (this.prisma as any).userPresence;
    if (!repo?.upsert) return;
    const now = new Date();
    const targetStatus: CirclePresenceStatus = preserveInvisible ? 'INVISIBLE' : 'OFFLINE';
    await repo.upsert({
      where: { userId },
      create: {
        userId,
        status: targetStatus,
        activeSocketCount: 0,
        lastSeenAt: now,
      },
      update: {
        status: targetStatus,
        activeSocketCount: 0,
        lastSeenAt: now,
      },
    });
  }
}