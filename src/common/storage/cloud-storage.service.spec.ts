import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CloudStorageService } from './cloud-storage.service.js';

describe('CloudStorageService Cloudinary proxy fallback', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.CLOUDINARY_CLOUD_NAME = 'demo-cloud';
    process.env.CLOUDINARY_API_KEY = '123456';
    process.env.CLOUDINARY_API_SECRET = 'secret_key';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('falls back to signed Cloudinary REST download when direct raw PDF delivery returns 401', async () => {
    const service = new CloudStorageService();
    const pdfBytes = Buffer.from('%PDF-1.4 sample', 'utf8');

    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('https://res.cloudinary.com/')) {
        return { ok: false, status: 401 } as any;
      }
      expect(url).toContain('https://api.cloudinary.com/v1_1/demo-cloud/raw/download');
      expect(url).toContain('public_id=northstar%2Fchat%2Fpdf%2Fsample.pdf');
      expect(url).toContain('signature=');
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/pdf' }),
        arrayBuffer: async () => pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength),
      } as any;
    });

    const asset = await service.fetchCloudinaryBytes(
      'https://res.cloudinary.com/demo-cloud/raw/upload/v1796772924/northstar/chat/pdf/sample.pdf',
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(asset).not.toBeNull();
    expect(asset!.contentType).toBe('application/pdf');
    expect(asset!.bytes.toString('utf8')).toContain('%PDF-1.4');
  });

  it('retries signed Cloudinary REST download without extension when raw public_id omits extension', async () => {
    const service = new CloudStorageService();
    const pdfBytes = Buffer.from('%PDF-1.7 stripped-ext', 'utf8');

    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('https://res.cloudinary.com/')) {
        return { ok: false, status: 404 } as any;
      }
      if (url.includes('public_id=northstar%2Fmigrated%2Fbt4vey4rhg.pdf')) {
        return { ok: false, status: 404 } as any;
      }
      expect(url).toContain('public_id=northstar%2Fmigrated%2Fbt4vey4rhg');
      expect(url).toContain('format=pdf');
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/pdf' }),
        arrayBuffer: async () =>
          pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength),
      } as any;
    });

    const asset = await service.fetchCloudinaryBytes(
      'https://res.cloudinary.com/demo-cloud/raw/upload/v1796827977/northstar/migrated/bt4vey4rhg.pdf',
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(asset).not.toBeNull();
    expect(asset!.bytes.toString('utf8')).toContain('stripped-ext');
  });
});
