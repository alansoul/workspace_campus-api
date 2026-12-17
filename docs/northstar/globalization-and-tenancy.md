# Global Multi-Tenancy, Localization & Accessibility Architecture

Northstar Campus is designed as a **global higher-education operating system**, supporting accredited universities, colleges, faculty, and independent students across regions without single-campus coupling.

---

## 1. Multi-Tenant Domain Provisioning

Every institution operates inside an isolated logical tenant identified by `University.id` (`iam` schema) and mapped across `UniversityDomain` records:

```mermaid
flowchart TD
  Email["User Enters Institutional Email<br/>(e.g. student@ox.ac.uk, alice@mit.edu, user@iiitnr.edu.in)"] --> Resolve["GET /api/auth/resolve-domain"]
  Resolve --> Match{"Verified Domain Match?"}
  Match -->|Yes| Institutional["Tenant Provisioned:<br/>Assign universityId + Enable Academics Hub"]
  Match -->|"No (Personal Gmail / Unknown Domain)"| Choice{"Account Path"}
  Choice -->|Individual Learner| Personal["INDIVIDUAL Tier:<br/>Chat, Freelance Discovery, Copilot<br/>Prompted to Link Campus Email for Academics"]
  Choice -->|Institution Admin| Claim["POST /api/universities/request-otp -> /claim<br/>Verify Institutional Domain Authority"]
  Claim --> Institutional
```

### Tenant Data Partitioning Rules

1. **Schema Segmentation:** Four PostgreSQL schemas separate identity (`iam`), academic workflows (`university`), real-time messaging (`chat`), and marketplace ledgers (`freelance`).
2. **Row-Level Tenant Ownership:** Shared institutional records (`Notice`, `CampusEvent`, `Timetable`, `Exam`, `Practical`, `Assignment`, `FacultyMember`, `LostFoundItem`, `Gig`, `Complaint`, `Note`, `Question`) index `universityId` and enforce tenant scoping in controllers and services (`campus-api`).
3. **Personal Record Isolation:** Individual resources (`StudentTask`, `AttendanceRecord`, `EventInterest`, `UniversityIntegration`) scope queries by both `userId` and `universityId` (or gracefully degrade for unlinked accounts).
4. **Cascade Safety (`SetNull`):** `User.university` uses `onDelete: SetNull` (`iam.prisma`) so university offboarding never silently destroys student profiles or accounts.

---

## 2. Global Academic Domain Flexibility

Although `prisma/seed.ts` ships with a sample starter university (`IIITNR`) for instant local testing, the platform does not hardcode a single campus or country:

- **Arbitrary Academic Taxonomies:** `branch`, `semester`, `section`, `batch`, and `rollNumber` store flexible institutional structures so engineering schools, liberal-arts universities, and modular credit programs share the same schema.
- **Configured Thresholds & Currency Extensions:** Attendance monitoring defaults to the widely used `75%` statutory benchmark across engineering institutions while supporting subject-level custom recovery targets (`AttendanceRecord`). Freelance budgets store integer minor/major units (`Int` in `Gig.budget` / `EscrowTransaction.amount`), documented so regional currency formatters can adapt cleanly at the presentation layer.
- **OAuth & Mail Provider Resilience:** `MailService` supports multiple global delivery transports (`Resend`, `Brevo`, `Gmail SMTP`, or custom `SMTP_HOST`) with automatic fallback so institutional OTP delivery works reliably across cloud hosts and regions.

---

## 3. Internationalization (i18n), RTL & Cross-Platform Accessibility

| Dimension | Implemented Standard | Verification Location |
| :--- | :--- | :--- |
| **Accessibility Compliance** | Target WCAG 2.2 AA contrast (`>= 4.5:1` body text, `>= 3:1` controls/large text), explicit labels, keyboard focus rings | `campus-web` Tailwind tokens & `campus_mobile` tests (`desktop_theme_test.dart`, `university_pastel_test.dart`) |
| **Adaptive Touch & Desktop Ergonomics** | Mobile touch targets (`>= 44x44px` / `48dp`), floating thumb-zone bottom dock (`< 900px`), persistent bento rail (`>= 900px`) | `campus_mobile/lib/features/dashboard/presentation/widgets/mobile_pastel_home.dart`, `dashboard_shell.dart` |
| **Theme Polarity (Light & Dark)** | Purpose-built Light (Pastel Studio Cream / Slate) and Dark (Obsidian Surface Stepping) palettes synced globally across screens | `campus_mobile/lib/core/theme/app_theme.dart`, `campus-web/src/features/theme/` |
| **RTL & Locale Readiness** | ISO-8601 UTC storage in Prisma/API; logical padding/edge discipline (`EdgeInsetsDirectional`, CSS logical properties) recommended across new UI modules | `campus-api/prisma/schema/*.prisma` |

---

## 4. Zero-Knowledge Privacy & Cross-Border Data Hygiene

- **Email PII Firewall:** Both the browser (`CampusAiDrawer.tsx`) and backend (`AiService`) scrub email literals using pattern replacement (`[PROTECTED_EMAIL]`) before external LLM inference and before returning model responses.
- **By-Request AI Key Custody (BYOK):** User-supplied Gemini/Groq/OpenAI/Hugging Face API keys are stored in ephemeral client session state (`sessionStorage` on web; secure storage / request headers on mobile) rather than committed to third-party training pipelines.
- **Telemetry Privacy:** Sentry SDKs initialize in `campus-web` and `campus_mobile` (`sendDefaultPii = false` in `campus_mobile/lib/main.dart`) to capture crashes without leaking student PII.
