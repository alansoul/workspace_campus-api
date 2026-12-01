# Architecture Decision Records (`campus-api`)

Key backend architecture tradeoffs recorded in MADR style.

- **ADR-001: Modular Monolith in NestJS 12** — Separates `IamModule`, `UniversityModule`, `ChatModule`, `FreelanceModule`, `AiModule`, and `CopilotModule` under one deployment unit while maintaining clear service boundaries and shared Prisma client pooling.
- **ADR-002: PostgreSQL Multi-Schema Routing (`iam`, `university`, `chat`, `freelance`)** — Keeps cross-domain foreign keys clean while partitioning domain ownership. `User.university` enforces `onDelete: SetNull` to protect student records.
- **ADR-003: Upstash Redis OTP Store with In-Memory Dev Fallback** — Uses distributed Upstash REST keys in production while allowing zero-dependency local startup when Redis credentials are omitted.
- **ADR-004: Multi-Provider Email & AI Fallback Chains** — `MailService` cascades across Brevo, Resend, Gmail SMTP, and custom SMTP; `CopilotService` supports system keys (`Hugging Face`, `Groq`, `Gemini`, `OpenAI`) with a 20/day quota plus user BYOK overrides.
- **ADR-005: Transactional Freelance Escrow State Machine** — Proposal acceptance wraps `Gig -> IN_PROGRESS` and `EscrowTransaction -> FUNDS_HELD` inside a Prisma transaction, with client-only authorization for `RELEASED` payouts.
