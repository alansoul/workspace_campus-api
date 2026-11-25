# Security, Rate Limiting & Operations Runbook

Production security controls, CI/CD pipelines, and command reference for **Campus API** (workspace_campus-api).

## 1. Security & Trust Boundaries

| Control Layer | Implementation | Source Reference |
| :--- | :--- | :--- |
| **HTTP Headers** | helmet({ crossOriginResourcePolicy: { policy: \'cross-origin\' } }) | [main.ts](../../src/main.ts) |
| **Body Size DoS Guard** | express.json({ limit: \'2mb\' }); Multer streams chat uploads up to 100MB | [main.ts](../../src/main.ts) |
| **Input Validation** | Global ValidationPipe (whitelist: true, 	ransform: true, orbidNonWhitelisted: true) | [main.ts](../../src/main.ts) |
| **Global Rate Limiting** | ThrottlerGuard via APP_GUARD: **50 requests / 60s** | [app.module.ts](../../src/app.module.ts) |
| **AI Endpoint Throttles** | /api/ai/chat: **20/min**; /api/ai/validate-key: **10/min** | [ai.controller.ts](../../src/modules/ai/controllers/ai.controller.ts) |
| **WebSocket Identity** | ChatGateway validates JWT from handshake uth.token or cookies | [chat.gateway.ts](../../src/modules/chat/chat.gateway.ts) |

## 2. CI/CD Pipeline

Defined in [ci.yml](../../.github/workflows/ci.yml): pnpm prisma generate → pnpm lint (oxlint) → pnpm test (itest run) → pnpm build (
est build).
