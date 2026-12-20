/**
 * Generic bank statement parser (CSV + extracted PDF text) for Finance.
 * Used as fallback when a statement doesn't match a specific bank header,
 * so the user sees one universal "Upload Statement" button instead of bank-specific ones.
 * All amounts are integer paise (negative = outflow, positive = inflow).
 */

import {
  normalizeIndianDate,
  parseAmountToPaise,
  parseCsvLine,
} from "../../modules/finance/skills/parse-hdfc-savings/tool.mjs";

export function parseGenericBankCsv(csvText) {
  const lines = String(csvText ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  let headerIdx = -1;
  let accountLabel = "Bank Statement (CSV)";
  let openingMinor = null;
  let closingMinor = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("#")) {
      const mOpen = /^#\s*Opening Balance:\s*(.+)$/i.exec(line);
      const mClose = /^#\s*Closing Balance:\s*(.+)$/i.exec(line);
      const mAcct = /^#\s*(?:Account|Bank):\s*(.+)$/i.exec(line);
      if (mOpen) openingMinor = parseAmountToPaise(mOpen[1]);
      if (mClose) closingMinor = parseAmountToPaise(mClose[1]);
      if (mAcct) accountLabel = mAcct[1].trim();
      continue;
    }
    const lower = line.toLowerCase();
    const hasDate = lower.includes("date") || lower.includes("dt");
    const hasDesc =
      lower.includes("narration") ||
      lower.includes("description") ||
      lower.includes("particular") ||
      lower.includes("remark") ||
      lower.includes("merchant");
    const hasAmt =
      lower.includes("debit") ||
      lower.includes("withdrawal") ||
      lower.includes("credit") ||
      lower.includes("deposit") ||
      lower.includes("amount");
    if (hasDate && hasDesc && hasAmt) {
      headerIdx = i;
      break;
    }
  }

  if (headerIdx === -1) {
    throw new Error(
      "Could not detect statement header row (expected Date, Description/Narration/Particulars, and Debit/Credit/Amount columns)."
    );
  }

  const headers = parseCsvLine(lines[headerIdx]).map((h) => h.toLowerCase());
  const dateIdx = headers.findIndex((h) => h.includes("date") || h.includes("dt"));
  const descIdx = headers.findIndex(
    (h) =>
      h.includes("narration") ||
      h.includes("description") ||
      h.includes("particular") ||
      h.includes("remark") ||
      h.includes("merchant")
  );
  const debitIdx = headers.findIndex((h) => h.includes("debit") || h.includes("withdrawal"));
  const creditIdx = headers.findIndex((h) => h.includes("credit") || h.includes("deposit"));
  const amountIdx = headers.findIndex((h) => h.includes("amount"));
  const balIdx = headers.findIndex((h) => h.includes("balance"));
  const crDrIdx = headers.findIndex(
    (h) => h === "cr/dr" || h === "dr/cr" || h === "type" || h === "cr" || h === "dr"
  );

  const transactions = [];
  const issues = [];
  let lastBalance = null;

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("#")) continue;
    const cols = parseCsvLine(line);
    if (cols.length < 3) continue;
    try {
      const date = normalizeIndianDate(cols[dateIdx >= 0 ? dateIdx : 0]);
      const descriptionRaw = cols[descIdx >= 0 ? descIdx : 1] || "Transaction";
      let amountMinor = 0;

      if (debitIdx >= 0 || creditIdx >= 0) {
        const dr = debitIdx >= 0 ? parseAmountToPaise(cols[debitIdx]) : 0;
        const cr = creditIdx >= 0 ? parseAmountToPaise(cols[creditIdx]) : 0;
        amountMinor = Math.abs(cr) - Math.abs(dr);
      } else if (amountIdx >= 0) {
        const raw = parseAmountToPaise(cols[amountIdx]);
        const flag = crDrIdx >= 0 ? String(cols[crDrIdx] ?? "").trim().toUpperCase() : "";
        if (flag === "CR" || flag === "CREDIT" || flag === "C") {
          amountMinor = Math.abs(raw);
        } else if (flag === "DR" || flag === "DEBIT" || flag === "D") {
          amountMinor = -Math.abs(raw);
        } else {
          amountMinor = raw;
        }
      }

      const runningBalanceMinor = balIdx >= 0 && cols[balIdx] ? parseAmountToPaise(cols[balIdx]) : null;
      if (openingMinor === null && runningBalanceMinor !== null && transactions.length === 0) {
        openingMinor = runningBalanceMinor - amountMinor;
      }
      if (runningBalanceMinor !== null) lastBalance = runningBalanceMinor;

      transactions.push({
        date,
        descriptionRaw,
        amountMinor: amountMinor === 0 ? 0 : amountMinor,
        currency: "INR",
        confidence: descriptionRaw.length >= 4 ? 0.9 : 0.65,
      });
    } catch (err) {
      issues.push(`Line ${i + 1}: ${err.message}`);
    }
  }

  const netDelta = transactions.reduce((a, t) => a + t.amountMinor, 0);
  const open = openingMinor ?? 0;
  return {
    format: "parse-generic-statement",
    accountLabel,
    openingMinor: open,
    closingMinor: closingMinor ?? lastBalance ?? open + netDelta,
    transactions,
    issues,
  };
}

/**
 * Extracts transaction rows from generic bank / card PDF statement lines:
 *   `05/12/2026  UPI-SWIGGY ORDER  1,420.00  48,580.00`
 *   `05/12/2026  PAYMENT RECEIVED  10,000.00 Cr`
 */
export function parseGenericStatementPdfText(rawText) {
  const lines = String(rawText ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const withBalRe =
    /^(\d{2}[/-]\d{2}[/-]\d{4})\s+(.+?)\s+(?:₹|Rs\.?\s*)?([\d,]+\.\d{1,2})\s*(Cr|CR|Dr|DR)?\s+(?:₹|Rs\.?\s*)?([\d,]+\.\d{1,2})\s*(Cr|CR|Dr|DR)?$/;
  const singleAmtRe =
    /^(\d{2}[/-]\d{2}[/-]\d{4})\s+(?:\d{2}:\d{2}(?::\d{2})?\s+)?(.+?)\s+(?:₹|Rs\.?\s*)?([\d,]+\.\d{1,2})\s*(Cr|CR|Dr|DR)?$/;

  let openingMinor = null;
  let closingMinor = null;
  const transactions = [];
  const issues = [];

  for (const line of lines) {
    const mBal = withBalRe.exec(line);
    if (mBal) {
      try {
        const date = normalizeIndianDate(mBal[1]);
        const descriptionRaw = mBal[2].trim();
        const absAmt = Math.abs(parseAmountToPaise(mBal[3]));
        const flag = (mBal[4] ?? "").toUpperCase();
        const balance = parseAmountToPaise(mBal[5]);

        let isCredit = flag === "CR" || /\b(?:SALARY|REFUND|CASHBACK|REVERSAL|DEPOSIT|INTEREST|PAYMENT\s+RECEIVED|CR)\b/i.test(descriptionRaw);
        // Infer direction from running balance delta if available!
        if (transactions.length > 0 && transactions[transactions.length - 1].runningBalanceMinor !== undefined) {
          const prevBal = transactions[transactions.length - 1].runningBalanceMinor;
          if (prevBal + absAmt === balance) isCredit = true;
          else if (prevBal - absAmt === balance) isCredit = false;
        }
        const amountMinor = absAmt === 0 ? 0 : isCredit ? absAmt : -absAmt;
        if (openingMinor === null && transactions.length === 0) {
          openingMinor = balance - amountMinor;
        }
        closingMinor = balance;
        transactions.push({
          date,
          descriptionRaw,
          amountMinor,
          currency: "INR",
          confidence: 0.88,
          runningBalanceMinor: balance,
        });
        continue;
      } catch (err) {
        issues.push(err.message);
      }
    }

    const mSingle = singleAmtRe.exec(line);
    if (mSingle) {
      try {
        const date = normalizeIndianDate(mSingle[1]);
        const descriptionRaw = mSingle[2].trim();
        const absAmt = Math.abs(parseAmountToPaise(mSingle[3]));
        const flag = (mSingle[4] ?? "").toUpperCase();
        const isCredit = flag === "CR" || /\b(?:SALARY|PAYMENT\s+RECEIVED|REFUND|REVERSAL|CASHBACK)\b/i.test(descriptionRaw);
        transactions.push({
          date,
          descriptionRaw,
          amountMinor: absAmt === 0 ? 0 : isCredit ? absAmt : -absAmt,
          currency: "INR",
          confidence: 0.82,
        });
      } catch (err) {
        issues.push(err.message);
      }
    }
  }

  const netDelta = transactions.reduce((a, t) => a + t.amountMinor, 0);
  const open = openingMinor ?? 0;
  return {
    format: "parse-generic-statement",
    accountLabel: "Uploaded Statement (PDF)",
    openingMinor: open,
    closingMinor: closingMinor ?? open + netDelta,
    transactions,
    issues,
  };
}
