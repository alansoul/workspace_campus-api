# Local Development & Cloud Service Setup (`campus-api`)

Step-by-step instructions to run **Campus API** (`workspace_campus-api`) locally on Windows, macOS, or Linux, or via Docker Compose.

---

## 1. Prerequisites

- **Node.js:** `>= 20.0.0` (LTS)
- **Package Manager:** `pnpm` (`>= 12.x`, enable via `corepack enable`)
- **Database:** PostgreSQL 16 (cloud serverless via [Neon](https://neon.tech/) or a local Docker PostgreSQL container)
- **Optional Cloud Accounts:**
  - [Upstash Redis](https://upstash.com/) for distributed OTP storage *(automatically uses in-memory fallback locally if omitted)*
  - [Resend](https://resend.com/) / [Brevo](https://www.brevo.com/) / Gmail App Password for transactional OTP mail *(logs OTP to terminal in non-production when omitted)*
  - [Google AI Studio](https://aistudio.google.com/) / [Hugging Face](https://huggingface.co/) / [Groq](https://groq.com/) / OpenAI keys for default system AI inference
  - [LiveKit Cloud](https://livekit.io/) for WebRTC audio/video room token minting

---

## 2. Step-by-Step Local Setup

```powershell
git clone https://github.com/alansoul/workspace_campus-api.git campus-api
cd campus-api

# Create local environment file from template
Copy-Item .env.example .env

# Enable pnpm & install dependencies
corepack enable
pnpm install --frozen-lockfile
```

### Configure `.env`

Open `.env` and configure at minimum:
- `DATABASE_URL`: Pooled PostgreSQL URL
- `DIRECT_URL`: Direct non-pooled PostgreSQL URL (required by Prisma CLI for `db push` / migrations)
- `JWT_SECRET`: Random 64+ character secret
- `FRONTEND_URL=http://localhost:3000`
- `PORT=4000`

### Sync Multi-Schema Database & Seed Initial Tenant

```powershell
pnpm prisma:generate
pnpm prisma:push
pnpm seed
```

Running `pnpm seed` creates a starter verified tenant (`IIITNR`, `iiitnr.edu.in`) and administrator account (`admin@iiitnr.edu.in` / `Admin@123456`) for local verification.

### Start Development Server

```powershell
pnpm start:dev
```

Confirm API responsiveness at [http://localhost:4000/api/health](http://localhost:4000/api/health).

---

## 3. Running with Docker Compose

```powershell
cd campus-api
Copy-Item .env.example .env
# Edit DATABASE_URL, DIRECT_URL, JWT_SECRET
docker compose up --build
```

The container builds with multi-stage Node 20 Slim (`Dockerfile`), generates Prisma Client, compiles NestJS (`nest build`), and serves port `4000`.
