/**
 * Shared provider contract helpers for Local Web App mode (Spec §7.1, §8.4).
 * Reads pricing/limits from `packages/contract/data/models.json`.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** Exact UI labels mandated by Spec §7.1 — never a generic "private" badge. */
export const PRIVACY_TIER_LABELS = {
  local: "Fully offline",
  cloud_redacted: "Minimized exposure",
  cloud_full: "Provider sees your data",
};

export function privacyTierLabel(tier) {
  return PRIVACY_TIER_LABELS[tier] ?? PRIVACY_TIER_LABELS.cloud_full;
}

export function estimateTokensFromMessages(messages) {
  let chars = 0;
  for (const m of messages) {
    chars += (m.content ?? "").length + 4;
  }
  return Math.floor((chars + 3) / 4);
}

export function loadModelCatalog(repoRoot = process.cwd()) {
  const path = resolve(repoRoot, "packages/contract/data/models.json");
  try {
    return JSON.parse(readFileSync(path, "utf-8")).models ?? [];
  } catch {
    return [];
  }
}

export function loadFreeTierNotices(repoRoot = process.cwd()) {
  const path = resolve(repoRoot, "packages/contract/data/free-tier-notices.json");
  try {
    return JSON.parse(readFileSync(path, "utf-8"));
  } catch {
    return { defaultNotice: null, providers: {} };
  }
}

/**
 * Computes integer minor-unit cost estimates (`cost_usd_micros`, `cost_inr_paise`).
 */
export function computeCostEstimate(
  tokensIn,
  tokensOut,
  inputUsdPer1M,
  outputUsdPer1M,
  usdToInrRatePaise
) {
  const inMicros = Math.round(tokensIn * inputUsdPer1M);
  const outMicros = Math.round(tokensOut * outputUsdPer1M);
  const costUsdMicros = inMicros + outMicros;
  const numerator = BigInt(costUsdMicros) * BigInt(usdToInrRatePaise);
  const costInrPaise =
    numerator === 0n ? 0 : Number((numerator + 999_999n) / 1_000_000n);
  return {
    tokens_in: tokensIn,
    tokens_out_estimate: tokensOut,
    cost_usd_micros: costUsdMicros,
    cost_inr_paise: costInrPaise,
  };
}
