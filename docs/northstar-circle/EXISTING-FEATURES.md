# Northstar Circle — Existing Features & Defects Inventory (Phase 0)

**Audit Date:** 2026-12-02  
**Classification Legend:**
- **Working:** Persisted in backend DB / works end-to-end as implemented.
- **Partial:** Core piece exists, but missing persistence, cross-client support, or production hardening.
- **Broken / Client-Only Bug:** UI interaction exists locally or throws/fails silently without real synchronization.
- **Unchanged Dependency:** Cross-app Northstar integration relied upon by Academics or Workflow that must not regress.

---

## 1. Backend Inventory (`campus-api`)

| Area | Feature | Status | Evidence & Notes |
| :--- | :--- | :--- | :--- |
| **Chat Init** | System channels seeding (`#general`, `#announcements`, `#random`) | **Working** | `ChatService.onModuleInit` in `chat.service.ts` |
| **Channels** | List public system + created/joined non-DM channels (`GET /chat/channels`) | **Working** | `ChatService.getUserChannels` |
| **Channels** | Create basic channel (`POST /chat/channels`) | **Working** | Slugifies name (`2..50` chars `[a-zA-Z0-9_-]`), assigns creator `ADMIN` |
| **Direct Chats** | Start or retrieve 1:1 DM by email (`POST /chat/direct`, `GET /chat/direct`) | **Working** | `ChatService.startDirectChat` (`dm:<u1>:<u2>` sorted naming) |
| **Messages** | Fetch message history (`GET /chat/channels/:id/messages`) | **Partial** | Works with `limit` (default `50`), **no cursor pagination**, `orderBy: asc` slices oldest `50` messages! |
| **Messaging RT** | Real-time `sendMessage` over Socket.IO with PostgreSQL save | **Working** | Verifies JWT + `assertChannelAccess`, persists `ChatMessage`, broadcasts `newMessage` |
| **Edit/Delete** | Edit & Soft/Hard Delete messages via Socket.IO | **Broken / Schema Mismatch** | `editMessage` missing `await` on `isUserAdmin()` (`chat.service.ts:313`); `ChatMessage` schema lacks `isEdited` & `isDeleted` columns |
| **Media Upload** | File upload (`POST /chat/upload`, 100 MB, MIME allowlist) & serve (`GET /chat/files/:name`) | **Partial** | Local container disk `./uploads` (ephemeral on Render); download guard lacks channel membership check |
| **Calling Token** | LiveKit token minting (`GET /chat/livekit/token`) | **Working** | Validates `assertChannelAccess` for `campus-*` rooms; mints 4h token via `livekit-server-sdk` |
| **Call Signaling** | `call:offer`, `call:answer`, `call:reject`, `call:end` | **Partial** | `ChatGateway` relays events; `call:start` emitted by `useChat.ts` is unhandled; no persistent `CallSession` records |
| **Presence** | Online peers list (`presence:sync`) | **Partial** | Single-node `Map<userId, ...>`; fails multi-device & multi-instance |
| **Workflow Link** | Contract workspace channel auto-creation & `chatChannelId` linking | **Working (Preserve!)** | `ContractsService.acceptProposalToContract` creates channel & links client + freelancer |
| **IAM & Auth** | JWT, Argon2, Email OTP (Upstash Redis), Google OAuth, Security sessions | **Working (Preserve!)** | `IamModule` (`auth.controller.ts`, `auth.service.ts`, `otp.service.ts`, `Session` model) |

---

## 2. Web Client Inventory (`campus-web`)

| Area | Feature | Status | Evidence & Notes |
| :--- | :--- | :--- | :--- |
| **Workspace Shell** | Suite layout, `AppLauncher`, theme toggle, `CallProvider` mount | **Working** | `(workspace)/layout.tsx`, `AppLauncher.tsx` (`/chat`) |
| **Chat Layout** | Workspace rail + sidebar (`channels`/`direct` filters + search) + message feed + online roster | **Working** | `ChatApp.tsx`, `ChatSidebar.tsx`, `ChatFeed.tsx`, `ChatRoster.tsx` |
| **1:1 & Channels** | Start DM by email, create channel, switch rooms, quoted replies (`formatReplyPayload`), emoji strip, message search | **Working** | Quoted reply encoded inside message text string (`utils/messageFormat.ts`) |
| **Message Actions** | Edit & Soft/Hard Delete messages | **Partial** | Relies on optimistic UI + broken backend `isEdited`/`isDeleted` columns |
| **Reactions & Pins** | React to messages (`👍 ❤️ 😂 🔥 🎉 👏`) & pin messages | **Client-Only Fake State** | `ChatFeed.tsx:101-102` stores `reactions` and `pinnedIds` in React `useState` only (lost on refresh) |
| **Attachments** | File picker upload (image, PDF, docs, video up to 100MB) | **Working** | Uploads to `/chat/upload`; renders preview or download link |
| **Voice Notes** | Browser `MediaRecorder` voice note recording | **Partial** | Records `video/webm` labeled as `AUDIO`, auto-sends immediately without preview/waveform; `.webm` in MIME allowlist, not dedicated `audio/ogg`/`audio/mp4` |
| **Video/Voice Calls** | Incoming call modal + LiveKit `VideoConference` overlay | **Broken Edge Case** | `CallContext.tsx:125` sends `channelId: 'global'` on `call:end` instead of active channel; `useChat.ts` `startCall` mixes legacy `call:start` with `ChatRoster` |

---

## 3. Flutter Mobile & Desktop Client Inventory (`campus_mobile`)

| Area | Feature | Status | Evidence & Notes |
| :--- | :--- | :--- | :--- |
| **Navigation** | Dedicated Channels screen from Dashboard & direct `CampusChatScreen(initialChannelId: ...)` deep-link | **Working (Preserve!)** | `dashboard_shell.dart`, `campus_chat_screen.dart`, `northstar_contract_room_sheet.dart` |
| **UI Modes** | Thread / Channels / Directs / Online segmented chip views | **Partial** | Mobile chip UI works, but **Desktop (`Windows .exe`) has no multi-pane Discord/Slack split layout** — renders a narrow single-column view |
| **Messaging** | Socket.IO live messages, send/edit/delete, quoted reply formatting, composer emoji strip, in-chat text search | **Working** | `ChatService` (`chat_service.dart`), `CampusChatScreen` |
| **Reactions & Pins** | Local quick reactions & pin message toggle | **Client-Only Fake State** | `chat_service.dart:31-32, 312-336` mutates local memory only |
| **Media & Voice** | Image/document upload, voice-note recording/playback | **Missing** | Zero upload calls (`ApiEndpoints.upload` defined but unused); no audio recording/player |
| **Calls & LiveKit** | Voice/video calling UI & LiveKit connection | **Missing** | `livekit_client: ^2.3.0` is in `pubspec.yaml` only; completely unimplemented |
| **Provider Lifecycle** | `chatServiceProvider` lifecycle cleanup | **Potential Bug** | `chat_service.dart:15` calls `ref.onDispose(service.dispose)` inside `ChangeNotifierProvider` (risks double-dispose crash on scope disposal) |
| **Desktop / Push** | macOS/Linux targets, tray/hotkeys, FCM/APNs push notifications | **Missing** | Only `android`, `ios`, `web`, `windows` folders exist; no push notification plugin/service |

---

## 4. Must-Preserve Functionality (Zero-Regression Baseline)

Before any modification in Phases 1–12, these capabilities **must remain operational and covered by CI**:
1. All **IAM authentication flows** (`/auth/*`, Turnstile, native OTP challenge, Google OAuth, JWT cookies & secure storage, workspace mode switch `FREELANCER`/`CLIENT`/`AGENCY`/`ADMIN`).
2. All **Northstar Campus Academic** modules (Timetable, 75% Attendance calculator, Notes, Notices, Practicals, Exams, Events, Complaints, Gmail Sync).
3. All **Northstar Workflow Freelance & Escrow** flows (Jobs, Matching, Proposals, Contract Room, `Contract.chatChannelId` creation, Double-Entry Ledger, Milestones, Wallet, Admin Finance Console).
4. Existing **chat routes & endpoints** (`/chat/channels`, `/chat/direct`, `/chat/livekit/token`, `/chat/upload`, Socket.IO `sendMessage`/`joinChannel`) kept backwards-compatible during `/circle/*` rollout.
