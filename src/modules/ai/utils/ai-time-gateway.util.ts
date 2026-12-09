import * as crypto from 'node:crypto';
import * as zlib from 'node:zlib';

export const GEMINI_SAFE_MODEL_CASCADE = [
  'gemini-2.5-flash',
  'gemini-3.8-flash',
  'gemini-2.5-flash-lite',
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
  '2.0-flash': 'gemini-3.8-flash',
  'gemini-2.0-flash': 'gemini-3.8-flash',
  '2.5-pro': 'gemini-3.8-flash',
  'gemini-2.5-pro': 'gemini-3.8-flash',
};

const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;
const MODEL_UNAVAILABLE_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_KEY_CACHE_ENTRIES = 16;

interface CachedModelList {
  models: string[];
  expiresAt: number;
}

interface CachedWorkingModel {
  model: string;
  expiresAt: number;
}

const geminiListCache = new Map<string, CachedModelList>();
const geminiWorkingCache = new Map<string, CachedWorkingModel>();
const geminiCooldownCache = new Map<string, number>();
const groqListCache = new Map<string, CachedModelList>();
const hfListCache = new Map<string, CachedModelList>();
const hfWorkingCache = new Map<string, CachedWorkingModel>();

function hashKey(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey.trim()).digest('hex').slice(0, 12);
}

function setBounded<K, V>(map: Map<K, V>, key: K, val: V): void {
  if (map.has(key)) map.delete(key);
  while (map.size >= MAX_KEY_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  map.set(key, val);
}

function rankGeminiModel(modelId: string): number {
  const m = modelId.toLowerCase();
  if (m === 'gemini-3.8-flash') return 1;
  if (m === 'gemini-2.5-flash') return 2;
  if (m.startsWith('gemini-3.') && m.includes('flash')) return 3;
  if (m.startsWith('gemini-2.5-flash-lite')) return 4;
  if (m.startsWith('gemini-2.5-pro')) return 5;
  if (m.includes('flash') && !m.includes('image')) return 6;
  if (m.includes('pro') && !m.includes('image')) return 7;
  return 10;
}

function isUsableGeminiTextOrVisionModel(rawName: string, methods?: unknown): boolean {
  if (Array.isArray(methods) && !methods.includes('generateContent')) {
    return false;
  }
  const id = rawName.replace(/^models\//i, '').toLowerCase();
  if (!id.startsWith('gemini-')) return false;
  if (
    /embedding|aqa|imagen|veo|tts|robotics|computer-use|native-audio|live|bisect|gemini-1\.0|gemini-1\.5|gemini-2\.0-flash-exp/.test(
      id,
    )
  ) {
    return false;
  }
  return true;
}

export function markGeminiModelResult(
  apiKey: string,
  model: string,
  ok: boolean,
  status?: number,
): void {
  const kh = hashKey(apiKey);
  if (ok) {
    setBounded(geminiWorkingCache, kh, {
      model,
      expiresAt: Date.now() + MODEL_CACHE_TTL_MS,
    });
    geminiCooldownCache.delete(`${kh}:${model}`);
    return;
  }
  if (status === 401 || status === 403 || status === 404 || status === 400 || status === 429) {
    setBounded(
      geminiCooldownCache,
      `${kh}:${model}`,
      Date.now() + (status === 429 ? 90 * 1000 : MODEL_UNAVAILABLE_COOLDOWN_MS),
    );
    const cached = geminiWorkingCache.get(kh);
    if (cached?.model === model) {
      geminiWorkingCache.delete(kh);
    }
  }
}

export function areAllGeminiDefaultsCooling(apiKey?: string | null): boolean {
  const cleanKey = (apiKey || '').trim();
  if (!cleanKey) return true;
  const kh = hashKey(cleanKey);
  const now = Date.now();
  const working = geminiWorkingCache.get(kh);
  if (working && working.expiresAt > now) {
    return false;
  }
  return GEMINI_SAFE_MODEL_CASCADE.every((model) => {
    const until = geminiCooldownCache.get(`${kh}:${model}`);
    return Boolean(until && until > now);
  });
}

export async function fetchAvailableGeminiModels(apiKey: string): Promise<string[]> {
  const cleanKey = (apiKey || '').trim();
  if (!cleanKey) return [...GEMINI_SAFE_MODEL_CASCADE];
  const kh = hashKey(cleanKey);
  const cached = geminiListCache.get(kh);
  if (cached && cached.expiresAt > Date.now() && cached.models.length > 0) {
    return cached.models;
  }

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(cleanKey)}`,
      { signal: AbortSignal.timeout(4500) },
    );
    if (res.ok) {
      const json = (await res.json()) as {
        models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
      };
      const discovered = (json.models || [])
        .filter((m) =>
          m?.name ? isUsableGeminiTextOrVisionModel(m.name, m.supportedGenerationMethods) : false,
        )
        .map((m) => String(m.name).replace(/^models\//i, '').trim())
        .filter(Boolean);

      const deduped = Array.from(new Set(discovered)).sort(
        (a, b) => rankGeminiModel(a) - rankGeminiModel(b),
      );
      if (deduped.length > 0) {
        const capped = deduped.slice(0, 10);
        setBounded(geminiListCache, kh, {
          models: capped,
          expiresAt: Date.now() + MODEL_CACHE_TTL_MS,
        });
        return capped;
      }
    }
  } catch {
    // Fall back to safe defaults if /v1beta/models endpoint times out
  }

  return [...GEMINI_SAFE_MODEL_CASCADE];
}

export function getCachedOrDefaultGeminiModels(
  apiKey: string,
  requestedModel?: string | null,
): string[] {
  const cleanKey = (apiKey || '').trim();
  const base = buildGeminiCandidateList(requestedModel);
  if (!cleanKey) return base;
  const kh = hashKey(cleanKey);
  const now = Date.now();
  const cachedWorking = geminiWorkingCache.get(kh);
  const validWorking =
    cachedWorking && cachedWorking.expiresAt > now ? cachedWorking.model : null;
  const cachedList = geminiListCache.get(kh);
  const pool =
    cachedList && cachedList.expiresAt > now && cachedList.models.length > 0
      ? [
          ...base,
          ...cachedList.models.filter((m) => !base.includes(m)),
        ]
      : base;

  const filtered = pool.filter((m) => {
    const until = geminiCooldownCache.get(`${kh}:${m}`);
    if (!until || until <= now) {
      geminiCooldownCache.delete(`${kh}:${m}`);
      return true;
    }
    return false;
  });

  const active = filtered.length > 0 ? filtered : pool;
  return [
    ...(validWorking ? [validWorking] : []),
    ...active.filter((m) => m !== validWorking),
  ].slice(0, 6);
}

/**
 * Discovers live Gemini models on the API key, skips models on cooldown,
 * optionally probes candidates with a 1-token check when no working model is cached,
 * and puts the proven responsive model first.
 */
export async function probeAndSelectGeminiModels(
  apiKey: string,
  opts?: { requestedModel?: string | null; probeIfUncached?: boolean },
): Promise<string[]> {
  const cleanKey = (apiKey || '').trim();
  if (!cleanKey) return [...GEMINI_SAFE_MODEL_CASCADE];
  const kh = hashKey(cleanKey);
  const liveModels = await fetchAvailableGeminiModels(cleanKey);

  const now = Date.now();
  const notCooling = liveModels.filter((m) => {
    const until = geminiCooldownCache.get(`${kh}:${m}`);
    if (!until || until <= now) {
      geminiCooldownCache.delete(`${kh}:${m}`);
      return true;
    }
    return false;
  });
  const pool = notCooling.length > 0 ? notCooling : liveModels;

  const preferred = opts?.requestedModel ? resolveGeminiModelId(opts.requestedModel) : null;
  const cachedWorking = geminiWorkingCache.get(kh);
  const validWorking =
    cachedWorking && cachedWorking.expiresAt > now && pool.includes(cachedWorking.model)
      ? cachedWorking.model
      : null;

  const ordered = [
    ...(validWorking ? [validWorking] : []),
    ...(preferred && pool.includes(preferred) ? [preferred] : []),
    ...pool,
  ].filter((m, idx, arr) => arr.indexOf(m) === idx);

  if (validWorking || !opts?.probeIfUncached) {
    return ordered.slice(0, 6);
  }

  for (const model of ordered.slice(0, 4)) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${cleanKey}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': cleanKey,
          },
          signal: AbortSignal.timeout(3500),
          body: JSON.stringify({
            contents: [{ parts: [{ text: 'OK' }] }],
            generationConfig: { maxOutputTokens: 4 },
          }),
        },
      );
      if (res.ok) {
        markGeminiModelResult(cleanKey, model, true, res.status);
        return [model, ...ordered.filter((m) => m !== model)].slice(0, 6);
      }
      markGeminiModelResult(cleanKey, model, false, res.status);
    } catch {
      // Probe next model cleanly
    }
  }

  return ordered.slice(0, 6);
}

export async function fetchAvailableGroqModels(
  apiKey: string,
  opts?: { visionOnly?: boolean; requestedModel?: string | null },
): Promise<string[]> {
  const cleanKey = (apiKey || '').trim();
  const visionDefaults = [
    'meta-llama/llama-4-scout-17b-16e-instruct',
    'meta-llama/llama-4-maverick-17b-128e-instruct',
  ];
  const textDefaults = [
    'llama-3.3-70b-versatile',
    'llama-3.1-8b-instant',
    'openai/gpt-oss-120b',
  ];
  if (!cleanKey) {
    return opts?.visionOnly ? visionDefaults : textDefaults;
  }

  const kh = hashKey(cleanKey);
  const cached = groqListCache.get(kh);
  let liveIds: string[] =
    cached && cached.expiresAt > Date.now() ? cached.models : [];

  if (liveIds.length === 0) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/models', {
        headers: { Authorization: `Bearer ${cleanKey}` },
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const json = (await res.json()) as { data?: Array<{ id?: string }> };
        liveIds = (json.data || [])
          .map((m) => String(m?.id || '').trim())
          .filter(
            (id) =>
              Boolean(id) &&
              !/whisper|guard|safeguard|tts|orpheus|playai/i.test(id),
          );
        if (liveIds.length > 0) {
          setBounded(groqListCache, kh, {
            models: liveIds,
            expiresAt: Date.now() + MODEL_CACHE_TTL_MS,
          });
        }
      }
    } catch {
      // Fall back below
    }
  }

  if (liveIds.length === 0) {
    return opts?.visionOnly ? visionDefaults : textDefaults;
  }

  if (opts?.visionOnly) {
    const liveVision = liveIds.filter((id) =>
      /llama-4|vision|maverick|scout/i.test(id),
    );
    const rankedVision = [
      ...visionDefaults.filter((d) => liveVision.includes(d)),
      ...liveVision.filter((id) => !visionDefaults.includes(id)),
    ];
    return rankedVision.length > 0 ? rankedVision : visionDefaults;
  }

  const liveText = liveIds.filter((id) => !/vision/i.test(id));
  const preferred =
    opts?.requestedModel &&
    opts.requestedModel !== 'auto' &&
    !opts.requestedModel.startsWith('gemini-') &&
    liveText.includes(opts.requestedModel)
      ? [opts.requestedModel]
      : [];
  const rankedText = [
    ...preferred,
    ...textDefaults.filter((d) => liveText.includes(d)),
    ...liveText.filter((id) => !textDefaults.includes(id) && !preferred.includes(id)),
  ];
  return rankedText.length > 0 ? rankedText.slice(0, 5) : textDefaults;
}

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
  const candidateModels = await fetchAvailableGroqModels(params.apiKey, {
    visionOnly: false,
    requestedModel: params.requestedModel,
  });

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

export async function fetchAvailableHuggingFaceModels(
  apiKey: string,
  opts?: { visionOnly?: boolean; requestedModel?: string | null },
): Promise<string[]> {
  const cleanKey = (apiKey || '').trim();
  const visionDefaults = [
    'Qwen/Qwen2.5-VL-7B-Instruct',
    'Qwen/Qwen2.5-VL-72B-Instruct',
    'Qwen/Qwen2-VL-7B-Instruct',
    'meta-llama/Llama-3.2-11B-Vision-Instruct',
    'mistralai/Pixtral-12B-2409',
  ];
  const textDefaults = [
    'Qwen/Qwen2.5-72B-Instruct',
    'Qwen/Qwen2.5-7B-Instruct',
    'meta-llama/Llama-3.3-70B-Instruct',
    'meta-llama/Llama-3.1-8B-Instruct',
    'mistralai/Mistral-7B-Instruct-v0.3',
  ];
  if (!cleanKey) {
    return opts?.visionOnly ? visionDefaults : textDefaults;
  }

  const kh = hashKey(cleanKey);
  const now = Date.now();
  const cacheKey = `${kh}:${opts?.visionOnly ? 'vlm' : 'txt'}`;
  const working = hfWorkingCache.get(cacheKey);
  const validWorking = working && working.expiresAt > now ? working.model : null;

  const cachedList = hfListCache.get(kh);
  let liveIds: string[] =
    cachedList && cachedList.expiresAt > now ? cachedList.models : [];

  if (liveIds.length === 0) {
    try {
      const res = await fetch('https://router.huggingface.co/v1/models', {
        headers: { Authorization: `Bearer ${cleanKey}` },
        signal: AbortSignal.timeout(4500),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          data?: Array<{
            id?: string;
            architecture?: { input_modalities?: string[] };
          }>;
        };
        liveIds = (json.data || [])
          .map((m) => {
            const id = String(m?.id || '').trim();
            if (!id) return '';
            const hasVisionModality = Array.isArray(
              m?.architecture?.input_modalities,
            )
              ? m.architecture!.input_modalities!.includes('image')
              : false;
            return hasVisionModality && !/vl|vision|pixtral/i.test(id)
              ? `${id}|vlm`
              : id;
          })
          .filter(Boolean);
        if (liveIds.length > 0) {
          setBounded(hfListCache, kh, {
            models: liveIds,
            expiresAt: now + MODEL_CACHE_TTL_MS,
          });
        }
      }
    } catch {
      // Fall back to curated router defaults cleanly
    }
  }

  const stripTag = (s: string) => s.replace(/\|vlm$/, '');
  if (opts?.visionOnly) {
    const liveVision = liveIds
      .filter((id) => id.endsWith('|vlm') || /vl|vision|pixtral|gemma-3/i.test(id))
      .map(stripTag);
    const merged = [
      ...(validWorking ? [validWorking] : []),
      ...visionDefaults.filter((d) => liveVision.length === 0 || liveVision.includes(d)),
      ...liveVision.filter((id) => !visionDefaults.includes(id)),
      ...visionDefaults,
    ];
    return Array.from(new Set(merged)).slice(0, 6);
  }

  const liveText = liveIds
    .filter((id) => !/embedding|whisper|tts|guard/i.test(id))
    .map(stripTag);
  const preferred =
    opts?.requestedModel && opts.requestedModel.includes('/')
      ? [opts.requestedModel]
      : [];
  const merged = [
    ...(validWorking ? [validWorking] : []),
    ...preferred,
    ...textDefaults.filter((d) => liveText.length === 0 || liveText.includes(d)),
    ...liveText.filter((id) => !textDefaults.includes(id)),
    ...textDefaults,
  ];
  return Array.from(new Set(merged)).slice(0, 6);
}

/**
 * Extracts readable text from plain or /FlateDecode-compressed PDF files in memory
 * so open-weights LLMs (HuggingFace / Groq) can parse digital academic timetables.
 */
export function extractPdfOrDocumentReadableText(cleanBase64: string): string {
  try {
    const buf = Buffer.from(cleanBase64, 'base64');
    const rawLatin = buf.toString('latin1');
    const collected: string[] = [];

    const streamRe = /stream[\r\n]+([\s\S]*?)[\r\n]+endstream/g;
    let match: RegExpExecArray | null;
    while ((match = streamRe.exec(rawLatin)) !== null) {
      if (collected.length > 800) break;
      const streamBytes = Buffer.from(match[1], 'latin1');
      let textBlock = '';
      try {
        textBlock = zlib.inflateSync(streamBytes).toString('utf8');
      } catch {
        textBlock = match[1];
      }
      // Pull PDF text string literals (...) cleanly
      const parens = textBlock.match(/\(([^()\\]{2,120})\)/g);
      if (parens) {
        for (const p of parens.slice(0, 400)) {
          const clean = p.slice(1, -1).replace(/\s+/g, ' ').trim();
          if (/[A-Za-z0-9]/.test(clean)) {
            collected.push(clean);
          }
        }
      }
      const plain = textBlock.match(/[A-Za-z0-9][A-Za-z0-9\s.,:/()\-[\]&]{3,120}/g);
      if (plain) {
        for (const chunk of plain.slice(0, 200)) {
          const clean = chunk.replace(/\s+/g, ' ').trim();
          if (clean.length >= 4 && !/^(obj|endobj|xref|trailer|startxref)$/i.test(clean)) {
            collected.push(clean);
          }
        }
      }
    }

    if (collected.length < 15) {
      const rawChunks =
        rawLatin.match(/[A-Za-z0-9][A-Za-z0-9\s.,:/()\-[\]&]{3,120}/g) || [];
      for (const c of rawChunks.slice(0, 600)) {
        collected.push(c.trim());
      }
    }

    return Array.from(new Set(collected)).join('\n').slice(0, 14000);
  } catch {
    return '';
  }
}

export async function callHuggingFaceVisionOrText(params: {
  apiKey: string;
  prompt: string;
  cleanBase64?: string;
  mimeType?: string;
  systemPrompt?: string;
  maxTokens?: number;
}): Promise<{ text: string; modelUsed: string } | null> {
  const cleanKey = (params.apiKey || '').trim();
  if (!cleanKey) return null;
  const kh = hashKey(cleanKey);
  const mime = (params.mimeType || 'application/pdf').toLowerCase();

  if (mime.startsWith('image/') && params.cleanBase64) {
    const vlmModels = await fetchAvailableHuggingFaceModels(cleanKey, {
      visionOnly: true,
    });
    for (const model of vlmModels) {
      try {
        const res = await fetch('https://router.huggingface.co/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cleanKey}`,
          },
          signal: AbortSignal.timeout(22000),
          body: JSON.stringify({
            model,
            temperature: 0.1,
            max_tokens: params.maxTokens ?? 2800,
            messages: [
              ...(params.systemPrompt
                ? [{ role: 'system', content: params.systemPrompt }]
                : []),
              {
                role: 'user',
                content: [
                  { type: 'text', text: params.prompt },
                  {
                    type: 'image_url',
                    image_url: {
                      url: `data:${mime};base64,${params.cleanBase64}`,
                    },
                  },
                ],
              },
            ],
          }),
        });
        if (!res.ok) continue;
        const data = (await res.json()) as any;
        const text = data?.choices?.[0]?.message?.content;
        if (text && String(text).trim()) {
          setBounded(hfWorkingCache, `${kh}:vlm`, {
            model,
            expiresAt: Date.now() + MODEL_CACHE_TTL_MS,
          });
          return { text: String(text), modelUsed: model };
        }
      } catch {
        // Try next Hugging Face VLM model
      }
    }
    return null;
  }

  const extracted = params.cleanBase64
    ? extractPdfOrDocumentReadableText(params.cleanBase64)
    : '';
  if (extracted.length < 40) {
    return null;
  }

  const textModels = await fetchAvailableHuggingFaceModels(cleanKey, {
    visionOnly: false,
  });
  for (const model of textModels) {
    try {
      const res = await fetch('https://router.huggingface.co/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cleanKey}`,
        },
        signal: AbortSignal.timeout(20000),
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: params.maxTokens ?? 2800,
          messages: [
            ...(params.systemPrompt
              ? [{ role: 'system', content: params.systemPrompt }]
              : []),
            {
              role: 'user',
              content: `${params.prompt}\n\nExtracted Document Text:\n${extracted}`,
            },
          ],
        }),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as any;
      const text = data?.choices?.[0]?.message?.content;
      if (text && String(text).trim()) {
        setBounded(hfWorkingCache, `${kh}:txt`, {
          model,
          expiresAt: Date.now() + MODEL_CACHE_TTL_MS,
        });
        return { text: String(text), modelUsed: model };
      }
    } catch {
      // Try next Hugging Face text model
    }
  }
  return null;
}

export async function callHuggingFaceChatCompletion(params: {
  apiKey: string;
  messages: ChatTurnMessage[];
  requestedModel?: string | null;
  temperature?: number;
  maxTokens?: number;
}): Promise<{ text: string; modelUsed: string }> {
  const cleanKey = (params.apiKey || '').trim();
  const kh = hashKey(cleanKey);
  const candidateModels = await fetchAvailableHuggingFaceModels(cleanKey, {
    visionOnly: false,
    requestedModel: params.requestedModel,
  });

  let lastErr: Error | null = null;
  for (const model of candidateModels) {
    try {
      const res = await fetch('https://router.huggingface.co/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cleanKey}`,
        },
        signal: AbortSignal.timeout(18000),
        body: JSON.stringify({
          model,
          messages: params.messages,
          temperature: params.temperature ?? 0.25,
          max_tokens: params.maxTokens ?? 1400,
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        lastErr = new Error(
          `HuggingFace (${model}): ${errData?.error?.message || res.statusText}`,
        );
        continue;
      }
      const data = (await res.json()) as any;
      const text = data?.choices?.[0]?.message?.content;
      if (text) {
        setBounded(hfWorkingCache, `${kh}:txt`, {
          model,
          expiresAt: Date.now() + MODEL_CACHE_TTL_MS,
        });
        return { text, modelUsed: model };
      }
    } catch (err: unknown) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastErr || new Error('HuggingFace Serverless inference failed.');
}
