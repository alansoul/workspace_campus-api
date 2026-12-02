# Northstar Workflow — Database Architecture & ERD

Visual diagrams live at:
- Architecture Diagram: [northstar-workflow-architecture.mmd](./diagrams/northstar-workflow-architecture.mmd)
- Entity Relationship Diagram: [northstar-workflow-erd.mmd](./diagrams/northstar-workflow-erd.mmd)
- Product Requirements Document: [northstar-workflow-prd.md](./northstar-workflow-prd.md)

## Multi-Schema PostgreSQL Isolation (Neon + Prisma 6)
Prisma schemas in `campus-api/prisma/schema/` partition entities across 5 PostgreSQL schemas:
1. **`iam`**: `University`, `UniversityDomain`, `User` (`activeWorkspaceMode`, `isClientEnabled`, `isFreelancerEnabled`, `activeOrganizationId`), `FreelancerProfile`, `ClientProfile`, `Organization`, `OrganizationMember`, `PasswordCredential`, `Session`.
2. **`university`**: Campus academics, timetable, attendance logs, notices, assignments, complaints.
3. **`freelance`**: Legacy `Gig`/`EscrowTransaction` preserved alongside `Category`, `Skill`, `Job` (`visibilityScope: GLOBAL | CAMPUS`, `universityId`), `SavedJob`, `Proposal`, `Contract` (`clientOrganizationId`, `freelancerOrganizationId`, `agreedPriceMinor`, `commissionBps`, `chatChannelId`), `Milestone` (`13` states, `BigInt amountMinor`), `Deliverable`, `ProjectTask`, `TimeEntry`, `Review`, `Dispute`.
4. **`finance`**: `ProviderAccount`, `Payment`, `PaymentAttempt`, `ProviderWebhookEvent`, `Transfer`, `Payout`, `Refund`, `LedgerAccount`, `LedgerTransaction` (`idempotencyKey`), `LedgerEntry` (`DEBIT | CREDIT`, `BigInt amountMinor`), `Invoice`, `ReconciliationRecord`, `AuditLog`.
5. **`chat`**: `Channel`, `ChannelMember`, `ChatMessage`. Contract creation automatically creates a private non-direct `Channel` linking client & freelancer.

## Financial Data Integrity Rules
- Every monetary balance is computed from `LedgerEntry` rows (`SUM(CREDIT) - SUM(DEBIT)`) inside Serializable/Transactional boundaries rather than mutable client balance counters.
- `BigInt` minor currency fields (`paise`) serialize safely across NestJS responses using `toJsonSafe()` (`campus-api/src/common/utils/bigint-json.util.ts`).
