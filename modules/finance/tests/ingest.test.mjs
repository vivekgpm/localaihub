import { afterEach, describe, expect, it } from "vitest";
import { FinanceStore } from "../../../server/finance/store.mjs";
import { parseAmountToPaise } from "../skills/parse-hdfc-savings/tool.mjs";

const stores = [];
function makeStore() {
  const s = FinanceStore.openInMemory();
  stores.push(s);
  return s;
}

afterEach(() => {
  while (stores.length > 0) stores.pop()?.close();
});

describe("Finance ingest pipeline & parser skills", () => {
  it("converts decimal INR strings to exact integer paise with no -0", () => {
    expect(parseAmountToPaise("12,500.50")).toBe(1250050);
    expect(parseAmountToPaise("₹1,000")).toBe(100000);
    expect(parseAmountToPaise("-0.00")).toBe(0);
    expect(Object.is(parseAmountToPaise("-0.00"), -0)).toBe(false);
    expect(parseAmountToPaise("")).toBe(0);
  });

  it("parses and reconciles HDFC and ICICI synthetic fixtures cleanly", () => {
    const store = makeStore();
    const hdfc = store.importSyntheticFixture("hdfc-savings-synthetic.csv");
    expect(hdfc.reconciled).toBe(true);
    expect(hdfc.status).toBe("ok");
    expect(hdfc.imported_count).toBe(8);
    expect(hdfc.opening_minor).toBe(15000000);
    expect(hdfc.closing_minor).toBe(21453100);
    expect(hdfc.computed_closing_minor).toBe(21453100);

    // Duplicate statement is safely deduplicated by SHA-256 hash
    const dup = store.importSyntheticFixture("hdfc-savings-synthetic.csv");
    expect(dup.duplicate).toBe(true);
    expect(dup.imported_count).toBe(0);

    const icici = store.importSyntheticFixture("icici-savings-synthetic.csv");
    expect(icici.reconciled).toBe(true);
    expect(icici.imported_count).toBe(5);
    expect(icici.closing_minor).toBe(7370200);

    const ov = store.getOverview();
    expect(ov.summary.transaction_count).toBe(13);
    expect(ov.summary.review_count).toBe(0);
    expect(ov.summary.total_income_minor).toBe(9500000);
    expect(ov.summary.total_spending_minor).toBe(3676700);
    expect(ov.summary.net_minor).toBe(5823300);

    // Property checks: integer paise, ISO dates, no -0
    for (const tx of ov.transactions) {
      expect(Number.isInteger(tx.amount_minor)).toBe(true);
      expect(Object.is(tx.amount_minor, -0)).toBe(false);
      expect(tx.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }

    // Analyst context carries deterministic citation IDs
    const ctx = store.buildAnalystContext();
    expect(ctx).toContain("[SUM_SPEND]");
    expect(ctx).toContain("[CAT_DINING]");
    expect(ctx).toContain("[TX_");
  });

  it("routes balance mismatch and low-confidence rows to the Review Queue", () => {
    const store = makeStore();
    const res = store.importSyntheticFixture("hdfc-mismatch-synthetic.csv");
    expect(res.reconciled).toBe(false);
    expect(res.status).toBe("needs_review");
    expect(res.review_reason).toContain("mismatch");
    expect(res.review_count).toBe(2);

    const ov = store.getOverview();
    expect(ov.review_queue).toHaveLength(2);
  });

  it("turns category corrections into persistent merchant rules", () => {
    const store = makeStore();
    store.importSyntheticFixture("hdfc-savings-synthetic.csv");
    const ov1 = store.getOverview();
    const uber = ov1.transactions.find((t) => t.description_raw.includes("UBER"));
    expect(uber).toBeTruthy();

    store.updateTransactionCategory(uber.id, "Health", true);
    const ov2 = store.getOverview();
    expect(ov2.rules.some((r) => r.pattern.includes("UBER") && r.category === "Health")).toBe(true);
    expect(ov2.transactions.find((t) => t.id === uber.id)?.category).toBe("Health");
  });
});
