/**
 * @file http-exception.filter.ts
 * @description Global NestJS exception filter that formats HTTP error responses, audits security rejections, and reports 5xx errors to Sentry.
 * @architecture Registered globally at the HTTP transport layer; reads `requestId` attached by RequestLoggerMiddleware and logs auth/rate-limit anomalies via SecurityAuditService.
 */
// campus-api/src/common/filters/http-exception.filter.ts
import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import { Request, Response } from 'express';
import { SecurityAuditService } from '../security/security-audit.service.js';

/**
 * Global catch-all exception filter converting thrown errors into consistent JSON responses.
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  /**
   * Handles any uncaught exception thrown during an HTTP request lifecycle.
   */
  catch(exception: unknown, host: ArgumentsHost) {
    // Step 1: Extract Express request/response objects and correlation requestId.
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & { requestId?: string }>();
    const requestId = request.requestId;

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | object = 'Internal server error';

    // Step 2: Distinguish structured Nest HttpExceptions from unexpected runtime errors.
    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();
      message =
        typeof res === 'object' && res !== null && 'message' in res
          ? (res as { message: string | string[] }).message
          : res;
    } else if (exception instanceof Error) {
      // Why: Hide raw internal error messages in production to prevent leaking stack/DB internals.
      message =
        process.env.NODE_ENV === 'production'
          ? 'Internal server error'
          : exception.message;
    }

    // Step 3: Forward security-relevant HTTP rejections to SecurityAuditService for threshold alerting.
    if (status === HttpStatus.UNAUTHORIZED) {
      SecurityAuditService.recordEvent({
        type: 'AUTH_FAILURE',
        ip: request.ip,
        route: request.url,
      });
    } else if (status === HttpStatus.FORBIDDEN) {
      SecurityAuditService.recordEvent({
        type: 'ACCESS_DENIED',
        ip: request.ip,
        route: request.url,
      });
    } else if (status === HttpStatus.TOO_MANY_REQUESTS) {
      SecurityAuditService.recordEvent({
        type: 'RATE_LIMITED',
        ip: request.ip,
        route: request.url,
      });
    }

    // Step 4: Log unexpected 5xx server failures and send exception telemetry to Sentry when configured.
    if (status >= 500) {
      this.logger.error(
        `💥 [${requestId || '-'}] [${request.method}] ${request.url} - Error: ${JSON.stringify(message)}`,
      );
      if (process.env.SENTRY_DSN) {
        Sentry.captureException(exception, {
          tags: {
            requestId: requestId || 'none',
            method: request.method,
            statusCode: String(status),
          },
          extra: {
            path: request.url,
          },
        });
      }
    }

    // Step 5: Respond with a standardized error envelope containing the requestId for debugging.
    response.status(status).json({
      statusCode: status,
      message,
      requestId,
      timestamp: new Date().toISOString(),
      path: request.url,
    });
  }
}

export default HttpExceptionFilter;
