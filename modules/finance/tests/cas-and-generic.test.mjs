import { afterEach, describe, expect, it } from "vitest";
import { createHubApp } from "../../../server/app.mjs";
import { FinanceStore } from "../../../server/finance/store.mjs";
import { parseCasText } from "../../../server/ingest/casParser.mjs";
import {
  parseGenericBankCsv,
  parseGenericStatementPdfText,
} from "../../../server/ingest/genericStatementParser.mjs";

const apps = [];
const stores = [];
afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
  while (stores.length > 0) stores.pop()?.close();
});

function buildTinyPdf(lines) {
  const esc = (s) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
  const streamBody =
    "BT /F1 10 Tf 30 760 Td 15 TL " +
    lines.map((l, i) => `${i > 0 ? "T* " : ""}(${esc(l)}) Tj`).join(" ") +
    " ET";
  const objs = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
    `4 0 obj << /Length ${Buffer.byteLength(streamBody, "utf-8")} >> stream\n${streamBody}\nendstream endobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(Buffer.byteLength(pdf, "utf-8"));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, "utf-8");
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, "utf-8");
}

describe("CAS PDF reader & generic bank statement importer", () => {
  it("parses an arbitrary bank CSV format via the generic fallback", () => {
    const csv = [
      "Date,Particulars,Debit,Credit,Balance",
      "01/12/2026,SALARY DEPOSIT,,80000.00,100000.00",
      "03/12/2026,SWIGGY ORDER,1250.00,,98750.00",
      "05/12/2026,RENT TRANSFER,20000.00,,78750.00",
    ].join("\n");

    const parsed = parseGenericBankCsv(csv);
    expect(parsed.format).toBe("parse-generic-statement");
    expect(parsed.transactions).toHaveLength(3);
    expect(parsed.openingMinor).toBe(2000000);
    expect(parsed.closingMinor).toBe(7875000);

    const store = FinanceStore.openInMemory();
    stores.push(store);
    const imp = store.importCsvStatement(csv, "My Bank");
    expect(imp.reconciled).toBe(true);
    expect(imp.imported_count).toBe(3);
  });

  it("infers credit/debit from running balance on generic bank PDF lines", () => {
    const text = [
      "01/12/2026  OPENING CREDIT  10000.00  50000.00",
      "02/12/2026  BIGBASKET GROCERIES  2500.00  47500.00",
      "04/12/2026  INTEREST POSTED  500.00  48000.00",
    ].join("\n");

    const parsed = parseGenericStatementPdfText(text);
    expect(parsed.transactions).toHaveLength(3);
    expect(parsed.transactions[1].amountMinor).toBe(-250000);
    expect(parsed.transactions[2].amountMinor).toBe(50000);
    expect(parsed.closingMinor).toBe(4800000);
  });

  it("parses both single-line NSDL/CDSL ISIN rows and CAMS multi-line blocks", () => {
    const casText = [
      "CONSOLIDATED ACCOUNT STATEMENT (SYNTHETIC)",
      "INF179K01XQ0  Nifty 50 Index Fund - Direct Growth  120.5  25898.00  29885.00",
      "Parag Parikh Flexi Cap Fund - Direct Plan - Growth",
      "ISIN: INF879O01027",
      "Closing Unit Balance: 250.000",
      "NAV on 15-Dec-2026: 82.40",
      "Total Cost Value: 17500.00",
      "Market Value on 15-Dec-2026: 20600.00",
      "INE002A01018  Demo Industries Equity Ltd  10  24000.00  28500.00",
    ].join("\n");

    const parsed = parseCasText(casText);
    expect(parsed.holdings.length).toBe(3);

    const nifty = parsed.holdings.find((h) => h.isin === "INF179K01XQ0");
    expect(nifty).toMatchObject({
      asset_class: "Mutual Fund",
      units: 120.5,
      invested_minor: 2589800,
      current_minor: 2988500,
      confidence: "high",
    });

    const ppfas = parsed.holdings.find((h) => h.isin === "INF879O01027");
    expect(ppfas).toMatchObject({
      asset_class: "Mutual Fund",
      units: 250,
      invested_minor: 1750000,
      current_minor: 2060000,
    });

    const eq = parsed.holdings.find((h) => h.isin === "INE002A01018");
    expect(eq?.asset_class).toBe("Equity");
  });

  it("extracts and batch-imports holdings from a synthetic CAS PDF buffer", async () => {
    const pdfBuf = buildTinyPdf([
      "SYNTHETIC CAS STATEMENT",
      "INF179K01XQ0  Demo Index Fund Direct  100.0  20000.00  24500.00",
      "INF209K01UN8  Demo Gold ETF Direct  20.0  11000.00  13200.00",
    ]);

    const app = createHubApp({ inMemory: true });
    apps.push(app);
    const res = await app.dispatchCommand("finance_parse_cas_pdf", {
      base64Pdf: pdfBuf.toString("base64"),
      password: "",
    });
    expect(res.ok).toBe(true);
    expect(res.holdings.length).toBe(2);

    const batch = await app.dispatchCommand("finance_import_holdings_batch", {
      holdings: res.holdings,
    });
    expect(batch.imported).toBe(2);

    const ov = await app.dispatchCommand("finance_overview");
    expect(ov.portfolio.holdings.length).toBe(2);
    expect(ov.portfolio.total_invested_minor).toBe(3100000);
    expect(ov.portfolio.total_current_minor).toBe(3770000);
  });
});
