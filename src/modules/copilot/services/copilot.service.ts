/**
 * @file copilot.service.ts
 * @description Core orchestration service for Northstar Campus AI Copilot chat, dynamic
 *   starter prompt suggestions, multi-provider LLM routing, and multimodal handling.
 * @architecture Called by CopilotController; reads student/campus records via PrismaService,
 *   tracks per-user daily shared-key quota in memory, uses `ai-time-gateway.util` for live
 *   date/web/model helpers, and cascades across OpenAI, Hugging Face, Gemini, and Groq.
 */
import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../../prisma.service.js';
import { CacheService } from '../../../common/cache/cache.service.js';
import {
  areAllGeminiDefaultsCooling,
  callGroqChatCompletion,
  callHuggingFaceChatCompletion,
  callHuggingFaceVisionOrText,
  fetchAvailableGeminiModels,
  fetchAvailableGroqModels,
  fetchAvailableHuggingFaceModels,
  fetchLiveWebSearchContext,
  getCachedOrDefaultGeminiModels,
  getLiveCurrentDateContext,
  markGeminiModelResult,
  shouldUseWebSearch,
} from '../../ai/utils/ai-time-gateway.util.js';
import {
  AgentStepResult,
  CopilotAttachmentDto,
  CopilotCitationItem,
  CopilotHistoryMessageDto,
  CopilotModelCatalogItem,
  CopilotResponseDto,
  CopilotSuggestionItem,
  QueryCopilotDto,
} from '../dto/copilot.dto.js';

/**
 * In-memory per-user request counter used to enforce the daily shared-key limit.
 */
interface DailyQuotaTracker {
  count: number;
  resetDate: string;
}

/**
 * Static catalog of selectable AI engines and models returned by `GET /copilot/models`.
 */
const COPILOT_MODEL_CATALOG: CopilotModelCatalogItem[] = [
  {
    id: 'auto',
    label: 'Northstar Auto Cascade',
    provider: 'system',
    badge: 'Smart Route',
    supportsVision: true,
    description: 'Automatically routes across server Gemini, Groq & Hugging Face engines.',
  },
  {
    id: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    provider: 'gemini',
    badge: 'Vision + Docs',
    supportsVision: true,
    description: 'Fast multimodal reasoning for images, PDFs, video frames & code.',
  },
  {
    id: 'gemini-2.5-pro',
    label: 'Gemini 2.5 Pro',
    provider: 'gemini',
    badge: 'Deep Reasoning',
    supportsVision: true,
    description: 'High-precision math, algorithms, research & multi-file analysis.',
  },
  {
    id: 'gemini-2.5-flash-lite',
    label: 'Gemini 2.5 Flash-Lite',
    provider: 'gemini',
    badge: 'Low Latency',
    supportsVision: true,
    description: 'Ultra-light high-throughput multimodal campus assistant.',
  },
  {
    id: 'gemini-2.0-flash',
    label: 'Gemini 2.0 Flash',
    provider: 'gemini',
    badge: 'Stable',
    supportsVision: true,
    description: 'Reliable multimodal baseline for rapid classroom & study queries.',
  },
  {
    id: 'llama-3.3-70b-versatile',
    label: 'Llama 3.3 70B Versatile',
    provider: 'groq',
    badge: 'Groq Fast',
    supportsVision: false,
    description: 'High-accuracy open model running on ultra-low-latency Groq LPUs.',
  },
  {
    id: 'llama-3.1-8b-instant',
    label: 'Llama 3.1 8B Instant',
    provider: 'groq',
    badge: 'Instant',
    supportsVision: false,
    description: 'Sub-second responses for concise bullet breakdowns and flashcards.',
  },
  {
    id: 'deepseek-r1-distill-llama-70b',
    label: 'DeepSeek R1 Distill 70B',
    provider: 'groq',
    badge: 'Reasoning',
    supportsVision: false,
    description: 'Step-by-step STEM & coding problem solver on Groq Cloud.',
  },
  {
    id: 'Qwen/Qwen2.5-7B-Instruct',
    label: 'Qwen 2.5 7B Instruct',
    provider: 'huggingface',
    badge: 'Open Weights',
    supportsVision: false,
    description: 'Serverless Hugging Face instruction model with multilingual fluency.',
  },
  {
    id: 'meta-llama/Llama-3.2-3B-Instruct',
    label: 'Llama 3.2 3B Instruct',
    provider: 'huggingface',
    badge: 'Lightweight',
    supportsVision: false,
    description: 'Compact serverless model for crisp everyday queries.',
  },
  {
    id: 'gpt-4o-mini',
    label: 'GPT-4o Mini',
    provider: 'openai',
    badge: 'Vision + Text',
    supportsVision: true,
    description: 'Fast multimodal OpenAI model with image understanding & structured tables.',
  },
  {
    id: 'gpt-4o',
    label: 'GPT-4o',
    provider: 'openai',
    badge: 'Flagship',
    supportsVision: true,
    description: 'Flagship OpenAI omni model for synthesis, engineering & vision.',
  },
  {
    id: 'llama3.2',
    label: 'Ollama Local (Llama 3.2)',
    provider: 'local',
    badge: 'Offline',
    supportsVision: false,
    description: 'Zero-cloud inference routed through localhost:11434 Ollama runtime.',
  },
];

/**
 * Orchestrates Copilot prompt enrichment, domain triage, daily shared-key quota enforcement,
 * multi-provider AI routing, citation assembly, and fallback handling.
 */
@Injectable()
export class CopilotService {
  /** NestJS logger scoped to CopilotService. */
  private readonly logger = new Logger(CopilotService.name);
  /** Maximum shared-key queries allowed per user per UTC day before requesting BYOK/Ollama. */
  private readonly defaultDailyQuota = 20;
  /** In-memory daily request count map keyed by `userId`. */
  private readonly quotaCache = new Map<string, DailyQuotaTracker>();

  /** Injects PrismaService for reading verified student and campus records and optional CacheService for shared quota/suggestion caching. */
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly cache?: CacheService,
  ) {}

  /**
   * Returns the static list of supported Copilot models and routing presets.
   */
  getModelCatalog(): CopilotModelCatalogItem[] {
    return COPILOT_MODEL_CATALOG;
  }

  /**
   * Generates 4 personalized starter prompt suggestions by blending live campus telemetry
   * (attendance, timetable, assignments, exams, notices, tasks, gigs, notes), optional AI
   * synthesis, and skill-based fallbacks rotated by `seed`.
   */
  async getDynamicSuggestions(
    userId: string,
    opts?: { focus?: string; seed?: string; mode?: string },
  ): Promise<{ suggestions: CopilotSuggestionItem[]; generatedAt: string; source: string }> {
    const computeSuggestions = async (): Promise<{
      suggestions: CopilotSuggestionItem[];
      generatedAt: string;
      source: string;
    }> => {
      // Step 1: Load the authenticated student's profile and institution to tailor prompts.
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        fullName: true,
        role: true,
        universityId: true,
        branch: true,
        semester: true,
        skills: true,
        university: { select: { name: true } },
      },
    });

    if (!user) {
      throw new BadRequestException('Authenticated user not found.');
    }

    // Step 2: Turn the optional refresh seed into an offset so reloads rotate through records.
    const seedOffset = this.parseSeedOffset(opts?.seed);
    const focus = (opts?.focus || '').trim();
    const candidates: CopilotSuggestionItem[] = [];

    if (user.universityId) {
      // Step 3: Query 8 campus tables in parallel via allSettled so one failing/empty query
      // never blocks suggestions built from the remaining campus records.
      const [attRes, ttRes, asgRes, examRes, noticeRes, taskRes, gigRes, noteRes] =
        await Promise.allSettled([
          this.prisma.attendanceRecord.findMany({
            where: { studentId: user.id, universityId: user.universityId },
            orderBy: { attendancePct: 'asc' },
            take: 6,
            select: { subject: true, attended: true, totalClasses: true, attendancePct: true },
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
            orderBy: { updatedAt: 'desc' },
            take: 5,
            select: { title: true, subject: true, status: true, dueDate: true },
          }),
          this.prisma.exam.findMany({
            where: { universityId: user.universityId },
            orderBy: { createdAt: 'desc' },
            take: 4,
            select: { title: true, subject: true, dateStr: true, type: true },
          }),
          this.prisma.notice.findMany({
            where: { universityId: user.universityId },
            orderBy: { createdAt: 'desc' },
            take: 4,
            select: { title: true, category: true },
          }),
          this.prisma.studentTask.findMany({
            where: { userId: user.id, isCompleted: false },
            orderBy: { updatedAt: 'desc' },
            take: 4,
            select: { title: true, category: true, priority: true },
          }),
          this.prisma.gig.findMany({
            where: { universityId: user.universityId, status: 'OPEN' },
            orderBy: { createdAt: 'desc' },
            take: 3,
            select: { title: true, category: true, budget: true },
          }),
          this.prisma.note.findMany({
            where: { universityId: user.universityId },
            orderBy: { createdAt: 'desc' },
            take: 3,
            select: { title: true, subject: true },
          }),
        ]);

      // Step 4: Convert each fulfilled dataset into at most one tailored suggestion item.
      const attendance = attRes.status === 'fulfilled' ? attRes.value : [];
      if (attendance.length > 0) {
        // Prioritize surfacing any subject below the 75% attendance safety threshold.
        const risk = attendance.find((a) => a.attendancePct < 75) || attendance[0];
        candidates.push({
          id: `att-${risk.subject}`,
          text:
            risk.attendancePct < 75
              ? `How many consecutive classes do I need in ${risk.subject} (${Math.round(risk.attendancePct)}%) to safely cross 75%?`
              : `Audit my attendance safety margin across ${risk.subject} (${Math.round(risk.attendancePct)}%) and other courses`,
          category: 'Attendance',
          domain: 'ACADEMICS',
          source: 'telemetry',
        });
      }

      if (ttRes.status === 'fulfilled' && ttRes.value) {
        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        const todayName = dayNames[new Date().getDay()];
        const roomSuffix = ttRes.value.roomNo ? ` in Room ${ttRes.value.roomNo}` : '';
        candidates.push({
          id: `tt-${todayName}`,
          text: `Walk me through ${todayName}'s ${user.branch || 'CSE'} Sem ${user.semester || 1} lectures${roomSuffix}`,
          category: 'Timetable',
          domain: 'TIMETABLE',
          source: 'telemetry',
        });
      }

      const assignments = asgRes.status === 'fulfilled' ? asgRes.value : [];
      if (assignments.length > 0) {
        const top = assignments[seedOffset % assignments.length];
        candidates.push({
          id: `asg-${top.title.slice(0, 16)}`,
          text: `Create a step-by-step completion plan for "${top.title}"${top.subject ? ` (${top.subject})` : ''}`,
          category: 'Coursework',
          domain: 'ACADEMICS',
          source: 'telemetry',
        });
      }

      const exams = examRes.status === 'fulfilled' ? examRes.value : [];
      if (exams.length > 0) {
        const nextExam = exams[seedOffset % exams.length];
        candidates.push({
          id: `exam-${nextExam.subject}`,
          text: `Build a high-yield revision checklist for ${nextExam.subject || nextExam.title}${nextExam.dateStr ? ` (${nextExam.dateStr})` : ''}`,
          category: 'Exams',
          domain: 'EXAMS',
          source: 'telemetry',
        });
      }

      const notices = noticeRes.status === 'fulfilled' ? noticeRes.value : [];
      if (notices.length > 0) {
        const topNotice = notices[seedOffset % notices.length];
        candidates.push({
          id: `notice-${topNotice.title.slice(0, 16)}`,
          text: `Summarize action items from the campus notice "${topNotice.title}"`,
          category: 'Notices',
          domain: 'CAMPUS_GENERAL',
          source: 'telemetry',
        });
      }

      const tasks = taskRes.status === 'fulfilled' ? taskRes.value : [];
      if (tasks.length > 0) {
        const topTask = tasks[seedOffset % tasks.length];
        candidates.push({
          id: `task-${topTask.title.slice(0, 16)}`,
          text: `Prioritize my open tasks starting with "${topTask.title}"`,
          category: 'Planner',
          domain: 'ACADEMICS',
          source: 'telemetry',
        });
      }

      const gigs = gigRes.status === 'fulfilled' ? gigRes.value : [];
      if (gigs.length > 0) {
        const gig = gigs[seedOffset % gigs.length];
        candidates.push({
          id: `gig-${gig.title.slice(0, 16)}`,
          text: `Draft a winning milestone proposal for "${gig.title}"${gig.budget ? ` (₹${gig.budget})` : ''}`,
          category: 'Marketplace',
          domain: 'FREELANCE',
          source: 'telemetry',
        });
      }

      const notes = noteRes.status === 'fulfilled' ? noteRes.value : [];
      if (notes.length > 0) {
        const note = notes[seedOffset % notes.length];
        candidates.push({
          id: `note-${note.title.slice(0, 16)}`,
          text: `Quiz me on key concepts from "${note.title}" (${note.subject})`,
          category: 'Materials',
          domain: 'MATERIALS',
          source: 'telemetry',
        });
      }
    }

    // Attempt live LLM topic generation when requested (`mode=ai`) or when user has few DB rows
    const serverKey =
      process.env.GROQ_API_KEY ||
      process.env.GEMINI_API_KEY ||
      process.env.HUGGINGFACE_API_KEY ||
      '';
    if (serverKey && (opts?.mode === 'ai' || candidates.length < 4)) {
      const aiPrompts = await this.generateAiSuggestionBatch({
        branch: user.branch || 'Computer Science',
        semester: user.semester || 1,
        role: user.role,
        skills: user.skills || [],
        institution: user.university?.name || 'University Workspace',
        focus,
        seedOffset,
      }).catch(() => []);

      // Why: Skip AI-synthesized prompts that duplicate existing database telemetry items.
      for (const item of aiPrompts) {
        if (!candidates.some((c) => c.text.toLowerCase() === item.text.toLowerCase())) {
          candidates.push(item);
        }
      }
    }

    // Dynamic skill & role workspace synthesis if still under 4 items (never static boilerplate)
    const userSkills = user.skills?.length ? user.skills : [user.branch || 'Algorithms', 'System Design', 'Full-Stack Dev'];
    const dynamicTopics: CopilotSuggestionItem[] = [
      {
        id: `ws-skill-${seedOffset}-0`,
        text: `Explain a tricky real-world edge case in ${userSkills[seedOffset % userSkills.length]} with a visual table`,
        category: userSkills[seedOffset % userSkills.length],
        domain: 'CODING',
        source: 'workspace',
      },
      {
        id: `ws-study-${seedOffset}-1`,
        text: `Design a 5-day active recall plan for ${user.branch || 'CS'} Sem ${user.semester || 1}`,
        category: 'Study Plan',
        domain: 'ACADEMICS',
        source: 'workspace',
      },
      {
        id: `ws-arch-${seedOffset}-2`,
        text: `Compare two architectures for my next ${userSkills[(seedOffset + 1) % userSkills.length]} project`,
        category: 'Architecture',
        domain: 'CODING',
        source: 'workspace',
      },
      {
        id: `ws-review-${seedOffset}-3`,
        text: `Help me turn lecture slides or code notes I upload into concise exam flashcards`,
        category: 'Multimodal',
        domain: 'MULTIMODAL',
        source: 'workspace',
      },
    ];

    // Step 5: Cap total candidates at 8 using skill/branch topics so new accounts always have suggestions.
    for (const item of dynamicTopics) {
      if (candidates.length >= 8) break;
      candidates.push(item);
    }

    // Step 6: Rotate a 4-item window using seedOffset so consecutive refreshes surface fresh chips.
    const rotated =
      candidates.length > 4
        ? Array.from({ length: 4 }, (_, idx) => candidates[(idx + seedOffset) % candidates.length])
        : candidates.slice(0, 4);

    return {
      suggestions: rotated,
      generatedAt: new Date().toISOString(),
      source: candidates.some((c) => c.source === 'telemetry')
        ? 'live-telemetry'
        : candidates.some((c) => c.source === 'ai')
          ? 'ai-synthesized'
          : 'workspace-context',
    };
    };

    if (typeof this.cache?.getOrSet === 'function') {
      const suggKey = `copilot:sugg:${userId}:${opts?.focus || 'all'}:${opts?.mode || 'all'}:${opts?.seed || '0'}`;
      return this.cache.getOrSet(suggKey, 45, computeSuggestions);
    }
    return computeSuggestions();
  }

  /**
   * Executes the full Copilot chat pipeline for a user query: validates payload, enforces daily
   * shared-key quota, classifies domain intent, fetches verified campus records, runs the LLM
   * provider cascade (with clock/web/workspace fallbacks), extracts follow-ups, and scrubs emails.
   */
  async processCopilotQuery(
    userId: string,
    dto: QueryCopilotDto,
  ): Promise<CopilotResponseDto> {
    // Step 1: Validate that a text prompt or at least one attachment is present, then unpack options.
    const rawText = (dto.message ?? dto.prompt ?? '').trim();
    const attachments: CopilotAttachmentDto[] = dto.options?.attachments ?? [];
    if (!rawText && attachments.length === 0) {
      throw new BadRequestException('Please provide a message or attach a file/media item.');
    }

    const userPrompt =
      rawText ||
      `Analyze the ${attachments.length} attached file(s)/media item(s) and summarize key insights clearly.`;

    const provider = dto.options?.provider || 'system';
    const requestedModel = dto.options?.model?.trim();
    const userApiKey = dto.options?.userApiKey?.trim();
    const citationsEnabled =
      dto.options?.citations ?? dto.options?.includeCitations ?? true;
    const writingStyle = dto.options?.writingStyle?.trim() || 'balanced';
    const personality = dto.options?.personality?.trim() || 'playful';
    const companionName =
      dto.options?.persona === 'mochi' ? 'Mochi AI Copilot' : 'Atlas AI Copilot';
    const attachedContext = dto.options?.attachedContext?.trim();
    const history: CopilotHistoryMessageDto[] =
      dto.options?.history ?? dto.history ?? [];

    const steps: AgentStepResult[] = [];
    const citationDetails: CopilotCitationItem[] = [];

    // 1. Enforce Daily Usage Quota when using shared system key (Upstash Redis backed with L1 fallback)
    // Why: Shared server-key queries are capped daily per user, while BYOK or explicit providers are exempt.
    let quotaUsed = 0;
    if (!userApiKey && provider === 'system') {
      const today = new Date().toISOString().split('T')[0];
      const quotaKey = `copilot:quota:${today}:${userId}`;
      let exceeded = false;

      if (typeof this.cache?.get === 'function' && typeof this.cache?.incr === 'function') {
        const existingRaw = await this.cache.get<number | string>(quotaKey);
        const existingCount = Number(existingRaw) || 0;
        if (existingCount >= this.defaultDailyQuota) {
          exceeded = true;
          quotaUsed = existingCount;
        } else {
          quotaUsed = await this.cache.incr(quotaKey, 86400);
          if (quotaUsed > this.defaultDailyQuota) {
            exceeded = true;
          }
        }
        this.quotaCache.set(userId, { count: quotaUsed, resetDate: today });
      } else {
        const tracker = this.quotaCache.get(userId) || { count: 0, resetDate: today };

        // Reset counter automatically once the UTC YYYY-MM-DD date rolls over.
        if (tracker.resetDate !== today) {
          tracker.count = 0;
          tracker.resetDate = today;
        }

        if (tracker.count >= this.defaultDailyQuota) {
          exceeded = true;
          quotaUsed = tracker.count;
        } else {
          tracker.count++;
          this.quotaCache.set(userId, tracker);
          quotaUsed = tracker.count;
        }
      }

      if (exceeded) {
        return {
          content: `⚠️ **Campus Daily Quota Reached (${this.defaultDailyQuota}/${this.defaultDailyQuota} queries used today)**\n\nTo ensure fair access across campus, your daily shared-key allowance is complete.\n\n* **Bring Your Own Key (Free):** Switch to **Google Gemini**, **Groq**, **OpenAI**, or **Hugging Face** in the top Model Engine selector.\n* **Local / Offline Mode:** Select **Ollama Local** to run completely on device.`,
          agentSteps: [
            {
              agentName: 'Quota Guardian',
              action: 'Checked daily usage allocation',
              status: 'completed',
              resultSnippet: 'Daily limit reached',
            },
          ],
          citations: [],
          citationDetails: [],
          suggestedFollowUps: [
            'How do I add a free Gemini or Groq key?',
            'How do I run Ollama locally?',
          ],
          quotaExceeded: true,
          quotaRemaining: 0,
        };
      }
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
        university: { select: { name: true } },
      },
    });

    if (!user) {
      throw new BadRequestException('Authenticated user not found.');
    }

    // 3. Classify query domain
    const domain = this.classifyDomain(userPrompt, attachments.length > 0);
    steps.push({
      agentName: 'Triage Router',
      action: `Classified intent as ${domain}${attachments.length ? ` (+${attachments.length} attachment${attachments.length > 1 ? 's' : ''})` : ''}`,
      status: 'completed',
      resultSnippet: domain,
    });

    // 4. Build verified workspace context (without leaking irrelevant citations)
    const contextSections: string[] = [
      [
        `Name: ${user.fullName}`,
        `Role: ${user.role}`,
        `Institution: ${user.university?.name || 'Independent Workspace'}`,
        `Branch: ${user.branch || 'Not specified'}`,
        `Semester: ${user.semester ?? 'Not specified'}`,
        `Section: ${user.section || 'Not specified'}`,
        `Roll Number: ${user.rollNumber || 'Not specified'}`,
        `CGPA: ${user.cgpa ?? 'Not specified'}`,
        `Skills: ${user.skills?.length ? user.skills.join(', ') : 'Not specified'}`,
        `Batch: ${user.batch ?? 'Not specified'}`,
      ].join('\n'),
    ];

    // Include any pinned UI academic snapshot (capped at 3,000 chars) and cite it for non-greetings.
    if (attachedContext) {
      contextSections.push(`Student Attached Context:\n${attachedContext.slice(0, 3000)}`);
      if (citationsEnabled && domain !== 'GREETING') {
        citationDetails.push({
          id: 'cit-attached-ctx',
          title: 'Pinned Academic Snapshot',
          sourceType: 'workspace',
          summary: attachedContext.slice(0, 140),
          route: '/academics',
        });
      }
    }

    // Summarize uploaded files/media (plus up to 6,000 chars of extracted text each) and cite them.
    if (attachments.length > 0) {
      const attachmentSummary = attachments
        .map((att, idx) => {
          const sizeKb = att.size ? `${Math.max(1, Math.round(att.size / 1024))} KB` : 'inline';
          const textPart = att.extractedText
            ? `\nExtracted Content:\n${att.extractedText.slice(0, 6000)}`
            : '';
          return `Attachment #${idx + 1}: ${att.name} (${att.mimeType}, kind=${att.kind || 'file'}, ${sizeKb})${textPart}`;
        })
        .join('\n\n');

      contextSections.push(`Uploaded Media & File Payloads:\n${attachmentSummary}`);
      if (citationsEnabled) {
        attachments.forEach((att, idx) => {
          citationDetails.push({
            id: `cit-file-${idx}`,
            title: `Uploaded File: ${att.name}`,
            sourceType: 'attachment',
            summary: `${att.mimeType}${att.size ? ` · ${Math.max(1, Math.round(att.size / 1024))} KB` : ''}`,
          });
        });
      }
    }

    // Query only the campus tables matching the user's intent (and skip DB lookups for casual greetings).
    if (user.universityId && domain !== 'GREETING') {
      // Why: Intent flags keep both prompt context and returned citations scoped to relevant modules.
      const wantsAttendance =
        domain === 'ACADEMICS' || domain === 'CAMPUS_GENERAL' || /\b(attendance|75|bunk|absent|summary|overview)\b/i.test(userPrompt);
      const wantsTimetable =
        domain === 'TIMETABLE' || /\b(schedule|timetable|class|lecture|room|today|tomorrow)\b/i.test(userPrompt);
      const wantsAssignments =
        domain === 'ACADEMICS' || /\b(assignment|homework|pointer|task|due|practical|lab|c programming)\b/i.test(userPrompt);
      const wantsExams =
        domain === 'EXAMS' || domain === 'ACADEMICS' || /\b(exam|midterm|endsem|quiz|test|syllabus|datesheet)\b/i.test(userPrompt);
      const wantsNotices =
        domain === 'CAMPUS_GENERAL' || /\b(notice|announcement|circular|event)\b/i.test(userPrompt);
      const wantsFreelance = domain === 'FREELANCE';

      const [attRes, ttRes, asgRes, examRes, noticeRes, taskRes, gigRes] =
        await Promise.allSettled([
          wantsAttendance
            ? this.prisma.attendanceRecord.findMany({
                where: { studentId: user.id, universityId: user.universityId },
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
              })
            : Promise.resolve([]),
          wantsTimetable
            ? this.prisma.timetable.findFirst({
                where: {
                  universityId: user.universityId,
                  branch: user.branch || 'CSE',
                  semester: user.semester || 1,
                },
                select: { roomNo: true, schedule: true },
              })
            : Promise.resolve(null),
          wantsAssignments
            ? this.prisma.assignment.findMany({
                where: { universityId: user.universityId },
                take: 8,
                orderBy: { updatedAt: 'desc' },
                select: { title: true, subject: true, status: true, priority: true, dueDate: true },
              })
            : Promise.resolve([]),
          wantsExams
            ? this.prisma.exam.findMany({
                where: { universityId: user.universityId },
                take: 6,
                orderBy: { createdAt: 'desc' },
                select: { title: true, subject: true, type: true, dateStr: true, timeStr: true, room: true },
              })
            : Promise.resolve([]),
          wantsNotices
            ? this.prisma.notice.findMany({
                where: { universityId: user.universityId },
                take: 6,
                orderBy: { createdAt: 'desc' },
                select: { title: true, category: true, summary: true, isImportant: true, dateStr: true },
              })
            : Promise.resolve([]),
          wantsAssignments || wantsAttendance
            ? this.prisma.studentTask.findMany({
                where: { userId: user.id, isCompleted: false },
                take: 8,
                orderBy: { updatedAt: 'desc' },
                select: { title: true, category: true, priority: true, dueDate: true },
              })
            : Promise.resolve([]),
          wantsFreelance
            ? this.prisma.gig.findMany({
                where: { universityId: user.universityId, status: 'OPEN' },
                take: 6,
                orderBy: { createdAt: 'desc' },
                select: { title: true, category: true, budget: true, description: true },
              })
            : Promise.resolve([]),
        ]);

      // Step 4b: Append non-empty DB records to contextSections and register matching UI citations.
      const attendanceRecords = attRes.status === 'fulfilled' ? attRes.value : [];
      if (attendanceRecords.length > 0) {
        const totalClasses = attendanceRecords.reduce((sum, r) => sum + r.totalClasses, 0);
        const totalAttended = attendanceRecords.reduce((sum, r) => sum + r.attended, 0);
        const overallAttendance =
          totalClasses > 0 ? Math.round((totalAttended / totalClasses) * 100) : null;
        contextSections.push(
          `Verified Attendance Records:\n${JSON.stringify(
            { subjects: attendanceRecords, overallAttendance, totalClasses, totalAttended, threshold: 75 },
            null,
            2,
          )}`,
        );
        if (citationsEnabled && wantsAttendance) {
          citationDetails.push({
            id: 'cit-attendance',
            title: 'Verified Student Attendance Records',
            sourceType: 'attendance',
            summary: `${attendanceRecords.length} tracked courses (${overallAttendance ?? '--'}% overall)`,
            route: '/academics?tab=attendance',
          });
        }
      } else if (domain === 'ACADEMICS') {
        contextSections.push('No attendance records are currently recorded for this student.');
      }

      if (ttRes.status === 'fulfilled' && ttRes.value) {
        contextSections.push(
          `Timetable (${user.branch || 'CSE'} Sem ${user.semester || 1}, Room ${ttRes.value.roomNo || 'TBA'}):\n${JSON.stringify(ttRes.value.schedule)}`,
        );
        if (citationsEnabled && wantsTimetable) {
          citationDetails.push({
            id: 'cit-timetable',
            title: 'Institutional Master Timetable',
            sourceType: 'timetable',
            summary: `${user.branch || 'CSE'} Sem ${user.semester || 1} · Room ${ttRes.value.roomNo || 'TBA'}`,
            route: '/academics?tab=timetable',
          });
        }
      }

      if (asgRes.status === 'fulfilled' && asgRes.value.length > 0) {
        contextSections.push(`Active Assignments:\n${JSON.stringify(asgRes.value)}`);
        if (citationsEnabled && wantsAssignments) {
          citationDetails.push({
            id: 'cit-assignments',
            title: 'Course Assignments Registry',
            sourceType: 'assignments',
            summary: `${asgRes.value.length} active items (${asgRes.value[0].title})`,
            route: '/academics?tab=assignments',
          });
        }
      }

      if (examRes.status === 'fulfilled' && examRes.value.length > 0) {
        contextSections.push(`Scheduled Exams:\n${JSON.stringify(examRes.value)}`);
        if (citationsEnabled && wantsExams) {
          citationDetails.push({
            id: 'cit-exams',
            title: 'Examination Schedule',
            sourceType: 'exams',
            summary: `${examRes.value.length} exam entries`,
            route: '/academics?tab=exams',
          });
        }
      }

      if (noticeRes.status === 'fulfilled' && noticeRes.value.length > 0) {
        contextSections.push(`Latest Campus Notices:\n${JSON.stringify(noticeRes.value)}`);
        if (citationsEnabled && wantsNotices) {
          citationDetails.push({
            id: 'cit-notices',
            title: 'Official Campus Notices',
            sourceType: 'notices',
            summary: `${noticeRes.value.length} recent notices`,
            route: '/academics?tab=notices',
          });
        }
      }

      if (taskRes.status === 'fulfilled' && taskRes.value.length > 0) {
        contextSections.push(`Pending Personal Tasks:\n${JSON.stringify(taskRes.value)}`);
      }

      if (gigRes.status === 'fulfilled' && gigRes.value.length > 0) {
        contextSections.push(`Open Freelance Escrow Gigs:\n${JSON.stringify(gigRes.value)}`);
        if (citationsEnabled && wantsFreelance) {
          citationDetails.push({
            id: 'cit-freelance',
            title: 'Campus Freelance Escrow Board',
            sourceType: 'freelance',
            summary: `${gigRes.value.length} open escrow gigs`,
            route: '/freelance',
          });
        }
      }
    }

    const dbContext = contextSections.join('\n\n');
    steps.push({
      agentName: 'Context Aggregator',
      action:
        domain === 'GREETING'
          ? 'Light conversational mode (skipped unnecessary DB citations)'
          : 'Compiled verified profile, attachments, and domain records',
      status: 'completed',
      resultSnippet: citationDetails.length
        ? `${citationDetails.length} source${citationDetails.length > 1 ? 's' : ''} grounded`
        : 'Conversational context ready',
    });

    // Step 5: Assemble the grounded system prompt with live IST time, formatting rules, and follow-up marker.
    const liveDateMeta = await getLiveCurrentDateContext();
    const clarityDirective = this.getClarityDirective(writingStyle);
    const systemPrompt = `
You are ${companionName}, an elite university, engineering, and multimodal workspace AI assistant (personality: ${personality}).
Current Real-World Date & Time (IST): ${liveDateMeta.istFormatted} (ISO: ${liveDateMeta.isoDate}, Weekday: ${liveDateMeta.weekday}).

PRESENTATION & CLARITY CONTRACT (${writingStyle}):
${clarityDirective}

FORMATTING & FOCUS RULES:
- Answer ONLY what the user asked cleanly, concisely, and directly like ChatGPT or Gemini — never pad responses with unrequested extra reports, unasked attendance summaries, or irrelevant syllabus dumps.
- Always format responses in crisp, readable GitHub-Flavored Markdown (never leave raw unclosed asterisks like *word*).
- Use structured ## section headings when explaining multi-part topics, bold key takeaways, fenced code blocks with language tags (\`\`\`c, \`\`\`python, \`\`\`tsx), and clean Markdown tables when comparing options, schedules, or trade-offs.
- Never invent attendance, subjects, exam dates, or institutional facts not present in Verified Context.
- Calculate attendance accurately from attended/total classes against the 75% threshold.
- If the user greets you casually ("hi", "hello", "hey"), respond warmly in 1–2 short sentences offering help — do NOT dump database reports unless relevant.
- PRIVACY: Never output raw private email addresses or account credentials.

DYNAMIC FOLLOW-UPS OUTPUT:
At the very end of your response, on its own final line, append exactly one JSON array of 3 concise, specific next-step follow-up questions tailored strictly to YOUR answer and the user's topic, prefixed with:
<<<FOLLOWUPS>>>["question 1", "question 2", "question 3"]

Verified Context:
${dbContext}
`;

    // Step 6: Decide whether live web search applies, resolve API key (BYOK > provider env > server cascade), and call LLM.
    let rawCompletion = '';
    let activeModelUsed = requestedModel || 'auto';
    const enableGoogleSearch =
      domain !== 'GREETING' && shouldUseWebSearch(userPrompt);
    try {
      const requestedProvider =
        provider === 'huggingface' ||
        provider === 'gemini' ||
        provider === 'groq' ||
        provider === 'openai'
          ? provider
          : 'system';

      // Prefer user-supplied BYOK key; otherwise pick the matching provider env var or first available server key.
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
                : process.env.GEMINI_API_KEY ||
                  process.env.GROQ_API_KEY ||
                  process.env.HUGGINGFACE_API_KEY ||
                  process.env.OPENAI_API_KEY ||
                  '';

      const llmResult = await this.executeLlm({
        provider: requestedProvider,
        requestedModel,
        apiKey: resolvedKey,
        systemPrompt,
        userPrompt,
        history,
        attachments,
        enableGoogleSearch,
      });
      rawCompletion = llmResult.text;
      activeModelUsed = llmResult.modelUsed;
      if (llmResult.webCitations?.length && citationsEnabled) {
        for (const [idx, src] of llmResult.webCitations.slice(0, 3).entries()) {
          citationDetails.push({
            id: `cit-web-${idx + 1}`,
            title: src.title,
            sourceType: 'web',
            summary: src.url,
            route: src.url,
          });
        }
      }
    } catch (err: unknown) {
      // Step 7: Graceful fallback cascade when AI providers fail: direct clock reply -> live web search -> workspace snapshot.
      const errMsg = err instanceof Error ? err.message : String(err);
      this.logger.error(`AI execution failed: ${errMsg}`);
      const isDateQuery = /\b(today'?s date|current date|what date|what day|today is|time now)\b/i.test(
        userPrompt,
      );
      if (isDateQuery) {
        rawCompletion = `Today is **${liveDateMeta.istFormatted}** (IST).`;
        activeModelUsed = 'google-clock-sync';
      } else {
        const webFallback = enableGoogleSearch
          ? await fetchLiveWebSearchContext(userPrompt).catch(() => ({
              summary: '',
              sources: [],
            }))
          : { summary: '', sources: [] };
        if (webFallback.summary) {
          rawCompletion = `Here is what live web search found for your query (**${liveDateMeta.isoDate}**):\n\n${webFallback.summary}`;
          activeModelUsed = 'live-web-fallback';
          for (const [idx, src] of webFallback.sources.slice(0, 3).entries()) {
            citationDetails.push({
              id: `cit-web-fb-${idx + 1}`,
              title: src.title,
              sourceType: 'web',
              summary: src.snippet,
              route: src.url,
            });
          }
        } else {
          rawCompletion = `Live AI providers are temporarily busy. Here is what is currently in your workspace (${liveDateMeta.istFormatted}):\n\n${dbContext}`;
          activeModelUsed = 'workspace-fallback';
        }
      }
    }

    // Step 8: Parse and strip the trailing <<<FOLLOWUPS>>> JSON array (with rule-based fallback).
    const { cleanContent, followUps } = this.extractFollowUps(
      rawCompletion,
      userPrompt,
      domain,
      attachments,
    );

    // Redact any accidental email leakage
    const sanitizedContent = cleanContent.replace(
      /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gi,
      '[PROTECTED_EMAIL]',
    );

    steps.push({
      agentName: 'Mind Synthesizer',
      action: `Answer synthesized via ${activeModelUsed} (${writingStyle})`,
      status: 'completed',
      resultSnippet: userApiKey ? 'User BYOK' : 'Campus Engine',
    });

    return {
      content: sanitizedContent,
      agentSteps: steps,
      citations: citationDetails.map((c) => c.title),
      citationDetails,
      suggestedFollowUps: followUps,
      activeModel: activeModelUsed,
      clarityApplied: writingStyle,
      quotaExceeded: false,
      quotaRemaining: userApiKey
        ? 9999
        : Math.max(
            0,
            this.defaultDailyQuota - (quotaUsed || this.quotaCache.get(userId)?.count || 1),
          ),
    };
  }

  /**
   * Maps the requested `writingStyle` preset to formatting instructions appended to the system prompt.
   */
  private getClarityDirective(style: string): string {
    switch (style) {
      case 'concise':
        return 'Be razor-sharp and ultra-concise. Lead with a 1-sentence direct answer followed by 3–5 tight bullet points and a summary table only if comparing values.';
      case 'academic':
      case 'deep':
        return 'Write in a rigorous, structured academic brief: Executive Summary -> Core Concepts / Analysis -> Evidence Table -> Actionable Next Steps.';
      case 'coding':
        return 'Engineering-first clarity: state root cause/architecture concisely, provide clean copy-pasteable typed code blocks with language tags, and list edge cases.';
      case 'tutor':
      case 'exam':
        return 'Teach step by step: intuitive mental model -> worked example -> common pitfalls -> quick practice check.';
      case 'balanced':
      default:
        return 'Clear, balanced layout: start with a friendly direct answer, organize complex details with clean headings, scannable bullets, or Markdown tables where helpful.';
    }
  }

  /**
   * Classifies a prompt into a domain (`GREETING`, `ACADEMICS`, `TIMETABLE`, `EXAMS`,
   * `FREELANCE`, `CODING`, `MULTIMODAL`, or `CAMPUS_GENERAL`) using keyword/regex heuristics.
   */
  private classifyDomain(text: string, hasAttachments = false): string {
    const q = text.trim().toLowerCase();
    // Why: Only classify as GREETING when no files are attached so "hi" + file still runs multimodal analysis.
    if (!hasAttachments && /^(hi|hello|hey|yo|hola|namaste|good morning|good afternoon|good evening|hii+)[\s!.,?]*$/i.test(q)) {
      return 'GREETING';
    }
    if (q.includes('attendance') || q.includes('bunk') || q.includes('75') || q.includes('absent')) {
      return 'ACADEMICS';
    }
    if (q.includes('schedule') || q.includes('class') || q.includes('lecture') || q.includes('timetable') || q.includes('room')) {
      return 'TIMETABLE';
    }
    if (q.includes('exam') || q.includes('midterm') || q.includes('datesheet') || q.includes('syllabus') || q.includes('quiz')) {
      return 'EXAMS';
    }
    if (q.includes('gig') || q.includes('freelance') || q.includes('bounty') || q.includes('escrow')) {
      return 'FREELANCE';
    }
    if (/\b(code|debug|typescript|react|flutter|dart|python|c\+\+|pointer|algorithm|sql|api|docker|architecture)\b/i.test(q)) {
      return 'CODING';
    }
    if (hasAttachments) return 'MULTIMODAL';
    return 'CAMPUS_GENERAL';
  }

  /**
   * Parses an optional suggestion seed into a deterministic non-negative integer rotation offset.
   */
  private parseSeedOffset(seed?: string): number {
    // Why: Without a seed, rotate through 7 buckets based on the current second so reloads vary.
    if (!seed) return Math.floor(Date.now() / 1000) % 7;
    const numeric = Number(seed);
    if (!Number.isNaN(numeric)) return Math.abs(Math.floor(numeric));
    let hash = 0;
    for (let i = 0; i < seed.length; i++) {
      hash = (hash * 31 + seed.charCodeAt(i)) % 997;
    }
    return Math.abs(hash);
  }

  /**
   * Strips the trailing `<<<FOLLOWUPS>>>` JSON array from the LLM output and validates up to 3
   * follow-up prompts, falling back to `deriveContextualFollowUps` if missing or malformed.
   */
  private extractFollowUps(
    raw: string,
    userPrompt: string,
    domain: string,
    attachments: CopilotAttachmentDto[],
  ): { cleanContent: string; followUps: string[] } {
    // Use lastIndexOf so any earlier literal occurrence of the marker in prose or code blocks is preserved.
    const markerIndex = raw.lastIndexOf('<<<FOLLOWUPS>>>');
    if (markerIndex !== -1) {
      const contentBefore = raw.slice(0, markerIndex).trim();
      const jsonPart = raw.slice(markerIndex + '<<<FOLLOWUPS>>>'.length).trim();
      try {
        const match = jsonPart.match(/\[[\s\S]*\]/);
        if (match) {
          const parsed = JSON.parse(match[0]);
          if (Array.isArray(parsed)) {
            const valid = parsed
              .filter((x): x is string => typeof x === 'string' && x.trim().length > 2)
              .map((x) => x.trim().slice(0, 90))
              .slice(0, 3);
            if (valid.length > 0) {
              return { cleanContent: contentBefore, followUps: valid };
            }
          }
        }
      } catch {
        // Fall back to domain synthesis while still stripping the marker
      }
      return {
        cleanContent: contentBefore,
        followUps: this.deriveContextualFollowUps(userPrompt, contentBefore, domain, attachments),
      };
    }

    return {
      cleanContent: raw.trim(),
      followUps: this.deriveContextualFollowUps(userPrompt, raw, domain, attachments),
    };
  }

  /**
   * Produces deterministic fallback follow-up chips tailored to attachments, domain, or code output.
   */
  private deriveContextualFollowUps(
    userPrompt: string,
    replyContent: string,
    domain: string,
    attachments: CopilotAttachmentDto[],
  ): string[] {
    if (attachments.length > 0) {
      const firstName = attachments[0].name;
      return [
        `Summarize key action items from ${firstName}`,
        `Turn ${firstName} into structured revision notes`,
        `Spot potential mistakes or improvements in ${firstName}`,
      ];
    }
    if (domain === 'GREETING') {
      return [
        'Check my upcoming classes & tasks today',
        'Review my attendance across enrolled courses',
        'Help me plan this week’s study priorities',
      ];
    }
    if (domain === 'CODING') {
      return [
        'Show edge cases and complexity breakdown',
        'Convert this into clean modular pseudocode / tests',
        'Quiz me with 3 interview-style questions on this',
      ];
    }
    if (domain === 'TIMETABLE') {
      return [
        'What are my classes for tomorrow?',
        'Suggest study blocks between today’s gaps',
        'Link active assignments to today’s lectures',
      ];
    }
    if (domain === 'FREELANCE') {
      return [
        'Draft a crisp cover proposal & milestone split',
        'Estimate fair pricing and delivery timeline',
        'Highlight technical risks for this gig',
      ];
    }
    const topicHint = userPrompt.replace(/[^\w\s-]/g, ' ').trim().split(/\s+/).slice(0, 5).join(' ');
    const label = topicHint.length >= 3 ? `"${topicHint}"` : 'this topic';
    if (replyContent.includes('```')) {
      return [
        `Walk through ${label} step by step`,
        `Add unit tests or error handling for ${label}`,
        `Compare alternative approaches for ${label}`,
      ];
    }
    return [
      `Break ${label} into a comparison table`,
      `Give me a concise 60-second revision sheet on ${label}`,
      `Test my understanding with 3 quick questions`,
    ];
  }

  /**
   * Uses Groq (preferred) or Gemini to synthesize 4 concise, profile-tailored starter prompt items.
   */
  private async generateAiSuggestionBatch(ctx: {
    branch: string;
    semester: number;
    role: string;
    skills: string[];
    institution: string;
    focus: string;
    seedOffset: number;
  }): Promise<CopilotSuggestionItem[]> {
    const prompt = `Generate 4 diverse, concise, practical starter prompts (max 85 chars each) for a university workspace assistant user.
Profile: role=${ctx.role}, branch=${ctx.branch}, semester=${ctx.semester}, institution=${ctx.institution}, skills=${ctx.skills.join(', ') || 'Software Engineering'}, focus=${ctx.focus || 'general productivity'}, variationSeed=${ctx.seedOffset}.
Return ONLY a valid JSON array of objects with keys: text, category, domain. Domain must be one of ACADEMICS, TIMETABLE, CODING, EXAMS, FREELANCE, CAMPUS_GENERAL.`;

    const key =
      process.env.GROQ_API_KEY ||
      process.env.GEMINI_API_KEY ||
      process.env.HUGGINGFACE_API_KEY ||
      '';
    if (!key) return [];

    let text = '';
    if (process.env.GROQ_API_KEY) {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
        },
        body: JSON.stringify({
          model: 'llama-3.1-8b-instant',
          messages: [{ role: 'user', content: prompt }],
          temperature: 0.75,
          max_tokens: 320,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        text = data.choices?.[0]?.message?.content || '';
      }
    } else if (process.env.GEMINI_API_KEY) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { temperature: 0.75, maxOutputTokens: 320 },
          }),
        },
      );
      if (res.ok) {
        const data = await res.json();
        text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
      }
    }

    // Extract the JSON array even if the model wraps it in markdown fences or extra text.
    const match = text.match(/\[[\s\S]*\]/);
    if (!match) return [];
    const parsed = JSON.parse(match[0]);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x) => x && typeof x.text === 'string' && x.text.trim().length > 6)
      .slice(0, 4)
      .map((x, idx) => ({
        id: `ai-sug-${ctx.seedOffset}-${idx}`,
        text: String(x.text).trim().slice(0, 96),
        category: String(x.category || 'Smart Prompt').slice(0, 24),
        domain: String(x.domain || 'CAMPUS_GENERAL').slice(0, 24),
        source: 'ai' as const,
      }));
  }

  /**
   * Routes a chat completion across OpenAI, Hugging Face, Groq, and Gemini based on explicit
   * provider selection, API key prefixes (`sk-`, `gsk_`, `hf_`), binary media attachments,
   * and system auto-cascade fallback rules.
   */
  private async executeLlm(opts: {
    provider: string;
    requestedModel?: string;
    apiKey: string;
    systemPrompt: string;
    userPrompt: string;
    history?: CopilotHistoryMessageDto[];
    attachments?: CopilotAttachmentDto[];
    enableGoogleSearch?: boolean;
  }): Promise<{
    text: string;
    modelUsed: string;
    webCitations?: Array<{ title: string; url: string }>;
  }> {
    const key = opts.apiKey?.trim();
    // Check whether any attachment carries binary media requiring multimodal vision/document APIs.
    const hasBinaryMedia = (opts.attachments || []).some(
      (a) =>
        Boolean(a.dataUrlOrBase64) &&
        (a.mimeType.startsWith('image/') ||
          a.mimeType === 'application/pdf' ||
          a.mimeType.startsWith('audio/') ||
          a.mimeType.startsWith('video/')),
    );

    // Keep the last 8 non-empty turns and normalize Gemini's 'model' role to OpenAI's 'assistant'.
    const historyMessages = (opts.history || [])
      .slice(-8)
      .filter((m) => m.content?.trim())
      .map((m) => ({
        role: m.role === 'model' || m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content.trim(),
      }));

    // Lazily fetch live web search snippets once per query for non-Gemini routes (Gemini uses native grounding).
    let cachedSearchContext: { summary: string; citations: Array<{ title: string; url: string }> } | null = null;
    const getWebSystemPrompt = async () => {
      if (!opts.enableGoogleSearch) {
        return { prompt: opts.systemPrompt, citations: [] as Array<{ title: string; url: string }> };
      }
      if (!cachedSearchContext) {
        const res = await fetchLiveWebSearchContext(opts.userPrompt);
        cachedSearchContext = {
          summary: res.summary,
          citations: res.sources.map((s) => ({ title: s.title, url: s.url })),
        };
      }
      return {
        prompt: cachedSearchContext.summary
          ? `${opts.systemPrompt}\n\nLive Web Search Results:\n${cachedSearchContext.summary}`
          : opts.systemPrompt,
        citations: cachedSearchContext.citations,
      };
    };

    // 1. OpenAI
    // Route explicit OpenAI requests or 'sk-' keys, attaching up to 4 images as data URLs.
    if (opts.provider === 'openai' || key?.startsWith('sk-')) {
      const model =
        opts.requestedModel && (opts.requestedModel.startsWith('gpt-') || opts.requestedModel.startsWith('o'))
          ? opts.requestedModel
          : 'gpt-4o-mini';

      const imageParts = (opts.attachments || [])
        .filter((a) => a.mimeType.startsWith('image/') && a.dataUrlOrBase64)
        .slice(0, 4)
        .map((a) => ({
          type: 'image_url',
          image_url: {
            url: a.dataUrlOrBase64!.startsWith('data:')
              ? a.dataUrlOrBase64!
              : `data:${a.mimeType};base64,${a.dataUrlOrBase64}`,
          },
        }));

      const userContent =
        imageParts.length > 0
          ? [{ type: 'text', text: opts.userPrompt }, ...imageParts]
          : opts.userPrompt;
      const webGrounded = await getWebSystemPrompt();

      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: webGrounded.prompt },
            ...historyMessages,
            { role: 'user', content: userContent },
          ],
          temperature: 0.3,
          max_tokens: 1400,
        }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(`OpenAI Error: ${errData?.error?.message || res.statusText}`);
      }

      const data = await res.json();
      return {
        text: data.choices?.[0]?.message?.content || 'No response generated.',
        modelUsed: model,
        webCitations: webGrounded.citations,
      };
    }

    // Prefer Hugging Face Vision / PDF extraction first when HUGGINGFACE_API_KEY is configured,
    // falling back to Gemini when HF is unset or fails
    // Why: Bypass Hugging Face here only when Gemini is configured as primary and not cooling down.
    if (opts.provider === 'system' && hasBinaryMedia) {
      const firstBinary = (opts.attachments || []).find(
        (a) =>
          Boolean(a.dataUrlOrBase64) &&
          (a.mimeType.startsWith('image/') ||
            a.mimeType === 'application/pdf' ||
            a.mimeType.startsWith('audio/') ||
            a.mimeType.startsWith('video/')),
      );
      const hfMediaKey = process.env.HUGGINGFACE_API_KEY?.trim();
      if (
        hfMediaKey &&
        firstBinary?.dataUrlOrBase64 &&
        (process.env.AI_PRIMARY_PROVIDER !== 'gemini' ||
          areAllGeminiDefaultsCooling(process.env.GEMINI_API_KEY))
      ) {
        try {
          const cleanB64 = firstBinary.dataUrlOrBase64
            .replace(/^data:.*?;base64,/, '')
            .replace(/[\r\n\s]/g, '');
          const webGrounded = await getWebSystemPrompt();
          const hfMediaRes = await callHuggingFaceVisionOrText({
            apiKey: hfMediaKey,
            prompt: opts.userPrompt,
            cleanBase64: cleanB64,
            mimeType: firstBinary.mimeType,
            systemPrompt: webGrounded.prompt,
          });
          if (hfMediaRes?.text) {
            return {
              text: hfMediaRes.text,
              modelUsed: hfMediaRes.modelUsed,
              webCitations: webGrounded.citations,
            };
          }
        } catch (hfErr) {
          this.logger.warn(
            `Primary HuggingFace binary media failed, trying Gemini fallback: ${hfErr instanceof Error ? hfErr.message : String(hfErr)}`,
          );
        }
      }
      if (process.env.GEMINI_API_KEY) {
        try {
          return await this.executeGemini(
            process.env.GEMINI_API_KEY,
            opts.systemPrompt,
            opts.userPrompt,
            opts.requestedModel,
            historyMessages,
            opts.attachments,
            Boolean(opts.enableGoogleSearch),
          );
        } catch (gemErr) {
          this.logger.warn(
            `Gemini binary media failed: ${gemErr instanceof Error ? gemErr.message : String(gemErr)}`,
          );
        }
      }
    }

    // 2. Groq Cloud
    // Route explicit Groq requests or 'gsk_' keys; iterate candidate models on deprecation errors, then fall back to Gemini.
    if (
      opts.provider === 'groq' ||
      (opts.provider === 'system' && key?.startsWith('gsk_'))
    ) {
      const candidateModels = await fetchAvailableGroqModels(key, {
        visionOnly: false,
        requestedModel: opts.requestedModel,
      });

      const webGrounded = await getWebSystemPrompt();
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
                { role: 'system', content: webGrounded.prompt },
                ...historyMessages,
                { role: 'user', content: opts.userPrompt },
              ],
              temperature: 0.25,
              max_tokens: 1400,
            }),
          });

          if (!res.ok) {
            const errData = await res.json().catch(() => null);
            const errMsg = errData?.error?.message || res.statusText;
            throw new Error(`Groq (${model}): ${errMsg}`);
          }

          const data = await res.json();
          const text = data.choices?.[0]?.message?.content;
          if (text) return { text, modelUsed: model, webCitations: webGrounded.citations };
        } catch (err: unknown) {
          lastGroqError = err instanceof Error ? err : new Error(String(err));
          // Retry the next candidate only if this model ID is unavailable/decommissioned; otherwise fail over.
          if (
            lastGroqError.message.includes('not found') ||
            lastGroqError.message.includes('does not exist') ||
            lastGroqError.message.includes('model_not_found') ||
            lastGroqError.message.includes('decommissioned')
          ) {
            continue;
          }
          break;
        }
      }

      if (process.env.GEMINI_API_KEY) {
        this.logger.warn('Groq failed, falling back to Google Gemini.');
        return this.executeGemini(
          process.env.GEMINI_API_KEY,
          opts.systemPrompt,
          opts.userPrompt,
          opts.requestedModel,
          historyMessages,
          opts.attachments,
          Boolean(opts.enableGoogleSearch),
        );
      }

      throw lastGroqError || new Error('No working Groq models available');
    }

    // 3. Hugging Face Inference Router
    // Route explicit Hugging Face requests or 'hf_' keys (using multimodal handler first if binary media is attached).
    if (opts.provider === 'huggingface' || key?.startsWith('hf_')) {
      const hfModels = await fetchAvailableHuggingFaceModels(key, {
        visionOnly: false,
        requestedModel: opts.requestedModel,
      });

      const webGrounded = await getWebSystemPrompt();
      if (hasBinaryMedia) {
        const firstBinary = (opts.attachments || []).find((a) => Boolean(a.dataUrlOrBase64));
        if (firstBinary?.dataUrlOrBase64) {
          const cleanB64 = firstBinary.dataUrlOrBase64
            .replace(/^data:.*?;base64,/, '')
            .replace(/[\r\n\s]/g, '');
          const hfMediaRes = await callHuggingFaceVisionOrText({
            apiKey: key,
            prompt: opts.userPrompt,
            cleanBase64: cleanB64,
            mimeType: firstBinary.mimeType,
            systemPrompt: webGrounded.prompt,
          });
          if (hfMediaRes?.text) {
            return {
              text: hfMediaRes.text,
              modelUsed: hfMediaRes.modelUsed,
              webCitations: webGrounded.citations,
            };
          }
        }
      }

      let lastHfErr: Error | null = null;
      for (const model of hfModels) {
        try {
          const res = await fetch('https://router.huggingface.co/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${key}`,
            },
            signal: AbortSignal.timeout(18000),
            body: JSON.stringify({
              model,
              messages: [
                { role: 'system', content: webGrounded.prompt },
                ...historyMessages,
                { role: 'user', content: opts.userPrompt },
              ],
              temperature: 0.25,
              max_tokens: 1400,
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
          if (generated) return { text: generated, modelUsed: model, webCitations: webGrounded.citations };
        } catch (err: unknown) {
          lastHfErr = err instanceof Error ? err : new Error(String(err));
        }
      }

      if (process.env.GEMINI_API_KEY) {
        try {
          return await this.executeGemini(
            process.env.GEMINI_API_KEY,
            opts.systemPrompt,
            opts.userPrompt,
            opts.requestedModel,
            historyMessages,
            opts.attachments,
            Boolean(opts.enableGoogleSearch),
          );
        } catch {
          // Fall through
        }
      }

      throw lastHfErr || new Error('HuggingFace Serverless inference failed');
    }

    // 4. System auto mode: prefer Hugging Face Router when HUGGINGFACE_API_KEY is configured
    // (or requestedModel uses HuggingFace org/model format), falling back to Gemini -> Groq.
    const geminiKey = key || process.env.GEMINI_API_KEY || '';
    const systemHfKey = process.env.HUGGINGFACE_API_KEY?.trim();
    // Step 4a: Try Hugging Face Router first when configured unless Gemini is primary and healthy.
    if (
      opts.provider === 'system' &&
      systemHfKey &&
      (opts.requestedModel?.includes('/') ||
        !geminiKey ||
        areAllGeminiDefaultsCooling(geminiKey) ||
        process.env.AI_PRIMARY_PROVIDER !== 'gemini')
    ) {
      try {
        const webGrounded = await getWebSystemPrompt();
        const hfRes = await callHuggingFaceChatCompletion({
          apiKey: systemHfKey,
          messages: [
            { role: 'system', content: webGrounded.prompt },
            ...historyMessages.map((m) => ({
              role: m.role as 'user' | 'assistant',
              content: m.content,
            })),
            { role: 'user', content: opts.userPrompt },
          ],
          requestedModel: opts.requestedModel?.includes('/') ? opts.requestedModel : undefined,
        });
        return {
          text: hfRes.text,
          modelUsed: hfRes.modelUsed,
          webCitations: webGrounded.citations,
        };
      } catch (hfErr) {
        this.logger.warn(
          `Primary HuggingFace chat failed in system mode, falling back to Gemini/Groq: ${hfErr instanceof Error ? hfErr.message : String(hfErr)}`,
        );
      }
    }

    // Step 4b: Try Google Gemini; rethrow immediately if caller explicitly requested 'gemini' instead of 'system'.
    if (geminiKey) {
      try {
        return await this.executeGemini(
          geminiKey,
          opts.systemPrompt,
          opts.userPrompt,
          opts.requestedModel,
          historyMessages,
          opts.attachments,
          Boolean(opts.enableGoogleSearch),
        );
      } catch (gemErr) {
        if (opts.provider !== 'system') {
          throw gemErr;
        }
        this.logger.warn(
          `Gemini failed in system mode, falling back to HuggingFace/Groq: ${gemErr instanceof Error ? gemErr.message : String(gemErr)}`,
        );
      }
    }

    // Step 4c: Secondary Hugging Face pass in system mode if Gemini was primary and failed.
    if (opts.provider === 'system' && systemHfKey) {
      const webGrounded = await getWebSystemPrompt();
      const hfRes = await callHuggingFaceChatCompletion({
        apiKey: systemHfKey,
        messages: [
          { role: 'system', content: webGrounded.prompt },
          ...historyMessages.map((m) => ({
            role: m.role as 'user' | 'assistant',
            content: m.content,
          })),
          { role: 'user', content: opts.userPrompt },
        ],
        requestedModel: opts.requestedModel,
      });
      return {
        text: hfRes.text,
        modelUsed: hfRes.modelUsed,
        webCitations: webGrounded.citations,
      };
    }

    // Step 4d: Final server fallback to Groq Cloud in system mode.
    const fallbackGroqKey = process.env.GROQ_API_KEY?.trim();
    if (opts.provider === 'system' && fallbackGroqKey) {
      const webGrounded = await getWebSystemPrompt();
      const groqRes = await callGroqChatCompletion({
        apiKey: fallbackGroqKey,
        messages: [
          { role: 'system', content: webGrounded.prompt },
          ...historyMessages.map((m) => ({
            role: m.role as 'user' | 'assistant',
            content: m.content,
          })),
          { role: 'user', content: opts.userPrompt },
        ],
        requestedModel: opts.requestedModel,
      });
      return {
        text: groqRes.text,
        modelUsed: groqRes.modelUsed,
        webCitations: webGrounded.citations,
      };
    }

    throw new Error('No AI provider API key found. Please configure a key in the Model Engine panel.');
  }

  /**
   * Calls the Google Gemini `generateContent` REST API with model fallback, inline multimodal
   * attachments (`inlineData`), optional Google Search grounding, and failure cooldown tracking.
   */
  private async executeGemini(
    apiKey: string,
    systemPrompt: string,
    userPrompt: string,
    requestedModel?: string,
    history: Array<{ role: string; content: string }> = [],
    attachments: CopilotAttachmentDto[] = [],
    enableGoogleSearch = true,
  ): Promise<{
    text: string;
    modelUsed: string;
    webCitations?: Array<{ title: string; url: string }>;
  }> {
    // Step 1: Load ordered Gemini candidate models and prepare up to 4 inline multimodal attachments.
    const candidateModels = getCachedOrDefaultGeminiModels(apiKey, requestedModel);
    const triedModels = new Set<string>();

    const inlineParts: Array<{ inlineData: { mimeType: string; data: string } }> = [];
    for (const att of attachments.slice(0, 4)) {
      if (!att.dataUrlOrBase64) continue;
      let rawBase64 = att.dataUrlOrBase64;
      let resolvedMime = att.mimeType || 'application/octet-stream';

      const dataUrlMatch = rawBase64.match(/^data:([^;]+);base64,(.+)$/s);
      if (dataUrlMatch) {
        resolvedMime = dataUrlMatch[1];
        rawBase64 = dataUrlMatch[2];
      }

      // Gemini inlineData supports images, PDFs, and audio natively (video frames sent as image/jpeg data URLs)
      if (
        resolvedMime.startsWith('image/') ||
        resolvedMime === 'application/pdf' ||
        resolvedMime.startsWith('audio/')
      ) {
        inlineParts.push({
          inlineData: {
            mimeType: resolvedMime,
            data: rawBase64,
          },
        });
      }
    }

    // Step 2: Build Gemini conversation contents (system instructions + history + prompt/media parts).
    const geminiContents: Array<{
      role: 'user' | 'model';
      parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
    }> = [
      {
        role: 'user',
        parts: [{ text: systemPrompt }],
      },
      ...history.map((h) => ({
        role: (h.role === 'assistant' || h.role === 'model' ? 'model' : 'user') as 'user' | 'model',
        parts: [{ text: h.content }],
      })),
      {
        role: 'user',
        parts: [{ text: `User Question: ${userPrompt}` }, ...inlineParts],
      },
    ];

    let lastError: Error | null = null;

    // Step 3: Try each unique candidate model, optionally attempting Google Search grounding first.
    for (let i = 0; i < candidateModels.length; i += 1) {
      const model = candidateModels[i];
      if (triedModels.has(model)) continue;
      triedModels.add(model);
      const baseBody: Record<string, unknown> = {
        contents: geminiContents,
        generationConfig: {
          maxOutputTokens: 1600,
          // Omit explicit temperature when the model is 'gemini-4-argon'.
          ...(model !== 'gemini-4-argon' ? { temperature: 0.25 } : {}),
        },
      };
      // Try with native google_search grounding first, then fall back to ungrounded baseBody if rejected.
      const payloads = enableGoogleSearch
        ? [{ ...baseBody, tools: [{ google_search: {} }] }, baseBody]
        : [baseBody];

      for (const bodyPayload of payloads) {
        try {
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
          const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(16000),
            body: JSON.stringify(bodyPayload),
          });

          if (!response.ok) {
            const errorData = await response.json().catch(() => null);
            const errorMessage = errorData?.error?.message || response.statusText;
            lastError = new Error(`Gemini (${model}): ${errorMessage}`);
            // Auth/permission errors apply to the API key itself, so stop rather than retrying other models.
            if (response.status === 401 || response.status === 403) {
              throw lastError;
            }
            this.logger.warn(lastError.message);
            // Retry the same model without google_search tools if a 400 indicates tool rejection.
            if ('tools' in bodyPayload && response.status === 400) {
              continue;
            }
            // Mark model failure for cooldown; after the first failure, dynamically discover extra enabled models.
            markGeminiModelResult(apiKey, model, false, response.status);
            if (triedModels.size === 1) {
              const discovered = await fetchAvailableGeminiModels(apiKey).catch(() => []);
              for (const extra of discovered) {
                if (!candidateModels.includes(extra)) candidateModels.push(extra);
              }
            }
            break;
          }

          const data = await response.json();
          const generatedText = data.candidates?.[0]?.content?.parts
            ?.map((part: { text?: string }) => part.text || '')
            .join('')
            .trim();

          if (generatedText) {
            markGeminiModelResult(apiKey, model, true, response.status);
            // Extract up to 4 grounded web citation links when Gemini returns groundingChunks.
            const rawChunks =
              data.candidates?.[0]?.groundingMetadata?.groundingChunks;
            const webCitations = Array.isArray(rawChunks)
              ? rawChunks
                  .map((c: any) =>
                    c?.web?.uri
                      ? {
                          title: String(c.web.title || 'Web Source').slice(0, 80),
                          url: String(c.web.uri),
                        }
                      : null,
                  )
                  .filter((item): item is { title: string; url: string } => Boolean(item))
                  .slice(0, 4)
              : undefined;
            this.logger.log(`Gemini response generated using ${model}`);
            return { text: generatedText, modelUsed: model, webCitations };
          }

          lastError = new Error(`Gemini (${model}) returned an empty response.`);
        } catch (error) {
          if (error instanceof Error) {
            lastError = error;
            if (error.message.includes('401') || error.message.includes('403')) {
              throw error;
            }
          }
          break;
        }
      }
    }

    throw lastError || new Error('All Gemini models failed.');
  }
}
