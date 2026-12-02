# Northstar Circle — Architecture Decision & Phased Migration Plan (Phase 0)

**Audit Date:** 2026-12-02  
**Guiding Rule:** Preserve all existing Academics, Workflow/Escrow, AI Copilot, and Auth features across `campus-api`, `campus-web`, and `campus_mobile`. Never delete working functionality; evolve incrementally with full tests and green builds at every phase gate.

---

## 1. Key Architectural Decisions

1. **Identity Continuity (Retain Custom NestJS IAM, Do NOT Rewrite for Clerk):**
   - `campus-api` already enforces unified single-account identity (`User`, `Session`, JWT, Argon2, Email OTP, Google OAuth, `activeWorkspaceMode`, `universityId`) across Next.js and Flutter. Replacing it with Clerk would break native Challenge/OTP & mobile keystore auth with zero functional gain.
2. **Unified Communication Data Model (`circle` / upgraded `chat` schema):**
   - Rather than four separate chat databases, unify DMs, Groups, Server Channels, Threads, Announcement Channels, Contract Rooms, and Course Rooms around a shared **`Conversation` / `Channel`** core + polymorphic metadata (`type`: `DM | GROUP | COMMUNITY_TEXT | COMMUNITY_ANNOUNCEMENT | COMMUNITY_FORUM | CONTRACT | COURSE | VOICE | STAGE`), unified `Message`, normalized reactions/pins/receipts, and centralized server-side permission checks.
3. **API Compatibility During Migration:**
   - Keep `/api/chat/*` REST routes and existing Socket.IO event names (`sendMessage`, `joinChannel`, `newMessage`) active as compatibility wrappers while launching versioned/clean `/api/circle/*` routes and namespaced Circle Socket events (`circle:message:send`, `circle:presence:update`, `circle:call:*`).
4. **Media & Calling Consolidation:**
   - Deprecate the legacy P2P `useWebRTCCall.ts` OpenRelay hook in favor of the existing **LiveKit SFU** pipeline (`GET /circle/calls/:id/token` + `livekit-client` across Web & Flutter), reserving Socket.IO strictly for call signaling (`call:invite`, `call:ringing`, `call:accept`, `call:decline`, `call:end`) and PostgreSQL `CallSession` persistence.
5. **Security & Compliance Boundaries (No Premature Claims):**
   - Clearly label transport-encrypted rooms (TLS + LiveKit DTLS-SRTP) vs E2EE rooms until Signal/MLS key management (`EncryptionDeviceKeyMetadata`, device verification, rotation) passes security verification in Phase 10.
   - AI summaries/transcription and call recording remain **strictly opt-in per user/room** with explicit visible indicators.
6. **Sequencing vs Real UPI Payment System:**
   - Execute **Northstar Circle Phases 1–12** first cleanly (or up to agreed milestone), **preserving all existing Finance/Ledger invariants**, and immediately follow with the **Razorpay/Cashfree Real UPI Money System** cleanly integrated into Workflow Contract Rooms & Wallets.

---

## 2. Proposed Target Architecture (Northstar Circle)

```mermaid
flowchart LR
  subgraph Clients["Unified Cross-Platform Clients"]
    Web["Next.js 16 + React 19<br/>CircleAppShell + LiveKitRoom"]
    Mob["Flutter Android & iOS<br/>Pastel/Dark Chat + Calls + Push"]
    Desk["Flutter Windows/macOS/Linux<br/>3-Pane Desktop + Tray + Screen Share"]
  end

  subgraph Edge["Edge & Gateway"]
    WS["Socket.IO Cluster + Redis Adapter<br/>Presence, Typing, Messages, Outbox, Call Signaling"]
    REST["NestJS REST API (/api/circle/* + legacy /api/chat/*)<br/>RBAC & Channel ACL Guards + Throttler"]
  end

  subgraph Services["Core Backend Modules"]
    Identity["Identity, Devices & Privacy<br/>UserDevice, Presence, Block/Mute"]
    Msg["Messaging & Groups<br/>Cursor Sync, Reactions, Pins, Receipts, Outbox"]
    Comm["Communities, Roles & Forums<br/>Role Hierarchy + Channel Overrides"]
    Collab["Canvases, Lists, Clips, Huddles, Bots"]
    Calls["LiveKit Calls & Stages Service"]
    Sync["Ecosystem Bridge<br/>Campus Sync & Workflow Escrow Events"]
  end

  subgraph Infra["Persistence & External Services"]
    PG[("Neon PostgreSQL (Prisma 6)<br/>Messages, Communities, Roles, Audits")]
    Redis[("Redis + BullMQ<br/>Pub/Sub, Scheduled Msgs, Story TTL, Queues")]
    S3[("Cloudflare R2 / S3 / Cloudinary<br/>Private Media + Signed Expiring URLs")]
    LiveKit["LiveKit Cloud SFU + TURN"]
    Push["FCM + APNs + Web Push"]
  end

  Web & Mob & Desk <-->|"JWT Auth"| REST
  Web & Mob & Desk <-->|"Socket.IO"| WS
  Web & Mob & Desk <-->|"WebRTC SFU"| LiveKit

  WS & REST --> Identity & Msg & Comm & Collab & Calls & Sync
  Identity & Msg & Comm & Collab & Calls & Sync --> PG
  WS & Msg & Collab --> Redis
  Msg & Collab --> S3
  Calls --> LiveKit
  Identity --> Push
```

---

## 3. Database Migration Strategy

1. **Non-Destructive Additive Evolution:** Never drop or rename `chat.channels`, `chat.channel_members`, `chat.chat_messages`, or `freelance.Contract.chatChannelId`.
2. **Step 1 Migration (Safe Existing Table Upgrades):**
   - Add nullable/default columns to `Channel` (`type`, `communityId`, `categoryId`, `topic`, `slowModeSeconds`, `isArchived`, `isPrivate`, `disappearingTtlSeconds`) and `ChatMessage` (`isEdited`, `isDeleted`, `editedAt`, `replyToId`, `threadId`, `metadata`, `status`).
   - Add `UserDevice`, `UserPresence`, `UserPreference`, `BlockedUser`, `MessageReaction`, `PinnedMessage`, `SavedMessage`, `MessageReadReceipt`, `MessageDraft`, `ScheduledMessage`.
   - Fix `ContractsService` & `ChatService` so existing contracts and channels automatically satisfy new defaults.
3. **Step 2 Migration (Communities, Roles, Forums, Calls):**
   - Add `Community`, `CommunityMember`, `CommunityCategory`, `CommunityRole`, `CommunityRolePermission`, `ChannelRoleOverride`, `Thread`, `ForumPost`, `Poll`/`PollVote`, `Event`/`EventParticipant`, `CallSession`/`CallParticipant`.
4. **Step 3 Migration (Social, Collab, Bots, Notifications, E2EE):**
   - Add `Story`/`StoryViewer`, `Canvas`/`CanvasRevision`, `CircleTask`, `Bot`/`BotToken`/`BotCommand`, `Workflow`/`WorkflowExecution`, `Notification`/`PushDeviceToken`, `EncryptionDeviceKeyMetadata`, `OutboxEvent`.
5. **Reversibility:** Every Prisma schema batch must pass `prisma validate`, `prisma generate`, `vitest` unit/integration tests, and preserve rollback SQL steps inside `docs/northstar-circle/DATABASE-MIGRATIONS.md`.

---

## 4. Phased Implementation Plan (With Verification Gates)

| Phase | Scope | Repos Touched | Mandatory Gate Before Moving Next |
| :--- | :--- | :--- | :--- |
| **Phase 0 (Done)** | Codebase audit, bug discovery, parity matrix, migration plan & initial docs | `docs/northstar-circle/`, `campus-api` PR | Docs reviewed; baseline CI passes cleanly |
| **Phase 1: Foundation & Security Fixes** | Fix `editMessage` `await` bug, remove Flutter `chatServiceProvider` double-dispose, add `UserDevice`, `UserPresence`, `UserPreference`, `BlockedUser`, privacy controls, Circle navigation shells (`CircleAppShell`, Desktop 3-pane rail + Mobile bottom tabs) | `campus-api`, `campus-web`, `campus_mobile` | `oxlint`, `eslint`, `tsc`, `flutter analyze`, unit + security IDOR tests pass |
| **Phase 2: Unified Messaging Engine** | Persist `MessageReaction`, `PinnedMessage`, `SavedMessage`, quoted replies, edit/delete columns, `ReadReceipt`, typing events, cursor pagination, outbox delivery, Redis Socket.IO adapter + multi-device presence | `campus-api`, `campus-web`, `campus_mobile` | Cross-client delivery & persistence integration tests pass |
| **Phase 3: Groups & Communities/Servers** | Groups (roles, invites/QR, slow mode, moderation), Communities/Servers, Categories, 8 Channel types, Role permission matrix + override conflict engine, Threads & Forums | `campus-api`, `campus-web`, `campus_mobile` | Permission boundary & inheritance test suite + build passes |
| **Phase 4 & 5: Media Storage, VoIP, LiveKit Video, Screen Share & Stages** | Migrate `./uploads` to S3/R2 signed URLs + channel ACL; unify on LiveKit SFU (`CallSession`, incoming ringing, device pickers, Web & Flutter video grid, desktop/web/mobile screen sharing, raise-hand Stage rooms); retire legacy `useWebRTCCall.ts` | `campus-api`, `campus-web`, `campus_mobile` | Call lifecycle & LiveKit token authorization tests + APK/EXE/Web builds pass |
| **Phase 6: Social, Polls, Events & Scheduled Comms** | Stories/Status (24h expiry worker + privacy lists), Polls, Circle Events + RSVPs, Scheduled Messages via BullMQ, Voice Notes waveform + preview | `campus-api`, `campus-web`, `campus_mobile` | Worker TTL & permissions tests pass |
| **Phase 7: Workspace Collaboration, Search & Automation** | Canvases, Workspace Lists/Tasks, Clips, Huddles, PostgreSQL Full-Text Search with ACL filtering, Bot Registry + `/slash` commands + Workflows, Opt-in AI summaries & transcripts | `campus-api`, `campus-web`, `campus_mobile` | Search ACL leak tests & bot permission tests pass |
| **Phase 8 & 9: Campus + Workflow Integration & Notifications** | Course/Batch/Department auto-communities, Workflow Contract Room live feeds & file links, Unified Notifications + FCM/APNs/Web Push | `campus-api`, `campus-web`, `campus_mobile` | E2E scenarios 6–8 (Campus membership sync & Contract Room isolation) pass |
| **Phase 10–12: Desktop/Mobile Parity, E2EE & Production** | Add Flutter `macos/` & `linux/` targets, offline local store, tray/shortcuts, audited opt-in E2EE device key exchange, Sentry/OTel telemetry, load & security testing, full 25+ doc set | All 3 repos + `docs/northstar-circle/` | Full security suite, performance audit, APK/AAB + Windows/macOS/Linux + Vercel + Render green |

---

## 5. Technical Architecture Docs Created Alongside Phase 0

The complete specification also outlines detailed living reference docs inside `docs/northstar-circle/` (`SYSTEM-ARCHITECTURE.md`, `DATABASE-ARCHITECTURE.md`, `API-REFERENCE.md`, `SOCKET-EVENTS.md`, `SECURITY-THREAT-MODEL.md`, `TESTING-STRATEGY.md`, etc.). Those reference docs will be authored and updated incrementally as each corresponding Phase (1–12) lands concrete schemas, APIs, and socket events so documentation never describes unbuilt code as implemented.
