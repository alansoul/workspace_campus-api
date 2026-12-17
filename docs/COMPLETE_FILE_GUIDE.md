# Northstar Campus — Complete File-by-File Codebase Guide

> **One single authoritative reference** explaining every source, schema, config, native Android/Windows, CI/CD, self-hosted deployment, documentation, and test file across the entire **Northstar Campus** platform (`campus-api`, `campus-web`, `campus_mobile`, and `deploy/university-linux/`).

---

## Inventory Overview

| Layer | Files Covered | Stack |
| :--- | :--- | :--- |
| **Workspace Root, Docs & University Linux Kit** | `deploy/university-linux/*` (7) · `docs/*` (Mermaid `.mmd` + guides) | Docker Compose, Caddy, Prometheus, Mermaid v11 |
| **Backend (`campus-api`)** | `148` source/schema/config/script/CI files + `41` `test/` specs | NestJS 12, TypeScript, Prisma 6 (5 PG schemas), Redis/Upstash, MongoDB, Socket.IO, LiveKit, R2/Cloudinary |
| **Web Frontend (`campus-web`)** | `241` source/config/CI files + `20` `test/` specs | Next.js 16 (App Router), React 19, Tailwind CSS 4, Three.js, Axios, Socket.IO, LiveKit React |
| **Flutter Mobile & Desktop (`campus_mobile`)** | `142` active Dart/Android/Windows/CI files + `47` `.gitkeep` scaffold dirs + `18` `test/` specs | Flutter 3.13, Riverpod, Dio, `FlutterSecureStorage`, Android Kotlin, Windows Win32 C++/PowerShell |

### Quick Architecture Links
- Visual Interactive Browser Viewer: [`docs/diagrams/viewer.html`](diagrams/viewer.html)
- Master System Blueprint: [`docs/architecture.md`](architecture.md)
- Auth & Google Cloud Guide: [`docs/auth-and-google-cloud.md`](auth-and-google-cloud.md)

---

## 1. Workspace Root, Docs & Self-Hosted Deployment (`Our-workspace/`)

| File Path | What It Does |
| :--- | :--- |
| `README.md` | Root polyrepo introduction and quick-start guide across API, Web, and Flutter targets. |
| `package.json` | Root workspace package manifest (`pnpm`). |
| `CONTRIBUTING.md` | Contributor guidelines across the polyrepo workspace. |
| `SECURITY.md` | Security vulnerability reporting policy. |
| `CODE_OF_CONDUCT.md` | Community contributor code of conduct. |
| `docs/architecture.md` | Complete C4 & modular system architecture overview indexing all 17 Mermaid blueprints. |
| `docs/auth-and-google-cloud.md` | End-to-end Auth, OTP PoW/Turnstile, Session rotation, Account Merging & Google Cloud integration guide. |
| `docs/diagrams/*.mmd` (17 files) | Validated Mermaid v11 blueprints (`polyrepo-topology`, `system-architecture`, `deployment-and-ci`, `auth-architecture`, `auth-sequence`, `google-cloud-integrations`, `campus-api-modules`, `database-erd`, `storage-and-caching-pipeline`, `campus-web-capsules`, `campus-mobile-architecture`, `academics-sync-pipeline`, `realtime-chat-livekit`, `northstar-workflow-architecture`, `freelance-escrow-flow`, `finance-ledger-and-payouts`, `ai-copilot-flow`). |
| `docs/diagrams/viewer.html` | Interactive pan/zoom/search/Light-Dark HTML Mermaid viewer with `.svg` & `.png` export. |
| `docs/api-and-events.md` | Cross-platform REST endpoints and Socket.IO/LiveKit event contracts. |
| `docs/database-erd.md` | Database table and multi-schema documentation. |
| `docs/flows-and-sequences.md` | Runtime interaction walkthroughs. |
| `docs/globalization-and-tenancy.md` | Global multi-tenant institutional resolution, privacy, and localization rules. |
| `docs/local-development.md` | Local setup instructions across Postgres, NestJS, Next.js, and Flutter. |
| `docs/atlas-copilot-pipeline.md` | Pipeline documentation for Atlas Copilot & 3D companion orchestration. |
| `docs/PROJECT_STATUS_AND_CAPACITY_REPORT.md` | Engineering capacity and feature readiness report. |
| `docs/security-and-ops.md` | Security posture, rate limits, and operational checklist. |
| `docs/runbooks/operations-and-incidents.md` | SRE runbooks for DB exhaustion, Redis/Mongo fallback, AI provider failover, and incident triage. |
| `deploy/university-linux/README.md` | Guide for self-hosting Northstar Workspace (`Postgres 16`, `Mongo 7`, `Redis 7`, `MinIO`, `LiveKit`, `Caddy`) on university Linux servers or MongoDB Atlas M0. |
| `deploy/university-linux/docker-compose.prod.yml` | Production Docker Compose stack launching Postgres, MongoDB, Redis, MinIO, LiveKit, `campus-api`, `campus-web`, Caddy, plus optional `--profile observability` & `--profile local-ai` (Ollama). |
| `deploy/university-linux/Caddyfile` | Caddy reverse proxy & automatic HTTPS router for Web, API (health-checked on `/api/health`), Flutter Web SPA, MinIO media, and LiveKit WebSockets. |
| `deploy/university-linux/.env.university.example` | Environment template for self-hosted `.edu` Linux deployments. |
| `deploy/university-linux/prometheus.yml` | Prometheus scrape config polling `/api/metrics`. |
| `deploy/university-linux/canary-deploy.sh` | Health-gated zero-downtime rolling/canary deploy script aborting if `/api/health` fails. |
| `deploy/university-linux/backup-all.sh` | Automated PostgreSQL & MongoDB backup cron script with 14-day retention. |

---

## 2. Backend Repository (`campus-api/`)

### 2.1 `.github/`, Configs, Docker, Prisma & Scripts (`20` files)
1. `.github/CODEOWNERS` — Assigns `@alansoul` as owner for `*`, `.github/`, `prisma/`, `package.json`, `pnpm-lock.yaml`, `.npmrc`, and `src/`.
2. `.github/ISSUE_TEMPLATE/bug.yml` — GitHub bug report issue form (`module`, `reproduction`, `logs`).
3. `.github/actions/setup-workspace/action.yml` — Composite Action setting up Node 22, `pnpm@12.4.1`, and dependencies.
4. `.github/dependabot.yml` — Weekly `npm` updates (`@nestjs/*` & `prisma` grouped) + monthly `github-actions` updates.
5. `.github/labeler.yml` — PR label rules (`domain: backend`, `domain: database`, `domain: infra`, `domain: docs`).
6. `.github/pull_request_template.md` — PR checklist covering Prisma/API/env sync, `pnpm test`, and `prisma generate`.
7. `.github/workflows/ci.yml` — CI running `prisma generate`, `pnpm lint`, `pnpm test`, and `pnpm build`.
8. `.github/workflows/label-pr.yml` — `pull_request_target` running `actions/labeler@v5`.
9. `.github/workflows/security.yml` — Runs Gitleaks, `vitest run test/security/`, and critical `pnpm audit --prod`.
10. `.github/workflows/stale.yml` — Marks inactive issues/PRs stale at 30d and closes at 7d.
11. `Dockerfile` — Multi-stage `node:20-slim` container building `dist/`, exposing `:4000`, and booting `sync-db.mjs` (`256MB` heap) then `dist/main.js` (`280MB` heap).
12. `package.json` — ESM package manifest defining NestJS 12, Prisma 6, Socket.IO, LiveKit, Mongo, Redis, Argon2, Sentry, and build/test/Prisma scripts.
13. `prisma/schema/base.prisma` — Configures PostgreSQL datasource (`DATABASE_URL`, `DIRECT_URL`) with 5 schemas (`iam`, `university`, `freelance`, `finance`, `chat`).
14. `prisma/schema/iam.prisma` — Defines `iam` enums & models (`University`, `UniversityDomain`, `User`, `UserLinkedEmail`, `PasswordCredential`, `Session`, `StudentProfile`, `FreelancerProfile`, `ClientProfile`, `Organization`, `OrganizationMember`).
15. `prisma/schema/university.prisma` — Defines `university` models (`SubjectCatalog`, `Timetable`, `AttendanceRecord`, `Assignment`, `Practical`, `Exam`, `Notice`, `CampusEvent`, `EventInterest`, `Note`, `Question`, `Complaint`, `UniversityIntegration`, `SyncedExternalEvent`, `StudentTask`, `FacultyMember`, `LostFoundItem`).
16. `prisma/schema/freelance.prisma` — Defines `freelance` models (`Category`, `Skill`, `Job`, `SavedJob`, `SavedTalent`, `Proposal`, `Contract`, `Milestone`, `Deliverable`, `ProjectTask`, `TimeEntry`, `WorkSession`, `ChangeOrder`, `Review`, `Dispute`, `PortfolioProject`, `ServiceListing/Package/Addon/Requirement/Order`, `SavedService`, `CustomOffer`, `TalentInvitation`, `SavedSearch`, `FreelanceNotification`, `SubscriptionContract`, `ConsultationOffering/Booking`, `Gig`, `EscrowTransaction`).
17. `prisma/schema/finance.prisma` — Defines `finance` double-entry & governance models (`ProviderAccount`, `Payment`, `PaymentAttempt`, `ProviderWebhookEvent`, `Transfer`, `Payout`, `Refund`, `LedgerAccount`, `LedgerTransaction`, `LedgerEntry`, `Invoice`, `ReconciliationRecord`, `AuditLog`, `PlatformSetting`, `SupportTicket`, `ContentReport`).
18. `prisma/schema/chat.prisma` — Defines `chat` models (`Community`, `CommunityCategory/Role/Member/Invite/Ban`, `Channel`, `ChannelRoleOverride`, `ChannelMember`, `ChatThread`, `ForumPost`, `ChatMessage`, `MessageReaction`, `PinnedMessage`, `SavedMessage`, `MessageReadReceipt`, `MessageDraft`, `ChatPoll*`, `ChatPaymentRequest`, `ChatEvent*`, `CallSession/Participant`, `CallLink`, `CircleStatus*`, `CircleSticker`, `UserPresence`, `UserDevice`, `CirclePreference`, `BlockedUser`, `ConversationUserState`, `StoredChatFile`).
19. `prisma/seed.ts` — Upserts `IIITNR` sample university + domains and seeds `admin@iiitnr.edu.in` (`ADMIN`, Argon2id hashed).
20. `scripts/sync-db.mjs` — Runs `prisma db push` (5 retries; skipped if `SKIP_DB_PUSH=true`) and automatically offloads `chat.stored_chat_files` to Cloudinary + prunes old sessions/audit logs if Neon storage limit is hit.

### 2.2 Bootstrap, App Core & `src/common/` (`18` files)
21. `src/instrument.ts` — Initializes `@sentry/nestjs` before Nest bootstrap when `SENTRY_DSN` is set.
22. `src/main.ts` — Configures `NestExpressApplication`, `trust proxy`, `HttpExceptionFilter`, 12MB JSON/rawBody (webhooks), `helmet`, `cookieParser`, `/api` prefix, strict `ValidationPipe`, CORS allowlist, and port `4000` listener.
23. `src/app.module.ts` — Root Nest module importing `SentryModule`, `ThrottlerModule` (`1200 req/min`), `MongoModule`, `CacheModule`, and all 10 feature modules; registers `UserAwareThrottlerGuard` and `RequestLoggerMiddleware`.
24. `src/app.controller.ts` — Root `GET /api` health greeting (`Hello World!`).
25. `src/app.service.ts` — Root injectable service returning `'Hello World!'`.
26. `src/app.controller.spec.ts` — Unit test for `AppController.getHello()`.
27. `src/prisma.service.ts` — Extends `PrismaClient` with 5-attempt / 3s-retry Neon wake-up connect and graceful disconnect.
28. `src/common/cache/cache.module.ts` — `@Global()` Nest module exporting `CacheService`.
29. `src/common/cache/cache.service.ts` — Two-tier cache-aside (`250` entry L1 LRU + fail-open L2 `ioredis` / `@upstash/redis`) with single-flight `getOrSet`, `invalidatePrefix`, and stats.
30. `src/common/filters/http-exception.filter.ts` — Global exception filter logging `AUTH_FAILURE` / `ACCESS_DENIED` / `RATE_LIMITED`, forwarding 5xx to Sentry, and masking production 5xx messages.
31. `src/common/guards/user-throttler.guard.ts` — Rate-limit bucket tracker keying by `user:<id>` -> `sess:<sha256>` -> proxy/socket IP.
32. `src/common/guards/user-throttler.guard.spec.ts` — Unit tests for `UserAwareThrottlerGuard.getTracker`.
33. `src/common/middleware/request-logger.middleware.ts` — Assigns `X-Request-Id`, logs HTTP duration (`SLOW` >= 1500ms, skips healthy `/api/health`).
34. `src/common/mongo/mongo.module.ts` — `@Global()` Nest module exporting `MongoService`.
35. `src/common/mongo/mongo.service.ts` — Lazy MongoDB gateway (`northstar` DB) with 3-fail / 30s circuit breaker and bounded `[300, 1500, 6000]ms` async retry queue.
36. `src/common/security/security-audit.service.ts` — 5m sliding-window anomaly tracker escalating `[SECURITY_ALERT]` and Sentry on abuse spikes, plus `maskEmail`.
37. `src/common/storage/cloud-storage.service.ts` — Waterfall uploader (`R2/S3 SigV4` -> `Cloudinary SHA-1` -> local disk), folder taxonomy, Cloudinary signed download fallback (`fetchCloudinaryBytes`), and `materializeUrlOrUploadDataUri`.
38. `src/common/storage/cloud-storage.service.spec.ts` — Unit tests for Cloudinary signed downloads, folder mapping, `/proxy-file`, and data URI materialization.
39. `src/common/utils/bigint-json.util.ts` — Cycle-safe `toJsonSafe` (`BigInt` serializer) and strict `toMinorBigInt`.

### 2.3 `src/modules/iam/` (`17` files)
40. `src/modules/iam/iam.module.ts` — Requires `JWT_SECRET` in production, configures 7d `JwtModule` & Passport `'google'`, exports guards & auth services.
41. `src/modules/iam/controllers/auth.controller.ts` — `@Controller(['auth', 'iam'])` handling domain resolution, Google OAuth + native bridge, SHA-256 OTP PoW challenge, Turnstile/OTP/password auth, campus/Gmail linking, `/me`, `ws-token`, refresh rotation, sessions, and workspace mode switching.
42. `src/modules/iam/dto/auth.dto.ts` — Validation DTOs for OTP, registration, login, password set/reset, email linking, profile updates, and mode switching.
43. `src/modules/iam/services/auth.service.ts` — Core IAM engine: domain resolution, Argon2id/OTP/Google auth, PoW challenges, atomic account merging (`UserLinkedEmail`), 2m single-use Google bridge, rotated DB sessions (`15s` grace cache + reuse revocation), and workspace mode switching.
44. `src/modules/iam/services/mail.service.ts` — Email OTP dispatcher cascading `Brevo -> Gmail Webhook -> Verified Resend -> SMTP -> Sandbox Resend -> Console`.
45. `src/modules/iam/services/otp.service.ts` — Redis/Upstash or in-memory 6-digit OTP store (10m TTL, 25s cooldown, 5-attempt lockout) + `native_challenge:` PoW guard.
46. `src/modules/iam/services/password.service.ts` — Wraps `argon2.argon2id` (`64MB` / `timeCost: 3`) for password hashing & verification.
47. `src/modules/iam/services/password.service.spec.ts` — Unit tests for `PasswordService`.
48. `src/modules/iam/services/turnstile.service.ts` — Verifies Cloudflare Turnstile tokens via `siteverify` (fail-closed in prod).
49. `src/modules/iam/guards/google-auth.guard.ts` — Passport Google guard signing JWT `state` for allowlisted native/loopback redirects.
50. `src/modules/iam/guards/jwt-auth.guard.ts` — Extracts JWT from signed media query token, Bearer header, or cookies; enforces `ACTIVE` user, `ACTIVE` university, and non-revoked session `sid`.
51. `src/modules/iam/guards/optional-jwt-auth.guard.ts` — Hydrates `request.user` when valid cookie/Bearer exists or falls back to anonymous.
52. `src/modules/iam/guards/roles.guard.ts` — Enforces `@Roles(...)` and logs `PRIVILEGE_ESCALATION` security events.
53. `src/modules/iam/decorators/current-user.decorator.ts` — Parameter decorator extracting `request.user`.
54. `src/modules/iam/decorators/roles.decorator.ts` — Route metadata decorator setting `ROLES_KEY`.
55. `src/modules/iam/strategies/google.strategy.ts` — Passport `passport-google-oauth20` strategy requesting `email`/`profile` offline consent.
56. `src/modules/iam/strategies/github.strategy.ts` — Empty `0B` placeholder file.

### 2.4 `src/modules/university/` (`11` files)
57. `src/modules/university/university.module.ts` — Registers University/Admin controllers, sync/profile services, `CloudStorageService`, and `PrismaService`.
58. `src/modules/university/controllers/university.controller.ts` — `@Controller(['university', 'universities'])` handling Gmail/Drive OAuth & sync, campus `claim`, academics CRUD, timetable Socket.IO broadcast, AI OCR, WhatsApp import, asset uploads, and 10-section student profile + ID verification.
59. `src/modules/university/controllers/admin.controller.ts` — Legacy tenant-scoped `@Controller('admin')` (`ADMIN`/`SUPER_ADMIN`) overview, user moderation, and complaint status routes.
60. `src/modules/university/dto/university.dto.ts` — `class-validator` DTOs across all academic modules, OCR, WhatsApp sync, Drive/Gmail, and 10-section student profile.
61. `src/modules/university/dto/university.dto.spec.ts` — Unit tests verifying strict DTO validation for assignments and practicals.
62. `src/modules/university/services/university.service.ts` — Institutional OTP + atomic `claim`, notice/event/RSVP CRUD, `UniversityIntegration` Gmail creds, self-healing assignment statuses, 75% attendance calculator, timetable/`SubjectCatalog` sync, exams/practicals/tasks/complaints/notes/faculty/summary.
63. `src/modules/university/services/academic-sync-profile.service.ts` — Boot/30m and 15m-throttled Gmail/Drive sync, domain lock enforcement, 30d attachment storage (`R2`/`Cloudinary`/`StoredChatFile`), selective WhatsApp import, `SubjectCatalog` derivation, Lost & Found CRUD, binary asset upload, and 10-section profile + HF/Gemini ID OCR.
64. `src/modules/university/services/campus-email-sync.service.ts` — Classifies raw campus emails via `gemini-1.5-flash` with regex fallback.
65. `src/modules/university/services/google-gmail.service.ts` — Legacy `User`-column Gmail OAuth helper and `in:INBOX` academic filter.
66. `src/modules/university/utils/academic-text.utils.ts` — `cleanAcademicMessageText`, deterministic `computeIiitSubjectCredits` (0–4 credits), `buildBatchBranchKey`, and `sanitizeTimetableDays` (8-class cap, `Asia/Kolkata` `isToday`).
67. `src/modules/university/utils/academic-text.utils.spec.ts` — Unit tests for text cleaning, 22-credit IIIT math, batch keys, and timetable sanitization.

### 2.5 `src/modules/chat/` & `src/modules/circle/` (`23` files)
68. `src/modules/chat/chat.module.ts` — Wires Chat REST controller, Socket.IO gateway, service, Mongo stores, and `CloudStorageService`.
69. `src/modules/chat/chat.controller.ts` — LiveKit token, channels/DMs, 100MB upload (`R2`/`Cloudinary`/`StoredChatFile` <=2MB/disk), `GET /files/:filename` (w/ Gmail repair), and allowlisted `GET /proxy-file`.
70. `src/modules/chat/chat.gateway.ts` — Socket.IO gateway for presence, channel/thread rooms, messaging, typing, read receipts, edits/deletes, and call signaling.
71. `src/modules/chat/chat.service.ts` — Default channel seeding, community permissions & slow-mode checks, message CRUD, Mongo read/search sync, `StoredChatFile` ACL enforcement, and cached channels.
72. `src/modules/chat/chat-read-state.store.ts` — MongoDB `$max` monotonic per-user/channel read pointer store (`chat_read_state`).
73. `src/modules/chat/chat-message-search.store.ts` — MongoDB CQRS full-text `$text` message search index (`chat_messages_search`).
74. `src/modules/chat/dto/chat.dto.ts` — `StartDirectChatDto` and `CreateChannelDto`.
75. `src/modules/circle/circle.module.ts` — Wires all 6 Circle controllers & services.
76. `src/modules/circle/circle.controller.ts` — Circle profile/prefs/devices/blocks, conversations/messages/pins/saved/drafts/reactions/forward, files, search, and location routes.
77. `src/modules/circle/circle.service.ts` — Circle profile/prefs/devices/blocks, cached conversation list (`circle:convs:<userId>`), cursor pagination, and location messages.
78. `src/modules/circle/circle-calls.controller.ts` — `@Controller('circle/calls')` for active calls, history, call links, `start`, token, participant updates, device transfer, and leave.
79. `src/modules/circle/circle-calls.service.ts` — `ADAPTIVE_CALL_PRESETS`, LiveKit token minting, multi-device transfer, call logs, and `NS-XXXXXX` call links.
80. `src/modules/circle/circle-commerce.controller.ts` — In-chat UPI payments (`submit-utr`/`confirm`/`reject`/`gateway-order`/`sandbox-capture`/`cancel`) and chat events + RSVPs.
81. `src/modules/circle/circle-commerce.service.ts` — P2P UPI workflow, Razorpay/Cashfree orders via `FinanceService`, event cards & RSVPs, and unified `listCircleEvents`.
82. `src/modules/circle/circle-communities.controller.ts` — Communities, invites, categories, typed channels, roles, overrides, moderation, threads, and forums.
83. `src/modules/circle/circle-communities.service.ts` — Seeds community structures, resolves overrides via `circle-permissions.ts`, manages moderation/threads/forums.
84. `src/modules/circle/circle-media.controller.ts` — GIF search, custom stickers, and polls CRUD/vote/close.
85. `src/modules/circle/circle-media.service.ts` — Tenor/Giphy GIF search + fallback, `CircleSticker`, and `ChatPoll` with Socket.IO broadcasts.
86. `src/modules/circle/circle-permissions.ts` — `CIRCLE_CHANNEL_TYPES`, `CIRCLE_PERMISSIONS`, and `resolveChannelPermissions` engine.
87. `src/modules/circle/circle-status.controller.ts` — 24h status updates feed, create/edit/view/delete, and author mute/unmute.
88. `src/modules/circle/circle-status.service.ts` — Story feed partitioning (`myStatuses`/`recent`/`viewed`/`muted`) enforcing privacy & blocks.
89. `src/modules/circle/dto/circle.dto.ts` — Validation DTOs across all Circle controllers.
90. `src/modules/circle/utils/location-helper.ts` — Map-link parser, Nominatim/Photon/Open-Meteo geocoding, `ipwho.is`/`ipapi.co` IP geo, and campus landmarks.

### 2.6 `src/modules/freelance/` & `src/modules/finance/` (`33` files)
91. `src/modules/freelance/freelance.module.ts` — Registers all 7 Freelance/Organization controllers & 8 services.
92. `src/modules/freelance/controllers/freelance.controller.ts` — Legacy university-scoped `/freelance/gigs`, proposals, `legacy/contracts`, and `escrow/:id/release`.
93. `src/modules/freelance/controllers/marketplace.controller.ts` — Marketplace categories, job discovery/CRUD/bookmarks, and proposals CRUD/status.
94. `src/modules/freelance/controllers/contracts.controller.ts` — Proposal-to-contract acceptance, contract workspace detail, milestone start/deliverables/review, Kanban tasks, time logs, reviews, and disputes.
95. `src/modules/freelance/controllers/organizations.controller.ts` — `@Controller('organizations')` agency create/list/detail/overview/update and member invite/update.
96. `src/modules/freelance/controllers/profiles.controller.ts` — Freelancer/client profiles, publish toggle, analytics, reviews, talent directory/shortlist, and public `/profile/public/:slugOrId`.
97. `src/modules/freelance/controllers/services-marketplace.controller.ts` — 3-tier service listings, saved services, service orders, custom offers, consultations, and subscriptions.
98. `src/modules/freelance/controllers/workflow-growth.controller.ts` — 100MB uploads, portfolios, notifications, pre-hire chat, 7d auto-approve, invitations, saved searches, hourly work sessions, change orders, reputation, and workflow AI.
99. `src/modules/freelance/dto/freelance.dto.ts` — Legacy `CreateGigDto` & `CreateProposalDto`.
100. `src/modules/freelance/dto/marketplace.dto.ts` — Jobs & proposals DTOs.
101. `src/modules/freelance/dto/contracts.dto.ts` — Contracts, deliverables, tasks, time entries, reviews, and disputes DTOs.
102. `src/modules/freelance/dto/profiles-organizations.dto.ts` — Profiles, talent search, organizations, members, and shortlist DTOs.
103. `src/modules/freelance/services/freelance.service.ts` — Legacy gig/proposal/escrow service.
104. `src/modules/freelance/services/marketplace.service.ts` — Seeds 12 default categories, enforces `GLOBAL`/`CAMPUS` job scoping, manages proposals & bookmarks.
105. `src/modules/freelance/services/matching.service.ts` — Deterministic 0–100 `calculateJobMatch` scorer across skills, experience, budget, and trust.
106. `src/modules/freelance/services/contracts.service.ts` — Transactional proposal award + chat channel creation, milestone deliverable/7d-auto-approve state machine, tasks, time, reviews, disputes.
107. `src/modules/freelance/services/organizations.service.ts` — Agency CRUD, `OWNER`/`MANAGER` RBAC, sole-owner protection, and agency metrics.
108. `src/modules/freelance/services/profiles.service.ts` — Sanitized profiles, completeness scoring, visibility-filtered public showcase, talent shortlist, and 6-month analytics.
109. `src/modules/freelance/services/services-marketplace.service.ts` — 3-tier packages/addons, service orders backed by fixed contracts, custom offers, LiveKit consultations, and retainers.
110. `src/modules/freelance/services/workflow-growth.service.ts` — Portfolio CRUD/reorder, notifications, pre-hire chat, anti-ghosting auto-approve, invitations, saved searches, work diary, dual-party change orders, 6-tier reputation, and Ollama/Gemini/template workflow AI.
111. `src/modules/freelance/utils/profile-sanitizer.ts` — Sanitizes external URLs/slugs/arrays and calculates 100-point `computeFreelancerCompleteness`.
112. `src/modules/finance/finance.module.ts` — Registers Razorpay/Cashfree adapters, `LedgerService`, `FinanceService`, `AdminFinanceService`, and 3 finance controllers.
113. `src/modules/finance/controllers/finance.controller.ts` — Gateway status, overview balances, milestone fund/release, provider accounts, withdrawals, and sandbox capture.
114. `src/modules/finance/controllers/admin-finance.controller.ts` — `@Controller('admin/marketplace')` KYC review, dispute adjudication, reconciliation, entity moderation, audit logs, payments/payouts/refunds/webhooks/invoices.
115. `src/modules/finance/controllers/webhooks.controller.ts` — Raw-body HMAC-verified webhook endpoints `POST razorpay` and `POST cashfree`.
116. `src/modules/finance/dto/finance.dto.ts` — Funding order, provider account, and withdrawal DTOs.
117. `src/modules/finance/dto/admin-finance.dto.ts` — KYC, dispute resolution, reconciliation, and moderation DTOs.
118. `src/modules/finance/providers/payment-provider.interface.ts` — `PaymentProvider` interface, timing-safe `safeCompareHmac`, and `isSandboxEnabled`.
119. `src/modules/finance/providers/razorpay.provider.ts` — Razorpay Route orders, transfers, refunds, hex HMAC webhook check, and sandbox fallback.
120. `src/modules/finance/providers/cashfree.provider.ts` — Cashfree Easy Split orders, Base64 HMAC webhook check, and sandbox fallback.
121. `src/modules/finance/services/finance.service.ts` — Milestone/chat funding orders, idempotent webhook capture, 90/10 escrow release + GST `Invoice`, KYC bank registration, `Serializable` withdrawals, and wallet overview.
122. `src/modules/finance/services/admin-finance.service.ts` — Marketplace KPIs, KYC approval, dispute resolution (`SETTLEMENT_PENDING` lock + ledger transfer), reconciliation, payout settle/reverse, and refunds.
123. `src/modules/finance/services/ledger.service.ts` — Immutable double-entry ledger asserting `DEBIT == CREDIT` per transaction and computing account balances.

### 2.7 `src/modules/admin/`, `ai/`, `copilot/`, `mcp/`, `health/` & Configs (`26` files)
124. `src/modules/admin/admin.module.ts` — Wires `AdminGovernanceController`, `SupportIntakeController`, `AdminGovernanceService`, and `AdminSystemHealthService`.
125. `src/modules/admin/controllers/admin-governance.controller.ts` — `@Controller('admin/control')` & `@Controller('support')` governance, student verifications, tickets, reports, and settings.
126. `src/modules/admin/dto/admin-governance.dto.ts` — Governance DTOs across users, ID verifications, universities, moderation, tickets, reports, and settings.
127. `src/modules/admin/services/admin-governance.service.ts` — Campus/Super-admin metrics, user/verification/university/marketplace CRUD, audit feed, and secret-blocking settings.
128. `src/modules/admin/services/admin-system-health.service.ts` — Probes Postgres latency, memory, `CacheService`, `MongoService`, `MailService`, `CloudStorageService`, gateway flags, and 24h failed payments.
129. `src/modules/ai/ai.module.ts` — Wires `AiController` and `AiService`.
130. `src/modules/ai/controllers/ai.controller.ts` — JWT-guarded `POST /ai/chat` (20/min), `POST /ai/validate-key` (10/min), and `GET /ai/capabilities`.
131. `src/modules/ai/dto/ai.dto.ts` — DTOs for drawer chat messages, 50k-char `pageContext`, 256-char BYO key, and key validator.
132. `src/modules/ai/services/ai.service.ts` — Capabilities endpoint, live provider key tester (`gsk_*` Groq, `hf_*` HF, `sk-*` OpenAI, Gemini), and HF -> Gemini -> Groq fallback cascade.
133. `src/modules/ai/services/embeddings.service.ts` — Empty `export {};` placeholder.
134. `src/modules/ai/services/prompt.service.ts` — Empty `export {};` placeholder.
135. `src/modules/ai/utils/ai-time-gateway.util.ts` — Gemini/Groq/HF model discovery & cooldowns, hourly `google.com/generate_204` IST clock sync, DuckDuckGo+Wikipedia search context, and PDF text extraction.
136. `src/modules/ai/utils/ai-time-gateway.util.spec.ts` — Unit tests for web search gating, model discovery, and live context fetchers.
137. `src/modules/copilot/copilot.module.ts` — Wires `CopilotController` and `CopilotService`.
138. `src/modules/copilot/controllers/copilot.controller.ts` — JWT-guarded `POST /copilot/chat`, `GET suggestions`, and `GET models`.
139. `src/modules/copilot/dto/copilot.dto.ts` — Copilot request, attachment, reasoning step, citation, and model catalog types.
140. `src/modules/copilot/services/copilot.service.ts` — 13-model catalog, DB-grounded starters, 20/day system quota, intent routing, Postgres grounding, multimodal cascade, and `[PROTECTED_EMAIL]` scrubbing.
141. `src/modules/mcp/mcp.module.ts` — Wires `McpController` and `McpService`.
142. `src/modules/mcp/mcp.controller.ts` — `@Controller('mcp')` for GitHub OAuth/PAT/repos/issues/notifications and unified `POST execute`.
143. `src/modules/mcp/mcp.dto.ts` — DTOs for GitHub token connect, issue creation, and MCP tool execution.
144. `src/modules/mcp/mcp.service.ts` — Aggregates Gmail/GitHub/Circle connectors, persists GitHub tokens in `UniversityIntegration`, and runs MCP actions.
145. `src/modules/health/health.controller.ts` — `@SkipThrottle()` endpoints `GET /api/health` (DB/Redis/Mongo/Storage/Mail/Sentry probes) and `GET /api/metrics` (Prometheus text).
146. `tsconfig.json` — Strict `NodeNext`/`ES2022` TypeScript config targeting `dist/`.
147. `vitest.config.ts` — Vitest unit config (`**/*.spec.ts`, 30s timeout).
148. `vitest.config.e2e.ts` — Vitest E2E config (`**/*.e2e-spec.ts`).

### 2.8 `campus-api/test/` Spec Inventory (`41` files)
- `test/app.e2e-spec.ts`, `test/scripts/sync-db.spec.ts`
- **Admin:** `test/modules/admin/admin-control-centre.spec.ts`, `admin-finance-governance.spec.ts`
- **AI & Copilot:** `test/modules/ai/huggingface-primary.spec.ts`, `test/modules/ai/controllers/ai.controller.e2e-spec.ts`, `test/modules/copilot/copilot.service.spec.ts`
- **Chat & Circle:** `test/modules/chat/mongo-read-state.spec.ts`, `test/modules/chat/controllers/chat.controller.e2e-spec.ts`, `test/modules/circle/chat-parity-and-mcp.spec.ts`, `circle-calls-and-status.spec.ts`, `circle-communities-ux.spec.ts`, `circle-communities.spec.ts`, `circle-foundation.spec.ts`, `circle-media-and-polls.spec.ts`, `circle-messaging-and-calls.spec.ts`, `circle-payments-events-org.spec.ts`, `location-sharing.spec.ts`
- **Finance & Freelance:** `test/modules/finance/ledger-and-webhooks.spec.ts`, `test/modules/freelance/analytics-saved-talent-reviews.spec.ts`, `contracts-milestones.spec.ts`, `full-freelancer-profile.spec.ts`, `marketplace-matching.spec.ts`, `roles-and-organizations.spec.ts`, `schema-migration.spec.ts`, `workflow-v2-services-growth.spec.ts`, `test/modules/freelance/controllers/freelance.controller.e2e-spec.ts`
- **Health, IAM & University:** `test/modules/health/health.controller.spec.ts`, `metrics-and-selfhosted.spec.ts`, `test/modules/iam/multi-gmail-linking-and-assets.spec.ts`, `test/modules/iam/controllers/auth.controller.e2e-spec.ts`, `test/modules/iam/services/mail-otp.service.spec.ts`, `native-auth.spec.ts`, `turnstile.service.spec.ts`, `test/modules/university/academic-sync-and-profile.spec.ts`, `university-endpoints.spec.ts`, `university-timetable-sync.spec.ts`, `test/modules/university/controllers/university.controller.e2e-spec.ts`
- **Security:** `test/modules/security/security-fixes.spec.ts`, `test/security/marketplace-security.spec.ts`, `test/security/security-hardening.spec.ts`


---

## 3. Web Frontend Repository (`campus-web/`)

### 3.1 `.github/`, Configs, Root App Router & Shared UI (`1–63`)
1. `.github/CODEOWNERS` — Assigns `@alansoul` across workflows, `next.config.ts`, `package.json`, and all `src/features/*` capsules.
2. `.github/ISSUE_TEMPLATE/bug.yml` — Bug report form with capsule selector, repro steps, and console/network logs.
3. `.github/ISSUE_TEMPLATE/feature.yml` — Feature request form capturing problem statement and proposed UX.
4. `.github/actions/setup-workspace/action.yml` — Composite Action setting up pnpm & Node.js 22.
5. `.github/dependabot.yml` — Weekly grouped npm updates (`Next/React/Tailwind`) and monthly GitHub Actions updates.
6. `.github/labeler.yml` — Maps feature/infra/docs globs to `domain:*` PR labels.
7. `.github/pull_request_template.md` — PR checklist covering capsule boundaries, no-localStorage-secrets, `tsc`, `lint`, and responsive breakpoints.
8. `.github/workflows/ci.yml` — Runs `pnpm lint`, `pnpm tsc --noEmit`, `pnpm test`, and `pnpm build`.
9. `.github/workflows/label-pr.yml` — Runs `actions/labeler@v5` on `pull_request_target`.
10. `.github/workflows/security.yml` — Runs Gitleaks, CodeQL JS/TS SAST, and critical `pnpm audit --prod`.
11. `.github/workflows/stale.yml` — Marks stale issues/PRs at 30d and closes at 7d.
12. `next.config.ts` — Configures `output: 'standalone'`, strict CSP/HSTS/`X-Frame-Options: DENY`/`Permissions-Policy`, `/api/:path*` proxy rewrite, and Unsplash image domains.
13. `package.json` — Next 16.4.6 / React 19.2.8 / Tailwind v4 / Three.js / LiveKit / Socket.IO / Sentry / Vitest manifest.
14. `src/app/(auth)/forgot-password/page.tsx` — Password-reset route rendering `ModernAuthCard` (`initialMode="signin"`).
15. `src/app/(auth)/login/page.tsx` — Login route rendering `ModernAuthCard`.
16. `src/app/(auth)/register/page.tsx` — Registration route rendering `ModernAuthCard` (`initialMode="signup"`).
17. `src/app/(auth)/sign-in/page.tsx` — Sign-in route alias rendering `ModernAuthCard`.
18. `src/app/(auth)/sign-up/page.tsx` — Sign-up route alias rendering `ModernAuthCard`.
19. `src/app/(auth)/verify-email/page.tsx` — Email-verification route rendering `ModernAuthCard`.
20. `src/app/(marketing)/about/page.tsx` — Public About page inside `MarketingEditorialPage`.
21. `src/app/(marketing)/categories/page.tsx` — Public marketplace categories directory fetching `listCategories()`.
22. `src/app/(marketing)/contact/page.tsx` — Public Contact editorial page.
23. `src/app/(marketing)/find-work/page.tsx` — Public open-jobs page rendering `PublicMarketplaceView` (`initialTab="jobs"`).
24. `src/app/(marketing)/help/page.tsx` — Public Help Center editorial page.
25. `src/app/(marketing)/hire-talent/page.tsx` — Public talent directory page rendering `PublicMarketplaceView` (`initialTab="talent"`).
26. `src/app/(marketing)/how-it-works/page.tsx` — Public How It Works editorial page.
27. `src/app/(marketing)/layout.tsx` — Route-group passthrough layout for `(marketing)`.
28. `src/app/(marketing)/page.tsx` — Root `/` landing page with scroll-spy, radial glows, `MarketingNavbar`, `HeroSection`, `FloatingSegmentBar`, `AppShowcaseDock`, interactive carousels, FAQ, and `MegaFooter`.
29. `src/app/(marketing)/pricing/page.tsx` — Public Pricing editorial page.
30. `src/app/(marketing)/privacy/page.tsx` — Public Privacy Policy page.
31. `src/app/(marketing)/terms/page.tsx` — Public Terms of Service page.
32. `src/app/(marketing)/trust-and-safety/page.tsx` — Public Trust & Safety page.
33. `src/app/(onboarding)/onboarding/client/page.tsx` — Client onboarding saving `upsertClientProfile()` and navigating to `/client/post-job`.
34. `src/app/(onboarding)/onboarding/freelancer/page.tsx` — Freelancer onboarding saving `upsertFreelancerProfile()` and navigating to `/workspace`.
35. `src/app/(onboarding)/onboarding/page.tsx` — Authenticated role selector (`FREELANCER`, `CLIENT`, `/agency`).
36. `src/app/(onboarding)/setup/page.tsx` — Institutional domain setup route rendering `SetupWizard`.
37. `src/app/(workspace)/academics/page.tsx` — Academics portal gating unauthenticated users (`ProductLandingPage`) and unlinked users (`link-campus`) before rendering `AcademicsApp`.
38. `src/app/(workspace)/admin/[section]/page.tsx` — Dynamic admin section route rendering `AdminConsoleView`.
39. `src/app/(workspace)/admin/page.tsx` — Default `/admin` index route rendering `AdminConsoleView`.
40. `src/app/(workspace)/agency/page.tsx` — Auth-gated agency portal rendering `AgencyWorkspaceView`.
41. `src/app/(workspace)/chat/page.tsx` — Circle portal rendering `ChatApp` (or logged-out `ProductLandingPage`).
42. `src/app/(workspace)/client/[[...slug]]/page.tsx` — Catch-all client workspace route mapping section slugs/aliases into `ClientWorkspaceShell`.
43. `src/app/(workspace)/copilot/page.tsx` — Atlas Copilot SPA route rendering `CopilotApp`.
44. `src/app/(workspace)/dashboard/page.tsx` — Main workspace hub rendering `DiscoverDashboard`.
45. `src/app/(workspace)/freelance/page.tsx` — Freelance marketplace route rendering `FreelanceApp` (or logged-out `ProductLandingPage`).
46. `src/app/(workspace)/layout.tsx` — Authenticated workspace shell providing `WorkspaceLoader`, `CallProvider`, sticky navbar (`NorthstarLogo`, `ObsidianMoonToggle`, `AppLauncher`, `UserProfileMenu`), and error fallback.
47. `src/app/(workspace)/settings/page.tsx` — Settings page managing DP upload, Obsidian theme, Atlas/Mochi 3D studio, campus unlinking, linked Gmail OTP verification, and Admin entry.
48. `src/app/(workspace)/settings/security/page.tsx` — Active device sessions route rendering `SecuritySettingsView`.
49. `src/app/(workspace)/workspace/[[...slug]]/page.tsx` — Catch-all freelancer workspace route mapping slugs/aliases into `FreelancerWorkspaceShell`.
50. `src/app/api/auth/callback/route.ts` — Exchanges backend single-use OAuth `code` via `POST /auth/oauth/bridge` and sets first-party HttpOnly `token`/`refresh_token` cookies before redirecting to `/dashboard`.
51. `src/app/api/health/route.ts` — Next.js `GET /api/health` readiness endpoint.
52. `src/app/favicon.ico` — Root browser `.ico` icon asset (`7,056B`).
53. `src/app/globals.css` — Tailwind v4 global CSS defining ambient gradients, `.chat-workspace` palette, `.dark` theme overrides, studio classes, and `prefers-reduced-motion` rules.
54. `src/app/icon.svg` — Root SVG Northstar squircle app icon.
55. `src/app/layout.tsx` — Root Next.js layout loading `Plus_Jakarta_Sans`, `JetBrains_Mono`, `Newsreader`, `ThemeProvider`, `AuthProvider`, skip link, and `Toaster`.
56. `src/app/mochi-embed/page.tsx` — Standalone transparent Three.js companion embed exposing `window.setMochiConfig` / `window.setMochiState` for Flutter WebViews.
57. `src/app/u/[slug]/page.tsx` — Public portfolio showcase route rendering `PublicFreelancerProfileView`.
58. `src/components/layout/AppLauncher.tsx` — 9-dot app switcher linking all workspace capsules with role-gated Admin entry.
59. `src/components/layout/UserProfileMenu.tsx` — Navbar profile menu syncing `northstar:avatar-updated` events and logout cleanup.
60. `src/components/ui/InteractiveTrendGraph.tsx` — SVG Bezier area/bar chart with pointer scrubbing and threshold marker line.
61. `src/components/ui/NorthstarLogo.tsx` — Animated SVG/3D-tilt logo (`signature`, `loader`, `hover3d`, `idle`).
62. `src/components/ui/ObsidianMoonToggle.tsx` — Light/dark studio toggle with 5 accent palettes and Web Audio SFX.
63. `src/components/ui/northstarSignatureData.ts` — Exports 60 `SIGNATURE_SPARKLES` frame specs and CSS keyframe builder.

### 3.2 `src/features/academics/`, `admin/`, & `auth/` (`64–120`)
64. `src/features/academics/data/academics.data.ts` — Default timetables registry, connectors, Sem 1 CSE/ECE subjects, events, files, coursework, faculty, and lost-found fixtures.
65. `src/features/academics/hooks/useAcademicExtensions.ts` — Live subject CRUD, faculty directory, Lost & Found, Drive status, and connector builder.
66. `src/features/academics/hooks/useAcademicsCoursework.ts` — LocalStorage + Postgres sync hook for coursework, exams, attendance, notices, drive files, tasks, and WhatsApp import.
67. `src/features/academics/hooks/useAcademicsProfile.ts` — Resolves branch/sem/batch, admin flags, timetable overrides, avatars, and `PATCH /auth/me` updates.
68. `src/features/academics/hooks/useAcademicsWorkspace.ts` — Central academics hook orchestrating 90s timetable polling, 30-day Gmail/Drive sync, search, CRUD, and AI drawer state.
69. `src/features/academics/services/academics.service.ts` — Axios API client for all `/universities/*` endpoints + `/chat/upload`.
70. `src/features/academics/types/academics.types.ts` — Academic TypeScript contracts (`FullStudentProfile`, tabs, connectors, coursework, Gemini models).
71. `src/features/academics/ui/AcademicsApp.tsx` — Main Academics workspace shell wiring sidebar, header, quick-search modal, 15 views, modals, AI drawer, and mobile dock.
72. `src/features/academics/ui/AcademicsHeader.tsx` — Sticky header with drawer toggle, live date/greeting, branch/sem selectors, `⌘K` search, and avatar.
73. `src/features/academics/ui/AcademicsIcons.tsx` — SVG icon registry across Academics components.
74. `src/features/academics/ui/AcademicsSidebar.tsx` — Responsive grouped Academics sidebar and student profile footer.
75. `src/features/academics/ui/components/CampusAiDrawer.tsx` — Slide-over AI drawer with model/thinking selectors, <=14k-char PII-scrubbed context, and in-memory SPA BYOK key tester.
76. `src/features/academics/ui/components/LostAndFoundPanel.tsx` — Lost & Found board with filters, drag-drop photo upload, preview modal, and claim/reopen state.
77. `src/features/academics/ui/components/MarkdownRenderer.tsx` — `ReactMarkdown` + `remarkGfm` renderer with copyable syntax-labeled code blocks.
78. `src/features/academics/ui/modals/AdminTimetableUploadModal.tsx` — Admin modal with CSE/ECE presets and AI PDF/image timetable OCR.
79. `src/features/academics/ui/modals/CreateEventModal.tsx` — Modal form creating campus events.
80. `src/features/academics/ui/modals/UploadMaterialModal.tsx` — Drag-drop <=50MB Lecture Drive upload and external resource link modal.
81. `src/features/academics/ui/modals/WhatsAppGroupSyncModal.tsx` — Two-step WhatsApp `.txt` preview & selective announcement/event importer.
82. `src/features/academics/ui/views/AcademicsOverviewView.tsx` — Overview with 75% `InteractiveTrendGraph`, 4 KPI tiles, classes, deadlines, and notices.
83. `src/features/academics/ui/views/AssignmentsView.tsx` — Assignments board with status filters, completion toggle, PDF preview/download, and add modal.
84. `src/features/academics/ui/views/AttendanceView.tsx` — Attendance calculator with <75% alerts, `+ Attended`/`+ Missed`, and subject CRUD.
85. `src/features/academics/ui/views/CalendarView.tsx` — Monthly calendar plotting exams, assignments, practicals, events, and optional classes.
86. `src/features/academics/ui/views/EventsView.tsx` — Campus events grid with category filters, RSVP toggle, attendees modal, and WhatsApp sync trigger.
87. `src/features/academics/ui/views/ExamsView.tsx` — Exams hub with countdown hero, filters, PDF open/download, and admin CRUD modal.
88. `src/features/academics/ui/views/LectureDriveView.tsx` — Lecture Drive browser with star toggle, delete, authenticated blob preview modal, and download.
89. `src/features/academics/ui/views/McpPluginsView.tsx` — Connectors panel for Gmail Campus Sync, Google Drive Sync, and GitHub Education OAuth.
90. `src/features/academics/ui/views/NoticesView.tsx` — Notices reader with Gmail deep links, in-app email/attachment reader, and WhatsApp/manual post modal.
91. `src/features/academics/ui/views/PracticalsView.tsx` — Practicals/labs board with completion toggles, lab manual open/download, and `dueDateStr` picker modal.
92. `src/features/academics/ui/views/ProfileView.tsx` — 10-section student profile/portfolio (`personal`, `academic`, `verification` ID upload+OCR, `skills`, `portfolio`, `experience`, `achievements`, `socials`, `career`+resume PDF, `privacy`).
93. `src/features/academics/ui/views/ResourcesView.tsx` — Faculty Directory (AI PDF/image extraction + manual modal) + `LostAndFoundPanel`.
94. `src/features/academics/ui/views/SubjectsView.tsx` — Live subjects catalog with IIIT credit counters, syllabus progress, CRUD modal, and Atlas AI shortcuts.
95. `src/features/academics/ui/views/TasksView.tsx` — Priority/category To-Do manager split into Open & Completed columns.
96. `src/features/academics/ui/views/TimetableView.tsx` — 5-day timetable matrix with batch selector, period counters, and admin OCR upload.
97. `src/features/academics/utils/academic-file.utils.ts` — Axios path normalization, blob preview/download helpers, text cleaners, `computeIiitSubjectCredits`, and upcoming exam helper.
98. `src/features/academics/utils/academic-file.utils.spec.ts` — Unit tests for file utils, text cleaning, 22-credit IIIT math, and `apiFetch`.
99. `src/features/academics/utils/academics-date.utils.ts` — Greeting, date header, and relative time badge formatters.
100. `src/features/admin/data/admin-nav.ts` — 26 role-scoped `ADMIN_NAV_GROUPS`, icon mappings, `resolveAdminSection`, and RBAC filter predicates.
101. `src/features/admin/services/admin-control.service.ts` — Axios client for `/admin/control/*` and `/admin/marketplace/*` governance APIs.
102. `src/features/admin/types/admin.types.ts` — Contracts for all 26 admin sections, metrics, telemetry, users, and settings.
103. `src/features/admin/ui/AdminConsoleView.tsx` — Admin Control Centre shell with icon rail, sidebar, quick-jump, `WorkspaceModeSwitcher`, auto-refresh, and 26-section router.
104. `src/features/admin/ui/AdminFinanceAndSecurityViews.tsx` — 10 admin views covering KYC, Disputes, Payments, Payouts, Refunds, Invoices, Reconciliation, Webhooks, Audit Logs, Security, and Settings.
105. `src/features/admin/ui/AdminMarketplaceAndWorkViews.tsx` — 7 admin views covering Jobs/Services moderation, Categories/Skills, Reviews/Portfolio, Reports, Contracts, and Tickets.
106. `src/features/admin/ui/AdminOverviewAndHealth.tsx` — Exports `AdminOverviewPanel`, `AdminActivityPanel`, and `AdminSystemHealthPanel`.
107. `src/features/admin/ui/AdminPeopleViews.tsx` — Exports `AdminUsersDirectoryView`, `AdminUniversitiesAndStudentsView`, `AdminAgenciesDirectoryView`, `AdminStaffAccessView`, and `AdminFreelancersAndClientsSummary`.
108. `src/features/admin/ui/AdminPrimitives.tsx` — Admin card, KPI tile, status badge, header, empty state, slide-over drawer, and reason modal primitives.
109. `src/features/admin/ui/AdminStudentVerificationQueue.tsx` — ID-verification queue inspecting front/back IDs + OCR telemetry for approval/rejection/expiry.
110. `src/features/admin/ui/TelemetryGrid.tsx` — Legacy dark KPI telemetry grid & dashboard header.
111. `src/features/auth/hooks/useAuthSession.tsx` — Auth provider hydrating `/auth/me`, caching session metadata, syncing avatars, and exposing `login`/`logout`/`switchWorkspaceMode`.
112. `src/features/auth/hooks/useDomainResolver.ts` — Debounced email domain check allowing `@gmail.com`, blocking consumer mail, and verifying institutional domains via API.
113. `src/features/auth/services/auth.service.ts` — Auth API client with deduped `getCurrentSession` (429 retry), `login`, `logout`, `switchWorkspaceMode`, and session revocation.
114. `src/features/auth/types/auth.types.ts` — Auth TypeScript contracts (`AccountType`, `WorkspaceMode`, `UserRole`, `UserSession`, `SessionDeviceRecord`, `DomainResolution`, `AuthResponse`).
115. `src/features/auth/ui/AuthBackground.css` — Parallax sky, cloud, orbital glow, responsive layout, and reduced-motion styles.
116. `src/features/auth/ui/AuthBackground.tsx` — Pointer-driven RAF parallax backdrop and auth branding header.
117. `src/features/auth/ui/ForgotPasswordForm.tsx` — Turnstile-gated `RESET_PASSWORD` OTP & password-reset form.
118. `src/features/auth/ui/GoogleOAuthButton.tsx` — First-party `/api/auth/google` OAuth link button.
119. `src/features/auth/ui/ModernAuthCard.tsx` — Multi-mode auth card supporting password/OTP sign-in, Google OAuth, signup, password set, and reset flows.
120. `src/features/auth/ui/TurnstileWidget.tsx` — Cloudflare Turnstile widget wrapper managing token readiness & reset callbacks.

### 3.3 `src/features/chat/` (`Circle`) & `copilot/` (`Atlas & Mochi 3D`) (`121–167`)
121. `src/features/chat/context/CallContext.tsx` — Global `CallProvider` managing multi-call LiveKit rooms, hold/resume, cross-device `transferCallHere`, and ringing `IncomingCallModal`.
122. `src/features/chat/hooks/useChat.ts` — Real-time Socket.IO + REST chat hook handling channels/DMs, pagination, drafts, reactions, pins, forwards, polls, UPI payments, events, and calls.
123. `src/features/chat/hooks/useWebRTCCall.ts` — Legacy P2P WebRTC hook (`RTCPeerConnection` w/ STUN/TURN, screen share, queued ICE).
124. `src/features/chat/services/circle.api.ts` — Circle REST client for all `/circle/*` endpoints + `openOrDownloadChatAttachment`.
125. `src/features/chat/types/chat.types.ts` — Circle TypeScript interfaces across messaging, polls, payments, events, calls, statuses, communities, and locations.
126. `src/features/chat/ui/CallsAndStatusPanels.tsx` — Call links/history panel, 24h story composer/viewer/mute (`StatusUpdatesPanel`), and avatar DP uploader.
127. `src/features/chat/ui/ChatApp.tsx` — Main Circle SPA coordinating shell, sidebars, communities, feed, roster, calls, and modals.
128. `src/features/chat/ui/ChatFeed.tsx` — Message feed rendering media previews, GIFs/stickers, polls, locations, contacts, UPI payments, events, threads/forums, wallpapers, pins, and slow mode.
129. `src/features/chat/ui/ChatRoster.tsx` — Right rail showing active call card and online peer roster.
130. `src/features/chat/ui/ChatSidebar.tsx` — Conversations sidebar with search, filter tabs (`All`, `Unread`, `Favourites`, `Direct`, `Channels`, `Archived`), and context menus.
131. `src/features/chat/ui/CircleAppShell.tsx` — Responsive primary desktop rail, mobile strip/bottom nav, presence chip, and Dashboard backlink.
132. `src/features/chat/ui/CircleAvatar.tsx` — Resilient avatar component (`compressImageToAvatarDataUrl` 256px JPEG, auth blob cache for `/chat/files/*`, cross-tab avatar events).
133. `src/features/chat/ui/CirclePanels.tsx` — Multi-view panel router (`home`, `communities`, `updates`, `calls`, `saved`, `events`, `discover`, `files`, `notifications`, `search`, `settings`).
134. `src/features/chat/ui/CommerceEventModals.tsx` — `CHAT_WALLPAPER_THEMES`, `PaymentRequestCard` (UPI/QR/gateway), `ChatEventCardView` (RSVP), and creation modals.
135. `src/features/chat/ui/CommunitySidebar.tsx` — Community space switcher, channel search, and collapsible categorized tree with lock/unread/voice badges.
136. `src/features/chat/ui/CommunityThreadForum.tsx` — `ForumChannelView` (tag filters + pin/lock) and real-time `ThreadDrawer`.
137. `src/features/chat/ui/CommunityWorkbench.tsx` — Community admin console for spaces, categories, channels, role matrix, overrides, deterministic QR invites, and moderation.
138. `src/features/chat/ui/EmojiPickerPopover.tsx` — Tabbed Emoji, GIF, and Sticker popover selector.
139. `src/features/chat/ui/RichMediaModals.tsx` — `StickerCreatorModal`, `CameraCaptureModal`, `LocationShareModal`, `ContactShareModal`, and `PollCreatorModal`.
140. `src/features/chat/ui/VoiceNoteStudio.tsx` — 16-bit mono WAV encoder, `ResilientChatAudio`, and `VoiceRecorderBar` (mic + system audio mixer).
141. `src/features/chat/ui/call/ActiveCallOverlay.tsx` — Full-screen direct WebRTC overlay with PiP, camera flip, screen share, and mute.
142. `src/features/chat/ui/call/IncomingCallModal.tsx` — Ringing incoming call prompt with Accept/Decline.
143. `src/features/chat/ui/call/LiveKitVideoCall.tsx` — Adaptive LiveKit room stage supporting bandwidth profiles, diagnostics, participants/screens drawer, spotlight/grid, multi-call switcher, and hold/resume.
144. `src/features/chat/utils/locationUtils.ts` — Coordinate validators, `buildSafeGoogleMapsUrl`, and Google/Apple/OSM link parser.
145. `src/features/chat/utils/messageFormat.ts` — Quoted-reply codec, audio attachment check, and chat asset URL normalization.
146. `src/features/copilot/engine/atlasAnimations.ts` — 56 choreographed 3D `ATLAS_ANIMATIONS`, prompt matcher, and Web Audio SFX synth.
147. `src/features/copilot/engine/blobCreature.js` — Procedural Three.js Jellyfish plushy geometry, 6 tentacles, face rig, and spring-inertia loop.
148. `src/features/copilot/engine/environments.js` — Three.js studio/meadow/highrise/AR webcam environments and GLSL shadow/sky shaders.
149. `src/features/copilot/engine/furShaders.js` — Marschner/Kajiya-Kay GLSL shell & 3D instanced fur strand shaders.
150. `src/features/copilot/engine/furSystem.js` — Hybrid volumetric shell + up-to-26k tapered instanced GPU fur generator.
151. `src/features/copilot/engine/gpuPhysics.js` — Ping-pong GPGPU 128x128 Verlet fur physics solver with petting/boop/wind physics & DataTexture fallback.
152. `src/features/copilot/hooks/useCopilotOrchestrator.ts` — Manages provider/model/BYOK state, starters, attachments, folders/threads/bookmarks/scheduled prompts, and query execution.
153. `src/features/copilot/hooks/useMochiConfig.ts` — Syncs 3D companion `MochiCustomizationConfig` across components & tabs.
154. `src/features/copilot/services/copilot.service.ts` — 14-model `COPILOT_MODEL_CATALOG`, `/copilot/*` API client, and direct `localhost:11434` Ollama chat.
155. `src/features/copilot/types/copilot.types.ts` — Copilot message, step, attachment, folder, scheduled prompt, and model types.
156. `src/features/copilot/types/mochi.types.ts` — 3D companion config types (`CompanionPersona`, `AtlasEarStyle`, `MochiMood`, `MochiCustomizationConfig`).
157. `src/features/copilot/ui/CopilotApp.tsx` — Atlas Copilot SPA with sidebar, model selector, voice dictation + Talk mode, markdown/citation stream, and studio panels.
158. `src/features/copilot/ui/components/AgentReasoningView.tsx` — Collapsible reasoning pipeline rendering `AgentStep` statuses & snippets.
159. `src/features/copilot/ui/components/AiConfigModal.tsx` — Configures providers/models, Ollama tester, BYOK keys, and inline `MochiCustomizationPanel`.
160. `src/features/copilot/ui/components/AtlasCanvas.tsx` — Interactive Three.js 3D Atlas robot renderer with 20 OLED expressions, ears, accessories, rings, and gestures.
161. `src/features/copilot/ui/components/CopilotOrb.tsx` — Dynamic-imported 3D companion wrapper toggling `AtlasCanvas` vs `MochiCanvas`.
162. `src/features/copilot/ui/components/CopilotPromptBox.tsx` — Multimodal prompt box with drag-drop, context pin, clarity mode, voice, and Talk mode.
163. `src/features/copilot/ui/components/CopilotSidebarPanels.tsx` — Panels for Acts Gallery, Campus Mind, Materials Vault, Bookmarks, Studio, Search, Help, Media Library, and Scheduled Prompts.
164. `src/features/copilot/ui/components/MochiCanvas.tsx` — Three.js WebGL stage mounting plushy geometry, GPU Verlet fur physics, and AR/studio lighting.
165. `src/features/copilot/ui/components/MochiCustomizationPanel.tsx` — Companion customizer for Atlas styling and Mochi GPU fur/scene/lighting sliders.
166. `src/features/copilot/utils/mediaAttachments.ts` — Client attachment classifier, 1280px image compressor, video keyframe extractor, and text slicer.
167. `src/features/copilot/utils/mochi-settings.ts` — Presets, sanitizers, `localStorage` persistence (`northstar_mochi_settings_v3`), and mood inference.

### 3.4 `dashboard/`, `freelance/`, `marketing/`, `setup-wizard/`, `theme/`, `lib/` & Configs (`168–241`)
168. `src/features/dashboard/ui/DiscoverDashboard.tsx` — Signed-in hub with sidebar, campus-link prompt, 4 KPI cards, 7-day pulse chart, app grid, live 3D companion card, and notices.
169. `src/features/dashboard/ui/LinkCampusModal.tsx` — Two-step institutional email OTP linking modal upgrading personal accounts to verified Campus access.
170. `src/features/dashboard/utils/activityTracker.ts` — Trackers for categorized weekly activity bars and Copilot question history.
171. `src/features/freelance/constants/profileCatalog.ts` — 25 social platform options, 6 banner presets, skill/award catalogs, and safe external URL sanitizer.
172. `src/features/freelance/constants/__tests__/profileCatalog.spec.ts` — Co-located tests for social catalogs, URL XSS/placeholder blocking, and RTC diagnostics classifiers.
173. `src/features/freelance/constants/workCategories.ts` — 12 `UNIVERSAL_WORK_CATEGORIES` and 11 `CLIENT_INDUSTRIES`.
174. `src/features/freelance/hooks/useAutoRefresh.ts` — Visibility- and focus-aware polling hook (`12s` default) with in-flight mutex.
175. `src/features/freelance/hooks/useFreelanceGigs.ts` — Legacy `/freelance/gigs` fetch/create hook.
176. `src/features/freelance/services/gatewayCheckout.ts` — Lazy-loads Razorpay `checkout.js` and opens `openRazorpayCheckout`.
177. `src/features/freelance/services/northstar.service.ts` — Core Freelance/Finance API client (jobs, proposals, contracts, Razorpay/Cashfree funding & sandbox capture, milestones, tasks, profiles, media upload, agencies, ledger, admin governance).
178. `src/features/freelance/services/workflowV2.service.ts` — Extended workflow API client (3-tier services/orders, custom offers, portfolios, pre-hire chat, hourly sessions, change orders, LiveKit consultations, subscriptions, reputation, AI assist).
179. `src/features/freelance/types/freelance.types.ts` — Legacy gig/contract TypeScript interfaces.
180. `src/features/freelance/types/northstar.types.ts` — Northstar Workflow TypeScript contracts across marketplace, escrow, ledger, and analytics.
181. `src/features/freelance/ui/ContractDetailModal.tsx` — Legacy contract modal releasing single-step milestone escrow.
182. `src/features/freelance/ui/CreateContractModal.tsx` — Legacy multi-milestone local contract creation modal.
183. `src/features/freelance/ui/FreelanceApp.tsx` — `/freelance` wrapper rendering `NorthstarUnifiedWorkflowHub`.
184. `src/features/freelance/ui/northstar/AdminMarketplaceConsole.tsx` — Governance console for KPIs, KYC & beneficiary queues, disputes, daily reconciliation, moderation, and audit trail.
185. `src/features/freelance/ui/northstar/AgencyWorkspaceView.tsx` — `/agency` studio for creating orgs, switching active agency context, and inviting members with bps revenue splits.
186. `src/features/freelance/ui/northstar/BillingAndInvoicesPanel.tsx` — Financial center with role KPIs, 90/10 commission bar, CSV export, GST invoice ledger & Print PDF modal, and withdrawals.
187. `src/features/freelance/ui/northstar/ClientWorkspaceShell.tsx` — 19-section `/client/*` console with 4-step job wizard, ranked applicants/shortlist/hire/pre-hire chat, company profile, contracts, billing, and services/AI.
188. `src/features/freelance/ui/northstar/ContractRoomPanel.tsx` — Escrow workroom with Razorpay/Cashfree/sandbox funding, deliverable gallery/composer, approve/revision/release, 7d auto-approve, Kanban tasks, time logs, 5-star review, and disputes.
189. `src/features/freelance/ui/northstar/DeliverableMediaGallery.tsx` — Multi-file/folder/URL composer and gallery supporting images, audio/video players, collapsible folders, and Drive/Figma/GitHub cards.
190. `src/features/freelance/ui/northstar/FreelancerProfileEditor.tsx` — 10-tab freelancer portfolio/CV/links/rate/privacy editor with live preview and completeness meter.
191. `src/features/freelance/ui/northstar/FreelancerWorkspaceShell.tsx` — 25-section `/workspace/*` studio covering jobs/proposals/invitations, contracts, time logs, bank linking/withdrawals, billing, portfolio, services, and AI.
192. `src/features/freelance/ui/northstar/NorthstarUnifiedWorkflowHub.tsx` — Shared `/freelance` hub combining Explore, 3-Tier Services, Find Talent, Browse Jobs, Categories, Saved items, Global/Campus toggle, and currency selector.
193. `src/features/freelance/ui/northstar/PastelStudioPrimitives.tsx` — Northstar KPI card, desktop icon rail, active mode card, and editorial hero primitives.
194. `src/features/freelance/ui/northstar/PortfolioGrowthPanel.tsx` — Portfolio CRUD, Hourly Work Timer + Change Orders, LiveKit Consultations & Retainers, Reputation tiers, Invitations/Saved Searches, Notifications, and Workflow AI.
195. `src/features/freelance/ui/northstar/PublicFreelancerProfileView.tsx` — Public `/u/[slug]` showcase with 6 tabs, case-study modal, bookmark, and pre-hire chat.
196. `src/features/freelance/ui/northstar/PublicMarketplaceView.tsx` — Filterable Jobs/Talent explorer with match scores, bookmarking, proposal modal, specialist modal, and role-switch prompts.
197. `src/features/freelance/ui/northstar/RoleInsightsPanels.tsx` — `ContractMessagesHub`, `ReviewsLedgerPanel`, and `RoleAnalyticsPanel` charts.
198. `src/features/freelance/ui/northstar/SecuritySettingsView.tsx` — Active & recent refresh device session list with individual `Revoke` controls.
199. `src/features/freelance/ui/northstar/ServicesMarketplacePanel.tsx` — 3-tier service catalog (`explore`/`my-services`), package+addon checkout, create-service wizard, delivery/review pipeline, and Custom Offers.
200. `src/features/freelance/ui/northstar/WorkspaceModeSwitcher.tsx` — Role-switcher (`FREELANCER`/`CLIENT`/`AGENCY`/`ADMIN`), route map, and `isUserAdminCapable`.
201. `src/features/freelance/utils/freelanceHelpers.ts` — Legacy freelance summary & filter helpers.
202. `src/features/marketing/data/brand.config.ts` — `WORKSPACE_BRAND` and `SUITE_APPS` definitions (`Campus`, `Circle`, `Workflow`).
203. `src/features/marketing/data/marketing.data.ts` — Static datasets for landing showcase cards, pricing tiers, and FAQs.
204. `src/features/marketing/data/navigation.data.ts` — Mega-menu link trees for `MarketingNavbar`.
205. `src/features/marketing/hooks/useScrollSpy.ts` — Placeholder comment stub.
206. `src/features/marketing/styles/InteractivePreview.css` — 3D card tilt, spotlight, and reduced-motion marketing styles.
207. `src/features/marketing/styles/InteractiveVideoShowcase.css` — Stacked 3D carousel CSS rules & responsive breakpoints.
208. `src/features/marketing/types/marketing.types.ts` — TypeScript interfaces (`WorkspaceApp`, `PricingPlan`, `FaqItem`) for marketing data.
209. `src/features/marketing/ui/AppShowcaseDock.tsx` — Marketing showcase section with RAF mouse-parallax radial orbs (zero React state churn), Workspace search input, 3 gradient cards, and interactive app dock.
210. `src/features/marketing/ui/FaqSection.tsx` — Accessible FAQ accordion paired with AI Fluency & Admin Help resource cards.
211. `src/features/marketing/ui/FloatingSegmentBar.tsx` — Sticky section-pill bar using ResizeObserver width tracking and hiding on `search-modal-open`.
212. `src/features/marketing/ui/HeroSection.tsx` — Marketing hero pairing CTA copy with `/videos/hero-demo.mp4` player, RAF SVG progress control, and orbiting cards.
213. `src/features/marketing/ui/InteractivePreview.tsx` — 3-card interactive `Campus`/`Circle`/`Workflow` showcase with pointer tilt & spotlight effects.
214. `src/features/marketing/ui/InteractiveVideoShowcase.tsx` — Interactive 5-card 3D feature carousel featuring SVG `Teddy` illustrations, drag/keyboard navigation, and motion-pause toggle.
215. `src/features/marketing/ui/MarketingEditorialPage.tsx` — Reusable 2-column editorial content page template wrapped in `PublicMarketingFrame` with marketplace CTAs.
216. `src/features/marketing/ui/MarketingNavbar.tsx` — Sticky marketing header with `NorthstarLogo`, 4 desktop mega-menu dropdowns, `⌘K` portal AI search modal, and auth CTAs.
217. `src/features/marketing/ui/MegaFooter.tsx` — 4-column marketing footer grouping application, security, account, and compliance links.
218. `src/features/marketing/ui/PricingMatrix.tsx` — 4-tier pricing matrix (`Base`, `Starter`, `Standard`, `Enterprise`) with annual/monthly billing toggle.
219. `src/features/marketing/ui/ProductLandingPage.tsx` — Reusable logged-out app landing page template (`Campus`, `Circle`, `Workflow`) featuring preview + AI sample card and `MegaFooter`.
220. `src/features/marketing/ui/PublicMarketingFrame.tsx` — Shared public header/footer frame (`NorthstarLogo`, `ObsidianMoonToggle`, navigation, auth CTA) for editorial and marketplace pages.
221. `src/features/setup-wizard/hooks/useSetupStepper.ts` — 5-step campus onboarding state, OTP request, and claim submission.
222. `src/features/setup-wizard/services/setup.service.ts` — API client calling `/universities/request-otp` & `/claim`.
223. `src/features/setup-wizard/types/setup.types.ts` — `SetupFormData` and `WizardStep` (`1..5`).
224. `src/features/setup-wizard/ui/SetupWizard.tsx` — 5-step orchestrator with sessionStorage draft persistence & `/dashboard` redirect.
225. `src/features/setup-wizard/ui/StepContact.tsx` — Step 3 admin name & email form.
226. `src/features/setup-wizard/ui/StepDomain.tsx` — Step 4 institutional domain sanitizer & input.
227. `src/features/setup-wizard/ui/StepIntent.tsx` — Step 1 choice between new domain workspace vs upgrading existing account.
228. `src/features/setup-wizard/ui/StepOrgDetails.tsx` — Step 2 organization name, size, and region form.
229. `src/features/setup-wizard/ui/StepVerify.tsx` — Step 5 `@domain` admin credentials, 60s-cooldown OTP request, and claim submission.
230. `src/features/theme/ThemeProvider.tsx` — React context syncing `.dark`, `data-theme`, CSS vars, and cross-tab storage events.
231. `src/features/theme/theme-config.ts` — `ThemeSettings`, 5 `ACCENT_PALETTES`, defaults, and persistence helpers.
232. `src/instrumentation-client.ts` — Client Sentry init + `onRouterTransitionStart`.
233. `src/instrumentation.ts` — Server/edge Sentry init + `onRequestError`.
234. `src/lib/api.ts` — `ApiError`, `axiosInstance` (cold-boot retry, 429 cooldown, queued silent `/auth/refresh` on 401), and 20s deduped `apiFetch`.
235. `src/lib/permissions.ts` — Pure predicates (`canAccessAcademics`, `canAccessFreelance`, `canAccessCampusChat`, `canAccessAdminConsole`).
236. `src/lib/rtc/rtc-provider.ts` — LiveKit/Agora RTC adapters, audio capture constraints, and quality diagnostics classifier.
237. `src/lib/socket.ts` — Singleton Socket.IO client fetching `/api/auth/ws-token` with 429/5xx cooldown.
238. `src/proxy.ts` — Next.js Edge Middleware preventing auth redirect loops, enforcing `/dashboard` & `/admin` auth, `/academics` institutional gate, and `/admin` 5-role RBAC.
239. `src/types/index.ts` — Shared legacy interfaces (`User`, `DomainResolution`, `Note`, `Question`, `Gig`).
240. `tsconfig.json` — Strict TypeScript config mapping `@/* -> ./src/*`.
241. `vitest.config.ts` — Vitest config (`jsdom`, `@vitejs/plugin-react`, `vite-tsconfig-paths`, v8 coverage).

### 3.5 `campus-web/test/` Spec Inventory (`20` files)
- **Components:** `test/components/AcademicsAndStudentProfile.spec.tsx`, `AdminControlCentre.spec.tsx`, `CopilotEnhancements.spec.tsx`, `LinkCampusAndDashboard.spec.tsx`, `LiveKitVideoCall.spec.tsx`, `MarkdownRenderer.spec.tsx`, `MotionAndPerformance.spec.tsx`, `NorthstarCircleShell.spec.tsx`, `NorthstarLogo.spec.tsx`, `NorthstarMarketplace.spec.tsx`, `mobile-stability-and-media.spec.tsx`
- **Hooks & Security:** `test/hooks/useDomainResolver.spec.ts`, `test/security/next-config.security.spec.ts`
- **Utils:** `test/utils/activity-tracker.spec.ts`, `atlas-animations.spec.ts`, `chat-features.spec.ts`, `freelance-metrics.spec.ts`, `location-sharing.spec.ts`, `mochi-settings.spec.ts`, `theme-config.spec.ts`


---

## 4. Flutter Mobile & Windows Desktop Repository (`campus_mobile/`)

### 4.1 `.github/`, Native Android (`android/app/*`) & Core Layer (`1–50`)
1. `.github/CODEOWNERS` — Assigns `@alansoul` across root infra, workflows, `lib/app/`, `lib/core/`, `lib/shared/`, and all 8 feature modules.
2. `.github/ISSUE_TEMPLATE/bug.yml` — Bug form capturing Platform, Feature Module, repro steps, and Flutter/Device logs.
3. `.github/ISSUE_TEMPLATE/feature.yml` — Feature form capturing target platforms, problem, and proposed UX.
4. `.github/actions/setup-flutter/action.yml` — Composite Action installing `unzip` on Windows, setting up stable Flutter, and running `flutter pub get`.
5. `.github/dependabot.yml` — Weekly `pub`, monthly `gradle` (`/android`), and monthly `github-actions` updates.
6. `.github/labeler.yml` — Path globs mapping to `domain:*` PR labels.
7. `.github/pull_request_template.md` — PR checklist covering modules, platforms, `SecureStorageService` compliance, `flutter analyze`, and `flutter test`.
8. `.github/workflows/build-flutter.yml` — Builds obfuscated Android APK/AAB and Windows Release EXE zip artifacts.
9. `.github/workflows/ci.yml` — Runs `dart format`, `flutter analyze --no-fatal-infos`, `flutter test --coverage`, and `flutter build web --release`.
10. `.github/workflows/label-pr.yml` — Runs `actions/labeler@v5`.
11. `.github/workflows/release.yml` — Validates analyzer/tests, builds Android + Windows release artifacts, and publishes GitHub Release (`softprops/action-gh-release@v2`).
12. `.github/workflows/security.yml` — Runs Gitleaks secret scan and `flutter test test/core/security_hardening_test.dart`.
13. `.github/workflows/stale.yml` — Closes stale issues/PRs (30d/7d).
14. `.github/workflows/sync-docs.yml` — Runs `scripts/update_project_structure.mjs` and auto-commits `docs/project-structure.md` & `FILE_MAP.md`.
15. `android/app/build.gradle.kts` — Configures ID/namespace `in.edu.iiitnr.campus_mobile`, Java/Kotlin 17, and conditional `key.properties` signing.
16. `android/app/src/debug/AndroidManifest.xml` — Declares `INTERNET` for debug builds.
17. `android/app/src/main/AndroidManifest.xml` — Declares location/camera/audio/Bluetooth/notifications, `allowBackup="false"`, `network_security_config`, and `northstar://auth/callback` deep link.
18. `android/app/src/main/kotlin/in/edu/iiitnr/campus_mobile/MainActivity.kt` — Requests Android 13+ `POST_NOTIFICATIONS` and registers `com.northstar.campus/location` (GPS) and `com.northstar.campus/files` (`ACTION_OPEN_DOCUMENT` <=25MB) `MethodChannel`s.
19. `android/app/src/main/res/drawable-v21/launch_background.xml` — API 21+ launch splash drawable (`@color/launch_bg`).
20. `android/app/src/main/res/drawable/launch_background.xml` — Base launch splash drawable.
21. `android/app/src/main/res/drawable/splash_empty.xml` — 1dp transparent drawable hiding Android 12+ default splash logo.
22. `android/app/src/main/res/mipmap-hdpi/ic_launcher.png` — 72x72 Northstar launcher icon.
23. `android/app/src/main/res/mipmap-mdpi/ic_launcher.png` — 48x48 Northstar launcher icon.
24. `android/app/src/main/res/mipmap-xhdpi/ic_launcher.png` — 96x96 Northstar launcher icon.
25. `android/app/src/main/res/mipmap-xxhdpi/ic_launcher.png` — 144x144 Northstar launcher icon.
26. `android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png` — 192x192 Northstar launcher icon.
27. `android/app/src/main/res/values-night-v31/styles.xml` — Dark API 31+ `LaunchTheme` & `NormalTheme`.
28. `android/app/src/main/res/values-night/styles.xml` — Pre-API 31 dark styles.
29. `android/app/src/main/res/values-v31/styles.xml` — Light API 31+ `LaunchTheme` & `NormalTheme`.
30. `android/app/src/main/res/values/colors.xml` — Sets `@color/launch_bg` (`#F6F9FF`).
31. `android/app/src/main/res/values/styles.xml` — Base light `LaunchTheme` & `NormalTheme`.
32. `android/app/src/main/res/xml/network_security_config.xml` — Enforces `cleartextTrafficPermitted="false"` globally (allows only `127.0.0.1`, `localhost`, `10.0.2.2`).
33. `android/app/src/profile/AndroidManifest.xml` — Declares `INTERNET` for profile builds.
34. `lib/core/constants/api_endpoints.dart` — Defines `baseUrl` (`API_URL` env -> Render default), `socketUrl`, `isSecureEndpoint`, and every REST path.
35. `lib/core/constants/app_colors.dart` — Brand, light pastel studio, and dark obsidian color tokens + adaptive helpers.
36. `lib/core/network/api_client.dart` — `apiClientProvider` configuring singleton `Dio` (60s timeouts) + `AuthInterceptor`.
37. `lib/core/network/auth_interceptor.dart` — `QueuedInterceptor` attaching Bearer tokens, reading `set-cookie`, refreshing on `401` via isolated `_refreshDio`, and reporting `5xx` to Sentry.
38. `lib/core/services/activity_tracker.dart` — Persists weekly categorized activity bars (`Mon`–`Sun`) and up to 40 deduplicated AI questions in `SharedPreferences`.
39. `lib/core/storage/secure_storage_service.dart` — Hardware-backed `FlutterSecureStorage` storing tokens, `user_id`, and `university_id`.
40. `lib/core/theme/app_theme.dart` — `ObsidianToggleAccent`, `AppThemeConfig`, and `AppThemeNotifier` persisting dark/light/accent/backdrop/speed settings.
41. `lib/core/utils/device_file_picker_helper.dart` — Conditional-import facade for `pickDeviceFile()`.
42. `lib/core/utils/device_file_picker_helper_io.dart` — Android `MethodChannel` picker and Windows PowerShell `OpenFileDialog` (50MB cap).
43. `lib/core/utils/device_file_picker_helper_stub.dart` — Web-safe stub returning `null`.
44. `lib/core/utils/device_location_helper.dart` — Coordinate/map-link parser, Google Maps URI builder, and `detectDeviceLocation` w/ `ipwho.is` fallback.
45. `lib/core/utils/device_location_helper_io.dart` — Android GPS `MethodChannel` and Windows PowerShell `GeoCoordinateWatcher`.
46. `lib/core/utils/device_location_helper_stub.dart` — Web-safe location stub.
47. `lib/core/utils/external_url_helper.dart` — Sanitizes URLs, routes Cloudinary raw/PDF URLs through `/api/chat/proxy-file` w/ `?token=`, launches externally w/ clipboard fallback, and implements `downloadCampusFileSafely`.
48. `lib/core/utils/file_download_helper.dart` — Conditional-import facade for `saveFileBytesLocally()`.
49. `lib/core/utils/file_download_helper_io.dart` — Writes downloaded bytes to OS Downloads folder (or system temp) with timestamp collision avoidance.
50. `lib/core/utils/file_download_helper_stub.dart` — Web-safe download stub.

### 4.2 Features: `academics/`, `admin/`, `auth/` (`51–84`)
51. `lib/features/academics/data/models/academics_models.dart` — Text cleaners, 22-credit/attendance helpers, and 18 domain models.
52. `lib/features/academics/data/services/academics_service.dart` — `ChangeNotifier` driving all academic CRUD, Gmail/Drive OAuth & sync, timetable OCR, WhatsApp sync, uploads w/ `lastUploadError`, and 10-section student profile + verification.
53. `lib/features/academics/presentation/screens/campus_academics_screen.dart` — Responsive hub (`>=900px` sidebar vs mobile tabs/sheet) with attendance chart, timetable, notice reader, 15 tabs, and socket timetable sync.
54. `lib/features/academics/presentation/widgets/academic_calendar_and_exams_widgets.dart` — `AcademicCalendarBoard` and `RichExamsBoard` (countdown + practicals + PDFs).
55. `lib/features/academics/presentation/widgets/academic_whatsapp_and_lostfound_widgets.dart` — `showWhatsAppGroupImportDialog` and `EnhancedLostFoundBoard` (photos + claim/reopen).
56. `lib/features/academics/presentation/widgets/academics_dialogs.dart` — Create/edit dialogs across all academic entities + PDF timetable OCR upload.
57. `lib/features/academics/presentation/widgets/academics_extended_views.dart` — Sub-views (`TasksSection`, `AssignmentsSection`, `ExamsAndPracticalsSection`, `NotesAndForumSection`, `EventsSection`, `CampusDeskSection`).
58. `lib/features/academics/presentation/widgets/academics_sidebar_sections.dart` — `AcademicOverviewHubView`, `AcademicStudentProfileView`, `AcademicSubjectsView`, `AcademicCalendarView`, and `AcademicMcpSyncView`.
59. `lib/features/academics/presentation/widgets/student_profile_full_view.dart` — 10-section student profile, compressed `ImagePicker` DP/Banner uploads, ID verification OCR, and public preview.
60. `lib/features/admin/data/services/admin_service.dart` — Riverpod provider driving `/admin/*`, `/admin/marketplace/*`, `/admin/control/*`, and student ID verifications.
61. `lib/features/admin/presentation/views/admin_console_view.dart` — Responsive admin shell (`>=980px` rail) hosting 8 governance sections.
62. `lib/features/admin/presentation/views/admin_finance_security_tab.dart` — 5 tabs: Payments/Refunds, Payouts Review, Webhooks/Invoices, Security/Audit Logs, and Platform Settings.
63. `lib/features/admin/presentation/views/admin_marketplace_work_tab.dart` — 5 tabs: Jobs/Services moderation, Reviews/Portfolios, Categories upsert, Contracts, and Tickets/Reports.
64. `lib/features/admin/presentation/views/admin_overview_health_tab.dart` — KPI grid, Escrow vs Revenue, Pending Operator Actions, System Health, and Activity feed.
65. `lib/features/admin/presentation/views/admin_people_orgs_tab.dart` — 4 tabs: Users governance, Agencies, Universities/Domains, and Student ID Verifications queue.
66. `lib/features/admin/presentation/views/admin_ui_kit.dart` — `#D4FF52` accent tokens, `AdminCard`, `AdminBadge`, `AdminStatCard`, and currency/reason helpers.
67. `lib/features/auth/data/auth_repository.dart` — Orchestrates domain resolution, password/Google login, OTP flow, password setup/reset, university claim, mode switch, campus link/unlink, and logout.
68. `lib/features/auth/data/models/auth_models.dart` — `OtpPurpose`, `DomainResolution`, `OtpVerificationResult`, `UniversityClaimRequest`, and `PasswordRequirements`.
69. `lib/features/auth/data/models/user_model.dart` — `UserModel` identity, roles, `accountType`, `activeWorkspaceMode`, and `isAdminCapable`.
70. `lib/features/auth/data/services/auth_api_service.dart` — `/auth/*` & `/universities/*` HTTP client with built-in SHA-256 PoW solver for native OTP requests.
71. `lib/features/auth/data/services/google_oauth_service.dart` — Conditional-import barrel for `GoogleOAuthService`.
72. `lib/features/auth/data/services/google_oauth_service_io.dart` — External browser Google OAuth via `northstar://auth/callback` (`AppLinks`) on mobile or `127.0.0.1` loopback `HttpServer` on desktop.
73. `lib/features/auth/data/services/google_oauth_service_stub.dart` — Web stub throwing guidance error.
74. `lib/features/auth/presentation/controllers/auth_controller.dart` — Global session state & multi-step auth flow state machine.
75. `lib/features/auth/presentation/screens/login_screen.dart` — Frosted-glass multi-step auth screen (Desktop Showcase `>=900px` vs Mobile Card).
76. `lib/features/auth/presentation/widgets/auth_form_fields.dart` — `FluidTextField`, `FluidPrimaryButton`, and `AuthFeedbackBanner`.
77. `lib/features/auth/presentation/widgets/domain_status_banner.dart` — Live domain check spinner and campus/personal/admin badges.
78. `lib/features/auth/presentation/widgets/fluid_auth_backdrop.dart` — Animated aurora backdrop & `FrostedGlassCard`.
79. `lib/features/auth/presentation/widgets/forgot_password_flow.dart` — Two-step reset-OTP + new-password widget.
80. `lib/features/auth/presentation/widgets/google_oauth_button.dart` — Google pill button with painted 4-color logo and cancel state.
81. `lib/features/auth/presentation/widgets/otp_code_boxes.dart` — 6-box numeric OTP input + 30s resend timer.
82. `lib/features/auth/presentation/widgets/password_strength_checklist.dart` — Live 8+ char, uppercase, symbol/number, and match checklist.
83. `lib/features/auth/presentation/widgets/segmented_pill_switch.dart` — Animated 2-option pill toggle.
84. `lib/features/auth/presentation/widgets/university_onboarding_sheet.dart` — 3-step university claim modal (`domain`/`short-code`/`OTP verify`).

### 4.3 Features: `chat/`, `copilot/`, `dashboard/`, `freelance/`, `settings/`, `shared/` & Native Windows (`85–142`)
85. `lib/features/chat/data/models/chat_models.dart` — Circle/chat models across messages, polls, UPI payments, events, LiveKit sessions, statuses, communities/roles/overrides, and reply codec.
86. `lib/features/chat/data/services/chat_service.dart` — Socket.IO + REST Circle engine (messaging, presence, LiveKit multi-call/handoff, communities/RBAC, threads/forums, GIFs/stickers/polls, 24h status, UPI payments, GitHub/Gmail MCP).
87. `lib/features/chat/data/services/rtc_provider_adapter.dart` — RTC adapter (`livekit`/`agora`), audio capture presets, and quality diagnostics.
88. `lib/features/chat/presentation/screens/campus_chat_screen.dart` — Responsive Circle hub with Communities, Forums/Threads, Voice/Stage lounges, rich media, voice notes, wallpapers, and live call overlay.
89. `lib/features/chat/presentation/widgets/adaptive_video_call_sheet.dart` — `AdaptiveCallOverlay` & `FloatingCallDock` (1-on-1 PiP, screen-share spotlight, grid, auto bandwidth step-down, diagnostics).
90. `lib/features/chat/presentation/widgets/calls_and_status_widgets.dart` — Call history/links (`FlutterCallsHistoryAndLinksSection`), DP uploader, and 24h stories.
91. `lib/features/chat/presentation/widgets/campus_map_viewer_screen.dart` — OpenStreetMap WebView (mobile) / Slippy tile preview (desktop) for shared locations.
92. `lib/features/chat/presentation/widgets/commerce_event_widgets.dart` — Circle avatars, wallpaper backgrounds, UPI payment cards (QR/UTR), and event RSVP cards.
93. `lib/features/chat/presentation/widgets/northstar_circle_panels.dart` — Panels for Presence, Discover, Search, ProfilePrivacy, Saved, Home, Updates, Files, Events+MCP, Alerts, and CallsHub.
94. `lib/features/chat/presentation/widgets/northstar_communities_workbench.dart` — Communities manager, channel override matrix, QR invites, moderation, `ForumChannelBody`, and `ThreadDrawerPanel`.
95. `lib/features/chat/presentation/widgets/rich_media_sheets.dart` — Attachment tray, camera/location/sticker/contact/poll sheets, and `RichMessageCardWidget`.
96. `lib/features/chat/presentation/widgets/voice_note_widgets.dart` — `FlutterVoiceRecorderBar` (`record`) and `FlutterVoiceNotePlayer` (`audioplayers`).
97. `lib/features/chat/presentation/widgets/whatsapp_emoji_picker.dart` — Tabbed searchable Emoji, debounced GIF, and custom Sticker picker.
98. `lib/features/copilot/data/models/atlas_animations.dart` — 20 `AtlasExpression` states, particle bursts, and 56 `kAtlasAnimations` acts.
99. `lib/features/copilot/data/models/mochi_settings.dart` — Mood/action configs, Atlas & Mochi presets, Riverpod config store, and mood inference.
100. `lib/features/copilot/presentation/screens/atlas_copilot_screen.dart` — Multimodal AI workspace (`Orchestrator`, `56+ Acts`, `Atlas Studio`, `Scheduled`, `Library`, `Campus Mind`, `Bookmarks`, folders), telemetry prompts, ImagePicker, and `.md` export.
101. `lib/features/copilot/presentation/screens/mochi_copilot_sheet.dart` — 94%-height modal sheet wrapping `AtlasCopilotScreen`.
102. `lib/features/copilot/presentation/widgets/atlas_avatar_widget.dart` — Interactive Atlas companion via WebGL `WebViewWidget` (mobile) or `_AtlasCompanionPainter` (gaze, petting, boop, 56+ acts).
103. `lib/features/copilot/presentation/widgets/atlas_markdown_view.dart` — Dependency-free Markdown renderer (headings, copyable code blocks, tables, lists).
104. `lib/features/copilot/presentation/widgets/mochi_avatar_widget.dart` — Delegates to `AtlasAvatarWidget` or renders `_MochiJellyfishPainter` / mobile WebView.
105. `lib/features/dashboard/presentation/screens/dashboard_shell.dart` — Responsive shell (`>=900px`) with `FloatingPastelDock`, `EdgeSwitcherOverlay`, quick-create hub, and AppBar controls.
106. `lib/features/dashboard/presentation/screens/module_screens.dart` — Route wrappers (`DedicatedAcademicsScreen`, `DedicatedChannelsScreen`, `DedicatedFreelanceScreen`).
107. `lib/features/dashboard/presentation/widgets/capsule_card.dart` — Gradient module launcher card w/ badge and SVG icon.
108. `lib/features/dashboard/presentation/widgets/desktop_bento_dashboard.dart` — Collapsible sidebar desktop dashboard with workspace mode grid, 4 KPIs, weekly chart, bento cards, and companion stage.
109. `lib/features/dashboard/presentation/widgets/edge_switcher_overlay.dart` — Mobile slide-out right-edge dock (Academics, Channels, Freelance, Campus AI).
110. `lib/features/dashboard/presentation/widgets/mobile_pastel_home.dart` — Mobile home feed (mode pills, attendance `RadialProgressRing`, `HatchedBarChart`, 2x2 tiles, filterable capsules).
111. `lib/features/freelance/data/models/freelance_models.dart` — Freelance/marketplace/escrow/finance/talent/analytics Dart models.
112. `lib/features/freelance/data/services/freelance_service.dart` — Hydrates jobs, proposals, contracts, finance, organizations, saved items, analytics, reviews, profiles; drives escrow, deliverables, and withdrawals.
113. `lib/features/freelance/presentation/screens/campus_freelance_screen.dart` — Multi-role Freelance Hub (`>=900px` sidebar + 40/60 split vs mobile Drawer + sheets) w/ 15s background polling.
114. `lib/features/freelance/presentation/screens/freelancer_profile_editor_screen.dart` — 10-section specialist portfolio/CV/links/rate/privacy editor w/ completeness bar.
115. `lib/features/freelance/presentation/screens/public_freelancer_profile_screen.dart` — Public portfolio viewer w/ hero, shortlist/resume actions, social chips, and 6 detail tabs.
116. `lib/features/freelance/presentation/widgets/deliverable_attachments_widgets.dart` — Renders images, inline audio, folder groups, and external link previews in deliverables.
117. `lib/features/freelance/presentation/widgets/northstar_contract_room_sheet.dart` — Escrow workroom with contract chat jump, dispute modal, and 4 tabs (Milestones, Kanban Tasks, Time Logs, Verified Review).
118. `lib/features/freelance/presentation/widgets/northstar_modal_sheet.dart` — Reusable Northstar styled modal dialog & input decoration helpers.
119. `lib/features/freelance/presentation/widgets/northstar_role_panels.dart` — `NorthstarClientPanel`, `NorthstarTalentPanel`, `NorthstarAgencyPanel`, and `NorthstarInsightsProfilePanel` (charts + milestone breakdown).
120. `lib/features/freelance/presentation/widgets/northstar_web_nav.dart` — Builds web-parity mode-specific sidebar trees across Marketplace, Client, Agency, Admin, and Freelancer workspaces.
121. `lib/features/freelance/presentation/widgets/workflow_v2_panels.dart` — V2 panels for 3-tier services & orders, Custom Offers, Northstar reputation & portfolio, and `/freelance/ai/assist`.
122. `lib/features/settings/presentation/screens/mochi_settings_screen.dart` — Theme/accent settings, `AccountLinkingCard`, and Atlas/Mochi 3D customizer.
123. `lib/features/settings/presentation/widgets/account_linking_card.dart` — Manages linking campus institutional email & alias Gmail login addresses via OTP.
124. `lib/main.dart` — `main()` (optional `SentryFlutter`) + `CampusWorkspaceApp` routing by auth state (`LoginScreen`, `NorthstarLogo` splash, `DashboardShell`).
125. `lib/shared/widgets/interactive_spline_chart.dart` — CustomPaint Bezier spline & bar toggle chart with pointer scrubbing & threshold line.
126. `lib/shared/widgets/northstar_logo.dart` — Animated Northstar obsidian squircle + Polaris star with 3D pointer tilt.
127. `lib/shared/widgets/obsidian_moon_toggle.dart` — Animated chrome-to-obsidian theme toggle synced with `appThemeProvider`.
128. `lib/shared/widgets/pastel_bento_widgets.dart` — `RadialProgressRing`, `HatchedBarChart`, `WaveSparkline`, `PastelBentoTile`, and `FloatingPastelDock`.
129. `pubspec.yaml` — Flutter manifest (`sdk: ^3.13.7`, Riverpod, Dio, SecureStorage, Socket.IO, LiveKit, WebView, Record, AudioPlayers, Sentry, Fonts, Assets).
130. `windows/CMakeLists.txt` — Top-level Windows CMake build (`campus_mobile`, C++17 strict flags, plugins, asset rules).
131. `windows/runner/CMakeLists.txt` — Builds `WIN32` target linking runner C++ sources, `Runner.rc`, manifest, and `dwmapi.lib`.
132. `windows/runner/Runner.rc` — Win32 resources (`app_icon.ico` + `Northstar Campus` version info).
133. `windows/runner/flutter_window.cpp` — Hosts `FlutterViewController`, plugins, first-frame display, and `WM_FONTCHANGE`.
134. `windows/runner/flutter_window.h` — Declares `FlutterWindow` subclass of `Win32Window`.
135. `windows/runner/main.cpp` — Win32 `wWinMain` initializing COM, parsing args, and launching `1280x720` `"Northstar Campus"` window.
136. `windows/runner/resource.h` — Defines `IDI_APP_ICON` (`101`).
137. `windows/runner/resources/app_icon.ico` — Multi-resolution Windows icon (`16x16` to `256x256`).
138. `windows/runner/runner.exe.manifest` — Windows manifest enabling `PerMonitorV2` DPI awareness & Win 10/11 compatibility.
139. `windows/runner/utils.cpp` — Implements `CreateAndAttachConsole`, CLI args parser, and `Utf8FromUtf16`.
140. `windows/runner/utils.h` — Declares console & UTF-16 helpers.
141. `windows/runner/win32_window.cpp` — Implements DPI-aware Win32 window registration, resize routing, and `DWMWA_USE_IMMERSIVE_DARK_MODE`.
142. `windows/runner/win32_window.h` — Declares `Win32Window` class, `Point`, and `Size`.

### 4.4 Architecture Scaffold Placeholders (`.gitkeep`, `47` empty files)
Empty `0B` placeholders reserving clean DDD module layers across `lib/app/{router,shells}`, `lib/core/{config,platform,realtime,responsive,theme}`, and `lib/features/{academics,admin,chat,copilot,dashboard,freelance,settings}/{data/{models,repositories,services},presentation/{controllers,screens,widgets}}`.

### 4.5 `campus_mobile/test/` Spec Inventory (`18` files)
`test/academics_fixes_test.dart`, `test/academics_parity_and_profile_test.dart`, `test/academics_screen_test.dart`, `test/adaptive_video_call_test.dart`, `test/admin_control_centre_test.dart`, `test/atlas_copilot_test.dart`, `test/auth_flow_test.dart`, `test/chat_parity_test.dart`, `test/chat_screen_test.dart`, `test/core/security_hardening_test.dart`, `test/desktop_performance_test.dart`, `test/desktop_theme_test.dart`, `test/freelance_full_profile_and_rtc_test.dart`, `test/freelance_screen_test.dart`, `test/location_sharing_test.dart`, `test/mochi_settings_test.dart`, `test/university_pastel_test.dart`, `test/widget_test.dart`.
