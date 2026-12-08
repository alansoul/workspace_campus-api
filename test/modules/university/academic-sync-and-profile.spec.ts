import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AcademicSyncProfileService } from '../../../src/modules/university/services/academic-sync-profile.service.js';
import { ChatService } from '../../../src/modules/chat/chat.service.js';

describe('AcademicSyncProfileService & Identity Privacy', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('enforces institutional university domain matching on Gmail & Drive connect', async () => {
    const prismaMock: any = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          email: 'alan21@iiitnr.edu.in',
          universityId: 'iiitnr',
        }),
      },
      universityDomain: {
        findMany: vi.fn().mockResolvedValue([{ domain: 'iiitnr.edu.in' }]),
      },
      universityIntegration: {
        upsert: vi.fn().mockResolvedValue({ id: 'int-1', provider: 'google_drive' }),
      },
    };

    const service = new AcademicSyncProfileService(prismaMock);

    // Rejects personal Gmail address when university domain is iiitnr.edu.in
    await expect(
      service.assertInstitutionalDomainMatch('u1', 'alan.personal@gmail.com', 'iiitnr'),
    ).rejects.toThrow(ForbiddenException);

    // Rejects other university domain
    await expect(
      service.saveDriveCredentials('u1', {
        email: 'student@othercollege.edu.in',
        accessToken: 'tok-1',
        universityId: 'iiitnr',
      }),
    ).rejects.toThrow(ForbiddenException);

    // Accepts matching institutional domain + subdomains
    const ok = await service.assertInstitutionalDomainMatch(
      'u1',
      'alan21@iiitnr.edu.in',
      'iiitnr',
    );
    expect(ok.verified).toBe(true);
    expect(ok.connectedDomain).toBe('iiitnr.edu.in');

    const saved = await service.saveDriveCredentials('u1', {
      email: 'alan21@student.iiitnr.edu.in',
      accessToken: 'tok-2',
      universityId: 'iiitnr',
    });
    expect(saved.id).toBe('int-1');
  });

  it('syncs 30-day Gmail inbox with full payload, downloads PDFs to StoredChatFile, and persists Exam/Notice/Event', async () => {
    const prismaMock: any = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          email: 'alan@iiitnr.edu.in',
          universityId: 'iiitnr',
        }),
      },
      universityDomain: {
        findMany: vi.fn().mockResolvedValue([{ domain: 'iiitnr.edu.in' }]),
      },
      storedChatFile: { upsert: vi.fn().mockResolvedValue({ fileName: 'test.pdf' }) },
      exam: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'ex-1' }),
      },
      practical: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() },
      assignment: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() },
      campusEvent: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() },
      notice: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: 'not-1' }),
      },
      syncedExternalEvent: { upsert: vi.fn() },
    };

    const samplePdfBytes = Buffer.from('%PDF-1.4\n%MockDatesheet\n', 'utf8').toString('base64url');
    const sampleBody = Buffer.from(
      'End-Sem Examination schedule announced for 2026-12-20 in Auditorium Room 101 at 09:30 AM.',
      'utf8',
    ).toString('base64url');

    global.fetch = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes('/messages?maxResults=')) {
        return new Response(JSON.stringify({ messages: [{ id: 'msg100' }] }), { status: 200 });
      }
      if (s.includes('/messages/msg100?format=full')) {
        return new Response(
          JSON.stringify({
            id: 'msg100',
            internalDate: String(Date.now()),
            labelIds: ['UNREAD'],
            snippet: 'End-Sem Exam Datesheet attached',
            payload: {
              headers: [
                { name: 'Subject', value: 'End-Sem Examination Datesheet CSE' },
                { name: 'From', value: 'Exam Cell <exam@iiitnr.edu.in>' },
              ],
              parts: [
                { mimeType: 'text/plain', body: { data: sampleBody } },
                {
                  mimeType: 'application/pdf',
                  filename: 'Datesheet_Dec2026.pdf',
                  body: { attachmentId: 'att-1', size: 1024 },
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
      if (s.includes('/attachments/att-1')) {
        return new Response(JSON.stringify({ data: samplePdfBytes }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }) as any;

    const service = new AcademicSyncProfileService(prismaMock);
    const result = await service.processGmailMessages30Days({
      userId: 'u1',
      universityId: 'iiitnr',
      accessToken: 'acc-1',
      connectedEmail: 'alan@iiitnr.edu.in',
    });

    expect(result.success).toBe(true);
    expect(result.pdfDownloadedCount).toBe(1);
    expect(result.createdCounts?.exams).toBe(1);
    expect(result.createdCounts?.notices).toBe(1);
    expect(prismaMock.storedChatFile.upsert).toHaveBeenCalledTimes(1);
    expect(prismaMock.exam.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          attachmentName: 'Datesheet_Dec2026.pdf',
          dateStr: '2026-12-20',
          source: 'gmail',
        }),
      }),
    );
  });

  it('filters WhatsApp exports to user-selected Group Chats only and ignores personal chats', async () => {
    const prismaMock: any = {
      exam: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: 'e1' }) },
      assignment: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() },
      campusEvent: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: 'ev1' }) },
      notice: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: 'n1' }) },
    };

    const rawText = [
      '=== Group: CSE Sem 1 Official ===',
      '08/12/2026, 09:15 - CR Rohan: Quiz exam on Linear Algebra tomorrow at 10:00 AM in Room 138',
      '08/12/2026, 11:00 - IEEE Club: AI Workshop event in Auditorium on 2026-12-18',
      '=== Group: Hostel Notice Board ===',
      '08/12/2026, 14:00 - Warden: Notice regarding hostel maintenance tomorrow',
      '=== Chat: Mom Personal ===',
      '08/12/2026, 18:00 - Mom: Dinner ready notice at home',
    ].join('\n');

    const service = new AcademicSyncProfileService(prismaMock);

    const preview = await service.parseAndSyncWhatsApp('u1', 'iiitnr', {
      rawText,
      previewOnly: true,
    });
    expect(preview.personalChatsExcluded).toBe(1);
    expect((preview as any).groups).toHaveLength(2);

    const synced = await service.parseAndSyncWhatsApp('u1', 'iiitnr', {
      rawText,
      selectedGroups: ['CSE Sem 1 Official'],
      previewOnly: false,
    });
    expect(synced.groupsProcessed).toEqual(['CSE Sem 1 Official']);
    expect(synced.examsCreated).toBe(1);
    expect(synced.eventsCreated).toBe(1);
    expect(synced.noticesCreated).toBe(2);
  });

  it('scrubs private ID documents & enrollment numbers in getPublicStudentProfile and blocks non-owner access in ChatService', async () => {
    const prismaMock: any = {
      studentProfile: {
        findUnique: vi.fn().mockResolvedValue({
          userId: 'stu-1',
          fullName: 'Alan Soul',
          branch: 'CSE',
          semester: 3,
          enrollmentNumber: '21CSE1042',
          idCardFrontUrl: '/api/chat/files/idcard-front-stu1.png',
          idCardBackUrl: '/api/chat/files/idcard-back-stu1.png',
          ocrExtractedJson: { enrollmentNumber: '21CSE1042' },
          verificationStatus: 'APPROVED',
          profileVisibility: 'PUBLIC',
          allowPublicPreview: true,
          showContactDetails: false,
          showAddress: false,
          showAcademicDetails: true,
          showCgpa: false,
          allowResumeDownload: true,
          phone: '+91-9999999999',
          cgpa: 9.2,
          resumeUrl: '/api/chat/files/resume-stu1.pdf',
          user: {
            id: 'stu-1',
            universityId: 'iiitnr',
            university: { name: 'IIIT Naya Raipur', shortCode: 'IIITNR' },
          },
        }),
        findFirst: vi.fn().mockResolvedValue({ userId: 'stu-1' }),
      },
      user: {
        findUnique: vi.fn().mockResolvedValue({ role: 'STUDENT' }),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      circleStatusUpdate: { findFirst: vi.fn().mockResolvedValue(null) },
      chatMessage: { findFirst: vi.fn().mockResolvedValue(null) },
    };

    const service = new AcademicSyncProfileService(prismaMock);
    const publicProfile = await service.getPublicStudentProfile(
      'stu-1',
      'viewer-2',
      'iiitnr',
      'STUDENT',
    );

    expect(publicProfile.verifiedStudentBadge).toBe(true);
    expect((publicProfile as any).idCardFrontUrl).toBeUndefined();
    expect((publicProfile as any).idCardBackUrl).toBeUndefined();
    expect((publicProfile as any).ocrExtractedJson).toBeUndefined();
    expect((publicProfile as any).enrollmentNumber).toBeUndefined();
    expect((publicProfile as any).phone).toBeUndefined();
    expect((publicProfile as any).cgpa).toBeUndefined();
    expect(publicProfile.resumeUrl).toBe('/api/chat/files/resume-stu1.pdf');

    const chatService = new ChatService(prismaMock, {} as any, {} as any);
    await expect(
      chatService.assertFileAccess('idcard-front-stu1.png', 'viewer-2'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      chatService.assertFileAccess('idcard-front-stu1.png', 'stu-1'),
    ).resolves.toBeUndefined();

    // Non-PDF resume upload rejected
    await expect(
      service.uploadUniversityAsset('stu-1', {
        kind: 'student_resume',
        fileName: 'resume.exe',
        mimeType: 'application/octet-stream',
        base64Data: Buffer.from('bad').toString('base64'),
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
