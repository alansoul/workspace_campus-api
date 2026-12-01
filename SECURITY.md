# Security Policy (`campus-api`)

Do not file public GitHub issues for security vulnerabilities. Report issues privately via GitHub Security Advisories on `alansoul/workspace_campus-api`.

## Enforced Safeguards

- Global `Helmet` security headers and origin-restricted CORS (`main.ts`)
- Global `ValidationPipe` (`whitelist: true`, `transform: true`, `forbidNonWhitelisted: true`) and 2 MB JSON payload cap
- Global `ThrottlerGuard` (`50 req / 60s`) plus strict limits on AI routes (`20/min` chat, `10/min` key check)
- Argon2id password hashes (`PasswordCredential`) and hashed refresh tokens (`Session`)
- Schema-segmented PostgreSQL access (`iam`, `university`, `chat`, `freelance`) guarded by `JwtAuthGuard` and `RolesGuard`
- PII email scrubbing (`[PROTECTED_EMAIL]`) before external LLM requests
