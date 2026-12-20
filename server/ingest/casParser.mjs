/**
 * Deterministic Indian CAS (Consolidated Account Statement) PDF text parser.
 * Supports CAMS / KFintech mutual fund CAS and NSDL / CDSL e-CAS summary layouts.
 * Always returns candidate holdings for user review before saving to `finance.db`.
 * Money values are integer paise — never floats.
 */

import { parseAmountToPaise } from "../../modules/finance/skills/parse-hdfc-savings/tool.mjs";

function inferAssetClass(name, isin = "") {
  const upper = `${name} ${isin}`.toUpperCase();
  if (/\b(?:GOLD|SGB|SILVER)\b/.test(upper)) return "Gold";
  if (/\b(?:PPF|EPF|PROVIDENT)\b/.test(upper)) return "EPF/PPF";
  if (/\b(?:NPS|PENSION|TIER\s*I)\b/.test(upper)) return "NPS";
  if (/\b(?:FD|FIXED\s+DEPOSIT|TERM\s+DEPOSIT|RD)\b/.test(upper)) return "FD/RD";
  if (isin.toUpperCase().startsWith("INF") || /\b(?:FUND|INDEX|ELSS|ETF|GROWTH|IDCW|DIRECT\s+PLAN|REGULAR\s+PLAN|AMC|MUTUAL)\b/.test(upper)) {
    return "Mutual Fund";
  }
  if (isin.toUpperCase().startsWith("INE") || /\b(?:LTD|LIMITED|EQUITY|SHARE|STOCK)\b/.test(upper)) {
    return "Equity";
  }
  return "Mutual Fund";
}

function cleanNumber(raw) {
  const cleaned = String(raw ?? "").replace(/[,₹\s]/g, "").trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function safePaise(raw) {
  try {
    return Math.max(0, Math.abs(parseAmountToPaise(raw)));
  } catch {
    const n = cleanNumber(raw);
    return n !== null ? Math.max(0, Math.round(Math.abs(n) * 100)) : null;
  }
}

function cleanSchemeName(raw) {
  return raw
    .replace(/\bISIN\s*[:-]?\s*IN[EF][A-Z0-9]{9}\b/gi, "")
    .replace(/^[A-Z0-9]{2,6}\s*[-–]\s*/, "")
    .replace(/\s*\(?\s*Advisor\s*:.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseCasText(rawText) {
  const lines = String(rawText ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const holdings = [];
  const seen = new Set();

  function pushHolding(candidate) {
    if (!candidate.name || candidate.name.length < 3) return;
    if (candidate.units <= 0 && candidate.current_minor <= 0) return;
    const key = candidate.isin
      ? `${candidate.isin}:${candidate.units.toFixed(3)}`
      : `${candidate.name.toLowerCase()}:${candidate.units.toFixed(3)}`;
    if (seen.has(key)) return;
    seen.add(key);

    const avgCostMinor =
      candidate.units > 0 && candidate.invested_minor > 0
        ? Math.round(candidate.invested_minor / candidate.units)
        : candidate.units > 0 && candidate.current_minor > 0
          ? Math.round(candidate.current_minor / candidate.units)
          : candidate.invested_minor;
    const curPriceMinor =
      candidate.units > 0 && candidate.current_minor > 0
        ? Math.round(candidate.current_minor / candidate.units)
        : avgCostMinor;

    holdings.push({
      id: `cas-${holdings.length + 1}`,
      name: candidate.name,
      isin: candidate.isin || "",
      asset_class: inferAssetClass(candidate.name, candidate.isin),
      units: Number(candidate.units.toFixed(4)),
      avg_cost_minor: avgCostMinor,
      current_price_minor: curPriceMinor,
      invested_minor: candidate.invested_minor || Math.round(candidate.units * avgCostMinor),
      current_minor: candidate.current_minor || Math.round(candidate.units * curPriceMinor),
      confidence: candidate.invested_minor > 0 && candidate.current_minor > 0 ? "high" : "medium",
    });
  }

  // Pattern 1: Single-line ISIN summary row (NSDL / CDSL / CAMS Portfolio Summary)
  // Example: `INF179K01XQ0  HDFC Nifty 50 Index Fund - Direct  120.456  25,898.04  29,885.13`
  const isinLineRe =
    /\b(IN[EF][A-Z0-9]{9})\b\s+(.+?)\s+([\d,]+\.\d+|[\d,]+)\s+(?:₹|Rs\.?\s*)?([\d,]+\.\d{1,2})\s+(?:₹|Rs\.?\s*)?([\d,]+\.\d{1,2})\s*$/;
  for (const line of lines) {
    const m = isinLineRe.exec(line);
    if (!m) continue;
    const isin = m[1].toUpperCase();
    const name = cleanSchemeName(m[2]);
    const units = cleanNumber(m[3]) ?? 0;
    const valA = safePaise(m[4]);
    const valB = safePaise(m[5]);
    if (units > 0 && valA !== null && valB !== null) {
      pushHolding({
        isin,
        name,
        units,
        invested_minor: valA,
        current_minor: valB,
      });
    }
  }

  // Pattern 2: CAMS / KFintech multi-line scheme blocks
  let current = null;
  const isinTagRe = /\bISIN\s*[:-]?\s*(IN[EF][A-Z0-9]{9})\b/i;
  const closingUnitsRe = /(?:Closing\s+Unit\s+Balance|Total\s+Units|Balance\s+Units)\s*[:-]?\s*([\d,]+(?:\.\d+)?)/i;
  const navRe = /\bNAV(?:\s+on\s+[0-9A-Za-z/-]+)?\s*[:-]?\s*(?:INR|Rs\.?|₹)?\s*([\d,]+(?:\.\d+)?)/i;
  const costValRe = /(?:Total\s+)?Cost\s+Value\s*[:-]?\s*(?:INR|Rs\.?|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i;
  const marketValRe = /(?:Market|Current)\s+Value(?:\s+on\s+[0-9A-Za-z/-]+)?\s*[:-]?\s*(?:INR|Rs\.?|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i;

  function flushBlock() {
    if (!current) return;
    const units = current.units ?? 0;
    const currentMinor =
      current.current_minor ??
      (units > 0 && current.nav_minor ? Math.round(units * current.nav_minor) : 0);
    const investedMinor = current.invested_minor ?? currentMinor;
    if (units > 0 || currentMinor > 0) {
      pushHolding({
        isin: current.isin ?? "",
        name: current.name ?? current.isin ?? "Unknown Holding",
        units: units > 0 ? units : 1,
        invested_minor: investedMinor,
        current_minor: currentMinor,
      });
    }
    current = null;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const mIsin = isinTagRe.exec(line);
    if (mIsin) {
      flushBlock();
      const prevLine = i > 0 ? lines[i - 1] : "";
      const inlineName = cleanSchemeName(line.replace(isinTagRe, ""));
      const name = inlineName.length >= 6 ? inlineName : cleanSchemeName(prevLine);
      current = { isin: mIsin[1].toUpperCase(), name: name || mIsin[1].toUpperCase() };
      // Continue checking same line in case units/NAV appear on the ISIN line.
    }
    if (!current) continue;

    const mUnits = closingUnitsRe.exec(line);
    if (mUnits) current.units = cleanNumber(mUnits[1]) ?? current.units;

    const mNav = navRe.exec(line);
    if (mNav) current.nav_minor = safePaise(mNav[1]);

    const mCost = costValRe.exec(line);
    if (mCost) current.invested_minor = safePaise(mCost[1]);

    const mVal = marketValRe.exec(line);
    if (mVal) current.current_minor = safePaise(mVal[1]);
  }
  flushBlock();

  return {
    format: "cas-pdf",
    rawLineCount: lines.length,
    holdings,
  };
}
