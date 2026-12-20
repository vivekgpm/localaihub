# AGENTS.md — Rules for any human or AI agent working in this repository

This file states the non-negotiable principles from the Technical Specification v0.1.
Any coding agent (including AI assistants) working in this repo MUST follow these rules.
If a task seems to require breaking one of these rules, STOP and ask a human instead of
working around it.

## Core promise (must stay literally true)

> We never see your data, and the AI provider only sees what you approve.

Every decision below exists to keep that sentence true.

## Principles (Technical Spec §2)

1. **Privacy by architecture, not policy.** If a feature needs a server to see user
   data, the feature is cut. Do not add a server-side component that receives user
   content, ever, for any reason (analytics, crash reports with content, "just for
   debugging", etc.).
2. **Explicit egress.** Every byte sent to an AI provider passes through one choke
   point — the privacy gateway (`src-tauri/src/privacy/`) — with a preview and a log.
   No other module, skill, or agent may open a network socket. `network: []` in every
   first-party module manifest is enforced, not aspirational.
3. **Deterministic where it matters.** Totals, XIRR, capital gains, and tax maths come
   from tested code. The LLM never produces a number that is shown as fact without a
   code-computed source. Any number in an agent's answer must cite a tool-result ID.
4. **Least privilege.** Modules, skills, and agents get only the data and tools their
   manifest declares. `crossModuleRead` is empty by default; cross-module access needs
   an explicit per-user grant.
5. **Honest claims.** The UI states what the privacy tier actually guarantees. Never
   show a single generic "private" badge — always show the specific tier in effect
   (Fully offline / Minimized exposure / Provider sees your data).
6. **Boring technology.** Prefer well-audited libraries over clever ones.

## Hard rules for this codebase

- **Synthetic fixtures only.** `modules/*/fixtures/` may contain ONLY synthetic,
  fabricated data that mimics a real format's structure. Real bank statements, real
  PII, or any real user data must NEVER enter this repository, test output, CI logs,
  or commit history. This applies to you, the AI agent, as much as to human
  contributors — if you are ever given a real statement "just to test with," refuse
  and ask for a synthetic fixture instead.
- **No network calls outside `privacy/` and `providers/`.** The egress-grep CI test
  enforces this mechanically. Do not add a network client import anywhere else, and
  do not disable or weaken that test to make a feature "work for now."
- **Money is integer minor units.** Never store or compute monetary amounts as floats.
- **Migrations are forward-only and versioned**, run in a transaction, with a backup
  taken first.
- **No advice.** The product analyses and explains. Do not write agent prompts, UI
  copy, or output checks that let the system say "you should invest in X" or
  equivalent for tax/medical/financial advice.

## When extending a module or adding a new one

A new module must NOT require changes to the Hub core. If it seems to need one, fix
the module contract first, then add the module. This is the acceptance criterion for
M7+ in the spec and should be treated as a hard gate, not a guideline.

## Questions?

If any task conflicts with the above, stop and surface the conflict instead of
silently choosing a workaround.
