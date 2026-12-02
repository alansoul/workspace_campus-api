# Northstar Circle — Socket.IO Events Reference (Phase 1–2)

All Socket.IO connections require a valid JWT (`handshake.auth.token`, `Authorization: Bearer`, or `token` cookie). Clients receive real-time events scoped by authenticated user (`user:<userId>`) and joined channels (`<channelId>`).

## Client -> Server Events

| Event | Payload | Notes |
| :--- | :--- | :--- |
| `user:register` | `{}` | Confirms authenticated session identity (never overrides server JWT `sub`). |
| `circle:presence:update` | `{ status, customText?, customEmoji? }` | Updates `UserPresence`, broadcasts `presence:sync` (masks `INVISIBLE`). |
| `joinChannel` | `channelId: string` | Runs `assertChannelAccess` before joining Socket room. |
| `leaveChannel` | `channelId: string` | Leaves channel room. |
| `sendMessage` / `circle:message:send` | `{ channelId, content, clientMessageId?, replyToId?, forwardedFromId?, fileUrl?, fileType?, fileName?, fileSize? }` | ACL + block enforced, idempotent on `clientMessageId`, hydrates `replyTo` & reactions, emits `newMessage`. |
| `edit_message` | `{ messageId, channelId, content }` | Owner or DB-verified admin; emits `message_edited`. |
| `delete_message` | `{ messageId, channelId, mode?: 'SOFT' \| 'HARD' }` | Owner or DB-verified admin; emits `message_deleted`. |
| `circle:typing:start` / `circle:typing:stop` | `{ channelId }` | Honors sender's `CirclePreference.typingIndicatorsEnabled`; emits `circle:typing:update`. |
| `circle:read:update` | `{ channelId, messageId }` | Honors sender's `CirclePreference.readReceiptsEnabled`; persists `MessageReadReceipt` & emits `circle:read:updated`. |
| `call:offer` / `call:answer` / `call:reject` / `call:end` | Call signaling payload | Room / DM ringing & LiveKit call coordination. |

## Server -> Client Events

| Event | Room Scope | Payload Summary |
| :--- | :--- | :--- |
| `presence:sync` | Global | Active online users list (`INVISIBLE` excluded), including `status` & `customText`. |
| `newMessage` | `channelId` | Hydrated message (`replyTo`, `reactionsSummary`, `isPinned`, `isSaved`, `readByCount`). |
| `message_edited` | `channelId` | `{ messageId, channelId, content }`. |
| `message_deleted` | `channelId` | `{ messageId, channelId, isSoftDeleted, newContent? }`. |
| `circle:reaction:updated` | `channelId` | `{ channelId, messageId, reactionsSummary }`. |
| `circle:pin:updated` | `channelId` | `{ channelId, messageId, isPinned, pinnedById }`. |
| `circle:typing:update` | `channelId` | `{ channelId, userId, name, isTyping }`. |
| `circle:read:updated` | `channelId` | `{ recorded, channelId, messageId, userId, readAt }`. |
| `circle:call:state` | `user:<userId>` | Cross-device call join/leave state updates (`JOINED \| LEFT_DEVICE \| ENDED`). |
| `circle:call:participant` | `channelId` & `user:<userId>` | Updated `networkProfile`, `audioMuted`, `videoEnabled`, `screenSharing`, `isOnHold`. |
| `circle:call:transferred` | `user:<userId>` | Device handoff notification (`fromDeviceKey -> targetDeviceKey`). |
