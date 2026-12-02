# Northstar Circle — Phase 1 Database Architecture

> Schema location: `campus-api/prisma/schema/chat.prisma` (PostgreSQL `chat` schema)

## Tables & Schema Extensions (Phase 1 Foundation)

### 1. `chat.channels` (`Channel`)
Extended with multi-experience channel metadata while preserving 100% compatibility with existing `/chat/*` queries and `ContractsService` contract room linking:

- `type String @default("TEXT")` — Supported values: `TEXT`, `ANNOUNCEMENT`, `VOICE`, `STAGE`, `FORUM`, `MEDIA`, `EVENT`, `CONTRACT`, `DIRECT`
- `topic String?` — Channel header / active topic banner
- `isPrivate Boolean @default(false)` — Restricts discovery & non-member join
- `isArchived Boolean @default(false)` — Read-only archival state
- `slowModeSeconds Int @default(0)` — Per-channel posting cooldown
- `updatedAt DateTime @default(now()) @updatedAt`

### 2. `chat.chat_messages` (`ChatMessage`)
- `replyToId String?` — Quote/reply reference to a parent message
- `status String @default("SENT")` — `SENDING | SENT | DELIVERED | READ | FAILED | DELETED | EDITED | SCHEDULED`
- `isEdited Boolean @default(false)`
- `editedAt DateTime?`
- `isDeleted Boolean @default(false)`
- Indexes: `@@index([channelId, createdAt])`, `@@index([senderId])`

### 3. `chat.user_presences` (`UserPresence`)
Tracks persistent presence state & multi-device socket counts per user (`userId @unique`):

- `status`: `ONLINE | IDLE | DND | INVISIBLE | OFFLINE | IN_CALL | IN_MEETING | FOCUS`
- `customText`: Custom status text (`VarChar(120)`)
- `customEmoji`: Optional status emoji (`VarChar(16)`)
- `activeSocketCount`: Number of live Socket.IO connections held across devices
- `lastSeenAt`: Last observed connection/activity timestamp

### 4. `chat.user_devices` (`UserDevice`)
Tracks registered Web, Mobile, and Desktop sessions (`@@unique([userId, deviceKey])`):

- `platform`: `WEB | ANDROID | IOS | WINDOWS | MACOS | LINUX`
- `deviceName`, `pushToken`, `appVersion`, `isRevoked`, `lastActiveAt`

### 5. `chat.circle_preferences` (`CirclePreference`)
Stores explicit user privacy, notification, and AI consent controls (`userId @unique`):

- `lastSeenVisibility`, `onlineStatusVisibility`: `EVERYONE | CONTACTS | NOBODY`
- `readReceiptsEnabled`, `typingIndicatorsEnabled`, `allowDmFromNonCampus`
- `aiAssistEnabled` (**default `false`**) — Opt-in only
- `voiceTranscriptionEnabled` (**default `false`**) — Opt-in only
- `privateNotificationPreview`, `quietHoursStart`, `quietHoursEnd`

### 6. `chat.blocked_users` (`BlockedUser`)
Enforces mutual DM & file/message blocking (`@@unique([blockerId, blockedId])`, indexed on `blockedId`):

- Checked in `ChatService.startDirectChat`, `ChatService.createMessage`, `CircleService.getPublicProfile`, `CircleService.searchUsers`, and `CircleCallsService.startOrJoinCall`.

### 7. Rich Messaging & Bookmarks (Phase 2)
- **`chat.message_reactions` (`MessageReaction`)**: Normalized `(messageId, userId, emoji)` toggleable emoji reactions (`@@unique([messageId, userId, emoji])`).
- **`chat.pinned_messages` (`PinnedMessage`)**: Channel-scoped pinned messages (`@@unique([channelId, messageId])`).
- **`chat.saved_messages` (`SavedMessage`)**: Private user bookmarks with optional personal notes (`@@unique([userId, messageId])`).
- **`chat.message_read_receipts` (`MessageReadReceipt`)**: Privacy-aware read receipts (`@@unique([messageId, userId])`), suppressed whenever `CirclePreference.readReceiptsEnabled` is `false`.
- **`chat.message_drafts` (`MessageDraft`)**: Cross-device composer drafts (`@@unique([channelId, userId])`).
- `chat.chat_messages`: Extended with `clientMessageId` (`@@unique([senderId, clientMessageId])` for idempotent retries/outbox), `forwardedFromId`, and self-referential `replyTo` relation.

### 8. Cross-Device & Adaptive Video Calls (Phase 2)
- **`chat.call_sessions` (`CallSession`)**: Tracks `DIRECT_ONE_TO_ONE`, `GROUP_CALL`, `HUDDLE`, and `STAGE` sessions (`RINGING | ACTIVE | ENDED`), with `qualityMode` (`AUTO | HIGH_HD | BALANCED | LOW_BANDWIDTH | AUDIO_ONLY`).
- **`chat.call_participants` (`CallParticipant`)**: Tracks active devices per user (`@@unique([sessionId, userId, deviceKey])`), enabling simultaneous multi-device call participation, hold (`isOnHold`), screen share, and device-to-device live call transfer (`leftAt`).

