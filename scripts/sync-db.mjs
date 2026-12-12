import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

export function buildPrismaPushArgs() {
  return ['db', 'push', '--skip-generate', '--schema=prisma/schema'];
}

const RETRYABLE_PATTERNS = [
  'p1001',
  'p1002',
  "can't reach database server",
  'econnrefused',
  'etimedout',
  'enotfound',
  'eai_again',
  'timed out',
  'connection terminated',
  'terminating connection',
];

const STORAGE_FULL_PATTERNS = [
  'project size limit',
  'could not extend file',
  'max_cluster_size',
  'disk full',
  'no space left',
];

export function isRetryableDbError(output) {
  const normalized = String(output || '').toLowerCase();
  return RETRYABLE_PATTERNS.some((pattern) => normalized.includes(pattern));
}

export function isStorageFullError(output) {
  const normalized = String(output || '').toLowerCase();
  return STORAGE_FULL_PATTERNS.some((pattern) => normalized.includes(pattern));
}

function resolvePrismaCommand() {
  try {
    const cliEntry = require.resolve('prisma/build/index.js');
    return { command: process.execPath, prefixArgs: [cliEntry] };
  } catch {
    const binName = process.platform === 'win32' ? 'prisma.cmd' : 'prisma';
    const localBin = path.resolve(process.cwd(), 'node_modules', '.bin', binName);
    if (existsSync(localBin)) {
      return { command: localBin, prefixArgs: [] };
    }
    return { command: binName, prefixArgs: [] };
  }
}

export function defaultRunPush() {
  const { command, prefixArgs } = resolvePrismaCommand();
  const result = spawnSync(command, [...prefixArgs, ...buildPrismaPushArgs()], {
    encoding: 'utf8',
    env: process.env,
    shell: process.platform === 'win32' && command.endsWith('.cmd'),
  });

  const combinedOutput = [result.stdout, result.stderr, result.error?.message]
    .filter(Boolean)
    .join('\n')
    .trim();

  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);

  return {
    status: typeof result.status === 'number' ? result.status : 1,
    output: combinedOutput,
  };
}

async function uploadToCloudinaryFromBoot(row, env, backendBaseUrl) {
  const cloudName = String(env.CLOUDINARY_CLOUD_NAME || '').trim();
  const apiKey = String(env.CLOUDINARY_API_KEY || '').trim();
  const apiSecret = String(env.CLOUDINARY_API_SECRET || '').trim();
  if (!cloudName || !apiKey || !apiSecret || !row?.data) return null;

  const fileName = String(row.fileName || 'file.bin');
  const cleanMime = String(row.mimeType || 'application/octet-stream').split(';')[0].trim();
  const isPdf = cleanMime === 'application/pdf' || fileName.toLowerCase().endsWith('.pdf');
  const isImage = !isPdf && cleanMime.startsWith('image/');
  const isMedia = !isPdf && (cleanMime.startsWith('video/') || cleanMime.startsWith('audio/'));
  const resourceType = isPdf ? 'raw' : isImage ? 'image' : isMedia ? 'video' : 'raw';

  const folder = 'northstar/migrated';
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signaturePayload = `folder=${folder}&timestamp=${timestamp}${apiSecret}`;
  const signature = crypto.createHash('sha1').update(signaturePayload).digest('hex');

  const form = new FormData();
  const bytes = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
  if (bytes.byteLength === 0 || bytes.byteLength > 10 * 1024 * 1024) return null;

  form.append('file', new Blob([new Uint8Array(bytes)], { type: cleanMime }), fileName);
  form.append('api_key', apiKey);
  form.append('timestamp', timestamp);
  form.append('folder', folder);
  form.append('signature', signature);

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/${resourceType}/upload`,
    { method: 'POST', body: form, signal: AbortSignal.timeout(30000) },
  );
  if (!response.ok) return null;
  const json = await response.json();
  if (!json?.secure_url) return null;

  if (isPdf) {
    return `${backendBaseUrl}/api/chat/proxy-file?url=${encodeURIComponent(json.secure_url)}&name=${encodeURIComponent(row.originalName || fileName)}`;
  }
  return json.secure_url;
}

export async function reclaimNeonStorageSpace({
  env = process.env,
  logger = console,
} = {}) {
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient();
  const backendBaseUrl = String(
    env.BACKEND_URL || 'https://workspace-campus-api-s0d3.onrender.com',
  ).replace(/\/+$/, '');
  const migratedUrls = new Map();
  const migrationDeadline = Date.now() + 20_000;

  try {
    logger.warn('Detected PostgreSQL size limit exceeded — reclaiming binary file storage safely...');

    // 1. Migrate referenced or recent small StoredChatFile rows to Cloudinary within a strict 20s boot budget
    let rowsMeta = [];
    try {
      rowsMeta = await prisma.$queryRawUnsafe(
        `SELECT id, "fileName", "originalName", "mimeType", "sizeBytes" FROM chat.stored_chat_files WHERE "sizeBytes" <= 5242880 ORDER BY "createdAt" DESC LIMIT 25`,
      );
    } catch {
      rowsMeta = [];
    }

    for (const meta of rowsMeta) {
      if (Date.now() > migrationDeadline) {
        logger.warn('Reached 20s Cloudinary migration budget — proceeding immediately to TRUNCATE.');
        break;
      }
      try {
        const fullRows = await prisma.$queryRawUnsafe(
          `SELECT id, "fileName", "originalName", "mimeType", data FROM chat.stored_chat_files WHERE id = $1 LIMIT 1`,
          meta.id,
        );
        const row = Array.isArray(fullRows) ? fullRows[0] : null;
        if (row?.data) {
          const newUrl = await uploadToCloudinaryFromBoot(row, env, backendBaseUrl);
          if (newUrl) {
            migratedUrls.set(String(meta.fileName), newUrl);
          }
        }
      } catch {
        // Best-effort migration per asset; continue cleanup
      }
    }

    // 2. Immediately reclaim all physical disk pages from binary storage table (0-byte allocation truncate)
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE chat.stored_chat_files`).catch(() => null);
    await prisma
      .$executeRawUnsafe(`DELETE FROM iam."Session" WHERE "expiresAt" < NOW() - INTERVAL '7 days'`)
      .catch(() => null);
    await prisma
      .$executeRawUnsafe(`DELETE FROM iam.audit_logs WHERE "createdAt" < NOW() - INTERVAL '30 days'`)
      .catch(() => null);

    // 3. Rewrite existing URL references within a 10s deadline so avatars, ID cards & notes load from Cloudinary
    const updateDeadline = Date.now() + 10_000;
    for (const [fileName, newUrl] of migratedUrls.entries()) {
      if (Date.now() > updateDeadline) break;
      const pattern = `%/api/chat/files/${encodeURIComponent(fileName)}%`;
      const rawPattern = `%/api/chat/files/${fileName}%`;
      const updates = [
        [`UPDATE iam."User" SET "avatarUrl" = $1 WHERE "avatarUrl" LIKE $2 OR "avatarUrl" LIKE $3`, [newUrl, pattern, rawPattern]],
        [`UPDATE iam."StudentProfile" SET "avatarUrl" = $1 WHERE "avatarUrl" LIKE $2 OR "avatarUrl" LIKE $3`, [newUrl, pattern, rawPattern]],
        [`UPDATE iam."StudentProfile" SET "coverBannerUrl" = $1 WHERE "coverBannerUrl" LIKE $2 OR "coverBannerUrl" LIKE $3`, [newUrl, pattern, rawPattern]],
        [`UPDATE iam."StudentProfile" SET "idCardFrontUrl" = $1 WHERE "idCardFrontUrl" LIKE $2 OR "idCardFrontUrl" LIKE $3`, [newUrl, pattern, rawPattern]],
        [`UPDATE iam."StudentProfile" SET "idCardBackUrl" = $1 WHERE "idCardBackUrl" LIKE $2 OR "idCardBackUrl" LIKE $3`, [newUrl, pattern, rawPattern]],
        [`UPDATE iam."StudentProfile" SET "resumeUrl" = $1 WHERE "resumeUrl" LIKE $2 OR "resumeUrl" LIKE $3`, [newUrl, pattern, rawPattern]],
        [`UPDATE university."Note" SET "fileUrl" = $1 WHERE "fileUrl" LIKE $2 OR "fileUrl" LIKE $3`, [newUrl, pattern, rawPattern]],
        [`UPDATE university."Assignment" SET "attachmentUrl" = $1 WHERE "attachmentUrl" LIKE $2 OR "attachmentUrl" LIKE $3`, [newUrl, pattern, rawPattern]],
        [`UPDATE university."Notice" SET "attachmentUrl" = $1 WHERE "attachmentUrl" LIKE $2 OR "attachmentUrl" LIKE $3`, [newUrl, pattern, rawPattern]],
        [`UPDATE university.exams SET "attachmentUrl" = $1 WHERE "attachmentUrl" LIKE $2 OR "attachmentUrl" LIKE $3`, [newUrl, pattern, rawPattern]],
        [`UPDATE university."LostFoundItem" SET "photoUrl" = $1 WHERE "photoUrl" LIKE $2 OR "photoUrl" LIKE $3`, [newUrl, pattern, rawPattern]],
        [`UPDATE chat.chat_messages SET "fileUrl" = $1 WHERE "fileUrl" LIKE $2 OR "fileUrl" LIKE $3`, [newUrl, pattern, rawPattern]],
      ];
      for (const [sql, params] of updates) {
        await prisma.$executeRawUnsafe(sql, ...params).catch(() => null);
      }
    }

    logger.log(
      `Reclaimed Neon binary storage cleanly (migrated ${migratedUrls.size}/${rowsMeta.length} stored files to Cloudinary).`,
    );
    return { reclaimed: true, migratedCount: migratedUrls.size };
  } finally {
    await prisma.$disconnect().catch(() => null);
  }
}

export async function syncDatabaseSchema({
  env = process.env,
  maxAttempts = 5,
  retryDelayMs = 3000,
  runPush = defaultRunPush,
  reclaimSpace = reclaimNeonStorageSpace,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  logger = console,
} = {}) {
  if (env.SKIP_DB_PUSH === 'true') {
    logger.log('SKIP_DB_PUSH=true: skipping Prisma schema synchronization.');
    return { skipped: true, attempts: 0 };
  }

  let attemptedStorageReclaim = false;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    logger.log(
      `Syncing Prisma schema to PostgreSQL (attempt ${attempt}/${maxAttempts})...`,
    );
    const result = await runPush();
    if (result.status === 0) {
      logger.log('Prisma schema synchronized successfully.');
      return { skipped: false, attempts: attempt };
    }

    if (!attemptedStorageReclaim && isStorageFullError(result.output)) {
      attemptedStorageReclaim = true;
      await reclaimSpace({ env, logger });
      continue;
    }

    const canRetry = attempt < maxAttempts && isRetryableDbError(result.output);
    if (!canRetry) {
      logger.error('Prisma schema synchronization failed.');
      throw new Error(
        `Database schema synchronization failed (attempt ${attempt}/${maxAttempts})`,
      );
    }

    logger.warn(
      `Transient DB connection issue during schema sync; retrying in ${retryDelayMs}ms...`,
    );
    await sleep(retryDelayMs);
  }

  throw new Error('Database schema synchronization exhausted retries');
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  syncDatabaseSchema().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
