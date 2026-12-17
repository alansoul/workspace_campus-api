# Authentication & Google Cloud Integration Architecture

Authoritative technical blueprint covering how **Northstar Campus** authenticates users across **Web (`campus-web`)**, **Android (`campus_mobile`)**, and **Windows Desktop (`campus_mobile`)**, and how the platform connects to **Google Cloud Platform (GCP)** and **Google Workspace APIs**.

- Mermaid Diagrams:
  - [auth-architecture.mmd](diagrams/auth-architecture.mmd)
  - [auth-sequence.mmd](diagrams/auth-sequence.mmd)
  - [google-cloud-integrations.mmd](diagrams/google-cloud-integrations.mmd)

---

## 1. End-to-End Authentication Architecture

```mermaid
sequenceDiagram
  autonumber
  actor User as User (Student / Client / Freelancer / Admin)
  participant Web as campus-web (Next.js Proxy + Axios)
  participant Mob as campus_mobile (Dio QueuedInterceptor + SecureStorage)
  participant Auth as IamModule (AuthController + AuthService)
  participant Guard as Turnstile / Native PoW & OtpService
  participant Mail as MailService (Brevo -> Webhook -> Resend -> SMTP)
  participant DB as Neon Postgres (iam: User, Session, UserLinkedEmail)

  User->>Web: Enter institutional or Gmail address
  Web->>Auth: GET /api/auth/resolve-domain?email=...
  Auth->>DB: Query UniversityDomain (allow @gmail.com or verified active university)
  Auth-->>Web: Return INDIVIDUAL or INSTITUTIONAL options

  alt Signup or OTP Login (Web Turnstile vs Native PoW)
    Mob->>Auth: GET /api/auth/otp/challenge
    Auth-->>Mob: Return challengeToken, nonce, difficulty (leading 000 SHA-256)
    Mob->>Mob: Solve SHA-256 PoW locally
    Mob->>Auth: POST /api/auth/request-otp (or Web sends cf-turnstile-response)
    Auth->>Guard: Verify Turnstile or PoW + 25s cooldown + 10-min TTL (Redis/Upstash/Memory)
    Auth->>Mail: Dispatch 6-digit OTP via fallback chain
    User->>Mob: Submit 6-digit OTP (+ optional password)
    Mob->>Auth: POST /api/auth/verify-and-register (or verify-otp)
  else Password Login
    User->>Web: Submit email + password
    Web->>Auth: POST /api/auth/login
    Auth->>DB: Verify Argon2id hash in PasswordCredential
  end

  Auth->>DB: Create Session (32-byte random refreshToken -> SHA-256 hash, 7d)
  Auth-->>Web: Set HttpOnly cookies (token, refresh_token) + return JSON
  Auth-->>Mob: Return accessToken + refreshToken -> FlutterSecureStorage

  Note over Web,DB: Every Protected Request (/api/*)
  Web->>Web: src/proxy.ts checks JWT cookie/refresh_token + /academics & /admin gates
  Web->>Auth: API Request (Bearer or cookie)
  Auth->>DB: JwtAuthGuard checks User.status=ACTIVE + University.status=ACTIVE + Session !isRevoked

  alt Access Token Expired (401)
    Web->>Auth: Concurrent 401s queued in Axios -> POST /api/auth/refresh
    Mob->>Auth: QueuedInterceptor uses separate _refreshDio -> POST /api/auth/refresh (x-refresh-token)
    Auth->>Auth: Check 15s refreshGraceCache (outside grace, revoke-all on token reuse)
    Auth->>DB: Rotate Session refreshTokenHash
    Auth-->>Web: New cookies + tokens (retry queued requests)
    Auth-->>Mob: Save tokens in SecureStorage + retry once
  end

  Note over User,DB: Multi-Email & Campus Account Linking
  User->>Auth: POST /api/auth/campus/link/request or /linked-emails/request
  User->>Auth: Submit OTP (/campus/link/verify or /linked-emails/verify)
  Auth->>DB: Transactionally link UserLinkedEmail or merge inactive duplicate user
```

### 1.1 Domain & Tenant Resolution
- **`GET /api/auth/resolve-domain?email=...`** (throttled `30/min`):
  - Consumer `@gmail.com` resolves as `INDIVIDUAL` (`isGmail: true`).
  - Common non-campus webmail domains (Yahoo, Outlook, Proton, etc.) are blocked cleanly.
  - Institutional emails query `iam.UniversityDomain` (`isVerified`, non-suspended `University`) and resolve as `INSTITUTIONAL` (`isUniversity: true`).

### 1.2 Bot Protection: Web Turnstile vs. Native SHA-256 Proof-of-Work
- **Web (`campus-web`)**: `TurnstileWidget` renders Cloudflare Turnstile and attaches `cf-turnstile-response` to `POST /api/auth/request-otp` and `POST /api/auth/verify-and-register`. Verified server-side via `TurnstileService` (`https://challenges.cloudflare.com/turnstile/v0/siteverify` reading `TURNSTILE_SECRET`; fail-closed in production).
- **Native Flutter (`campus_mobile`)**: Calls `GET /api/auth/otp/challenge` (`15/min`) to receive `{ challengeToken, nonce, difficulty }`, solves `SHA-256` prefix `000` locally in `AuthApiService`, and sends `{ nativeChallengeToken, nativeChallengeSolution }`.
- **`OtpService` (`otp.service.ts`)**: Generates 6-digit `crypto.randomInt(100000, 999999)` codes with **10-min TTL**, **25s resend cooldown**, and **5-attempt lockout**, persisted in `REDIS_URL` (`ioredis`) -> `UPSTASH_REDIS_REST_URL`+`TOKEN` -> `inMemoryFallback`.
- **`MailService` (`mail.service.ts`) Delivery Chain**: `Brevo HTTPS API` -> `Gmail Webhook HTTPS Bridge` -> `Verified Resend Domain` -> `Nodemailer SMTP / Gmail App Password` -> `Resend Sandbox` -> `Dev Console Fallback`.

### 1.3 Password Hashing, Sessions & Token Rotation
- Passwords are stored in `iam.PasswordCredential` using **Argon2id**.
- `AuthService.createSession`: mints a 32-byte random `refreshToken`, hashes it (`SHA-256`) into `iam.Session` (**7-day expiry**), and signs a short/medium-lived access JWT (`JWT_ACCESS_EXPIRES_IN`, default `'24h'`) with `{ sub, email, role, universityId, fullName, sid }`.
- **Token Rotation & Reuse Detection (`POST /api/auth/refresh`)**:
  - `AuthService.refreshGraceCache` coalesces multi-tab refreshes within a **15-second** grace window.
  - Outside the grace window, replaying an already-rotated/revoked refresh token triggers **full session revocation** across all devices for that user.
- **Per-Request Authorization Guard (`JwtAuthGuard`)**:
  - Extracts token from: (1) `?token=` query param strictly on `/api/chat/files/`, `/api/universities/drive/files/`, `/api/university/drive/files/`, (2) `Authorization: Bearer`, (3) `token` cookie, or (4) `northstar_access_token` cookie.
  - Verifies signature and checks PostgreSQL live state (`User.status === 'ACTIVE'`, `University.status === 'ACTIVE'`, `Session.isRevoked === false && expiresAt >= now`).

### 1.4 Client Credential Handling (Web vs. Mobile/Desktop)
- **Web (`campus-web`)**:
  - Same-origin `/api/:path*` rewrite (`next.config.ts`) proxies browser requests to `INTERNAL_API_URL`, allowing **HttpOnly** `SameSite=Lax` cookies (`token`, `refresh_token`) plus non-sensitive UI hint cookies (`user_role`, `account_type`).
  - `src/proxy.ts` enforces edge route gates (`/academics` requires institutional `universityId`, `/admin` requires `ADMIN | CAMPUS_ADMIN | SUPER_ADMIN | FINANCE_OPERATOR | SUPPORT_OPERATOR`).
  - `axiosInstance` (`src/lib/api.ts`) queues concurrent `401` responses while running a single `/auth/refresh` and performs one `2.5s` cold-boot retry on `502/503/504`.
- **Flutter (`campus_mobile`)**:
  - Stores `access_token`, `refresh_token`, `user_id`, `university_id` in `FlutterSecureStorage` (Android `encryptedSharedPreferences: true`, iOS Keychain `first_unlock`).
  - `AuthInterceptor` (`QueuedInterceptor`) uses a separate bare `_refreshDio` (`25s` timeout) to execute `/auth/refresh` with `x-refresh-token`, avoiding interceptor deadlock loops and preserving tokens on transient `502`/timeouts.

### 1.5 Multi-Email Linking, Account Merging & Workspace Modes
- Users can start as `@gmail.com` (`INDIVIDUAL`) and later link their university email (`/api/auth/campus/link/request` -> `/verify`), OR link additional Gmail login aliases (`/api/auth/linked-emails/request` -> `/verify`) stored in `iam.UserLinkedEmail`.
- If the target email belongs to an inactive duplicate account without conflicting financial contracts/payments/payouts, `AuthService` transactionally merges `StudentProfile` and aliases while marking the duplicate `DEACTIVATED`.
- **Workspace Modes (`POST /api/auth/switch-mode`)**: Switches `User.activeWorkspaceMode` among `CLIENT`, `FREELANCER`, `AGENCY` (requires active `OrganizationMember`), and `ADMIN` (requires `ADMIN_CAPABLE_ROLES`).

---

## 2. How Northstar Campus Connects to Google Cloud & Google Workspace

```mermaid
flowchart TB
  subgraph GCP["Google Cloud Platform & Google Workspace APIs"]
    GCPOAuth["Google OAuth 2.0 Consent\naccounts.google.com + oauth2.googleapis.com/token"]
    GmailAPI["Gmail REST API v1\ngmail.readonly (60 msgs / 30d + attachments)"]
    DriveAPI["Google Drive REST API v3\ndrive.readonly (40 docs + export PDF / alt=media)"]
    GeminiAPI["Google Gemini Generative Language API\ngenerativelanguage.googleapis.com/v1beta + google_search"]
    GoogleClock["Google Time Signal\nHEAD https://www.google.com/generate_204 (Date header)"]
    TenorAPI["Google Tenor GIF API v2\ntenor.googleapis.com/v2 (TENOR_API_KEY)"]
    GCSHost["Allowlisted Google Storage Hosts\ndrive/docs.google.com, *.googleusercontent.com, storage.googleapis.com"]
  end

  subgraph SignInFlow["1. Cross-Platform Google Sign-In (passport-google-oauth20)"]
    WebLogin["Web Browser\n/api/auth/google -> /api/auth/callback?code=... -> POST /oauth/bridge"]
    MobLogin["Android/iOS\nExternal Browser + northstar://auth/callback (AppLinks + singleTop)"]
    WinLogin["Windows Desktop\nExternal Browser + Ephemeral http://127.0.0.1:PORT/callback"]
    Strat["GoogleStrategy + GoogleAuthGuard\nGOOGLE_CLIENT_ID / SECRET / CALLBACK_URL\nScopes: email, profile"]
  end

  subgraph WorkspaceSync["2. Institutional Gmail & Drive Sync (UniversityModule)"]
    GmailConn["GET /universities/auth/google-gmail/connect-url\nGOOGLE_GMAIL_CLIENT_ID / SECRET / REDIRECT_URI\nDomain-locked via assertInstitutionalDomainMatch"]
    DriveConn["GET /universities/auth/google-drive/connect-url\nGOOGLE_DRIVE_CLIENT_ID / SECRET / REDIRECT_URI"]
    TokenStore[("university.UniversityIntegration\nPer-user accessToken, refreshToken, expiresAt\nAuto-refreshes via oauth2.googleapis.com/token on 401")]
    AutoSync["AcademicSyncProfileService\nBoot (12s) + 30m Cron + Lazy Trigger -> Notices, Exams, Notes\nAttachments routed to R2 / Cloudinary (or <=2MB StoredChatFile)"]
    FileProxy["Protected File Delivery\nGET /universities/drive/files/:fileId/download\nGET /chat/proxy-file (allowlist streaming)"]
  end

  subgraph GeminiFlow["3. Gemini AI, Grounding & OCR"]
    AiSvs["AiService & CopilotService (GEMINI_API_KEY + BYOK)\nCascade: gemini-2.5-flash -> 3.8-flash -> 2.5-flash-lite"]
    DocOCR["Timetable & Faculty OCR + Student ID OCR\nHugging Face -> Groq -> Gemini inlineData"]
    ClockUtil["ai-time-gateway.util.ts\nHourly IST time sync (Asia/Kolkata)"]
  end

  WebLogin --> Strat
  MobLogin --> Strat
  WinLogin --> Strat
  Strat --> GCPOAuth

  GmailConn --> GCPOAuth
  DriveConn --> GCPOAuth
  GmailConn --> TokenStore
  DriveConn --> TokenStore
  TokenStore --> AutoSync
  AutoSync --> GmailAPI
  AutoSync --> DriveAPI
  FileProxy --> DriveAPI
  FileProxy --> GCSHost

  AiSvs --> GeminiAPI
  DocOCR --> GeminiAPI
  ClockUtil --> GoogleClock
  TenorAPI -->|"CircleMediaService GIF Search"| GCP
```

### Summary of All Active Google Integrations

| # | Google Service | Scopes / Endpoints | Env Vars Used | Client / Backend Flow |
| :--- | :--- | :--- | :--- | :--- |
| **1** | **Google Sign-In (OAuth 2.0)** | `email`, `profile` (`access_type=offline`, `prompt=select_account consent`) | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` | `GoogleStrategy` + `GoogleAuthGuard` routes Web via single-use `POST /api/auth/oauth/bridge` (`/api/auth/callback`), Android/iOS via `northstar://auth/callback`, and Windows Desktop via ephemeral loopback `http://127.0.0.1:<port>/callback`. |
| **2** | **Gmail API v1 (Academic Sync)** | `gmail.readonly`, `userinfo.email` | `GOOGLE_GMAIL_CLIENT_ID` / `SECRET` / `REDIRECT_URI` (fallback `GOOGLE_CLIENT_*`) | Domain-locked to the user's institutional domain (`assertInstitutionalDomainMatch`). Tokens persisted in `university.UniversityIntegration` (`provider='google_gmail'`) with auto-refresh via `oauth2.googleapis.com/token`. Fetches up to 60 inbox messages (`newer_than:30d`) + up to 2 attachments (`<= 15MB`) into `CloudStorageService`. |
| **3** | **Google Drive API v3** | `drive.readonly`, `userinfo.email` | `GOOGLE_DRIVE_CLIENT_ID` / `SECRET` / `REDIRECT_URI` (fallback `GOOGLE_GMAIL_*` / `GOOGLE_CLIENT_*`) | Persisted in `UniversityIntegration` (`provider='google_drive'`). Syncs up to 40 docs/PDFs into `university.Note` and streams/exports files via `GET /api/universities/drive/files/:fileId/download`. |
| **4** | **Gemini Generative AI** | `generativelanguage.googleapis.com/v1beta/models/*` + `{ google_search: {} }` | `GEMINI_API_KEY` (or student BYOK key) | Used in `AiService`, `CopilotService`, Timetable/Faculty OCR, Student ID OCR (`runIdCardOcr`), Campus Email classifier, and Workflow AI (`ai/assist`) as part of the multi-provider cascade (`HuggingFace` / `Gemini` / `Groq` / `OpenAI`). |
| **5** | **Google Time Signal** | `HEAD https://www.google.com/generate_204` (`Date` header) | None | Used by `ai-time-gateway.util.ts` hourly (`1.2s` timeout) to prevent container clock drift and supply authoritative `Asia/Kolkata` IST timestamps into AI prompts. |
| **6** | **Google Tenor API v2** | `https://tenor.googleapis.com/v2/search` & `/featured` | `TENOR_API_KEY` | Used in `CircleMediaService.searchGifs` (falls back to Giphy / curated stickers). |
| **7** | **Allowlisted Google Hosts Proxy** | `drive.google.com`, `docs.google.com`, `*.googleusercontent.com`, `storage.googleapis.com` | None | Allowlisted in `ChatController.proxyExternalFile` (`GET /api/chat/proxy-file`) for authenticated preview/download across Web and Mobile. |

> **Firebase / FCM Status:** `chat.UserDevice` stores a `pushToken` field, and `campus_mobile` requests `POST_NOTIFICATIONS` on Android 13+, but **no Firebase Admin SDK, FCM push sender, or Firestore/GCP Storage SDK** is connected in `campus-api` yet.
