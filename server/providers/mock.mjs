/**
 * Mock cloud provider adapter (Spec §16 item 4 — "fake provider first").
 * Zero network calls, deterministic response, non-zero cost estimate so the
 * full gateway + budget cap + audit log pipeline can be tested freely.
 */

import {
  computeCostEstimate,
  estimateTokensFromMessages,
  loadModelCatalog,
} from "./adapter.mjs";

export function createMockCloudAdapter(repoRoot = process.cwd()) {
  return {
    id: "mock",
    isLocal: false,
    capabilities() {
      return { tools: true, json: true, vision: true, maxContext: 128_000 };
    },
    async listModels() {
      return loadModelCatalog(repoRoot)
        .filter((m) => m.provider === "mock")
        .map((m) => ({
          id: m.id,
          label: m.label,
          maxContext: m.maxContext,
          supportsTools: m.supportsTools,
          supportsJson: m.supportsJson,
          supportsVision: m.supportsVision,
        }));
    },
    async complete(req) {
      const tokensIn = estimateTokensFromMessages(req.messages);
      const lastUser = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
      // Echo any redaction tokens back so end-to-end local re-hydration can be verified.
      const tokensSeen = lastUser.match(/\[(?:PAN|AADHAAR|CARD|ACCT|IFSC|UPI|EMAIL|PHONE)_\d+\]/g) ?? [];
      const tokenNote =
        tokensSeen.length > 0 ? ` Echoed tokens: ${[...new Set(tokensSeen)].join(", ")}.` : "";
      const content = `[mock:${req.model}] Received ${lastUser.length} chars. Gateway round-trip OK.${tokenNote}`;
      const tokensOut = Math.floor((content.length + 3) / 4);
      return { content, tokens_in: tokensIn, tokens_out: tokensOut };
    },
    estimateCost(req, usdToInrRatePaise) {
      const tokensIn = estimateTokensFromMessages(req.messages);
      const tokensOutEst = req.maxTokens ?? 256;
      const model = loadModelCatalog(repoRoot).find(
        (m) => m.provider === "mock" && m.id === req.model
      );
      return computeCostEstimate(
        tokensIn,
        tokensOutEst,
        model?.inputUsdPer1MTokens ?? 2.5,
        model?.outputUsdPer1MTokens ?? 10.0,
        usdToInrRatePaise
      );
    },
    classifyKey(key) {
      if (key.startsWith("mock-paid-")) return "paid";
      if (key.startsWith("mock-free-")) return "free";
      return "unknown";
    },
  };
}
