#!/usr/bin/env node
/**
 * Egress-grep test (Technical Spec §7.3, §12, §16 item 5).
 *
 * Enforces, at the source level, that no network client is imported or
 * used anywhere in this repository EXCEPT inside `src-tauri/src/providers/`
 * and `src-tauri/src/privacy/` (Rust), or `ui/preview/` reading provider
 * responses (never initiating requests from the UI — the UI always goes
 * through Tauri IPC to the Rust core).
 *
 * This is meant to be run in CI on every change, and to fail loudly the
 * moment a feature branch (human- or agent-written) adds a stray network
 * call outside the one allowed choke point. Build this BEFORE building
 * features that could violate it — see AGENTS.md.
 *
 * NOTE: this is a static source-level check, not the full runtime egress
 * test described in section 12 (which uses a network recorder against a
 * running build). That runtime test is added once the gateway and a real
 * provider adapter exist (M1) — this script is the cheap, fast, CI-every-
 * commit complement to it.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = process.cwd();

// Directories/files where network client usage IS allowed:
//   - Rust core: src-tauri/src/providers, src-tauri/src/privacy
//   - Local Web App backend: server/providers, server/privacy
//   - UI IPC bridge (same-origin /api/command only): ui/shell/api.ts
const ALLOWED_NETWORK_DIRS = [
  "src-tauri/src/providers",
  "src-tauri/src/privacy",
  "server/providers",
  "server/privacy",
];
const ALLOWED_NETWORK_FILES = new Set(["ui/shell/api.ts"]);

// Directories to skip entirely (build output, deps, etc).
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "target",
  "data",
  ".git",
  ".github",
  "fixtures",
  "scripts",
]);

// Patterns that indicate a network client is being constructed/used.
const NETWORK_PATTERNS = [
  /\breqwest::/, // Rust
  /\bfetch\s*\(/, // JS/TS fetch()
  /\bnew\s+XMLHttpRequest\b/,
  /\baxios\b/,
  /\bhttp::Client\b/,
  /\btauri_plugin_http\b/,
];

/** @type {string[]} */
const violations = [];

function isAllowedPath(relPath) {
  return (
    ALLOWED_NETWORK_FILES.has(relPath) ||
    ALLOWED_NETWORK_DIRS.some((allowed) => relPath.startsWith(allowed))
  );
}

function shouldScan(filePath) {
  return /\.(rs|ts|tsx|js|jsx|mjs)$/.test(filePath);
}

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      walk(full);
    } else if (shouldScan(full)) {
      scanFile(full);
    }
  }
}

function scanFile(filePath) {
  const relPath = relative(REPO_ROOT, filePath).replace(/\\/g, "/");
  if (isAllowedPath(relPath)) return;

  const content = readFileSync(filePath, "utf-8");
  for (const pattern of NETWORK_PATTERNS) {
    if (pattern.test(content)) {
      violations.push(`${relPath}: matches ${pattern}`);
    }
  }
}

walk(REPO_ROOT);

if (violations.length > 0) {
  console.error("EGRESS TEST FAILED — network client usage found outside providers/privacy:");
  for (const v of violations) console.error(`  - ${v}`);
  console.error(
    "\nIf this is a legitimate new egress point, it must live inside " +
      ALLOWED_NETWORK_DIRS.join(" or ") +
      ", and MUST go through the privacy gateway pipeline (assemble, redact, " +
      "budget check, preview, send, log, re-hydrate). See Technical Spec §7.3."
  );
  process.exit(1);
} else {
  console.log("Egress test passed: no network client usage found outside providers/ and privacy/.");
}
