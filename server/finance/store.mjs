/**
 * Finance module store & deterministic ingest pipeline (Spec §8.3, §9, §11).
 *
 * Uses `data/modules/finance/finance.db` strictly isolated from `hub.db`.
 * All monetary amounts are integer paise — never floats.
 * All totals/breakdowns are computed here in tested code, never by the LLM.
 */

import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import {
  canParseCreditCardCsv,
  parseCreditCardCsv,
  parseCreditCardPdfText,
} from "../../modules/finance/skills/parse-credit-card/tool.mjs";
import {
  canParseHdfcSavings,
  parseHdfcSavings,
} from "../../modules/finance/skills/parse-hdfc-savings/tool.mjs";
import {
  canParseIciciSavings,
  parseIciciSavings,
} from "../../modules/finance/skills/parse-icici-savings/tool.mjs";
import {
  parseGenericBankCsv,
  parseGenericStatementPdfText,
} from "../ingest/genericStatementParser.mjs";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite");

export const FINANCE_CATEGORIES = [
  "Income",
  "Housing",
  "Groceries",
  "Dining",
  "Subscriptions",
  "Utilities",
  "Transport",
  "Shopping",
  "Health",
  "Fuel",
  "Uncategorized",
];

const BUILTIN_RULES = [
  ["SALARY", "Income"],
  ["RENT", "Housing"],
  ["INSTAMART", "Groceries"],
  ["BIGBASKET", "Groceries"],
  ["BLINKIT", "Groceries"],
  ["SWIGGY", "Dining"],
  ["ZOMATO", "Dining"],
  ["NETFLIX", "Subscriptions"],
  ["SPOTIFY", "Subscriptions"],
  ["PRIME", "Subscriptions"],
  ["BESCOM", "Utilities"],
  ["ELECTRICITY", "Utilities"],
  ["AIRTEL", "Utilities"],
  ["JIO", "Utilities"],
  ["UBER", "Transport"],
  ["OLA", "Transport"],
  ["AMAZON", "Shopping"],
  ["FLIPKART", "Shopping"],
  ["APOLLO", "Health"],
  ["PHARMACY", "Health"],
  ["HPCL", "Fuel"],
  ["BPCL", "Fuel"],
  ["IOCL", "Fuel"],
];

export function normalizeMerchant(descriptionRaw) {
  const cleaned = String(descriptionRaw ?? "")
    .toUpperCase()
    .replace(/^(UPI|IMPS|NEFT|RTGS|POS)[/-]/g, "")
    .replace(/[^A-Z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "UNKNOWN";
  const words = cleaned.split(" ").slice(0, 3);
  return words.join(" ");
}

export const ASSET_CLASSES = [
  "Mutual Fund",
  "Equity",
  "EPF/PPF",
  "FD/RD",
  "Gold",
  "NPS",
  "Cash",
];

const SYNTHETIC_HOLDINGS = [
  { name: "Nifty 50 Index Fund (Synthetic)", asset_class: "Mutual Fund", units: 120, avg_cost_minor: 21500, current_price_minor: 24800 },
  { name: "PPF Account (Synthetic)", asset_class: "EPF/PPF", units: 1, avg_cost_minor: 25000000, current_price_minor: 27450000 },
  { name: "Bank FD 7.1% (Synthetic)", asset_class: "FD/RD", units: 1, avg_cost_minor: 10000000, current_price_minor: 10710000 },
  { name: "Sovereign Gold Bond (Synthetic)", asset_class: "Gold", units: 8, avg_cost_minor: 620000, current_price_minor: 755000 },
  { name: "Bluechip Equity Basket (Synthetic)", asset_class: "Equity", units: 25, avg_cost_minor: 185000, current_price_minor: 204000 },
];

/** Identifies parser skill by content signature (never filename, §8.3). */
export function identifyStatementFormat(csvText) {
  if (canParseCreditCardCsv(csvText)) {
    return { format: "parse-credit-card", institution: "Credit Card (CSV)", parser: parseCreditCardCsv };
  }
  if (canParseHdfcSavings(csvText)) {
    return { format: "parse-hdfc-savings", institution: "HDFC (synthetic/CSV)", parser: parseHdfcSavings };
  }
  if (canParseIciciSavings(csvText)) {
    return { format: "parse-icici-savings", institution: "ICICI (synthetic/CSV)", parser: parseIciciSavings };
  }
  return { format: "parse-generic-statement", institution: "Bank Statement (CSV)", parser: parseGenericBankCsv };
}

export class FinanceStore {
  constructor(dbPath, repoRoot = process.cwd()) {
    this.repoRoot = repoRoot;
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.conn = new DatabaseSync(dbPath);
    this.runMigrations();
  }

  static openDefault(dataDir, repoRoot = process.cwd()) {
    return new FinanceStore(join(dataDir, "modules", "finance", "finance.db"), repoRoot);
  }

  static openInMemory(repoRoot = process.cwd()) {
    return new FinanceStore(":memory:", repoRoot);
  }

  runMigrations() {
    this.conn.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);
    const row = this.conn
      .prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations")
      .get();
    const migrations = [
      [1, "modules/finance/migrations/001_init.sql"],
      [2, "modules/finance/migrations/002_cc_portfolio_budgets.sql"],
    ];
    const current = Number(row?.v ?? 0);
    for (const [version, relPath] of migrations) {
      if (current >= version) continue;
      const sql = readFileSync(join(this.repoRoot, relPath), "utf-8");
      this.conn.exec("BEGIN");
      try {
        this.conn.exec(sql);
        this.conn
          .prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)")
          .run(version, new Date().toISOString());
        this.conn.exec("COMMIT");
      } catch (err) {
        this.conn.exec("ROLLBACK");
        throw err;
      }
    }
  }

  listRules() {
    return this.conn
      .prepare("SELECT id, pattern, category, created_at FROM rules ORDER BY created_at DESC")
      .all();
  }

  categorizeDescription(descriptionRaw, amountMinor, userRules) {
    const upper = String(descriptionRaw ?? "").toUpperCase();
    for (const r of userRules) {
      if (upper.includes(String(r.pattern).toUpperCase())) {
        return { category: String(r.category), ruleMatched: true };
      }
    }
    for (const [pattern, category] of BUILTIN_RULES) {
      if (upper.includes(pattern)) {
        return { category, ruleMatched: true };
      }
    }
    if (amountMinor > 0) {
      return { category: "Income", ruleMatched: false };
    }
    return { category: "Uncategorized", ruleMatched: false };
  }

  getOrCreateAccount(name, institution) {
    const existing = this.conn
      .prepare("SELECT id FROM accounts WHERE name = ?")
      .get(name);
    if (existing) return String(existing.id);
    const id = randomUUID();
    this.conn
      .prepare("INSERT INTO accounts (id, name, institution, currency) VALUES (?, ?, ?, 'INR')")
      .run(id, name, institution);
    return id;
  }

  importCsvStatement(csvText, accountNameOverride = null) {
    const sourceHash = createHash("sha256").update(csvText, "utf-8").digest("hex");
    const dup = this.conn
      .prepare("SELECT id, status, reconciled FROM statements WHERE source_hash = ?")
      .get(sourceHash);
    if (dup) {
      return {
        duplicate: true,
        statement_id: String(dup.id),
        status: String(dup.status),
        reconciled: Number(dup.reconciled) !== 0,
        imported_count: 0,
        review_count: 0,
      };
    }

    // Stage 1: Identify by content signature
    const identified = identifyStatementFormat(csvText);
    if (!identified) {
      throw new Error(
        "Unrecognized statement format. Supported: HDFC-style and ICICI-style CSV headers."
      );
    }

    // Stage 2: Parse deterministically into integer paise
    const parsed = identified.parser(csvText);

    // Stage 3: Validate — balance reconciliation (exact integer math!)
    const netDeltaMinor = parsed.transactions.reduce((acc, tx) => acc + tx.amountMinor, 0);
    const computedClosingMinor = parsed.openingMinor + netDeltaMinor;
    const reconciled =
      computedClosingMinor === parsed.closingMinor && parsed.issues.length === 0;

    const diffMinor = computedClosingMinor - parsed.closingMinor;
    const reasons = [];
    if (computedClosingMinor !== parsed.closingMinor) {
      reasons.push(
        `Closing balance mismatch: stated ₹${(parsed.closingMinor / 100).toFixed(2)}, computed ₹${(computedClosingMinor / 100).toFixed(2)} (diff ₹${(diffMinor / 100).toFixed(2)})`
      );
    }
    if (parsed.issues.length > 0) {
      reasons.push(...parsed.issues);
    }
    const statementStatus = reconciled ? "ok" : "needs_review";
    const reviewReason = reasons.length > 0 ? reasons.join("; ") : null;

    // Stage 4: Store atomically
    const accountId = this.getOrCreateAccount(
      accountNameOverride || parsed.accountLabel,
      identified.institution
    );
    const statementId = randomUUID();
    const userRules = this.listRules();
    let reviewCount = 0;

    this.conn.exec("BEGIN");
    try {
      this.conn
        .prepare(
          `INSERT INTO statements
           (id, account_id, source_hash, format, opening_minor, closing_minor,
            computed_closing_minor, reconciled, status, review_reason, imported_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          statementId,
          accountId,
          sourceHash,
          parsed.format,
          parsed.openingMinor,
          parsed.closingMinor,
          computedClosingMinor,
          reconciled ? 1 : 0,
          statementStatus,
          reviewReason,
          new Date().toISOString()
        );

      const insertTx = this.conn.prepare(
        `INSERT INTO transactions
         (id, account_id, date, amount_minor, currency, description_raw, merchant,
          category, source_statement_id, confidence, needs_review, review_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const tx of parsed.transactions) {
        const merchant = normalizeMerchant(tx.descriptionRaw);
        const { category, ruleMatched } = this.categorizeDescription(
          tx.descriptionRaw,
          tx.amountMinor,
          userRules
        );
        const lowConf = tx.confidence < 0.8 || category === "Uncategorized";
        const needsReview = !reconciled || lowConf;
        const txReasons = [];
        if (!reconciled) txReasons.push("Statement reconciliation mismatch");
        if (tx.confidence < 0.8) txReasons.push("Low description confidence");
        if (!ruleMatched && category === "Uncategorized") txReasons.push("Needs category");
        if (needsReview) reviewCount++;

        insertTx.run(
          randomUUID(),
          accountId,
          tx.date,
          tx.amountMinor === 0 ? 0 : tx.amountMinor,
          tx.currency,
          tx.descriptionRaw,
          merchant,
          category,
          statementId,
          tx.confidence,
          needsReview ? 1 : 0,
          txReasons.length > 0 ? txReasons.join("; ") : null
        );
      }

      this.refreshRecurring();
      this.conn.exec("COMMIT");
    } catch (err) {
      this.conn.exec("ROLLBACK");
      throw err;
    }

    return {
      duplicate: false,
      statement_id: statementId,
      format: parsed.format,
      opening_minor: parsed.openingMinor,
      closing_minor: parsed.closingMinor,
      computed_closing_minor: computedClosingMinor,
      reconciled,
      status: statementStatus,
      review_reason: reviewReason,
      imported_count: parsed.transactions.length,
      review_count: reviewCount,
    };
  }

  refreshRecurring() {
    this.conn.exec("DELETE FROM recurring");
    const rows = this.conn
      .prepare(
        `SELECT merchant, category, amount_minor, date
         FROM transactions
         WHERE amount_minor < 0
         ORDER BY date DESC`
      )
      .all();

    const byMerchant = new Map();
    for (const r of rows) {
      const key = String(r.merchant);
      const list = byMerchant.get(key) ?? [];
      list.push(r);
      byMerchant.set(key, list);
    }

    const insert = this.conn.prepare(
      `INSERT INTO recurring (id, merchant, cadence, avg_amount_minor, last_date)
       VALUES (?, ?, ?, ?, ?)`
    );
    for (const [merchant, list] of byMerchant.entries()) {
      const isSub = list.some((r) => r.category === "Subscriptions");
      if (isSub || list.length >= 2) {
        const sum = list.reduce((a, b) => a + Math.abs(Number(b.amount_minor)), 0);
        const avg = Math.round(sum / list.length);
        insert.run(randomUUID(), merchant, isSub ? "monthly" : "repeat", avg, String(list[0].date));
      }
    }
  }

  updateTransactionCategory(txId, category, saveRule = true) {
    const row = this.conn
      .prepare("SELECT id, description_raw, merchant FROM transactions WHERE id = ?")
      .get(txId);
    if (!row) throw new Error(`Transaction '${txId}' not found`);

    this.conn
      .prepare(
        "UPDATE transactions SET category = ?, needs_review = 0, review_reason = NULL WHERE id = ?"
      )
      .run(category, txId);

    if (saveRule) {
      const pattern = String(row.merchant).toUpperCase();
      if (pattern && pattern !== "UNKNOWN") {
        this.conn
          .prepare(
            `INSERT INTO rules (id, pattern, category, created_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(pattern) DO UPDATE SET category = excluded.category`
          )
          .run(randomUUID(), pattern, category, new Date().toISOString());
      }
    }
    this.refreshRecurring();
    return { ok: true, id: txId, category };
  }

  approveReviewItem(txId) {
    this.conn
      .prepare("UPDATE transactions SET needs_review = 0, review_reason = NULL WHERE id = ?")
      .run(txId);
    return { ok: true, id: txId };
  }

  listSyntheticFixtures() {
    const dir = join(this.repoRoot, "modules/finance/fixtures");
    const candidates = [
      { id: "hdfc-savings-synthetic.csv", label: "HDFC Savings (reconciled)" },
      { id: "icici-savings-synthetic.csv", label: "ICICI Savings (reconciled)" },
      { id: "hdfc-cc-synthetic.csv", label: "Credit Card CSV (reconciled)" },
      { id: "hdfc-mismatch-synthetic.csv", label: "HDFC Mismatch (Review Queue)" },
    ];
    return candidates.filter((c) => existsSync(join(dir, c.id)));
  }

  /** Imports parsed transactions from a Credit Card PDF extracted text locally. */
  importCreditCardPdfText(rawText, accountNameOverride = null) {
    const sourceHash = createHash("sha256").update(`cc-pdf:${rawText}`, "utf-8").digest("hex");
    const dup = this.conn
      .prepare("SELECT id, status, reconciled FROM statements WHERE source_hash = ?")
      .get(sourceHash);
    if (dup) {
      return {
        duplicate: true,
        statement_id: String(dup.id),
        status: String(dup.status),
        reconciled: Number(dup.reconciled) !== 0,
        imported_count: 0,
        review_count: 0,
      };
    }

    let parsed = parseCreditCardPdfText(rawText);
    if (parsed.transactions.length === 0) {
      parsed = parseGenericStatementPdfText(rawText);
    }
    if (parsed.transactions.length === 0) {
      return {
        duplicate: false,
        reconciled: false,
        status: "needs_review",
        imported_count: 0,
        review_count: 0,
        review_reason:
          "No transaction lines matched automatically (expected DD/MM/YYYY + description + amount). Expand extracted text or import a CSV.",
      };
    }

    const netDeltaMinor = parsed.transactions.reduce((a, t) => a + t.amountMinor, 0);
    const computedClosingMinor = parsed.openingMinor + netDeltaMinor;
    const reconciled = computedClosingMinor === parsed.closingMinor && parsed.issues.length === 0;
    const status = reconciled ? "ok" : "needs_review";
    const reviewReason = reconciled
      ? null
      : `PDF balance check diff: ₹${((computedClosingMinor - parsed.closingMinor) / 100).toFixed(2)}`;

    const accountId = this.getOrCreateAccount(
      accountNameOverride || parsed.accountLabel,
      "Credit Card (PDF)"
    );
    const statementId = randomUUID();
    const userRules = this.listRules();
    let reviewCount = 0;

    this.conn.exec("BEGIN");
    try {
      this.conn
        .prepare(
          `INSERT INTO statements
           (id, account_id, source_hash, format, opening_minor, closing_minor,
            computed_closing_minor, reconciled, status, review_reason, imported_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          statementId,
          accountId,
          sourceHash,
          parsed.format,
          parsed.openingMinor,
          parsed.closingMinor,
          computedClosingMinor,
          reconciled ? 1 : 0,
          status,
          reviewReason,
          new Date().toISOString()
        );

      const insertTx = this.conn.prepare(
        `INSERT INTO transactions
         (id, account_id, date, amount_minor, currency, description_raw, merchant,
          category, source_statement_id, confidence, needs_review, review_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const tx of parsed.transactions) {
        const merchant = normalizeMerchant(tx.descriptionRaw);
        const { category } = this.categorizeDescription(tx.descriptionRaw, tx.amountMinor, userRules);
        const needsReview = !reconciled || tx.confidence < 0.8 || category === "Uncategorized";
        if (needsReview) reviewCount++;
        insertTx.run(
          randomUUID(),
          accountId,
          tx.date,
          tx.amountMinor,
          tx.currency,
          tx.descriptionRaw,
          merchant,
          category,
          statementId,
          tx.confidence,
          needsReview ? 1 : 0,
          needsReview ? reviewReason ?? "Review extracted PDF row" : null
        );
      }
      this.refreshRecurring();
      this.conn.exec("COMMIT");
    } catch (err) {
      this.conn.exec("ROLLBACK");
      throw err;
    }

    return {
      duplicate: false,
      statement_id: statementId,
      format: parsed.format,
      opening_minor: parsed.openingMinor,
      closing_minor: parsed.closingMinor,
      computed_closing_minor: computedClosingMinor,
      reconciled,
      status,
      review_reason: reviewReason,
      imported_count: parsed.transactions.length,
      review_count: reviewCount,
    };
  }

  setCategoryBudget(category, monthlyCapMinor) {
    if (!FINANCE_CATEGORIES.includes(category)) {
      throw new Error(`Unknown category: ${category}`);
    }
    const safeCap = Math.max(0, Math.round(Number(monthlyCapMinor) || 0));
    this.conn
      .prepare(
        `INSERT INTO category_budgets (category, monthly_cap_minor, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(category) DO UPDATE SET monthly_cap_minor = excluded.monthly_cap_minor, updated_at = excluded.updated_at`
      )
      .run(category, safeCap, new Date().toISOString());
    return { ok: true, category, monthly_cap_minor: safeCap };
  }

  addManualExpense({ date, description, category, amountMinor }) {
    const accountId = this.getOrCreateAccount("Manual / Cash / UPI", "Manual Entry");
    const stmtId = "manual-entries";
    const existingStmt = this.conn.prepare("SELECT id FROM statements WHERE id = ?").get(stmtId);
    if (!existingStmt) {
      this.conn
        .prepare(
          `INSERT INTO statements
           (id, account_id, source_hash, format, opening_minor, closing_minor,
            computed_closing_minor, reconciled, status, review_reason, imported_at)
           VALUES (?, ?, ?, 'manual', 0, 0, 0, 1, 'ok', NULL, ?)`
        )
        .run(stmtId, accountId, "manual-entries-hash", new Date().toISOString());
    }
    const amt = Math.round(Number(amountMinor) || 0);
    const id = randomUUID();
    this.conn
      .prepare(
        `INSERT INTO transactions
         (id, account_id, date, amount_minor, currency, description_raw, merchant,
          category, source_statement_id, confidence, needs_review, review_reason)
         VALUES (?, ?, ?, ?, 'INR', ?, ?, ?, ?, 1.0, 0, NULL)`
      )
      .run(
        id,
        accountId,
        date || new Date().toISOString().slice(0, 10),
        amt === 0 ? 0 : amt,
        description,
        normalizeMerchant(description),
        category || "Uncategorized",
        stmtId
      );
    this.refreshRecurring();
    return { ok: true, id };
  }

  upsertHolding({ id = null, name, asset_class, units, avg_cost_minor, current_price_minor }) {
    const holdingId = id || randomUUID();
    const safeUnits = Math.max(0, Number(units) || 0);
    const safeAvg = Math.max(0, Math.round(Number(avg_cost_minor) || 0));
    const safeCur = Math.max(0, Math.round(Number(current_price_minor) || 0));
    this.conn
      .prepare(
        `INSERT INTO holdings (id, name, asset_class, units, avg_cost_minor, current_price_minor, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           asset_class = excluded.asset_class,
           units = excluded.units,
           avg_cost_minor = excluded.avg_cost_minor,
           current_price_minor = excluded.current_price_minor,
           updated_at = excluded.updated_at`
      )
      .run(
        holdingId,
        String(name).trim(),
        ASSET_CLASSES.includes(asset_class) ? asset_class : "Mutual Fund",
        safeUnits,
        safeAvg,
        safeCur,
        new Date().toISOString()
      );
    return { ok: true, id: holdingId };
  }

  deleteHolding(id) {
    this.conn.prepare("DELETE FROM holdings WHERE id = ?").run(String(id));
    return { ok: true };
  }

  loadSyntheticPortfolio() {
    for (const h of SYNTHETIC_HOLDINGS) {
      const exists = this.conn.prepare("SELECT id FROM holdings WHERE name = ?").get(h.name);
      if (!exists) this.upsertHolding(h);
    }
    return { ok: true };
  }

  getPortfolioSummary() {
    const rows = this.conn
      .prepare("SELECT * FROM holdings ORDER BY asset_class ASC, name ASC")
      .all();

    let totalInvestedMinor = 0;
    let totalCurrentMinor = 0;
    const byClassMap = new Map();

    const holdings = rows.map((r) => {
      const units = Number(r.units);
      const avgCostMinor = Number(r.avg_cost_minor);
      const currentPriceMinor = Number(r.current_price_minor);
      const investedMinor = Math.round(units * avgCostMinor);
      const currentMinor = Math.round(units * currentPriceMinor);
      const pnlMinor = currentMinor - investedMinor;
      const returnPct = investedMinor > 0 ? Math.round((pnlMinor * 1000) / investedMinor) / 10 : 0;

      totalInvestedMinor += investedMinor;
      totalCurrentMinor += currentMinor;
      byClassMap.set(r.asset_class, (byClassMap.get(r.asset_class) ?? 0) + currentMinor);

      return {
        id: String(r.id),
        name: String(r.name),
        asset_class: String(r.asset_class),
        units,
        avg_cost_minor: avgCostMinor,
        current_price_minor: currentPriceMinor,
        invested_minor: investedMinor,
        current_minor: currentMinor,
        pnl_minor: pnlMinor,
        return_pct: returnPct,
      };
    });

    const totalPnlMinor = totalCurrentMinor - totalInvestedMinor;
    const totalReturnPct =
      totalInvestedMinor > 0 ? Math.round((totalPnlMinor * 1000) / totalInvestedMinor) / 10 : 0;

    const byAssetClass = Array.from(byClassMap.entries())
      .map(([asset_class, value_minor]) => ({
        asset_class,
        value_minor,
        share_pct:
          totalCurrentMinor > 0 ? Math.round((value_minor * 1000) / totalCurrentMinor) / 10 : 0,
      }))
      .sort((a, b) => b.value_minor - a.value_minor);

    return {
      asset_classes: ASSET_CLASSES,
      holdings,
      total_invested_minor: totalInvestedMinor,
      total_current_minor: totalCurrentMinor,
      total_pnl_minor: totalPnlMinor,
      total_return_pct: totalReturnPct,
      by_asset_class: byAssetClass,
    };
  }

  buildPortfolioAnalystContext() {
    const p = this.getPortfolioSummary();
    const lines = [
      "Deterministic Portfolio Summary (computed locally — cite IDs verbatim, NO buy/sell/investment advice):",
      `[PORT_INVESTED] Total invested: ₹${(p.total_invested_minor / 100).toFixed(2)}`,
      `[PORT_CURRENT] Current value: ₹${(p.total_current_minor / 100).toFixed(2)}`,
      `[PORT_PNL] Unrealized P&L: ₹${(p.total_pnl_minor / 100).toFixed(2)} (${p.total_return_pct}%)`,
    ];
    for (const ac of p.by_asset_class) {
      lines.push(`[ASSET_${ac.asset_class.replace(/[^A-Z0-9]+/gi, "_").toUpperCase()}] ${ac.asset_class}: ₹${(ac.value_minor / 100).toFixed(2)} (${ac.share_pct}%)`);
    }
    for (const h of p.holdings) {
      lines.push(`[HOLD_${h.id.slice(0, 8)}] ${h.name} (${h.asset_class}) | Value ₹${(h.current_minor / 100).toFixed(2)} | P&L ₹${(h.pnl_minor / 100).toFixed(2)} (${h.return_pct}%)`);
    }
    return lines.join("\n");
  }

  importSyntheticFixture(fixtureId) {
    const allowed = new Set(this.listSyntheticFixtures().map((f) => f.id));
    if (!allowed.has(fixtureId)) {
      throw new Error(`Unknown synthetic fixture: ${fixtureId}`);
    }
    const text = readFileSync(join(this.repoRoot, "modules/finance/fixtures", fixtureId), "utf-8");
    return this.importCsvStatement(text);
  }

  getOverview() {
    const accounts = this.conn.prepare("SELECT * FROM accounts ORDER BY name ASC").all();
    const statements = this.conn
      .prepare("SELECT * FROM statements ORDER BY imported_at DESC")
      .all()
      .map((s) => ({ ...s, reconciled: Number(s.reconciled) !== 0 }));
    const transactions = this.conn
      .prepare("SELECT * FROM transactions ORDER BY date DESC, rowid DESC")
      .all()
      .map((t) => ({ ...t, needs_review: Number(t.needs_review) !== 0 }));
    const rules = this.listRules();
    const recurring = this.conn
      .prepare("SELECT * FROM recurring ORDER BY avg_amount_minor DESC")
      .all();

    let totalIncomeMinor = 0;
    let totalSpendingMinor = 0;
    const categoryTotals = new Map();
    const merchantTotals = new Map();

    for (const tx of transactions) {
      const amt = Number(tx.amount_minor);
      if (amt >= 0) {
        totalIncomeMinor += amt;
      } else {
        const spend = Math.abs(amt);
        totalSpendingMinor += spend;
        categoryTotals.set(tx.category, (categoryTotals.get(tx.category) ?? 0) + spend);
        merchantTotals.set(tx.merchant, (merchantTotals.get(tx.merchant) ?? 0) + spend);
      }
    }

    const byCategory = Array.from(categoryTotals.entries())
      .map(([category, total_minor]) => ({ category, total_minor }))
      .sort((a, b) => b.total_minor - a.total_minor);

    const topMerchants = Array.from(merchantTotals.entries())
      .map(([merchant, total_minor]) => ({ merchant, total_minor }))
      .sort((a, b) => b.total_minor - a.total_minor)
      .slice(0, 6);

    const reviewQueue = transactions.filter((t) => t.needs_review);
    const budgetRows = this.conn.prepare("SELECT category, monthly_cap_minor FROM category_budgets").all();
    const budgetMap = new Map(budgetRows.map((b) => [String(b.category), Number(b.monthly_cap_minor)]));

    const spendTracker = FINANCE_CATEGORIES.filter((c) => c !== "Income").map((cat) => {
      const spentMinor = categoryTotals.get(cat) ?? 0;
      const capMinor = budgetMap.get(cat) ?? 0;
      const pct = capMinor > 0 ? Math.round((spentMinor * 100) / capMinor) : 0;
      return {
        category: cat,
        spent_minor: spentMinor,
        monthly_cap_minor: capMinor,
        percent_used: pct,
      };
    });

    const portfolio = this.getPortfolioSummary();

    return {
      categories: FINANCE_CATEGORIES,
      accounts,
      statements,
      transactions,
      review_queue: reviewQueue,
      rules,
      recurring,
      spend_tracker: spendTracker,
      portfolio,
      summary: {
        transaction_count: transactions.length,
        review_count: reviewQueue.length,
        total_income_minor: totalIncomeMinor,
        total_spending_minor: totalSpendingMinor,
        net_minor: totalIncomeMinor - totalSpendingMinor,
        by_category: byCategory,
        top_merchants: topMerchants,
      },
    };
  }

  /** Builds a compact, cited, code-computed context block for the Spending Analyst. */
  buildAnalystContext() {
    const ov = this.getOverview();
    const lines = [
      "Deterministic Finance Summary (computed in local code — cite IDs verbatim, never invent or re-add numbers):",
      `[SUM_INCOME] Total income: ₹${(ov.summary.total_income_minor / 100).toFixed(2)}`,
      `[SUM_SPEND] Total spending: ₹${(ov.summary.total_spending_minor / 100).toFixed(2)}`,
      `[SUM_NET] Net cashflow: ₹${(ov.summary.net_minor / 100).toFixed(2)}`,
      `[SUM_COUNT] Transactions: ${ov.summary.transaction_count} (${ov.summary.review_count} needing review)`,
    ];
    for (const c of ov.summary.by_category) {
      lines.push(`[CAT_${c.category.toUpperCase()}] ${c.category}: ₹${(c.total_minor / 100).toFixed(2)}`);
    }
    for (const r of ov.recurring) {
      lines.push(`[REC_${String(r.merchant).replace(/\s+/g, "_")}] Recurring (${r.cadence}): ${r.merchant} ₹${(Number(r.avg_amount_minor) / 100).toFixed(2)} last ${r.last_date}`);
    }
    for (const tx of ov.transactions.slice(0, 25)) {
      lines.push(
        `[TX_${String(tx.id).slice(0, 8)}] ${tx.date} | ${tx.merchant} | ${tx.category} | ₹${(Number(tx.amount_minor) / 100).toFixed(2)}`
      );
    }
    return lines.join("\n");
  }

  resetAll() {
    this.conn.exec(`
      DELETE FROM transactions;
      DELETE FROM statements;
      DELETE FROM recurring;
      DELETE FROM rules;
      DELETE FROM accounts;
      DELETE FROM category_budgets;
      DELETE FROM holdings;
    `);
    return { ok: true };
  }

  close() {
    this.conn.close();
  }
}
