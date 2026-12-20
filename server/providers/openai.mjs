/**
 * OpenAI-compatible cloud provider adapter (Technical Spec §8.4).
 *
 * Strictly HTTPS and restricted to an explicit host allowlist so a bad config
 * can never exfiltrate payloads to arbitrary hosts. Always called ONLY through
 * `server/privacy/gateway.mjs`.
 */

import {
  computeCostEstimate,
  estimateTokensFromMessages,
  loadModelCatalog,
} from "./adapter.mjs";

const ALLOWED_CLOUD_HOSTS = new Set([
  "api.openai.com",
  "openrouter.ai",
  "generativelanguage.googleapis.com",
]);

export function validateCloudBaseUrl(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch (err) {
    throw new Error(`Invalid cloud provider base_url '${baseUrl}': ${err.message}`);
  }
  if (url.protocol !== "https:") {
    throw new Error(`Cloud provider requires HTTPS, got '${url.protocol}'`);
  }
  const host = url.hostname.toLowerCase();
  if (!ALLOWED_CLOUD_HOSTS.has(host)) {
    throw new Error(
      `Cloud host '${host}' is not in the allowlist (${Array.from(ALLOWED_CLOUD_HOSTS).join(", ")})`
    );
  }
  return url;
}

export function createOpenAiCloudAdapter({
  id = "openai",
  baseUrl = "https://api.openai.com/v1",
  model = "gpt-4o-mini",
  apiKey = "",
  repoRoot = process.cwd(),
} = {}) {
  return {
    id,
    isLocal: false,
    capabilities() {
      return { tools: true, json: true, vision: true, maxContext: 128_000 };
    },
    async listModels() {
      return loadModelCatalog(repoRoot)
        .filter((m) => m.provider === id)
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
      if (!apiKey) {
        throw new Error(`No API key stored for provider '${id}'. Add one in Settings first.`);
      }
      const base = validateCloudBaseUrl(baseUrl);
      const trimmed = base.toString().replace(/\/+$/, "");
      const endpoint = trimmed.endsWith("/v1") || trimmed.endsWith("/openai")
        ? `${trimmed}/chat/completions`
        : `${trimmed}/v1/chat/completions`;

      let res;
      const timeoutMs = 90_000;
      try {
        res = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: req.model || model,
            messages: req.messages,
            max_tokens: req.maxTokens ?? 512,
            temperature: req.temperature ?? 0.2,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        if (err?.name === "TimeoutError" || err?.name === "AbortError") {
          throw new Error(
            `Cloud provider timed out after ${timeoutMs / 1000}s waiting for '${req.model || model}'. Try again — your preview is still ready.`
          );
        }
        throw err;
      }

      if (!res.ok) {
        const body = (await res.text().catch(() => "")).slice(0, 300);
        if (res.status === 401 || res.status === 403) {
          throw new Error(`Authentication failed (HTTP ${res.status}): ${body}`);
        }
        if (res.status === 429) {
          throw new Error(`Rate limit or quota reached (HTTP 429): ${body}`);
        }
        throw new Error(`Cloud provider error HTTP ${res.status}: ${body}`);
      }

      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content ?? "";
      const tokensIn =
        typeof data?.usage?.prompt_tokens === "number"
          ? data.usage.prompt_tokens
          : estimateTokensFromMessages(req.messages);
      const tokensOut =
        typeof data?.usage?.completion_tokens === "number"
          ? data.usage.completion_tokens
          : Math.floor((content.length + 3) / 4);
      return { content, tokens_in: tokensIn, tokens_out: tokensOut };
    },
    estimateCost(req, usdToInrRatePaise) {
      const tokensIn = estimateTokensFromMessages(req.messages);
      const tokensOutEst = req.maxTokens ?? 256;
      const entry = loadModelCatalog(repoRoot).find(
        (m) => m.provider === id && m.id === req.model
      );
      return computeCostEstimate(
        tokensIn,
        tokensOutEst,
        entry?.inputUsdPer1MTokens ?? 0.15,
        entry?.outputUsdPer1MTokens ?? 0.6,
        usdToInrRatePaise
      );
    },
    classifyKey(key) {
      if (!key) return "unknown";
      return "unknown";
    },
  };
}
