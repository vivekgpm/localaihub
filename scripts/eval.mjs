#!/usr/bin/env node
/**
 * Automated local evaluation CLI (`npm run eval`).
 * Exits non-zero if any deterministic quality, redaction, math, or safeguard
 * gate fails — wired directly into CI (.github/workflows/ci.yml).
 */

import { runAllEvals } from "../server/eval/runner.mjs";

const report = runAllEvals(process.cwd());

console.log("=== Local-First AI Hub — Automated Eval Report ===");
for (const [category, stats] of Object.entries(report.byCategory)) {
  const icon = stats.passed === stats.total ? "PASS" : "FAIL";
  console.log(`  [${icon}] ${category}: ${stats.passed}/${stats.total}`);
}
console.log(
  `\nOverall: ${report.passed}/${report.totalCases} passed (${report.scorePct}%)`
);

if (report.failed > 0) {
  console.error("\nFailed cases:");
  for (const c of report.cases.filter((x) => !x.passed)) {
    console.error(`  - [${c.category}] ${c.name}: ${c.error}`);
  }
  process.exit(1);
}
