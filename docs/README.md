# Campus API Documentation Hub

Authoritative technical documentation for **Campus API** (`workspace_campus-api`), the multi-tenant backend powering **Northstar Campus** across Web, Android, and Windows Desktop.

---

## Documentation Index

### 1. Architecture, Auth & Google Cloud
- **[System Architecture & 5-Schema Database ERD](architecture/system-and-erd.md):** Complete C4 overview, 10 NestJS modules, Prisma 5-schema model, and links to all 17 Mermaid blueprints in [docs/diagrams/](diagrams/).
- **[Authentication & Google Cloud Integration Guide](architecture/auth-and-google-cloud.md):** Full OTP PoW/Turnstile auth, Argon2id, Session rotation, `JwtAuthGuard`, multi-email account merging, Google Sign-In OAuth2 across Web/Android/Windows, Institutional Gmail/Drive sync, Gemini cascade, `generate_204` IST clock sync, and Tenor GIFs ([auth-architecture.mmd](diagrams/auth-architecture.mmd), [google-cloud-integrations.mmd](diagrams/google-cloud-integrations.mmd)).
- **[Multi-Tenancy & Institutional Resolution](architecture/multi-tenancy.md):** Global domain validation (`UniversityDomain`), individual vs institutional privilege separation, and campus provisioning.
- **[Database Multi-Schema Isolation](architecture/database-schemas.md):** PostgreSQL schema routing across `iam`, `university`, `freelance`, `finance`, and `chat`.
- **[Database Schema & ERD](architecture/database-erd.md):** Entity-relationship specification ([database-erd.mmd](diagrams/database-erd.mmd)).
- **[Real-Time Engine & WebRTC Signaling](architecture/realtime-engine.md):** Socket.IO event pipeline, MongoDB read/search stores, and LiveKit SFU token minting ([realtime-chat-livekit.mmd](diagrams/realtime-chat-livekit.mmd)).
- **[Zero-Knowledge AI & Copilot](architecture/zero-knowledge-ai.md):** Multi-provider inference routing, DB context grounding, 20/day fair-use quota, and `[PROTECTED_EMAIL]` PII scrubbing ([ai-copilot-flow.mmd](diagrams/ai-copilot-flow.mmd)).
- **[Runtime Flows](architecture/runtime-flows.md):** End-to-end authentication, upload, and copilot flow sequences ([storage-and-caching-pipeline.mmd](diagrams/storage-and-caching-pipeline.mmd)).

### 2. Engineering Specifications & API Reference
- **[REST & Realtime API Reference](api-and-events.md):** Route matrix across `/api/auth`, `/api/university`, `/api/admin`, `/api/chat`, `/api/circle`, `/api/freelance`, `/api/finance`, `/api/ai`, `/api/copilot`, `/api/mcp`, and Socket.IO events.
- **[Attendance Analytics & Safety Engine](specifications/attendance-safety.md):** Statutory 75% attendance calculation, warning latches, and adjustment endpoints.
- **[Master Timetable Matrix & OCR Ingestion](specifications/timetable-timetable.md):** Branch/semester schedule matrices and multimodal timetable parsing ([academics-sync-pipeline.mmd](diagrams/academics-sync-pipeline.mmd)).
- **[Freelance Marketplace & Escrow Ledger](specifications/freelance-escrow.md):** Role switching, bidding, double-entry escrow ledger, GST invoices, Razorpay/Cashfree, and KYC payouts ([freelance-escrow-flow.mmd](diagrams/freelance-escrow-flow.mmd), [finance-ledger-and-payouts.mmd](diagrams/finance-ledger-and-payouts.mmd)).

### 3. Developer & Operations Guides
- **[Local Development Setup](dev/local-setup.md):** Prerequisites, native/Docker setup, PostgreSQL/Redis config, demo seed accounts, and troubleshooting.
- **[Environment Variable Matrix](dev/environment-matrix.md):** Reference table of environment variables read by `campus-api/src/`.
- **[Testing Strategy](dev/testing-guide.md):** Vitest unit & E2E suites, `oxlint`, `tsc --noEmit`, and `nest build`.
- **[Security & Operations](dev/security-and-ops.md):** Rate limits, CI workflows ([deployment-and-ci.mmd](diagrams/deployment-and-ci.mmd)), and production incident checks.
- **[Architecture Decision Records](adr/README.md):** MADR decisions across the backend architecture.
