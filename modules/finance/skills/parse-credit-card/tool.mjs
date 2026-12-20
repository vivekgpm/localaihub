/**
 * Deterministic Indian Credit Card statement parser (CSV + extracted PDF text).
 * Stores charges as negative integer paise and credits/payments (`Cr`) as positive.
 */

import {
  normalizeIndianDate,
  parseAmountToPaise,
  parseCsvLine,
} from "../parse-hdfc-savings/tool.mjs";

export function canParseCreditCardCsv(text) {
  const head = text.slice(0, 500).toLowerCase();
  return (
    (head.includes("cr/dr") || head.includes("credit card") || head.includes("total amount due")) &&
    (head.includes("description") || head.includes("merchant") || head.includes("transaction")) &&
    head.includes("amount")
  );
}

export function parseCreditCardCsv(csvText) {
  const lines = csvText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  let openingMinor = 0;
  let closingMinor = null;
  let accountLabel = "Synthetic Credit Card";
  let headerIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("#")) {
      const mOpen = /^#\s*(?:Opening|Previous)\s+(?:Balance|Due):\s*(.+)$/i.exec(line);
      const mClose = /^#\s*(?:Closing Balance|Total (?:Amount )?Due):\s*(.+)$/i.exec(line);
      const mAcct = /^#\s*(?:Account|Card):\s*(.+)$/i.exec(line);
      if (mOpen) openingMinor = parseAmountToPaise(mOpen[1]);
      if (mClose) closingMinor = parseAmountToPaise(mClose[1]);
      if (mAcct) accountLabel = mAcct[1].trim();
      continue;
    }
    const lower = line.toLowerCase();
    if ((lower.includes("description") || lower.includes("merchant")) && lower.includes("amount")) {
      headerIdx = i;
      break;
    }
  }

  if (headerIdx === -1) {
    throw new Error("Credit card CSV header row not found");
  }

  const headers = parseCsvLine(lines[headerIdx]).map((h) => h.toLowerCase());
  const dateIdx = Math.max(0, headers.findIndex((h) => h.includes("date")));
  const descIdx = headers.findIndex((h) => h.includes("description") || h.includes("merchant") || h.includes("narration"));
  const amtIdx = headers.findIndex((h) => h.includes("amount"));
  const crDrIdx = headers.findIndex(
    (h) =>
      h === "cr/dr" ||
      h === "dr/cr" ||
      h === "type" ||
      h === "cr" ||
      h === "dr" ||
      h.includes("cr/dr") ||
      h.includes("dr/cr")
  );

  const transactions = [];
  const issues = [];

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("#")) continue;
    const cols = parseCsvLine(line);
    if (cols.length < 3) {
      issues.push(`Line ${i + 1}: expected at least 3 columns, got ${cols.length}`);
      continue;
    }
    try {
      const date = normalizeIndianDate(cols[dateIdx]);
      const descriptionRaw = cols[descIdx >= 0 ? descIdx : 1];
      const rawAmt = parseAmountToPaise(cols[amtIdx >= 0 ? amtIdx : 2]);
      const crDr = crDrIdx >= 0 ? String(cols[crDrIdx] ?? "").trim().toUpperCase() : "DR";
      const isCredit = crDr === "CR" || crDr === "CREDIT" || crDr === "C";
      const amountMinor = rawAmt === 0 ? 0 : isCredit ? Math.abs(rawAmt) : -Math.abs(rawAmt);

      transactions.push({
        date,
        descriptionRaw,
        amountMinor,
        currency: "INR",
        confidence: descriptionRaw.length >= 3 ? 0.94 : 0.65,
      });
    } catch (err) {
      issues.push(`Line ${i + 1}: ${err.message}`);
    }
  }

  const netDelta = transactions.reduce((a, t) => a + t.amountMinor, 0);
  return {
    format: "parse-credit-card",
    accountLabel,
    openingMinor,
    closingMinor: closingMinor ?? openingMinor + netDelta,
    transactions,
    issues,
  };
}

/**
 * Parses extracted lines from a digital Indian credit card PDF statement.
 * Matches rows like:
 *   `05/12/2026  SWIGGY BANGALORE  1,420.00`
 *   `08/12/2026  CC PAYMENT RECEIVED  12,500.00 Cr`
 */
export function parseCreditCardPdfText(rawText) {
  const lines = String(rawText ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const txLineRe =
    /^(\d{2}[/-]\d{2}[/-]\d{4})\s+(?:\d{2}:\d{2}(?::\d{2})?\s+)?(.+?)\s+(?:₹|Rs\.?\s*)?([\d,]+\.\d{1,2})\s*(Cr|CR|Dr|DR)?$/;
  const dueRe = /total\s+(?:amount\s+)?due\s*[:\s]*(?:₹|Rs\.?\s*)?([\d,]+\.\d{1,2})/i;
  const prevDueRe = /(?:previous|opening)\s+(?:balance|dues?)\s*[:\s]*(?:₹|Rs\.?\s*)?([\d,]+\.\d{1,2})/i;

  let openingMinor = 0;
  let closingMinor = null;
  const transactions = [];
  const issues = [];

  for (const line of lines) {
    const mDue = dueRe.exec(line);
    if (mDue && closingMinor === null) {
      try {
        closingMinor = -Math.abs(parseAmountToPaise(mDue[1]));
      } catch {
        // Ignore unparseable header summary.
      }
      continue;
    }
    const mPrev = prevDueRe.exec(line);
    if (mPrev) {
      try {
        openingMinor = -Math.abs(parseAmountToPaise(mPrev[1]));
      } catch {
        // Ignore.
      }
      continue;
    }

    const m = txLineRe.exec(line);
    if (!m) continue;
    try {
      const date = normalizeIndianDate(m[1]);
      const descriptionRaw = m[2].trim();
      const absMinor = Math.abs(parseAmountToPaise(m[3]));
      const flag = (m[4] ?? "").toUpperCase();
      const isCredit = flag === "CR" || /\b(?:PAYMENT\s+RECEIVED|REFUND|REVERSAL|CASHBACK)\b/i.test(descriptionRaw);
      const amountMinor = absMinor === 0 ? 0 : isCredit ? absMinor : -absMinor;

      transactions.push({
        date,
        descriptionRaw,
        amountMinor,
        currency: "INR",
        confidence: descriptionRaw.length >= 4 ? 0.85 : 0.6,
      });
    } catch (err) {
      issues.push(err.message);
    }
  }

  const netDelta = transactions.reduce((a, t) => a + t.amountMinor, 0);
  return {
    format: "parse-credit-card",
    accountLabel: "Credit Card PDF",
    openingMinor,
    closingMinor: closingMinor ?? openingMinor + netDelta,
    transactions,
    issues,
  };
}
