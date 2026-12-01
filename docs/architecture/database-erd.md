# Database Schema & Entity-Relationship Reference (`campus-api`)

Multi-schema PostgreSQL isolation across `iam`, `university`, `chat`, and `freelance` defined in `prisma/schema/*.prisma`.

- **Schemas (`base.prisma`):** `schemas = ["iam", "university", "freelance", "chat"]`
- **Runtime vs CLI URLs:** `DATABASE_URL` (pooled runtime connections) and `DIRECT_URL` (direct Prisma CLI migrations / `db push`).

## Schema Inventory (22 Models)

1. **`iam`**: `University`, `UniversityDomain`, `User` (`onDelete: SetNull` on `university`), `PasswordCredential`, `Session`
2. **`university`**: `Timetable`, `AttendanceRecord`, `Assignment`, `Practical`, `Exam`, `Notice`, `CampusEvent`, `EventInterest`, `StudentTask`, `FacultyMember`, `LostFoundItem`, `UniversityIntegration`, `Note`, `Question`, `Complaint`
3. **`chat`**: `Channel`, `ChannelMember`, `ChatMessage`
4. **`freelance`**: `Gig`, `Proposal`, `EscrowTransaction` (`gigId @unique`)

Full Mermaid ERD: [database-erd.mmd](../diagrams/database-erd.mmd)
