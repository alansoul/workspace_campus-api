import { Injectable, Logger } from '@nestjs/common';
import * as crypto from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';

export type StorageProviderKind = 'r2_s3' | 'cloudinary' | 'local';
export type StorageAssetCategory = 'image' | 'media' | 'document';

export interface CloudUploadInput {
  localPath: string;
  fileName: string;
  mimeType: string;
  folder?: string;
}

export interface CloudBufferUploadInput {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  folder?: string;
}

export interface CloudUploadResult {
  provider: StorageProviderKind;
  url: string;
  key?: string;
  assetCategory?: StorageAssetCategory;
}

function getBackendBaseUrl(explicitBaseUrl?: string): string {
  const raw =
    explicitBaseUrl ||
    process.env.BACKEND_URL ||
    (process.env.NODE_ENV === 'production'
      ? 'https://workspace-campus-api-s0d3.onrender.com'
      : 'http://localhost:4000');
  return raw.replace(/\/+$/, '');
}

const IMAGE_EXTS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'gif',
  'avif',
  'bmp',
  'tif',
  'tiff',
  'ico',
  'heic',
  'heif',
]);

const MEDIA_EXTS = new Set([
  'mp4',
  'webm',
  'mov',
  'm4v',
  'mkv',
  'avi',
  'mpeg',
  'mpg',
  '3gp',
  'mp3',
  'wav',
  'm4a',
  'aac',
  'ogg',
  'oga',
  'opus',
  'flac',
  'wma',
  'aiff',
  'mid',
  'midi',
]);

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Pluggable zero-dependency object storage service:
 * 1) Cloudflare R2 / S3 / self-hosted University Linux MinIO (AWS SigV4 PUT)
 * 2) Cloudinary Free (SHA-1 signed HTTPS multipart upload — no credit card needed)
 * 3) Local ephemeral disk fallback when neither cloud provider is configured
 */
@Injectable()
export class CloudStorageService {
  private readonly logger = new Logger(CloudStorageService.name);

  private getR2Config() {
    const endpoint = (process.env.R2_ENDPOINT || process.env.S3_ENDPOINT || '').trim().replace(/\/+$/, '');
    const bucket = (process.env.R2_BUCKET || process.env.S3_BUCKET || '').trim();
    const accessKeyId = (process.env.R2_ACCESS_KEY_ID || process.env.S3_ACCESS_KEY_ID || '').trim();
    const secretAccessKey = (process.env.R2_SECRET_ACCESS_KEY || process.env.S3_SECRET_ACCESS_KEY || '').trim();
    const publicUrl = (process.env.R2_PUBLIC_URL || process.env.S3_PUBLIC_URL || '').trim().replace(/\/+$/, '');
    const region = (process.env.R2_REGION || process.env.S3_REGION || 'auto').trim();
    const configured = Boolean(endpoint && bucket && accessKeyId && secretAccessKey && publicUrl);
    return { configured, endpoint, bucket, accessKeyId, secretAccessKey, publicUrl, region };
  }

  private getCloudinaryConfig() {
    const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
    const apiKey = (process.env.CLOUDINARY_API_KEY || '').trim();
    const apiSecret = (process.env.CLOUDINARY_API_SECRET || '').trim();
    const configured = Boolean(cloudName && apiKey && apiSecret);
    return { configured, cloudName, apiKey, apiSecret };
  }

  getActiveProvider(): StorageProviderKind {
    if (this.getR2Config().configured) return 'r2_s3';
    if (this.getCloudinaryConfig().configured) return 'cloudinary';
    return 'local';
  }

  getStatus() {
    const r2 = this.getR2Config();
    const cloudinary = this.getCloudinaryConfig();
    return {
      activeProvider: this.getActiveProvider(),
      persistent: r2.configured || cloudinary.configured,
      r2Configured: r2.configured,
      cloudinaryConfigured: cloudinary.configured,
    };
  }

  /**
   * Attempts persistent upload of an in-memory Buffer to R2/S3 or Cloudinary;
   * returns null if unconfigured or if upload fails.
   */
  async uploadBuffer(input: CloudBufferUploadInput): Promise<CloudUploadResult | null> {
    const folder = (input.folder || 'northstar/uploads').replace(/^\/+|\/+$/g, '');
    const r2 = this.getR2Config();
    if (r2.configured) {
      try {
        return await this.uploadToS3Compatible(
          {
            fileName: input.fileName,
            mimeType: input.mimeType,
            body: input.buffer,
          },
          folder,
          r2,
        );
      } catch (err) {
        this.logger.warn(
          `R2/S3 buffer upload failed, falling back: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const cloudinary = this.getCloudinaryConfig();
    if (cloudinary.configured) {
      try {
        return await this.uploadToCloudinary(
          {
            fileName: input.fileName,
            mimeType: input.mimeType,
            body: input.buffer,
          },
          folder,
          cloudinary,
        );
      } catch (err) {
        this.logger.warn(
          `Cloudinary buffer upload failed, falling back: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return null;
  }

  /**
   * Attempts persistent upload to R2/S3 or Cloudinary; returns null if unconfigured
   * or if upload fails (caller cleanly falls back to local /api/chat/files/:name).
   */
  async uploadFile(input: CloudUploadInput): Promise<CloudUploadResult | null> {
    const folder = (input.folder || 'northstar/uploads').replace(/^\/+|\/+$/g, '');
    const r2 = this.getR2Config();
    if (r2.configured) {
      try {
        const body = await readFile(input.localPath);
        const res = await this.uploadToS3Compatible(
          { fileName: input.fileName, mimeType: input.mimeType, body },
          folder,
          r2,
        );
        await unlink(input.localPath).catch(() => null);
        return res;
      } catch (err) {
        this.logger.warn(
          `R2/S3 upload failed, falling back: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const cloudinary = this.getCloudinaryConfig();
    if (cloudinary.configured) {
      try {
        const body = await readFile(input.localPath);
        const res = await this.uploadToCloudinary(
          { fileName: input.fileName, mimeType: input.mimeType, body },
          folder,
          cloudinary,
        );
        await unlink(input.localPath).catch(() => null);
        return res;
      } catch (err) {
        this.logger.warn(
          `Cloudinary upload failed, falling back: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return null;
  }

  private async uploadToS3Compatible(
    input: { fileName: string; mimeType: string; body: Buffer },
    folder: string,
    cfg: ReturnType<CloudStorageService['getR2Config']>,
  ): Promise<CloudUploadResult> {
    const { body } = input;
    const objectKey = `${folder}/${input.fileName}`;
    const encodedKey = objectKey
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');

    const endpointUrl = new URL(cfg.endpoint);
    const canonicalUri = `/${encodeURIComponent(cfg.bucket)}/${encodedKey}`;
    const targetUrl = `${cfg.endpoint}${canonicalUri}`;

    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = sha256Hex(body);
    const contentType = (input.mimeType || 'application/octet-stream').split(';')[0].trim();

    const canonicalHeaders =
      `content-type:${contentType}\n` +
      `host:${endpointUrl.host}\n` +
      `x-amz-content-sha256:${payloadHash}\n` +
      `x-amz-date:${amzDate}\n`;
    const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date';

    const canonicalRequest = [
      'PUT',
      canonicalUri,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const kDate = hmacSha256(`AWS4${cfg.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, cfg.region);
    const kService = hmacSha256(kRegion, 's3');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = crypto
      .createHmac('sha256', kSigning)
      .update(stringToSign, 'utf8')
      .digest('hex');

    const authorization =
      `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const response = await fetch(targetUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': amzDate,
        Authorization: authorization,
      },
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(25000),
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(`HTTP ${response.status}: ${errBody.slice(0, 200)}`);
    }

    return {
      provider: 'r2_s3',
      url: `${cfg.publicUrl}/${encodedKey}`,
      key: objectKey,
      assetCategory: this.classifyAssetKind(input.fileName, input.mimeType),
    };
  }

  /**
   * Classifies any asset into one of three canonical buckets:
   * - `image`: Avatars, banners, ID cards, lost & found photos, thumbnails
   * - `media`: Audio notes, videos, recordings
   * - `document`: PDFs, Office docs, spreadsheets, archives, code, SVGs
   */
  classifyAssetKind(fileName: string, mimeType?: string): StorageAssetCategory {
    const ext = (fileName.split('.').pop() || '').toLowerCase();
    const cleanMime = (mimeType || '').split(';')[0].trim().toLowerCase();

    if (ext === 'pdf' || cleanMime === 'application/pdf' || ext === 'svg') {
      return 'document';
    }
    if (IMAGE_EXTS.has(ext) || (cleanMime.startsWith('image/') && ext !== 'svg')) {
      return 'image';
    }
    if (MEDIA_EXTS.has(ext) || cleanMime.startsWith('video/') || cleanMime.startsWith('audio/')) {
      return 'media';
    }
    return 'document';
  }

  /**
   * Maps domain + file type to deterministic object-storage folders so images,
   * media, and documents never mix together or fall into ephemeral disk/DB blobs.
   */
  resolveDomainFolder(
    domain: 'chat' | 'academics' | 'profiles' | 'freelance' | 'university',
    fileName: string,
    mimeType?: string,
    subBucket?: string,
  ): string {
    const category = this.classifyAssetKind(fileName, mimeType);
    const leaf =
      subBucket?.replace(/^\/+|\/+$/g, '') ||
      (category === 'image' ? 'images' : category === 'media' ? 'media' : 'documents');
    return `northstar/${domain}/${leaf}`;
  }

  /**
   * Returns the browser/app-ready delivery URL for a cloud upload result.
   * Cloudinary `/raw/upload` documents/PDFs/archives require signed backend proxy
   * delivery (`/api/chat/proxy-file`) to avoid Cloudinary CDN PDF ACL restrictions;
   * R2 objects and Cloudinary images/media load directly from CDN.
   */
  resolveDeliveryUrl(
    result: CloudUploadResult,
    displayName: string,
    mimeType?: string,
    backendBaseUrl?: string,
  ): string {
    const category =
      result.assetCategory || this.classifyAssetKind(displayName, mimeType);
    const isCloudinaryRawOrDoc =
      result.provider === 'cloudinary' &&
      (category === 'document' || /\/raw\/upload\b/i.test(result.url));
    if (isCloudinaryRawOrDoc) {
      return `${getBackendBaseUrl(backendBaseUrl)}/api/chat/proxy-file?url=${encodeURIComponent(result.url)}&name=${encodeURIComponent(displayName)}`;
    }
    return result.url;
  }

  /**
   * Intercepts incoming `data:...;base64,...` URIs before DB writes and uploads them
   * to Cloud Storage (`images` or `documents`) so binary blobs never bloat PostgreSQL.
   */
  async materializeUrlOrUploadDataUri(
    rawUrl: string | null | undefined,
    options: {
      domain: 'chat' | 'academics' | 'profiles' | 'freelance' | 'university';
      subBucket?: string;
      filePrefix?: string;
      defaultFileName?: string;
    },
  ): Promise<string | null | undefined> {
    if (rawUrl === undefined) return undefined;
    const trimmed = (rawUrl || '').trim();
    if (!trimmed) return null;
    if (!trimmed.startsWith('data:') || !trimmed.includes(';base64,')) {
      return trimmed;
    }

    const header = trimmed.slice(5, trimmed.indexOf(';base64,')).trim().toLowerCase();
    const base64Body = trimmed.slice(trimmed.indexOf(';base64,') + 8).replace(/[\r\n\s]/g, '');
    if (!base64Body) return null;

    const buffer = Buffer.from(base64Body, 'base64');
    if (buffer.byteLength === 0) return null;

    const mimeToExt: Record<string, string> = {
      'application/pdf': 'pdf',
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/gif': 'gif',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
      'application/msword': 'doc',
    };
    const ext = mimeToExt[header] || (header.startsWith('image/') ? 'png' : 'pdf');
    const prefix = (options.filePrefix || 'asset').replace(/[^a-zA-Z0-9_-]/g, '');
    const fileName = `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`;
    const folder = this.resolveDomainFolder(
      options.domain,
      fileName,
      header,
      options.subBucket,
    );

    const cloudRes = await this.uploadBuffer({
      buffer,
      fileName,
      mimeType: header || 'application/octet-stream',
      folder,
    });

    if (cloudRes) {
      return this.resolveDeliveryUrl(
        cloudRes,
        options.defaultFileName || fileName,
        header,
      );
    }
    return trimmed;
  }

  private resolveCloudinaryResourceType(fileName: string, mimeType: string): 'image' | 'video' | 'raw' {
    const category = this.classifyAssetKind(fileName, mimeType);
    if (category === 'image') return 'image';
    if (category === 'media') return 'video';
    return 'raw';
  }

  private async uploadToCloudinary(
    input: { fileName: string; mimeType: string; body: Buffer },
    folder: string,
    cfg: ReturnType<CloudStorageService['getCloudinaryConfig']>,
  ): Promise<CloudUploadResult> {
    const fileBytes = input.body;
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const resourceType = this.resolveCloudinaryResourceType(input.fileName, input.mimeType);
    const signaturePayload = `folder=${folder}&timestamp=${timestamp}${cfg.apiSecret}`;
    const signature = crypto.createHash('sha1').update(signaturePayload).digest('hex');

    const cleanMime = (input.mimeType || 'application/octet-stream').split(';')[0].trim();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(fileBytes)], { type: cleanMime }), input.fileName);
    form.append('api_key', cfg.apiKey);
    form.append('timestamp', timestamp);
    form.append('folder', folder);
    form.append('signature', signature);

    const response = await fetch(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(cfg.cloudName)}/${resourceType}/upload`,
      {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(45000),
      },
    );

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      throw new Error(`HTTP ${response.status}: ${errBody.slice(0, 200)}`);
    }

    const json = (await response.json()) as {
      secure_url?: string;
      public_id?: string;
    };
    if (!json.secure_url) {
      throw new Error('Cloudinary did not return secure_url');
    }

    return {
      provider: 'cloudinary',
      url: json.secure_url,
      key: json.public_id,
      assetCategory: this.classifyAssetKind(input.fileName, input.mimeType),
    };
  }

  /**
   * Fetches bytes from a Cloudinary delivery URL, falling back to a signed
   * Cloudinary REST download request (`type: 'upload'`) if public PDF/raw delivery
   * is restricted by Cloudinary's PDF ACL policy.
   */
  async fetchCloudinaryBytes(
    rawUrl: string,
  ): Promise<{ bytes: Buffer; contentType: string } | null> {
    try {
      const direct = await fetch(rawUrl, { signal: AbortSignal.timeout(15000) });
      if (direct.ok) {
        const ab = await direct.arrayBuffer();
        const bytes = Buffer.from(ab);
        if (bytes.length > 0) {
          return {
            bytes,
            contentType:
              direct.headers.get('content-type') || 'application/octet-stream',
          };
        }
      }
    } catch {
      // Fall through to signed Cloudinary REST download
    }

    const cfg = this.getCloudinaryConfig();
    if (!cfg.configured) {
      return null;
    }

    try {
      const parsed = new URL(rawUrl);
      const match = parsed.pathname.match(
        /^\/([^/]+)\/(raw|image|video)\/(upload|authenticated|private)\/(?:v\d+\/)?(.+)$/i,
      );
      if (!match) return null;

      const cloudName = match[1] || cfg.cloudName;
      const resourceType = match[2].toLowerCase();
      const deliveryType = (match[3] || 'upload').toLowerCase();
      const rawPath = decodeURIComponent(match[4]);
      const timestamp = Math.floor(Date.now() / 1000).toString();

      const dotIdx = rawPath.lastIndexOf('.');
      const hasExt = dotIdx > rawPath.lastIndexOf('/');
      const ext = hasExt ? rawPath.slice(dotIdx + 1).toLowerCase() : '';
      const baseWithoutExt = hasExt ? rawPath.slice(0, dotIdx) : rawPath;

      const candidateParamsList: Array<Record<string, string>> =
        resourceType === 'raw' && hasExt
          ? [
              { public_id: rawPath, timestamp, type: deliveryType },
              { public_id: baseWithoutExt, format: ext, timestamp, type: deliveryType },
              { public_id: rawPath, timestamp },
              { public_id: baseWithoutExt, format: ext, timestamp },
            ]
          : [
              {
                public_id: resourceType === 'raw' || !hasExt ? rawPath : baseWithoutExt,
                timestamp,
                type: deliveryType,
                ...(resourceType !== 'raw' && ext ? { format: ext } : {}),
              },
              {
                public_id: resourceType === 'raw' || !hasExt ? rawPath : baseWithoutExt,
                timestamp,
                ...(resourceType !== 'raw' && ext ? { format: ext } : {}),
              },
            ];

      for (const signParams of candidateParamsList) {
        const canonicalSign =
          Object.keys(signParams)
            .sort()
            .map((k) => `${k}=${signParams[k]}`)
            .join('&') + cfg.apiSecret;
        const signature = crypto
          .createHash('sha1')
          .update(canonicalSign)
          .digest('hex');

        const query = new URLSearchParams({
          ...signParams,
          api_key: cfg.apiKey,
          signature,
        });

        const signedUrl = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/download?${query.toString()}`;
        const signedRes = await fetch(signedUrl, {
          signal: AbortSignal.timeout(20000),
        });
        if (!signedRes.ok) {
          this.logger.warn(
            `Cloudinary signed download returned HTTP ${signedRes.status} for ${signParams.public_id} (type=${signParams.type || 'default'})`,
          );
          continue;
        }
        const ab = await signedRes.arrayBuffer();
        const bytes = Buffer.from(ab);
        if (bytes.length === 0) continue;
        return {
          bytes,
          contentType:
            signedRes.headers.get('content-type') ||
            (ext === 'pdf' ? 'application/pdf' : 'application/octet-stream'),
        };
      }
      return null;
    } catch (err) {
      this.logger.warn(
        `Cloudinary signed download error: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }
}
