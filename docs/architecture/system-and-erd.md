# System Architecture & Database ERD (`campus-api`)

Complete visual and modular blueprint for **Campus API** (`NestJS 12` + `Prisma 6` + `PostgreSQL 16 (Neon)` + `Redis/Upstash` + `MongoDB` + `CloudStorageService`).

- **All Mermaid Sources (`docs/diagrams/`):**
  - System & Modules: [polyrepo-topology.mmd](../diagrams/polyrepo-topology.mmd), [system-architecture.mmd](../diagrams/system-architecture.mmd), [campus-api-modules.mmd](../diagrams/campus-api-modules.mmd), [deployment-and-ci.mmd](../diagrams/deployment-and-ci.mmd)
  - Auth & Google Cloud: [auth-architecture.mmd](../diagrams/auth-architecture.mmd), [auth-sequence.mmd](../diagrams/auth-sequence.mmd), [google-cloud-integrations.mmd](../diagrams/google-cloud-integrations.mmd) · Guide: [auth-and-google-cloud.md](auth-and-google-cloud.md)
  - Persistence & Storage: [database-erd.mmd](../diagrams/database-erd.mmd), [storage-and-caching-pipeline.mmd](../diagrams/storage-and-caching-pipeline.mmd)
  - Domain Pipelines: [academics-sync-pipeline.mmd](../diagrams/academics-sync-pipeline.mmd), [realtime-chat-livekit.mmd](../diagrams/realtime-chat-livekit.mmd), [northstar-workflow-architecture.mmd](../diagrams/northstar-workflow-architecture.mmd), [freelance-escrow-flow.mmd](../diagrams/freelance-escrow-flow.mmd), [finance-ledger-and-payouts.mmd](../diagrams/finance-ledger-and-payouts.mmd), [ai-copilot-flow.mmd](../diagrams/ai-copilot-flow.mmd)

---

## 1. End-to-End Platform Architecture

```mermaid
flowchart TB
  subgraph Clients["Cross-Platform Clients"]
    direction LR
    Web["campus-web (Next.js 16)\nEdge Proxy + 9 Feature Capsules + Mochi 3D"]
    Android["campus_mobile (Android .apk)\nPastel Bento + MethodChannels + Deep Links"]
    Desktop["campus_mobile (Windows .exe)\nDesktop Bento >=900px + Loopback OAuth"]
  end

  subgraph Transport["Edge & Realtime Transport"]
    NextProxy["Web Proxy & Rewrite\nsrc/proxy.ts + /api/* -> Render"]
    RestAPI["HTTPS REST (/api/*)\nHelmet + CORS + ValidationPipe"]
    WS["Socket.IO ChatGateway\nPresence, DMs, Typing, Calls, Timetable Sync"]
    LiveKitSFU["LiveKit Cloud SFU\nWebRTC Audio, Video & Multi-ScreenShare"]
  end

  subgraph Backend["campus-api (NestJS 12 + UserAwareThrottlerGuard 1200 req/min)"]
    Boot["AppModule + HealthController\n/api/health + /api/metrics + RequestLogger"]
    IAM["IamModule (/api/auth, /api/iam)\nOTP PoW/Turnstile, Argon2id, Sessions, Google OAuth"]
    Uni["UniversityModule (/api/university, /api/admin)\nAcademics, OCR, Gmail & Drive Sync, 10-Section Profile"]
    Chat["ChatModule (/api/chat)\nChannels, DMs, 100MB Uploads, File Proxy"]
    Circle["CircleModule (/api/circle)\nCommunities, Roles, Polls, UPI Cards, Calls, Status"]
    Freelance["FreelanceModule (/api/freelance, /api/organizations)\nJobs, Services, Custom Offers, Contracts, Consultations"]
    Finance["FinanceModule (/api/finance, /api/admin/marketplace)\nEscrow, Razorpay/Cashfree, Double-Entry Ledger, GST"]
    AdminMod["AdminModule (/api/admin/control, /api/support)\nRBAC Governance, KYC, System Health, Tickets"]
    AI["AiModule (/api/ai)\nDrawer Chat, BYO Key Tester, Time Grounding"]
    Copilot["CopilotModule (/api/copilot)\n20/day Quota, DB Grounding, Multimodal Inference"]
    MCP["McpModule (/api/mcp)\nGitHub PAT & OAuth, Gmail & Circle Tool Calls"]
  end

  subgraph SharedInfra["Shared Data, Cache, Storage & External Cloud"]
    direction LR
    PG[("Neon PostgreSQL (Prisma 6)\niam, university, freelance, finance, chat")]
    Redis[("CacheService & OtpService\nL1 LRU + TCP Redis / Upstash REST")]
    Mongo[("MongoService (Circuit Breaker)\nchat_read_state & chat_messages_search")]
    Storage[("CloudStorageService\nR2 / S3 -> Cloudinary -> StoredChatFile")]
    GCP["Google Cloud & Workspace\nOAuth2, Gmail v1, Drive v3, Gemini, Tenor v2"]
    LLMs["Multi-Provider AI\nHugging Face, Groq, OpenAI, Local Ollama"]
    Payments["Payment Gateways\nRazorpay Route & Cashfree Easy Split"]
    MailTurnstile["Infra & Security\nBrevo/Resend/Gmail SMTP, Turnstile, Sentry"]
  end

  Web --> NextProxy --> RestAPI
  Android --> RestAPI
  Desktop --> RestAPI
  Web <--> WS
  Android <--> WS
  Desktop <--> WS
  Web <--> LiveKitSFU
  Android <--> LiveKitSFU
  Desktop <--> LiveKitSFU

  RestAPI --> Boot
  Boot --> IAM
  Boot --> Uni
  Boot --> Chat
  Boot --> Circle
  Boot --> Freelance
  Boot --> Finance
  Boot --> AdminMod
  Boot --> AI
  Boot --> Copilot
  Boot --> MCP
  WS <--> Chat
  WS <--> Circle

  IAM --> PG
  Uni --> PG
  Chat --> PG
  Circle --> PG
  Freelance --> PG
  Finance --> PG
  AdminMod --> PG
  Copilot --> PG

  IAM --> Redis
  Chat --> Redis
  Circle --> Redis
  Chat --> Mongo
  Chat --> Storage
  Uni --> Storage
  Freelance --> Storage
  Circle --> LiveKitSFU
  Chat --> LiveKitSFU

  IAM --> GCP
  Uni --> GCP
  AI --> GCP
  Copilot --> GCP
  Circle --> GCP
  AI --> LLMs
  Copilot --> LLMs
  Freelance --> LLMs
  Finance --> Payments
  IAM --> MailTurnstile
```

---

## 2. 5-Schema Multi-Tenant Data Model

`PrismaService` reads split schema definitions from `prisma/schema/` across five PostgreSQL schemas:
1. **`iam`** (`iam.prisma`): `University`, `UniversityDomain`, `User`, `UserLinkedEmail`, `PasswordCredential`, `Session`, `StudentProfile`, `FreelancerProfile`, `ClientProfile`, `Organization`, `OrganizationMember`.
2. **`university`** (`university.prisma`): `UniversityIntegration`, `SyncedExternalEvent`, `SubjectCatalog`, `Timetable`, `AttendanceRecord`, `Assignment`, `Practical`, `Exam`, `Notice`, `CampusEvent`, `EventInterest`, `Note`, `Question`, `Complaint`, `StudentTask`, `FacultyMember`, `LostFoundItem`.
3. **`freelance`** (`freelance.prisma`): `Category`, `Skill`, `Job`, `SavedJob`, `SavedTalent`, `Proposal`, `Contract`, `Milestone`, `Deliverable`, `ProjectTask`, `TimeEntry`, `WorkSession`, `ChangeOrder`, `Review`, `Dispute`, `PortfolioProject`, `ServiceListing`, `ServicePackage`, `ServiceAddon`, `ServiceRequirement`, `ServiceOrder`, `SavedService`, `CustomOffer`, `TalentInvitation`, `SavedSearch`, `FreelanceNotification`, `SubscriptionContract`, `ConsultationOffering`, `ConsultationBooking`, `Gig`, `EscrowTransaction`.
4. **`finance`** (`finance.prisma`): `ProviderAccount`, `Payment`, `PaymentAttempt`, `ProviderWebhookEvent`, `Transfer`, `Payout`, `Refund`, `LedgerAccount`, `LedgerTransaction`, `LedgerEntry`, `Invoice`, `ReconciliationRecord`, `AuditLog`, `PlatformSetting`, `SupportTicket`, `ContentReport`.
5. **`chat`** (`chat.prisma`): `Community`, `CommunityCategory`, `CommunityRole`, `CommunityMember`, `CommunityMemberRole`, `Channel`, `ChannelRoleOverride`, `ChannelMember`, `ChatThread`, `ForumPost`, `ChatMessage`, `MessageReaction`, `PinnedMessage`, `SavedMessage`, `MessageReadReceipt`, `MessageDraft`, `ChatPoll`, `ChatPollOption`, `ChatPollVote`, `ChatPaymentRequest`, `ChatEventCard`, `ChatEventRsvp`, `CallSession`, `CallParticipant`, `CallLink`, `CircleStatusUpdate`, `CircleStatusView`, `CircleStatusMute`, `CircleSticker`, `UserPresence`, `UserDevice`, `CirclePreference`, `BlockedUser`, `ConversationUserState`, `StoredChatFile`.
