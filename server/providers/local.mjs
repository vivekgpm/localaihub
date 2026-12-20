/**
 * Local provider adapter: Ollama, LM Studio, and custom `freellmapi`
 * OpenAI-compatible endpoints on loopback only (Spec §4, §8.4).
 */

import { estimateTokensFromMessages } from "./adapter.mjs";

export function validateLoopbackUrl(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch (err) {
    throw new Error(`Invalid local provider base_url '${baseUrl}': ${err.message}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`Unsupported protocol '${url.protocol}' in local provider URL`);
  }
  const host = url.hostname.toLowerCase();
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  if (!isLoopback) {
    throw new Error(`Local provider refuses non-loopback host: ${url.hostname}`);
  }
  return url;
}

/**
 * Joins a validated loopback base URL with an OpenAI-compatible path without
 * duplicating `/v1` when the user supplies `http://localhost:3001/v1`.
 */
export function buildOpenAiUrl(baseUrl, suffix) {
  const base = validateLoopbackUrl(baseUrl);
  const trimmed = base.toString().replace(/\/+$/, "");
  const cleanSuffix = suffix.replace(/^\/+/, "");
  if (trimmed.endsWith("/v1")) {
    return `${trimmed}/${cleanSuffix}`;
  }
  return `${trimmed}/v1/${cleanSuffix}`;
}

export function createLocalAdapter({ baseUrl = "http://127.0.0.1:11434", model = "llama3", apiKey = null } = {}) {
  return {
    id: "local",
    isLocal: true,
    capabilities() {
      return { tools: false, json: true, vision: false, maxContext: 8192 };
    },
    async listModels() {
      const endpoint = buildOpenAiUrl(baseUrl, "models");
      const headers = {};
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
      const res = await fetch(endpoint, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        const body = (await res.text().catch(() => "")).slice(0, 300);
        throw new Error(`HTTP ${res.status} from ${endpoint}${body ? `: ${body}` : ""}`);
      }
      const data = await res.json();
      const rows = Array.isArray(data?.data) ? data.data : [];
      return rows.map((m) => ({
        id: String(m.id ?? ""),
        label: String(m.id ?? ""),
        maxContext: 8192,
        supportsTools: false,
        supportsJson: true,
        supportsVision: false,
      }));
    },
    async complete(req) {
      const endpoint = buildOpenAiUrl(baseUrl, "chat/completions");
      const headers = { "Content-Type": "application/json" };
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
      let res;
      const timeoutMs = 120_000;
      const chosenModel = req.model || model;
      try {
        res = await fetch(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: chosenModel,
            messages: req.messages,
            ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
            stream: false,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        if (err?.name === "TimeoutError" || err?.name === "AbortError") {
          throw new Error(
            `Local provider timed out after ${timeoutMs / 1000}s waiting for '${chosenModel}' at ${endpoint}. Try a faster model, shorter prompt, or retry — your preview is still ready.`
          );
        }
        throw err;
      }
      if (!res.ok) {
        const body = (await res.text().catch(() => "")).slice(0, 300);
        throw new Error(`HTTP ${res.status} from ${endpoint}${body ? `: ${body}` : ""}`);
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
    estimateCost(req) {
      return {
        tokens_in: estimateTokensFromMessages(req.messages),
        tokens_out_estimate: req.maxTokens ?? 256,
        cost_usd_micros: 0,
        cost_inr_paise: 0,
      };
    },
    classifyKey() {
      return "free";
    },
  };
}
