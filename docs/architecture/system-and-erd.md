# System Architecture & Database ERD (`campus-api`)

Visual architecture and multi-schema database overview for **Campus API** (`NestJS` + `Prisma` + `PostgreSQL`).

- Mermaid sources: [system-architecture.mmd](../diagrams/system-architecture.mmd), [campus-api-modules.mmd](../diagrams/campus-api-modules.mmd), [database-erd.mmd](../diagrams/database-erd.mmd)

## 1. End-to-End Platform Architecture

```mermaid
flowchart TB
  subgraph Clients["Client Applications"]
    direction LR
    Web["campus-web<br/>Next.js App Router + Edge Proxy"]
    Mobile["campus_mobile (Android .apk)<br/>Flutter + Riverpod + Dio"]
    Desktop["campus_mobile (Windows .exe)<br/>Flutter Desktop Runner"]
  end

  subgraph Edge["Proxy & Transport"]
    NextProxy["src/proxy.ts<br/>JWT Cookie Gate + /api Rewrite"]
    RestHTTP["HTTPS / REST API"]
    SocketIO["Socket.IO WebSockets"]
    WebRTC["LiveKit SFU Media"]
  end

  subgraph Backend["campus-api (NestJS + ThrottlerGuard)"]
    AppMod["AppModule"]
    IAM["IamModule<br/>JWT, OTP, OAuth, Profile"]
    Uni["UniversityModule<br/>Academics, Admin, Gmail Sync"]
    Chat["ChatModule<br/>Channels, DMs, Uploads, Gateway"]
    Freelance["FreelanceModule<br/>Gigs, Proposals, Escrow"]
    AI["AiModule<br/>AI Drawer Proxy & OCR"]
    Copilot["CopilotModule<br/>Triage Router + Daily Quota"]
    Prisma["PrismaService<br/>Multi-Schema ORM"]
  end

  subgraph Data["Databases & External Services"]
    direction LR
    PG[("Neon PostgreSQL<br/>Schemas: iam, university, chat, freelance")]
    Redis[("Upstash Redis<br/>OTP & Ephemeral Cache")]
    Resend["Resend Email API"]
    Gmail["Google Gmail OAuth/API"]
    LLM["Gemini / Groq / OpenAI"]
    LiveKitCloud["LiveKit Cloud"]
    Disk["Local uploads/ Storage"]
  end

  Web --> NextProxy
  NextProxy --> RestHTTP
  Web --> SocketIO
  Web --> WebRTC

  Mobile --> RestHTTP
  Mobile --> SocketIO
  Mobile --> WebRTC

  Desktop --> RestHTTP
  Desktop --> SocketIO
  Desktop --> WebRTC

  RestHTTP --> AppMod
  SocketIO --> Chat
  WebRTC --> LiveKitCloud

  AppMod --> IAM
  AppMod --> Uni
  AppMod --> Chat
  AppMod --> Freelance
  AppMod --> AI
  AppMod --> Copilot

  IAM --> Prisma
  Uni --> Prisma
  Chat --> Prisma
  Freelance --> Prisma
  Copilot --> Prisma

  Prisma --> PG
  IAM --> Redis
  IAM --> Resend
  Uni --> Gmail
  Chat --> Disk
  Chat --> LiveKitCloud
  AI --> LLM
  Copilot --> LLM
```

## 2. NestJS Module Graph

```mermaid
flowchart LR
  App["AppModule<br/>(ThrottlerGuard: 50 req/min)"]

  subgraph IAM["IamModule"]
    AuthCtrl["AuthController<br/>/api/auth/*"]
    AuthSvc["AuthService"]
    OtpSvc["OtpService"]
    MailSvc["MailService"]
    PwdSvc["PasswordService"]
    JwtGuard["JwtAuthGuard & RolesGuard"]
    Strategies["GoogleStrategy & GitHubStrategy"]
  end

  subgraph UNI["UniversityModule"]
    UniCtrl["UniversityController<br/>/api/university/*"]
    AdminCtrl["AdminController<br/>/api/admin/*"]
    UniSvc["UniversityService"]
    GmailSvc["GoogleGmailService"]
    SyncSvc["CampusEmailSyncService"]
  end

  subgraph CHAT["ChatModule"]
    ChatCtrl["ChatController<br/>/api/chat/*"]
    ChatGw["ChatGateway<br/>(Socket.IO)"]
    ChatSvc["ChatService"]
  end

  subgraph FREELANCE["FreelanceModule"]
    FreeCtrl["FreelanceController<br/>/api/freelance/*"]
    FreeSvc["FreelanceService"]
  end

  subgraph AI["AiModule & CopilotModule"]
    AiCtrl["AiController<br/>/api/ai/*"]
    AiSvc["AiService, PromptService, EmbeddingsService"]
    CopCtrl["CopilotController<br/>/api/copilot/chat"]
    CopSvc["CopilotService"]
  end

  Prisma["PrismaService<br/>(PostgreSQL)"]

  App --> IAM
  App --> UNI
  App --> CHAT
  App --> FREELANCE
  App --> AI

  AuthCtrl --> AuthSvc
  AuthSvc --> OtpSvc
  AuthSvc --> MailSvc
  AuthSvc --> PwdSvc
  AuthCtrl --> Strategies
  AuthSvc --> Prisma

  UniCtrl --> UniSvc
  AdminCtrl --> UniSvc
  UniCtrl --> GmailSvc
  UniCtrl --> SyncSvc
  UniSvc --> Prisma

  ChatCtrl --> ChatSvc
  ChatGw --> ChatSvc
  ChatSvc --> Prisma

  FreeCtrl --> FreeSvc
  FreeSvc --> Prisma

  AiCtrl --> AiSvc
  CopCtrl --> CopSvc
  CopSvc --> Prisma
```

## 3. Multi-Schema PostgreSQL ERD

```mermaid
erDiagram
  University ||--o{ UniversityDomain : "owns domains"
  University ||--o{ User : "enrolls (SetNull)"
  University ||--o{ Note : "hosts"
  University ||--o{ Question : "hosts"
  University ||--o{ Complaint : "tracks"
  University ||--o{ Gig : "scopes"

  User ||--o| PasswordCredential : "has credentials"
  User ||--o{ Session : "holds sessions"
  User ||--o{ Note : "authors"
  User ||--o{ Question : "asks"
  User ||--o{ Complaint : "files"
  User ||--o{ Gig : "posts (ClientGigs)"
  User ||--o{ Proposal : "submits"

  CampusEvent ||--o{ EventInterest : "tracks RSVPs"

  Channel ||--o{ ChannelMember : "has members"
  Channel ||--o{ ChatMessage : "contains"

  Gig ||--o{ Proposal : "receives"
  Gig ||--o| EscrowTransaction : "locks funds"

  University {
    uuid id PK
    string name
    string shortCode UK
    UniversityStatus status
    string contactEmail
  }

  UniversityDomain {
    uuid id PK
    string domain UK
    uuid universityId FK
    boolean isPrimary
    boolean isVerified
  }

  User {
    uuid id PK
    string email UK
    string username UK
    string fullName
    string branch
    int batch
    int semester
    float cgpa
    Role role
    uuid universityId FK
    string institutionalEmail UK
  }

  Session {
    uuid id PK
    uuid userId FK
    string refreshTokenHash UK
    boolean isRevoked
    datetime expiresAt
  }

  Timetable {
    uuid id PK
    string universityId
    string branch
    int semester
    json schedule
  }

  AttendanceRecord {
    uuid id PK
    string studentId
    string subject
    int totalClasses
    int attended
    int attendancePct
    boolean isWarning
    string universityId
  }

  Assignment {
    uuid id PK
    string title
    string subject
    string status
    string priority
    string dueDate
    string universityId
  }

  Notice {
    uuid id PK
    string title
    string category
    boolean isImportant
    string universityId
  }

  CampusEvent {
    uuid id PK
    string title
    string venue
    string dateTimeStr
    string universityId
  }

  UniversityIntegration {
    uuid id PK
    string userId
    string provider
    text accessToken
    text refreshToken
  }

  Channel {
    uuid id PK
    string name UK
    boolean isDirect
    string createdById
  }

  ChatMessage {
    uuid id PK
    string content
    uuid channelId FK
    string senderId
    string fileUrl
    string fileType
  }

  Gig {
    uuid id PK
    string title
    int budget
    string category
    GigStatus status
    uuid clientId FK
    uuid universityId FK
  }

  EscrowTransaction {
    uuid id PK
    int amount
    EscrowStatus status
    uuid gigId FK
  }
```
