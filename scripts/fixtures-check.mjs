#!/usr/bin/env node
/**
 * Fixtures check (Technical Spec §12, §13).
 *
 * Guards `modules/<id>/fixtures/` against:
 *   - Oversized files (real statement dumps tend to be large PDFs/CSVs)
 *   - Files marked `.real.`
 *   - Common structured PII patterns (PAN, Aadhaar, Luhn-valid card numbers)
 *     in text-based fixtures.
 *
 * Synthetic fixtures should use clearly fabricated data (e.g. `AAAAA0000A`
 * style placeholders or non-matching patterns). See AGENTS.md.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const REPO_ROOT = process.cwd();
const MODULES_DIR = join(REPO_ROOT, "modules");
const MAX_FIXTURE_BYTES = 512 * 1024; // 512 KB per synthetic fixture file

const TEXT_EXT = /\.(txt|csv|tsv|json|md|xml|html|sql|ya?ml)$/i;
const PAN_REGEX = /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g;
const AADHAAR_REGEX = /\b[2-9][0-9]{3}\s?[0-9]{4}\s?[0-9]{4}\b/g;

function luhnCheck(digits) {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return digits.length >= 13 && digits.length <= 19 && sum % 10 === 0;
}

const violations = [];

function isClearlySyntheticPan(pan) {
  return pan === "ABCDE1234F" || pan === "AAAAA0000A";
}

function scanFixturesDir(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      scanFixturesDir(full);
      continue;
    }

    const rel = relative(REPO_ROOT, full).replace(/\\/g, "/");
    if (/\.real\./i.test(entry)) {
      violations.push(`${rel}: forbidden '.real.' fixture file`);
    }
    if (stat.size > MAX_FIXTURE_BYTES) {
      violations.push(`${rel}: exceeds ${MAX_FIXTURE_BYTES} bytes (${stat.size} bytes)`);
    }
    if (!TEXT_EXT.test(entry) || entry.toLowerCase() === "readme.md") {
      continue;
    }

    const content = readFileSync(full, "utf-8");
    const pans = content.match(PAN_REGEX) ?? [];
    for (const pan of pans) {
      if (!isClearlySyntheticPan(pan)) {
        violations.push(`${rel}: matches PAN pattern (${pan.slice(0, 2)}******${pan.slice(-1)})`);
      }
    }

    const aadhaars = content.match(AADHAAR_REGEX) ?? [];
    for (const raw of aadhaars) {
      const compact = raw.replace(/\s+/g, "");
      if (compact !== "234567890123") {
        violations.push(`${rel}: matches Aadhaar-like 12-digit pattern`);
      }
    }

    const cardCandidates = content.match(/\b(?:\d[ -]?){13,19}\b/g) ?? [];
    for (const raw of cardCandidates) {
      const digits = raw.replace(/\D/g, "");
      if (digits.length >= 13 && digits.length <= 19 && luhnCheck(digits)) {
        if (!digits.startsWith("41111111") && !digits.startsWith("42424242")) {
          violations.push(`${rel}: matches Luhn-valid card number pattern`);
        }
      }
    }
  }
}

if (existsSync(MODULES_DIR)) {
  for (const mod of readdirSync(MODULES_DIR)) {
    const fixDir = join(MODULES_DIR, mod, "fixtures");
    if (existsSync(fixDir) && statSync(fixDir).isDirectory()) {
      scanFixturesDir(fixDir);
    }
  }
}

if (violations.length > 0) {
  console.error("FIXTURES CHECK FAILED:");
  for (const v of violations) console.error(`  - ${v}`);
  console.error("\nOnly small, synthetic fixtures are allowed in modules/*/fixtures/. See AGENTS.md.");
  process.exit(1);
} else {
  console.log("Fixtures check passed: no oversized or PII-matching fixture files found.");
}
