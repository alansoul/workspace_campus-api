/**
 * @file request-logger.middleware.ts
 * @description Express/Nest middleware that assigns a correlation ID (`X-Request-Id`) and logs HTTP request duration and status.
 * @architecture Applied to all routes (`'*'`) in AppModule; its `requestId` is also read by HttpExceptionFilter.
 */
import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { NextFunction, Request, Response } from 'express';

/** Express Request extended with the correlation ID attached by RequestLoggerMiddleware. */
type TrackedRequest = Request & { requestId?: string };

/**
 * Middleware that tags each request with a tracing ID and logs completion metrics.
 */
@Injectable()
export class RequestLoggerMiddleware implements NestMiddleware {
  private readonly logger = new Logger('HTTP');

  /**
   * Attaches `X-Request-Id`, starts a high-resolution timer, and logs the response when finished.
   */
  use(req: TrackedRequest, res: Response, next: NextFunction) {
    // Step 1: Preserve upstream X-Request-Id for distributed tracing or generate a fresh UUID.
    const incomingId = req.headers['x-request-id'];
    const requestId =
      typeof incomingId === 'string' && incomingId.trim().length > 0
        ? incomingId.trim()
        : randomUUID();

    // Step 2: Store the ID on the request for error filters and echo it in response headers.
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    // Step 3: Record monotonic nanosecond start time to measure accurate request latency.
    const startedAt = process.hrtime.bigint();

    res.on('finish', () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
      const rounded = Math.round(durationMs * 10) / 10;
      const line = `[${requestId}] ${req.method} ${req.originalUrl} ${res.statusCode} ${rounded}ms`;

      if (res.statusCode >= 500) {
        this.logger.error(line);
      } else if (durationMs >= 1500) {
        this.logger.warn(`SLOW ${line}`);
      } else if (req.originalUrl !== '/api/health') {
        // Why: Suppress routine 2xx/3xx health-check pings so logs stay readable.
        this.logger.log(line);
      }
    });

    next();
  }
}
