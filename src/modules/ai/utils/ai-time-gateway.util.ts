/**
 * @file ai-time-gateway.util.ts
 * @description Shared AI gateway utilities for model discovery, bounded per-key caching, cooldown tracking,
 * live IST clock sync, DuckDuckGo/Wikipedia web search grounding, PDF text extraction, and LLM HTTP calls.
 * @architecture Consumed by `AiService` (`src/modules/ai/services/ai.service.ts`) and any other backend
 * workflows needing Gemini, Groq, or HuggingFace text/vision inference or PDF timetable parsing.
 */
import * as crypto from 'node:crypto';
import * as zlib from 'node:zlib';

/** Ordered default Gemini models tried as safe fallbacks when no cached working model is available. */
export const GEMINI_SAFE_MODEL_CASCADE = [
  'gemini-2.5-flash',
  'gemini-3.8-flash',
  'gemini-2.5-flash-lite',
] as const;

/** Maps legacy or UI-friendly model aliases (e.g. `auto`, `3.5-flash-lite`) to current Gemini API model IDs. */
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

// In-memory cache lifetimes and bounded capacity per server process (prevents unbounded growth across BYO keys).
const MODEL_CACHE_TTL_MS = 10 * 60 * 1000;
const MODEL_UNAVAILABLE_COOLDOWN_MS = 10 * 60 * 1000;
const MAX_KEY_CACHE_ENTRIES = 16;

/** Cached list of discovered model IDs for a hashed API key with expiration timestamp. */
interface CachedModelList {
  models: string[];
  expiresAt: number;
}

/** Cached last-known-working model ID for a hashed API key with expiration timestamp. */
interface CachedWorkingModel {
  model: string;
  expiresAt: number;
}

// Per-key and per-model in-memory caches (keyed by truncated SHA-256 hashes so raw API keys stay out of maps).
const geminiListCache = new Map<string, CachedModelList>();
const geminiWorkingCache = new Map<string, CachedWorkingModel>();
const geminiCooldownCache = new Map<string, number>();
const groqListCache = new Map<string, CachedModelList>();
const hfListCache = new Map<string, CachedModelList>();
const hfWorkingCache = new Map<string, CachedWorkingModel>();

/**
 * Hashes an API key to a 12-character SHA-256 hex prefix so caches never store raw secrets as keys.
 */
function hashKey(apiKey: string): string {
  return crypto.createHash('sha256').update(apiKey.trim()).digest('hex').slice(0, 12);
}

/**
 * Inserts or refreshes a map entry while capping size at `MAX_KEY_CACHE_ENTRIES` via FIFO/LRU-style eviction.
 */
function setBounded<K, V>(map: Map<K, V>, key: K, val: V): void {
  // Why: Deleting before re-inserting moves refreshed keys to the end of Map insertion order.
  if (map.has(key)) map.delete(key);
  while (map.size >= MAX_KEY_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  map.set(key, val);
}

/**
 * Assigns a preference score (lower = tried earlier) so fast, stable Flash models lead Gemini cascades.
 */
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

/**
 * Filters `/v1beta/models` entries down to active Gemini text/vision models supporting `generateContent`.
 */
function isUsableGeminiTextOrVisionModel(rawName: string, methods?: unknown): boolean {
  if (Array.isArray(methods) && !methods.includes('generateContent')) {
    return false;
  }
  const id = rawName.replace(/^models\//i, '').toLowerCase();
  if (!id.startsWith('gemini-')) return false;
  // Why: Exclude embedding, audio, image/video-generation, robotics, and retired 1.0/1.5/2.0-exp models.
  if (
    /embedding|aqa|imagen|veo|tts|robotics|computer-use|native-audio|live|bisect|gemini-1\.0|gemini-1\.5|gemini-2\.0-flash-exp/.test(
      id,
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Records whether a Gemini model succeeded or failed for an API key, updating the working cache or cooldown map.
 */
export function markGeminiModelResult(
  apiKey: string,
  model: string,
  ok: boolean,
  status?: number,
): void {
  const kh = hashKey(apiKey);
  // On success: promote this model as the key's working choice and clear any prior cooldown.
  if (ok) {
    setBounded(geminiWorkingCache, kh, {
      model,
      expiresAt: Date.now() + MODEL_CACHE_TTL_MS,
    });
    geminiCooldownCache.delete(`${kh}:${model}`);
    return;
  }
  // On failure: cool down rate-limited (429) models briefly (90s) and hard errors longer (10m).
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

/**
 * Returns `true` when `apiKey` is empty or all default Gemini fallback models are currently cooling down
 * (with no valid cached working model), allowing `AiService` to route directly to HuggingFace/Groq.
 */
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

/**
 * Queries and caches up to 10 ranked Gemini `generateContent` models available for `apiKey`,
 * falling back to `GEMINI_SAFE_MODEL_CASCADE` if the live catalog request fails or times out.
 */
export async function fetchAvailableGeminiModels(apiKey: string): Promise<string[]> {
  const cleanKey = (apiKey || '').trim();
  if (!cleanKey) return [...GEMINI_SAFE_MODEL_CASCADE];
  const kh = hashKey(cleanKey);
  // Step 1: Return cached model list immediately if still within its 10-minute TTL.
  const cached = geminiListCache.get(kh);
  if (cached && cached.expiresAt > Date.now() && cached.models.length > 0) {
    return cached.models;
  }

  // Step 2: Query `/v1beta/models` with a 4.5s timeout, then filter, deduplicate, rank, and cache.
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

/**
 * Builds up to 6 Gemini candidate models without making a blocking network probe: prioritizes any cached
 * working model, appends requested/default and cached models, and skips models currently cooling down.
 */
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
  // Step 1: Merge default/requested candidates with any fresh cached model list for this key.
  const cachedList = geminiListCache.get(kh);
  const pool =
    cachedList && cachedList.expiresAt > now && cachedList.models.length > 0
      ? [
          ...base,
          ...cachedList.models.filter((m) => !base.includes(m)),
        ]
      : base;

  // Step 2: Exclude models on active cooldown and clean up expired cooldown entries.
  const filtered = pool.filter((m) => {
    const until = geminiCooldownCache.get(`${kh}:${m}`);
    if (!until || until <= now) {
      geminiCooldownCache.delete(`${kh}:${m}`);
      return true;
    }
    return false;
  });

  // Step 3: If all models are cooling, fall back to the full pool; put `validWorking` at index 0.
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
  // Step 1: Discover live models on the key and filter out any currently on cooldown.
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

  // Step 2: Order candidates (cached working -> requested model -> remaining pool) without duplicates.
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

  // Step 3: Skip live probing if we already have a proven cached model or probing is disabled.
  if (validWorking || !opts?.probeIfUncached) {
    return ordered.slice(0, 6);
  }

  // Step 4: Probe up to 4 candidates with a tiny 4-token request and cache the first healthy model.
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

/**
 * Fetches and caches available Groq chat/vision models for `apiKey`, filtering out non-chat models
 * (Whisper, Guard, TTS) and ranking curated defaults and `requestedModel` first.
 */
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

  // Step 1: Use cached Groq catalog when fresh, otherwise query `/openai/v1/models` with a 4s timeout.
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
        // Why: Filter out speech-to-text, text-to-speech, and safety-guard models unsuitable for chat.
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

  // Step 2: Partition into vision-capable vs text-only models and rank preferred/default IDs first.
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

/**
 * Normalizes a requested model name or legacy UI alias into a valid Gemini API model identifier.
 */
export function resolveGeminiModelId(requested?: string | null): string {
  const raw = (requested || '').trim();
  if (!raw) return 'gemini-2.5-flash';
  const mapped = LEGACY_GEMINI_MAP[raw.toLowerCase()];
  if (mapped) return mapped;
  if (raw.startsWith('gemini-')) return raw;
  return 'gemini-2.5-flash';
}

/**
 * Builds a deduplicated Gemini candidate list starting with the resolved requested model, then safe defaults.
 */
export function buildGeminiCandidateList(requested?: string | null): string[] {
  const primary = resolveGeminiModelId(requested);
  return [primary, ...GEMINI_SAFE_MODEL_CASCADE.filter((m) => m !== primary)];
}

// Hourly-synced millisecond offset (`remoteMs - Date.now()`) aligning local server time to Google's HTTP Date header.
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
  // Step 1: Refresh clock offset against Google's HTTP `Date` header at most once per hour (1.2s abort timeout).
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

  // Step 2: Format the adjusted timestamp in Asia/Kolkata (IST) along with weekday and ISO YYYY-MM-DD strings.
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

/** Standard OpenAI-style chat turn message consumed by Groq and HuggingFace helpers. */
export interface ChatTurnMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * Calls Groq's OpenAI-compatible chat completions endpoint across ranked candidate models until one succeeds.
 */
export async function callGroqChatCompletion(params: {
  apiKey: string;
  messages: ChatTurnMessage[];
  requestedModel?: string | null;
  temperature?: number;
  maxTokens?: number;
}): Promise<{ text: string; modelUsed: string }> {
  // Step 1: Discover and rank eligible Groq text models for the provided API key.
  const candidateModels = await fetchAvailableGroqModels(params.apiKey, {
    visionOnly: false,
    requestedModel: params.requestedModel,
  });

  // Step 2: Try each model in priority order, preserving the last error if every candidate fails.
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

/** Normalized search result snippet returned by DuckDuckGo and Wikipedia grounding lookups. */
export interface WebSearchSnippet {
  title: string;
  url: string;
  snippet: string;
}

/**
 * Skips live web search for tiny inputs (<4 chars) or standalone greetings and acknowledgements.
 */
export function shouldUseWebSearch(query: string): boolean {
  const q = (query || '').trim().toLowerCase();
  if (!q || q.length < 4) return false;
  if (/^(hi|hello|hey|yo|sup|good morning|good evening|good afternoon|thanks|thank you|ok|okay)[!. ]*$/i.test(q)) {
    return false;
  }
  return true;
}

/**
 * Strips inline HTML tags and decodes basic HTML entities from Wikipedia snippet text.
 */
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

  // Step 1: Query DuckDuckGo Instant Answer and Wikipedia Search concurrently within a 2.6s timeout each.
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

  // Step 2: Wait for both search providers, deduplicate by URL, keep top 4, and format numbered snippets.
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

/**
 * Fetches and ranks HuggingFace Router models (`/v1/models`) for vision or text inference,
 * prioritizing previously successful models and curated open-weights defaults.
 */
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

  // Step 1: Check per-mode (`vlm` vs `txt`) working cache and per-key model list cache.
  const kh = hashKey(cleanKey);
  const now = Date.now();
  const cacheKey = `${kh}:${opts?.visionOnly ? 'vlm' : 'txt'}`;
  const working = hfWorkingCache.get(cacheKey);
  const validWorking = working && working.expiresAt > now ? working.model : null;

  const cachedList = hfListCache.get(kh);
  let liveIds: string[] =
    cachedList && cachedList.expiresAt > now ? cachedList.models : [];

  // Step 2: Query HuggingFace Router `/v1/models` on cache miss and tag image-input models with `|vlm`.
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
            // Why: Tag multimodal models whose IDs lack obvious `vl`/`vision` keywords so visionOnly filtering keeps them.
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

  // Step 3: Merge cached working model, explicit `org/model` override, defaults, and live IDs (max 6).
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
    // Step 1: Decode base64 bytes as latin1 so PDF binary markers (`stream` / `endstream`) stay byte-accurate.
    const buf = Buffer.from(cleanBase64, 'base64');
    const rawLatin = buf.toString('latin1');
    const collected: string[] = [];

    const streamRe = /stream[\r\n]+([\s\S]*?)[\r\n]+endstream/g;
    let match: RegExpExecArray | null;
    while ((match = streamRe.exec(rawLatin)) !== null) {
      if (collected.length > 800) break;
      const streamBytes = Buffer.from(match[1], 'latin1');
      let textBlock = '';
      // Attempt zlib decompression for FlateDecode PDF streams; fall back to raw stream bytes otherwise.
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
      // Step 2: Also capture readable ASCII runs while skipping PDF structural keywords (`obj`, `xref`, etc.).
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

    // Step 3: If compressed stream scanning yielded few tokens, scan the raw buffer directly as a fallback.
    if (collected.length < 15) {
      const rawChunks =
        rawLatin.match(/[A-Za-z0-9][A-Za-z0-9\s.,:/()\-[\]&]{3,120}/g) || [];
      for (const c of rawChunks.slice(0, 600)) {
        collected.push(c.trim());
      }
    }

    // Step 4: Deduplicate extracted fragments and cap output at 14,000 characters for LLM context budgets.
    return Array.from(new Set(collected)).join('\n').slice(0, 14000);
  } catch {
    return '';
  }
}

/**
 * Routes an image or base64 PDF/document through HuggingFace Router: images use Vision-Language Models
 * (`image_url` data URIs), while documents extract readable text in memory and query text LLMs.
 */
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

  // Branch A: Image uploads (`image/*`) are passed as base64 data URIs to Vision-Language Models (VLMs).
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
          // Cache the working VLM so future image requests prioritize it first.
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

  // Branch B: Non-image documents (e.g. PDFs) extract readable text before calling text-only HuggingFace models.
  const extracted = params.cleanBase64
    ? extractPdfOrDocumentReadableText(params.cleanBase64)
    : '';
  // Why: Fewer than 40 characters usually means a scanned/image-only PDF that text models cannot parse.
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
        // Cache the responsive text model under `:txt` for subsequent document or chat calls.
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

/**
 * Runs a multi-turn chat completion via HuggingFace Router across ranked text models,
 * caching the winning model ID and throwing the last error if all candidates fail.
 */
export async function callHuggingFaceChatCompletion(params: {
  apiKey: string;
  messages: ChatTurnMessage[];
  requestedModel?: string | null;
  temperature?: number;
  maxTokens?: number;
}): Promise<{ text: string; modelUsed: string }> {
  const cleanKey = (params.apiKey || '').trim();
  const kh = hashKey(cleanKey);
  // Step 1: Discover and rank candidate text models (honoring any explicit `org/model` request).
  const candidateModels = await fetchAvailableHuggingFaceModels(cleanKey, {
    visionOnly: false,
    requestedModel: params.requestedModel,
  });

  // Step 2: Try each candidate model sequentially and cache the first one returning non-empty text.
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
