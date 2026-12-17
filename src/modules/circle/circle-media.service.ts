/**
 * @file circle-media.service.ts
 * @description Implements GIF search (Tenor, Giphy, and curated fallback), built-in & custom stickers, and interactive channel polls.
 * @architecture Called by `CircleMediaController`; stores custom stickers and poll records via `PrismaService` (`circleSticker`, `chatPoll`, `chatPollVote`, `user`), enforces channel access and formatting via `ChatService`, emits WebSocket updates via `ChatGateway`, and fetches external GIFs from Tenor/Giphy when API keys are configured.
 */

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { ChatGateway } from '../chat/chat.gateway.js';
import { ChatService } from '../chat/chat.service.js';
import type { CreatePollDto, CreateStickerDto } from './dto/circle.dto.js';

/** Normalized GIF result returned to chat composers regardless of upstream provider. */
export interface CircleGifItem {
  id: string;
  title: string;
  url: string;
  previewUrl: string;
  width: number;
  height: number;
  tags: string[];
}

/** Metadata for a pre-bundled emoji/badge sticker included in default Circle packs. */
export interface BuiltinStickerItem {
  id: string;
  packId: string;
  packName: string;
  label: string;
  emoji: string;
  bgColor: string;
  accentColor: string;
}

/** Curated fallback GIF library used when Tenor/Giphy API keys are absent or offline. */
const CURATED_GIF_LIBRARY: CircleGifItem[] = [
  {
    id: 'gif-gg-launch',
    title: 'Rocket Launch Ship It',
    url: 'https://media.giphy.com/media/l0HlHFRbmaZtBRhXG/giphy.gif',
    previewUrl: 'https://media.giphy.com/media/l0HlHFRbmaZtBRhXG/200w.gif',
    width: 480,
    height: 270,
    tags: ['launch', 'ship', 'rocket', 'deploy', 'work', 'excited'],
  },
  {
    id: 'gif-celebrate',
    title: 'Celebration Confetti Applause',
    url: 'https://media.giphy.com/media/26u4cqiYI30juCOGY/giphy.gif',
    previewUrl: 'https://media.giphy.com/media/26u4cqiYI30juCOGY/200w.gif',
    width: 480,
    height: 360,
    tags: ['celebrate', 'party', 'congrats', 'win', 'yay', 'clap'],
  },
  {
    id: 'gif-coding',
    title: 'Fast Coding Hackathon Mode',
    url: 'https://media.giphy.com/media/LmNwrBhejkK9EFP504/giphy.gif',
    previewUrl: 'https://media.giphy.com/media/LmNwrBhejkK9EFP504/200w.gif',
    width: 480,
    height: 270,
    tags: ['code', 'coding', 'cat', 'study', 'hack', 'dev', 'work'],
  },
  {
    id: 'gif-thumbs-up',
    title: 'Thumbs Up Approved',
    url: 'https://media.giphy.com/media/111ebonMs90YLu/giphy.gif',
    previewUrl: 'https://media.giphy.com/media/111ebonMs90YLu/200w.gif',
    width: 480,
    height: 360,
    tags: ['yes', 'ok', 'thumbs', 'good', 'approved', 'nice'],
  },
  {
    id: 'gif-mind-blown',
    title: 'Mind Blown Genius',
    url: 'https://media.giphy.com/media/26ufdipQqU2lhNA4g/giphy.gif',
    previewUrl: 'https://media.giphy.com/media/26ufdipQqU2lhNA4g/200w.gif',
    width: 480,
    height: 360,
    tags: ['wow', 'mind', 'blown', 'smart', 'genius', 'shock'],
  },
  {
    id: 'gif-coffee-study',
    title: 'Morning Coffee Prep',
    url: 'https://media.giphy.com/media/o75ajIFH0QnQC3nCeD/giphy.gif',
    previewUrl: 'https://media.giphy.com/media/o75ajIFH0QnQC3nCeD/200w.gif',
    width: 480,
    height: 360,
    tags: ['yes', 'happy', 'cheer', 'study', 'vibe', 'coffee'],
  },
  {
    id: 'gif-laugh-lol',
    title: 'Laughing Hard LOL',
    url: 'https://media.giphy.com/media/10JhviFuU2gWD6/giphy.gif',
    previewUrl: 'https://media.giphy.com/media/10JhviFuU2gWD6/200w.gif',
    width: 480,
    height: 270,
    tags: ['lol', 'laugh', 'funny', 'haha', 'rofl', 'joke'],
  },
  {
    id: 'gif-high-five',
    title: 'Team High Five',
    url: 'https://media.giphy.com/media/OcZp0maz6ALok/giphy.gif',
    previewUrl: 'https://media.giphy.com/media/OcZp0maz6ALok/200w.gif',
    width: 480,
    height: 320,
    tags: ['team', 'highfive', 'deal', 'friend', 'campus'],
  },
];

/** Default built-in sticker packs bundled directly with Circle. */
const BUILTIN_STICKERS: BuiltinStickerItem[] = [
  { id: 'stk-noted', packId: 'northstar-vibes', packName: 'Northstar Vibes', label: 'NOTED', emoji: '📝', bgColor: '#E7FCEB', accentColor: '#008069' },
  { id: 'stk-ship-it', packId: 'northstar-vibes', packName: 'Northstar Vibes', label: 'SHIP IT!', emoji: '🚀', bgColor: '#EEF2FF', accentColor: '#4F46E5' },
  { id: 'stk-cool-cool', packId: 'northstar-vibes', packName: 'Northstar Vibes', label: 'COOL COOL', emoji: '😎', bgColor: '#ECFEFF', accentColor: '#0891B2' },
  { id: 'stk-on-my-way', packId: 'northstar-vibes', packName: 'Northstar Vibes', label: 'ON MY WAY', emoji: '🏃', bgColor: '#FFF7ED', accentColor: '#EA580C' },
  { id: 'stk-big-brain', packId: 'study-squad', packName: 'Study Squad', label: 'BIG BRAIN', emoji: '🧠', bgColor: '#FDF4FF', accentColor: '#A21CAF' },
  { id: 'stk-lab-ready', packId: 'study-squad', packName: 'Study Squad', label: 'LAB READY', emoji: '🔬', bgColor: '#ECFDF5', accentColor: '#059669' },
  { id: 'stk-coffee-first', packId: 'study-squad', packName: 'Study Squad', label: 'CHAI BREAK', emoji: '☕', bgColor: '#FEF3C7', accentColor: '#B45309' },
  { id: 'stk-gg-well-played', packId: 'study-squad', packName: 'Study Squad', label: 'GG TEAM!', emoji: '🏆', bgColor: '#FEF9C3', accentColor: '#CA8A04' },
];

/**
 * Handles Circle rich media helpers: GIF lookups, sticker packs, and in-chat polls.
 */
@Injectable()
export class CircleMediaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chatService: ChatService,
    private readonly chatGateway: ChatGateway,
  ) {}

  /**
   * Searches for GIFs using Tenor first, Giphy second, and the curated local list as an offline/sandbox fallback.
   */
  async searchGifs(query?: string, limit = 16): Promise<{ items: CircleGifItem[]; source: string }> {
    const q = query?.trim() || '';
    const safeLimit = Math.min(Math.max(limit, 1), 36);

    // Step 1: Query Tenor v2 if an API key is configured (abort after 4s so the picker stays responsive).
    const tenorKey = process.env.TENOR_API_KEY?.trim();
    if (tenorKey) {
      try {
        const endpoint = q
          ? `https://tenor.googleapis.com/v2/search?q=${encodeURIComponent(q)}&key=${encodeURIComponent(tenorKey)}&limit=${safeLimit}&media_filter=gif,tinygif`
          : `https://tenor.googleapis.com/v2/featured?key=${encodeURIComponent(tenorKey)}&limit=${safeLimit}&media_filter=gif,tinygif`;
        const resp = await fetch(endpoint, { signal: AbortSignal.timeout(4000) });
        if (resp.ok) {
          const data = (await resp.json()) as { results?: any[] };
          const mapped: CircleGifItem[] = (data.results || [])
            .map((row: any) => {
              const gif = row.media_formats?.gif;
              const tiny = row.media_formats?.tinygif || gif;
              if (!gif?.url) return null;
              return {
                id: String(row.id || gif.url),
                title: String(row.content_description || 'Animated GIF'),
                url: String(gif.url),
                previewUrl: String(tiny?.url || gif.url),
                width: Number(gif.dims?.[0] || 320),
                height: Number(gif.dims?.[1] || 240),
                tags: [],
              };
            })
            .filter(Boolean) as CircleGifItem[];
          if (mapped.length > 0) {
            return { items: mapped, source: 'tenor' };
          }
        }
      } catch {
        // Fall back to curated offline/sandbox GIF catalog
      }
    }

    // Step 2: Try Giphy if Tenor was unconfigured, failed, or returned no results.
    const giphyKey = process.env.GIPHY_API_KEY?.trim();
    if (giphyKey) {
      try {
        const endpoint = q
          ? `https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(giphyKey)}&q=${encodeURIComponent(q)}&limit=${safeLimit}&rating=pg`
          : `https://api.giphy.com/v1/gifs/trending?api_key=${encodeURIComponent(giphyKey)}&limit=${safeLimit}&rating=pg`;
        const resp = await fetch(endpoint, { signal: AbortSignal.timeout(4000) });
        if (resp.ok) {
          const data = (await resp.json()) as { data?: any[] };
          const mapped: CircleGifItem[] = (data.data || [])
            .map((row: any) => {
              const orig = row.images?.fixed_height || row.images?.original;
              const prev = row.images?.fixed_width_small || orig;
              if (!orig?.url) return null;
              return {
                id: String(row.id || orig.url),
                title: String(row.title || 'GIF'),
                url: String(orig.url),
                previewUrl: String(prev?.url || orig.url),
                width: Number(orig.width || 320),
                height: Number(orig.height || 240),
                tags: [],
              };
            })
            .filter(Boolean) as CircleGifItem[];
          if (mapped.length > 0) {
            return { items: mapped, source: 'giphy' };
          }
        }
      } catch {
        // Fall back to curated offline/sandbox GIF catalog
      }
    }

    // Step 3: Filter the bundled curated GIF catalog when neither external API returned items.
    const lower = q.toLowerCase();
    const filtered = lower
      ? CURATED_GIF_LIBRARY.filter(
          (g) =>
            g.title.toLowerCase().includes(lower) ||
            g.tags.some((t) => t.includes(lower)),
        )
      : CURATED_GIF_LIBRARY;

    return {
      items: (filtered.length > 0 ? filtered : CURATED_GIF_LIBRARY).slice(0, safeLimit),
      source: 'curated',
    };
  }

  /**
   * Ensures custom sticker URLs only use safe uploaded chat paths, HTTPS, localhost dev URLs, or raster image data URIs.
   */
  private validateStickerImageUrl(imageUrl: string): string {
    const trimmed = imageUrl.trim();
    // Why: Reject javascript:/svg/arbitrary URLs to prevent XSS when rendering user-uploaded stickers.
    const allowed =
      /^\/api\/chat\/files\/[A-Za-z0-9._-]+$/i.test(trimmed) ||
      /^https:\/\/[^\s<>"]+$/i.test(trimmed) ||
      /^http:\/\/localhost(:\d+)?\/[^\s<>"]+$/i.test(trimmed) ||
      /^data:image\/(png|webp|jpeg);base64,[A-Za-z0-9+/=]+$/i.test(trimmed);

    if (!allowed) {
      throw new BadRequestException(
        'Sticker image must be an uploaded chat image, HTTPS asset, or PNG/WebP/JPEG data URL.',
      );
    }
    return trimmed;
  }

  /** Returns built-in sticker packs plus custom stickers created by the user or marked public. */
  async listStickers(userId: string) {
    const repo = (this.prisma as any).circleSticker;
    const custom = repo?.findMany
      ? await repo.findMany({
          where: { OR: [{ ownerId: userId }, { isPublic: true }] },
          orderBy: { createdAt: 'desc' },
          take: 60,
        })
      : [];

    return {
      builtinPacks: [
        {
          id: 'northstar-vibes',
          name: 'Northstar Vibes',
          stickers: BUILTIN_STICKERS.filter((s) => s.packId === 'northstar-vibes'),
        },
        {
          id: 'study-squad',
          name: 'Study Squad',
          stickers: BUILTIN_STICKERS.filter((s) => s.packId === 'study-squad'),
        },
      ],
      customStickers: custom,
    };
  }

  /** Validates and saves a private custom sticker owned by the caller. */
  async createSticker(userId: string, dto: CreateStickerDto) {
    const imageUrl = this.validateStickerImageUrl(dto.imageUrl);
    const repo = (this.prisma as any).circleSticker;
    if (!repo?.create) {
      throw new BadRequestException('Sticker storage is unavailable.');
    }

    return repo.create({
      data: {
        ownerId: userId,
        label: dto.label.trim(),
        packName: dto.packName?.trim() || 'My Stickers',
        emoji: dto.emoji?.trim() || null,
        imageUrl,
        isPublic: false,
      },
    });
  }

  /** Deletes a custom sticker after verifying the caller owns it. */
  async deleteSticker(userId: string, stickerId: string) {
    const repo = (this.prisma as any).circleSticker;
    const existing = await repo?.findUnique?.({ where: { id: stickerId } });
    if (!existing) {
      throw new NotFoundException('Sticker not found.');
    }
    if (existing.ownerId !== userId) {
      throw new ForbiddenException('You can only delete your own custom stickers.');
    }
    await repo.delete({ where: { id: stickerId } });
    return { deleted: true, id: stickerId };
  }

  /**
   * Validates poll options, creates a `POLL` chat message + `ChatPoll` options, and broadcasts it to the channel.
   */
  async createPoll(userId: string, channelId: string, dto: CreatePollDto) {
    // Step 1: Trim options, require at least 2 choices (max 8), and verify channel access.
    const question = dto.question.trim();
    const cleanedOptions = dto.options
      .map((o) => o.trim())
      .filter((o) => o.length > 0)
      .slice(0, 8);

    if (!question || cleanedOptions.length < 2) {
      throw new BadRequestException('A poll needs a question and at least 2 non-empty options.');
    }

    await this.chatService.assertChannelAccess(channelId, userId);

    // Step 2: Post the parent POLL message first so the ChatPoll record can bind to `msg.id`.
    const user = (this.prisma as any).user?.findUnique
      ? await (this.prisma as any).user.findUnique({
          where: { id: userId },
          select: { fullName: true, email: true },
        })
      : null;
    const senderName =
      user?.fullName || user?.email?.split('@')[0] || 'Campus Peer';

    const msg = await this.chatService.createMessage({
      channelId,
      senderId: userId,
      senderName,
      content: `📊 Poll: ${question}`,
      messageType: 'POLL',
      metadata: {
        question,
        optionCount: cleanedOptions.length,
        allowMultiple: Boolean(dto.allowMultiple),
      },
    });

    // Step 3: Persist the ChatPoll and its ordered options, then emit the hydrated message to channel subscribers.
    const pollRepo = (this.prisma as any).chatPoll;
    if (!pollRepo?.create) {
      throw new BadRequestException('Poll storage unavailable.');
    }

    const createdPoll = await pollRepo.create({
      data: {
        channelId,
        messageId: msg.id,
        createdById: userId,
        question,
        allowMultiple: Boolean(dto.allowMultiple),
        options: {
          create: cleanedOptions.map((text, idx) => ({
            text: text.slice(0, 120),
            position: idx,
          })),
        },
      },
      include: {
        options: { orderBy: { position: 'asc' } },
        votes: true,
      },
    });

    const hydratedMessage = {
      ...msg,
      messageType: 'POLL',
      poll: this.chatService.formatPollSummary(createdPoll, userId),
    };

    this.chatGateway.emitToChannel?.(channelId, 'newMessage', hydratedMessage);
    return hydratedMessage;
  }

  /**
   * Toggles a user's vote on a poll option (replacing any prior choice on single-select polls) and broadcasts updated counts.
   */
  async votePoll(userId: string, pollId: string, optionId: string) {
    // Step 1: Load the poll, ensure it is still open, and verify the voter has access to its channel.
    const pollRepo = (this.prisma as any).chatPoll;
    const voteRepo = (this.prisma as any).chatPollVote;
    if (!pollRepo?.findUnique || !voteRepo) {
      throw new BadRequestException('Poll voting is unavailable.');
    }

    const poll = await pollRepo.findUnique({
      where: { id: pollId },
      include: { options: true },
    });
    if (!poll) {
      throw new NotFoundException('Poll not found.');
    }
    if (poll.isClosed) {
      throw new BadRequestException('This poll has been closed.');
    }

    await this.chatService.assertChannelAccess(poll.channelId, userId);

    const validOption = (poll.options || []).some((o: { id: string }) => o.id === optionId);
    if (!validOption) {
      throw new BadRequestException('Invalid poll option.');
    }

    // Step 2: Toggle off an existing vote on the same option, or cast a new vote (clearing prior votes if single-choice).
    const existingForOption = await voteRepo.findFirst?.({
      where: { pollId, optionId, userId },
    });

    if (existingForOption) {
      await voteRepo.delete({ where: { id: existingForOption.id } });
    } else {
      if (!poll.allowMultiple && voteRepo.deleteMany) {
        await voteRepo.deleteMany({ where: { pollId, userId } });
      }
      await voteRepo.create({
        data: { pollId, optionId, userId },
      });
    }

    const updatedPoll = await pollRepo.findUnique({
      where: { id: pollId },
      include: {
        options: { orderBy: { position: 'asc' } },
        votes: true,
      },
    });

    // Broadcast channel-safe summary (votedByMe is false in generic broadcast; clients compute self highlight via returning userId + summary)
    const viewerSummary = this.chatService.formatPollSummary(updatedPoll, userId);
    const channelSummary = this.chatService.formatPollSummary(updatedPoll, undefined);

    this.chatGateway.emitToChannel?.(poll.channelId, 'circle:poll:updated', {
      channelId: poll.channelId,
      messageId: poll.messageId,
      poll: channelSummary,
      actorUserId: userId,
    });

    return viewerSummary;
  }

  /** Marks a poll as closed (creator only) and broadcasts the finalized results to the channel. */
  async closePoll(userId: string, pollId: string) {
    const pollRepo = (this.prisma as any).chatPoll;
    const poll = await pollRepo?.findUnique?.({ where: { id: pollId } });
    if (!poll) {
      throw new NotFoundException('Poll not found.');
    }
    if (poll.createdById !== userId) {
      throw new ForbiddenException('Only the poll creator can close this poll.');
    }
    const updated = await pollRepo.update({
      where: { id: pollId },
      data: { isClosed: true },
      include: {
        options: { orderBy: { position: 'asc' } },
        votes: true,
      },
    });

    const summary = this.chatService.formatPollSummary(updated, userId);
    this.chatGateway.emitToChannel?.(poll.channelId, 'circle:poll:updated', {
      channelId: poll.channelId,
      messageId: poll.messageId,
      poll: this.chatService.formatPollSummary(updated, undefined),
      actorUserId: userId,
    });
    return summary;
  }
}
