# Northstar Circle — Technical Documentation Hub

Unified communication and collaboration platform across **Northstar Campus**, **Northstar Circle**, and **Northstar Workflow** (`Web · Android · iOS · Windows · macOS · Linux`).

## Phase 0 Audit & Blueprint (Completed)
- **[Current Architecture Audit](CURRENT-ARCHITECTURE.md):** Verified repository stack, schema audit (`chat`, `iam`, `university`, `freelance`, `finance`), Socket.IO & LiveKit state, and system topology diagram.
- **[Existing Features & Defects](EXISTING-FEATURES.md):** Verified backend, Web, and Flutter feature inventory, known bugs (`editMessage` await bug, client-only reactions/pins, ephemeral uploads), and zero-regression baseline.
- **[Feature Gap Analysis & Parity Matrix](FEATURE-GAP-ANALYSIS.md):** Full cross-platform parity matrix and infrastructure/package upgrade requirements.
- **[Architecture & Phased Migration Plan](MIGRATION-PLAN.md):** Architectural decisions, additive Prisma migration strategy, and 12-phase delivery roadmap with verification gates.

## Living Reference Docs (Created/Updated Across Phases 1–12)
Documentation files for modules not yet built (`DATABASE-ARCHITECTURE.md`, `API-REFERENCE.md`, `SOCKET-EVENTS.md`, `WEBRTC-ARCHITECTURE.md`, `ENCRYPTION-AND-PRIVACY.md`, etc.) are added strictly alongside verified code in their corresponding phases so zero speculative docs exist.
