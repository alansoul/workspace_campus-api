# Campus API Documentation Hub

Authoritative technical documentation for **Campus API** (`workspace_campus-api`), the multi-tenant backend powering **Northstar Campus** for global higher-education institutions.

---

## Documentation Index

### 1. Architecture & Core Infrastructure
- **[Multi-Tenancy & Institutional Resolution](architecture/multi-tenancy.md):** Global domain validation (`UniversityDomain`), individual vs institutional privilege separation, and campus provisioning.
- **[Database Multi-Schema Isolation](architecture/database-schemas.md):** PostgreSQL schema routing across `iam`, `university`, `chat`, and `freelance`.
- **[Database Schema & ERD](architecture/database-erd.md):** Complete entity-relationship model across all 22 Prisma tables ([database-erd.mmd](diagrams/database-erd.mmd)).
- **[System Architecture & Codebase Map](architecture/system-and-erd.md):** C4 container overview and module responsibilities ([codebase-map.md](architecture/codebase-map.md)).
- **[Real-Time Engine & WebRTC Signaling](architecture/realtime-engine.md):** Socket.IO event pipeline and LiveKit SFU access token minting.
- **[Zero-Knowledge AI & Copilot](architecture/zero-knowledge-ai.md):** Multi-provider inference routing, DB context grounding, daily quota enforcement, and `[PROTECTED_EMAIL]` PII scrubbing.
- **[Runtime Flows](architecture/runtime-flows.md):** End-to-end authentication, upload, and copilot flow sequences.

### 2. Engineering Specifications & API Reference
- **[REST & Realtime API Reference](api-and-events.md):** Authoritative route matrix across `/api/auth`, `/api/university`, `/api/admin`, `/api/chat`, `/api/freelance`, `/api/ai`, `/api/copilot`, and Socket.IO events.
- **[Attendance Analytics & Safety Engine](specifications/attendance-safety.md):** Statutory 75% attendance calculation, warning latches, and adjustment endpoints.
- **[Master Timetable Matrix & OCR Ingestion](specifications/timetable-timetable.md):** Branch/semester schedule matrices and multimodal timetable parsing.
- **[Freelance Marketplace & Escrow Ledger](specifications/freelance-escrow.md):** Peer bidding, self-bid blocking, transactional contract award (`FUNDS_HELD`), and client escrow release (`RELEASED`).

### 3. Developer & Operations Guides
- **[Local Development Setup](dev/local-setup.md):** Prerequisites, native/Docker setup, PostgreSQL/Redis config, demo seed accounts, and troubleshooting.
- **[Environment Variable Matrix](dev/environment-matrix.md):** Reference table of all environment variables read by `campus-api/src/`.
- **[Testing Strategy](dev/testing-guide.md):** Vitest unit & E2E suites, `oxlint`, `tsc --noEmit`, and `nest build`.
- **[Security & Operations](dev/security-and-ops.md):** Rate limits, CI workflows, and production incident checks.
- **[Architecture Decision Records](adr/README.md):** MADR decisions across the backend architecture.
