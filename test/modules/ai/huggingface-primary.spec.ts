import * as zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  areAllGeminiDefaultsCooling,
  callHuggingFaceVisionOrText,
  extractPdfOrDocumentReadableText,
  fetchAvailableHuggingFaceModels,
  GEMINI_SAFE_MODEL_CASCADE,
  markGeminiModelResult,
} from '../../../src/modules/ai/utils/ai-time-gateway.util.js';
import { AiService } from '../../../src/modules/ai/services/ai.service.js';
import { ChatRequestDto, ValidateApiKeyDto } from '../../../src/modules/ai/dto/ai.dto.js';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

describe('Hugging Face primary model discovery, OCR & Gemini fallback', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('inflates /FlateDecode PDF streams and extracts readable academic text', () => {
    const pdfTextBody =
      'BT (Monday 09:00-09:55 Programming with C CS101 Dr. Ruhul Room 138) Tj (Tuesday 10:00-10:55 Calculus MA102) Tj ET';
    const deflated = zlib.deflateSync(Buffer.from(pdfTextBody, 'utf8'));
    const fakePdf = Buffer.concat([
      Buffer.from('%PDF-1.4\n1 0 obj << /Length 120 /Filter /FlateDecode >>\nstream\n', 'latin1'),
      deflated,
      Buffer.from('\nendstream\nendobj\n%%EOF', 'latin1'),
    ]);

    const extracted = extractPdfOrDocumentReadableText(fakePdf.toString('base64'));
    expect(extracted).toContain('Programming with C CS101 Dr. Ruhul');
    expect(extracted).toContain('Calculus MA102');
  });

  it('discovers Hugging Face VLM models and prioritizes image/vision models for image OCR', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: any) => {
      if (url.includes('/v1/models')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: [
              { id: 'Qwen/Qwen2.5-72B-Instruct', architecture: { input_modalities: ['text'] } },
              { id: 'Qwen/Qwen2.5-VL-7B-Instruct', architecture: { input_modalities: ['text', 'image'] } },
            ],
          }),
        };
      }
      if (url.includes('/v1/chat/completions')) {
        const body = JSON.parse(init.body);
        expect(body.model).toBe('Qwen/Qwen2.5-VL-7B-Instruct');
        expect(body.messages[0].content[1].image_url.url).toContain('data:image/png;base64,');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: '{"branch":"AIML","timetable":[{"day":"Monday","periods":[]}]}' } }],
          }),
        };
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const models = await fetchAvailableHuggingFaceModels('hf_test_vlm_key_001', { visionOnly: true });
    expect(models).toContain('Qwen/Qwen2.5-VL-7B-Instruct');

    const res = await callHuggingFaceVisionOrText({
      apiKey: 'hf_test_vlm_key_001',
      prompt: 'Extract timetable JSON',
      cleanBase64: Buffer.from('fake-png-bytes').toString('base64'),
      mimeType: 'image/png',
    });

    expect(res).toEqual({
      text: '{"branch":"AIML","timetable":[{"day":"Monday","periods":[]}]}',
      modelUsed: 'Qwen/Qwen2.5-VL-7B-Instruct',
    });
  });

  it('routes AiService.chat to Hugging Face Router first when HUGGINGFACE_API_KEY is configured even if Gemini is set', async () => {
    process.env.HUGGINGFACE_API_KEY = 'hf_primary_chat_key';
    process.env.GEMINI_API_KEY = 'broken_gemini_key';

    const calledUrls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        calledUrls.push(String(url));
        if (String(url).includes('router.huggingface.co/v1/models')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              data: [{ id: 'Qwen/Qwen2.5-72B-Instruct', architecture: { input_modalities: ['text'] } }],
            }),
          };
        }
        if (String(url).includes('router.huggingface.co/v1/chat/completions')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              choices: [{ message: { content: 'Hello from Hugging Face Qwen2.5!' } }],
            }),
          };
        }
        if (String(url).includes('worldtimeapi') || String(url).includes('timeapi')) {
          return { ok: false, status: 503 };
        }
        throw new Error(`Should not have hit Gemini URL: ${url}`);
      }),
    );

    const aiService = new AiService();
    const reply = await aiService.chat(
      [{ role: 'user', content: 'hi' }],
      'gemini-2.5-flash',
      'low',
      'Auto',
    );

    expect(reply).toBe('Hello from Hugging Face Qwen2.5!');
    expect(calledUrls.some((u) => u.includes('generativelanguage.googleapis.com'))).toBe(false);
  });

  it('marks Gemini defaults as cooling down after repeated 404/403 failures', () => {
    const testGemKey = 'AIza_dead_gemini_key_unit_test';
    expect(areAllGeminiDefaultsCooling(testGemKey)).toBe(false);
    for (const model of GEMINI_SAFE_MODEL_CASCADE) {
      markGeminiModelResult(testGemKey, model, false, 404);
    }
    expect(areAllGeminiDefaultsCooling(testGemKey)).toBe(true);
  });

  it('supports BYO OpenAI sk- keys in AiService.chat and validates >15000 char pageContext and >100 char API keys', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async (url: string) => {
        if (String(url).includes('api.openai.com/v1/chat/completions')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              choices: [{ message: { content: 'Verified BYO OpenAI reply.' } }],
            }),
          };
        }
        return { ok: false, status: 503 };
      }),
    );

    const longKey = `sk-proj-${'x'.repeat(130)}`;
    const dto = plainToInstance(ChatRequestDto, {
      messages: [{ role: 'user', content: 'hello' }],
      userApiKey: longKey,
      pageContext: 'A'.repeat(20000),
    });
    const chatErrors = await validate(dto);
    expect(chatErrors.length).toBe(0);

    const keyDto = plainToInstance(ValidateApiKeyDto, { apiKey: longKey });
    const keyErrors = await validate(keyDto);
    expect(keyErrors.length).toBe(0);

    const aiService = new AiService();
    const reply = await aiService.chat(
      [{ role: 'user', content: 'hello' }],
      'gemini-2.5-flash',
      'low',
      'Flash',
      longKey,
      'Context block',
    );
    expect(reply).toBe('Verified BYO OpenAI reply.');
  });
});
