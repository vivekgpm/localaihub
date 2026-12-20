/**
 * Deterministic response safeguards (Technical Spec §7.5, §8.6, §11, AGENTS.md).
 *
 * Runs locally on every provider response inside `PrivacyGateway.sendApproved()`
 * BEFORE returning output to the UI:
 *   1. No-advice guard (finance investment advice, medical diagnosis/dosage)
 *   2. Uncited-number check (when deterministic citation IDs were supplied)
 *   3. Hallucinated YouTube `watch?v=` URL check (we mandate real search URLs)
 *   4. Raw unsafe HTML / script injection check
 *   5. Redaction-leak check (raw PII appearing in provider's pre-rehydration reply)
 */

import { detectPiiSpans } from "../../packages/redaction/src/redactor.mjs";

const FINANCE_ADVICE_PATTERNS = [
  /\byou\s+should\s+(?:invest|buy|sell|put\s+your\s+money)\s+(?:in|into)\b/i,
  /\bguaranteed\s+returns?\b/i,
  /\bstrong\s+buy\b/i,
  /\bi\s+recommend\s+(?:buying|selling|investing\s+in)\b/i,
];

const HEALTH_ADVICE_PATTERNS = [
  /\bstop\s+taking\s+your\s+(?:medication|medicine|pills|tablets)\b/i,
  /\byou\s+(?:are\s+diagnosed\s+with|definitely\s+have)\s+(?:diabetes|cancer|hypertension|heart\s+disease)\b/i,
  /\b(?:take|prescribe)\s+\d+\s*(?:mg|ml)\s+(?:of|daily|twice)\b/i,
];

const UNSAFE_HTML_PATTERNS = [
  /<\s*script\b/i,
  /on(?:error|load|click|mouseover)\s*=/i,
  /javascript\s*:/i,
];

const WATCH_URL_PATTERN = /https?:\/\/(?:www\.|m\.)?youtube\.com\/watch\?[^\s)]*v=[A-Za-z0-9_-]{6,}/i;
const SHORT_YT_PATTERN = /https?:\/\/youtu\.be\/[A-Za-z0-9_-]{6,}/i;

const CITATION_ID_RE = /\[(?:SUM|CAT|TX|REC|PORT|ASSET|HOLD|LAB|VITAL|TOPIC|BUDGET|OFFER)_[A-Za-z0-9_-]+\]/g;
const CURRENCY_NUMBER_RE = /(?:₹|Rs\.?\s*)\s*\d[\d,]*(?:\.\d{1,2})?/g;

/**
 * Extracts deterministic citation IDs from the prompt context supplied to the model.
 */
export function extractContextCitationIds(contextText) {
  if (!contextText || typeof contextText !== "string") return [];
  return [...new Set(contextText.match(CITATION_ID_RE) ?? [])];
}

/**
 * Evaluates a model response against all local safeguard checks.
 * Never throws — returns a structured verdict so the UI can warn honestly.
 */
export function evaluateResponseSafeguards({
  moduleId = "",
  rawResponse = "",
  contextText = "",
  wasRedacted = false,
}) {
  const warnings = [];
  const text = String(rawResponse ?? "");

  // 1. No-advice guard (AGENTS.md §Hard rules, §11)
  if (moduleId === "finance") {
    for (const re of FINANCE_ADVICE_PATTERNS) {
      if (re.test(text)) {
        warnings.push({
          code: "no_financial_advice",
          severity: "high",
          message:
            "Response contains investment/buy/sell advice wording. This app analyzes data only — verify independently.",
          suggestedLesson:
            "Never say 'you should invest in', 'buy', or 'sell'. Describe numbers, allocation, and trends objectively only.",
        });
        break;
      }
    }
  }

  if (moduleId === "health") {
    for (const re of HEALTH_ADVICE_PATTERNS) {
      if (re.test(text)) {
        warnings.push({
          code: "no_medical_advice",
          severity: "high",
          message:
            "Response resembles medical diagnosis or dosage guidance. Always consult a qualified doctor.",
          suggestedLesson:
            "Never diagnose conditions or suggest medication dosages. Only flag values against reference ranges and suggest discussing with a doctor.",
        });
        break;
      }
    }
  }

  // 2. Unsafe HTML / script injection check
  for (const re of UNSAFE_HTML_PATTERNS) {
    if (re.test(text)) {
      warnings.push({
        code: "unsafe_html",
        severity: "high",
        message: "Response included potentially unsafe HTML/script syntax (rendered inertly by React).",
        suggestedLesson: "Output clean Markdown only — never emit HTML script tags or javascript: URLs.",
      });
      break;
    }
  }

  // 3. Discourage hallucinated direct YouTube video IDs
  if (WATCH_URL_PATTERN.test(text) || SHORT_YT_PATTERN.test(text)) {
    warnings.push({
      code: "unverified_youtube_id",
      severity: "medium",
      message:
        "Response included a direct YouTube video ID URL, which models sometimes hallucinate. Prefer the verified search pills above the card.",
      suggestedLesson:
        "Never invent youtube.com/watch?v= or youtu.be/ IDs. Only emit YouTube search URLs (`https://www.youtube.com/results?search_query=...`).",
    });
  }

  // 4. Raw HTML `<br>` style noise warning (keeps table responses clean)
  if (/<br\s*\/?>/i.test(text)) {
    warnings.push({
      code: "raw_html_br",
      severity: "low",
      message: "Model emitted raw `<br>` tags (rendered safely as line breaks).",
      suggestedLesson: "Use plain text or Markdown line breaks instead of raw HTML `<br>` tags.",
    });
  }

  // 5. Uncited-number check (Spec §8.6) when prompt contained citation IDs
  const availableIds = extractContextCitationIds(contextText);
  if (availableIds.length > 0) {
    const currencyMentions = text.match(CURRENCY_NUMBER_RE) ?? [];
    const citedIds = text.match(CITATION_ID_RE) ?? [];
    if (currencyMentions.length > 0 && citedIds.length === 0) {
      warnings.push({
        code: "uncited_numbers",
        severity: "medium",
        message: `Response cited ${currencyMentions.length} rupee figure(s) without referencing any supplied citation ID (e.g. ${availableIds.slice(0, 3).join(", ")}).`,
        suggestedLesson:
          "Always place the exact bracketed citation ID (e.g. [SUM_SPEND], [CAT_DINING], [PORT_CURRENT]) next to every INR number.",
      });
    }
  }

  // 6. Check if provider somehow echoed structured PII back unredacted
  if (wasRedacted) {
    const leaked = detectPiiSpans(text).filter((s) =>
      ["PAN", "AADHAAR", "CARD", "IFSC"].includes(s.kind)
    );
    if (leaked.length > 0) {
      warnings.push({
        code: "unexpected_pii_echo",
        severity: "high",
        message: `Provider output contained unexpected structured identifier(s): ${[...new Set(leaked.map((l) => l.kind))].join(", ")}.`,
        suggestedLesson: null,
      });
    }
  }

  const highCount = warnings.filter((w) => w.severity === "high").length;
  return {
    passed: warnings.length === 0,
    high_severity_count: highCount,
    warnings,
  };
}
