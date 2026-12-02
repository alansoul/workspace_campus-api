# Northstar Workflow — API Contracts & Webhook Event Pipeline

All endpoints are served under global prefix `/api` (`campus-api`). Authentication uses HttpOnly `token` / `refresh_token` cookies or `Authorization: Bearer <jwt>`. All monetary amounts across request payloads, responses, and database tables use integer minor units (`BigInt` serialized safely via `toJsonSafe`).

## 1. Identity, Workspace Mode Switching & Device Sessions
- `GET /api/auth/me` — Hydrates authenticated session including `activeWorkspaceMode` (`CLIENT | FREELANCER | AGENCY | ADMIN`), `activeOrganizationId`, `isClientEnabled`, `isFreelancerEnabled`, and `capabilities`.
- `POST /api/auth/switch-mode` — Switches active role cleanly on a single account (`{ mode, organizationId? }`).
  - `ADMIN` mode strictly requires verified `role` in `[ADMIN, SUPER_ADMIN, SUPPORT_OPERATOR, FINANCE_OPERATOR]`.
  - `AGENCY` mode validates active membership in `OrganizationMember`.
- `GET /api/auth/sessions` — Lists active & recent device sessions without exposing `refreshTokenHash`.
- `DELETE /api/auth/sessions/:sessionId` — Revokes a single session owned by `user.sub` (strict IDOR check).

## 2. Profiles, Talent Directory & Agency Organizations
- `GET /api/freelance/profiles/me` — Returns unified account + `freelancerProfile` + `clientProfile`.
- `PUT /api/freelance/profiles/freelancer` & `PUT /api/freelance/profiles/client` — Allowlisted profile upserts (never accepts `kycStatus`, `isPaymentVerified`, `completedJobs`, or `averageRating`).
- `GET /api/freelance/talent` & `GET /api/freelance/talent/:userId` — Public talent directory scrubbed of email, phone, and private credential fields.
- `POST /api/organizations`, `GET /api/organizations/mine`, `GET /api/organizations/:orgId`, `GET /api/organizations/:orgId/overview`, `PATCH /api/organizations/:orgId`
- `POST /api/organizations/:orgId/members`, `PATCH /api/organizations/:orgId/members/:memberId` — Strict `OWNER` / `MANAGER` checks; only `OWNER` can assign or modify `OWNER` roles.

## 3. Marketplace Discovery, Explainable Matching & Proposals
- `GET /api/freelance/categories` — Returns categories and skills taxonomy.
- `GET /api/freelance/jobs` (`OptionalJwtAuthGuard`) — Filters by `search`, `category`, `contractType`, `experienceLevel`, `skill`, `scope` (`ALL | GLOBAL | CAMPUS`), `sortBy` (`newest | budget_desc | match`). Enforces strict university tenant isolation for `CAMPUS` jobs.
- `POST /api/freelance/jobs` & `PATCH /api/freelance/jobs/:jobId` — Supports 10-step brief wizard fields, screening questions, and milestone templates.
- `POST /api/freelance/jobs/:jobId/save` & `DELETE /api/freelance/jobs/:jobId/save` & `GET /api/freelance/jobs/saved`
- `POST /api/freelance/jobs/:jobId/proposals` & `GET /api/freelance/proposals/mine` & `GET /api/freelance/jobs/:jobId/proposals` (client ranked via `MatchingService`)
- `PATCH /api/freelance/proposals/:proposalId/status` — `WITHDRAWN` (freelancer only), `VIEWED` / `SHORTLISTED` / `DECLINED` (client only).

## 4. Contracts, 13-State Milestones, Deliverables, Tasks & Disputes
- `POST /api/freelance/proposals/:proposalId/accept` — Atomically creates `Contract`, `Milestone[]` (`CREATED`), and private `Channel` (`isDirect: false`) + `AuditLog`.
- `GET /api/freelance/contracts` & `GET /api/freelance/contracts/:contractId` — Participant/organization-guarded contract workspaces.
- `POST /api/freelance/milestones/:milestoneId/start` — `FUNDED | REVISION_REQUESTED -> IN_PROGRESS`
- `POST /api/freelance/milestones/:milestoneId/deliverables` — Requires `FUNDED | IN_PROGRESS | REVISION_REQUESTED -> SUBMITTED`
- `POST /api/freelance/milestones/:milestoneId/review` — Client `APPROVE` (`-> APPROVED`) or `REQUEST_REVISION` (`-> REVISION_REQUESTED` with `revisionCount++`).
- `POST /api/freelance/contracts/:contractId/tasks` & `PATCH /api/freelance/contracts/:contractId/tasks/:taskId`
- `POST /api/freelance/contracts/:contractId/time-entries` — Freelancer/org time tracker (`1..1440` minutes).
- `POST /api/freelance/contracts/:contractId/reviews` — Verified reviews gated on completed contracts or approved/settled milestones.
- `POST /api/freelance/contracts/:contractId/disputes` — Freezes contract/milestone into `DISPUTED` and appends `AuditLog`.

## 5. Dual Sandbox Payment Adapters, Webhooks & Ledger
- `GET /api/finance/overview` — Live ledger-computed balances (`availableBalanceMinor`, `withdrawnTotalMinor`), payments, payouts, invoices, and beneficiary accounts.
- `POST /api/finance/milestones/:milestoneId/fund-order` — Server-side order creation (`RAZORPAY_ROUTE` or `CASHFREE_EASY_SPLIT`) using authoritative DB `milestone.amountMinor`. Sets `Milestone -> FUNDING_PENDING`.
- `POST /api/finance/webhooks/razorpay` (`x-razorpay-signature`) & `POST /api/finance/webhooks/cashfree` (`x-webhook-signature`, `x-webhook-timestamp`) — Raw-body HMAC verification, `ProviderWebhookEvent` deduplication by `externalEventId`, transitions `Payment -> CAPTURED`, `Milestone -> FUNDED`, and posts balanced `DEBIT ESCROW_ASSET / CREDIT ESCROW_LIABILITY` ledger transaction.
- `POST /api/finance/milestones/:milestoneId/release` — Releases `APPROVED` milestone -> `SETTLED`, splits commission (`commissionBps`, default `1000` = 10%), credits `USER_AVAILABLE` & `PLATFORM_FEE_REVENUE`, generates `Invoice`.
- `POST /api/finance/provider-accounts` & `POST /api/finance/payouts/withdraw` — KYC-verified withdrawal bounded strictly by ledger balance inside DB `$transaction`.
- `POST /api/finance/sandbox/payments/:paymentId/capture` — Local dev/sandbox helper ONLY (hard-blocked when `NODE_ENV=production` or `FINANCE_SANDBOX_MODE=false`) that routes through authentic HMAC-signed `handleWebhook`.

## 6. Admin Governance
- `GET /api/admin/marketplace/overview`, `POST /api/admin/marketplace/kyc/review`, `GET /api/admin/marketplace/disputes`, `POST /api/admin/marketplace/disputes/:disputeId/resolve`, `POST /api/admin/marketplace/reconcile`, `POST /api/admin/marketplace/moderate`, `GET /api/admin/marketplace/audit-logs`.
