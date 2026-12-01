# Campus API (`workspace_campus-api`)

**Multi-tenant REST, Socket.IO, LiveKit WebRTC, and AI orchestration backend powering Northstar Campus for global higher-education institutions.**

Built with NestJS 12, TypeScript 6, Prisma 6 (PostgreSQL multi-schema routing across `iam`, `university`, `chat`, and `freelance`), Upstash Redis, and Vitest.

---

## Architecture Overview

```mermaid
graph TD
  subgraph Clients["Global Client Applications"]
    Web["campus-web<br/>Next.js 16 + Edge Proxy"]
    Mobile["campus_mobile<br/>Android APK + Windows EXE + Web"]
  end

  subgraph Gateway["NestJS 12 API & WebSocket Layer (/api)"]
    Main["Bootstrap (Helmet + ValidationPipe + ThrottlerGuard 50 req/min)"]
    IAM["IamModule (/api/auth, /api/iam)"]
    Uni["UniversityModule (/api/university, /api/admin)"]
    Chat["ChatModule (/api/chat + Socket.IO Gateway)"]
    Free["FreelanceModule (/api/freelance)"]
    AI["AiModule & CopilotModule (/api/ai, /api/copilot)"]
  end

  subgraph Persistence["Data & External Cloud Services"]
    PG[("PostgreSQL 16<br/>Schemas: iam, university, chat, freelance")]
    Redis[("Upstash Redis<br/>(In-memory dev fallback)")]
    Mail["Resend / Brevo / Gmail SMTP"]
    LiveKit["LiveKit Cloud SFU"]
    LLM["Gemini / Groq / OpenAI / Hugging Face"]
  end

  Web -->|"REST / HTTPS"| Main
  Mobile -->|"REST / HTTPS"| Main
  Web <-->|"WebSockets"| Chat
  Mobile <-->|"WebSockets"| Chat

  Main --> IAM
  Main --> Uni
  Main --> Chat
  Main --> Free
  Main --> AI

  IAM --> PG
  IAM --> Redis
  IAM --> Mail
  Uni --> PG
  Chat --> PG
  Chat --> LiveKit
  Free --> PG
  AI --> PG
  AI --> LLM
```

---

## Core Modules & Capabilities

| Module | Prefix | Key Capabilities |
| :--- | :--- | :--- |
| **`IamModule`** | `/api/auth`, `/api/iam` | Global university domain resolution, OTP workflows, Argon2id credentials, Google OAuth2, JWT rotation, `Session` revocation, personal-to-institutional account linking, and academic profile updates |
| **`UniversityModule`** | `/api/university`, `/api/universities`, `/api/admin` | Multi-tenant domain onboarding, master timetables + AI schedule extraction, 75% attendance analytics, student tasks, assignments, exams, practicals, lecture notes + downloads, Q&A forum, events + RSVPs, faculty directory, lost & found, grievances, Gmail circular sync, and tenant admin moderation |
| **`ChatModule`** | `/api/chat` + Socket.IO | Persistent group channels & 1-to-1 DMs, online presence sync, soft/hard delete & message edits, validated Multer file uploads, and 4-hour LiveKit WebRTC call tokens |
| **`FreelanceModule`** | `/api/freelance` | University-scoped project marketplace, proposal bidding (with self-bid prevention), transactional contract award, and client-authorized escrow release ledger (`FUNDS_HELD -> RELEASED`) |
| **`AiModule` & `CopilotModule`** | `/api/ai`, `/api/copilot` | Context-aware drawer proxy, email PII firewall (`[PROTECTED_EMAIL]`), DB-grounded academic responses, 20-query/day system quota, and BYOK support for Hugging Face, Groq, Gemini, and OpenAI |

---

## Local Development Setup

### Prerequisites
- Node.js `>= 20.0.0`
- `pnpm` (`corepack enable`)
- PostgreSQL 16 (Neon Cloud or local Docker PostgreSQL)

### Run Locally (`http://localhost:4000/api`)

```powershell
cd campus-api
Copy-Item .env.example .env
# Populate DATABASE_URL, DIRECT_URL, and JWT_SECRET in .env

corepack enable
pnpm install --frozen-lockfile
pnpm prisma:generate
pnpm prisma:push
pnpm seed
pnpm start:dev
```

Verify health: `curl http://localhost:4000/api/health`

*(Optional backing services: omit Upstash Redis / email keys locally to use automatic in-memory OTP storage and console OTP logging in non-production environments.)*

### Run with Docker Compose

```powershell
cd campus-api
Copy-Item .env.example .env
docker compose up --build
```

---

## Verification Commands

```powershell
pnpm prisma:generate
pnpm lint          # oxlint src/ test/
npx tsc --noEmit   # strict TypeScript check
pnpm test          # Vitest unit/security suite
pnpm test:e2e      # Vitest E2E configuration
pnpm build         # nest build
```

---

## Documentation Hub

- **[Documentation Index](docs/README.md)**
- **[API Contract & Realtime Reference](docs/api-and-events.md)**
- **[Database Schema & ERD](docs/architecture/database-erd.md)**
- **[Local Setup Guide](docs/dev/local-setup.md)**
- **[Environment Variable Matrix](docs/dev/environment-matrix.md)**
- **[Testing Strategy](docs/dev/testing-guide.md)**
- **[Security & Operations](docs/dev/security-and-ops.md)**
- **[Architecture Decision Records](docs/adr/README.md)**
- **[File Map](FILE_MAP.md)** · **[Contributing](CONTRIBUTING.md)** · **[Security Policy](SECURITY.md)**
