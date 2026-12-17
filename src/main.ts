/**
 * @file main.ts
 * @description Bootstraps the Northstar Campus NestJS API server on Express with security headers,
 * body-size limits, global DTO validation, exception filtering, and CORS allowlisting.
 * @architecture Application entry point (`src/main.ts`); initializes dotenv and Sentry first,
 * creates `AppModule`, serves all routes under the `/api` global prefix, and listens on `PORT` (default `4000`).
 */

import 'dotenv/config'; // Top-level import for ESM
import './instrument.js'; // Sentry instrumentation must initialize before NestJS
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import express from 'express';
import { HttpExceptionFilter } from './common/filters/http-exception.filter.js';

/**
 * Initializes the NestJS Express application, registers global security/parsing/validation
 * middleware and CORS rules, and begins listening for HTTP requests.
 */
async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Trust the upstream Render/Cloudflare proxy so req.ip & ThrottlerGuard use real client IPs
  app.set('trust proxy', 1);
  // Convert thrown exceptions across all routes into a uniform JSON error payload.
  app.useGlobalFilters(new HttpExceptionFilter());

  // Safe ESM body-parser limit (uses default express import)
  // Restrict JSON payload size while allowing multimodal image/video-frame Copilot attachments.
  // Large chat files (up to 100MB) are streamed via Multer in chat.controller.ts.
  app.use(
    express.json({
      limit: '12mb',
      verify: (req: express.Request & { rawBody?: Buffer }, _res, buf) => {
        // Retain raw body buffer strictly for payment/webhook HMAC verification to avoid double-buffering big uploads in RAM
        if (req.originalUrl?.includes('webhook')) {
          req.rawBody = buf;
        }
      },
    }),
  );
  app.use(express.urlencoded({ extended: true, limit: '12mb' }));

  // Configure Helmet to allow cross-origin communication between port 3000 and port 4000
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  // Parse Cookie headers so auth/session cookies are available on incoming requests.
  app.use(cookieParser());
  // Mount every NestJS controller route under /api (e.g., /api/auth/..., /api/chat/...).
  app.setGlobalPrefix('api');

  // Step: Enforce DTO validation globally: strip unknown keys, coerce primitive types, and reject unexpected properties.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  // Step: Build the static + environment-configured CORS allowlist for the web and mobile frontends.
  const allowedOrigins = [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'https://workspace-campus-web.vercel.app',
    'https://workspace-campus-app.vercel.app',
    ...(process.env.FRONTEND_URL ? [process.env.FRONTEND_URL] : []),
    ...(process.env.MOBILE_WEB_URL ? [process.env.MOBILE_WEB_URL] : []),
  ];

  app.enableCors({
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      // Allow requests without an Origin header (mobile clients, curl, server-to-server), explicit allowlist
      // matches, Vercel preview subdomains, local dev ports, and GitHub Codespaces forwarded URLs.
      if (
        !origin ||
        allowedOrigins.includes(origin) ||
        /^https:\/\/[a-z0-9_-]+\.vercel\.app$/i.test(origin) ||
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) ||
        /^https:\/\/[a-z0-9-]+-\d+\.app\.github\.dev$/.test(origin)
      ) {
        callback(null, true);
      } else {
        callback(null, false);
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Cookie',
      'X-Requested-With',
      'x-refresh-token',
      'x-device-key',
      'Accept',
    ],
  });

  // Step: Bind on 0.0.0.0 so cloud hosts (such as Render) can route external traffic to the container port.
  const port = process.env.PORT || 4000;
  await app.listen(port, '0.0.0.0');
  console.log(`🚀 Campus API running on http://localhost:${port}/api`);
}

bootstrap();