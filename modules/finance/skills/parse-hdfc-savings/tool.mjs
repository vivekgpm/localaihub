/**
 * Deterministic HDFC-style savings CSV parser (integer paise only).
 */

export function parseCsvLine(line) {
  const cols = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      cols.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

/** Converts a decimal rupee string (e.g. "12,500.50") to integer paise with zero float math. */
export function parseAmountToPaise(raw) {
  const cleaned = String(raw ?? "").replace(/[,₹\s]/g, "").trim();
  if (!cleaned) return 0;
  const neg = cleaned.startsWith("-");
  const unsigned = neg || cleaned.startsWith("+") ? cleaned.slice(1) : cleaned;
  if (!/^\d+(?:\.\d{1,2})?$/.test(unsigned)) {
    throw new Error(`Invalid monetary amount: '${raw}'`);
  }
  const [rupeesStr, paiseStr = ""] = unsigned.split(".");
  const rupees = Number.parseInt(rupeesStr, 10);
  const paise = Number.parseInt(paiseStr.padEnd(2, "0"), 10);
  const total = rupees * 100 + paise;
  if (total === 0) return 0; // avoid -0
  return neg ? -total : total;
}

/** Converts DD/MM/YYYY or DD-MM-YYYY or YYYY-MM-DD to ISO YYYY-MM-DD. */
export function normalizeIndianDate(raw) {
  const s = String(raw ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(s);
  if (!m) throw new Error(`Invalid date: '${raw}'`);
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export function canParseHdfcSavings(csvText) {
  return csvText.includes("Narration") && csvText.includes("Withdrawal Amt") && csvText.includes("Deposit Amt");
}

export function parseHdfcSavings(csvText) {
  const lines = csvText
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  let openingMinor = null;
  let closingMinor = null;
  let accountLabel = "Synthetic HDFC Savings";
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
    if (line.includes("Narration") && line.includes("Withdrawal Amt")) {
      headerIdx = i;
      break;
    }
  }

  if (headerIdx === -1) {
    throw new Error("HDFC savings header row not found");
  }

  const transactions = [];
  let lastBalance = null;
  const issues = [];

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("#")) continue;
    const cols = parseCsvLine(line);
    if (cols.length < 7) {
      issues.push(`Line ${i + 1}: expected 7 columns, got ${cols.length}`);
      continue;
    }
    try {
      const date = normalizeIndianDate(cols[0]);
      const descriptionRaw = cols[1];
      const withdrawalMinor = parseAmountToPaise(cols[4]);
      const depositMinor = parseAmountToPaise(cols[5]);
      const runningBalanceMinor = parseAmountToPaise(cols[6]);

      // Negative = outflow (expense), Positive = inflow (income)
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
    format: "parse-hdfc-savings",
    accountLabel,
    openingMinor: openingMinor ?? 0,
    closingMinor: closingMinor ?? lastBalance ?? 0,
    transactions,
    issues,
  };
}
