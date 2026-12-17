/**
 * @file circle-calls.service.ts
 * @description Manages Circle voice/video call lifecycles, LiveKit JWT generation, adaptive media presets, multi-device handoff, call history, and shareable call links.
 * @architecture Called by `CircleCallsController`; persists call state via `PrismaService` (`callSession`, `callParticipant`, `callLink`, `channel`, `user`), enforces channel/block access via `ChatService`, broadcasts call events via `ChatGateway`, and signs room tokens with `livekit-server-sdk`.
 */

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccessToken } from 'livekit-server-sdk';
import { PrismaService } from '../../prisma.service.js';
import type { AuthenticatedUser } from '../iam/guards/jwt-auth.guard.js';
import { ChatGateway } from '../chat/chat.gateway.js';
import { ChatService } from '../chat/chat.service.js';
import {
  CallNetworkProfile,
  CallTokenQueryDto,
  CreateCallLinkDto,
  LeaveCallDto,
  StartCallDto,
  TransferCallDto,
  UpdateCallParticipantDto,
} from './dto/circle.dto.js';

/**
 * Adaptive WebRTC bandwidth presets returned to call clients so they can scale resolution, FPS, and bitrate to network conditions.
 */
export const ADAPTIVE_CALL_PRESETS = {
  HIGH_HD: {
    label: 'High HD (1080p)',
    maxWidth: 1920,
    maxHeight: 1080,
    maxFps: 30,
    maxVideoBitrateBps: 2_500_000,
    maxAudioBitrateBps: 64_000,
    simulcast: true,
    dynacast: true,
    red: true,
    dtx: true,
    preferredVideoQuality: 'HIGH',
  },
  BALANCED: {
    label: 'Balanced (720p)',
    maxWidth: 1280,
    maxHeight: 720,
    maxFps: 24,
    maxVideoBitrateBps: 1_200_000,
    maxAudioBitrateBps: 48_000,
    simulcast: true,
    dynacast: true,
    red: true,
    dtx: true,
    preferredVideoQuality: 'MEDIUM',
  },
  LOW_BANDWIDTH: {
    label: 'Low Bandwidth Safe (240p/15fps)',
    maxWidth: 426,
    maxHeight: 240,
    maxFps: 15,
    maxVideoBitrateBps: 220_000,
    maxAudioBitrateBps: 28_000,
    simulcast: true,
    dynacast: true,
    red: true,
    dtx: true,
    preferredVideoQuality: 'LOW',
  },
  AUDIO_ONLY: {
    label: 'Audio Priority',
    maxWidth: 0,
    maxHeight: 0,
    maxFps: 0,
    maxVideoBitrateBps: 0,
    maxAudioBitrateBps: 32_000,
    simulcast: false,
    dynacast: true,
    red: true,
    dtx: true,
    preferredVideoQuality: 'OFF',
  },
} as const;

/**
 * Coordinates Circle call sessions, LiveKit SFU room tokens, participant state, and call links.
 */
@Injectable()
export class CircleCallsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatService: ChatService,
    private readonly chatGateway: ChatGateway,
  ) {}

  /** Sanitizes a client-supplied device identifier and falls back to `'primary'` when omitted. */
  private normalizeDeviceKey(deviceKey?: string): string {
    const clean = deviceKey?.trim();
    return clean && clean.length > 0 ? clean.slice(0, 128) : 'primary';
  }

  /** Picks the WebSocket URL for the LiveKit media server from backend or public environment config. */
  private resolveLiveKitServerUrl(): string {
    return (
      process.env.LIVEKIT_URL ||
      process.env.NEXT_PUBLIC_LIVEKIT_URL ||
      'wss://northstar-workspace-1d4bpd9g.livekit.cloud'
    );
  }

  /**
   * Signs a 4-hour LiveKit access token bound to a composite `userId::deviceKey` identity.
   */
  private async signLiveKitJwt(
    user: { sub: string; fullName?: string; email?: string },
    roomName: string,
    deviceKey: string,
    platform: string,
    networkProfile: CallNetworkProfile,
  ): Promise<{ token: string; identity: string }> {
    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;
    if (!apiKey || !apiSecret) {
      throw new BadRequestException(
        'LiveKit credentials (LIVEKIT_API_KEY, LIVEKIT_API_SECRET) are not configured on the backend.',
      );
    }

    // Why: Encoding deviceKey into the LiveKit identity lets one user stay connected on multiple devices at once without collisions.
    const identity = `${user.sub}::${deviceKey}`;
    const displayName = user.fullName || user.email?.split('@')[0] || 'Campus Peer';

    const at = new AccessToken(apiKey, apiSecret, {
      identity,
      name: displayName,
      metadata: JSON.stringify({
        userId: user.sub,
        deviceKey,
        platform,
        networkProfile,
      }),
      ttl: '4h',
    });

    at.addGrant({
      room: roomName,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    return {
      token: await at.toJwt(),
      identity,
    };
  }

  /**
   * Lists ongoing (`RINGING` or `ACTIVE`) call sessions across channels accessible to the user, including their currently joined devices.
   */
  async listActiveCalls(userId: string) {
    const sessionRepo = (this.prisma as any).callSession;
    const channelRepo = (this.prisma as any).channel;
    if (!sessionRepo?.findMany || !channelRepo?.findMany) {
      return [];
    }

    // Step 1: Resolve all channels the user owns, joined, or can read as system channels.
    const accessibleChannels = await channelRepo.findMany({
      where: {
        OR: [
          { createdById: 'system' },
          { createdById: userId },
          { members: { some: { userId } } },
        ],
      },
      select: { id: true, name: true, isDirect: true },
    });

    const channelMap = new Map<string, { id: string; name: string; isDirect: boolean }>(
      accessibleChannels.map((c: any) => [c.id, c]),
    );
    const channelIds = Array.from(channelMap.keys());
    if (channelIds.length === 0) return [];

    // Step 2: Fetch active sessions in those channels along with participants who have not left yet.
    const sessions = await sessionRepo.findMany({
      where: {
        channelId: { in: channelIds },
        status: { in: ['RINGING', 'ACTIVE'] },
      },
      include: {
        participants: {
          where: { leftAt: null },
          orderBy: { joinedAt: 'asc' },
        },
      },
      orderBy: { startedAt: 'desc' },
    });

    return sessions.map((session: any) => {
      const ch = channelMap.get(session.channelId);
      const myDevices = (session.participants || []).filter(
        (p: any) => p.userId === userId,
      );
      return {
        ...session,
        channelName: ch?.name ?? 'room',
        isDirect: Boolean(ch?.isDirect),
        joinedDevices: myDevices.map((d: any) => ({
          deviceKey: d.deviceKey,
          platform: d.platform,
          networkProfile: d.networkProfile,
          isOnHold: d.isOnHold,
        })),
        activeParticipantCount: Array.isArray(session.participants)
          ? session.participants.length
          : 0,
      };
    });
  }

  /**
   * Starts a call in a channel if none is running, or joins the caller's device to the active call session and rings peers on new calls.
   */
  async startOrJoinCall(user: AuthenticatedUser, dto: StartCallDto) {
    // Step 1: Enforce channel membership and block rules on 1:1 direct channels.
    await this.chatService.assertChannelAccess(dto.channelId, user.sub);

    const channel = await (this.prisma as any).channel.findUnique({
      where: { id: dto.channelId },
      include: { members: true },
    });
    if (!channel) {
      throw new NotFoundException('Channel not found.');
    }

    if (channel.isDirect && Array.isArray(channel.members)) {
      const peer = channel.members.find((m: { userId: string }) => m.userId !== user.sub);
      if (peer && (await this.chatService.isBlockedBetween(user.sub, peer.userId))) {
        throw new ForbiddenException('Calls are unavailable while a block is active.');
      }
    }

    // Step 2: Reuse an existing RINGING/ACTIVE session for this channel, or open a fresh room.
    const sessionRepo = (this.prisma as any).callSession;
    const participantRepo = (this.prisma as any).callParticipant;

    let session = await sessionRepo.findFirst({
      where: {
        channelId: dto.channelId,
        status: { in: ['RINGING', 'ACTIVE'] },
      },
      orderBy: { startedAt: 'desc' },
    });

    const isNewSession = !session;
    const resolvedMode = channel.isDirect
      ? 'DIRECT_ONE_TO_ONE'
      : (dto.mode ?? 'GROUP_CALL');
    const resolvedQuality = dto.qualityMode ?? 'AUTO';
    const roomName = `campus-${dto.channelId}`;

    if (!session) {
      session = await sessionRepo.create({
        data: {
          channelId: dto.channelId,
          roomName,
          mode: resolvedMode,
          initiatedById: user.sub,
          isVideo: dto.isVideo !== false,
          qualityMode: resolvedQuality,
          status: 'ACTIVE',
        },
      });
    }

    // Step 3: Upsert the participant record for this user+device (clearing leftAt/hold if rejoining).
    const safeDeviceKey = this.normalizeDeviceKey(dto.deviceKey);
    const platform = dto.platform ?? 'WEB';

    const participant = await participantRepo.upsert({
      where: {
        sessionId_userId_deviceKey: {
          sessionId: session.id,
          userId: user.sub,
          deviceKey: safeDeviceKey,
        },
      },
      create: {
        sessionId: session.id,
        userId: user.sub,
        deviceKey: safeDeviceKey,
        platform,
        networkProfile: resolvedQuality,
        audioMuted: false,
        videoEnabled: dto.isVideo !== false,
        isOnHold: false,
      },
      update: {
        platform,
        networkProfile: resolvedQuality,
        videoEnabled: dto.isVideo !== false,
        isOnHold: false,
        leftAt: null,
      },
    });

    // Step 4: Sync caller device state and ring either the targeted DM peer or the whole channel for new calls.
    this.chatGateway.emitToUser?.(user.sub, 'circle:call:state', {
      type: 'JOINED',
      sessionId: session.id,
      channelId: session.channelId,
      roomName: session.roomName,
      deviceKey: safeDeviceKey,
    });

    if (isNewSession) {
      const invitePayload = {
        channelId: dto.channelId,
        sessionId: session.id,
        roomName: session.roomName,
        mode: session.mode,
        callerId: user.sub,
        callerName: user.fullName || user.email?.split('@')[0] || 'Campus Peer',
        isVideo: session.isVideo,
      };
      if (dto.targetUserId) {
        this.chatGateway.emitToUser?.(dto.targetUserId, 'call:incoming', invitePayload);
      } else {
        this.chatGateway.emitToChannel?.(dto.channelId, 'call:incoming', invitePayload);
      }
    }

    return {
      session,
      participant,
      adaptivePresets: ADAPTIVE_CALL_PRESETS,
    };
  }

  /**
   * Ensures the user has an active participant row in the channel's call and returns a LiveKit JWT plus WebRTC configuration.
   */
  async issueCallToken(
    user: AuthenticatedUser,
    channelId: string,
    query: CallTokenQueryDto,
  ) {
    // Step 1: Verify channel access and join/create the underlying call session.
    await this.chatService.assertChannelAccess(channelId, user.sub);

    const safeDeviceKey = this.normalizeDeviceKey(query.deviceKey);
    const platform = query.platform ?? 'WEB';
    const networkProfile: CallNetworkProfile = query.networkProfile ?? 'AUTO';

    const { session, participant } = await this.startOrJoinCall(user, {
      channelId,
      isVideo: networkProfile !== 'AUDIO_ONLY',
      qualityMode: networkProfile,
      deviceKey: safeDeviceKey,
      platform,
    });

    // Step 2: Sign a LiveKit token scoped to this session's room and device identity.
    const signed = await this.signLiveKitJwt(
      user,
      session.roomName,
      safeDeviceKey,
      platform,
      networkProfile,
    );

    return {
      token: signed.token,
      identity: signed.identity,
      serverUrl: this.resolveLiveKitServerUrl(),
      roomName: session.roomName,
      session,
      participant,
      networkProfile,
      adaptivePresets: ADAPTIVE_CALL_PRESETS,
      rtcConfig: {
        provider: 'LIVEKIT',
        fallbackProvider: 'AGORA_ADAPTER',
        agoraConfigured: Boolean(process.env.AGORA_APP_ID),
        audioConstraints: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          dtx: true,
          red: true,
        },
        reconnectPolicy: {
          maxRetries: 5,
          autoDowngradeOnPoorQuality: true,
        },
      },
    };
  }

  /**
   * Updates a participant's live media flags (mute, camera, screen share, hold, or quality profile) and broadcasts the change.
   */
  async updateParticipantState(
    userId: string,
    sessionId: string,
    dto: UpdateCallParticipantDto,
  ) {
    const sessionRepo = (this.prisma as any).callSession;
    const participantRepo = (this.prisma as any).callParticipant;

    const session = await sessionRepo.findUnique({ where: { id: sessionId } });
    if (!session || session.status === 'ENDED') {
      throw new NotFoundException('Active call session not found.');
    }
    await this.chatService.assertChannelAccess(session.channelId, userId);

    const safeDeviceKey = this.normalizeDeviceKey(dto.deviceKey);
    const updated = await participantRepo.upsert({
      where: {
        sessionId_userId_deviceKey: {
          sessionId,
          userId,
          deviceKey: safeDeviceKey,
        },
      },
      create: {
        sessionId,
        userId,
        deviceKey: safeDeviceKey,
        networkProfile: dto.networkProfile ?? 'AUTO',
        audioMuted: dto.audioMuted ?? false,
        videoEnabled: dto.videoEnabled ?? true,
        screenSharing: dto.screenSharing ?? false,
        isOnHold: dto.isOnHold ?? false,
      },
      update: {
        ...(dto.networkProfile !== undefined ? { networkProfile: dto.networkProfile } : {}),
        ...(dto.audioMuted !== undefined ? { audioMuted: dto.audioMuted } : {}),
        ...(dto.videoEnabled !== undefined ? { videoEnabled: dto.videoEnabled } : {}),
        ...(dto.screenSharing !== undefined ? { screenSharing: dto.screenSharing } : {}),
        ...(dto.isOnHold !== undefined ? { isOnHold: dto.isOnHold } : {}),
        leftAt: null,
      },
    });

    this.chatGateway.emitToChannel?.(session.channelId, 'circle:call:participant', updated);
    this.chatGateway.emitToUser?.(userId, 'circle:call:participant', updated);

    return updated;
  }

  /**
   * Transfers an ongoing call from one device to another by marking the old device as left and issuing a LiveKit token for the target device.
   */
  async transferCallToDevice(
    user: AuthenticatedUser,
    sessionId: string,
    dto: TransferCallDto,
  ) {
    const sessionRepo = (this.prisma as any).callSession;
    const participantRepo = (this.prisma as any).callParticipant;

    const session = await sessionRepo.findUnique({ where: { id: sessionId } });
    if (!session || session.status === 'ENDED') {
      throw new NotFoundException('Active call session not found.');
    }
    await this.chatService.assertChannelAccess(session.channelId, user.sub);

    // Step 1: Close out the previous device's participant row when a source device key is provided.
    const now = new Date();
    if (dto.fromDeviceKey?.trim()) {
      await participantRepo.updateMany({
        where: {
          sessionId,
          userId: user.sub,
          deviceKey: dto.fromDeviceKey.trim(),
          leftAt: null,
        },
        data: { leftAt: now },
      });
    }

    // Step 2: Register/reactivate the target device participant and mint its new LiveKit JWT.
    const targetKey = this.normalizeDeviceKey(dto.targetDeviceKey);
    const platform = dto.platform ?? 'WEB';

    const targetParticipant = await participantRepo.upsert({
      where: {
        sessionId_userId_deviceKey: {
          sessionId,
          userId: user.sub,
          deviceKey: targetKey,
        },
      },
      create: {
        sessionId,
        userId: user.sub,
        deviceKey: targetKey,
        platform,
        networkProfile: session.qualityMode ?? 'AUTO',
      },
      update: {
        platform,
        leftAt: null,
        isOnHold: false,
      },
    });

    const signed = await this.signLiveKitJwt(
      user,
      session.roomName,
      targetKey,
      platform,
      (targetParticipant.networkProfile as CallNetworkProfile) || 'AUTO',
    );

    this.chatGateway.emitToUser?.(user.sub, 'circle:call:transferred', {
      sessionId,
      channelId: session.channelId,
      fromDeviceKey: dto.fromDeviceKey?.trim() || null,
      targetDeviceKey: targetKey,
    });

    return {
      session,
      participant: targetParticipant,
      token: signed.token,
      identity: signed.identity,
      serverUrl: this.resolveLiveKitServerUrl(),
      adaptivePresets: ADAPTIVE_CALL_PRESETS,
    };
  }

  /**
   * Marks the user's device(s) or all participants as having left a call, and closes the session once nobody remains.
   */
  async leaveCall(userId: string, sessionId: string, dto: LeaveCallDto) {
    const sessionRepo = (this.prisma as any).callSession;
    const participantRepo = (this.prisma as any).callParticipant;

    const session = await sessionRepo.findUnique({ where: { id: sessionId } });
    if (!session) {
      throw new NotFoundException('Call session not found.');
    }
    await this.chatService.assertChannelAccess(session.channelId, userId);

    // Step 1: Stamp `leftAt` on all participants (`endForAll`), one specific device, or all devices of this user.
    const now = new Date();
    if (dto.endForAll) {
      await participantRepo.updateMany({
        where: { sessionId, leftAt: null },
        data: { leftAt: now },
      });
    } else if (dto.deviceKey?.trim()) {
      await participantRepo.updateMany({
        where: {
          sessionId,
          userId,
          deviceKey: dto.deviceKey.trim(),
          leftAt: null,
        },
        data: { leftAt: now },
      });
    } else {
      await participantRepo.updateMany({
        where: { sessionId, userId, leftAt: null },
        data: { leftAt: now },
      });
    }

    // Step 2: End the session and notify the channel when everyone has left or `endForAll` was requested.
    const remainingCount = await participantRepo.count({
      where: { sessionId, leftAt: null },
    });

    let endedSession = false;
    if (dto.endForAll || remainingCount === 0) {
      await sessionRepo.update({
        where: { id: sessionId },
        data: { status: 'ENDED', endedAt: now },
      });
      endedSession = true;
      this.chatGateway.emitToChannel?.(session.channelId, 'call:ended', {
        sessionId,
        channelId: session.channelId,
      });
    }

    this.chatGateway.emitToUser?.(userId, 'circle:call:state', {
      type: endedSession ? 'ENDED' : 'LEFT_DEVICE',
      sessionId,
      channelId: session.channelId,
      remainingParticipants: remainingCount,
    });

    return {
      sessionId,
      endedSession,
      remainingParticipants: remainingCount,
    };
  }

  /**
   * Returns up to 60 recent call logs for the user, enriched with peer profile info, direction, duration, and missed-call detection.
   */
  async listCallHistory(
    userId: string,
    filter: 'all' | 'missed' | 'incoming' | 'outgoing' = 'all',
  ) {
    const sessionRepo = (this.prisma as any).callSession;
    const channelRepo = (this.prisma as any).channel;
    const userRepo = (this.prisma as any).user;
    if (!sessionRepo?.findMany) return [];

    // Find channels this user belongs to so we can also detect missed incoming calls
    const memberChannels = channelRepo?.findMany
      ? await channelRepo.findMany({
          where: {
            OR: [
              { createdById: userId },
              { members: { some: { userId } } },
            ],
          },
          select: {
            id: true,
            name: true,
            isDirect: true,
            members: { select: { userId: true } },
          },
        })
      : [];
    const channelIds = memberChannels.map((c: any) => c.id);
    const channelById = new Map<string, any>(
      memberChannels.map((c: any) => [c.id, c]),
    );

    // Step 1: Load up to 60 recent call sessions initiated by, joined by, or targeting the user's channels.
    const sessions = await sessionRepo.findMany({
      where: {
        OR: [
          { initiatedById: userId },
          { participants: { some: { userId } } },
          ...(channelIds.length > 0 ? [{ channelId: { in: channelIds } }] : []),
        ],
      },
      include: { participants: true },
      orderBy: { startedAt: 'desc' },
      take: 60,
    });

    // Step 2: Batch-load peer profiles for DM callers/recipients to avoid N+1 database queries.
    const userIdsToResolve = new Set<string>();
    for (const s of sessions || []) {
      if (s.initiatedById) userIdsToResolve.add(s.initiatedById);
      const ch = channelById.get(s.channelId);
      if (ch?.isDirect && Array.isArray(ch.members)) {
        for (const m of ch.members) {
          if (m.userId !== userId) userIdsToResolve.add(m.userId);
        }
      }
    }

    const users =
      userIdsToResolve.size > 0 && userRepo?.findMany
        ? await userRepo.findMany({
            where: { id: { in: Array.from(userIdsToResolve) } },
            select: { id: true, fullName: true, username: true, avatarUrl: true },
          })
        : [];
    const userById = new Map<string, any>(users.map((u: any) => [u.id, u]));

    // Step 3: Derive direction, missed-call status, display title, and call duration for each session.
    const items = (sessions || []).map((s: any) => {
      const ch = channelById.get(s.channelId);
      const isDirect = Boolean(ch?.isDirect || s.mode === 'DIRECT_ONE_TO_ONE');
      const participants: any[] = Array.isArray(s.participants) ? s.participants : [];
      const userJoined = participants.some((p) => p.userId === userId);
      const direction: 'OUTGOING' | 'INCOMING' =
        s.initiatedById === userId ? 'OUTGOING' : 'INCOMING';
      const missed = direction === 'INCOMING' && !userJoined && s.status !== 'ACTIVE';

      let title = ch?.name ? `#${ch.name}` : 'Circle Call';
      let peerAvatarUrl: string | null = null;
      let peerUsername: string | null = null;
      let peerUserId: string | null = null;

      if (isDirect) {
        const peerId =
          direction === 'INCOMING'
            ? s.initiatedById
            : (ch?.members || []).find((m: any) => m.userId !== userId)?.userId ||
              participants.find((p) => p.userId !== userId)?.userId;
        const peer = peerId ? userById.get(peerId) : null;
        if (peer) {
          title = peer.fullName || (peer.username ? `@${peer.username}` : 'Campus Peer');
          peerAvatarUrl = peer.avatarUrl || null;
          peerUsername = peer.username || null;
          peerUserId = peer.id;
        }
      }

      const startMs = s.startedAt ? new Date(s.startedAt).getTime() : 0;
      const endMs = s.endedAt ? new Date(s.endedAt).getTime() : 0;
      const durationSec =
        startMs && endMs && endMs > startMs ? Math.round((endMs - startMs) / 1000) : 0;

      return {
        id: s.id,
        channelId: s.channelId,
        roomName: s.roomName,
        title,
        isDirect,
        isVideo: Boolean(s.isVideo),
        mode: s.mode,
        status: s.status,
        direction,
        missed,
        durationSec,
        participantCount: new Set(participants.map((p) => p.userId)).size,
        peerUserId,
        peerUsername,
        peerAvatarUrl,
        startedAt: s.startedAt,
        endedAt: s.endedAt ?? null,
      };
    });

    if (filter === 'missed') return items.filter((i: any) => i.missed);
    if (filter === 'incoming') return items.filter((i: any) => i.direction === 'INCOMING');
    if (filter === 'outgoing') return items.filter((i: any) => i.direction === 'OUTGOING');
    return items;
  }

  /** Generates a readable `NS-XXXXXX` invite code omitting visually ambiguous characters (`I`, `O`, `0`, `1`). */
  private generateCallCode(): string {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let suffix = '';
    for (let i = 0; i < 6; i++) {
      suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    return `NS-${suffix}`;
  }

  /** Lists up to 30 active (non-revoked) shareable call links created by the user. */
  async listCallLinks(userId: string) {
    const repo = (this.prisma as any).callLink;
    if (!repo?.findMany) return [];
    const rows = await repo.findMany({
      where: {
        createdById: userId,
        isRevoked: false,
      },
      orderBy: [{ scheduledFor: 'asc' }, { createdAt: 'desc' }],
      take: 30,
    });
    return (rows || []).map((row: any) => ({
      ...row,
      joinPath: `/chat?callCode=${encodeURIComponent(row.code)}`,
    }));
  }

  /** Creates a shareable call link (valid for 14 days) optionally tied to a specific channel or scheduled start time. */
  async createCallLink(user: AuthenticatedUser, dto: CreateCallLinkDto) {
    const repo = (this.prisma as any).callLink;
    if (!repo?.create) {
      throw new BadRequestException('Call links storage is unavailable.');
    }

    if (dto.channelId) {
      await this.chatService.assertChannelAccess(dto.channelId, user.sub);
    }

    let scheduledDate: Date | null = null;
    if (dto.scheduledFor?.trim()) {
      const parsed = new Date(dto.scheduledFor.trim());
      if (Number.isNaN(parsed.getTime())) {
        throw new BadRequestException('Invalid scheduledFor timestamp.');
      }
      scheduledDate = parsed;
    }

    const code = this.generateCallCode();
    const created = await repo.create({
      data: {
        code,
        channelId: dto.channelId?.trim() || null,
        createdById: user.sub,
        title: dto.title.trim(),
        isVideo: dto.isVideo ?? true,
        scheduledFor: scheduledDate,
        expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
      },
    });

    return {
      ...created,
      joinPath: `/chat?callCode=${encodeURIComponent(created.code)}`,
    };
  }

  /** Looks up a shareable call link by code, rejecting revoked or expired links, and returns creator display info. */
  async resolveCallLink(code: string) {
    const repo = (this.prisma as any).callLink;
    const userRepo = (this.prisma as any).user;
    if (!repo?.findUnique) {
      throw new NotFoundException('Call link not found.');
    }
    const clean = code.trim().toUpperCase();
    const link = await repo.findUnique({ where: { code: clean } });
    if (!link || link.isRevoked) {
      throw new NotFoundException('Call link is invalid or has been revoked.');
    }
    if (link.expiresAt && new Date(link.expiresAt).getTime() < Date.now()) {
      throw new NotFoundException('Call link has expired.');
    }

    const creator =
      link.createdById && userRepo?.findUnique
        ? await userRepo.findUnique({
            where: { id: link.createdById },
            select: { id: true, fullName: true, username: true },
          })
        : null;

    return {
      ...link,
      creatorName: creator?.fullName || (creator?.username ? `@${creator.username}` : 'Campus Peer'),
      joinPath: `/chat?callCode=${encodeURIComponent(link.code)}`,
    };
  }

  /** Soft-revokes a call link after verifying the requesting user is its creator. */
  async revokeCallLink(userId: string, linkId: string) {
    const repo = (this.prisma as any).callLink;
    if (!repo?.findUnique) {
      throw new NotFoundException('Call link not found.');
    }
    const existing = await repo.findUnique({ where: { id: linkId } });
    if (!existing) {
      throw new NotFoundException('Call link not found.');
    }
    if (existing.createdById !== userId) {
      throw new ForbiddenException('You can only revoke your own call links.');
    }
    await repo.update({
      where: { id: linkId },
      data: { isRevoked: true },
    });
    return { revoked: true, id: linkId };
  }
}
