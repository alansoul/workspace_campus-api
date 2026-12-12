# Local Development & Onboarding Guide

Complete developer onboarding guide for running **Northstar Campus** (`campus-api`, `campus-web`, and `campus_mobile`) locally using native toolchains or Docker Compose.

---

## 1. Prerequisites

Install these required tools before cloning the repositories:

| Tool | Required Version | Purpose |
| :--- | :--- | :--- |
| **Node.js** | `>= 20.0.0` (LTS) | Runs `campus-api` and `campus-web` |
| **pnpm** | `>= 12.x` (`corepack enable`) | Workspace dependency manager (matches `packageManager: pnpm@12.4.1`) |
| **PostgreSQL** | `16+` (Neon Cloud or local Docker) | Primary multi-schema database (`iam`, `university`, `chat`, `freelance`) |
| **Flutter SDK** | `^3.13.7` (with Android SDK / Visual Studio C++ on Windows) | Builds `campus_mobile` for Android, Windows Desktop, and Web |
| **Docker Desktop** | Optional (Compose v2) | Containerized local runs via `docker-compose.yml` |

```mermaid
flowchart LR
  Clone["Clone 3 Repos<br/>campus-api + campus-web + campus_mobile"] --> Env["Configure .env & .env.local"]
  Env --> DB["Run pnpm db:sync && pnpm seed"]
  DB --> API["Start campus-api (:4000/api)"]
  API --> Web["Start campus-web (:3000)"]
  API --> Mobile["Run campus_mobile (Windows / Android / Web)"]
```

---

## 2. Database & Cloud Backing Services Setup

`campus-api` requires two PostgreSQL connection strings in `campus-api/.env` (`prisma/schema/base.prisma`):
- `DATABASE_URL`: Pooled connection string (used at runtime by `@prisma/client`)
- `DIRECT_URL`: Direct non-pooled connection string (used by Prisma CLI migrations and `db push`)

### Optional Cloud Providers & Built-In Fallbacks

| Service | Env Keys | Local Development Behavior If Omitted |
| :--- | :--- | :--- |
| **OTP Cache (`OtpService`)** | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | Falls back automatically to an in-memory OTP store for local development |
| **Email Delivery (`MailService`)** | `RESEND_API_KEY`, `BREVO_API_KEY`, `GMAIL_USER` + `GMAIL_APP_PASSWORD`, or `SMTP_HOST` | Logs OTP codes to the server console in non-production environments |
| **AI Copilot (`CopilotService` / `AiService`)** | `GEMINI_API_KEY`, `HUGGINGFACE_API_KEY`, `GROQ_API_KEY`, `OPENAI_API_KEY` | Students can still supply Bring-Your-Own-Key (BYOK) via Copilot Settings or inspect DB-grounded fallback responses |
| **WebRTC Calls (`ChatController`)** | `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `NEXT_PUBLIC_LIVEKIT_URL` | Messaging and presence continue via Socket.IO; call token minting returns configuration error until set |
| **Bot Verification (`TurnstileService`)** | `TURNSTILE_SECRET`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | Skips external Cloudflare verification when secret is unset in development |

---

## 3. Running Backend (`campus-api`)

```powershell
cd campus-api
Copy-Item .env.example .env
# Populate DATABASE_URL, DIRECT_URL, and JWT_SECRET inside .env

corepack enable
pnpm install --frozen-lockfile
pnpm prisma:generate
pnpm prisma:push
pnpm seed
pnpm start:dev
```

Verify the server is live at [http://localhost:4000/api/health](http://localhost:4000/api/health).

### Demo Seed Credentials (`prisma/seed.ts`)

Running `pnpm seed` creates a verified sample institution (`IIITNR`, `iiitnr.edu.in`) and an administrator account for local testing:

- **Email:** `admin@iiitnr.edu.in`
- **Password:** `Admin@123456`

*(Rotate or remove demo credentials before deploying to any shared or production database.)*

---

## 4. Running Web Frontend (`campus-web`)

```powershell
cd campus-web
Copy-Item .env.example .env.local

corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000). Next.js automatically rewrites `/api/:path*` to `http://localhost:4000/api/:path*` in development (`next.config.ts`).

---

## 5. Running Flutter Client (`campus_mobile`)

By default, `ApiEndpoints.baseUrl` points to `https://workspace-campus-api-s0d3.onrender.com/api`. Override `API_URL` at launch time via `--dart-define` to connect to your local `campus-api` instance:

```powershell
cd campus_mobile
flutter pub get

# Option A: Windows Desktop -> http://localhost:4000/api
flutter run -d windows --dart-define=API_URL=http://localhost:4000/api

# Option B: Android Emulator -> http://10.0.2.2:4000/api (host loopback)
flutter run -d android --dart-define=API_URL=http://10.0.2.2:4000/api

# Option C: Web Browser Live Preview
flutter run -d web-server --web-hostname 0.0.0.0 --web-port 8080 --dart-define=API_URL=http://localhost:4000/api
```

Note that `ApiEndpoints.isSecureEndpoint()` enforces HTTPS for all remote hosts and permits HTTP only on `localhost`, `127.0.0.1`, and Android emulator loopback `10.0.2.2`.

---

## 6. Running with Docker Compose

Both `campus-api` and `campus-web` include multi-stage production Dockerfiles and `docker-compose.yml` manifests:

```powershell
# Terminal 1: Backend container on port 4000
cd campus-api
docker compose up --build

# Terminal 2: Standalone Next.js container on port 3000
cd campus-web
docker compose up --build
```

---

## 7. Local Troubleshooting

| Symptom | Root Cause | Resolution |
| :--- | :--- | :--- |
| Prisma fails on `prisma:push` with `P1001` | `DIRECT_URL` blocked or SSL mode missing | Ensure `?sslmode=require` on Neon `DIRECT_URL` and check network firewall |
| `401 Unauthorized` loop on Web `localhost:3000` | `campus-api` running on different port or `JWT_SECRET` mismatch | Confirm `campus-api` runs on `:4000`, `NODE_ENV=development` (non-Secure cookies on HTTP), and clear browser cookies |
| Android emulator cannot reach `:4000` | Emulator maps host machine loopback to `10.0.2.2` | Launch Flutter with `--dart-define=API_URL=http://10.0.2.2:4000/api` |
| `next start` prints warning in production | `output: 'standalone'` is enabled in `next.config.ts` | Run the generated standalone entrypoint `node .next/standalone/server.js` (as used by `Dockerfile`) |
| Copilot returns `Campus Daily Quota Reached (20/20)` | System-managed AI key reached per-user 20/day limit | Supply a personal BYOK key in Copilot settings or wait for daily UTC date rollover |
