# Local-First AI Hub

**One local address for privacy-first, bring-your-own-key (BYOK) AI productivity apps** — designed for tech-savvy, privacy-conscious urban users in India.

> **Core promise:** *We never see your data, and the AI provider only sees what you approve.*

Read [AGENTS.md](./AGENTS.md) before modifying anything. It holds the non-negotiable privacy, architecture, and synthetic-fixtures-only rules for both human and AI contributors.

---

## Quick Start (Local Web App Mode)

Requires **Node.js 22+** only (no Rust, no C++ Build Tools, no cloud account).

```powershell
cd hub
npm install
npm run dev
```

Open **`http://127.0.0.1:1420`**. One command launches both the React UI and the local Node API bound strictly to loopback (`127.0.0.1`).

For production / standalone local serving:

```powershell
npm run build
npm start
```

Serves `dist/` and `/api/command` at **`http://127.0.0.1:4317`** with `Host`/`Origin` validation, a per-session `X-Hub-Token` header, and a strict CSP (`default-src 'self'`).

### Connecting Your Local Model (Ollama / LM Studio / `freellmapi`)

1. Open **Settings** in the top-right pill navigation.
2. Enter a Key ID (e.g. `provider:freellmapi`) and paste your key → **Store key** *(only the last 4 characters are ever returned to the UI)*.
3. Set **Local Base URL** (e.g. `http://localhost:3001/v1` or `http://127.0.0.1:11434`). Trailing `/v1` is normalized automatically.
4. Click **Fetch models** → **Test key**. You should get `OK [free]: ... pong`.

---

## All 6 Modules Under One Roof (`modules/`)

Modules are auto-discovered from `modules/*/module.json` and lazy-loaded via `import.meta.glob` (`ui/module-host/ModuleHost.tsx`). Every module declares `network: []` and `crossModuleRead: []`, and stores its own isolated SQLite database under `data/modules/<id>/<db>` (gitignored).

| Module | Local DB | Deterministic Code Features | AI Workflows (via Privacy Gateway) |
| --- | --- | --- | --- |
| **Finance** (`finance`) | `finance.db` | Universal **Upload Statement (CSV / PDF)** (auto-detects HDFC/ICICI savings, credit card CSV/PDF, or generic bank CSV/PDF by content signature), password unlock, balance reconciliation + Review Queue, rules-first categorization, recurring detection, **Spend Tracker** (per-category budgets + manual expense/income), **Portfolio Manager** (CAMS/KFintech/NSDL/CDSL password-capable **CAS PDF reader**, integer-paise holdings, P&L, allocation meter) | Cited **Spending Analyst** & non-advice **Portfolio Analyst** |
| **Home Tutor** (`tutor`) | `tutor.db` | Learner profile (CBSE/ICSE/State, grade, level, teaching method, DPDP nickname note), weighted weekly study-minute allocator (`3×` Needs help / `2×` In progress / `1×` Confident) | **7-day study plan** & **lesson-wise chapter explanations** + **most-viewed YouTube links** (`sp=CAMSAhAB`) per chapter |
| **Health Tracker** (`health`) | `health.db` | Vitals & lab marker log, BMI/averages/reference-range flags (`Below ref` / `Above ref` / `In range`), local **Lab Report PDF import** (password unlock, editable Review checklist) | Non-advice trend summary & doctor-discussion prep |
| **Meal Prep** (`meal-prep`) | `meal-prep.db` | **Remembered default diet** (`default_diet`), pantry-first preferences, daily per-person INR budget target | **7-day Indian meal plan** & grocery list + **Quick Single Recipe** (default: *Evening healthy snack*) + clickable **YouTube recipe reference links** |
| **Trip Planner** (`trip-planner`) | `trip-planner.db` | INR budget split (`25%` Transport / `35%` Stay / `20%` Food / `10%` Activities / `10%` Buffer), toggleable packing checklist | Day-by-day itinerary with honest offline-estimate note |
| **Deal Finder** (`deal-finder`) | `deal-finder.db` | Effective price (`list − card offer − coupon`), discount % vs MRP, budget & lowest-price badges | Trade-off comparison across pasted offers *(honest `network: []`, no web scraping)* |

Each module includes a **1-click synthetic sample** (stored safely under `modules/*/fixtures/` or built-in sample loaders — never real user data).

---

## Privacy, Security & Architecture

### Single Egress Choke Point (7-Stage Privacy Gateway)
Every AI call across all 6 modules flows through `server/privacy/gateway.mjs`:

1. **Assemble** — combines system prompt, local code-computed context, and user message.
2. **Redact** — deterministic Indian PII detection (`packages/redaction/src/redactor.mjs`): `PAN`, `Aadhaar`, Luhn-validated `CARD`, contextual bank `ACCT`, `IFSC`, `UPI`, `EMAIL`, and Indian `PHONE`. **Amounts and dates are kept intact** by default for analysis.
3. **Budget check** — enforces per-module and global monthly INR caps (`80%` soft warning, `100%` hard stop).
4. **Side-by-side Preview** (`ui/preview/GatewayPreviewDialog.tsx`) — compares *What stays local (full)* vs *What the provider sees (redacted)* with redaction counts, **Edit**, **Remove part**, **Use local model instead**, **Cancel**, and **Approve & Send**.
5. **Send** — invokes the selected provider adapter (`120s` local / `90s` cloud timeout, `max_tokens` forwarded). Approvals stay retryable on transient errors and are guarded against double-clicks.
6. **Log** — writes every call (including `₹0.00` local calls) to `audit_log` (with SHA-256 payload hash & optional full payload) and `cost_ledger` (integer `cost_usd_micros` & `cost_inr_paise`).
7. **Re-hydrate** — restores `[PAN_1]`, `[UPI_1]`, etc. back to original values strictly locally.

### Honest Privacy Tier Labels (§7.1)
The UI never displays a vague "Private" badge. Every request shows the actual tier in effect:
- **`Fully offline`** — local loopback endpoint (Ollama / LM Studio / `freellmapi` — *note: if a local proxy forwards externally, keep redaction ON*).
- **`Minimized exposure`** — cloud provider with deterministic PII redaction enabled.
- **`Provider sees your data`** — cloud provider with redaction turned off.

### Providers (`server/providers/`)
- **Local (`local.mjs`)** — OpenAI-compatible loopback endpoints only (strict URL host check for `127.0.0.1`, `localhost`, `::1`), Bearer auth, `/v1/models` discovery, `₹0.00` cost logging.
- **Mock Cloud (`mock.mjs`)** — deterministic fake cloud adapter that echoes redaction tokens for safe end-to-end testing.
- **OpenAI / OpenRouter (`openai.mjs`)** — HTTPS-only adapter restricted to an explicit host allowlist (`api.openai.com`, `openrouter.ai`, `generativelanguage.googleapis.com`).

### Local PDF Extraction (`server/ingest/`)
Pure-JS `pdfjs-dist` (legacy Node build) runs entirely in memory — **no files written to disk, no cloud uploads**:
- `pdfExtract.mjs` — baseline Y-coordinate line reconstruction for tabular statements/reports, inline password unlock (never stored), and scanned-PDF detection.
- `labReportParser.mjs` — Indian diagnostic lab markers with ranges, bounds, and noise filtering.
- `casParser.mjs` — CAMS / KFintech multi-line scheme blocks and NSDL / CDSL single-line ISIN rows.
- `genericStatementParser.mjs` — universal bank CSV/PDF fallback with running-balance direction inference.

### UI & Response Rendering (`ui/shell/`)
Styled with **Option C — Bold Pop-Color Studio** (`ui/shell/theme.css`, adapted from Stitch — 100% offline with system font stacks and inline SVG icons, zero external CDN requests). All AI outputs render through a dependency-free, XSS-safe React Markdown component (`AiResponseCard.tsx`) with callout boxes, Day banners, time-slot chips, tables, citation chips, safe `<br />` breaks, safe `http(s)` / YouTube links (no `javascript:` URLs), **Copy**, and **Collapse**.

---

## Repository Layout

```text
hub/
├── AGENTS.md                  # Non-negotiable principles & coding-agent rules
├── server/                    # Local Web App backend (Node 22 + node:sqlite)
│   ├── app.mjs                # /api/command router, Host/Origin/token checks
│   ├── index.mjs              # Standalone 127.0.0.1:4317 server
│   ├── vitePlugin.mjs         # Mounts backend inside `npm run dev`
│   ├── finance/store.mjs      # Finance DB, reconciliation, budgets, portfolio
│   ├── ingest/                # Local PDF.js extractor + lab, CAS, bank parsers
│   ├── privacy/gateway.mjs    # 7-stage single egress choke point
│   ├── providers/             # adapter, local, mock, openai (allowlisted)
│   ├── cost/index.mjs         # Integer minor-unit cost ledger & caps
│   ├── audit/index.mjs        # SHA-256 audit log & payload inspection
│   ├── storage/               # hub.db + isolated per-module DBs (module_kv)
│   ├── vault/index.mjs        # AES-256-GCM local vault (last-4 display only)
│   └── modules/loader.mjs     # Manifest validator (`network: []` enforced)
├── ui/                        # React + TypeScript shell (Option C theme)
│   ├── shell/                 # HubShell, theme.css, api.ts, AiResponseCard, markdown
│   ├── module-host/           # Auto-discovery loader (`import.meta.glob`)
│   ├── preview/               # Side-by-side redaction GatewayPreviewDialog
│   ├── audit-log/             # AuditLogScreen (filters, payload inspect, delete all)
│   ├── costs/                 # CostsScreen (en-IN INR, caps, exchange rate)
│   └── settings/              # SettingsScreen (vault, Fetch models, gateway test)
├── modules/                   # Plug-in modules (each isolated with its own DB & tests)
│   ├── finance/               # migrations/, skills/, fixtures/, tests/, ui/
│   ├── tutor/
│   ├── health/
│   ├── meal-prep/
│   ├── trip-planner/
│   └── deal-finder/
├── packages/
│   ├── contract/              # manifest.schema.json, Zod mirror, data/models.json, free-tier-notices.json
│   └── redaction/             # Deterministic Indian PII detectors & tokenizer
├── scripts/
│   ├── egress-grep.mjs        # CI guard: blocks network imports outside providers/privacy/api.ts
│   └── fixtures-check.mjs     # CI guard: rejects oversized, `.real.`, or PII-matching fixtures
└── src-tauri/                 # Parked Tauri v2 + Rust + SQLCipher + keyring scaffold (for later packaging)
```

---

## Checks & Tests

```powershell
npm run typecheck       # TypeScript strict check
npm run lint            # ESLint 9 flat config
npm run egress-test     # Static guard: no stray fetch/network calls
npm run fixtures-check  # Blocks oversized or real-PII fixture files
npm test                # Vitest (52 tests across 15 suites)
npm run build           # Production Vite build (dist/)
```

---

## Honest Limits & Deferred Items

- **Local Web App mode encryption:** Uses built-in `node:sqlite` (unencrypted on disk) and an AES-256-GCM vault whose key file sits beside it (`data/.vault.key`, gitignored). The UI labels this honestly. Native OS keychain (`keyring` / DPAPI) and SQLCipher encryption are planned for the desktop packaging phase (`src-tauri/` is kept parked for that, or Electron can wrap the same Node/React code without Rust).
- **Scanned PDFs:** Image-only PDFs without selectable text are detected and reported honestly; OCR (Tesseract) is not bundled yet.
- **No advice:** Finance Portfolio, Health Tracker, and Meal Prep analyze and explain only — they never give investment, tax, medical, or prescription advice.
- **No live web scraping:** Deal Finder compares pasted/entered listings only; Trip Planner does not fetch live ticket/hotel prices.
- **YouTube references:** Meal Prep and Home Tutor use real YouTube search URLs (with `sp=CAMSAhAB` view-count sorting in Tutor) so links always work without hallucinated `watch?v=` IDs or API egress.
- **Pre-launch legal items (if commercializing):** Review DPDP privacy notice (and kids'-data handling before public launch of Home Tutor), GST/UPI payment setup, and Windows code signing.
