# Database Schema, Invariants & ERD

`campus-api` enforces domain isolation using Prisma multi-schema routing (`schemas = ["iam", "university", "freelance", "chat"]` in [base.prisma](../../prisma/schema/base.prisma)) on Neon PostgreSQL.

Source: [database-erd.mmd](../diagrams/database-erd.mmd)

---

## 1. Schema Namespaces & Models

| Namespace | Schema File | Models | Key Invariants |
| :--- | :--- | :--- | :--- |
| **`iam`** | [iam.prisma](../../prisma/schema/iam.prisma) | `University`, `UniversityDomain`, `User`, `PasswordCredential`, `Session` | `User.university` uses `onDelete: SetNull` so institutional changes never cascade-delete student accounts. `User` stores student profile fields (`bio`, `phone`, `semester`, `section`, `cgpa`, `skills`, `githubUrl`, `linkedinUrl`) and Gmail OAuth tokens. |
| **`university`** | [university.prisma](../../prisma/schema/university.prisma) | `Note`, `Question`, `Complaint`, `Notice`, `CampusEvent`, `EventInterest`, `Assignment`, `AttendanceRecord`, `UniversityIntegration`, `StudentTask`, `FacultyMember`, `LostFoundItem`, `Timetable`, `Exam`, `Practical` | `Timetable` enforces `@@unique([universityId, branch, semester])`. `AttendanceRecord` enforces `@@unique([studentId, subject, universityId])`. `EventInterest` enforces `@@unique([eventId, userId])`. |
| **`chat`** | [chat.prisma](../../prisma/schema/chat.prisma) | `Channel`, `ChannelMember`, `ChatMessage` | `ChannelMember` enforces `@@unique([channelId, userId])`. `ChatMessage` indexes `[channelId, createdAt]` for paginated history reads. |
| **`freelance`** | [freelance.prisma](../../prisma/schema/freelance.prisma) | `Gig`, `Proposal`, `EscrowTransaction` | `EscrowTransaction.gigId` is `@unique` (1-to-1 escrow ledger per gig: `FUNDS_HELD` → `RELEASED` / `REFUNDED`). |

---

## 2. Entity Relationship Diagram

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
