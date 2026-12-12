# Northstar Circle — Current Architecture Audit (Phase 0)

**Audit Date:** 2026-12-02  
**Scope:** Full inspection of the three independent `alansoul/*` Git repositories (`campus-api`, `campus-web`, `campus_mobile`) and root documentation workspace (`docs/`).  
**Status:** Verified directly from source files prior to any Northstar Circle feature implementation.

---

## 1. Repository & Runtime Topology

The Northstar ecosystem operates as a **three-repository polyrepo** sharing one NestJS backend, one PostgreSQL database (via Prisma multi-schema), one Socket.IO endpoint, and LiveKit Cloud for SFU media:

| Layer | Repository | Framework & Key Dependencies (Verified) | Hosting / Distribution |
| :--- | :--- | :--- | :--- |
| **Backend API & Realtime** | `campus-api` (`workspace_campus-api`) | NestJS `^12.0.1`, Prisma `^6.4.0` / CLI `^6.19.3`, Socket.IO `^4.8.4`, `livekit-server-sdk ^2.19.1`, `@upstash/redis ^1.39.0`, `@nestjs/throttler ^6.7.1`, `argon2 ^0.45.1`, `@sentry/nestjs ^11.19.0`, `multer ^2.4.0` | Render (`workspace-campus-api-s0d3.onrender.com`) + Neon PostgreSQL |
| **Web Client** | `campus-web` (`workspace_campus-web`) | Next.js `16.4.6`, React `19.2.8`, Tailwind CSS `^4.0.0`, `framer-motion ^11.18.2`, `socket.io-client ^4.8.4`, `livekit-client ^2.22.4`, `@livekit/components-react ^2.9.24`, `axios ^1.21.0`, `sonner ^2.0.8`, `three ^0.187.0` | Vercel (`workspace-campus-web.vercel.app`) with `/api/*` rewrite & CSP headers |
| **Mobile & Desktop Client** | `campus_mobile` (`workspace_campus-app`) | Flutter SDK (`^3.13.7` constraint), `flutter_riverpod ^2.6.1`, `dio ^5.7.0`, `flutter_secure_storage ^9.2.2`, `socket_io_client ^3.0.2`, `livekit_client ^2.3.0`, `app_links ^6.4.0`, `image_picker ^1.1.2`, `sentry_flutter ^10.7.0`, `webview_flutter ^4.14.1` | GitHub Releases (`.apk`, `.aab`, Windows `.zip`/`.exe`); target dirs currently `android/`, `ios/`, `web/`, `windows/` (**no `macos/` or `linux/` directories yet**) |

> [!IMPORTANT]
> **Authentication Reality Check:** Despite older references to Clerk in external planning templates, the codebase **does not use Clerk**. Authentication is implemented natively in `campus-api/src/modules/iam/` using **Argon2 password hashing, 7-day JWT access tokens (`IamModule`), PostgreSQL `Session` refresh records, Email OTP (`OtpService` backed by Upstash HTTP Redis / in-memory fallback), Cloudflare Turnstile + native signed challenges, and Passport Google OAuth (`passport-google-oauth20`)**.

---

## 2. System Context Diagram (Current State)

```mermaid
flowchart TB
  subgraph Clients["Current Client Applications"]
    Web["campus-web (Next.js 16 + React 19)<br/>ChatApp + CallProvider + LiveKitVideoCall"]
    Mobile["campus_mobile Android/iOS<br/>CampusChatScreen (Text/Edit/Delete/Reply)"]
    Desktop["campus_mobile Windows<br/>Desktop Bento + CampusChatScreen"]
  end

  subgraph Edge["Edge & Proxy"]
    Vercel["Next.js Proxy (src/proxy.ts + next.config.ts)<br/>JWT Cookie Gate + /api/* Rewrite + CSP"]
  end

  subgraph Backend["campus-api (NestJS 12, /api prefix)"]
    IAM["IamModule (/auth, /iam)<br/>JWT, Argon2, OTP, Google OAuth, WorkspaceMode"]
    ChatREST["ChatController (/chat)<br/>Channels, DMs, Messages, Upload, LiveKit Token"]
    ChatGW["ChatGateway (Socket.IO)<br/>Online Map, join/leave, send/edit/delete, call:*"]
    Uni["UniversityModule<br/>Timetable, Attendance, Events, Notices, Gmail Sync"]
    Workflow["FreelanceModule & FinanceModule<br/>Jobs, Contracts, Escrow, Ledger, Contract Chat Link"]
    AI["AiModule & CopilotModule<br/>Gemini / Groq Cascade"]
  end

  subgraph DataInfra["Data, Media & Storage"]
    PG[("Neon PostgreSQL<br/>Schemas: iam, university, freelance, finance, chat")]
    Redis[("Upstash Redis (HTTP REST)<br/>Used ONLY for Email OTP & Cooldown")]
    Disk[("Render Local Disk (./uploads)<br/>Ephemeral 100MB Multer Storage")]
    LiveKit["LiveKit Cloud SFU<br/>Token Minted via livekit-server-sdk"]
  end

  Web -->|"REST via /api proxy"| Vercel -->|"HTTPS"| IAM & ChatREST & Uni & Workflow & AI
  Web -->|"Socket.IO Direct"| ChatGW
  Mobile & Desktop -->|"HTTPS REST + Bearer JWT"| IAM & ChatREST & Uni & Workflow & AI
  Mobile & Desktop -->|"Socket.IO + Bearer/Auth Token"| ChatGW
  Web & Desktop & Mobile -.->|"LiveKit Room (Web active; Flutter unused)"| LiveKit

  IAM & ChatREST & ChatGW & Uni & Workflow --> PG
  IAM --> Redis
  ChatREST --> Disk
  ChatREST -->|"Sign JWT"| LiveKit
```

---

## 3. Existing Database Schema Audit (`campus-api/prisma/schema/`)

PostgreSQL uses five Prisma schemas configured in `base.prisma`: `["iam", "university", "freelance", "finance", "chat"]`.

### 3.1 `chat` Schema (`campus-api/prisma/schema/chat.prisma`)
Currently contains **3 minimal tables**:
- `Channel` (`id`, `name @unique`, `description?`, `isDirect`, `createdById`, `createdAt`) -> mapped to `chat.channels`
- `ChannelMember` (`id`, `channelId`, `userId`, `role` default `'MEMBER'`, `joinedAt`, unique `[channelId, userId]`) -> mapped to `chat.channel_members`
- `ChatMessage` (`id`, `content`, `channelId`, `senderId`, `senderName`, `fileUrl?`, `fileType?`, `fileName?`, `fileSize?`, `createdAt`) -> mapped to `chat.chat_messages` (`@@index([channelId, createdAt])`)

**Critical Schema Observations:**
1. `ChatMessage` **does not define** `isDeleted`, `isEdited`, `editedAt`, `replyToId`, `threadId`, `pinnedAt`, `reactions`, or `status` columns, even though `ChatService.deleteMessage` and `ChatService.editMessage` attempt to write `isDeleted: true` and `isEdited: true`.
2. `ChannelMember.userId` and `ChatMessage.senderId` are plain `String` columns with **no foreign key relation** to `iam.User`, leaving orphan-risk and preventing relational joins.
3. No tables exist yet for Communities/Servers, Categories, Custom Roles/Permissions, Threads, Forums, Polls, Calls, Canvases, Bots, Notifications, User Devices, Presence states, or Read Receipts.

### 3.2 `iam`, `university` & `freelance` Integration Touchpoints
- **`iam.User`:** Shared global identity (`id`, `email`, `username`, `fullName`, `avatarUrl`, `role`, `activeWorkspaceMode`, `activeOrganizationId`, `universityId`, `institutionalEmail`, `isTwoFactorEnabled`) + `Session` table (`refreshTokenHash`, `deviceInfo`, `ipAddress`, `isRevoked`, `expiresAt`).
- **`university`:** `University`, `UniversityDomain`, `CampusEvent` (`EventInterest`), `Notice`, `Note`, `Question`, `Complaint`, `Assignment`, `AttendanceRecord`, `Timetable`, `Exam`, `Practical`, `StudentTask`, `FacultyMember`, `LostFoundItem`. (No automated synchronization into Circle channels/communities exists yet.)
- **`freelance`:** `ContractsService.acceptProposalToContract` already atomically creates a private `chat.Channel` (`contract-<jobId>-<hex>`) and stores `Contract.chatChannelId` (`freelance.Contract`), while `CampusFreelanceScreen` / `NorthstarContractRoomPanel` in Flutter already deep-link into `CampusChatScreen(initialChannelId: contract.chatChannelId)`.

---

## 4. Real-Time, Media & Storage Internals

### 4.1 Socket.IO Gateway (`campus-api/src/modules/chat/chat.gateway.ts`)
- **Auth:** `handleConnection` validates JWT via `handshake.auth.token`, `Authorization: Bearer`, or cookies (`token`, `access_token`, `jwt`). Unauthenticated connections are disconnected immediately.
- **Rooms:** Joins `user:<userId>` and `university:<universityId>` on connect; `joinChannel` calls `chatService.assertChannelAccess(channelId, user.sub)`.
- **Presence Limitation:** `onlineUsers = new Map<string, { socketId: string; user: AuthenticatedUser }>()` tracks only **1 socket per userId** in single-process memory. Disconnecting a second device removes the user's online presence even if another device remains connected, and multi-instance scaling on Render is unsupported without a Redis Pub/Sub adapter.
- **Events Supported:** `user:register`, `joinChannel`, `leaveChannel`, `sendMessage`, `edit_message`, `delete_message`, `call:offer`, `call:answer`, `call:reject`, `call:end` (server emits `presence:sync`, `newMessage`, `message_edited`, `message_deleted`, `call:incoming`, `call:answered`, `call:rejected`, `call:ended`).

### 4.2 Calling & LiveKit (`chat.controller.ts`, `CallContext.tsx`, `LiveKitVideoCall.tsx`, `useWebRTCCall.ts`)
- **Backend Token Endpoint:** `GET /api/chat/livekit/token?room=...` signs 4-hour LiveKit JWT grants (`roomJoin`, `canPublish`, `canSubscribe`, `canPublishData`), enforcing `assertChannelAccess` when `room` starts with `campus-`. Room names and user identities follow `campus-<channelId>` and `user.sub`.
- **Web Clients Split Brain:** `campus-web` has **both** a modern `CallProvider` + `LiveKitVideoCall` (mounted globally in `src/app/(workspace)/layout.tsx`, using `@livekit/components-react` `VideoConference`) **and** a legacy peer-to-peer `useWebRTCCall.ts` + `ActiveCallOverlay.tsx` + `ChatRoster.tsx` preview path (`useChat.ts` emits `call:start`, which has no listener in `ChatGateway`, and P2P ICE config hardcodes public OpenRelay credentials).
- **Flutter Client:** `livekit_client: ^2.3.0` is listed in `pubspec.yaml`, but **zero Dart code imports or uses LiveKit or WebRTC calling**.

### 4.3 File Storage (`campus-api/src/modules/chat/chat.controller.ts`)
- `POST /api/chat/upload` uses `multer.diskStorage` writing to `process.cwd()/uploads` with a 100 MB limit and MIME/extension allowlist.
- `GET /api/chat/files/:filename` enforces path traversal safety, security headers (`nosniff`, `Content-Security-Policy: sandbox`), and `JwtAuthGuard`.
- **Critical Gap:** Local container storage on Render is ephemeral (files vanish on redeploy/restart), and `getFile` does **not** check whether the authenticated requester belongs to the channel that owns the file.
