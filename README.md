# Local-First AI Hub

**Six personal AI productivity apps under one roof — running locally on your computer, with your own AI key.**

Built for privacy-conscious urban users in India. Your statements, lab reports, notes, and plans stay on your own machine, and every AI request shows you **exactly what is being sent** before it leaves.

> **Core promise:** *We never see your data, and the AI provider only sees what you approve.*

---

## What You Need

Only **two** things:

1. **Node.js 22 or newer** — download the LTS installer from [nodejs.org](https://nodejs.org/).
   - Check your version in a terminal: `node -v` (should print `v22.x.x` or higher).
2. **Git** (only if cloning from GitHub) — from [git-scm.com](https://git-scm.com/).

You do **not** need Rust, Python, Docker, C++ Build Tools, or a separate database. Everything runs in Node.js with zero extra installers.

---

## Quick Start (3 Steps)

Open a terminal (PowerShell on Windows, or Terminal on macOS/Linux) and run:

```bash
# 1. Clone this repository and enter the hub folder
git clone <repo-url>
cd "AI HUB/hub"

# 2. Install packages (only needed once)
npm install

# 3. Start the app
npm run dev
```

*(Replace `<repo-url>` with this repo's Git URL. If you downloaded a ZIP instead of cloning, just unzip it and `cd` into the `hub` folder.)*

Now open your browser and go to:

**`http://127.0.0.1:1420`**

That single command starts both the UI and the local backend on your computer. Keep the terminal window open while using the app, and press `Ctrl + C` when you want to stop it.

---

## Connect an AI Model (Optional to Start)

You can click around and try every app right away using the built-in **1-click sample data**. When you are ready to run AI requests, open **Settings** (top-right menu):

### Option A — Free Local Model (Recommended)
Works with **Ollama**, **LM Studio**, or **`freellmapi`** running on your own computer:

1. In **Settings**, enter a Key ID (for example `provider:freellmapi` or `provider:local`).
2. Paste your API key (for Ollama with no key, any placeholder works) and click **Store key**.
   - *Only the last 4 characters are ever shown again.*
3. Enter your **Local Base URL**:
   - `freellmapi`: `http://localhost:3001/v1`
   - Ollama: `http://127.0.0.1:11434`
   - LM Studio: `http://127.0.0.1:1234/v1`
   *(Trailing `/v1` is handled automatically.)*
4. Click **Fetch models** → pick a model → click **Test key**.
   - You should see: `OK [free]: ... pong`.

### Option B — Cloud Provider (OpenAI / OpenRouter / Gemini OpenAI-compat)
1. Store your provider API key in **Settings** (`provider:openai`, `provider:openrouter`, etc.).
2. Leave redaction **ON** — the gateway automatically masks sensitive Indian IDs (PAN, Aadhaar, card/account numbers, IFSC, UPI, email, phone) before showing you the Preview.

### Option C — No Key Yet? Use Mock Cloud
Pick the **Mock Cloud** provider inside any module to safely test the full Preview → Redact → Send → Re-hydrate flow with zero cost and zero network calls.

---

## What's Inside

Every app has its own isolated local database inside `hub/data/` and includes **1-click sample data** so you can explore without uploading anything real.

| App | What It Does |
| --- | --- |
| **Finance** | Upload bank/credit-card CSV or PDF statements (with balance checks & review queue), track monthly budgets & expenses, read password-protected **CAS PDF** investment statements, and ask the **Spending Analyst** / **Portfolio Analyst**. |
| **Home Tutor** | Save learner grade/board/style (nickname only), auto-split weekly study minutes, generate 7-day study plans, get **lesson-wise explanations**, and open **most-viewed YouTube links** per chapter. |
| **Health Tracker** | Log vitals & lab markers, import **Lab Report PDFs** locally (password supported, editable review list), spot out-of-range flags, and prepare non-advice questions for your doctor. |
| **Meal Prep** | Saves your **default diet** once, builds 7-day Indian meal plans + grocery lists within your INR budget, has a **Quick Single Recipe** mode (e.g. healthy evening snack), and links to YouTube recipes. |
| **Trip Planner** | Splits your INR budget automatically (Transport / Stay / Food / Activities / Buffer), tracks a packing checklist, and builds day-by-day itineraries. |
| **Deal Finder** | Calculates real effective price (`list − card offer − coupon`), highlights the lowest offer and budget fit, and compares trade-offs across offers you paste in. |
| **Eval & Learning** | Built-in safety & quality scorecard (`23` checks), `👍 / 👎` feedback review, and a human-approved **lessons queue** that improves future prompts only after you click **Approve**. |

Plus three core hub screens in the top navigation: **Audit Log** (history of every AI call), **Costs** (monthly INR spend caps & tracking), and **Settings** (API key vault & model setup).

---

## How Your Privacy Stays Protected

Every single AI call passes through one **Privacy Gateway** before leaving your computer:

1. **Redacts sensitive Indian details** — `PAN`, `Aadhaar`, card numbers (Luhn-checked), bank account numbers, `IFSC`, `UPI IDs`, emails, and Indian phone numbers are replaced with placeholders like `[PAN_1]` and `[UPI_1]`. Amounts and dates stay intact so math still works.
2. **Shows a side-by-side Preview** — you compare *what stays local* vs *what the provider sees*. You can edit the text, remove parts, switch to a local model, or cancel.
3. **Runs output safety checks** — catches accidental medical/financial advice, unsafe HTML, stray `<br>` tags, hallucinated YouTube IDs, uncited numbers, or leaked PII.
4. **Logs everything locally** — every call (even `₹0.00` local ones) is recorded in the **Audit Log** and **Costs** screen. Placeholders are swapped back to real values strictly on your computer after the reply returns.

Every request shows an honest privacy badge (never a vague "Private" label):
- **`Fully offline`** — goes to a local endpoint on your computer (`127.0.0.1` / `localhost`).
- **`Minimized exposure`** — goes to a cloud provider with PII redaction turned ON.
- **`Provider sees your data`** — goes to a cloud provider with PII redaction turned OFF.

---

## Running in Production Mode (Standalone)

If you want to run a built copy without the Vite dev server:

```bash
npm run build
npm start
```

Open **`http://127.0.0.1:4317`**. It serves the app strictly on loopback (`127.0.0.1`) with local security checks (`Host`/`Origin` validation, session token, and strict CSP).

---

## Useful Commands

Run these inside the `hub` folder:

```bash
npm run dev             # Start app + local backend (http://127.0.0.1:1420)
npm run build           # Build production version into dist/
npm start               # Serve built app locally (http://127.0.0.1:4317)
npm run eval            # Run automated safety & quality checks (23/23)
npm test                # Run test suite (55 tests across 16 suites)
npm run typecheck       # Check TypeScript types
npm run lint            # Check code style (ESLint)
npm run egress-test     # Verify no stray network calls exist in app code
npm run fixtures-check  # Verify sample files contain no real personal data
```

---

## Troubleshooting

- **`node -v` is below 22 (or `node:sqlite` error):** Install **Node.js 22 LTS** or newer from [nodejs.org](https://nodejs.org/), close and reopen your terminal, and run `npm run dev` again.
- **Port `1420` (or `4317`) already in use:** Stop any previous `npm run dev` / `npm start` terminal window and retry.
- **Local model returns `HTTP 404`:** Make sure your local server (`freellmapi`, Ollama, or LM Studio) is running, double-check the Base URL in **Settings**, and click **Fetch models** before **Test key**.
- **`The operation was aborted due to timeout`:** Local models can be slow on large prompts. Retry once the model finishes loading; local requests already allow up to `120s` (`90s` for cloud).
- **PDF says it looks scanned / no text found:** Image-only scanned PDFs aren't OCR-supported yet. Use a text-selectable PDF or CSV export from your bank/lab.
- **Want to reset your local data?** Stop the app and delete the `hub/data/` folder (gitignored). The app will recreate fresh databases on next launch.

---

## Folder Map

```text
hub/
├── AGENTS.md           # Rules for contributors & AI coding agents
├── modules/            # The 6 apps (finance, tutor, health, meal-prep, trip-planner, deal-finder)
├── server/             # Local backend: privacy gateway, PDF parsers, vault, eval & learning loop
├── ui/                 # React screens, theme, preview dialog, Eval & Learning UI
├── packages/           # Shared schemas & Indian PII redaction engine
├── scripts/            # Safety checks (egress-grep, fixtures-check, eval)
├── data/               # Your local databases & encrypted key vault (created at runtime, gitignored)
└── src-tauri/          # Parked desktop packaging scaffold (Tauri v2 + Rust) for later
```

---

## Honest Limits (What This Does *Not* Do Yet)

- **Local Web App storage:** In web mode, local SQLite databases in `data/` are unencrypted on disk, and the API key vault key sits beside them (`data/.vault.key`, gitignored). Full OS keychain + SQLCipher encryption are planned for the future desktop app build.
- **No OCR yet:** Scanned image-only PDFs are detected and reported honestly; OCR (Tesseract) is not bundled yet.
- **No live web scraping:** Deal Finder compares offers you paste in; Trip Planner uses offline estimates rather than live ticket/hotel prices.
- **No professional advice:** Finance, Health, and Meal Prep explain and organize your data only — they never give investment, tax, medical, or prescription advice.
- **YouTube links:** Home Tutor and Meal Prep link to real YouTube search URLs so links always work without hallucinated video IDs or extra API calls.
- **Not a finished commercial product:** Before charging users, legal items like a DPDP privacy notice (especially for Home Tutor), GST/UPI setup, and code signing still need to be completed.

---

## For Developers & Contributors

Please read [AGENTS.md](./AGENTS.md) before changing code. It lists the non-negotiable rules:
- Use **synthetic sample data only** (never commit real statements or PII).
- Route **all network calls** through `server/privacy/` and `server/providers/` only.
- Store money as **integer minor units (paise)** — never floats.
- Keep all **UI assets 100% offline** (no external CDN fonts, scripts, or icons).
- Keep the **self-learning loop user-approved** (pending lessons never auto-inject).
