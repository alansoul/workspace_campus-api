import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../prisma.service.js';
import { QueryCopilotDto, CopilotResponseDto, AgentStepResult } from '../dto/copilot.dto.js';

interface DailyQuotaTracker {
  count: number;
  resetDate: string;
}

@Injectable()
export class CopilotService {
  private readonly logger = new Logger(CopilotService.name);
  private readonly defaultDailyQuota = 20; // 20 free queries per student per day on default campus key
  private readonly quotaCache = new Map<string, DailyQuotaTracker>();

  constructor(private readonly prisma: PrismaService) {}

  async processCopilotQuery(
    userId: string,
    dto: QueryCopilotDto
  ): Promise<CopilotResponseDto> {
    const userPrompt = dto.message.trim();
    const provider = dto.options?.provider || 'system';
    const userApiKey = dto.options?.userApiKey?.trim();
    const citationsEnabled = dto.options?.citations ?? true;
    const writingStyle = dto.options?.writingStyle?.trim() || 'balanced';
    const personality = dto.options?.personality?.trim() || 'playful';
    const companionName =
      dto.options?.persona === 'mochi' ? 'Mochi AI Copilot' : 'Atlas AI Copilot';
    const attachedContext = dto.options?.attachedContext?.trim();

    const steps: AgentStepResult[] = [];
    const citations: string[] = [];

    // 1. Enforce Daily Usage Quota when using the shared system key
    if (!userApiKey && provider === 'system') {
      const today = new Date().toISOString().split('T')[0];
      const tracker = this.quotaCache.get(userId) || { count: 0, resetDate: today };

      if (tracker.resetDate !== today) {
        tracker.count = 0;
        tracker.resetDate = today;
      }

      if (tracker.count >= this.defaultDailyQuota) {
        return {
          content: `⚠️ **Campus Daily Quota Reached (${this.defaultDailyQuota}/${this.defaultDailyQuota} queries used today)**\n\nTo ensure fair access to campus compute resources, the default free model quota has ended for today.\n\n* **Option 1 (BYOK - Free):** Open the model switcher in the header and paste your free **Groq**, **Hugging Face**, **OpenAI**, or **Google Gemini** API key.\n* **Option 2 (Local / Offline):** Select Local AI to run directly without external servers.`,
          agentSteps: [
            {
              agentName: 'Quota Guardian',
              action: 'Checked daily usage allocation',
              status: 'completed',
              resultSnippet: 'Daily limit reached',
            },
          ],
          citations: [],
          suggestedFollowUps: ['Add my own free API key', 'Switch to Local model'],
          quotaExceeded: true,
          quotaRemaining: 0,
        };
      }

      tracker.count++;
      this.quotaCache.set(userId, tracker);
    }

    
  
  // 2. Fetch authenticated user and institution
  const user = await this.prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      fullName: true,
      email: true,
      role: true,
      universityId: true,
      branch: true,
      semester: true,
      section: true,
      rollNumber: true,
      cgpa: true,
      skills: true,
      batch: true,
      university: {
        select: {
          name: true,
        },
      },
    },
  });

  if (!user) {
    throw new Error('Authenticated user not found.');
  }

  // 3. Classify query domain
  const domain = this.classifyDomain(userPrompt);

  steps.push({
    agentName: 'Triage Router',
    action: `Identified user intent: ${domain}`,
    status: 'completed',
    resultSnippet: domain,
  });

  // 4. Retrieve actual attendance, schedule, coursework, notices & freelance context
  let dbContext = [
    `Name: ${user.fullName}`,
    `Email: ${user.email}`,
    `Role: ${user.role}`,
    `Institution: ${user.university?.name || 'Not assigned'}`,
    `Branch: ${user.branch || 'Not specified'}`,
    `Semester: ${user.semester ?? 'Not specified'}`,
    `Section: ${user.section || 'Not specified'}`,
    `Roll Number: ${user.rollNumber || 'Not specified'}`,
    `CGPA: ${user.cgpa ?? 'Not specified'}`,
    `Skills: ${user.skills?.length ? user.skills.join(', ') : 'Not specified'}`,
    `Batch: ${user.batch ?? 'Not specified'}`,
  ].join('\n');

  if (attachedContext) {
    dbContext += `\n\nStudent Attached Context:\n${attachedContext.slice(0, 2000)}`;
    if (citationsEnabled) {
      citations.push('User-Attached Workspace Context');
    }
  }

  if (user.universityId) {
    const [attRes, ttRes, asgRes, examRes, noticeRes, taskRes, gigRes] =
      await Promise.allSettled([
        this.prisma.attendanceRecord.findMany({
          where: {
            studentId: user.id,
            universityId: user.universityId,
          },
          orderBy: { updatedAt: 'desc' },
          select: {
            subject: true,
            totalClasses: true,
            attended: true,
            missed: true,
            attendancePct: true,
            isWarning: true,
            statusText: true,
          },
        }),
        this.prisma.timetable.findFirst({
          where: {
            universityId: user.universityId,
            branch: user.branch || 'CSE',
            semester: user.semester || 1,
          },
          select: { roomNo: true, schedule: true },
        }),
        this.prisma.assignment.findMany({
          where: { universityId: user.universityId },
          take: 8,
          orderBy: { updatedAt: 'desc' },
          select: { title: true, subject: true, status: true, priority: true, dueDate: true },
        }),
        this.prisma.exam.findMany({
          where: { universityId: user.universityId },
          take: 6,
          orderBy: { createdAt: 'desc' },
          select: { title: true, subject: true, type: true, dateStr: true, timeStr: true, room: true },
        }),
        this.prisma.notice.findMany({
          where: { universityId: user.universityId },
          take: 6,
          orderBy: { createdAt: 'desc' },
          select: { title: true, category: true, summary: true, isImportant: true, dateStr: true },
        }),
        this.prisma.studentTask.findMany({
          where: { userId: user.id, isCompleted: false },
          take: 8,
          orderBy: { updatedAt: 'desc' },
          select: { title: true, category: true, priority: true, dueDate: true },
        }),
        domain === 'FREELANCE'
          ? this.prisma.gig.findMany({
              where: { universityId: user.universityId, status: 'OPEN' },
              take: 6,
              orderBy: { createdAt: 'desc' },
              select: { title: true, category: true, budget: true, description: true },
            })
          : Promise.resolve([]),
      ]);

    const attendanceRecords =
      attRes.status === 'fulfilled' ? attRes.value : [];
    if (attendanceRecords.length > 0) {
      const totalClasses = attendanceRecords.reduce((sum, r) => sum + r.totalClasses, 0);
      const totalAttended = attendanceRecords.reduce((sum, r) => sum + r.attended, 0);
      const overallAttendance =
        totalClasses > 0 ? Math.round((totalAttended / totalClasses) * 100) : null;

      dbContext += `\n\nVerified Attendance Records:\n${JSON.stringify(
        { subjects: attendanceRecords, overallAttendance, totalClasses, totalAttended, threshold: 75 },
        null,
        2,
      )}`;
      if (citationsEnabled) citations.push('Verified Student Attendance Records');
    } else if (domain === 'ACADEMICS') {
      dbContext += '\n\nNo attendance records are currently available for this student.';
    }

    if (ttRes.status === 'fulfilled' && ttRes.value) {
      dbContext += `\n\nTimetable (${user.branch || 'CSE'} Sem ${user.semester || 1}, Room ${ttRes.value.roomNo || 'TBA'}):\n${JSON.stringify(ttRes.value.schedule)}`;
      if (citationsEnabled) citations.push('Institutional Master Timetable');
    }

    if (asgRes.status === 'fulfilled' && asgRes.value.length > 0) {
      dbContext += `\n\nActive Assignments:\n${JSON.stringify(asgRes.value)}`;
      if (citationsEnabled) citations.push('Course Assignments Registry');
    }

    if (examRes.status === 'fulfilled' && examRes.value.length > 0) {
      dbContext += `\n\nScheduled Exams:\n${JSON.stringify(examRes.value)}`;
      if (citationsEnabled) citations.push('Examination Schedule');
    }

    if (noticeRes.status === 'fulfilled' && noticeRes.value.length > 0) {
      dbContext += `\n\nLatest Campus Notices:\n${JSON.stringify(noticeRes.value)}`;
      if (citationsEnabled) citations.push('Official Campus Notices');
    }

    if (taskRes.status === 'fulfilled' && taskRes.value.length > 0) {
      dbContext += `\n\nPending Personal Tasks:\n${JSON.stringify(taskRes.value)}`;
    }

    if (gigRes.status === 'fulfilled' && gigRes.value.length > 0) {
      dbContext += `\n\nOpen Freelance Escrow Gigs:\n${JSON.stringify(gigRes.value)}`;
      if (citationsEnabled) citations.push('Campus Freelance Escrow Board');
    }
  }

  steps.push({
    agentName: 'Context Aggregator',
    action: 'Retrieved authenticated profile and relevant academic records',
    status: 'completed',
    resultSnippet: 'Database context compiled',
  });

  const systemPrompt = `
You are ${companionName}, Northstar Campus's intelligent university assistant (personality: ${personality}, writing style: ${writingStyle}).

Provide accurate, concise and helpful answers.

Rules:
- Use verified database records for personal academic questions.
- Never invent attendance, subjects, classes or institutional information.
- Calculate attendance using actual attended and total class counts.
- The attendance eligibility threshold supplied in context is 75%.
- If records are unavailable, clearly explain that.
- Never confuse general academic guidance with verified student records.
- Adapt tone subtly to requested writingStyle (${writingStyle}) without sacrificing factual precision.

Verified Context:
${dbContext}
`;


    let completion = '';
    try {
      const requestedProvider =
        provider === 'huggingface' ||
        provider === 'gemini' ||
        provider === 'groq' ||
        provider === 'openai'
          ? provider
          : 'system';

      const resolvedKey = userApiKey
        ? userApiKey
        : requestedProvider === 'huggingface'
        ? process.env.HUGGINGFACE_API_KEY || ''
        : requestedProvider === 'gemini'
        ? process.env.GEMINI_API_KEY || ''
        : requestedProvider === 'groq'
        ? process.env.GROQ_API_KEY || ''
        : requestedProvider === 'openai'
        ? process.env.OPENAI_API_KEY || ''
        : process.env.HUGGINGFACE_API_KEY ||
          process.env.GROQ_API_KEY ||
          process.env.GEMINI_API_KEY ||
          process.env.OPENAI_API_KEY ||
          '';

      completion = await this.executeLlm({
        provider: requestedProvider,
        apiKey: resolvedKey,
        systemPrompt,
        userPrompt,
      });
    } catch (err: any) {
      this.logger.error(`AI execution failed: ${err.message}`);
      completion = `I encountered an issue connecting to the AI provider (${err.message}). Here is your verified student data from our database:\n\n${dbContext}`;
    }

    steps.push({
      agentName: 'Mind Synthesizer',
      action: `Answer generated via ${userApiKey ? 'User BYOK' : 'Campus Default Engine'}`,
      status: 'completed',
      resultSnippet: 'Inference complete',
    });

    return {
      content: completion,
      agentSteps: steps,
      citations,
      suggestedFollowUps: [
        'What is my upcoming class today?',
        'Calculate my attendance safety margin',
        'Show open student bounties',
      ],
      quotaExceeded: false,
      quotaRemaining: userApiKey
        ? 9999
        : Math.max(0, this.defaultDailyQuota - (this.quotaCache.get(userId)?.count || 1)),
    };
  }

  private classifyDomain(text: string): string {
    const q = text.toLowerCase();
    if (q.includes('attendance') || q.includes('bunk') || q.includes('75') || q.includes('absent')) return 'ACADEMICS';
    if (q.includes('schedule') || q.includes('class') || q.includes('lecture') || q.includes('timetable') || q.includes('room')) return 'TIMETABLE';
    if (q.includes('gig') || q.includes('freelance') || q.includes('bounty') || q.includes('escrow')) return 'FREELANCE';
    return 'CAMPUS_GENERAL';
  }

  private async executeLlm(opts: {
    provider: string;
    apiKey: string;
    systemPrompt: string;
    userPrompt: string;
  }): Promise<string> {
    const key = opts.apiKey?.trim();

    // 1. OpenAI / ChatGPT (BYO Key starting with sk- or provider === 'openai')
    if (opts.provider === 'openai' || key?.startsWith('sk-')) {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [
            { role: 'system', content: opts.systemPrompt },
            { role: 'user', content: opts.userPrompt },
          ],
          temperature: 0.3,
          max_tokens: 800,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(`OpenAI Error: ${errData?.error?.message || res.statusText}`);
      }

      const data = await res.json();
      return data.choices?.[0]?.message?.content || 'No response generated.';
    }

    // 2. Groq Cloud (Tries active models sequentially)
    if (opts.provider === 'groq' || (opts.provider === 'system' && key?.startsWith('gsk_'))) {
      const candidateModels = [
        'llama-3.1-8b-instant',
        'openai/gpt-oss-120b',
        'openai/gpt-oss-20b',
        'qwen/qwen3.8-27b',
      ];

      let lastGroqError: Error | null = null;

      for (const model of candidateModels) {
        try {
          const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${key}`,
            },
            body: JSON.stringify({
              model,
              messages: [
                { role: 'system', content: opts.systemPrompt },
                { role: 'user', content: opts.userPrompt },
              ],
              temperature: 0.2,
              max_tokens: 800,
            }),
          });

          if (!res.ok) {
            const errData = await res.json().catch(() => null);
            const errMsg = errData?.error?.message || res.statusText;
            throw new Error(`Groq (${model}): ${errMsg}`);
          }

          const data = await res.json();
          const text = data.choices?.[0]?.message?.content;
          if (text) return text;
        } catch (err: any) {
          lastGroqError = err;
          // If model is retired or not found, try next candidate
          if (
            err.message?.includes('not found') ||
            err.message?.includes('does not exist') ||
            err.message?.includes('model_not_found')
          ) {
            continue;
          }
          throw err;
        }
      }

      // Automatic fallback to Gemini if Groq models fail and Gemini key is present
      if (process.env.GEMINI_API_KEY) {
        this.logger.warn('Groq failed, falling back to Google Gemini.');
        return this.executeGemini(process.env.GEMINI_API_KEY, opts.systemPrompt, opts.userPrompt);
      }

      throw lastGroqError || new Error('No working Groq models available');
    }

    // 3. Hugging Face Serverless / Inference Router
    if (opts.provider === 'huggingface' || key?.startsWith('hf_')) {
      const hfModels = [
        'meta-llama/Llama-3.2-3B-Instruct',
        'Qwen/Qwen2.5-7B-Instruct',
        'mistralai/Mistral-7B-Instruct-v0.3',
      ];
      let lastHfErr: Error | null = null;

      for (const model of hfModels) {
        try {
          const res = await fetch('https://router.huggingface.co/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${key}`,
            },
            body: JSON.stringify({
              model,
              messages: [
                { role: 'system', content: opts.systemPrompt },
                { role: 'user', content: opts.userPrompt },
              ],
              temperature: 0.2,
              max_tokens: 800,
            }),
          });

          if (!res.ok) {
            const errData = await res.json().catch(() => null);
            lastHfErr = new Error(
              `HuggingFace (${model}): ${errData?.error?.message || res.statusText}`,
            );
            continue;
          }

          const data = await res.json();
          const generated = data.choices?.[0]?.message?.content;
          if (generated) return generated;
        } catch (err: any) {
          lastHfErr = err instanceof Error ? err : new Error(String(err));
        }
      }

      if (process.env.GEMINI_API_KEY) {
        return this.executeGemini(process.env.GEMINI_API_KEY, opts.systemPrompt, opts.userPrompt);
      }

      throw lastHfErr || new Error('HuggingFace Serverless inference failed');
    }

    // 4. Google Gemini API (Default or BYO Key)
    const geminiKey = key || process.env.GEMINI_API_KEY || '';
    if (geminiKey) {
      return this.executeGemini(geminiKey, opts.systemPrompt, opts.userPrompt);
    }

    throw new Error('No AI provider API key found. Please configure an API key in Render or user settings.');
  }

  
  private async executeGemini(
    apiKey: string,
    systemPrompt: string,
    userPrompt: string
  ): Promise<string> {
    const candidateModels = [
      'gemini-3.5-flash-lite',
      'gemini-3.8-flash',
      'gemini-3.1-flash-lite',
      'gemini-4-argon',
    ];

    let lastError: Error | null = null;

    for (const model of candidateModels) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

        const generationConfig: Record<string, number> = {
          maxOutputTokens: 800,
        };

        // Gemini 4 Argon does not support temperature.
        if (model !== 'gemini-4-argon') {
          generationConfig.temperature = 0.2;
        }

        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    text: `${systemPrompt}\n\nUser Question: ${userPrompt}`,
                  },
                ],
              },
            ],
            generationConfig,
          }),
        });

        if (!response.ok) {
          const errorData = await response.json().catch(() => null);

          const errorMessage =
            errorData?.error?.message || response.statusText;

          lastError = new Error(`Gemini (${model}): ${errorMessage}`);

          // Invalid API keys or permissions won't be fixed by trying another model.
          if (response.status === 401 || response.status === 403) {
            throw lastError;
          }

          this.logger.warn(lastError.message);
          continue;
        }

        const data = await response.json();
        const generatedText = data.candidates?.[0]?.content?.parts
          ?.map((part: { text?: string }) => part.text || '')
          .join('')
          .trim();

        if (generatedText) {
          this.logger.log(`Gemini response generated using ${model}`);
          return generatedText;
        }

        lastError = new Error(`Gemini (${model}) returned an empty response.`);
      } catch (error) {
        if (error instanceof Error) {
          lastError = error;

          if (
            error.message.includes('401') ||
            error.message.includes('403')
          ) {
            throw error;
          }
        }
      }
    }

    throw lastError || new Error('All Gemini models failed.');
  }

}