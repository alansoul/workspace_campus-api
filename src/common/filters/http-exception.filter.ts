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

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & { requestId?: string }>();
    const requestId = request.requestId;

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | object = 'Internal server error';

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const res = exception.getResponse();
      message =
        typeof res === 'object' && res !== null && 'message' in res
          ? (res as { message: string | string[] }).message
          : res;
    } else if (exception instanceof Error) {
      message =
        process.env.NODE_ENV === 'production'
          ? 'Internal server error'
          : exception.message;
    }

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
