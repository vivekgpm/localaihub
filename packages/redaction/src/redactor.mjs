/**
 * Deterministic Indian PII detection, session tokenization, and local
 * re-hydration (Technical Spec §7.4).
 *
 * Pure JS/ESM with zero dependencies so both the Node backend (`server/`)
 * and browser/test runners share the exact same implementation.
 *
 * Spec §7.4 rules:
 *   - Amounts and dates are NOT redacted by default (analysis needs them).
 *   - Tokens are stable within a session (`[PAN_1]`, `[ACCT_1]`, ...).
 *   - Re-hydration happens strictly locally after the provider responds.
 *   - Known limit: deterministic regexes are best-effort for free-form text;
 *     the side-by-side preview dialog always lets the user inspect/edit.
 */

const TOKEN_PATTERN = /\[(PAN|AADHAAR|CARD|ACCT|IFSC|UPI|EMAIL|PHONE)_(\d+)\]/g;

/** Priority order: higher number wins when spans overlap. */
const KIND_PRIORITY = {
  EMAIL: 100,
  UPI: 95,
  PAN: 90,
  IFSC: 88,
  CARD: 85,
  ACCT: 86,
  AADHAAR: 80,
  PHONE: 70,
};

/**
 * Standard Luhn mod-10 validation for payment card numbers (13–19 digits).
 */
export function passesLuhn(raw) {
  const digits = String(raw).replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let doubleDigit = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (doubleDigit) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

/**
 * Creates an in-memory session table mapping raw values to stable tokens
 * (e.g. "ABCDE1234F" -> "[PAN_1]") and back for local re-hydration.
 */
export function createRedactionSession() {
  return {
    valueToToken: new Map(),
    tokenToValue: new Map(),
    counters: new Map(),
  };
}

function getOrCreateToken(session, kind, value) {
  const normalized = value.trim();
  const lookupKey = `${kind}:${normalized}`;
  const existing = session.valueToToken.get(lookupKey);
  if (existing) return existing;

  const next = (session.counters.get(kind) ?? 0) + 1;
  session.counters.set(kind, next);
  const token = `[${kind}_${next}]`;
  session.valueToToken.set(lookupKey, token);
  session.tokenToValue.set(token, normalized);
  return token;
}

function collectRegexMatches(text, regex, kind, filterFn, groupIndex = 0) {
  const matches = [];
  regex.lastIndex = 0;
  let m;
  while ((m = regex.exec(text)) !== null) {
    const full = m[0];
    const value = groupIndex === 0 ? full : m[groupIndex];
    if (!value) continue;
    const offsetInFull = groupIndex === 0 ? 0 : full.indexOf(value);
    const start = m.index + Math.max(0, offsetInFull);
    const end = start + value.length;
    if (!filterFn || filterFn(value, text, start, end)) {
      matches.push({ start, end, kind, value });
    }
    if (full.length === 0) regex.lastIndex++;
  }
  return matches;
}

function isPrecededOrFollowedByDigit(text, start, end) {
  const before = start > 0 ? text[start - 1] : "";
  const after = end < text.length ? text[end] : "";
  return /\d/.test(before) || /\d/.test(after);
}

/**
 * Detects structured Indian PII spans without touching amounts or dates.
 */
export function detectPiiSpans(text) {
  if (!text || typeof text !== "string") return [];

  const candidates = [
    // Emails (must precede UPI so `user@gmail.com` is EMAIL, not UPI)
    ...collectRegexMatches(
      text,
      /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
      "EMAIL"
    ),
    // UPI IDs (no dot-label after @, e.g. `arun@okhdfcbank`, `9876543210@ybl`, even before a trailing sentence period)
    ...collectRegexMatches(
      text,
      /\b[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9]{1,31}\b/g,
      "UPI",
      (_val, src, _s, end) => !/^\.[A-Za-z0-9]/.test(src.slice(end))
    ),
    // Indian PAN (5 uppercase letters + 4 digits + 1 uppercase letter)
    ...collectRegexMatches(text, /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g, "PAN"),
    // IFSC (4 letters + '0' + 6 alphanumeric)
    ...collectRegexMatches(text, /\b[A-Z]{4}0[A-Z0-9]{6}\b/g, "IFSC"),
    // Payment cards (13–19 digits with optional space/hyphen, verified with Luhn)
    ...collectRegexMatches(
      text,
      /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g,
      "CARD",
      (val) => {
        // Ignore decimal money strings like `1234567890123.45`
        const compact = val.replace(/\D/g, "");
        return compact.length >= 13 && compact.length <= 19 && passesLuhn(compact);
      }
    ),
    // Aadhaar (12 digits starting 2–9, optional spaces/hyphens)
    ...collectRegexMatches(
      text,
      /(?<!\d)[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g,
      "AADHAAR",
      (_val, src, s, e) => !isPrecededOrFollowedByDigit(src, s, e)
    ),
    // Contextual bank account numbers (e.g. "A/c 123456789012", "account number: 00123456789012")
    ...collectRegexMatches(
      text,
      /\b(?:a\/c|acct|account(?:\s*(?:no|num|number))?|acc(?:\s*no)?)\.?\s*[:#-]?\s*(\d{9,18})\b/gi,
      "ACCT",
      (val) => val.length >= 9 && val.length <= 18,
      1
    ),
    // Indian mobile numbers (+91 / 0 optional prefix, starts with 6–9)
    ...collectRegexMatches(
      text,
      /(?<!\d)(?:\+91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g,
      "PHONE",
      (val, src, s, e) => {
        if (isPrecededOrFollowedByDigit(src, s, e)) return false;
        const digits = val.replace(/\D/g, "");
        // Avoid matching monetary values preceded by a currency symbol or decimal
        const before = s > 0 ? src[s - 1] : "";
        if (before === "₹" || before === ".") return false;
        return digits.length === 10 || (digits.length === 11 && digits.startsWith("0")) || (digits.length === 12 && digits.startsWith("91"));
      }
    ),
  ];

  // Resolve overlaps: higher priority first, then longer span first, then earlier start.
  candidates.sort((a, b) => {
    const pDiff = (KIND_PRIORITY[b.kind] ?? 0) - (KIND_PRIORITY[a.kind] ?? 0);
    if (pDiff !== 0) return pDiff;
    const lenDiff = b.end - b.start - (a.end - a.start);
    if (lenDiff !== 0) return lenDiff;
    return a.start - b.start;
  });

  const chosen = [];
  for (const cand of candidates) {
    const overlaps = chosen.some((c) => cand.start < c.end && cand.end > c.start);
    if (!overlaps) chosen.push(cand);
  }

  chosen.sort((a, b) => a.start - b.start);
  return chosen;
}

/**
 * Replaces detected PII spans in `text` with session-stable tokens.
 */
export function redactText(text, session = createRedactionSession()) {
  const spans = detectPiiSpans(text);
  if (spans.length === 0) {
    return { redacted: text, counts: {}, totalRedactions: 0, session };
  }

  let out = "";
  let cursor = 0;
  const counts = {};

  for (const span of spans) {
    out += text.slice(cursor, span.start);
    const token = getOrCreateToken(session, span.kind, span.value);
    out += token;
    counts[span.kind] = (counts[span.kind] ?? 0) + 1;
    cursor = span.end;
  }
  out += text.slice(cursor);

  const totalRedactions = Object.values(counts).reduce((a, b) => a + b, 0);
  return { redacted: out, counts, totalRedactions, session };
}

/**
 * Redacts an array of `{ role, content }` chat messages using a single session.
 */
export function redactMessages(messages, session = createRedactionSession()) {
  const counts = {};
  let totalRedactions = 0;
  const redactedMessages = messages.map((m) => {
    const res = redactText(String(m.content ?? ""), session);
    for (const [k, v] of Object.entries(res.counts)) {
      counts[k] = (counts[k] ?? 0) + v;
    }
    totalRedactions += res.totalRedactions;
    return { ...m, content: res.redacted };
  });
  return {
    messages: redactedMessages,
    counts,
    totalRedactions,
    session,
  };
}

/**
 * Restores original values locally for any session tokens present in `text`.
 */
export function rehydrateText(text, session) {
  if (!text || !session?.tokenToValue?.size) return text;
  return text.replace(TOKEN_PATTERN, (match) => session.tokenToValue.get(match) ?? match);
}
