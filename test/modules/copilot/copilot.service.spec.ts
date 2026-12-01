import { describe, it, expect, vi, afterEach } from 'vitest';
import { CopilotService } from '../../../src/modules/copilot/services/copilot.service.js';

describe('CopilotService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function createPrismaMock() {
    return {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'u-1',
          fullName: 'Alan Dev',
          email: 'alan@iiitnr.edu.in',
          role: 'STUDENT',
          universityId: 'uni-1',
          branch: 'CSE',
          semester: 4,
          section: 'A',
          rollNumber: '231010001',
          cgpa: 9.2,
          skills: ['TypeScript', 'Flutter'],
          batch: 2027,
          university: { name: 'IIIT Naya Raipur' },
        }),
      },
      attendanceRecord: {
        findMany: vi.fn().mockResolvedValue([
          {
            subject: 'Computer Architecture',
            totalClasses: 20,
            attended: 13,
            missed: 7,
            attendancePct: 65,
            isWarning: true,
            statusText: 'Low',
          },
        ]),
      },
      timetable: {
        findFirst: vi.fn().mockResolvedValue({
          roomNo: '138',
          schedule: { Tuesday: ['09:30 COA'] },
        }),
      },
      assignment: {
        findMany: vi.fn().mockResolvedValue([
          { title: 'C Programming Pointer Task', subject: 'C Programming', status: 'PENDING', priority: 'HIGH', dueDate: '2026-12-10' },
        ]),
      },
      exam: {
        findMany: vi.fn().mockResolvedValue([
          { title: 'End-Sem Theory', subject: 'DBMS', type: 'ENDSEM', dateStr: '2026-12-15', timeStr: '10:00', room: '204' },
        ]),
      },
      notice: {
        findMany: vi.fn().mockResolvedValue([
          { title: 'Final Datesheet Released', category: 'EXAM', summary: 'Theory exams Dec 1', isImportant: true, dateStr: '2026-12-01' },
        ]),
      },
      studentTask: {
        findMany: vi.fn().mockResolvedValue([
          { title: 'Submit OS Lab Record', category: 'Lab', priority: 'HIGH', dueDate: 'Tomorrow' },
        ]),
      },
      gig: {
        findMany: vi.fn().mockResolvedValue([
          { title: 'Build Campus Event PWA', category: 'Web', budget: 3500, description: 'Next.js UI' },
        ]),
      },
      note: {
        findMany: vi.fn().mockResolvedValue([
          { title: 'Pointers & Memory Layout PDF', subject: 'C Programming' },
        ]),
      },
    };
  }

  it('dynamically generates starter questions from live student telemetry without hardcoded lists', async () => {
    const service = new CopilotService(createPrismaMock() as any);
    const res = await service.getDynamicSuggestions('u-1', { seed: '0' });

    expect(res.suggestions).toHaveLength(4);
    expect(res.source).toBe('live-telemetry');
    const combinedText = res.suggestions.map((s) => s.text).join(' ');
    expect(combinedText).toContain('Computer Architecture');
    expect(combinedText).toContain('Room 138');
  });

  it('skips irrelevant academic DB citations on casual greetings and extracts dynamic follow-ups', async () => {
    const originalGemini = process.env.GEMINI_API_KEY;
    const originalGroq = process.env.GROQ_API_KEY;
    process.env.GEMINI_API_KEY = 'test-gemini-key';
    delete process.env.GROQ_API_KEY;

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: '## Hey Alan!\nGlad to help you today.\n\n<<<FOLLOWUPS>>>["Plan today’s study schedule","Check Computer Architecture attendance","Review my C Programming notes"]',
                },
              ],
            },
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const service = new CopilotService(createPrismaMock() as any);
      const reply = await service.processCopilotQuery('u-1', {
        message: 'hello',
        options: { citations: true, writingStyle: 'concise', model: 'gemini-2.5-flash' },
      });

      expect(reply.content).toContain('## Hey Alan!');
      expect(reply.content).not.toContain('<<<FOLLOWUPS>>>');
      expect(reply.citations).toEqual([]);
      expect(reply.suggestedFollowUps).toEqual([
        'Plan today’s study schedule',
        'Check Computer Architecture attendance',
        'Review my C Programming notes',
      ]);
      expect(reply.activeModel).toBe('gemini-2.5-flash');
    } finally {
      process.env.GEMINI_API_KEY = originalGemini;
      if (originalGroq !== undefined) process.env.GROQ_API_KEY = originalGroq;
    }
  });

  it('passes multimodal image/pdf inlineData parts and cites uploaded files accurately', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: 'This diagram illustrates a pointer pointing to heap memory.',
                },
              ],
            },
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const service = new CopilotService(createPrismaMock() as any);
    const reply = await service.processCopilotQuery('u-1', {
      prompt: 'Explain what is in this uploaded diagram',
      options: {
        provider: 'gemini',
        userApiKey: 'user-gemini-test',
        includeCitations: true,
        attachments: [
          {
            name: 'pointer-diagram.png',
            mimeType: 'image/png',
            kind: 'image',
            size: 4096,
            dataUrlOrBase64: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk',
          },
        ],
      },
    });

    expect(reply.citations).toContain('Uploaded File: pointer-diagram.png');
    expect(reply.citationDetails?.[0]?.sourceType).toBe('attachment');
    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(String(init.body));
    const userTurnParts = body.contents[body.contents.length - 1].parts;
    expect(userTurnParts.some((p: any) => p.inlineData?.mimeType === 'image/png')).toBe(true);
  });
});
