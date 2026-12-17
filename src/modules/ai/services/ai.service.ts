/**
 * @file ai.service.ts
 * @description Core AI orchestration service for Northstar Campus: capability audits, BYO API key
 * verification, multi-provider chat routing, live web search grounding, and deterministic local fallback.
 * @architecture Provided and exported by `AiModule`; invoked by `AiController` (`/ai/*`).
 * Delegates model discovery, cooldown caching, IST clock sync, and HTTP provider calls to `ai-time-gateway.util.ts`.
 */
import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { ChatMessageItemDto } from '../dto/ai.dto.js';
import {
  areAllGeminiDefaultsCooling,
  callGroqChatCompletion,
  callHuggingFaceChatCompletion,
  fetchAvailableGeminiModels,
  fetchAvailableGroqModels,
  fetchAvailableHuggingFaceModels,
  fetchLiveWebSearchContext,
  getCachedOrDefaultGeminiModels,
  getLiveCurrentDateContext,
  markGeminiModelResult,
  shouldUseWebSearch,
} from '../utils/ai-time-gateway.util.js';

/**
 * Orchestrates Atlas AI chat requests, API key validation, and non-secret capability checks.
 */
@Injectable()
export class AiService {
  /** NestJS logger scoped to AiService warnings and provider fallback diagnostics. */
  private readonly logger = new Logger(AiService.name);

  /**
   * Audits which AI providers, storage backends, and campus integrations are configured on the server.
   * Returns only boolean flags and live model IDs—never exposes raw API keys or secrets.
   */
  async getCapabilities() {
    // Step 1: Check environment flags for storage, OAuth, outbound mail, and LiveKit configuration.
    const r2Configured = Boolean(
      (process.env.R2_ENDPOINT || process.env.S3_ENDPOINT) &&
        (process.env.R2_BUCKET || process.env.S3_BUCKET) &&
        (process.env.R2_ACCESS_KEY_ID || process.env.S3_ACCESS_KEY_ID) &&
        (process.env.R2_SECRET_ACCESS_KEY || process.env.S3_SECRET_ACCESS_KEY),
    );
    const cloudinaryConfigured = Boolean(
      process.env.CLOUDINARY_CLOUD_NAME &&
        process.env.CLOUDINARY_API_KEY &&
        process.env.CLOUDINARY_API_SECRET,
    );
    const gmailClientConfigured = Boolean(
      process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET,
    );
    const mailConfigured = Boolean(
      process.env.SMTP_HOST ||
        process.env.RESEND_API_KEY ||
        process.env.SENDGRID_API_KEY ||
        (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD),
    );
    const livekitConfigured = Boolean(
      process.env.LIVEKIT_URL &&
        process.env.LIVEKIT_API_KEY &&
        process.env.LIVEKIT_API_SECRET,
    );

    // Step 2: Query live model catalogs concurrently; Promise.allSettled prevents one timeout from breaking the audit.
    const geminiServerKey = process.env.GEMINI_API_KEY?.trim() || '';
    const groqServerKey = process.env.GROQ_API_KEY?.trim() || '';
    const hfServerKey = process.env.HUGGINGFACE_API_KEY?.trim() || '';
    const [geminiModelsRes, groqModelsRes, hfModelsRes] = await Promise.allSettled([
      geminiServerKey ? fetchAvailableGeminiModels(geminiServerKey) : Promise.resolve([]),
      groqServerKey ? fetchAvailableGroqModels(groqServerKey) : Promise.resolve([]),
      hfServerKey ? fetchAvailableHuggingFaceModels(hfServerKey) : Promise.resolve([]),
    ]);

    // Step 3: Assemble a non-secret status summary for the client UI.
    return {
      aiProviders: {
        gemini: Boolean(geminiServerKey),
        groq: Boolean(groqServerKey),
        huggingface: Boolean(hfServerKey),
        openai: Boolean(process.env.OPENAI_API_KEY?.trim()),
      },
      liveModels: {
        gemini: geminiModelsRes.status === 'fulfilled' ? geminiModelsRes.value : [],
        groq: groqModelsRes.status === 'fulfilled' ? groqModelsRes.value : [],
        huggingface: hfModelsRes.status === 'fulfilled' ? hfModelsRes.value : [],
      },
      searchAndTime: {
        googleSearchGrounding: Boolean(geminiServerKey),
        duckDuckGoAndWikipediaFallback: true,
        googleClockSync: true,
      },
      storage: {
        activeProvider: r2Configured
          ? 'r2_s3'
          : cloudinaryConfigured
            ? 'cloudinary+postgres_pdf'
            : 'postgres_db',
        r2Configured,
        cloudinaryConfigured,
        postgresFileBackup: true,
        authenticatedPdfProxy: true,
      },
      integrations: {
        campusMailOAuth: gmailClientConfigured,
        googleDriveSync: gmailClientConfigured,
        outboundEmail: mailConfigured,
        livekitAudioVideo: livekitConfigured,
        razorpay: Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
        cashfree: Boolean(process.env.CASHFREE_APP_ID && process.env.CASHFREE_SECRET_KEY),
        turnstileCaptcha: Boolean(process.env.TURNSTILE_SECRET_KEY),
        sentryMonitoring: Boolean(process.env.SENTRY_DSN),
      },
      checkedAt: new Date().toISOString(),
    };
  }

  /**
   * Verifies a user-supplied API key against its matching provider (`gsk_` = Groq, `hf_` = HuggingFace,
   * `sk-` = OpenAI, otherwise Google Gemini) using a lightweight live request with a 7s timeout.
   */
  async validateApiKey(keyToTest: string): Promise<{
    valid: boolean;
    status: number;
    message: string;
  }> {
    // Step 1: Trim whitespace and reject empty input before making any outbound HTTP requests.
    const cleanKey = (keyToTest || '').trim();
    if (!cleanKey) {
      return { valid: false, status: 400, message: 'API key is required.' };
    }

    try {
      // Groq key test
      if (cleanKey.startsWith('gsk_')) {
        const res = await fetch('https://api.groq.com/openai/v1/models', {
          headers: { Authorization: `Bearer ${cleanKey}` },
          signal: AbortSignal.timeout(7000),
        });
        if (res.ok) {
          return { valid: true, status: 200, message: 'Groq API key is valid and active.' };
        }
        const err = (await res.json().catch(() => ({}))) as any;
        return {
          valid: false,
          status: res.status,
          message: err?.error?.message || `Groq validation failed (${res.status})`,
        };
      }

      // HuggingFace token test
      if (cleanKey.startsWith('hf_')) {
        const res = await fetch('https://huggingface.co/api/whoami-v2', {
          headers: { Authorization: `Bearer ${cleanKey}` },
          signal: AbortSignal.timeout(7000),
        });
        if (res.ok) {
          return {
            valid: true,
            status: 200,
            message: 'Hugging Face access token is valid.',
          };
        }
        return {
          valid: false,
          status: res.status,
          message: `Hugging Face validation failed (${res.status})`,
        };
      }

      // OpenAI token test
      if (cleanKey.startsWith('sk-')) {
        const res = await fetch('https://api.openai.com/v1/models', {
          headers: { Authorization: `Bearer ${cleanKey}` },
          signal: AbortSignal.timeout(7000),
        });
        if (res.ok) {
          return { valid: true, status: 200, message: 'OpenAI API key is valid.' };
        }
        const err = (await res.json().catch(() => ({}))) as any;
        return {
          valid: false,
          status: res.status,
          message: err?.error?.message || `OpenAI validation failed (${res.status})`,
        };
      }

      // Google Gemini key test — query live /v1beta/models first, then probe up to 2 responsive models
      const modelsToProbe = (await fetchAvailableGeminiModels(cleanKey)).slice(0, 2);
      let lastStatus = 400;
      let lastMessage = 'Invalid Google AI Studio key.';

      for (const model of modelsToProbe) {
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${cleanKey}`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': cleanKey,
            },
            signal: AbortSignal.timeout(7000),
            body: JSON.stringify({
              contents: [{ parts: [{ text: 'Reply with OK' }] }],
              generationConfig: { maxOutputTokens: 8 },
            }),
          },
        );
        const data = (await response.json().catch(() => ({}))) as any;
        if (response.ok && !data.error) {
          return {
            valid: true,
            status: 200,
            message: `Google AI Studio API Key verified cleanly (${model}).`,
          };
        }
        lastStatus = response.status;
        lastMessage = data?.error?.message || lastMessage;
        // 429 on one free model still indicates the key syntax is valid; continue probing lighter tier
        // Why: 400/401/403 indicate an invalid or unauthorized key across all models, so stop probing early.
        if (response.status === 400 || response.status === 401 || response.status === 403) {
          break;
        }
      }

      return {
        valid: false,
        status: lastStatus,
        message: lastMessage,
      };
    } catch (error) {
      // Why: Convert network errors or AbortSignal timeouts into a structured validation result.
      return {
        valid: false,
        status: 500,
        message: `Validation network error: ${String(error)}`,
      };
    }
  }

  /**
   * Builds a deterministic fallback answer (greetings, synced IST date/time, or summarized screen context)
   * when upstream AI providers are busy or rate-limited.
   */
  private buildSmartLocalFallback(
    messages: ChatMessageItemDto[],
    pageContext?: string,
    dateMeta?: { istFormatted: string; weekday: string; isoDate: string },
  ): string {
    // Extract the latest user prompt to match lightweight local fallback rules.
    const lastUserMsg =
      [...messages].reverse().find((m) => m.role === 'user')?.content?.trim() || '';
    const q = lastUserMsg.toLowerCase();

    // Branch 1: Reply warmly to greetings with the synced IST date.
    if (/^(hi+|hello+|hey+|hii+|yo+|sup|good (morning|afternoon|evening))\b/i.test(q)) {
      return `Hi! Today is **${dateMeta?.istFormatted || new Date().toDateString()}**.\n\nHow can I help with your classes, subjects, exams, or notices?`;
    }

    // Branch 2: Answer pure date/day/time queries directly without needing an LLM call.
    if (/\b(date|day|today|time)\b/i.test(q) && !/\b(exam|class|schedule|assignment)\b/i.test(q)) {
      return `Today is **${dateMeta?.istFormatted || new Date().toDateString()}** (${dateMeta?.isoDate || ''}).`;
    }

    // Branch 3: Summarize up to 12 lines of the user's live screen context when available.
    if (pageContext && pageContext.trim().length > 0) {
      const compactLines = pageContext
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 12)
        .map((l) => `- ${l}`)
        .join('\n');
      return [
        `Here is the live information currently on your screen (**${dateMeta?.weekday || 'Today'}**):`,
        '',
        compactLines,
      ].join('\n');
    }

    // Branch 4: Default guidance when quota is exhausted and no screen context was supplied.
    return `I'm ready to help, and live AI quota is currently busy — please ask a specific question about today's classes, exams, assignments, or notices, or add a personal Gemini/Groq key in Settings.`;
  }

  /**
   * Generates an Atlas AI chat reply across BYO and server-side providers with live IST date context,
   * optional screen/campus context, lazy web search grounding, and cross-provider fallbacks.
   */
  async chat(
    messages: ChatMessageItemDto[],
    requestedModel = 'gemini-2.5-flash',
    thinkingLevel: 'low' | 'medium' | 'high' = 'low',
    modelName = 'Gemini 2.5 Flash',
    customApiKey?: string,
    pageContext?: string,
    campusFacts?: string,
  ): Promise<string> {
    // Step 1: Partition an optional user ("BYO") key by prefix so it overrides only the matching provider.
    const cleanCustomKey = (customApiKey || '').trim();
    const geminiKey =
      (cleanCustomKey && !cleanCustomKey.startsWith('gsk_') && !cleanCustomKey.startsWith('hf_') && !cleanCustomKey.startsWith('sk-')
        ? cleanCustomKey
        : process.env.GEMINI_API_KEY || ''
      ).trim();
    const groqKey = (cleanCustomKey.startsWith('gsk_') ? cleanCustomKey : process.env.GROQ_API_KEY || '').trim();
    const hfKey = (cleanCustomKey.startsWith('hf_') ? cleanCustomKey : process.env.HUGGINGFACE_API_KEY || '').trim();

    // Step 2: Sync current IST date/time and construct the grounded system prompt.
    const dateMeta = await getLiveCurrentDateContext();

    const systemInstruction = `You are Atlas AI — a crisp, accurate university assistant for Northstar Campus.
Current Real-World Date & Time (IST): ${dateMeta.istFormatted} (ISO Date: ${dateMeta.isoDate}, Weekday: ${dateMeta.weekday}).

Response Style Rules:
- Answer ONLY what the user specifically asked, concisely and directly like ChatGPT or Gemini.
- NEVER dump unrequested sections (do not list attendance, exams, or notices unless relevant to the user's question).
- For greetings ("hi", "hello"), reply warmly in 1–2 short sentences and offer quick help.
- Format multi-point answers, schedules, dates, and comparisons using clean Markdown headings, bullet lists, or compact Markdown tables.
- Read the live screen context and campus database snapshot below carefully; rely only on verified data from it and do not invent missing facts.${
      pageContext ? `\n\n--- LIVE SCREEN CONTEXT ---\n${pageContext.slice(0, 6000)}` : ''
    }${campusFacts ? `\n\n--- CAMPUS DATABASE ---\n${campusFacts.slice(0, 3000)}` : ''}`;

    // Step 3: Keep the latest 14 turns, normalize 'model' -> 'assistant', and decide if web search helps.
    const chatTurns = messages.slice(-14).map((m) => ({
      role: (m.role === 'model' || m.role === 'assistant' ? 'assistant' : 'user') as
        | 'user'
        | 'assistant',
      content: m.content,
    }));
    const lastUserQuery =
      [...chatTurns].reverse().find((m) => m.role === 'user')?.content || '';
    const enableWebSearch = shouldUseWebSearch(lastUserQuery);

    // Why: Cache web search snippets lazily on first call so fallback providers reuse the same lookup.
    let cachedSearchContext: string | null = null;
    const getWebSystemInstruction = async () => {
      if (!enableWebSearch) return systemInstruction;
      if (cachedSearchContext === null) {
        const webRes = await fetchLiveWebSearchContext(lastUserQuery);
        cachedSearchContext = webRes.summary;
      }
      return cachedSearchContext
        ? `${systemInstruction}\n\n--- LIVE WEB SEARCH RESULTS ---\n${cachedSearchContext}`
        : systemInstruction;
    };

    // 1. Direct BYO Groq or HuggingFace key if explicitly provided
    if (cleanCustomKey.startsWith('gsk_') && groqKey) {
      try {
        const res = await callGroqChatCompletion({
          apiKey: groqKey,
          messages: [
            { role: 'system', content: await getWebSystemInstruction() },
            ...chatTurns,
          ],
        });
        return res.text;
      } catch (err) {
        this.logger.warn(`BYO Groq failed: ${String(err)}`);
      }
    }

    if (cleanCustomKey.startsWith('hf_') && hfKey) {
      try {
        const res = await callHuggingFaceChatCompletion({
          apiKey: hfKey,
          messages: [
            { role: 'system', content: await getWebSystemInstruction() },
            ...chatTurns,
          ],
        });
        return res.text;
      } catch (err) {
        this.logger.warn(`BYO HuggingFace failed: ${String(err)}`);
      }
    }

    // Direct BYO OpenAI key path when caller supplies an `sk-` token
    if (cleanCustomKey.startsWith('sk-')) {
      try {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cleanCustomKey}`,
          },
          signal: AbortSignal.timeout(16000),
          body: JSON.stringify({
            model: 'gpt-4o-mini',
            temperature: 0.3,
            max_tokens: 1500,
            messages: [
              { role: 'system', content: await getWebSystemInstruction() },
              ...chatTurns,
            ],
          }),
        });
        const data = (await res.json().catch(() => ({}))) as any;
        const text = data?.choices?.[0]?.message?.content;
        if (res.ok && typeof text === 'string' && text.trim()) {
          return text.trim();
        }
        this.logger.warn(`BYO OpenAI returned ${res.status}: ${data?.error?.message || res.statusText}`);
      } catch (err) {
        this.logger.warn(`BYO OpenAI failed: ${String(err)}`);
      }
    }

    // 1.5. Prefer Hugging Face Router automatically when HUGGINGFACE_API_KEY is configured
    // (unless caller provided a BYO Gemini key that isn't cooling down)
    // Why: Custom keys without gsk_/hf_/sk- prefixes are treated as BYO Gemini keys.
    const hasByoGemini = Boolean(
      cleanCustomKey &&
        !cleanCustomKey.startsWith('gsk_') &&
        !cleanCustomKey.startsWith('hf_') &&
        !cleanCustomKey.startsWith('sk-'),
    );
    if (
      hfKey &&
      !hasByoGemini &&
      (requestedModel.includes('/') ||
        !geminiKey ||
        areAllGeminiDefaultsCooling(geminiKey) ||
        process.env.AI_PRIMARY_PROVIDER !== 'gemini')
    ) {
      try {
        const res = await callHuggingFaceChatCompletion({
          apiKey: hfKey,
          messages: [
            { role: 'system', content: await getWebSystemInstruction() },
            ...chatTurns,
          ],
          requestedModel: requestedModel.includes('/') ? requestedModel : undefined,
        });
        return res.text;
      } catch (err) {
        this.logger.warn(
          `Primary HuggingFace chat failed, trying Gemini/Groq fallback: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // 2. Gemini candidate cascade (prioritizes cached responsive model, then dynamically discovers live models on failure)
    if (geminiKey) {
      // Step 4: Build Gemini's candidate order and convert turns to Gemini's `{ role: 'model' | 'user', parts }` schema.
      const candidateModels = getCachedOrDefaultGeminiModels(geminiKey, requestedModel);
      const triedModels = new Set<string>();
      const formattedContents = chatTurns.map((msg) => ({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: msg.content }],
      }));

      const generationConfig: Record<string, unknown> = {
        temperature: 0.3,
        maxOutputTokens: 2048,
      };

      // Why: Only Gemini 2.5 models accept `thinkingConfig`; scale token budget by requested thinkingLevel.
      const thinkingBudget =
        thinkingLevel === 'high' ? 2048 : thinkingLevel === 'medium' ? 1024 : 0;

      for (let i = 0; i < candidateModels.length; i += 1) {
        const endpointModel = candidateModels[i];
        if (triedModels.has(endpointModel)) continue;
        triedModels.add(endpointModel);
        const basePayload: Record<string, unknown> = {
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: formattedContents,
          generationConfig: endpointModel.startsWith('gemini-2.5')
            ? { ...generationConfig, thinkingConfig: { thinkingBudget } }
            : generationConfig,
        };
        // Try Google Search grounding first when warranted, falling back to plain generation if unsupported.
        const payloads = enableWebSearch
          ? [{ ...basePayload, tools: [{ google_search: {} }] }, basePayload]
          : [basePayload];

        for (const payloadBody of payloads) {
          try {
            const response = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/${endpointModel}:generateContent?key=${geminiKey}`,
              {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  'x-goog-api-key': geminiKey,
                },
                signal: AbortSignal.timeout(16000),
                body: JSON.stringify(payloadBody),
              },
            );
            const data = (await response.json().catch(() => ({}))) as any;
            if (!response.ok || data.error) {
              const errMsg = data?.error?.message || response.statusText;
              this.logger.warn(
                `Gemini [${modelName}/${endpointModel}] returned ${response.status}: ${errMsg}`,
              );
              // Why: If a model rejects the `google_search` tool with HTTP 400, retry the same model without tools.
              if ('tools' in payloadBody && response.status === 400) {
                continue;
              }
              // Record cooldown for this model, and after the first failure dynamically append live models from the key.
              markGeminiModelResult(geminiKey, endpointModel, false, response.status);
              if (triedModels.size === 1) {
                const liveExtras = await fetchAvailableGeminiModels(geminiKey).catch(() => []);
                for (const extra of liveExtras) {
                  if (!candidateModels.includes(extra)) candidateModels.push(extra);
                }
              }
              break;
            }
            const replyText = data.candidates?.[0]?.content?.parts
              ?.map((p: any) => p.text)
              .filter(Boolean)
              .join('');
            if (replyText) {
              markGeminiModelResult(geminiKey, endpointModel, true, response.status);
              // Append up to 3 grounded web citations when Google Search returned sources not already linked in text.
              const chunks =
                data.candidates?.[0]?.groundingMetadata?.groundingChunks;
              const webLinks = Array.isArray(chunks)
                ? chunks
                    .map((c: any) =>
                      c?.web?.uri
                        ? `[${c.web.title || 'Source'}](${c.web.uri})`
                        : null,
                    )
                    .filter(Boolean)
                    .slice(0, 3)
                : [];
              if (webLinks.length > 0 && !replyText.includes('http')) {
                return `${replyText}\n\n**Sources:** ${webLinks.join(' · ')}`;
              }
              return replyText;
            }
          } catch (err) {
            this.logger.warn(`Gemini fetch failed (${endpointModel}): ${String(err)}`);
            break;
          }
        }
      }
    }

    // 3. Automatic server-side Groq fallback with live web search context
    if (groqKey) {
      try {
        const res = await callGroqChatCompletion({
          apiKey: groqKey,
          messages: [
            { role: 'system', content: await getWebSystemInstruction() },
            ...chatTurns,
          ],
        });
        return res.text;
      } catch (err) {
        this.logger.warn(`Server Groq fallback failed: ${String(err)}`);
      }
    }

    // 4. Automatic server-side HuggingFace fallback with live web search context
    if (hfKey) {
      try {
        const res = await callHuggingFaceChatCompletion({
          apiKey: hfKey,
          messages: [
            { role: 'system', content: await getWebSystemInstruction() },
            ...chatTurns,
          ],
        });
        return res.text;
      } catch (err) {
        this.logger.warn(`Server HuggingFace fallback failed: ${String(err)}`);
      }
    }

    // 5. Never throw HTTP 429/500 back to the UI if local live fallback can answer cleanly
    // Why: Only throw 500 if zero API keys exist at all; exhausted keys fall through to local fallback.
    if (!geminiKey && !groqKey && !hfKey) {
      throw new InternalServerErrorException(
        'No AI API key configured on server. Please add a Gemini or Groq key.',
      );
    }

    return this.buildSmartLocalFallback(messages, pageContext, dateMeta);
  }
}
