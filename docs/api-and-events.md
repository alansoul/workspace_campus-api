# API Contract & Realtime Event Reference (`campus-api`)

Authoritative REST route matrix, Socket.IO gateway events, and LiveKit signaling verified against `src/`. All routes are prefixed by `/api` via `app.setGlobalPrefix('api')` ([src/main.ts](../src/main.ts)).

---

## 1. Health Endpoint

| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Application & database readiness probe |

---

## 2. Identity & Access Management (`/api/auth` & `/api/iam`)

Defined in [auth.controller.ts](../src/modules/iam/controllers/auth.controller.ts).

| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/auth/resolve-domain` | Public | Resolve global university tenant status from email/domain |
| `GET` | `/api/auth/google` | Public | Initiate Google OAuth2 flow |
| `GET` | `/api/auth/google/callback` | Public | OAuth callback issuing cookies/JWT tokens |
| `GET` | `/api/auth/otp/challenge` | Public | Retrieve OTP challenge metadata |
| `POST` | `/api/auth/request-otp` *(alias `/otp/request`)* | Public | Send OTP code via Redis + Resend/Brevo/SMTP |
| `POST` | `/api/auth/verify-otp` *(alias `/otp/verify`)* | Public | Verify 6-digit OTP code |
| `POST` | `/api/auth/verify-and-register` | Public | Verify OTP and register user with Argon2id credential |
| `POST` | `/api/auth/login` | Public | Authenticate email + password and issue JWT + refresh `Session` |
| `POST` | `/api/auth/password/set` | `JwtAuthGuard` | Set local password on OAuth account |
| `POST` | `/api/auth/password/reset` | Public | Reset password via verified OTP |
| `POST` | `/api/auth/campus/link/request` | `JwtAuthGuard` | Request OTP to attach an institutional email |
| `POST` | `/api/auth/campus/link/verify` | `JwtAuthGuard` | Verify OTP and attach `universityId` |
| `POST` | `/api/auth/campus/unlink` | `JwtAuthGuard` | Detach institutional linkage |
| `GET` | `/api/auth/me` | `JwtAuthGuard` | Fetch current user profile & academic metadata |
| `PATCH` | `/api/auth/me` | `JwtAuthGuard` | Update user profile (`fullName`, `bio`, `phone`, `skills`, `githubUrl`, `linkedinUrl`, `branch`, `semester`, `section`, `rollNumber`, `cgpa`) |
| `POST` | `/api/auth/refresh` | Refresh Token | Rotate JWT access token using tracked `Session` |
| `POST` | `/api/auth/logout` | `JwtAuthGuard` | Revoke active session |
| `POST` | `/api/auth/logout-all` | `JwtAuthGuard` | Revoke all active refresh sessions |

---

## 3. University Operating Suite (`/api/university` & `/api/universities`)

Defined in [university.controller.ts](../src/modules/university/controllers/university.controller.ts).

| Domain | Endpoints | Purpose |
| :--- | :--- | :--- |
| **Institution Claim** | `POST /request-otp`, `POST /claim` | Global domain verification & campus tenant provisioning |
| **Summary** | `GET /summary` | Unified student summary (attendance, pending tasks, notices) |
| **Timetable & Faculty** | `GET /timetable`, `POST /timetable`, `POST /timetable/parse-document`, `POST /faculty`, `POST /faculty/auto-extract` | Branch/semester matrices, OCR ingestion, faculty directory |
| **Attendance** | `GET /attendance`, `POST /attendance/log`, `POST /attendance/adjust`, `DELETE /attendance/:subjectName` | Statutory 75% tracking & log management |
| **Tasks** | `GET /tasks`, `POST /tasks`, `PATCH /tasks/:id`, `DELETE /tasks/:id` | User-scoped PostgreSQL tasks |
| **Assignments & Exams** | `GET /assignments`, `POST /assignments`, `PATCH /assignments/:id/status`, `GET /exams`, `POST /exams`, `GET /practicals`, `POST /practicals`, `PATCH /practicals/:id/complete` | Coursework, lab practicals, exam datesheets |
| **Notes & Forum** | `GET /notes`, `POST /notes`, `POST /notes/:id/download`, `GET /questions`, `POST /questions` | Shared lecture repository, download counts, academic Q&A |
| **Notices & Events** | `GET /notices`, `POST /notices`, `GET /events`, `POST /events`, `POST /events/:id/interest` | Campus circulars and per-user event RSVPs |
| **Campus Desk** | `GET /resources`, `POST /lost-found`, `PATCH /lost-found/:id/status`, `GET /complaints`, `POST /complaints`, `PATCH /complaints/:id/status` | Faculty/desk directory, lost & found, grievances |
| **Gmail Sync** | `GET /auth/google-gmail/status`, `GET /auth/google-gmail/connect-url`, `GET /auth/google-gmail/callback`, `POST /email-sync/run` | Per-user PostgreSQL-persisted Gmail OAuth circular sync |

---

## 4. Institution Admin (`/api/admin`)

Defined in [admin.controller.ts](../src/modules/university/controllers/admin.controller.ts) (`JwtAuthGuard` + `RolesGuard`).

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/admin/overview` | Institution summary, verified domains, user/note/gig/notice/event/complaint KPIs |
| `GET` | `/api/admin/users` | Latest 50 tenant-scoped users |
| `PATCH` | `/api/admin/users/:id/status` | Update user account status (`ACTIVE` / `SUSPENDED`) within admin tenant |
| `PATCH` | `/api/admin/complaints/:id/status` | Transition complaint status (`PENDING` -> `UNDER_REVIEW` -> `RESOLVED`) |

---

## 5. Freelance Marketplace & Escrow (`/api/freelance`)

Defined in [freelance.controller.ts](../src/modules/freelance/controllers/freelance.controller.ts) (`JwtAuthGuard`).

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/freelance/gigs` | Fetch university-scoped gigs and bids |
| `POST` | `/api/freelance/gigs` | Create a new freelance gig (`OPEN`) |
| `POST` | `/api/freelance/gigs/:id/proposals` | Submit bid (`bidAmount`, `deliveryDays`, `coverLetter`); blocks self-bids |
| `POST` | `/api/freelance/gigs/:id/proposals/:proposalId/accept` | Transactional award: `Gig -> IN_PROGRESS`, `EscrowTransaction -> FUNDS_HELD` |
| `GET` | `/api/freelance/contracts` | List client and freelancer active contracts with escrow state |
| `PATCH` | `/api/freelance/escrow/:id/release` | Client-only release of `FUNDS_HELD -> RELEASED` and `Gig -> COMPLETED` |

---

## 6. Chat, Uploads & LiveKit (`/api/chat` + Socket.IO)

Defined in [chat.controller.ts](../src/modules/chat/chat.controller.ts) and [chat.gateway.ts](../src/modules/chat/chat.gateway.ts).

- **REST:** `GET /livekit/token`, `GET/POST /channels`, `GET/POST /direct`, `GET /channels/:channelId/messages`, `POST /upload`, `GET /files/:filename`
- **Socket.IO:** `user:register`, `presence:sync`, `joinChannel`, `leaveChannel`, `sendMessage` -> `newMessage`, `edit_message` -> `message_edited`, `delete_message` -> `message_deleted`, `call:offer`, `call:answer`, `call:reject`, `call:end`

---

## 7. AI & Copilot (`/api/ai`, `/api/copilot`)

- `POST /api/ai/chat` (20/min) & `POST /api/ai/validate-key` (10/min) ([ai.controller.ts](../src/modules/ai/controllers/ai.controller.ts))
- `POST /api/copilot/chat` ([copilot.controller.ts](../src/modules/copilot/controllers/copilot.controller.ts))
