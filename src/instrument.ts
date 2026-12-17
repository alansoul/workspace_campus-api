/**
 * @file instrument.ts
 * @description Initializes Sentry error tracking and performance tracing before NestJS loads.
 * @architecture Imported at the very top of `src/main.ts` so Sentry hooks into Express and Node
 * internals prior to application startup; stays disabled when `SENTRY_DSN` is unset.
 */

import * as Sentry from '@sentry/nestjs';

// Read and trim the Sentry Data Source Name; an empty or missing value leaves Sentry disabled.
const dsn = process.env.SENTRY_DSN?.trim();

if (dsn) {
  // Why: Sample 20% of traces in production by default to balance observability and quota,
  // while defaulting to 0% in local/dev environments unless SENTRY_TRACES_SAMPLE_RATE is set.
  Sentry.init({
    dsn,
    environment: process.env.NODE_ENV || 'development',
    release: process.env.RENDER_GIT_COMMIT || process.env.npm_package_version,
    tracesSampleRate: Number(
      process.env.SENTRY_TRACES_SAMPLE_RATE ??
        (process.env.NODE_ENV === 'production' ? '0.2' : '0'),
    ),
  });
}

/**
 * Indicates whether Sentry monitoring was initialized at startup (true when `SENTRY_DSN` is provided).
 */
export const isSentryEnabled = Boolean(dsn);
