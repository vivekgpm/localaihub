/**
 * Deterministic ICICI-style savings CSV parser (integer paise only).
 */

import {
  normalizeIndianDate,
  parseAmountToPaise,
  parseCsvLine,
} from "../parse-hdfc-savings/tool.mjs";

export function canParseIciciSavings(csvText) {
  return (
    csvText.includes("Transaction Remarks") &&
    csvText.includes("Withdrawal Amount (INR)") &&
    csvText.includes("Deposit Amount (INR)")
  );
}

export function parseIciciSavings(csvText) {
  const lines = csvText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  let openingMinor = null;
  let closingMinor = null;
  let accountLabel = "Synthetic ICICI Savings";
  let headerIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("#")) {
      const mOpen = /^#\s*Opening Balance:\s*(.+)$/i.exec(line);
      const mClose = /^#\s*Closing Balance:\s*(.+)$/i.exec(line);
      const mAcct = /^#\s*Account:\s*(.+)$/i.exec(line);
      if (mOpen) openingMinor = parseAmountToPaise(mOpen[1]);
      if (mClose) closingMinor = parseAmountToPaise(mClose[1]);
      if (mAcct) accountLabel = mAcct[1].trim();
      continue;
    }
    if (line.includes("Transaction Remarks") && line.includes("Withdrawal Amount (INR)")) {
      headerIdx = i;
      break;
    }
  }

  if (headerIdx === -1) {
    throw new Error("ICICI savings header row not found");
  }

  const transactions = [];
  let lastBalance = null;
  const issues = [];

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("#")) continue;
    const cols = parseCsvLine(line);
    if (cols.length < 5) {
      issues.push(`Line ${i + 1}: expected 5 columns, got ${cols.length}`);
      continue;
    }
    try {
      const date = normalizeIndianDate(cols[0]);
      const descriptionRaw = cols[1];
      const withdrawalMinor = parseAmountToPaise(cols[2]);
      const depositMinor = parseAmountToPaise(cols[3]);
      const runningBalanceMinor = parseAmountToPaise(cols[4]);

      const amountMinor = depositMinor - withdrawalMinor;
      if (openingMinor === null && i === headerIdx + 1) {
        openingMinor = runningBalanceMinor - amountMinor;
      }
      lastBalance = runningBalanceMinor;

      transactions.push({
        date,
        descriptionRaw,
        amountMinor: amountMinor === 0 ? 0 : amountMinor,
        currency: "INR",
        confidence: descriptionRaw.length >= 4 ? 0.95 : 0.6,
        runningBalanceMinor,
      });
    } catch (err) {
      issues.push(`Line ${i + 1}: ${err.message}`);
    }
  }

  return {
    format: "parse-icici-savings",
    accountLabel,
    openingMinor: openingMinor ?? 0,
    closingMinor: closingMinor ?? lastBalance ?? 0,
    transactions,
    issues,
  };
}
