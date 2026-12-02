# Northstar Workflow — Security & Operations Runbook

## 1. Security Controls Implemented
- **Authentication & Sessions:** Argon2id password hashing (`PasswordService`), 15-minute JWT access tokens + 64-char SHA-256 hashed refresh sessions with token reuse detection (`AuthService.rotateRefreshToken`), per-device listing (`GET /api/auth/sessions`), and owner-verified revocation (`DELETE /api/auth/sessions/:sessionId`).
- **Role-Switching & Escalation Prevention:** Single accounts switch seamlessly between `CLIENT`, `FREELANCER`, and `AGENCY` (membership required); `ADMIN` switch validates verified admin roles; `RolesGuard` records `PRIVILEGE_ESCALATION` security events and blocks `SUPPORT_OPERATOR` from executing dispute financial releases/refunds.
- **Multi-Tenant Campus Boundaries:** `Job.visibilityScope === 'CAMPUS'` restricts discovery, detail lookup, saving, and proposal submission strictly to users whose verified `universityId` matches `job.universityId`.
- **Payment Webhook Security:** `main.ts` preserves raw request bytes (`req.rawBody`). `RazorpayProvider` and `CashfreeProvider` verify constant-time HMAC-SHA256 signatures and fail closed (`return false`) in production whenever webhook secrets are missing. `ProviderWebhookEvent.externalEventId` prevents replay credits.
- **Ledger Double-Entry Integrity:** `LedgerService.recordBalancedTransaction` rejects transactions with `< 2` legs, non-positive amounts, or `SUM(DEBIT) !== SUM(CREDIT)`.
- **PII & Mass-Assignment Protection:** Public `/freelance/talent` omits email/phone/credentials; `ProfilesService` allowlists editable fields so forged `kycStatus` or `isPaymentVerified` payloads are ignored.

## 2. Sandbox vs Live Payment Switchover Checklist
1. Generate cryptographically strong `JWT_SECRET` (64+ random hex chars) and configure Neon `DATABASE_URL` + `DIRECT_URL`.
2. Provision production webhook signing secrets in `.env`:
   - `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
   - `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY`, `CASHFREE_WEBHOOK_SECRET`
3. Set `NODE_ENV=production` and `FINANCE_SANDBOX_MODE=false` (automatically disables `/api/finance/sandbox/payments/:paymentId/capture` and requires admin/gateway KYC before payouts).
4. Run daily reconciliation (`POST /api/admin/marketplace/reconcile`) comparing gateway settlement totals against captured platform payments and inspect `/api/admin/marketplace/audit-logs`.
