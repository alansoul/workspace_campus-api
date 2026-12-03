import { describe, it, expect, vi } from 'vitest';
import { ForbiddenException, NotFoundException, BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ChatGateway, isAllowedSocketOrigin } from '../../../src/modules/chat/chat.gateway.js';
import { AuthController } from '../../../src/modules/iam/controllers/auth.controller.js';
import { ChatService } from '../../../src/modules/chat/chat.service.js';
import { ChatController } from '../../../src/modules/chat/chat.controller.js';
import { UniversityService } from '../../../src/modules/university/services/university.service.js';

describe('Security Hardening Verification', () => {
  it('ChatGateway disconnects unauthenticated sockets and blocks spoofed delete_message/sendMessage', async () => {
    const jwtService = new JwtService({ secret: 'test-secret' });
    const chatServiceMock = {
      assertChannelAccess: vi.fn().mockResolvedValue(undefined),
      createMessage: vi.fn(),
      deleteMessage: vi.fn(),
    };

    const gateway = new ChatGateway(jwtService, chatServiceMock as any);
    (gateway as any).server = { emit: vi.fn(), to: vi.fn(() => ({ emit: vi.fn() })) };

    const unauthSocket: any = {
      id: 'sock-1',
      handshake: { headers: {}, auth: {} },
      data: {},
      disconnect: vi.fn(),
      emit: vi.fn(),
      join: vi.fn(),
    };

    await gateway.handleConnection(unauthSocket);
    expect(unauthSocket.disconnect).toHaveBeenCalledWith(true);

    // Spoofed user:register without handshake JWT is rejected
    const regResult = gateway.handleExplicitRegister(unauthSocket);
    expect(regResult).toEqual({ error: 'Unauthorized' });

    // sendMessage without authenticated client.data.user never calls createMessage
    await gateway.handleMessage(unauthSocket, {
      channelId: 'chan-1',
      content: 'spoofed',
    });
    expect(unauthSocket.emit).toHaveBeenCalledWith('error', {
      message: 'Authentication required to post messages.',
    });
    expect(chatServiceMock.createMessage).not.toHaveBeenCalled();

    // delete_message without verified client.data.user returns Unauthorized
    const delResult = await gateway.handleDeleteMessage(unauthSocket, {
      messageId: 'msg-1',
      channelId: 'chan-1',
      mode: 'HARD',
    });
    expect(delResult).toEqual({
      error: 'Unauthorized: Authenticated session required.',
    });
    expect(chatServiceMock.deleteMessage).not.toHaveBeenCalled();
  });

  it('ChatService.deleteMessage ignores client-claimed ADMIN role when DB says STUDENT', async () => {
    const prismaMock = {
      chatMessage: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'msg-1',
          senderId: 'other-user',
          channelId: 'chan-1',
        }),
        delete: vi.fn(),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue({
          role: 'STUDENT',
          email: 'student@iiitnr.edu.in',
          status: 'ACTIVE',
        }),
      },
    };

    const service = new ChatService(prismaMock as any);
    await expect(
      service.deleteMessage(
        'msg-1',
        { sub: 'attacker-id', role: 'ADMIN', email: 'student@iiitnr.edu.in' },
        'HARD',
      ),
    ).rejects.toThrow(BadRequestException);
    expect(prismaMock.chatMessage.delete).not.toHaveBeenCalled();
  });

  it('ChatService.assertChannelAccess blocks non-members from private DMs', async () => {
    const prismaMock = {
      channel: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'dm-1',
          isDirect: true,
          createdById: 'user-a',
          members: [],
        }),
      },
    };
    const service = new ChatService(prismaMock as any);

    await expect(service.assertChannelAccess('dm-1', 'intruder')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('ChatController.getFile rejects directory traversal filenames', () => {
    const controller = new ChatController({} as any);
    const statusMock = vi.fn().mockReturnValue({ send: vi.fn() });
    const res: any = { status: statusMock };

    controller.getFile('../.env', res);
    expect(statusMock).toHaveBeenCalledWith(400);
  });

  it('ChatService.editMessage rejects non-owner even with client-forged ADMIN role', async () => {
    const prismaMock = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          role: 'STUDENT',
          email: 'student@campus.edu',
          status: 'ACTIVE',
        }),
      },
      chatMessage: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'msg-edit-1',
          channelId: 'chan-1',
          senderId: 'author-1',
          content: 'Original message',
        }),
        update: vi.fn(),
      },
    };
    const service = new ChatService(prismaMock as any);

    await expect(
      service.editMessage('msg-edit-1', 'Tampered content', {
        id: 'attacker-1',
        sub: 'attacker-1',
        role: 'ADMIN',
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(prismaMock.chatMessage.update).not.toHaveBeenCalled();
  });

  it('ChatController.getFile blocks non-member file download via ChatService ACL', async () => {
    const prismaMock = {
      chatMessage: {
        findFirst: vi.fn().mockResolvedValue({
          channelId: 'private-dm-1',
          senderId: 'owner-1',
        }),
      },
      channel: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'private-dm-1',
          isDirect: true,
          createdById: 'owner-1',
          members: [],
        }),
      },
    };
    const service = new ChatService(prismaMock as any);
    const controller = new ChatController(service);
    const statusMock = vi.fn().mockReturnValue({ send: vi.fn() });
    const res: any = { status: statusMock, setHeader: vi.fn(), sendFile: vi.fn() };

    await expect(
      controller.getFile('secret-brief.pdf', res, {
        sub: 'intruder-1',
        email: 'intruder@campus.edu',
        role: 'STUDENT',
        universityId: null,
        fullName: 'Intruder',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('UniversityService enforces strict tenant isolation on timetable, exams, and practicals', async () => {
    const prismaMock = {
      timetable: { findFirst: vi.fn().mockResolvedValue(null) },
      exam: { findMany: vi.fn().mockResolvedValue([]) },
      practical: {
        findMany: vi.fn().mockResolvedValue([]),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };

    const service = new UniversityService(
      prismaMock as any,
      {} as any,
      {} as any,
      {} as any,
    );

    await service.getTimetable('CSE', 3, 'uni-abc');
    expect(prismaMock.timetable.findFirst).toHaveBeenCalledTimes(1);
    expect(prismaMock.timetable.findFirst).toHaveBeenCalledWith({
      where: { branch: 'CSE', semester: 3, universityId: 'uni-abc' },
      orderBy: { updatedAt: 'desc' },
    });

    await service.getExams('uni-abc');
    expect(prismaMock.exam.findMany).toHaveBeenCalledWith({
      where: { universityId: 'uni-abc' },
      orderBy: { createdAt: 'desc' },
    });

    await service.getPracticals('uni-abc');
    expect(prismaMock.practical.findMany).toHaveBeenCalledWith({
      where: { universityId: 'uni-abc' },
      orderBy: { createdAt: 'desc' },
    });

    await expect(
      service.togglePracticalComplete('prac-99', true, 'uni-abc'),
    ).rejects.toThrow(NotFoundException);
    expect(prismaMock.practical.updateMany).toHaveBeenCalledWith({
      where: { id: 'prac-99', universityId: 'uni-abc' },
      data: { completed: true },
    });
  });

  it('isAllowedSocketOrigin allows native clients, localhost ports, and Vercel preview origins', () => {
    const check = (origin: string | undefined) => {
      let allowed = false;
      isAllowedSocketOrigin(origin, (err, res) => {
        allowed = !err && res === true;
      });
      return allowed;
    };

    expect(check(undefined)).toBe(true);
    expect(check('http://localhost:3000')).toBe(true);
    expect(check('http://127.0.0.1:4173')).toBe(true);
    expect(check('https://workspace-campus-web.vercel.app')).toBe(true);
    expect(check('https://workspace-campus-web-git-main.vercel.app')).toBe(true);
    expect(check('https://evil.example.com')).toBe(false);
  });

  it('AuthController.getWebSocketToken mints a scoped Socket.IO JWT for cookie-authenticated sessions', async () => {
    const jwtService = new JwtService({ secret: 'test-ws-secret' });
    const controller = new AuthController({} as any, {} as any, jwtService);

    const issued = await controller.getWebSocketToken({
      sub: 'user-42',
      email: 'alice@iiitnr.edu.in',
      role: 'STUDENT',
      universityId: 'uni-1',
      fullName: 'Alice',
      sid: 'sess-9',
    });

    expect(issued.expiresInSeconds).toBe(7200);
    const decoded = await jwtService.verifyAsync(issued.token);
    expect(decoded).toMatchObject({
      sub: 'user-42',
      email: 'alice@iiitnr.edu.in',
      universityId: 'uni-1',
      sid: 'sess-9',
    });
  });
});
