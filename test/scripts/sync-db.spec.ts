import { describe, it, expect, vi } from 'vitest';
import {
  buildPrismaPushArgs,
  isRetryableDbError,
  isStorageFullError,
  syncDatabaseSchema,
} from '../../scripts/sync-db.mjs';

describe('Production Prisma schema sync runner', () => {
  it('builds safe non-destructive prisma db push flags without data-loss arguments', () => {
    const args = buildPrismaPushArgs();
    expect(args).toEqual([
      'db',
      'push',
      '--skip-generate',
      '--schema=prisma/schema',
    ]);
    expect(args).not.toContain('--accept-data-loss');
    expect(args).not.toContain('--force-reset');
  });

  it('recognizes transient Neon serverless wakeup connection errors', () => {
    expect(isRetryableDbError("Error: P1001 Can't reach database server")).toBe(true);
    expect(isRetryableDbError('Connection terminated unexpectedly ETIMEDOUT')).toBe(true);
    expect(
      isRetryableDbError('Error: Found impossible to execute step without --accept-data-loss'),
    ).toBe(false);
  });

  it('skips schema push only when SKIP_DB_PUSH is explicitly true', async () => {
    const runPush = vi.fn();
    const res = await syncDatabaseSchema({
      env: { SKIP_DB_PUSH: 'true' },
      runPush,
      sleep: async () => {},
      logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    expect(res).toEqual({ skipped: true, attempts: 0 });
    expect(runPush).not.toHaveBeenCalled();
  });

  it('retries transient wakeup failures and succeeds when Neon wakes up', async () => {
    const runPush = vi
      .fn()
      .mockResolvedValueOnce({ status: 1, output: "Error: P1001 Can't reach database server" })
      .mockResolvedValueOnce({ status: 0, output: 'The database is already in sync.' });

    const sleeps: number[] = [];
    const res = await syncDatabaseSchema({
      env: {},
      maxAttempts: 4,
      retryDelayMs: 250,
      runPush,
      sleep: async (ms: number) => {
        sleeps.push(ms);
      },
      logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(res).toEqual({ skipped: false, attempts: 2 });
    expect(runPush).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([250]);
  });

  it('fails immediately without retrying on non-retryable schema errors', async () => {
    const runPush = vi.fn().mockResolvedValue({
      status: 1,
      output: 'There are warnings that cannot be applied without --accept-data-loss',
    });

    await expect(
      syncDatabaseSchema({
        env: {},
        maxAttempts: 5,
        retryDelayMs: 100,
        runPush,
        sleep: async () => {},
        logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
      }),
    ).rejects.toThrow('Database schema synchronization failed');
    expect(runPush).toHaveBeenCalledTimes(1);
  });

  it('reclaims Neon binary storage once and retries when project size limit is exceeded', async () => {
    expect(
      isStorageFullError(
        'Error: ERROR: could not extend file because project size limit (1024 MB) has been exceeded',
      ),
    ).toBe(true);

    const runPush = vi
      .fn()
      .mockResolvedValueOnce({
        status: 1,
        output: 'ERROR: could not extend file because project size limit (1024 MB) has been exceeded',
      })
      .mockResolvedValueOnce({ status: 0, output: 'The database is now in sync.' });

    const reclaimSpace = vi.fn().mockResolvedValue({ reclaimed: true, migratedCount: 12 });

    const res = await syncDatabaseSchema({
      env: {},
      maxAttempts: 5,
      retryDelayMs: 50,
      runPush,
      reclaimSpace,
      sleep: async () => {},
      logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(res).toEqual({ skipped: false, attempts: 2 });
    expect(reclaimSpace).toHaveBeenCalledTimes(1);
    expect(runPush).toHaveBeenCalledTimes(2);
  });
});
