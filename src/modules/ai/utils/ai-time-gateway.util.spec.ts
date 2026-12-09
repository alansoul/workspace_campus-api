import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildGeminiCandidateList,
  fetchLiveWebSearchContext,
  probeAndSelectGeminiModels,
  resolveGeminiModelId,
  shouldUseWebSearch,
} from './ai-time-gateway.util.js';

describe('ai-time-gateway.util', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('detects conversational greetings vs real web search queries', () => {
    expect(shouldUseWebSearch('hi')).toBe(false);
    expect(shouldUseWebSearch('Hello!')).toBe(false);
    expect(shouldUseWebSearch('ok')).toBe(false);
    expect(shouldUseWebSearch("What is today's date in India?")).toBe(true);
    expect(shouldUseWebSearch('IIIT Naya Raipur CSE syllabus')).toBe(true);
  });

  it('maps legacy Gemini model aliases cleanly without deprecated preview ids', () => {
    expect(resolveGeminiModelId('gemini-2.5-pro')).toBe('gemini-3.8-flash');
    expect(buildGeminiCandidateList('auto')[0]).toBe('gemini-2.5-flash');
  });

  it('aggregates DuckDuckGo and Wikipedia snippets for live web context', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('duckduckgo.com')) {
        return {
          ok: true,
          json: async () => ({
            Heading: 'IIIT Naya Raipur',
            AbstractText: 'Public state university in Chhattisgarh, India.',
            AbstractURL: 'https://www.iiitnr.ac.in',
            RelatedTopics: [],
          }),
        } as any;
      }
      return {
        ok: true,
        json: async () => ({
          query: {
            search: [
              {
                title: 'IIIT Naya Raipur',
                snippet: 'Offers B.Tech in <span>CSE</span> and ECE.',
              },
            ],
          },
        }),
      } as any;
    });

    const result = await fetchLiveWebSearchContext('IIIT Naya Raipur');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.sources).toHaveLength(2);
    expect(result.summary).toContain('IIIT Naya Raipur');
    expect(result.summary).not.toContain('<span>');
  });

  it('discovers available Gemini models, probes for the first responsive one, and prioritizes it', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/v1beta/models?key=')) {
        return {
          ok: true,
          json: async () => ({
            models: [
              { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
              { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
            ],
          }),
        } as any;
      }
      if (url.includes('gemini-3.8-flash:generateContent')) {
        return { ok: false, status: 429 } as any;
      }
      return { ok: true, status: 200 } as any;
    });

    const firstOrder = await probeAndSelectGeminiModels('AIzaTestProbeKey_1234', {
      probeIfUncached: true,
    });
    expect(firstOrder[0]).toBe('gemini-2.5-flash');
    expect(firstOrder).not.toContain('embedding-001');

    // Second call uses cached responsive model without re-probing
    const callsAfterFirst = fetchMock.mock.calls.length;
    const cachedOrder = await probeAndSelectGeminiModels('AIzaTestProbeKey_1234', {
      probeIfUncached: true,
    });
    expect(cachedOrder[0]).toBe('gemini-2.5-flash');
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });
});
