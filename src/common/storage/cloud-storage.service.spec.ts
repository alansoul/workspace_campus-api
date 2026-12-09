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

  it('includes type=upload in signed Cloudinary raw download params so ACL-restricted PDFs return 200', async () => {
    const service = new CloudStorageService();
    const pdfBytes = Buffer.from('%PDF-1.5 live-acl-fixed', 'utf8');

    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('https://res.cloudinary.com/')) {
        return { ok: false, status: 401 } as any;
      }
      if (url.includes('type=upload') && url.includes('public_id=northstar%2Fchat%2Fpdf%2Fsaffire.pdf')) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/pdf' }),
          arrayBuffer: async () =>
            pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength),
        } as any;
      }
      return { ok: false, status: 404 } as any;
    });

    const asset = await service.fetchCloudinaryBytes(
      'https://res.cloudinary.com/demo-cloud/raw/upload/v1796772924/northstar/chat/pdf/saffire.pdf',
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(asset).not.toBeNull();
    expect(asset!.contentType).toBe('application/pdf');
    expect(asset!.bytes.toString('utf8')).toContain('live-acl-fixed');
  });

  it('routes images, media, and documents to dedicated folders and wraps Cloudinary raw docs in proxy-file', () => {
    const service = new CloudStorageService();
    expect(service.classifyAssetKind('avatar.jpg', 'image/jpeg')).toBe('image');
    expect(service.classifyAssetKind('lecture.pdf', 'application/pdf')).toBe('document');
    expect(service.classifyAssetKind('voice.m4a', 'audio/mp4')).toBe('media');

    expect(service.resolveDomainFolder('academics', 'notes.pdf', 'application/pdf')).toBe(
      'northstar/academics/documents',
    );
    expect(service.resolveDomainFolder('profiles', 'me.png', 'image/png', 'avatars')).toBe(
      'northstar/profiles/avatars',
    );

    const rawUrl = service.resolveDeliveryUrl(
      {
        provider: 'cloudinary',
        url: 'https://res.cloudinary.com/demo/raw/upload/v1/notes.pdf',
        assetCategory: 'document',
      },
      'notes.pdf',
      'application/pdf',
      'https://api.example.com',
    );
    expect(rawUrl).toBe(
      'https://api.example.com/api/chat/proxy-file?url=https%3A%2F%2Fres.cloudinary.com%2Fdemo%2Fraw%2Fupload%2Fv1%2Fnotes.pdf&name=notes.pdf',
    );

    const imgUrl = service.resolveDeliveryUrl(
      {
        provider: 'cloudinary',
        url: 'https://res.cloudinary.com/demo/image/upload/v1/me.png',
        assetCategory: 'image',
      },
      'me.png',
      'image/png',
      'https://api.example.com',
    );
    expect(imgUrl).toBe('https://res.cloudinary.com/demo/image/upload/v1/me.png');
  });

  it('materializes inline data:...;base64 URIs into CloudStorage before DB writes', async () => {
    const service = new CloudStorageService();
    const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        secure_url: 'https://res.cloudinary.com/demo-cloud/raw/upload/v1/northstar/academics/notes/doc.pdf',
        public_id: 'northstar/academics/notes/doc.pdf',
      }),
    } as any);

    const b64 = Buffer.from('%PDF-1.4 test').toString('base64');
    const url = await service.materializeUrlOrUploadDataUri(
      `data:application/pdf;base64,${b64}`,
      {
        domain: 'academics',
        subBucket: 'notes',
        filePrefix: 'note',
        defaultFileName: 'problem.pdf',
      },
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(url).toContain('/api/chat/proxy-file?url=');
    expect(url).toContain('name=problem.pdf');
  });
});
