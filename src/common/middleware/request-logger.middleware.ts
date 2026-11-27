import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { NextFunction, Request, Response } from 'express';

type TrackedRequest = Request & { requestId?: string };

@Injectable()
export class RequestLoggerMiddleware implements NestMiddleware {
  private readonly logger = new Logger('HTTP');

  use(req: TrackedRequest, res: Response, next: NextFunction) {
    const incomingId = req.headers['x-request-id'];
    const requestId =
      typeof incomingId === 'string' && incomingId.trim().length > 0
        ? incomingId.trim()
        : randomUUID();

    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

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
        this.logger.log(line);
      }
    });

    next();
  }
}
