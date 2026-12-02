# Atlas AI Copilot — System Design & Multimodal Pipeline

Architecture, data-flow contracts, and end-to-end execution pipeline for **Atlas AI Copilot** across **Web (`campus-web`)**, **Mobile & Desktop (`campus_mobile`)**, and **Backend (`campus-api`)**.

---

## 1. Architectural Goals

1. **Zero Hardcoded Starter or Follow-Up Prompts:** Every starter chip on landing (`GET /api/copilot/suggestions`) and every follow-up chip below an answer (`suggestedFollowUps`) is synthesized from the authenticated user's live PostgreSQL telemetry (`AttendanceRecord`, `Timetable`, `Assignment`, `Exam`, `Notice`, `StudentTask`, `Gig`, `Note`), declared skills, uploaded files, or live LLM generation.
2. **Unified Multimodal Input Pipeline:** Photos, videos (automatic JPEG keyframe extraction + duration/size telemetry), PDFs, source code, and arbitrary binary attachments travel cleanly across initial and follow-up composers into Gemini `inlineData`, OpenAI `image_url`, or extracted text prompts for Groq / Hugging Face / Ollama.
3. **Clarity & Honest Citation Grounding:** Users pick explicit formatting contracts (`balanced`, `concise`, `academic`, `coding`, `tutor`). Citations are emitted **only** when uploaded files or queried domain datasets directly informed the reply — eliminating phantom citations on casual greetings.
4. **Synchronous Voice Dictation & Hands-Free Talk Loop:** Web `SpeechRecognition` starts synchronously inside the click gesture, streams live interim/final captions into the prompt box, and speaks structured answers back via `SpeechSynthesis` with Markdown stripped cleanly.
5. **Cross-Platform Parity & Exportability:** Both Web (`MarkdownRenderer`) and Flutter (`AtlasMarkdownView`) render GFM comparison tables, fenced syntax code blocks with copy actions, clickable sources, and per-answer exports (`.md`, `.txt`, Print/PDF, Read Aloud, Bookmark, Regenerate).

---

## 2. End-to-End Pipeline Diagram

Source Diagram: [ai-copilot-flow.mmd](diagrams/ai-copilot-flow.mmd)

```mermaid
flowchart TD
  User(["Student / User (Web · Mobile · Desktop)"])
  Clients["CopilotApp (campus-web) / AtlasCopilotScreen (campus_mobile)"]
  Intake["Media Compression & Video Frame Extraction + Sync Voice Capture"]
  Suggestions["GET /api/copilot/suggestions (Telemetry + Optional LLM Refresh)"]
  Guard["NestJS JwtAuthGuard + ValidationPipe + Quota Guardian (20/day default)"]
  Triage["classifyDomain() -> GREETING | CODING | ACADEMICS | TIMETABLE | EXAMS | FREELANCE | MULTIMODAL"]
  RAG["Conditional Prisma Context Loader + Honest Citation Filter"]
  LLM["Model Router (Gemini / Groq / Hugging Face / OpenAI / Local Ollama)"]
  Post["<<<FOLLOWUPS>>> Extraction + PII Email Redaction + Markdown / Table / Code Rendering"]

  User --> Clients
  Clients <--> Suggestions
  Clients --> Intake -->|"POST /api/copilot/chat (max 6mb JSON)"| Guard
  Guard --> Triage --> RAG --> LLM --> Post --> Clients
```

---

## 3. Pipeline Stages in Detail

### Stage 1: Client Intake & Multimodal Preparation
- **Web (`campus-web/src/features/copilot/`):**
  - `utils/mediaAttachments.ts` normalizes any file (`*/*`) dropped, pasted, or selected:
    - **Images (`image/*`):** Downscales high-resolution photos on an offscreen `<canvas>` (`maxDim = 1280px`, JPEG quality `0.84`) to keep payloads fast while preserving visual legibility.
    - **Videos (`video/*`):** Uses an offscreen `<video>` element to read duration and seek a representative keyframe, exporting a `<=960px` JPEG frame for vision models alongside a local object URL for inline playback.
    - **PDF & Audio (`application/pdf`, `audio/*`):** Encodes Base64 data URLs (up to `2.4 MB`) for native Gemini `inlineData` inspection.
    - **Code / Text / CSV / Markdown:** Decodes UTF-8 text (up to `14,000` chars) into `extractedText` so text-only engines (Groq Llama, Hugging Face Qwen, Ollama) can analyze code and logs.
  - **Voice & Talk Engine (`CopilotApp.tsx`):** Instantiates `window.SpeechRecognition || window.webkitSpeechRecognition` **synchronously inside the click handler** (preventing browser gesture lockouts caused by preceding `getUserMedia` calls). Interim transcripts update the live listening banner and input box smoothly; finalized turns auto-submit after `1.5s` silence in `Talk` mode and trigger Markdown-stripped `window.speechSynthesis` speech with `mochiMood = 'speaking'`.
- **Flutter (`campus_mobile/lib/features/copilot/`):**
  - Uses `ImagePicker` for camera, photo library (compressed `1280px` Base64 JPEG), and video clips, storing attachments alongside a persistent **Media Library**, **Project Folders**, and **Scheduled Routines** in `SharedPreferences`.

### Stage 2: Security, DTO Validation & Quota Gateway (`campus-api`)
- `main.ts` enforces `express.json({ limit: '6mb' })` alongside global `ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true })`.
- `copilot.dto.ts` validates up to `6` `CopilotAttachmentDto` items, `20` conversation history items, `provider`, `model`, `writingStyle`, `citations`/`includeCitations`, and accepts both `message` (web) and `prompt` (mobile/legacy).
- **Quota Guardian:** Requests routed through the shared `system` engine without a `userApiKey` track per-user daily counts in `CopilotService.quotaCache` (`20/day`). Exceeding quota returns a structured `quotaExceeded: true` guide prompting BYOK (`gemini`, `groq`, `huggingface`, `openai`) or client-side `local` Ollama inference.

### Stage 3: Intent Triage, Conditional RAG & Citation Integrity (`copilot.service.ts`)
- `classifyDomain(userPrompt, hasAttachments)` classifies queries into `GREETING`, `ACADEMICS`, `TIMETABLE`, `EXAMS`, `FREELANCE`, `CODING`, `MULTIMODAL`, or `CAMPUS_GENERAL`.
- **Conditional Prisma Fetches:** On `GREETING` (without attachments), database queries and citations are skipped entirely so casual greetings receive warm, fast replies free of unrelated citation pills. For domain queries, only matching tables (`attendanceRecord`, `timetable`, `assignment`, `exam`, `notice`, `studentTask`, `gig`) are queried via `Promise.allSettled`.
- **Structured `citationDetails`:** Emits clickable source metadata (`id`, `title`, `sourceType`, `summary`, `route`) mapped to frontend workspace routes (`/academics?tab=attendance`, `/freelance`, etc.).
- **Clarity Contract Directives:** Maps `writingStyle` (`balanced`, `concise`, `academic`, `coding`, `tutor`) into concrete formatting requirements (GFM tables, headings, language-tagged code blocks, worked examples) injected into the system prompt.

### Stage 4: Model Catalog & Multi-Provider Cascade
- `GET /api/copilot/models` serves the unified catalog consumed by both Web (`CopilotApp` header dropdown & `AiConfigModal`) and Flutter:
  - **System (`system`):** `auto` cascade (routes multimodal uploads directly to Gemini when `GEMINI_API_KEY` is present).
  - **Google Gemini (`gemini`):** `gemini-2.5-flash`, `gemini-2.5-pro`, `gemini-3.5-flash-lite`, `gemini-3.8-flash`, `gemini-2.0-flash`, `gemini-4-argon` (`inlineData` multimodal parts).
  - **Groq Cloud (`groq`):** `llama-3.3-70b-versatile`, `llama-3.1-8b-instant`, `deepseek-r1-distill-llama-70b` (with automatic Gemini fallback if server key available).
  - **Hugging Face (`huggingface`):** `Qwen/Qwen2.5-7B-Instruct`, `meta-llama/Llama-3.2-3B-Instruct`, `mistralai/Mistral-7B-Instruct-v0.3`.
  - **OpenAI (`openai`):** `gpt-4o-mini`, `gpt-4o` (`image_url` vision parts).
  - **Local Edge (`local`):** Direct browser call to `http://localhost:11434/api/chat` with configurable Ollama model tags (default `llama3.2`).

### Stage 5: Post-Processing, Dynamic Follow-Ups & Presentation
1. **Follow-Up Extraction:** `extractFollowUps()` parses trailing `<<<FOLLOWUPS>>>["...", "...", "..."]` structured suggestions returned by the LLM and strips the marker cleanly from `content`, falling back to topic/attachment/domain-specific follow-up derivation if omitted.
2. **PII Redaction:** Strips any accidental email addresses (`[PROTECTED_EMAIL]`) before responses leave `CopilotService`.
3. **3D Choreography & Answer Tooling:** Matches prompt and reply keywords against the `56+` acts registry (`atlasAnimations.ts` / `atlas_animations.dart`) and renders the reply in `MarkdownRenderer` (Web) / `AtlasMarkdownView` (Flutter) with per-answer **Copy**, **Download (`.md` / `.txt` / Print PDF)**, **Listen**, **Regenerate**, and **Bookmark** actions.

---

## 4. Workspace Organization Features (Client Persistence)

| Feature | Storage Key (Web / Mobile) | Capabilities |
| :--- | :--- | :--- |
| **Folders & Saved Threads** | `northstar_copilot_folders_v1` / `northstar_copilot_threads_v1` | Create project folders, pin/unpin conversations, assign threads to folders, resume or export sessions |
| **Media & Files Library** | `northstar_copilot_media_library_v1` | Revisit attached images, video clips, PDFs, and code files; 1-click *"Ask Atlas"* |
| **Scheduled Prompts** | `northstar_copilot_scheduled_v1` | Define recurring study routines (`Daily`, `Weekdays`, `Weekly`, `Exam Prep`), toggle active state, run on demand |
| **Bookmarks** | `northstar_copilot_bookmarks_v2` | Save curated answers with citations for exam revision |
