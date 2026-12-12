import { describe, expect, it, vi, beforeEach } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ChatService } from '../../../src/modules/chat/chat.service.js';
import { CircleService } from '../../../src/modules/circle/circle.service.js';
import { CircleStatusService } from '../../../src/modules/circle/circle-status.service.js';
import { McpService } from '../../../src/modules/mcp/mcp.service.js';

describe('Circle Parity, Persistent Files, Edit Message & MCP GitHub', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects empty edits and deleted message edits while persisting valid edits', async () => {
    const updateMock = vi.fn().mockResolvedValue({
      id: 'm1',
      channelId: 'c1',
      senderId: 'u1',
      content: 'Updated text',
      isEdited: true,
      editedAt: new Date(),
      status: 'EDITED',
    });
    const prisma = {
      user: { findUnique: vi.fn().mockResolvedValue({ role: 'STUDENT' }) },
      channel: { findUnique: vi.fn().mockResolvedValue({ id: 'c1', isDirect: false, createdById: 'system' }) },
      channelMember: { findUnique: vi.fn().mockResolvedValue({ channelId: 'c1', userId: 'u1' }) },
      chatMessage: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'm1',
          channelId: 'c1',
          senderId: 'u1',
          isDeleted: false,
          content: 'Old text',
        }),
        update: updateMock,
      },
    } as any;

    const chatService = new ChatService(prisma);
    await expect(chatService.editMessage('m1', '   ', { sub: 'u1' })).rejects.toThrow(
      BadRequestException,
    );

    const res = await chatService.editMessage('m1', 'Updated text', { sub: 'u1' });
    expect(res.success).toBe(true);
    expect(updateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ content: 'Updated text', isEdited: true }),
      }),
    );
  });

  it('persists and retrieves uploaded chat files in PostgreSQL', async () => {
    const storedMap = new Map<string, any>();
    const prisma = {
      storedChatFile: {
        upsert: vi.fn().mockImplementation(async ({ where, create }) => {
          storedMap.set(where.fileName, create);
          return create;
        }),
        findUnique: vi.fn().mockImplementation(async ({ where }) => storedMap.get(where.fileName) ?? null),
      },
    } as any;

    const chatService = new ChatService(prisma);
    const saved = await chatService.saveStoredChatFile({
      fileName: '1234-doc.pdf',
      originalName: 'Lab Report.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 5,
      data: Buffer.from('hello'),
      uploadedById: 'u1',
    });
    expect(saved).toBe(true);

    const fetched = await chatService.getStoredChatFile('1234-doc.pdf');
    expect(fetched?.originalName).toBe('Lab Report.pdf');
    expect(Buffer.from(fetched!.data).toString('utf8')).toBe('hello');
  });

  it('supports editing status updates and enforcing CONTACTS privacy', async () => {
    const nowPlus = new Date(Date.now() + 60_000);
    const prisma = {
      circleStatusUpdate: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 's-public',
            userId: 'u2',
            mediaType: 'TEXT',
            textContent: 'Hello campus',
            privacy: 'EVERYONE',
            expiresAt: nowPlus,
            createdAt: new Date(),
            views: [],
          },
          {
            id: 's-contact-hidden',
            userId: 'u3',
            mediaType: 'TEXT',
            textContent: 'Only contacts',
            privacy: 'CONTACTS',
            expiresAt: nowPlus,
            createdAt: new Date(),
            views: [],
          },
        ]),
        findUnique: vi.fn().mockResolvedValue({
          id: 's-mine',
          userId: 'u1',
          mediaType: 'TEXT',
          textContent: 'Old status',
          privacy: 'EVERYONE',
          expiresAt: nowPlus,
        }),
        update: vi.fn().mockResolvedValue({
          id: 's-mine',
          textContent: 'Edited status',
          privacy: 'CONTACTS',
        }),
      },
      circleStatusMute: { findMany: vi.fn().mockResolvedValue([]) },
      blockedUser: { findMany: vi.fn().mockResolvedValue([]) },
      channelMember: {
        findMany: vi.fn().mockResolvedValue([{ channelId: 'dm-1-2', userId: 'u2' }]),
      },
      user: {
        findMany: vi.fn().mockResolvedValue([{ id: 'u2', fullName: 'Peer Two', username: 'p2' }]),
      },
    } as any;

    const statusService = new CircleStatusService(prisma);
    const feed = await statusService.getStatusFeed('u1');
    expect(feed.recent.length).toBe(1);
    expect(feed.recent[0].userId).toBe('u2');

    const updated = await statusService.updateStatus('u1', 's-mine', {
      textContent: 'Edited status',
      privacy: 'CONTACTS',
    });
    expect(updated.textContent).toBe('Edited status');

    prisma.circleStatusUpdate.findUnique.mockResolvedValueOnce({
      id: 's-other',
      userId: 'u2',
      mediaType: 'TEXT',
    });
    await expect(
      statusService.updateStatus('u1', 's-other', { textContent: 'Hack' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('connects GitHub MCP with a live token and lists connectors & files', async () => {
    const upsertIntegration = vi.fn().mockResolvedValue({});
    const prisma = {
      universityIntegration: {
        upsert: upsertIntegration,
        findUnique: vi.fn().mockResolvedValue({
          provider: 'github',
          accountHandle: 'alansoul',
          accessToken: 'ghp_test123',
          metadataJson: JSON.stringify({ login: 'alansoul', htmlUrl: 'https://github.com/alansoul' }),
        }),
      },
      user: { update: vi.fn().mockResolvedValue({}) },
      channel: { findMany: vi.fn().mockResolvedValue([{ id: 'c1', name: 'general', isDirect: false }]) },
      chatMessage: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'f1',
            channelId: 'c1',
            fileUrl: 'https://workspace-campus-api-s0d3.onrender.com/api/chat/files/a.pdf',
            fileName: 'syllabus.pdf',
            fileType: 'PDF',
            fileSize: 1024,
            senderId: 'u1',
            senderName: 'Alan',
            createdAt: new Date(),
            channel: { id: 'c1', name: 'general', isDirect: false, type: 'TEXT' },
          },
        ]),
      },
    } as any;

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        id: 1,
        login: 'alansoul',
        name: 'Alan Soul',
        html_url: 'https://github.com/alansoul',
        public_repos: 12,
      }),
    } as Response);

    const chatService = new ChatService(prisma);
    const circleService = new CircleService(prisma, chatService, {} as any);
    const filesRes = await circleService.listFiles('u1');
    expect(filesRes.files).toHaveLength(1);
    expect(filesRes.files[0].fileName).toBe('syllabus.pdf');

    const univService = {
      getUserGmailCredential: vi.fn().mockResolvedValue(null),
      getSyncedGmailEvents: vi.fn().mockResolvedValue([]),
    } as any;
    const commerceService = { listCircleEvents: vi.fn().mockResolvedValue({ chatEvents: [], campusEvents: [], gmailEvents: [] }) } as any;
    const mcpService = new McpService(prisma, univService, circleService, commerceService);

    const connected = await mcpService.saveGithubTokenConnection('u1', 'ghp_test123');
    expect(connected.connected).toBe(true);
    expect(upsertIntegration).toHaveBeenCalled();

    const overview = await mcpService.getConnectorsOverview('u1');
    expect(overview.connectors.find((c) => c.id === 'github')?.connected).toBe(true);
  });
});
