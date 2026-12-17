/**
 * @file chat.gateway.ts
 * @description Socket.IO WebSocket gateway for real-time chat messages, online presence, typing indicators, read receipts, thread rooms, and WebRTC call signaling.
 * @architecture Authenticates every socket handshake via `JwtService`, delegates access checks and database writes to `ChatService`, and broadcasts events to Socket.IO rooms.
 */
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

/** Parses a raw HTTP `Cookie` header string into a key-value lookup map for WebSocket handshake auth. */
function parseCookie(cookieString?: string): Record<string, string> {
  if (!cookieString) return {};
  return Object.fromEntries(
    cookieString.split(';').map((c) => {
      const [k, ...v] = c.trim().split('=');
      return [k, decodeURIComponent(v.join('='))];
    }),
  );
}

/** Baseline frontend origins allowed to connect with credentials over WebSockets. */
const allowedOrigins = [
  'http://localhost:3000',
  'https://workspace-campus-web.vercel.app',
  ...(process.env.FRONTEND_URL ? [process.env.FRONTEND_URL] : []),
];

/** Validates incoming WebSocket connection origins against local dev, Vercel preview, and configured frontend URLs. */
export const isAllowedSocketOrigin = (
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void,
) => {
  // Native mobile, desktop clients, and same-origin requests omit Origin
  if (!origin) return callback(null, true);
  if (
    allowedOrigins.includes(origin) ||
    /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)
  ) {
    return callback(null, true);
  }
  return callback(new Error('Not allowed by WebSocket CORS'));
};

/**
 * Manages authenticated Socket.IO connections, presence state, channel/thread rooms, messaging, and call signaling.
 */
@WebSocketGateway({
  cors: { origin: isAllowedSocketOrigin, credentials: true },
  pingTimeout: 60000,
  pingInterval: 25000,
})
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect {
  /** Underlying Socket.IO server instance injected by NestJS for room and global broadcasts. */
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(ChatGateway.name);

  // Active online users registry: userId -> multi-socket presence state
  private onlineUsers = new Map<
    string,
    {
      socketIds: Set<string>;
      user: AuthenticatedUser;
      avatarUrl: string | null;
      status: string;
      customText: string | null;
      customEmoji: string | null;
    }
  >();

  constructor(
    private readonly jwtService: JwtService,
    private readonly chatService: ChatService,
  ) {}

  /** Authenticates incoming Socket.IO clients via handshake auth, Bearer header, or JWT cookies before registering presence. */
  async handleConnection(client: Socket) {
    try {
      // Step 1: Extract JWT from Socket.IO auth payload, Authorization header, or session cookies.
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

      // Step 2: Verify JWT signature and require a valid `sub` user ID claim.
      const userPayload = await this.jwtService
        .verifyAsync<AuthenticatedUser>(token)
        .catch(() => null);

      if (!userPayload?.sub) {
        this.logger.warn(`Rejected socket ${client.id} with invalid JWT`);
        client.disconnect(true);
        return;
      }

      // Step 3: Attach verified user to socket state and sync online presence.
      await this.registerUser(client, userPayload);
    } catch (err) {
      this.logger.warn(`Handshake failed for socket ${client.id}: ${err}`);
      client.disconnect(true);
    }
  }

  /** Removes a disconnected socket and marks the user offline once their last active tab/device closes. */
  async handleDisconnect(client: Socket) {
    const user = client.data.user as AuthenticatedUser | undefined;
    if (!user?.sub) return;

    const entry = this.onlineUsers.get(user.sub);
    if (entry) {
      entry.socketIds.delete(client.id);
      if (entry.socketIds.size === 0) {
        // Why: Keep INVISIBLE preference intact in DB so reconnecting restores hidden mode instead of flashing ONLINE.
        const preserveInvisible = entry.status === 'INVISIBLE';
        this.onlineUsers.delete(user.sub);
        await this.chatService.touchOfflinePresence?.(user.sub, preserveInvisible).catch(() => {});
      }
    }
    this.broadcastPresence();
  }

  /** Registers an authenticated socket into the user's presence entry and joins private user/university rooms. */
  private async registerUser(client: Socket, userObj: AuthenticatedUser) {
    client.data.user = userObj;
    let entry = this.onlineUsers.get(userObj.sub);
    if (!entry) {
      // First active socket for this user: restore persisted presence/avatar from database.
      const [persisted, avatarUrl] = await Promise.all([
        this.chatService.getPresence?.(userObj.sub).catch(() => null),
        this.chatService.getUserAvatarUrl?.(userObj.sub).catch(() => null),
      ]);
      const restoredStatus =
        persisted?.status && persisted.status !== 'OFFLINE' ? persisted.status : 'ONLINE';
      entry = {
        socketIds: new Set([client.id]),
        user: userObj,
        avatarUrl: avatarUrl ?? null,
        status: restoredStatus,
        customText: persisted?.customText ?? null,
        customEmoji: persisted?.customEmoji ?? null,
      };
      this.onlineUsers.set(userObj.sub, entry);
      await this.chatService
        .updatePresence?.(userObj.sub, restoredStatus, undefined, undefined, entry.socketIds.size)
        .catch(() => {});
    } else {
      // Additional tab/device: attach socket ID and refresh active socket count.
      entry.socketIds.add(client.id);
      entry.user = userObj;
      await this.chatService
        .updatePresence?.(userObj.sub, undefined, undefined, undefined, entry.socketIds.size)
        .catch(() => {});
    }

    // Join personal and university-scoped Socket.IO rooms for targeted notifications.
    client.join(`user:${userObj.sub}`);
    if (userObj.universityId) {
      client.join(`university:${userObj.universityId}`);
    }
    this.logger.log(
      `Active user registered: ${userObj.fullName} (user:${userObj.sub}) on socket ${client.id}`,
    );
    const selfPresence = this.buildSelfPresencePayload(entry);
    client.emit?.('circle:presence:self', selfPresence);
    client.emit?.('presence:sync', this.getOnlineUserSnapshot());
    this.emitToUser(userObj.sub, 'circle:presence:self', selfPresence);
    this.broadcastPresence();
  }

  /** Formats the caller's own presence object (including `INVISIBLE` status and open socket count). */
  private buildSelfPresencePayload(entry: {
    socketIds: Set<string>;
    user: AuthenticatedUser;
    status: string;
    customText: string | null;
    customEmoji: string | null;
  }) {
    return {
      userId: entry.user.sub,
      status: entry.status,
      customText: entry.customText,
      customEmoji: entry.customEmoji,
      customStatus: entry.customText,
      activeSocketCount: entry.socketIds.size,
    };
  }

  /** Broadcasts the public list of visible online users to all connected sockets. */
  private broadcastPresence() {
    const users = this.getOnlineUserSnapshot();
    this.server.emit('presence:sync', users);
  }

  /** Returns public presence entries for all connected users, omitting anyone set to `INVISIBLE`. */
  getOnlineUserSnapshot() {
    return Array.from(this.onlineUsers.values())
      .filter((entry) => entry.status !== 'INVISIBLE')
      .map((entry) => ({
        userId: entry.user.sub,
        name: entry.user.fullName || 'Campus Peer',
        avatarUrl: entry.avatarUrl ?? null,
        status: entry.status,
        customText: entry.customText,
        customEmoji: entry.customEmoji,
        customStatus: entry.customText,
      }));
  }

  /** Updates a connected user's cached avatar URL and refreshes presence for all peers. */
  syncUserAvatarBroadcast(userId: string, avatarUrl: string | null): void {
    const entry = this.onlineUsers.get(userId);
    if (entry) {
      entry.avatarUrl = avatarUrl;
      this.broadcastPresence();
    }
  }

  /** Returns in-memory live socket presence for a user, or null if they have no active sockets. */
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

  /** Pushes an external presence update (e.g., from HTTP endpoints) into active socket memory and broadcasts it. */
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
      this.emitToUser(userId, 'circle:presence:self', this.buildSelfPresencePayload(entry));
      this.broadcastPresence();
    }
  }

  /** Persists a user's presence status or custom status text/emoji and broadcasts the update. */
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
      this.emitToUser(user.sub, 'circle:presence:self', this.buildSelfPresencePayload(entry));
    }
    this.broadcastPresence();
    return { success: true, presence: updated };
  }

  /** Confirms the client's authenticated WebSocket session and returns their current presence state. */
  // Confirms authenticated session only — never accepts spoofed userId payloads
  @SubscribeMessage('user:register')
  handleExplicitRegister(@ConnectedSocket() client: Socket) {
    const user = client.data.user as AuthenticatedUser | undefined;
    if (!user?.sub) {
      client.disconnect(true);
      return { error: 'Unauthorized' };
    }
    const existing = this.onlineUsers.get(user.sub);
    if (!existing || !existing.socketIds.has(client.id)) {
      return this.registerUser(client, user).then(() => {
        const entry = this.onlineUsers.get(user.sub);
        return {
          status: 'registered',
          userId: user.sub,
          presence: entry ? this.buildSelfPresencePayload(entry) : null,
        };
      });
    }
    const selfPresence = this.buildSelfPresencePayload(existing);
    client.emit?.('circle:presence:self', selfPresence);
    client.emit?.('presence:sync', this.getOnlineUserSnapshot());
    return {
      status: 'registered',
      userId: user.sub,
      presence: selfPresence,
    };
  }

  /** Joins a Socket.IO channel room after verifying the caller has read permission for that channel. */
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

  /** Leaves a Socket.IO channel room so the socket stops receiving its live events. */
  @SubscribeMessage('leaveChannel')
  handleLeaveChannel(@ConnectedSocket() client: Socket, @MessageBody() channelId: string) {
    if (channelId) {
      client.leave(channelId);
    }
    return { status: 'left', channelId };
  }

  /** Joins a thread reply room after verifying access to the thread's parent channel. */
  @SubscribeMessage('joinThread')
  async handleJoinThread(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { threadId: string; channelId?: string } | string,
  ) {
    const user = client.data.user as AuthenticatedUser | undefined;
    const threadId = typeof payload === 'string' ? payload : payload?.threadId;
    const channelId = typeof payload === 'string' ? undefined : payload?.channelId;
    if (!user?.sub || !threadId) {
      return { error: 'Unauthorized or invalid thread' };
    }
    try {
      // Look up parent channel ID if the client only passed threadId so permission checks still run.
      let targetChannelId = channelId;
      if (!targetChannelId && (this.chatService as any).getThreadChannelId) {
        targetChannelId = await (this.chatService as any).getThreadChannelId(threadId);
      }
      if (targetChannelId) {
        await this.chatService.assertChannelAccess(targetChannelId, user.sub);
      }
      client.join(`thread:${threadId}`);
      return { status: 'joined', threadId };
    } catch (err: unknown) {
      return { error: err instanceof Error ? err.message : 'Thread access denied' };
    }
  }

  /** Leaves a Socket.IO thread reply room. */
  @SubscribeMessage('leaveThread')
  handleLeaveThread(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { threadId?: string } | string,
  ) {
    const threadId = typeof payload === 'string' ? payload : payload?.threadId;
    if (threadId) {
      client.leave(`thread:${threadId}`);
    }
    return { status: 'left', threadId };
  }

  /** Emits an event to every socket currently subscribed to a specific thread room. */
  emitToThread(threadId: string, event: string, payload: unknown): void {
    if (!this.server || !threadId) return;
    this.server.to(`thread:${threadId}`).emit(event, payload);
  }

  /** Emits an event to every socket currently subscribed to a channel room. */
  emitToChannel(channelId: string, event: string, payload: unknown): void {
    if (!this.server || !channelId) return;
    this.server.to(channelId).emit(event, payload);
  }

  /** Emits an event to all active sockets belonging to a single user via their `user:<id>` room. */
  emitToUser(userId: string, event: string, payload: unknown): void {
    if (!this.server?.to || !userId) return;
    this.server.to(`user:${userId}`)?.emit?.(event, payload);
  }

  /** Legacy Socket.IO message send handler; delegates to unified message validation and persistence. */
  @SubscribeMessage('sendMessage')
  async handleMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    payload: {
      channelId: string;
      content: string;
      clientMessageId?: string;
      forwardedFromId?: string;
      replyToId?: string;
      fileUrl?: string;
      fileType?: string;
      fileName?: string;
      fileSize?: number;
    },
  ) {
    return this.handleUnifiedMessageSend(client, payload);
  }

  /** Circle-namespaced Socket.IO message send handler supporting rich `messageType` and `metadata` payloads. */
  @SubscribeMessage('circle:message:send')
  async handleCircleMessageSend(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    payload: {
      channelId: string;
      content: string;
      messageType?: string;
      metadata?: Record<string, unknown>;
      clientMessageId?: string;
      forwardedFromId?: string;
      replyToId?: string;
      fileUrl?: string;
      fileType?: string;
      fileName?: string;
      fileSize?: number;
    },
  ) {
    return this.handleUnifiedMessageSend(client, payload);
  }

  /** Shared message creation pipeline: verifies session/channel access, persists message, and emits `newMessage`. */
  private async handleUnifiedMessageSend(
    client: Socket,
    payload: {
      channelId: string;
      content: string;
      messageType?: string;
      metadata?: Record<string, unknown>;
      clientMessageId?: string;
      forwardedFromId?: string;
      replyToId?: string;
      fileUrl?: string;
      fileType?: string;
      fileName?: string;
      fileSize?: number;
    },
  ) {
    // Step 1: Verify the socket carries an authenticated user identity.
    const user = client.data.user as AuthenticatedUser | undefined;
    if (!user?.sub) {
      client.emit('error', { message: 'Authentication required to post messages.' });
      return { error: 'Unauthorized' };
    }

    // Step 2: Ignore completely empty messages that have no text, file, or structured metadata.
    if (
      !payload.channelId ||
      (!payload.content?.trim() && !payload.fileUrl && !payload.metadata)
    ) {
      return;
    }

    const senderName = user.fullName || user.email?.split('@')[0] || 'Campus Peer';

    try {
      // Step 3: Enforce channel access + slow-mode/block rules, save message, and broadcast to room peers.
      await this.chatService.assertChannelAccess(payload.channelId, user.sub);
      const message = await this.chatService.createMessage({
        channelId: payload.channelId,
        senderId: user.sub,
        senderName,
        content: payload.content?.trim() || '',
        messageType: payload.messageType,
        metadata: payload.metadata,
        clientMessageId: payload.clientMessageId,
        forwardedFromId: payload.forwardedFromId,
        replyToId: payload.replyToId,
        fileUrl: payload.fileUrl,
        fileType: payload.fileType,
        fileName: payload.fileName,
        fileSize: payload.fileSize,
      });

      this.server.to(payload.channelId).emit('newMessage', message);
      return message;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to send message.';
      client.emit('error', { message: msg });
      return { error: msg };
    }
  }

  /** Notifies peers in a channel that the current user started typing (if privacy settings allow). */
  @SubscribeMessage('circle:typing:start')
  async handleTypingStart(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { channelId: string },
  ) {
    return this.broadcastTyping(client, payload?.channelId, true);
  }

  /** Notifies peers in a channel that the current user stopped typing. */
  @SubscribeMessage('circle:typing:stop')
  async handleTypingStop(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { channelId: string },
  ) {
    return this.broadcastTyping(client, payload?.channelId, false);
  }

  /** Validates channel access and privacy preferences before emitting typing state to other room members. */
  private async broadcastTyping(
    client: Socket,
    channelId: string | undefined,
    isTyping: boolean,
  ) {
    const user = client.data.user as AuthenticatedUser | undefined;
    if (!user?.sub || !channelId) return { error: 'Unauthorized' };

    try {
      await this.chatService.assertChannelAccess(channelId, user.sub);
      // Respect user privacy toggle: suppress outgoing typing events when disabled.
      const flags = await this.chatService.getCirclePrivacyFlags(user.sub);
      if (!flags.typingIndicatorsEnabled) {
        return { suppressed: true };
      }

      client.to(channelId).emit('circle:typing:update', {
        channelId,
        userId: user.sub,
        name: user.fullName || user.email?.split('@')[0] || 'Peer',
        isTyping,
      });
      return { ok: true };
    } catch (err: unknown) {
      return { error: err instanceof Error ? err.message : 'Access denied' };
    }
  }

  /** Updates the user's read pointer and broadcasts a read receipt to the channel when read receipts are enabled. */
  @SubscribeMessage('circle:read:update')
  async handleReadReceipt(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { channelId: string; messageId: string },
  ) {
    const user = client.data.user as AuthenticatedUser | undefined;
    if (!user?.sub || !payload?.channelId || !payload?.messageId) {
      return { error: 'Invalid read receipt payload' };
    }
    try {
      const receipt = await this.chatService.recordReadReceipt(
        user.sub,
        payload.channelId,
        payload.messageId,
      );
      // Why: `receipt.recorded` is false if the user disabled public read ticks; still clear local unreads silently.
      if (receipt.recorded) {
        this.server.to(payload.channelId).emit('circle:read:updated', receipt);
      }
      return receipt;
    } catch (err: unknown) {
      return { error: err instanceof Error ? err.message : 'Access denied' };
    }
  }

  /** Soft- or hard-deletes a message on behalf of the verified sender or an admin and notifies channel subscribers. */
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
      // Derive acting user solely from the verified socket JWT rather than client payload fields.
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

  /** Edits an existing message's text content and broadcasts `message_edited` to the channel room. */
  @SubscribeMessage('edit_message')
  async handleEditMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { messageId: string; channelId?: string; content: string },
  ) {
    try {
      const user = client.data.user as AuthenticatedUser | undefined;
      if (!user?.sub) return { error: 'Unauthorized' };
      if (!payload?.messageId || typeof payload?.content !== 'string' || !payload.content.trim()) {
        return { error: 'Edited message content cannot be empty.' };
      }

      const result = await this.chatService.editMessage(
        payload.messageId,
        payload.content,
        user,
      );

      this.server.to(result.channelId).emit('message_edited', {
        messageId: payload.messageId,
        channelId: result.channelId,
        content: result.message?.content ?? payload.content.trim(),
        isEdited: true,
        editedAt: result.message?.editedAt ?? new Date().toISOString(),
        status: 'EDITED',
      });

      return { success: true, message: result.message };
    } catch (err: any) {
      return { error: err?.message || 'Unable to edit message.' };
    }
  }

  // --- WebRTC & Call Signaling Events ---

  /** Initiates an audio/video call ring by emitting `call:incoming` to a specific peer or channel room. */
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

  /** Forwards an accepted WebRTC answer back to the caller's socket or channel room. */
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

  /** Notifies the caller or channel peers that an incoming call invitation was declined. */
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

  /** Broadcasts `call:ended` to channel participants when a user hangs up. */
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
