# Northstar Circle — Feature Gap Analysis & Parity Matrix (Phase 0)

**Audit Date:** 2026-12-02  
**Goal:** Measure the delta between the verified current codebase (`CURRENT-ARCHITECTURE.md` / `EXISTING-FEATURES.md`) and the complete **Northstar Circle** specification (`Web · Android · iOS · Windows · macOS · Linux`).

---

## 1. End-to-End Feature Parity Matrix

Legend: **✅ Working** · **🟡 Partial / Needs Fix** · **❌ Missing** · **🔒 Blocked on External Creds / OS Capability**

| Capability Domain | Feature Requirement | Backend (`campus-api`) | Web (`campus-web`) | Mobile (`Android/iOS`) | Desktop (`Win/macOS/Linux`) | Notes & Required Work |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Core Architecture** | Unified engine & `/circle/*` REST contract | 🟡 (`/chat/*` only) | 🟡 (`useChat`) | 🟡 (`ChatService`) | 🟡 (`ChatService`) | Add `CircleModule` alongside legacy `/chat/*` alias |
| **Navigation & UX** | 3-pane Desktop shell (Nav/Server + Channel + Stage + Context) + Mobile Bottom Tabs | ❌ | 🟡 (Basic 3-col chat) | 🟡 (Chip tabs) | ❌ (Single col) | Build `CircleAppShell` responsive desktop & mobile layouts |
| **Desktop Platform** | Windows + macOS + Linux + tray + multi-window + drag-drop | N/A | N/A | N/A | 🟡 (Windows only) | Add `macos/` & `linux/` Flutter scaffolds, window/tray plugins |
| **1:1 Messaging** | Text, edit, soft/hard delete, replies, forwarding, pins, reactions, search | 🟡 (`edit`/`delete` bugs) | 🟡 (Fake pin/react) | 🟡 (Fake pin/react) | 🟡 (Fake pin/react) | Persist `Reaction`, `PinnedMessage`, `Reply`, `Forward`, `SavedMessage`, `Draft`, `ScheduledMessage` |
| **Message Sync & State** | `SENDING/SENT/DELIVERED/READ/FAILED`, cursor pagination, outbox, offline queue | ❌ (Offset 50 asc) | ❌ | ❌ | ❌ | Implement cursor pagination, delivery/read receipts, client outbox + local cache (`drift`/`sqlite` or `IndexedDB`) |
| **Rich & Voice Media** | Rich formatting, link previews, stickers/GIFs, voice waveform & preview, short video msgs | 🟡 (Upload 100MB disk) | 🟡 (Auto-send `.webm`) | ❌ | ❌ | Persist to R2/S3/Cloudinary, add signed URLs, audio recorder/player, short video capture |
| **Disappearing & Scheduling** | Disappearing timer per chat + scheduled send | ❌ | ❌ | ❌ | ❌ | Background BullMQ/Redis cron dispatcher + TTL cleanup |
| **Groups** | Private/public groups, invites/QR, join approval, slow mode, moderation, transfer ownership | ❌ | ❌ | ❌ | ❌ | Build `Group`, `GroupMember`, `GroupRole`, `GroupInvitation` & moderation controls |
| **Communities (Servers)** | Servers, categories, 8 channel types (text/voice/announcement/forum/media/event/private/readonly) | ❌ | ❌ | ❌ | ❌ | Build `Community`, `Category`, `CommunityChannel`, `CommunityInvite`, discovery & onboarding |
| **Permissions Engine** | Role hierarchy, channel overrides, conflict resolver | ❌ | ❌ | ❌ | ❌ | Centralize `CirclePermissionService` (Owner > Admin > Role bits + explicit channel denies/allows) |
| **Threads & Forums** | Message threads + structured forum posts (tags, upvotes, solved answer) | ❌ | ❌ | ❌ | ❌ | `Thread`, `ForumPost`, `ForumTag` models + real-time counters |
| **Broadcast & Social** | Broadcast channels, 24h Stories/Status with privacy & close friends, Polls, Events + RSVP | ❌ | ❌ | ❌ | ❌ | `Story` (24h expiry worker), `Poll`, `Event` + RSVP sync with `CampusEvent` |
| **VoIP & LiveKit Video** | Real 1:1 & group VoIP, LiveKit SFU video grid, active speaker, device selector, screen share | 🟡 (Token + `call:*`) | 🟡 (`call:end` bug + P2P overlap) | ❌ (`livekit_client` unused) | ❌ (`livekit_client` unused) | Unify on LiveKit + `CallSession`/`CallParticipant`, mobile CallKit/ConnectionService, platform screen share (`ReplayKit`/MediaProjection/desktop capture) |
| **Stages & Streaming** | Large audio stage rooms (host, moderator, raised-hand speaker queue), community streams | ❌ | ❌ | ❌ | ❌ | LiveKit participant metadata & `canPublish` dynamic permission grant APIs |
| **Collaboration** | Workspaces, Rich Canvas documents, Tasks/Checklists, Audio/Video Clips, Huddles | 🟡 (Workflow tasks/docs only) | ❌ (In Circle) | ❌ (In Circle) | ❌ (In Circle) | Collaborative `Canvas` (CRDT/OT or locked revisions), Workspace Huddles via LiveKit, Clips, Lists |
| **Bots & Workflows** | Bot accounts, scoped tokens, `/slash` commands, interactive UI blocks, triggers/actions | ❌ | ❌ | ❌ | ❌ | Sandboxed `BotToken`, HMAC webhooks, rate-limited automation queue |
| **AI Communication Layer** | Thread/meeting summaries, drafting, voice transcription, translation (opt-in privacy!) | 🟡 (`CopilotModule` separate) | ❌ (In Circle) | ❌ (In Circle) | ❌ (In Circle) | Wire explicit AI consent flags, source message citations, server-only Gemini/Groq calls |
| **Global Search** | Full-text search across messages, channels, communities, files, people respecting ACL | ❌ (Client filter) | ❌ (In-memory) | ❌ (In-memory) | ❌ (In-memory) | PostgreSQL `tsvector` + GIN indexes with channel ACL filter |
| **Notifications & Presence** | In-app + FCM/APNs/Web Push, DND, per-device presence, custom statuses | 🟡 (In-mem `onlineUsers`) | ❌ | ❌ | ❌ | Redis per-socket session set (`device:<socketId>`), FCM/APNs tokens, privacy-safe push payloads |
| **Campus & Workflow Sync** | Course/dept/batch auto-communities, assignment discussions, Milestone/Deliverable live cards in contract rooms | 🟡 (`chatChannelId` only) | 🟡 (Basic link) | 🟡 (`initialChannelId`) | 🟡 (`initialChannelId`) | Domain event emitters from `UniversityService`, `ContractsService`, and `FinanceService` into Circle |
| **Security & E2EE** | IDOR fixes, S3 signed file auth, moderation console, audit logs, optional E2EE key registry | 🟡 (`getFile` lacks ACL) | 🟡 (Strict CSP) | 🟡 (HTTPS + SecureStorage) | 🟡 | Fix `editMessage` `await`, enforce channel ACL on files, evaluate Signal/MLS key distribution **before** claiming E2EE |
| **Tests & CI Verification** | Circle unit, integration, security (IDOR/tenant/spoof), E2E & cross-platform builds | 🟡 (1 small chat e2e) | 🟡 (1 util spec) | 🟡 (1 widget test) | 🟡 (Desktop perf test) | Build comprehensive test matrix per Phase |

---

## 2. Critical Technical Debt & Security Findings (Must Fix in Phase 1–2)

1. **`ChatService.editMessage` Auth Bypass Bug (`campus-api/src/modules/chat/chat.service.ts:313`):**
   - `const isAdmin = this.isUserAdmin(currentUser);` forgets `await`. Since a `Promise` object is truthy, `isAdmin` evaluates true unconditionally and skips the `isOwner` check. **Immediate fix in Phase 1.**
2. **File Download Authorization Gap (`campus-api/src/modules/chat/chat.controller.ts:252-275`):**
   - `GET /chat/files/:filename` verifies JWT login, **not** whether the user belongs to the channel containing that attachment, and relies on ephemeral local disk `./uploads`. **Migrate to S3/Cloudinary/R2 with channel-checked signed URLs.**
3. **Unpersisted `ChatMessage` Columns & Client State:**
   - Backend sets `isDeleted`/`isEdited` not present in `chat.prisma`; Web and Flutter keep reactions & pins in client state only.
4. **Dual WebRTC Calling Architecture on Web:**
   - `useWebRTCCall.ts` (peer-to-peer with hardcoded public OpenRelay credentials) and `CallContext.tsx` / `LiveKitVideoCall.tsx` (SFU) overlap, and `CallContext` emits `call:end` to `'global'` instead of the active channel room.
5. **Single-Process, Single-Socket Presence & Delivery:**
   - `ChatGateway.onlineUsers` drops a user offline whenever any single device disconnects and cannot synchronize across multiple API workers without Redis Pub/Sub + `@socket.io/redis-adapter`.
6. **Riverpod Double-Dispose Hazard (`chat_service.dart:15`):**
   - `chatServiceProvider` uses `ChangeNotifierProvider` + redundant `ref.onDispose(service.dispose)`.

---

## 3. Infrastructure & Package Upgrade Checklist

| Category | Package / Service Needed | Purpose | Blocking Status |
| :--- | :--- | :--- | :--- |
| **Realtime Scaling & Jobs** | `ioredis`, `@socket.io/redis-adapter`, `bullmq` | Multi-instance Socket.IO, multi-device presence, scheduled messages, story expiry, webhook retries | Requires TCP Redis URL (`REDIS_URL` or Upstash Redis TCP endpoint) |
| **Object Storage** | `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` (works with AWS S3 or Cloudflare R2) or `cloudinary` | Durable file, voice-note, clip & image storage with short-lived authorized signed URLs | Requires bucket/Cloudinary credentials in `.env` (keep signed local sandbox fallback in dev) |
| **Push Notifications** | `firebase-admin` (API), `firebase_messaging` + `flutter_local_notifications` (Flutter), Web Push VAPID | Real background push notifications (Android, iOS APNs, Web Push) | Requires Firebase Service Account + APNs `.p8` key + VAPID keys |
| **Flutter Desktop Targets & UX** | `flutter create --platforms=macos,linux .`, `tray_manager`, `window_manager`, `desktop_drop`, `record`, `just_audio` | Native desktop tray, drag-drop, multi-window/restore, audio record/playback across Windows/macOS/Linux | Local package installs; macOS/Linux builds require macOS/Ubuntu CI runners |
| **LiveKit Server/Client Updates** | Keep `livekit-server-sdk ^2.19.1`, `livekit-client ^2.22.4` (Web), wire `livekit_client ^2.3.0` + `permission_handler` (Flutter) + TURN config | Unified SFU calls, screen share, breakout rooms, stage events | Verify `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `NEXT_PUBLIC_LIVEKIT_URL` |
| **Real Money / UPI (Post-Circle)** | Razorpay (`Orders`, `Route`, `RazorpayX UPI Payouts`) or Cashfree (`PG`, `EasySplit`, `Payouts`) | Real INR/UPI inflows & payouts after Circle rollout | Deferred until after Circle phases per user sequence |
