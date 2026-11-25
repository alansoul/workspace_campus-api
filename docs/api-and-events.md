# API Contract & Realtime Event Reference

Authoritative reference of REST routes, WebSocket events, and runtime sequence flows verified against `campus-api/src/`.

All HTTP endpoints are prefixed with `/api` via `app.setGlobalPrefix('api')` in [src/main.ts](../../src/main.ts).

---

## 1. REST API Endpoints

### Identity & Access Management (`/api/auth` & `/api/iam`)
Defined in [auth.controller.ts](../../src/modules/iam/controllers/auth.controller.ts).

| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/auth/resolve-domain` | Public | Resolve institutional domain status from email |
| `GET` | `/api/auth/google` | Public | Initiate Google OAuth flow |
| `GET` | `/api/auth/google/callback` | Public | Google OAuth callback & cookie/token issuance |
| `POST` | `/api/auth/request-otp` *(alias `/otp/request`)* | Public | Send verification OTP via Redis + Resend |
| `POST` | `/api/auth/verify-otp` *(alias `/otp/verify`)* | Public | Verify OTP code |
| `POST` | `/api/auth/verify-and-register` | Public | Register account after OTP verification |
| `POST` | `/api/auth/login` | Public | Authenticate email + password, issue JWT & refresh session |
| `POST` | `/api/auth/password/set` | `JwtAuthGuard` | Set password on OAuth-created account |
| `POST` | `/api/auth/password/reset` | Public | Reset password via verified OTP |
| `POST` | `/api/auth/campus/link/request` | `JwtAuthGuard` | Request OTP to link institutional email |
| `POST` | `/api/auth/campus/link/verify` | `JwtAuthGuard` | Verify OTP and attach `universityId` |
| `POST` | `/api/auth/campus/unlink` | `JwtAuthGuard` | Detach institutional campus linkage |
| `GET` | `/api/auth/me` | `JwtAuthGuard` | Fetch current user profile & academic metadata |
| `PATCH` | `/api/auth/me` | `JwtAuthGuard` | Update student profile (`fullName`, `bio`, `phone`, `skills`, `githubUrl`, `linkedinUrl`) |
| `POST` | `/api/auth/refresh` | Refresh Token | Rotate JWT access token using session |
| `POST` | `/api/auth/logout` | `JwtAuthGuard` | Revoke current session |
| `POST` | `/api/auth/logout-all` | `JwtAuthGuard` | Revoke all active sessions for user |

### University Academics (`/api/university` & `/api/universities`)
Defined in [university.controller.ts](../../src/modules/university/controllers/university.controller.ts).

| Domain | Endpoints |
| :--- | :--- |
| **Gmail Sync** | `GET /auth/google-gmail/status`, `GET /auth/google-gmail/connect-url`, `GET /auth/google-gmail/callback`, `POST /email-sync/run` |
| **Campus Claim** | `POST /request-otp`, `POST /claim` |
| **Timetable & Faculty** | `GET /timetable`, `POST /timetable`, `POST /timetable/parse-document`, `POST /faculty/auto-extract` |
| **Attendance** | `GET /attendance`, `POST /attendance/log`, `POST /attendance/adjust`, `DELETE /attendance/:subjectName` |
| **Coursework & Exams** | `GET /assignments`, `PATCH /assignments/:id/status`, `GET /exams`, `POST /exams`, `GET /practicals`, `POST /practicals`, `PATCH /practicals/:id/complete` |
| **Notices & Events** | `GET /notices`, `POST /notices`, `GET /events`, `POST /events`, `POST /events/:id/interest` |
| **Notes, Q&A & Resources** | `GET /notes`, `POST /notes`, `GET /questions`, `POST /questions`, `GET /resources` |

### Institution Admin (`/api/admin`)
Defined in [admin.controller.ts](../../src/modules/university/controllers/admin.controller.ts) (`JwtAuthGuard` + `RolesGuard`, requires `ADMIN` or `SUPER_ADMIN`).

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/admin/overview` | University details, verified domains, and student/note/gig counts |
| `GET` | `/api/admin/users` | Latest 50 users scoped to the admin's `universityId` |

### Chat & LiveKit (`/api/chat`)
Defined in [chat.controller.ts](../../src/modules/chat/chat.controller.ts).

| Method | Path | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/chat/livekit/token` | `JwtAuthGuard` | Mint 4-hour LiveKit SFU JWT token for `?room=...` |
| `GET` | `/api/chat/channels` | `JwtAuthGuard` | List channels for authenticated user |
| `POST` | `/api/chat/channels` | `JwtAuthGuard` | Create a new channel |
| `GET` | `/api/chat/direct` | `JwtAuthGuard` | List direct message conversations |
| `POST` | `/api/chat/direct` | `JwtAuthGuard` | Start a 1-to-1 DM by peer email |
| `GET` | `/api/chat/channels/:channelId/messages` | `JwtAuthGuard` | Fetch channel message history |
| `POST` | `/api/chat/upload` | `JwtAuthGuard` | Stream attachment upload via Multer (`uploads/`) |
| `GET` | `/api/chat/files` | `JwtAuthGuard` | List shared files in workspace |

### Freelance, AI & Copilot
- **Freelance** ([freelance.controller.ts](../../src/modules/freelance/controllers/freelance.controller.ts), `JwtAuthGuard`): `GET /api/freelance/gigs`, `POST /api/freelance/gigs`
- **AI Drawer** ([ai.controller.ts](../../src/modules/ai/controllers/ai.controller.ts), `JwtAuthGuard`): `POST /api/ai/chat` (20 req/min), `POST /api/ai/validate-key` (10 req/min)
- **AI Copilot** ([copilot.controller.ts](../../src/modules/copilot/controllers/copilot.controller.ts), `JwtAuthGuard`): `POST /api/copilot/chat`

---

## 2. Socket.IO Real-Time & WebRTC Signaling Events

Defined in [chat.gateway.ts](../../src/modules/chat/chat.gateway.ts) (`pingTimeout: 60000`, `pingInterval: 25000`).

| Direction | Event Name | Payload / Behavior |
| :--- | :--- | :--- |
| **Client -> Server** | `user:register` | `{ userId, fullName?, email? }` — joins `user:{userId}` room |
| **Server -> All** | `presence:sync` | Array of online `{ userId, name, email }` |
| **Client -> Server** | `joinChannel` / `leaveChannel` | `channelId` string — joins/leaves Socket.IO room |
| **Client -> Server** | `sendMessage` | `{ channelId, content, fileUrl?, fileType?, fileName?, fileSize? }` |
| **Server -> Channel** | `newMessage` | Persisted `ChatMessage` payload |
| **Client -> Server** | `edit_message` | `{ messageId, channelId, content }` |
| **Server -> Channel** | `message_edited` | `{ messageId, channelId, content }` |
| **Client -> Server** | `delete_message` | `{ messageId, channelId, mode?: 'SOFT' \| 'HARD' }` |
| **Server -> Channel** | `message_deleted` | `{ messageId, channelId, isSoftDeleted, newContent? }` |
| **Client -> Server** | `call:offer` | `{ channelId, callerName, callerId, targetUserId?, roomName?, isVideo }` |
| **Server -> Peer(s)** | `call:incoming` | Delivers call invite to `user:{targetUserId}` or broadcasts to workspace |
| **Client -> Server** | `call:answer` / `call:reject` / `call:end` | Signaling state updates (`call:answered`, `call:rejected`, `call:ended`) |

---

## 3. Sequence & Orchestration Diagrams

### Auth & Token Refresh (`auth-sequence.mmd`)
```mermaid
sequenceDiagram
  autonumber
  actor User as Student / Admin
  participant Client as Web (Next.js) / Flutter (Mobile & Desktop)
  participant Proxy as Next.js Proxy (Web Only)
  participant Auth as AuthController & AuthService
  participant DB as Neon Postgres (iam)
  participant Cache as Upstash Redis & Resend

  User->>Client: Enter institutional or personal email
  Client->>Auth: GET /api/auth/resolve-domain?email=...
  Auth->>DB: Query UniversityDomain
  DB-->>Auth: Domain verification & university status
  Auth-->>Client: Account type & login options

  alt OTP Registration / Verification
    Client->>Auth: POST /api/auth/request-otp
    Auth->>Cache: Store OTP + send via Resend
    User->>Client: Submit OTP & credentials
    Client->>Auth: POST /api/auth/verify-and-register
    Auth->>DB: Create User + PasswordCredential + Session
  else Email & Password Login
    Client->>Auth: POST /api/auth/login
    Auth->>DB: Verify Argon2 password & create Session
  end

  Auth-->>Client: Return accessToken + refreshToken + User profile
  Client->>Client: Store tokens (HTTP cookie on Web / SecureStorage on Flutter)

  Note over Client,Proxy: Authenticated Workspace Requests
  Client->>Proxy: Navigate to /academics or /admin (Web)
  Proxy->>Proxy: Parse JWT cookie & check universityId / role
  Client->>Auth: GET /api/auth/me (or PATCH /api/auth/me)
  Auth->>DB: Load/Update User profile
  Auth-->>Client: 200 OK { user }

  alt Access Token Expired (401)
    Client->>Auth: POST /api/auth/refresh (x-refresh-token)
    Auth->>DB: Validate Session & rotate tokens
    Auth-->>Client: New accessToken
    Client->>Auth: Retry original request transparently
  end
```

### Real-Time Chat & LiveKit WebRTC (`realtime-chat-livekit.mmd`)
```mermaid
sequenceDiagram
  autonumber
  actor A as User A (Web / Flutter)
  actor B as User B (Web / Flutter)
  participant Socket as ChatGateway (Socket.IO)
  participant HTTP as ChatController & ChatService
  participant DB as Neon Postgres (chat)
  participant LK as LiveKit SFU

  A->>Socket: Connect with JWT handshake
  Socket->>Socket: Join user & channel rooms + sync presence
  Socket-->>B: Broadcast presence:sync (online status)

  A->>HTTP: POST /api/chat/upload (optional attachment <= 100MB)
  HTTP-->>A: File metadata & URL

  A->>Socket: Emit sendMessage (channelId, content, fileUrl)
  Socket->>DB: Persist ChatMessage
  Socket-->>A: Deliver message event
  Socket-->>B: Deliver message event

  Note over A,LK: Audio / Video Call Signaling
  A->>HTTP: GET /api/chat/livekit/token?room=...
  HTTP->>LK: Mint signed LiveKit participant token
  HTTP-->>A: Return LiveKit JWT + room URL
  A->>Socket: Emit call:offer / signal to Channel
  Socket-->>B: IncomingCallModal / notification
  B->>HTTP: GET /api/chat/livekit/token?room=...
  HTTP-->>B: Return LiveKit JWT
  A->>LK: Join WebRTC media room
  B->>LK: Join WebRTC media room
```

### AI Copilot Orchestration (`ai-copilot-flow.mmd`)
```mermaid
flowchart TD
  User(["Student / User"])
  WebUI["campus-web<br/>CopilotApp + useCopilotOrchestrator<br/>or CampusAiDrawer"]
  MobileUI["campus_mobile<br/>AI Copilot Sheet / Planned Feature"]
  Endpoint["POST /api/copilot/chat<br/>(or /api/ai/chat)"]
  Guard["JwtAuthGuard"]
  Quota{"Using System Key?"}
  QuotaCheck{"Daily Quota under 20?"}
  QuotaErr["Return quotaExceeded response<br/>Prompt BYOK or Local AI"]
  Triage["Triage Router<br/>classifyDomain(prompt)"]
  Academics["Fetch AttendanceRecord,<br/>Timetable & User Context"]
  General["Load User & University Context"]
  Scrub["PII Redaction & Prompt Synthesis"]
  Router{"Provider Selection"}
  SystemLLM["System Cascade<br/>(Gemini / Groq / OpenAI)"]
  BYOK["User BYOK Key<br/>(Gemini / Groq / OpenAI / HF)"]
  Reply["CopilotResponseDto<br/>content, agentSteps, citations, suggestedFollowUps"]

  User --> WebUI
  User --> MobileUI
  WebUI --> Endpoint
  MobileUI --> Endpoint
  Endpoint --> Guard
  Guard --> Quota

  Quota -- "Yes (system)" --> QuotaCheck
  Quota -- "No (BYOK)" --> Triage
  QuotaCheck -- "No" --> QuotaErr
  QuotaCheck -- "Yes" --> Triage

  Triage -- "ACADEMICS" --> Academics
  Triage -- "GENERAL / OTHER" --> General
  Academics --> Scrub
  General --> Scrub
  Scrub --> Router

  Router -- "system" --> SystemLLM
  Router -- "userApiKey" --> BYOK
  SystemLLM --> Reply
  BYOK --> Reply
  Reply --> WebUI
  Reply --> MobileUI
```
