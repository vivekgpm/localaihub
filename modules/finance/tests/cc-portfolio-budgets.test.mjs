import { afterEach, describe, expect, it } from "vitest";
import { FinanceStore } from "../../../server/finance/store.mjs";
import { parseCreditCardPdfText } from "../skills/parse-credit-card/tool.mjs";

const stores = [];
function makeStore() {
  const s = FinanceStore.openInMemory();
  stores.push(s);
  return s;
}

afterEach(() => {
  while (stores.length > 0) stores.pop()?.close();
});

describe("Finance: Credit Card statements, Spend Tracker & Portfolio Manager", () => {
  it("parses and reconciles the synthetic credit card CSV fixture", () => {
    const store = makeStore();
    const res = store.importSyntheticFixture("hdfc-cc-synthetic.csv");
    expect(res.format).toBe("parse-credit-card");
    expect(res.reconciled).toBe(true);
    expect(res.imported_count).toBe(6);
    expect(res.closing_minor).toBe(150000);
  });

  it("parses credit card PDF text lines (charges and Cr payments)", () => {
    const sample = [
      "SYNTHETIC CREDIT CARD STATEMENT",
      "Previous Balance: 0.00",
      "02/12/2026  SWIGGY BANGALORE  1,420.00",
      "06/12/2026  NETFLIX ENTERTAINMENT  649.00",
      "10/12/2026  CC PAYMENT RECEIVED  2,000.00 Cr",
      "Total Amount Due: 69.00",
    ].join("\n");

    const parsed = parseCreditCardPdfText(sample);
    expect(parsed.transactions).toHaveLength(3);
    expect(parsed.transactions[0].amountMinor).toBe(-142000);
    expect(parsed.transactions[2].amountMinor).toBe(200000);
    expect(parsed.closingMinor).toBe(-6900);

    const store = makeStore();
    const imp = store.importCreditCardPdfText(sample, "Demo CC PDF");
    expect(imp.reconciled).toBe(true);
    expect(imp.imported_count).toBe(3);
  });

  it("tracks category budgets and manual expenses accurately in paise", () => {
    const store = makeStore();
    store.setCategoryBudget("Dining", 500000); // Rs 5,000
    store.addManualExpense({
      date: "2026-12-19",
      description: "Team lunch",
      category: "Dining",
      amountMinor: -400000, // Rs 4,000
    });

    const ov = store.getOverview();
    const dining = ov.spend_tracker.find((r) => r.category === "Dining");
    expect(dining).toMatchObject({
      spent_minor: 400000,
      monthly_cap_minor: 500000,
      percent_used: 80,
    });
  });

  it("computes portfolio totals, P&L, allocation shares, and cited context deterministically", () => {
    const store = makeStore();
    store.loadSyntheticPortfolio();
    const ov = store.getOverview();
    const p = ov.portfolio;

    expect(p.holdings.length).toBe(5);
    expect(p.total_invested_minor).toBeGreaterThan(0);
    expect(p.total_current_minor).toBeGreaterThan(p.total_invested_minor);
    expect(p.total_pnl_minor).toBe(p.total_current_minor - p.total_invested_minor);
    expect(p.by_asset_class.length).toBe(5);

    const ctx = store.buildPortfolioAnalystContext();
    expect(ctx).toContain("[PORT_CURRENT]");
    expect(ctx).toContain("[ASSET_EPF_PPF]");
    expect(ctx).toContain("[HOLD_");
  });
});
