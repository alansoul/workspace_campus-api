export const GEMINI_SAFE_MODEL_CASCADE = [
  'gemini-2.5-flash',
  'gemini-3.8-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
] as const;

const LEGACY_GEMINI_MAP: Record<string, string> = {
  auto: 'gemini-2.5-flash',
  '3.5-flash-lite': 'gemini-2.5-flash-lite',
  'gemini-3.5-flash-lite': 'gemini-2.5-flash-lite',
  'gemini-3.5-flash': 'gemini-2.5-flash',
  '3.8-flash': 'gemini-3.8-flash',
  'gemini-3.8-flash': 'gemini-3.8-flash',
  '3.1-pro': 'gemini-3.8-flash',
  'gemini-3.1-pro': 'gemini-3.8-flash',
  'gemini-3.1-pro-preview': 'gemini-3.8-flash',
  '4-argon': 'gemini-2.5-flash',
  'gemini-4-argon': 'gemini-2.5-flash',
  '2.5-flash': 'gemini-2.5-flash',
  '2.5-flash-lite': 'gemini-2.5-flash-lite',
  '2.0-flash': 'gemini-2.0-flash',
  '2.5-pro': 'gemini-3.8-flash',
  'gemini-2.5-pro': 'gemini-3.8-flash',
};

export function resolveGeminiModelId(requested?: string | null): string {
  const raw = (requested || '').trim();
  if (!raw) return 'gemini-2.5-flash';
  const mapped = LEGACY_GEMINI_MAP[raw.toLowerCase()];
  if (mapped) return mapped;
  if (raw.startsWith('gemini-')) return raw;
  return 'gemini-2.5-flash';
}

export function buildGeminiCandidateList(requested?: string | null): string[] {
  const primary = resolveGeminiModelId(requested);
  return [primary, ...GEMINI_SAFE_MODEL_CASCADE.filter((m) => m !== primary)];
}

let cachedTimeOffsetMs = 0;
let lastGoogleClockSyncMs = 0;

/**
 * Returns authoritative live date/time (IST & ISO), optionally aligned against
 * Google's HTTP Date header once per hour with sub-second timeout fallback.
 */
export async function getLiveCurrentDateContext(): Promise<{
  now: Date;
  istFormatted: string;
  weekday: string;
  isoDate: string;
}> {
  const nowRaw = Date.now();
  if (nowRaw - lastGoogleClockSyncMs > 60 * 60 * 1000) {
    lastGoogleClockSyncMs = nowRaw;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 1200);
      const res = await fetch('https://www.google.com/generate_204', {
        method: 'HEAD',
        signal: controller.signal,
      });
      clearTimeout(timeout);
      const headerDate = res.headers.get('date');
      if (headerDate) {
        const remoteMs = Date.parse(headerDate);
        if (Number.isFinite(remoteMs)) {
          cachedTimeOffsetMs = remoteMs - Date.now();
        }
      }
    } catch {
      // Keep local host clock when offline or outbound HEAD is blocked
    }
  }

  const synced = new Date(Date.now() + cachedTimeOffsetMs);
  const istFormatted = new Intl.DateTimeFormat('en-IN', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  }).format(synced);

  const weekday = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    timeZone: 'Asia/Kolkata',
  }).format(synced);

  const isoDate = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'Asia/Kolkata',
  }).format(synced);

  return { now: synced, istFormatted, weekday, isoDate };
}

export interface ChatTurnMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export async function callGroqChatCompletion(params: {
  apiKey: string;
  messages: ChatTurnMessage[];
  requestedModel?: string | null;
  temperature?: number;
  maxTokens?: number;
}): Promise<{ text: string; modelUsed: string }> {
  const defaults = [
    'llama-3.3-70b-versatile',
    'llama-3.1-8b-instant',
    'openai/gpt-oss-120b',
  ];
  const candidateModels =
    params.requestedModel &&
    params.requestedModel !== 'auto' &&
    !params.requestedModel.startsWith('gemini-') &&
    !params.requestedModel.includes('/')
      ? [
          params.requestedModel,
          ...defaults.filter((m) => m !== params.requestedModel),
        ]
      : defaults;

  let lastErr: Error | null = null;
  for (const model of candidateModels) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: params.messages,
          temperature: params.temperature ?? 0.25,
          max_tokens: params.maxTokens ?? 1400,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(`Groq (${model}): ${errData?.error?.message || res.statusText}`);
      }
      const data = (await res.json()) as any;
      const text = data?.choices?.[0]?.message?.content;
      if (text) return { text, modelUsed: model };
    } catch (err: unknown) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastErr || new Error('No working Groq models available.');
}

export interface WebSearchSnippet {
  title: string;
  url: string;
  snippet: string;
}

export function shouldUseWebSearch(query: string): boolean {
  const q = (query || '').trim().toLowerCase();
  if (!q || q.length < 4) return false;
  if (/^(hi|hello|hey|yo|sup|good morning|good evening|good afternoon|thanks|thank you|ok|okay)[!. ]*$/i.test(q)) {
    return false;
  }
  return true;
}

function stripHtmlTags(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Fetches concise live web snippets (DuckDuckGo Instant Answer + Wikipedia Search)
 * within a strict 2.8s budget so Groq/HuggingFace and fallback paths can ground answers.
 */
export async function fetchLiveWebSearchContext(query: string): Promise<{
  summary: string;
  sources: WebSearchSnippet[];
}> {
  const cleanQuery = (query || '').trim().slice(0, 260);
  if (!cleanQuery || !shouldUseWebSearch(cleanQuery)) {
    return { summary: '', sources: [] };
  }

  const sources: WebSearchSnippet[] = [];

  const ddgPromise = (async () => {
    try {
      const res = await fetch(
        `https://api.duckduckgo.com/?q=${encodeURIComponent(cleanQuery)}&format=json&no_html=1&skip_disambig=1`,
        { signal: AbortSignal.timeout(2600) },
      );
      if (!res.ok) return;
      const data = (await res.json()) as any;
      if (data?.AbstractText) {
        sources.push({
          title: data.Heading || 'Web Reference',
          url: data.AbstractURL || 'https://duckduckgo.com',
          snippet: String(data.AbstractText).slice(0, 420),
        });
      }
      if (Array.isArray(data?.RelatedTopics)) {
        for (const item of data.RelatedTopics.slice(0, 3)) {
          if (item?.Text && item?.FirstURL) {
            sources.push({
              title: String(item.Text).split(' - ')[0].slice(0, 80),
              url: String(item.FirstURL),
              snippet: String(item.Text).slice(0, 280),
            });
          }
        }
      }
    } catch {
      // Ignore upstream search timeout
    }
  })();

  const wikiPromise = (async () => {
    try {
      const res = await fetch(
        `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(cleanQuery)}&srlimit=3&utf8=&format=json`,
        { signal: AbortSignal.timeout(2600) },
      );
      if (!res.ok) return;
      const data = (await res.json()) as any;
      const hits = data?.query?.search;
      if (Array.isArray(hits)) {
        for (const hit of hits.slice(0, 3)) {
          const title = String(hit?.title || '').trim();
          const snippet = stripHtmlTags(String(hit?.snippet || '')).slice(0, 280);
          if (title && snippet) {
            sources.push({
              title: `Wikipedia: ${title}`,
              url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`,
              snippet,
            });
          }
        }
      }
    } catch {
      // Ignore Wikipedia timeout
    }
  })();

  await Promise.allSettled([ddgPromise, wikiPromise]);

  const deduped = sources.filter(
    (item, idx, arr) => arr.findIndex((x) => x.url === item.url) === idx,
  );
  const top = deduped.slice(0, 4);
  if (top.length === 0) {
    return { summary: '', sources: [] };
  }

  const summary = top
    .map((s, idx) => `${idx + 1}. **${s.title}** (${s.url}): ${s.snippet}`)
    .join('\n');
  return { summary, sources: top };
}

export async function callHuggingFaceChatCompletion(params: {
  apiKey: string;
  messages: ChatTurnMessage[];
  requestedModel?: string | null;
  temperature?: number;
  maxTokens?: number;
}): Promise<{ text: string; modelUsed: string }> {
  const defaults = [
    'Qwen/Qwen2.5-7B-Instruct',
    'meta-llama/Llama-3.2-3B-Instruct',
    'mistralai/Mistral-7B-Instruct-v0.3',
  ];
  const candidateModels =
    params.requestedModel && params.requestedModel.includes('/')
      ? [
          params.requestedModel,
          ...defaults.filter((m) => m !== params.requestedModel),
        ]
      : defaults;

  let lastErr: Error | null = null;
  for (const model of candidateModels) {
    try {
      const res = await fetch('https://router.huggingface.co/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: params.messages,
          temperature: params.temperature ?? 0.25,
          max_tokens: params.maxTokens ?? 1400,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(
          `HuggingFace (${model}): ${errData?.error?.message || res.statusText}`,
        );
      }
      const data = (await res.json()) as any;
      const text = data?.choices?.[0]?.message?.content;
      if (text) return { text, modelUsed: model };
    } catch (err: unknown) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastErr || new Error('HuggingFace Serverless inference failed.');
}
