import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { Logger } from '@nestjs/common';
import type { AuthenticatedUser } from '../iam/guards/jwt-auth.guard.js';
import { ChatService } from './chat.service.js';

function parseCookie(cookieString?: string): Record<string, string> {
  if (!cookieString) return {};
  return Object.fromEntries(
    cookieString.split(';').map((c) => {
      const [k, ...v] = c.trim().split('=');
      return [k, decodeURIComponent(v.join('='))];
    }),
  );
}

const allowedOrigins = [
  'http://localhost:3000',
  'https://workspace-campus-web.vercel.app',
  ...(process.env.FRONTEND_URL ? [process.env.FRONTEND_URL] : []),
];

@WebSocketGateway({
  cors: { origin: allowedOrigins, credentials: true },
  pingTimeout: 60000,
  pingInterval: 25000,
})
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(ChatGateway.name);

  // Active online users registry: userId -> multi-socket presence state
  private onlineUsers = new Map<
    string,
    {
      socketIds: Set<string>;
      user: AuthenticatedUser;
      status: string;
      customText: string | null;
      customEmoji: string | null;
    }
  >();

  constructor(
    private readonly jwtService: JwtService,
    private readonly chatService: ChatService,
  ) {}

  async handleConnection(client: Socket) {
    try {
      const cookies = parseCookie(client.handshake.headers.cookie);
      const authHeader = client.handshake.headers.authorization;
      const bearerToken = authHeader?.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : undefined;

      const token =
        (typeof client.handshake.auth?.token === 'string'
          ? client.handshake.auth.token
          : undefined) ||
        bearerToken ||
        cookies['token'] ||
        cookies['access_token'] ||
        cookies['jwt'];

      if (!token) {
        this.logger.warn(`Rejected unauthenticated socket ${client.id}`);
        client.disconnect(true);
        return;
      }

      const userPayload = await this.jwtService
        .verifyAsync<AuthenticatedUser>(token)
        .catch(() => null);

      if (!userPayload?.sub) {
        this.logger.warn(`Rejected socket ${client.id} with invalid JWT`);
        client.disconnect(true);
        return;
      }

      await this.registerUser(client, userPayload);
    } catch (err) {
      this.logger.warn(`Handshake failed for socket ${client.id}: ${err}`);
      client.disconnect(true);
    }
  }

  async handleDisconnect(client: Socket) {
    const user = client.data.user as AuthenticatedUser | undefined;
    if (!user?.sub) return;

    const entry = this.onlineUsers.get(user.sub);
    if (entry) {
      entry.socketIds.delete(client.id);
      if (entry.socketIds.size === 0) {
        const preserveInvisible = entry.status === 'INVISIBLE';
        this.onlineUsers.delete(user.sub);
        await this.chatService.touchOfflinePresence?.(user.sub, preserveInvisible).catch(() => {});
      }
    }
    this.broadcastPresence();
  }

  private async registerUser(client: Socket, userObj: AuthenticatedUser) {
    client.data.user = userObj;
    let entry = this.onlineUsers.get(userObj.sub);
    if (!entry) {
      const persisted = await this.chatService.getPresence?.(userObj.sub).catch(() => null);
      const restoredStatus =
        persisted?.status && persisted.status !== 'OFFLINE' ? persisted.status : 'ONLINE';
      entry = {
        socketIds: new Set([client.id]),
        user: userObj,
        status: restoredStatus,
        customText: persisted?.customText ?? null,
        customEmoji: persisted?.customEmoji ?? null,
      };
      this.onlineUsers.set(userObj.sub, entry);
      await this.chatService
        .updatePresence?.(userObj.sub, restoredStatus, undefined, undefined, entry.socketIds.size)
        .catch(() => {});
    } else {
      entry.socketIds.add(client.id);
      entry.user = userObj;
      await this.chatService
        .updatePresence?.(userObj.sub, undefined, undefined, undefined, entry.socketIds.size)
        .catch(() => {});
    }

    client.join(`user:${userObj.sub}`);
    if (userObj.universityId) {
      client.join(`university:${userObj.universityId}`);
    }
    this.logger.log(
      `Active user registered: ${userObj.fullName} (user:${userObj.sub}) on socket ${client.id}`,
    );
    this.broadcastPresence();
  }

  private broadcastPresence() {
    const users = this.getOnlineUserSnapshot();
    this.server.emit('presence:sync', users);
  }

  getOnlineUserSnapshot() {
    return Array.from(this.onlineUsers.values())
      .filter((entry) => entry.status !== 'INVISIBLE')
      .map((entry) => ({
        userId: entry.user.sub,
        name: entry.user.fullName || entry.user.email.split('@')[0],
        email: entry.user.email,
        status: entry.status,
        customText: entry.customText,
        customEmoji: entry.customEmoji,
        customStatus: entry.customText,
      }));
  }

  getLiveStatusForUser(userId: string): {
    status: string;
    customText: string | null;
    customEmoji: string | null;
    activeSocketCount: number;
  } | null {
    const entry = this.onlineUsers.get(userId);
    if (!entry) return null;
    return {
      status: entry.status,
      customText: entry.customText,
      customEmoji: entry.customEmoji,
      activeSocketCount: entry.socketIds.size,
    };
  }

  async syncUserPresenceBroadcast(
    userId: string,
    status?: string,
    customText?: string | null,
    customEmoji?: string | null,
  ): Promise<void> {
    const entry = this.onlineUsers.get(userId);
    if (entry) {
      if (status) entry.status = status;
      if (customText !== undefined) entry.customText = customText;
      if (customEmoji !== undefined) entry.customEmoji = customEmoji;
      this.broadcastPresence();
    }
  }

  @SubscribeMessage('circle:presence:update')
  async handleCirclePresenceUpdate(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    payload: { status?: string; customText?: string | null; customStatus?: string | null; customEmoji?: string | null },
  ) {
    const user = client.data.user as AuthenticatedUser | undefined;
    if (!user?.sub) {
      return { error: 'Unauthorized' };
    }
    const entry = this.onlineUsers.get(user.sub);
    const updated = await this.chatService.updatePresence(
      user.sub,
      payload?.status,
      payload?.customText !== undefined ? payload.customText : payload?.customStatus,
      payload?.customEmoji,
      entry?.socketIds.size,
    );
    if (entry) {
      entry.status = updated.status;
      entry.customText = updated.customText;
      entry.customEmoji = updated.customEmoji;
    }
    this.broadcastPresence();
    return { success: true, presence: updated };
  }

  // Confirms authenticated session only — never accepts spoofed userId payloads
  @SubscribeMessage('user:register')
  handleExplicitRegister(@ConnectedSocket() client: Socket) {
    const user = client.data.user as AuthenticatedUser | undefined;
    if (!user?.sub) {
      client.disconnect(true);
      return { error: 'Unauthorized' };
    }
    return { status: 'registered', userId: user.sub };
  }

  @SubscribeMessage('joinChannel')
  async handleJoinChannel(
    @ConnectedSocket() client: Socket,
    @MessageBody() channelId: string,
  ) {
    const user = client.data.user as AuthenticatedUser | undefined;
    if (!user?.sub || !channelId) {
      return { error: 'Unauthorized or invalid channel' };
    }
    try {
      await this.chatService.assertChannelAccess(channelId, user.sub);
      client.join(channelId);
      return { status: 'joined', channelId };
    } catch (err: unknown) {
      return { error: err instanceof Error ? err.message : 'Channel access denied' };
    }
  }

  @SubscribeMessage('leaveChannel')
  handleLeaveChannel(@ConnectedSocket() client: Socket, @MessageBody() channelId: string) {
    if (channelId) {
      client.leave(channelId);
    }
    return { status: 'left', channelId };
  }

  @SubscribeMessage('sendMessage')
  async handleMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    payload: {
      channelId: string;
      content: string;
      replyToId?: string;
      fileUrl?: string;
      fileType?: string;
      fileName?: string;
      fileSize?: number;
    },
  ) {
    const user = client.data.user as AuthenticatedUser | undefined;
    if (!user?.sub) {
      client.emit('error', { message: 'Authentication required to post messages.' });
      return;
    }

    if (!payload.channelId || (!payload.content?.trim() && !payload.fileUrl)) return;

    const senderName = user.fullName || user.email?.split('@')[0] || 'Campus Peer';

    try {
      await this.chatService.assertChannelAccess(payload.channelId, user.sub);
      const message = await this.chatService.createMessage({
        channelId: payload.channelId,
        senderId: user.sub,
        senderName,
        content: payload.content?.trim() || '',
        replyToId: payload.replyToId,
        fileUrl: payload.fileUrl,
        fileType: payload.fileType,
        fileName: payload.fileName,
        fileSize: payload.fileSize,
      });

      this.server.to(payload.channelId).emit('newMessage', message);
      return message;
    } catch (err: unknown) {
      client.emit('error', {
        message: err instanceof Error ? err.message : 'Unable to send message.',
      });
      return;
    }
  }

  @SubscribeMessage('delete_message')
  async handleDeleteMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    payload: {
      messageId: string;
      channelId: string;
      mode?: 'SOFT' | 'HARD';
    },
  ) {
    try {
      const authenticated = client.data.user as AuthenticatedUser | undefined;
      if (!authenticated?.sub) {
        return { error: 'Unauthorized: Authenticated session required.' };
      }

      const user = {
        id: authenticated.sub,
        sub: authenticated.sub,
        email: authenticated.email,
        role: authenticated.role,
      };

      const result = await this.chatService.deleteMessage(
        payload.messageId,
        user,
        payload.mode || 'SOFT',
      );

      this.server.to(payload.channelId).emit('message_deleted', {
        messageId: payload.messageId,
        channelId: payload.channelId,
        isSoftDeleted: result.isSoftDeleted,
        newContent: result.isSoftDeleted ? (result.message as any)?.content : undefined,
      });

      return { success: true };
    } catch (err: any) {
      this.logger.error(`Delete message failed: ${err.message}`);
      return { error: err.message };
    }
  }

  @SubscribeMessage('edit_message')
  async handleEditMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { messageId: string; channelId: string; content: string },
  ) {
    try {
      const user = client.data.user as AuthenticatedUser | undefined;
      if (!user?.sub) return { error: 'Unauthorized' };

      await this.chatService.editMessage(payload.messageId, payload.content, user);

      this.server.to(payload.channelId).emit('message_edited', {
        messageId: payload.messageId,
        channelId: payload.channelId,
        content: payload.content.trim(),
      });

      return { success: true };
    } catch (err: any) {
      return { error: err.message };
    }
  }

  // --- WebRTC & Call Signaling Events ---

  @SubscribeMessage('call:offer')
  handleCallOffer(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    payload: {
      channelId: string;
      offer?: RTCSessionDescriptionInit;
      targetUserId?: string;
      roomName?: string;
      isVideo: boolean;
    },
  ) {
    const user = client.data.user as AuthenticatedUser | undefined;
    if (!user?.sub) return;

    const callData = {
      fromSocketId: client.id,
      channelId: payload.channelId,
      offer: payload.offer || ({} as RTCSessionDescriptionInit),
      callerName: user.fullName || user.email?.split('@')[0] || 'Campus Peer',
      callerId: user.sub,
      roomName: payload.roomName || `campus-${payload.channelId}`,
      isVideo: payload.isVideo,
    };

    if (payload.targetUserId) {
      this.server.to(`user:${payload.targetUserId}`).emit('call:incoming', callData);
      return;
    }

    if (payload.channelId) {
      client.to(payload.channelId).emit('call:incoming', callData);
    }
  }

  @SubscribeMessage('call:answer')
  handleCallAnswer(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    payload: {
      channelId: string;
      answer?: RTCSessionDescriptionInit;
      targetSocketId?: string;
    },
  ) {
    const user = client.data.user as AuthenticatedUser | undefined;
    if (!user?.sub) return;

    if (payload.targetSocketId) {
      client.to(payload.targetSocketId).emit('call:answered', payload);
    } else if (payload.channelId) {
      client.to(payload.channelId).emit('call:answered', payload);
    }
  }

  @SubscribeMessage('call:reject')
  handleCallReject(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload?: { channelId?: string; targetSocketId?: string },
  ) {
    const user = client.data.user as AuthenticatedUser | undefined;
    if (!user?.sub) return;

    if (payload?.targetSocketId) {
      client.to(payload.targetSocketId).emit('call:rejected');
    } else if (payload?.channelId) {
      client.to(payload.channelId).emit('call:rejected');
    }
  }

  @SubscribeMessage('call:end')
  handleCallEnd(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload?: { channelId?: string },
  ) {
    const user = client.data.user as AuthenticatedUser | undefined;
    if (!user?.sub) return;

    if (payload?.channelId) {
      client.to(payload.channelId).emit('call:ended');
    }
  }
}
