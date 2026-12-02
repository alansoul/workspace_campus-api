# Northstar Circle — Phase 1 REST & Socket.IO API Reference

All REST endpoints are prefixed with `/api` and require `JwtAuthGuard` (`Authorization: Bearer <jwt>` or HttpOnly cookie). Legacy `/api/chat/*` routes and Socket.IO events (`sendMessage`, `joinChannel`, `newMessage`, `edit_message`, `delete_message`, `call:*`) remain active without breaking changes.

## Identity, Presence & Privacy (`/api/circle`)

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/circle/me` | Returns current authenticated user profile, live + persistent presence, `CirclePreference`, and active device / block counts. |
| `GET` | `/api/circle/users/:id` | Returns a peer's public Circle profile filtered by mutual blocks, shared contact membership (`CONTACTS` mode), `INVISIBLE` masking, and visibility preferences. |
| `PATCH` | `/api/circle/profile` | Updates profile fields (`fullName`, `bio`, `avatarUrl`) and/or live presence (`status`, `customText`, `customEmoji`) and broadcasts `presence:sync`. |
| `PATCH` | `/api/circle/preferences` | Updates privacy, notification preview, quiet hours, and explicit opt-in AI toggles (`aiAssistEnabled`, `voiceTranscriptionEnabled`). |

## Devices & Blocks

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/circle/devices` | Lists active (non-revoked) devices for the authenticated user. |
| `POST` | `/api/circle/devices` | Registers or updates a device (`deviceKey`, `platform`, `deviceName`, optional `pushToken`, `appVersion`). |
| `DELETE` | `/api/circle/devices/:id` | Revokes a user-owned device (`403 Forbidden` on cross-user access). |
| `GET` | `/api/circle/blocks` | Lists users currently blocked by the authenticated user. |
| `POST` | `/api/circle/blocks/:userId` | Blocks a target user (`reason` optional), preventing new DMs and DM messages. |
| `DELETE` | `/api/circle/blocks/:userId` | Unblocks a target user. |

## Unified Conversations, Pagination & Search

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/circle/conversations` | Returns `{ channels, directs }` with channel metadata (`type`, `topic`, `isPrivate`, `slowModeSeconds`, `memberCount`, `lastMessage`) and block flags. |
| `GET` | `/api/circle/conversations/:channelId/messages?cursor=&limit=30` | ACL-enforced reverse-cursor paginated message slice in chronological ascending order (`{ messages, hasMore, nextCursor }`). |
| `GET` | `/api/circle/search/messages?q=&channelId=&limit=25` | Searches non-deleted messages strictly within channels the user owns or belongs to. |
| `GET` | `/api/circle/search/users?q=&limit=20` | Searches `ACTIVE` peers excluding self and blocked users, masking `INVISIBLE` as `OFFLINE`. |

## Chat Security & Socket.IO Upgrades (`/api/chat` & Gateway)

- `GET /api/chat/files/:filename` enforces channel membership / uploader ownership ACL (`ChatService.assertFileAccess`) in addition to path-traversal checks.
- `ChatService.editMessage` strictly awaits DB-backed admin verification (`await this.isUserAdmin`).
- `ChatGateway` tracks multi-socket sessions per user (`Set<string>`), persists `UserPresence.activeSocketCount`, marks `OFFLINE` only when the last device disconnects, honors `INVISIBLE`, and handles `@SubscribeMessage('circle:presence:update')`.

## Rich Messaging, Bookmarks, Receipts & Drafts (Phase 2)

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/api/circle/conversations/:channelId/messages` | Idempotent REST send with `clientMessageId`, `replyToId`, and attachment metadata (`newMessage` emitted). |
| `POST` | `/api/circle/messages/:messageId/reactions` | Toggles emoji reaction and broadcasts `circle:reaction:updated`. |
| `GET` | `/api/circle/conversations/:channelId/pins` | Lists pinned non-deleted messages in a channel. |
| `POST` / `DELETE` | `/api/circle/messages/:messageId/pin` | Pins/unpins message and broadcasts `circle:pin:updated`. |
| `GET` | `/api/circle/saved` | Lists personal saved bookmarks across accessible channels. |
| `POST` / `DELETE` | `/api/circle/messages/:messageId/save` | Adds/removes a personal bookmark. |
| `POST` | `/api/circle/messages/:messageId/forward` | ACL-verified message forwarding to `targetChannelId` with `forwardedFromId`. |
| `POST` | `/api/circle/conversations/:channelId/read` | Records read receipt when user's `readReceiptsEnabled` allows. |
| `GET` / `PUT` | `/api/circle/conversations/:channelId/draft` | Cross-device conversation draft sync. |

## Cross-Device, Parallel & Adaptive Video Calls (`/api/circle/calls`)

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/circle/calls/active` | Lists ongoing `RINGING` / `ACTIVE` call sessions accessible to the user across devices and rooms. |
| `POST` | `/api/circle/calls/start` | Starts or joins a `CallSession` (`DIRECT_ONE_TO_ONE \| GROUP_CALL \| HUDDLE \| STAGE`) with `deviceKey`. |
| `GET` | `/api/circle/calls/:channelId/token` | Issues device-scoped LiveKit JWT (`<userId>::<deviceKey>`) and returns `adaptivePresets` (`HIGH_HD`, `BALANCED`, `LOW_BANDWIDTH`, `AUDIO_ONLY`). |
| `PATCH` | `/api/circle/calls/:sessionId/participant` | Updates mute, video, screen share, hold (`isOnHold`), or `networkProfile`. |
| `POST` | `/api/circle/calls/:sessionId/transfer` | Hands off an active call cleanly between devices (`fromDeviceKey -> targetDeviceKey`). |
| `POST` | `/api/circle/calls/:sessionId/leave` | Leaves from the current device; closes `CallSession` when last participant leaves or `endForAll: true`. |

