# System Architecture (C4 Views)

Architecture blueprints for **Northstar Campus**, structured across C4 Level 1 (System Context), Level 2 (Container & Runtime Topology), Level 3 (Component Internals), and Deployment Infrastructure.

Standalone Mermaid sources are maintained inside [docs/diagrams/](diagrams/).

---

## Level 1: System Context & Polyrepo Topology

Three independently deployable Git repositories under `alansoul/*` share a unified REST contract (`/api/*`), Socket.IO gateway, and LiveKit WebRTC media plane while targeting Web, Android, and Windows Desktop users globally.

Source: [polyrepo-topology.mmd](diagrams/polyrepo-topology.mmd)

```mermaid
flowchart LR
  subgraph Polyrepo["GitHub Polyrepo Topology (alansoul/*)"]
    RepoAPI["workspace_campus-api<br/>(NestJS 12 + Prisma 6 + Socket.IO)<br/>CI: Oxlint + Vitest + Nest Build"]
    RepoWeb["workspace_campus-web<br/>(Next.js 16 + React 19 + Tailwind 4)<br/>CI: ESLint + tsc + Vitest + Next Build"]
    RepoMob["workspace_campus-app<br/>(Flutter 3.13 + Riverpod + Dio)<br/>CI: Format + Analyze + Tests + Web/APK/EXE"]
  end

  subgraph Hosting["Production Runtime & Artifact Distribution"]
    Render["Render Cloud<br/>workspace-campus-api-s0d3.onrender.com"]
    Vercel["Vercel Edge & Node<br/>workspace-campus-web.vercel.app"]
    Binaries["GitHub Releases<br/>app-release.apk & campus_mobile.exe"]
  end

  RepoAPI -->|"Deploy"| Render
  RepoWeb -->|"Deploy"| Vercel
  RepoMob -->|"Release Builds"| Binaries

  Vercel -->|"REST Proxy (/api/*)"| Render
  Vercel -->|"Socket.IO + LiveKit"| Render
  Binaries -->|"HTTPS REST + AuthInterceptor"| Render
  Binaries -->|"Socket.IO + LiveKit"| Render
```

---

## Level 2: Container & External Integrations

Source: [system-architecture.mmd](diagrams/system-architecture.mmd)

```mermaid
flowchart TB
  subgraph Clients["Global Cross-Platform Clients"]
    direction LR
    Web["campus-web<br/>Next.js App Router + Edge Proxy"]
    Mobile["campus_mobile (Android .apk)<br/>Pastel Studio Bento UI + Riverpod"]
    Desktop["campus_mobile (Windows .exe)<br/>Desktop Bento + Obsidian Theme"]
  end

  subgraph Transport["Edge Proxy & Real-Time Channels"]
    NextProxy["src/proxy.ts<br/>JWT Cookie Gate + /api Rewrite"]
    RestHTTP["HTTPS / REST API (/api/*)"]
    SocketIO["Socket.IO Gateway"]
    WebRTC["LiveKit WebRTC SFU"]
  end

  subgraph Backend["campus-api (NestJS 12 + Global ThrottlerGuard 50 req/min)"]
    AppMod["AppModule + HealthController"]
    IAM["IamModule<br/>JWT, OTP, Argon2id, OAuth, Profile"]
    Uni["UniversityModule<br/>Academics, Tasks, Admin, Gmail Sync"]
    Chat["ChatModule<br/>Channels, DMs, 100MB Uploads, Gateway"]
    Freelance["FreelanceModule<br/>Marketplace, Contracts, 13-State Milestones"]
    Finance["FinanceModule<br/>Dual Gateways, Webhooks, Ledger, Admin"]
    AI["AiModule<br/>Drawer Proxy & Multimodal OCR"]
    Copilot["CopilotModule<br/>Intent Triage + 20/day Quota"]
    Prisma["PrismaService<br/>Multi-Schema ORM Client"]
  end

  subgraph Infra["Databases & Cloud Providers"]
    direction LR
    PG[("PostgreSQL 16 (Neon)<br/>Schemas: iam, university, chat, freelance, finance")]
    Redis[("Upstash Redis<br/>OTP Cache + Dev Memory Fallback")]
    Mail["Mail Providers<br/>Resend / Brevo / Gmail SMTP"]
    LLM["AI Providers<br/>Gemini / Groq / OpenAI / Hugging Face"]
    LiveKitCloud["LiveKit Cloud"]
    Disk["Local Disk /uploads"]
  end

  Web --> NextProxy --> RestHTTP
  Web --> SocketIO
  Web --> WebRTC

  Mobile --> RestHTTP
  Mobile --> SocketIO
  Mobile --> WebRTC

  Desktop --> RestHTTP
  Desktop --> SocketIO
  Desktop --> WebRTC

  RestHTTP --> AppMod
  SocketIO --> Chat
  WebRTC --> LiveKitCloud

  AppMod --> IAM
  AppMod --> Uni
  AppMod --> Chat
  AppMod --> Freelance
  AppMod --> AI
  AppMod --> Copilot

  IAM --> Prisma
  Uni --> Prisma
  Chat --> Prisma
  Freelance --> Prisma
  Copilot --> Prisma

  Prisma --> PG
  IAM --> Redis
  IAM --> Mail
  Uni --> Mail
  Chat --> Disk
  Chat --> LiveKitCloud
  AI --> LLM
  Copilot --> LLM
```

---

## Level 3A: Backend Module Decomposition (`campus-api`)

Entrypoint [src/main.ts](../campus-api/src/main.ts) applies global prefix `/api`, `helmet`, `cookie-parser`, `6 MB` JSON payload limits for multimodal Copilot attachments (`100 MB` file streams via Multer in Chat), `HttpExceptionFilter`, and strict `ValidationPipe` (`whitelist: true`, `transform: true`, `forbidNonWhitelisted: true`). [src/app.module.ts](../campus-api/src/app.module.ts) binds global `ThrottlerGuard` (`50 req / 60s`).

> Deep-dive: See [Atlas AI Copilot System Design & Multimodal Pipeline](atlas-copilot-pipeline.md) for the complete voice, media keyframe, dynamic suggestion, clarity, and citation architecture.

Source: [campus-api-modules.mmd](diagrams/campus-api-modules.mmd)

```mermaid
flowchart LR
  App["AppModule<br/>(Global ThrottlerGuard + Sentry)"]

  subgraph IAM["IamModule (/api/auth, /api/iam)"]
    AuthCtrl["AuthController"]
    AuthSvc["AuthService"]
    OtpSvc["OtpService (Redis / Memory)"]
    MailSvc["MailService (Resend/Brevo/SMTP)"]
    PwdSvc["PasswordService (Argon2id)"]
    Guards["JwtAuthGuard + RolesGuard + TurnstileService"]
  end

  subgraph UNI["UniversityModule (/api/university, /api/admin)"]
    UniCtrl["UniversityController"]
    AdminCtrl["AdminController"]
    UniSvc["UniversityService"]
    GmailSvc["GoogleGmailService + CampusEmailSyncService"]
  end

  subgraph CHAT["ChatModule (/api/chat + WebSocket)"]
    ChatCtrl["ChatController (Multer + LiveKit Tokens)"]
    ChatGw["ChatGateway (Socket.IO)"]
    ChatSvc["ChatService"]
  end

  subgraph FREE["FreelanceModule (/api/freelance)"]
    FreeCtrl["FreelanceController"]
    FreeSvc["FreelanceService (Escrow Ledger)"]
  end

  subgraph AI["AiModule & CopilotModule (/api/ai, /api/copilot)"]
    AiCtrl["AiController + AiService"]
    CopilotCtrl["CopilotController + CopilotService"]
  end

  App --> IAM
  App --> UNI
  App --> CHAT
  App --> FREE
  App --> AI
```

---

## Level 3B: Web Feature Capsules (`campus-web`)

Next.js 16 App Router groups public marketing (`(marketing)`), authentication (`(auth)`), institutional onboarding (`(onboarding)/setup`), and protected workspaces (`(workspace)`) guarded at the edge by [src/proxy.ts](../campus-web/src/proxy.ts).

Source: [campus-web-capsules.mmd](diagrams/campus-web-capsules.mmd)

```mermaid
flowchart TB
  Middleware["src/proxy.ts<br/>JWT Cookie Gate + /academics Tenant Gate + /admin Role Gate"]

  subgraph Routes["Next.js 16 App Router Groups"]
    Marketing["(marketing)/<br/>ProductLandingPage, Pricing, FAQ"]
    Auth["(auth)/login & /register<br/>ModernAuthCard, TurnstileWidget, GoogleOAuth"]
    Setup["(onboarding)/setup<br/>5-Step University Claim Wizard"]
    Workspace["(workspace)/<br/>dashboard, academics, chat, freelance, copilot, admin, settings"]
  end

  subgraph Capsules["Feature Capsules (src/features/*)"]
    Academics["academics/<br/>Timetable, Attendance, Notes, Exams, Practicals, CampusAiDrawer"]
    Chat["chat/<br/>ChatApp, Socket.IO Hook, LiveKit Video Overlay"]
    Freelance["freelance/<br/>FreelanceApp, Proposals & Escrow Vaults"]
    Copilot["copilot/<br/>CopilotApp, Three.js Mochi Canvas, BYOK Modal"]
    Admin["admin/<br/>AdminConsoleView + TelemetryGrid"]
  end

  Middleware --> Routes
  Workspace --> Capsules
```

---

## Level 3C: Cross-Platform Flutter Client (`campus_mobile`)

Built with Riverpod state management, `Dio` + `AuthInterceptor` (`401` token refresh queue), `FlutterSecureStorage`, `Socket.IO`, and `LiveKit`. Layout adapts dynamically at the `900px` breakpoint between the **Desktop Bento Rail** (`>= 900px`) and **Mobile Pastel Studio Bento UI** (`< 900px`).

Source: [campus-mobile-architecture.mmd](diagrams/campus-mobile-architecture.mmd)

```mermaid
flowchart TB
  Boot["main.dart<br/>ProviderScope + SentryFlutter + Adaptive Light/Dark Theme"]
  AuthState["AuthController -> LoginScreen | DashboardShell"]

  subgraph Responsive["Adaptive DashboardShell (Breakpoint 900px)"]
    Desktop["Desktop Bento Dashboard (>= 900px)<br/>Rail + Workspace Grid + Mochi Card"]
    Mobile["Mobile Pastel Studio Bento (< 900px)<br/>Radial Ring + Hatched Pulse + FloatingPastelDock"]
  end

  subgraph Modules["Implemented Feature Modules (lib/features/*)"]
    Acad["academics/<br/>Tasks, Assignments, Exams, Practicals, Notes, Events, Desk"]
    ChatMod["chat/<br/>Channels, Direct Messages, LiveKit Calls"]
    FreeMod["freelance/<br/>Gigs, Bids, Escrow Release"]
    CopMod["copilot/ & settings/<br/>Mochi AI Sheet, Custom Coat Studio, Activity Tracker"]
    AdmMod["admin/<br/>AdminConsoleView, User Status & Ticket Moderation"]
  end

  Boot --> AuthState --> Responsive --> Modules
```

---

## Level 4: CI/CD & Cloud Deployment Pipeline

Source: [deployment-and-ci.mmd](diagrams/deployment-and-ci.mmd)

```mermaid
flowchart LR
  Dev["Developer Push / PR to main"] --> APICI["campus-api CI<br/>Prisma Generate + oxlint + vitest + nest build"]
  Dev --> WebCI["campus-web CI<br/>eslint + tsc --noEmit + vitest + next build"]
  Dev --> MobCI["campus_mobile CI<br/>dart format + flutter analyze + flutter test + web preview"]

  APICI -->|"Auto Deploy on main"| RenderDeploy["Render Web Service (:4000/api)"]
  WebCI -->|"Auto Deploy on main"| VercelDeploy["Vercel Edge + Standalone App"]
  MobCI -->|"Tag v* / Dispatch"| Release["GitHub Releases (.apk + Windows .zip)"]
```
