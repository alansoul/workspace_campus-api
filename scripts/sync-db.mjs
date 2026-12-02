import { spawnSync } from 'node:child_process';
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

export function isRetryableDbError(output) {
  const normalized = String(output || '').toLowerCase();
  return RETRYABLE_PATTERNS.some((pattern) => normalized.includes(pattern));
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

export async function syncDatabaseSchema({
  env = process.env,
  maxAttempts = 5,
  retryDelayMs = 3000,
  runPush = defaultRunPush,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  logger = console,
} = {}) {
  if (env.SKIP_DB_PUSH === 'true') {
    logger.log('SKIP_DB_PUSH=true: skipping Prisma schema synchronization.');
    return { skipped: true, attempts: 0 };
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    logger.log(
      `Syncing Prisma schema to PostgreSQL (attempt ${attempt}/${maxAttempts})...`,
    );
    const result = await runPush();
    if (result.status === 0) {
      logger.log('Prisma schema synchronized successfully.');
      return { skipped: false, attempts: attempt };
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
