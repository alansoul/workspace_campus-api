# Environment Variable Matrix & Security Reference (`campus-api`)

Authoritative audit of environment variables consumed across `campus-api/src/` and `campus-api/prisma/schema/`. Never commit populated `.env` files to version control.

---

## 1. Core Server & Security

| Variable | Classification | Default | Purpose |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | Runtime | `development` | Controls production cookie `secure` flags and log formatting |
| `PORT` | Runtime | `4000` | HTTP + Socket.IO listener port (`main.ts`) |
| `FRONTEND_URL` | Runtime | `http://localhost:3000` | Explicit CORS allowed origin and OAuth callback frontend redirect |
| `BACKEND_URL` | Runtime | Local: `http://localhost:4000`; production: `https://workspace-campus-api-s0d3.onrender.com` | Canonical origin used for constructing file/upload links |
| `JWT_SECRET` | **Critical Secret** | — | Signing secret for JWT access tokens (`IamModule`) |
| `ADMIN_EMAIL` | Runtime | — | Fallback administrator identity override |
| `TURNSTILE_SECRET` | **Critical Secret** | — | Cloudflare Turnstile server-side challenge secret (`TurnstileService`) |
| `TURNSTILE_HOSTNAMES` | Runtime | `localhost,127.0.0.1` | Comma-separated allowed Turnstile hostnames |

---

## 2. Database & Ephemeral OTP Cache

| Variable | Classification | Purpose |
| :--- | :--- | :--- |
| `DATABASE_URL` | **Critical Secret** | Pooled PostgreSQL URL (`prisma/schema/base.prisma`) |
| `DIRECT_URL` | **Critical Secret** | Unpooled direct PostgreSQL URL for Prisma CLI push/migrations |
| `UPSTASH_REDIS_REST_URL` | Integration Key | Upstash Redis REST URL (`OtpService`; falls back to memory in local dev) |
| `UPSTASH_REDIS_REST_TOKEN` | **Critical Secret** | Upstash Redis REST access token |
| `EXPOSE_DEV_OTP` | Runtime Flag | Returns generated OTP in non-production API responses (`false` in prod) |

---

## 3. Mail Providers (`MailService`)

| Variable | Classification | Purpose |
| :--- | :--- | :--- |
| `EMAIL_FROM` | Runtime | Primary verified sender header |
| `RESEND_API_KEY` | Integration Key | Resend HTTPS transactional mail API key |
| `BREVO_API_KEY` | Integration Key | Brevo HTTPS mail delivery key |
| `BREVO_FROM_EMAIL` | Runtime | Verified Brevo sender email |
| `GMAIL_USER` / `GMAIL_APP_PASSWORD` | Integration Secret | Optional Gmail SMTP transport credentials |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | Integration Secret | Generic SMTP fallback settings |
| `DEV_OVERRIDE_EMAIL` | Runtime | Optional development email sink (e.g., `dev@example.com`) |

---

## 4. Google OAuth, Gmail Sync, LiveKit, AI & Observability

| Variable | Classification | Purpose |
| :--- | :--- | :--- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` | OAuth Secret | Sign-in with Google SSO; production callback: `https://workspace-campus-api-s0d3.onrender.com/api/auth/google/callback` |
| `GOOGLE_GMAIL_CLIENT_ID`, `GOOGLE_GMAIL_CLIENT_SECRET`, `GOOGLE_GMAIL_REDIRECT_URI`, `GOOGLE_REDIRECT_URI` | OAuth Secret | User-consented academic Gmail sync; production callback: `https://workspace-campus-api-s0d3.onrender.com/api/universities/auth/google-gmail/callback`; `GOOGLE_REDIRECT_URI` is a legacy override if set |
| `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`, `GOOGLE_DRIVE_REDIRECT_URI` | OAuth Secret | Google Drive sync; production callback: `https://workspace-campus-api-s0d3.onrender.com/api/university/auth/google-drive/callback` |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_REDIRECT_URI` | OAuth Secret | GitHub MCP connection; production callback: `https://workspace-campus-api-s0d3.onrender.com/api/mcp/github/callback` |
| `GMAIL_WEBHOOK_URL`, `GMAIL_WEBHOOK_SECRET` | Integration Secret | Optional outbound HTTPS mail webhook bridge; only change its URL if that external bridge endpoint changes |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | **Critical Secret** | Mints 4-hour signed WebRTC room JWTs (`ChatController`) |
| `GEMINI_API_KEY`, `HUGGINGFACE_API_KEY`, `GROQ_API_KEY`, `OPENAI_API_KEY` | Integration Key | Server-side AI providers for `AiModule` / `CopilotModule` (plus user BYOK) |
| `SENTRY_DSN`, `SENTRY_TRACES_SAMPLE_RATE` | Runtime / Key | Sentry NestJS error & trace reporting (`instrument.ts`) |
| `RENDER_GIT_COMMIT` | Platform Env | Populated by Render for release commit tagging |

---

## Production Pre-Flight Checklist

1. Set `NODE_ENV=production` and leave `EXPOSE_DEV_OTP` unset or `false`.
2. Ensure `?sslmode=require` on both `DATABASE_URL` and `DIRECT_URL`.
3. Provision a strong 64+ character `JWT_SECRET` and rotate any demo seed credentials (`prisma/seed.ts`).
4. Verify `FRONTEND_URL` points strictly to the deployed production domain.
5. Set `BACKEND_URL=https://workspace-campus-api-s0d3.onrender.com`; update OAuth callback variables and provider allowlists to match the production callback URLs above.

## Provider Dashboard URLs

When the backend hostname changes, update the corresponding provider settings as well:

- **Google Auth Platform → Branding:** set the user-facing app name and published branding. The account chooser's “continue to …” text is branding, not a reliable indicator of the callback host.
- **Google Auth Platform → Clients:** add the production Google sign-in, Gmail, and Drive callback URLs above to the authorized redirect URIs for each matching OAuth client. Remove old callback URLs after the new flow works. Update any configured `GOOGLE_REDIRECT_URI` legacy override too.
- **GitHub OAuth App:** set the authorization callback URL to `https://workspace-campus-api-s0d3.onrender.com/api/mcp/github/callback` if GitHub MCP sign-in is enabled.
- **Razorpay Webhooks:** set the endpoint to `https://workspace-campus-api-s0d3.onrender.com/api/finance/webhooks/razorpay`.
- **Cashfree Webhooks:** set the endpoint to `https://workspace-campus-api-s0d3.onrender.com/api/finance/webhooks/cashfree`.

`GMAIL_WEBHOOK_URL` is an outbound mail bridge setting, not the Google sign-in callback; leave it unchanged unless that bridge's endpoint itself changes.
