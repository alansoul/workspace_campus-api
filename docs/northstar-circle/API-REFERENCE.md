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
