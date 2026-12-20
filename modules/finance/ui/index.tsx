import { useCallback, useEffect, useState, type ChangeEvent } from "react";
import { hubInvoke } from "../../../ui/shell/api";
import { AiResponseCard } from "../../../ui/shell/AiResponseCard";
import { formatInrFromPaise } from "../../../ui/shell/format";
import {
  GatewayPreviewDialog,
  type GatewayPreviewData,
} from "../../../ui/preview/GatewayPreviewDialog";

interface FixtureInfo {
  id: string;
  label: string;
}

interface StatementRow {
  id: string;
  format: string;
  opening_minor: number;
  closing_minor: number;
  computed_closing_minor: number;
  reconciled: boolean;
  status: string;
  review_reason: string | null;
  imported_at: string;
}

interface TransactionRow {
  id: string;
  date: string;
  amount_minor: number;
  currency: string;
  description_raw: string;
  merchant: string;
  category: string;
  confidence: number;
  needs_review: boolean;
  review_reason: string | null;
}

interface RuleRow {
  id: string;
  pattern: string;
  category: string;
}

interface RecurringRow {
  id: string;
  merchant: string;
  cadence: string;
  avg_amount_minor: number;
  last_date: string;
}

interface SpendTrackerRow {
  category: string;
  spent_minor: number;
  monthly_cap_minor: number;
  percent_used: number;
}

interface HoldingRow {
  id: string;
  name: string;
  asset_class: string;
  units: number;
  avg_cost_minor: number;
  current_price_minor: number;
  invested_minor: number;
  current_minor: number;
  pnl_minor: number;
  return_pct: number;
}

interface CasCandidateHolding {
  id: string;
  selected: boolean;
  name: string;
  isin: string;
  asset_class: string;
  units: number;
  avg_cost_minor: number;
  current_price_minor: number;
  invested_minor: number;
  current_minor: number;
  confidence: "high" | "medium";
}

interface PortfolioSummary {
  asset_classes: string[];
  holdings: HoldingRow[];
  total_invested_minor: number;
  total_current_minor: number;
  total_pnl_minor: number;
  total_return_pct: number;
  by_asset_class: Array<{ asset_class: string; value_minor: number; share_pct: number }>;
}

interface FinanceOverview {
  categories: string[];
  statements: StatementRow[];
  transactions: TransactionRow[];
  review_queue: TransactionRow[];
  rules: RuleRow[];
  recurring: RecurringRow[];
  spend_tracker: SpendTrackerRow[];
  portfolio: PortfolioSummary;
  summary: {
    transaction_count: number;
    review_count: number;
    total_income_minor: number;
    total_spending_minor: number;
    net_minor: number;
    by_category: Array<{ category: string; total_minor: number }>;
    top_merchants: Array<{ merchant: string; total_minor: number }>;
  };
}

interface GatewaySendResult {
  content: string;
  tier_label: string;
  tokens_in: number;
  tokens_out: number;
  cost_inr_paise: number;
  rehydrated?: boolean;
}

type Tab = "overview" | "transactions" | "spend" | "portfolio" | "review" | "analyst";

const PORTFOLIO_ANALYST_PROMPT =
  "You are a local-first Portfolio Tracker Analyst for India. " +
  "All values, P&L, and asset allocation shares are computed in local code with citation IDs like [PORT_CURRENT], [ASSET_EQUITY], [HOLD_abcd1234]. " +
  "Never invent numbers. STRICT RULE (no advice): never say 'you should invest in X', 'buy', or 'sell'. Describe concentration and P&L objectively only.";

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const ANALYST_SYSTEM_PROMPT =
  "You are the Finance Spending Analyst for a local-first personal finance app in India. " +
  "All numbers are already computed in local code and provided with citation IDs like [SUM_SPEND], [CAT_DINING], [TX_abcd1234]. " +
  "Never invent or re-add numbers. Cite the exact bracketed ID next to every number you mention. " +
  "Describe and analyze only — never give investment, tax, or financial advice ('you should invest in X' is forbidden).";

export default function FinanceModule() {
  const [overview, setOverview] = useState<FinanceOverview | null>(null);
  const [fixtures, setFixtures] = useState<FixtureInfo[]>([]);
  const [tab, setTab] = useState<Tab>("overview");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");

  // Credit card PDF password unlock state
  const [pendingPdf, setPendingPdf] = useState<{ fileName: string; base64: string } | null>(null);
  const [pdfPassword, setPdfPassword] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);

  // Spend tracker manual expense state
  const [manualDate, setManualDate] = useState(new Date().toISOString().slice(0, 10));
  const [manualDesc, setManualDesc] = useState("");
  const [manualCat, setManualCat] = useState("Dining");
  const [manualAmt, setManualAmt] = useState("");
  const [budgetDrafts, setBudgetDrafts] = useState<Record<string, string>>({});

  // Portfolio add holding state
  const [hName, setHName] = useState("");
  const [hClass, setHClass] = useState("Mutual Fund");
  const [hUnits, setHUnits] = useState("1");
  const [hAvgCost, setHAvgCost] = useState("");
  const [hCurPrice, setHCurPrice] = useState("");
  const [portfolioAnswer, setPortfolioAnswer] = useState<{ meta: string; content: string } | null>(null);
  const [analystTarget, setAnalystTarget] = useState<"spending" | "portfolio">("spending");

  // CAS PDF reader state (Portfolio tab)
  const [pendingCas, setPendingCas] = useState<{ fileName: string; base64: string } | null>(null);
  const [casPassword, setCasPassword] = useState("");
  const [casBusy, setCasBusy] = useState(false);
  const [casWarning, setCasWarning] = useState<string | null>(null);
  const [casPreviewText, setCasPreviewText] = useState<string | null>(null);
  const [showCasText, setShowCasText] = useState(false);
  const [casCandidates, setCasCandidates] = useState<CasCandidateHolding[]>([]);

  // Spending Analyst state
  const [question, setQuestion] = useState(
    "What are my top spending categories and any recurring subscriptions?"
  );
  const [provider, setProvider] = useState<"local" | "mock">("local");
  const [baseUrl, setBaseUrl] = useState("http://localhost:3001/v1");
  const [model, setModel] = useState("llama3");
  const [keyId, setKeyId] = useState("provider:freellmapi");
  const [preview, setPreview] = useState<GatewayPreviewData | null>(null);
  const [sending, setSending] = useState(false);
  const [analystAnswer, setAnalystAnswer] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [ov, fx] = await Promise.all([
        hubInvoke<FinanceOverview>("finance_overview"),
        hubInvoke<FixtureInfo[]>("finance_list_fixtures"),
      ]);
      setOverview(ov);
      setFixtures(fx);
    } catch (err) {
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleImportFixture(fixtureId: string) {
    setError(null);
    setNotice("Importing synthetic statement…");
    try {
      const res = await hubInvoke<{
        duplicate: boolean;
        reconciled: boolean;
        imported_count: number;
        review_count: number;
        review_reason?: string | null;
      }>("finance_import_fixture", { fixtureId });
      if (res.duplicate) {
        setNotice(`Statement '${fixtureId}' was already imported (deduplicated by SHA-256 hash).`);
      } else if (res.reconciled) {
        setNotice(`Imported ${res.imported_count} transaction(s) — balance reconciled ✓`);
      } else {
        setNotice(
          `Imported ${res.imported_count} transaction(s) — routed ${res.review_count} row(s) to Review Queue: ${res.review_reason ?? "check details"}`
        );
        setTab("review");
      }
      await loadData();
    } catch (err) {
      setError(String(err));
      setNotice(null);
    }
  }

  async function runCcPdfImport(fileName: string, base64Pdf: string, password = "") {
    setPdfBusy(true);
    setError(null);
    try {
      const res = await hubInvoke<{
        ok: boolean;
        needs_password?: boolean;
        error?: string;
        duplicate?: boolean;
        reconciled?: boolean;
        imported_count?: number;
        review_count?: number;
        review_reason?: string | null;
      }>("finance_import_cc_pdf", {
        base64Pdf,
        password,
        accountName: fileName.replace(/\.pdf$/i, ""),
      });
      if (!res.ok) {
        if (res.needs_password) {
          setPendingPdf({ fileName, base64: base64Pdf });
          setNotice(res.error ?? "This credit card PDF is password-protected.");
          return;
        }
        setPendingPdf(null);
        setError(res.error ?? "Failed to read credit card PDF.");
        return;
      }
      setPendingPdf(null);
      setPdfPassword("");
      if (res.duplicate) {
        setNotice(`Credit card PDF '${fileName}' was already imported.`);
      } else if (res.reconciled) {
        setNotice(`Parsed credit card PDF locally: ${res.imported_count} transaction(s), reconciled ✓`);
      } else {
        setNotice(
          `Credit card PDF '${fileName}': imported ${res.imported_count ?? 0} row(s). ${res.review_reason ?? "Check Review Queue."}`
        );
        if ((res.review_count ?? 0) > 0) setTab("review");
      }
      await loadData();
    } catch (err) {
      setError(String(err));
    } finally {
      setPdfBusy(false);
    }
  }

  async function handleFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      if (/\.pdf$/i.test(file.name)) {
        const base64 = arrayBufferToBase64(await file.arrayBuffer());
        await runCcPdfImport(file.name, base64, "");
        return;
      }
      const csvText = await file.text();
      const res = await hubInvoke<{
        duplicate: boolean;
        reconciled: boolean;
        imported_count: number;
        review_count: number;
        review_reason?: string | null;
      }>("finance_import_csv", { csvText, accountName: file.name.replace(/\.csv$/i, "") });
      if (res.duplicate) {
        setNotice("This file was already imported (matching SHA-256 hash).");
      } else if (res.reconciled) {
        setNotice(`Parsed locally: ${res.imported_count} transaction(s), reconciled ✓`);
      } else {
        setNotice(
          `Parsed locally: ${res.imported_count} transaction(s), ${res.review_count} routed to Review Queue.`
        );
        setTab("review");
      }
      await loadData();
    } catch (err) {
      setError(String(err));
    } finally {
      e.target.value = "";
    }
  }

  async function handleSaveBudget(category: string, rupeesStr: string) {
    const capMinor = Math.max(0, Math.round((Number(rupeesStr) || 0) * 100));
    setError(null);
    try {
      await hubInvoke("finance_set_budget", { category, monthlyCapMinor: capMinor });
      setNotice(`Saved monthly budget for ${category}.`);
      await loadData();
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleAddManualExpense() {
    const rupees = Number(manualAmt);
    if (!manualDesc.trim() || !Number.isFinite(rupees) || rupees <= 0) return;
    const isIncome = manualCat === "Income";
    const amountMinor = Math.round(rupees * 100) * (isIncome ? 1 : -1);
    try {
      await hubInvoke("finance_add_manual_expense", {
        date: manualDate,
        description: manualDesc.trim(),
        category: manualCat,
        amountMinor,
      });
      setManualDesc("");
      setManualAmt("");
      setNotice(`Added manual ${isIncome ? "income" : "expense"} to finance.db.`);
      await loadData();
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleAddHolding() {
    const avgCostMinor = Math.round((Number(hAvgCost) || 0) * 100);
    const curPriceMinor = Math.round((Number(hCurPrice) || 0) * 100);
    const units = Number(hUnits) || 0;
    if (!hName.trim() || units <= 0 || avgCostMinor < 0 || curPriceMinor < 0) return;
    try {
      await hubInvoke("finance_upsert_holding", {
        name: hName.trim(),
        asset_class: hClass,
        units,
        avg_cost_minor: avgCostMinor,
        current_price_minor: curPriceMinor,
      });
      setHName("");
      setHUnits("1");
      setHAvgCost("");
      setHCurPrice("");
      setNotice("Saved holding to finance.db.");
      await loadData();
    } catch (err) {
      setError(String(err));
    }
  }

  async function runCasPdfImport(fileName: string, base64Pdf: string, password = "") {
    setCasBusy(true);
    setError(null);
    setCasWarning(null);
    try {
      const res = await hubInvoke<{
        ok: boolean;
        needs_password?: boolean;
        error?: string;
        pages?: number;
        scanned_likely?: boolean;
        holdings?: Array<{
          id: string;
          name: string;
          isin: string;
          asset_class: string;
          units: number;
          avg_cost_minor: number;
          current_price_minor: number;
          invested_minor: number;
          current_minor: number;
          confidence?: "high" | "medium";
        }>;
        preview_text?: string;
        warning?: string | null;
      }>("finance_parse_cas_pdf", { base64Pdf, password });

      if (!res.ok) {
        if (res.needs_password) {
          setPendingCas({ fileName, base64: base64Pdf });
          setCasWarning(res.error ?? "This CAS PDF is password-protected.");
          return;
        }
        setPendingCas(null);
        setError(res.error ?? "Failed to read CAS PDF.");
        return;
      }

      setPendingCas(null);
      setCasPassword("");
      setCasPreviewText(res.preview_text ?? "");
      setCasWarning(res.warning ?? null);
      const rows: CasCandidateHolding[] = (res.holdings ?? []).map((h, i) => ({
        ...h,
        id: `cas-${Date.now()}-${i}`,
        confidence: h.confidence ?? "medium",
        selected: true,
      }));
      setCasCandidates(rows);
      setNotice(
        rows.length > 0
          ? `Extracted ${rows.length} holding(s) from '${fileName}' (${res.pages ?? 1} page(s)) locally. Review before importing.`
          : `Read '${fileName}' locally (${res.pages ?? 1} page(s)).`
      );
    } catch (err) {
      setError(`CAS PDF import failed: ${String(err)}`);
    } finally {
      setCasBusy(false);
    }
  }

  async function handleCasFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setCasCandidates([]);
    setCasPreviewText(null);
    setCasWarning(null);
    try {
      const base64 = arrayBufferToBase64(await file.arrayBuffer());
      await runCasPdfImport(file.name, base64, "");
    } finally {
      e.target.value = "";
    }
  }

  async function handleImportSelectedCas() {
    const chosen = casCandidates.filter((c) => c.selected);
    if (chosen.length === 0) return;
    try {
      await hubInvoke("finance_import_holdings_batch", { holdings: chosen });
      setCasCandidates([]);
      setCasPreviewText(null);
      setCasWarning(null);
      setNotice(`Imported ${chosen.length} holding(s) from CAS into finance.db.`);
      await loadData();
    } catch (err) {
      setError(`Failed to save CAS holdings: ${String(err)}`);
    }
  }

  async function handleLoadSamplePortfolio() {
    try {
      await hubInvoke("finance_load_sample_portfolio");
      setNotice("Loaded synthetic portfolio holdings.");
      await loadData();
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleAskPortfolioAnalyst(providerOverride?: "local" | "mock") {
    const chosen = providerOverride ?? provider;
    setError(null);
    setAnalystTarget("portfolio");
    try {
      const context = await hubInvoke<string>("finance_portfolio_analyst_context");
      let chosenModel = chosen === "mock" ? "mock-small-v1" : model;
      if (chosen === "local") {
        try {
          const models = await hubInvoke<Array<{ id: string }>>("local_list_models", { keyId, baseUrl });
          if (models.length > 0 && !models.some((m) => m.id === chosenModel)) {
            chosenModel = models[0].id;
            setModel(chosenModel);
          }
        } catch {
          // Gateway reports endpoint errors.
        }
      }
      const p = await hubInvoke<GatewayPreviewData>("gateway_prepare", {
        input: {
          module: "finance",
          agent: "portfolio-analyst",
          provider: chosen,
          model: chosenModel,
          base_url: chosen === "local" ? baseUrl : null,
          key_id: chosen === "local" ? keyId : null,
          system_prompt: PORTFOLIO_ANALYST_PROMPT,
          retrieved_context: context,
          user_message: "Summarize my asset allocation concentration and unrealized P&L using exact citation IDs (no investment advice).",
          max_tokens: 550,
          redact: true,
        },
      });
      if (providerOverride) setProvider(providerOverride);
      setPreview(p);
    } catch (err) {
      setError(`Portfolio preview failed: ${String(err)}`);
    }
  }

  async function handleCategoryChange(txId: string, category: string) {
    setError(null);
    try {
      await hubInvoke("finance_update_category", { txId, category, saveRule: true });
      setNotice(`Updated category to '${category}' and saved merchant rule.`);
      await loadData();
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleApprove(txId: string) {
    setError(null);
    try {
      await hubInvoke("finance_approve_review", { txId });
      await loadData();
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleReset() {
    await hubInvoke("finance_reset_demo");
    setAnalystAnswer(null);
    setPortfolioAnswer(null);
    setPreview(null);
    setNotice("Finance demo data cleared.");
    await loadData();
  }

  async function handleAskAnalyst(providerOverride?: "local" | "mock") {
    const chosen = providerOverride ?? provider;
    setError(null);
    setAnalystAnswer(null);
    setAnalystTarget("spending");
    try {
      const context = await hubInvoke<string>("finance_analyst_context");
      let chosenModel = chosen === "mock" ? "mock-small-v1" : model;
      if (chosen === "local") {
        try {
          const models = await hubInvoke<Array<{ id: string }>>("local_list_models", {
            keyId,
            baseUrl,
          });
          if (models.length > 0 && !models.some((m) => m.id === chosenModel)) {
            chosenModel = models[0].id;
            setModel(chosenModel);
          }
        } catch {
          // Proceed with configured model; gateway will surface any endpoint error.
        }
      }

      const p = await hubInvoke<GatewayPreviewData>("gateway_prepare", {
        input: {
          module: "finance",
          agent: "spending-analyst",
          provider: chosen,
          model: chosenModel,
          base_url: chosen === "local" ? baseUrl : null,
          key_id: chosen === "local" ? keyId : null,
          system_prompt: ANALYST_SYSTEM_PROMPT,
          retrieved_context: context,
          user_message: question,
          redact: true,
        },
      });
      if (providerOverride) setProvider(providerOverride);
      setPreview(p);
    } catch (err) {
      setError(`Analyst preview failed: ${String(err)}`);
    }
  }

  async function handleSendAnalyst(editedPayload?: string) {
    if (!preview) return;
    setSending(true);
    setError(null);
    try {
      const res = await hubInvoke<GatewaySendResult>("gateway_send_approved", {
        approvalId: preview.approval_id,
        editedPayload,
      });
      const meta = `${res.tier_label} · ${res.tokens_in}→${res.tokens_out} tokens · ${formatInrFromPaise(res.cost_inr_paise)}`;
      if (analystTarget === "portfolio") {
        setPortfolioAnswer({ meta, content: res.content });
      } else {
        setAnalystAnswer(JSON.stringify({ meta, content: res.content }));
      }
      setPreview(null);
    } catch (err) {
      setError(`Analyst send failed: ${String(err)}`);
    } finally {
      setSending(false);
    }
  }

  const filteredTx = (overview?.transactions ?? []).filter((tx) => {
    const matchesCat = !categoryFilter || tx.category === categoryFilter;
    const q = search.trim().toLowerCase();
    const matchesQ =
      !q ||
      tx.description_raw.toLowerCase().includes(q) ||
      tx.merchant.toLowerCase().includes(q);
    return matchesCat && matchesQ;
  });

  const maxCat = Math.max(
    1,
    ...(overview?.summary.by_category.map((c) => c.total_minor) ?? [1])
  );

  return (
    <div style={{ padding: 24, maxWidth: 1020, fontFamily: "sans-serif" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <div>
          <h1 style={{ margin: 0 }}>Finance</h1>
          <p style={{ margin: "4px 0 0", color: "#555", fontSize: 13 }}>
            Local-only CSV parsing, integer paise math, balance reconciliation, and cited AI analysis.
          </p>
        </div>
        {overview && overview.summary.transaction_count > 0 && (
          <button onClick={() => void handleReset()} style={{ fontSize: 12 }}>
            Reset data
          </button>
        )}
      </div>

      {/* Generic Statement Import Bar (auto-detects bank / card format by content signature) */}
      <div
        style={{
          marginTop: 16,
          padding: 14,
          borderRadius: 12,
          background: "#f8fafc",
          border: "1.5px dashed var(--pop-primary)",
          display: "flex",
          gap: 12,
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <div>
          <strong style={{ fontSize: 13.5 }}>Upload Bank or Credit Card Statement</strong>
          <div style={{ fontSize: 12, color: "#464554", marginTop: 2 }}>
            Supports CSV or digital PDF (auto-detects savings, card, or generic statements locally — password-protected PDFs supported).
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <label style={{ cursor: "pointer" }}>
            <span
              style={{
                display: "inline-block",
                padding: "8px 16px",
                borderRadius: 999,
                background: "var(--pop-primary)",
                color: "#fff",
                fontSize: 12.5,
                fontWeight: 700,
              }}
            >
              {pdfBusy ? "Reading statement…" : "Upload Statement (CSV / PDF)"}
            </span>
            <input
              type="file"
              accept=".csv,.txt,.pdf"
              onChange={(e) => void handleFileUpload(e)}
              disabled={pdfBusy}
              style={{ display: "none" }}
            />
          </label>
          {fixtures.length > 0 && (
            <select
              aria-label="Load synthetic sample statement"
              defaultValue=""
              onChange={(e) => {
                const id = e.target.value;
                if (id) {
                  void handleImportFixture(id);
                  e.target.value = "";
                }
              }}
              style={{ fontSize: 12, padding: "6px 10px" }}
            >
              <option value="">Try sample data…</option>
              {fixtures.map((fx) => (
                <option key={fx.id} value={fx.id}>
                  {fx.label}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {pendingPdf && (
        <div
          style={{
            marginTop: 10,
            padding: 12,
            borderRadius: 10,
            background: "#FFD9E4",
            color: "#3E0022",
            display: "flex",
            gap: 8,
            flexWrap: "wrap",
            alignItems: "center",
            fontSize: 12.5,
          }}
        >
          <span>
            <strong>{pendingPdf.fileName}</strong> is password-protected (not saved after unlocking):
          </span>
          <input
            type="password"
            placeholder="PDF password"
            value={pdfPassword}
            onChange={(e) => setPdfPassword(e.target.value)}
            style={{ width: 170 }}
          />
          <button
            className="pop-btn-primary"
            onClick={() => void runCcPdfImport(pendingPdf.fileName, pendingPdf.base64, pdfPassword)}
            disabled={!pdfPassword || pdfBusy}
          >
            Unlock &amp; Import
          </button>
          <button
            onClick={() => {
              setPendingPdf(null);
              setPdfPassword("");
            }}
          >
            Cancel
          </button>
        </div>
      )}

      {notice && (
        <div
          style={{
            marginTop: 10,
            padding: "8px 12px",
            borderRadius: 6,
            background: "#eff6ff",
            border: "1px solid #93c5fd",
            fontSize: 13,
          }}
        >
          {notice}
        </div>
      )}
      {error && (
        <div
          style={{
            marginTop: 10,
            padding: "8px 12px",
            borderRadius: 6,
            background: "#fef2f2",
            border: "1px solid #fca5a5",
            fontSize: 13,
            color: "#991b1b",
          }}
        >
          {error}
        </div>
      )}

      {/* KPI cards — Option C Pop-Color Studio */}
      {overview && (
        <div className="pop-kpi-grid">
          <div className="pop-kpi-tile pop-kpi-cobalt">
            <div className="pop-kpi-label">Total Spending</div>
            <div className="pop-kpi-value">{formatInrFromPaise(overview.summary.total_spending_minor)}</div>
          </div>
          <div className="pop-kpi-tile pop-kpi-emerald">
            <div className="pop-kpi-label">Total Income</div>
            <div className="pop-kpi-value">{formatInrFromPaise(overview.summary.total_income_minor)}</div>
          </div>
          <div className="pop-kpi-tile pop-kpi-neutral">
            <div className="pop-kpi-label">Net Cashflow</div>
            <div className="pop-kpi-value" style={{ color: overview.summary.net_minor >= 0 ? "#00442D" : "#BA1A1A" }}>
              {overview.summary.net_minor >= 0 ? "+" : ""}
              {formatInrFromPaise(overview.summary.net_minor)}
            </div>
          </div>
          <div className={`pop-kpi-tile ${overview.summary.review_count > 0 ? "pop-kpi-magenta" : "pop-kpi-neutral"}`}>
            <div className="pop-kpi-label">Review Queue</div>
            <div className="pop-kpi-value">{overview.summary.review_count} items</div>
          </div>
        </div>
      )}

      {/* Signature stacked category spending meter */}
      {overview && overview.summary.by_category.length > 0 && (
        <div className="pop-meter-card" style={{ marginTop: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 13 }}>Category Spending Meter</strong>
            <span style={{ fontFamily: "var(--pop-font-mono)", fontSize: 12, color: "#2A14B4", fontWeight: 700 }}>
              {formatInrFromPaise(overview.summary.total_spending_minor)}
            </span>
          </div>
          <div className="pop-meter-bar" role="img" aria-label="Category spending breakdown">
            {overview.summary.by_category.map((c, idx) => {
              const palette = ["#2A14B4", "#B4136D", "#00442D", "#BA1A1A", "#5B46D9", "#D9468F"];
              const pct = (c.total_minor / Math.max(1, overview.summary.total_spending_minor)) * 100;
              return (
                <div
                  key={c.category}
                  title={`${c.category}: ${formatInrFromPaise(c.total_minor)}`}
                  style={{ width: `${Math.max(2, pct)}%`, background: palette[idx % palette.length], height: "100%" }}
                />
              );
            })}
          </div>
          <div className="pop-meter-legend">
            {overview.summary.by_category.map((c, idx) => {
              const palette = ["#2A14B4", "#B4136D", "#00442D", "#BA1A1A", "#5B46D9", "#D9468F"];
              return (
                <span key={c.category}>
                  <span className="pop-meter-dot" style={{ background: palette[idx % palette.length] }} />
                  {c.category} <strong>{formatInrFromPaise(c.total_minor)}</strong>
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Tabs */}
      <div style={{ display: "flex", gap: 6, marginTop: 18, borderBottom: "1px solid #ddd", flexWrap: "wrap" }}>
        {(
          [
            ["overview", "Overview"],
            ["transactions", `Transactions (${overview?.summary.transaction_count ?? 0})`],
            ["spend", "Spend Tracker"],
            ["portfolio", `Portfolio (${overview?.portfolio.holdings.length ?? 0})`],
            ["review", `Review Queue (${overview?.summary.review_count ?? 0})`],
            ["analyst", "Spending Analyst (AI)"],
          ] as Array<[Tab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            style={{
              padding: "8px 14px",
              border: "none",
              borderBottom: tab === id ? "2px solid #2563eb" : "2px solid transparent",
              background: "transparent",
              fontWeight: tab === id ? 600 : 400,
              cursor: "pointer",
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Empty prompt */}
      {overview &&
      overview.summary.transaction_count === 0 &&
      tab !== "analyst" &&
      tab !== "portfolio" &&
      tab !== "spend" ? (
        <div style={{ padding: 28, textAlign: "center", color: "#555" }}>
          <p style={{ marginBottom: 12 }}>
            No statements imported yet. Try one of the synthetic sample buttons above to test HDFC &amp; ICICI parsing and reconciliation.
          </p>
        </div>
      ) : (
        <div style={{ marginTop: 16 }}>
          {tab === "overview" && overview && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20 }}>
              <div>
                <h3 style={{ fontSize: 14, marginTop: 0 }}>Spending by category</h3>
                {overview.summary.by_category.length === 0 ? (
                  <p style={{ fontSize: 13, color: "#666" }}>No expenses yet.</p>
                ) : (
                  overview.summary.by_category.map((c) => (
                    <div key={c.category} style={{ marginBottom: 8 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }}>
                        <span>{c.category}</span>
                        <strong>{formatInrFromPaise(c.total_minor)}</strong>
                      </div>
                      <div style={{ height: 8, background: "#e2e8f0", borderRadius: 4, marginTop: 3 }}>
                        <div
                          style={{
                            width: `${Math.round((c.total_minor / maxCat) * 100)}%`,
                            height: "100%",
                            background: "#2563eb",
                            borderRadius: 4,
                          }}
                        />
                      </div>
                    </div>
                  ))
                )}

                <h3 style={{ fontSize: 14, marginTop: 20 }}>Recurring / subscriptions</h3>
                {overview.recurring.length === 0 ? (
                  <p style={{ fontSize: 13, color: "#666" }}>None detected yet.</p>
                ) : (
                  <ul style={{ paddingLeft: 18, fontSize: 13, margin: 0 }}>
                    {overview.recurring.map((r) => (
                      <li key={r.id}>
                        {r.merchant} — {formatInrFromPaise(r.avg_amount_minor)} ({r.cadence})
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div>
                <h3 style={{ fontSize: 14, marginTop: 0 }}>Imported statements</h3>
                {overview.statements.map((s) => (
                  <div
                    key={s.id}
                    style={{
                      padding: 10,
                      borderRadius: 6,
                      border: `1px solid ${s.reconciled ? "#86efac" : "#fcd34d"}`,
                      background: s.reconciled ? "#f0fdf4" : "#fffbeb",
                      marginBottom: 8,
                      fontSize: 12,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between" }}>
                      <strong>{s.format}</strong>
                      <span>{s.reconciled ? "Reconciled ✓" : "Needs review"}</span>
                    </div>
                    <div style={{ color: "#444", marginTop: 4 }}>
                      Open: {formatInrFromPaise(s.opening_minor)} · Stated close:{" "}
                      {formatInrFromPaise(s.closing_minor)} · Computed:{" "}
                      {formatInrFromPaise(s.computed_closing_minor)}
                    </div>
                    {s.review_reason && (
                      <div style={{ color: "#92400e", marginTop: 4 }}>{s.review_reason}</div>
                    )}
                  </div>
                ))}

                <h3 style={{ fontSize: 14, marginTop: 20 }}>Top merchants</h3>
                <ul style={{ paddingLeft: 18, fontSize: 13, margin: 0 }}>
                  {overview.summary.top_merchants.map((m) => (
                    <li key={m.merchant}>
                      {m.merchant}: <strong>{formatInrFromPaise(m.total_minor)}</strong>
                    </li>
                  ))}
                </ul>

                {overview.rules.length > 0 && (
                  <>
                    <h3 style={{ fontSize: 14, marginTop: 20 }}>Learned rules ({overview.rules.length})</h3>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {overview.rules.map((r) => (
                        <span
                          key={r.id}
                          style={{
                            fontSize: 11,
                            padding: "2px 6px",
                            borderRadius: 4,
                            background: "#e0e7ff",
                          }}
                        >
                          {r.pattern} → {r.category}
                        </span>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {tab === "transactions" && overview && (
            <div>
              <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
                <input
                  placeholder="Search merchant or narration…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  style={{ padding: 6, minWidth: 240 }}
                />
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  style={{ padding: 6 }}
                >
                  <option value="">All categories</option>
                  {overview.categories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                <thead>
                  <tr style={{ textAlign: "left", borderBottom: "2px solid #ddd" }}>
                    <th style={{ padding: 6 }}>Date</th>
                    <th style={{ padding: 6 }}>Description</th>
                    <th style={{ padding: 6 }}>Merchant</th>
                    <th style={{ padding: 6 }}>Category (saves rule)</th>
                    <th style={{ padding: 6, textAlign: "right" }}>Amount</th>
                    <th style={{ padding: 6 }}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTx.map((tx) => (
                    <tr key={tx.id} style={{ borderBottom: "1px solid #eee" }}>
                      <td style={{ padding: 6, whiteSpace: "nowrap" }}>{tx.date}</td>
                      <td style={{ padding: 6 }}>{tx.description_raw}</td>
                      <td style={{ padding: 6 }}>{tx.merchant}</td>
                      <td style={{ padding: 6 }}>
                        <select
                          value={tx.category}
                          onChange={(e) => void handleCategoryChange(tx.id, e.target.value)}
                        >
                          {overview.categories.map((cat) => (
                            <option key={cat} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td
                        style={{
                          padding: 6,
                          textAlign: "right",
                          whiteSpace: "nowrap",
                          color: tx.amount_minor >= 0 ? "#166534" : "#111",
                        }}
                      >
                        {formatInrFromPaise(tx.amount_minor)}
                      </td>
                      <td style={{ padding: 6, fontSize: 11 }}>
                        {tx.needs_review ? "Needs review" : "OK"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {tab === "spend" && overview && (
            <div style={{ display: "grid", gap: 18 }}>
              <div
                style={{
                  padding: 14,
                  borderRadius: 12,
                  background: "var(--pop-surface-low)",
                  border: "1.5px solid var(--pop-outline-variant)",
                }}
              >
                <h3 style={{ fontSize: 14, margin: "0 0 10px" }}>Quick manual expense / income</h3>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
                  <label style={{ fontSize: 11 }}>Date<br /><input type="date" value={manualDate} onChange={(e) => setManualDate(e.target.value)} /></label>
                  <label style={{ fontSize: 11 }}>Description<br /><input placeholder="e.g. Auto / Chai / Bonus" value={manualDesc} onChange={(e) => setManualDesc(e.target.value)} style={{ width: 190 }} /></label>
                  <label style={{ fontSize: 11 }}>Category<br />
                    <select value={manualCat} onChange={(e) => setManualCat(e.target.value)}>
                      {overview.categories.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                  <label style={{ fontSize: 11 }}>Amount (₹)<br /><input type="number" min={1} step="1" value={manualAmt} onChange={(e) => setManualAmt(e.target.value)} style={{ width: 100 }} /></label>
                  <button className="pop-btn-primary" onClick={() => void handleAddManualExpense()}>Add entry</button>
                </div>
              </div>

              <div>
                <h3 style={{ fontSize: 14, margin: "0 0 10px" }}>Monthly budget tracker by category</h3>
                <div style={{ display: "grid", gap: 8 }}>
                  {overview.spend_tracker.map((row) => {
                    const draftVal =
                      budgetDrafts[row.category] ??
                      (row.monthly_cap_minor > 0 ? String(row.monthly_cap_minor / 100) : "");
                    const barColor =
                      row.monthly_cap_minor === 0
                        ? "#2A14B4"
                        : row.percent_used >= 100
                          ? "#BA1A1A"
                          : row.percent_used >= 80
                            ? "#B4136D"
                            : "#00442D";
                    return (
                      <div
                        key={row.category}
                        style={{
                          padding: 10,
                          borderRadius: 10,
                          border: "1.5px solid var(--pop-outline-variant)",
                          background: "#fff",
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 13 }}>
                          <span>
                            <strong>{row.category}</strong> · Spent{" "}
                            <strong style={{ fontFamily: "var(--pop-font-mono)" }}>
                              {formatInrFromPaise(row.spent_minor)}
                            </strong>
                            {row.monthly_cap_minor > 0 && (
                              <span style={{ color: "#464554" }}>
                                {" "}
                                / {formatInrFromPaise(row.monthly_cap_minor)} ({row.percent_used}%)
                              </span>
                            )}
                          </span>
                          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                            <input
                              type="number"
                              min={0}
                              placeholder="Cap ₹"
                              aria-label={`${row.category} monthly cap`}
                              value={draftVal}
                              onChange={(e) =>
                                setBudgetDrafts((prev) => ({ ...prev, [row.category]: e.target.value }))
                              }
                              style={{ width: 95, padding: "4px 8px" }}
                            />
                            <button onClick={() => void handleSaveBudget(row.category, draftVal)}>
                              Save
                            </button>
                          </div>
                        </div>
                        <div style={{ height: 8, borderRadius: 999, background: "#EEEDF4", marginTop: 8, overflow: "hidden" }}>
                          <div
                            style={{
                              height: "100%",
                              width: `${Math.min(100, row.monthly_cap_minor > 0 ? row.percent_used : row.spent_minor > 0 ? 15 : 0)}%`,
                              background: barColor,
                            }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {tab === "portfolio" && overview && (
            <div style={{ display: "grid", gap: 16 }}>
              {/* CAS PDF Reader (CAMS / KFintech / NSDL / CDSL — password-protected supported) */}
              <div
                style={{
                  padding: 14,
                  borderRadius: 12,
                  background: "var(--pop-surface-low)",
                  border: "1.5px dashed var(--pop-secondary)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 12,
                  flexWrap: "wrap",
                }}
              >
                <div>
                  <strong style={{ fontSize: 13.5 }}>Import CAS Statement (PDF)</strong>
                  <div style={{ fontSize: 12, color: "#464554", marginTop: 2 }}>
                    Reads CAMS / KFintech / NSDL / CDSL CAS PDFs 100% locally in memory. Password-protected PDFs unlock locally (password never saved).
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <label style={{ cursor: "pointer" }}>
                    <span
                      style={{
                        display: "inline-block",
                        padding: "8px 16px",
                        borderRadius: 999,
                        background: "var(--pop-secondary)",
                        color: "#fff",
                        fontSize: 12.5,
                        fontWeight: 700,
                      }}
                    >
                      {casBusy ? "Reading CAS…" : "Upload CAS PDF"}
                    </span>
                    <input
                      type="file"
                      accept=".pdf"
                      onChange={(e) => void handleCasFileUpload(e)}
                      disabled={casBusy}
                      style={{ display: "none" }}
                    />
                  </label>
                  <button onClick={() => void handleLoadSamplePortfolio()}>
                    Load sample portfolio
                  </button>
                </div>
              </div>

              {pendingCas && (
                <div
                  style={{
                    padding: 12,
                    borderRadius: 10,
                    background: "#FFD9E4",
                    color: "#3E0022",
                    display: "flex",
                    gap: 8,
                    flexWrap: "wrap",
                    alignItems: "center",
                    fontSize: 12.5,
                  }}
                >
                  <span>
                    <strong>{pendingCas.fileName}</strong> is password-protected (e.g. PAN uppercase or email password — never saved):
                  </span>
                  <input
                    type="password"
                    placeholder="CAS PDF password"
                    value={casPassword}
                    onChange={(e) => setCasPassword(e.target.value)}
                    style={{ width: 170 }}
                  />
                  <button
                    className="pop-btn-secondary"
                    onClick={() => void runCasPdfImport(pendingCas.fileName, pendingCas.base64, casPassword)}
                    disabled={!casPassword || casBusy}
                  >
                    Unlock CAS locally
                  </button>
                  <button
                    onClick={() => {
                      setPendingCas(null);
                      setCasPassword("");
                      setCasWarning(null);
                    }}
                  >
                    Cancel
                  </button>
                </div>
              )}

              {casWarning && !pendingCas && (
                <div style={{ padding: 10, borderRadius: 8, background: "#fffbeb", border: "1px solid #fcd34d", fontSize: 12.5, color: "#92400e" }}>
                  {casWarning}
                </div>
              )}

              {casCandidates.length > 0 && (
                <div
                  style={{
                    padding: 14,
                    borderRadius: 12,
                    border: "2px solid var(--pop-secondary)",
                    background: "#fff",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                    <strong style={{ fontSize: 14 }}>
                      Review extracted CAS holdings ({casCandidates.filter((c) => c.selected).length}/{casCandidates.length} selected)
                    </strong>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button className="pop-btn-secondary" onClick={() => void handleImportSelectedCas()}>
                        Import selected
                      </button>
                      <button
                        onClick={() => {
                          setCasCandidates([]);
                          setCasPreviewText(null);
                          setCasWarning(null);
                        }}
                      >
                        Discard
                      </button>
                    </div>
                  </div>
                  <div style={{ display: "grid", gap: 6 }}>
                    {casCandidates.map((c) => (
                      <div
                        key={c.id}
                        style={{
                          display: "grid",
                          gridTemplateColumns: "auto 2fr 1fr 0.7fr 0.85fr 0.85fr",
                          gap: 6,
                          alignItems: "center",
                          fontSize: 12,
                          padding: 6,
                          borderRadius: 8,
                          background: c.selected ? "var(--pop-surface-low)" : "#fff",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={c.selected}
                          onChange={() =>
                            setCasCandidates((prev) =>
                              prev.map((x) => (x.id === c.id ? { ...x, selected: !x.selected } : x))
                            )
                          }
                        />
                        <input
                          value={c.name}
                          onChange={(e) =>
                            setCasCandidates((prev) =>
                              prev.map((x) => (x.id === c.id ? { ...x, name: e.target.value } : x))
                            )
                          }
                        />
                        <select
                          value={c.asset_class}
                          onChange={(e) =>
                            setCasCandidates((prev) =>
                              prev.map((x) => (x.id === c.id ? { ...x, asset_class: e.target.value } : x))
                            )
                          }
                        >
                          {overview.portfolio.asset_classes.map((ac) => (
                            <option key={ac} value={ac}>{ac}</option>
                          ))}
                        </select>
                        <input
                          type="number"
                          step="0.001"
                          aria-label="Units"
                          value={c.units}
                          onChange={(e) =>
                            setCasCandidates((prev) =>
                              prev.map((x) => (x.id === c.id ? { ...x, units: Number(e.target.value) || 0 } : x))
                            )
                          }
                        />
                        <input
                          type="number"
                          step="0.01"
                          aria-label="Avg cost INR"
                          value={Number((c.avg_cost_minor / 100).toFixed(2))}
                          onChange={(e) =>
                            setCasCandidates((prev) =>
                              prev.map((x) =>
                                x.id === c.id ? { ...x, avg_cost_minor: Math.round((Number(e.target.value) || 0) * 100) } : x
                              )
                            )
                          }
                        />
                        <input
                          type="number"
                          step="0.01"
                          aria-label="Current price INR"
                          value={Number((c.current_price_minor / 100).toFixed(2))}
                          onChange={(e) =>
                            setCasCandidates((prev) =>
                              prev.map((x) =>
                                x.id === c.id ? { ...x, current_price_minor: Math.round((Number(e.target.value) || 0) * 100) } : x
                              )
                            )
                          }
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {casPreviewText && (
                <div>
                  <button onClick={() => setShowCasText((v) => !v)} style={{ fontSize: 12 }}>
                    {showCasText ? "Hide extracted CAS text" : "Show extracted CAS text"}
                  </button>
                  {showCasText && (
                    <pre
                      style={{
                        marginTop: 8,
                        padding: 10,
                        maxHeight: 200,
                        overflow: "auto",
                        fontSize: 11.5,
                        background: "var(--pop-surface-low)",
                        borderRadius: 8,
                        border: "1px solid var(--pop-outline-variant)",
                        whiteSpace: "pre-wrap",
                      }}
                    >
                      {casPreviewText}
                    </pre>
                  )}
                </div>
              )}

              <div style={{ fontSize: 12.5, color: "#464554" }}>
                Tracks holdings &amp; unrealized P&amp;L deterministically in integer paise. Tracking only — never investment advice.
              </div>

              <div className="pop-kpi-grid" style={{ marginTop: 0 }}>
                <div className="pop-kpi-tile pop-kpi-neutral">
                  <div className="pop-kpi-label">Invested</div>
                  <div className="pop-kpi-value">{formatInrFromPaise(overview.portfolio.total_invested_minor)}</div>
                </div>
                <div className="pop-kpi-tile pop-kpi-cobalt">
                  <div className="pop-kpi-label">Current Value</div>
                  <div className="pop-kpi-value">{formatInrFromPaise(overview.portfolio.total_current_minor)}</div>
                </div>
                <div className={`pop-kpi-tile ${overview.portfolio.total_pnl_minor >= 0 ? "pop-kpi-emerald" : "pop-kpi-magenta"}`}>
                  <div className="pop-kpi-label">Unrealized P&amp;L</div>
                  <div className="pop-kpi-value">
                    {overview.portfolio.total_pnl_minor >= 0 ? "+" : ""}
                    {formatInrFromPaise(overview.portfolio.total_pnl_minor)}
                  </div>
                </div>
                <div className="pop-kpi-tile pop-kpi-neutral">
                  <div className="pop-kpi-label">Return</div>
                  <div className="pop-kpi-value">
                    {overview.portfolio.total_return_pct >= 0 ? "+" : ""}
                    {overview.portfolio.total_return_pct}%
                  </div>
                </div>
              </div>

              {overview.portfolio.by_asset_class.length > 0 && (
                <div className="pop-meter-card" style={{ marginBottom: 0 }}>
                  <strong style={{ fontSize: 13 }}>Asset Allocation</strong>
                  <div className="pop-meter-bar">
                    {overview.portfolio.by_asset_class.map((ac, idx) => {
                      const palette = ["#2A14B4", "#00442D", "#B4136D", "#5B46D9", "#BA1A1A"];
                      return (
                        <div
                          key={ac.asset_class}
                          title={`${ac.asset_class}: ${ac.share_pct}%`}
                          style={{ width: `${Math.max(2, ac.share_pct)}%`, background: palette[idx % palette.length], height: "100%" }}
                        />
                      );
                    })}
                  </div>
                  <div className="pop-meter-legend">
                    {overview.portfolio.by_asset_class.map((ac, idx) => {
                      const palette = ["#2A14B4", "#00442D", "#B4136D", "#5B46D9", "#BA1A1A"];
                      return (
                        <span key={ac.asset_class}>
                          <span className="pop-meter-dot" style={{ background: palette[idx % palette.length] }} />
                          {ac.asset_class} <strong>{ac.share_pct}%</strong> ({formatInrFromPaise(ac.value_minor)})
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "end" }}>
                <label style={{ fontSize: 11 }}>Holding name<br /><input placeholder="e.g. Nifty 50 Index" value={hName} onChange={(e) => setHName(e.target.value)} style={{ width: 170 }} /></label>
                <label style={{ fontSize: 11 }}>Asset class<br />
                  <select value={hClass} onChange={(e) => setHClass(e.target.value)}>
                    {overview.portfolio.asset_classes.map((ac) => (
                      <option key={ac} value={ac}>{ac}</option>
                    ))}
                  </select>
                </label>
                <label style={{ fontSize: 11 }}>Units<br /><input type="number" step="0.01" style={{ width: 70 }} value={hUnits} onChange={(e) => setHUnits(e.target.value)} /></label>
                <label style={{ fontSize: 11 }}>Avg cost ₹<br /><input type="number" step="0.01" style={{ width: 95 }} value={hAvgCost} onChange={(e) => setHAvgCost(e.target.value)} /></label>
                <label style={{ fontSize: 11 }}>Current ₹<br /><input type="number" step="0.01" style={{ width: 95 }} value={hCurPrice} onChange={(e) => setHCurPrice(e.target.value)} /></label>
                <button className="pop-btn-primary" onClick={() => void handleAddHolding()}>Add holding</button>
              </div>

              {overview.portfolio.holdings.length > 0 && (
                <table style={{ width: "100%", fontSize: 13 }}>
                  <thead>
                    <tr style={{ textAlign: "left" }}>
                      <th>Name</th>
                      <th>Class</th>
                      <th style={{ textAlign: "right" }}>Units</th>
                      <th style={{ textAlign: "right" }}>Invested</th>
                      <th style={{ textAlign: "right" }}>Current</th>
                      <th style={{ textAlign: "right" }}>P&amp;L</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {overview.portfolio.holdings.map((h) => (
                      <tr key={h.id}>
                        <td><strong>{h.name}</strong></td>
                        <td><span className="studio-chip studio-chip-cobalt">{h.asset_class}</span></td>
                        <td style={{ textAlign: "right" }}>{h.units}</td>
                        <td style={{ textAlign: "right" }}>{formatInrFromPaise(h.invested_minor)}</td>
                        <td style={{ textAlign: "right" }}>{formatInrFromPaise(h.current_minor)}</td>
                        <td style={{ textAlign: "right", color: h.pnl_minor >= 0 ? "#00442D" : "#BA1A1A", fontWeight: 700 }}>
                          {h.pnl_minor >= 0 ? "+" : ""}
                          {formatInrFromPaise(h.pnl_minor)} ({h.return_pct}%)
                        </td>
                        <td>
                          <button
                            aria-label={`Remove ${h.name}`}
                            onClick={() => void hubInvoke("finance_delete_holding", { id: h.id }).then(() => loadData())}
                          >
                            ×
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                <select value={provider} onChange={(e) => setProvider(e.target.value as "local" | "mock")}>
                  <option value="local">Local (Ollama / freellmapi)</option>
                  <option value="mock">Mock Cloud (testing)</option>
                </select>
                <button
                  className="pop-btn-secondary"
                  onClick={() => void handleAskPortfolioAnalyst()}
                  disabled={overview.portfolio.holdings.length === 0}
                >
                  Analyze portfolio (no advice · via Gateway)
                </button>
              </div>

              {preview && analystTarget === "portfolio" && (
                <GatewayPreviewDialog
                  preview={preview}
                  busy={sending}
                  onSend={(edited) => void handleSendAnalyst(edited)}
                  onCancel={() => {
                    void hubInvoke("gateway_cancel", { approvalId: preview.approval_id }).catch(() => {});
                    setPreview(null);
                  }}
                  onUseLocal={() => {
                    void hubInvoke("gateway_cancel", { approvalId: preview.approval_id }).catch(() => {});
                    setPreview(null);
                    void handleAskPortfolioAnalyst("local");
                  }}
                />
              )}

              {portfolioAnswer && (
                <AiResponseCard
                  title="Portfolio Allocation Summary (Non-Advice)"
                  meta={portfolioAnswer.meta}
                  content={portfolioAnswer.content}
                />
              )}
            </div>
          )}

          {tab === "review" && overview && (
            <div>
              {overview.review_queue.length === 0 ? (
                <p style={{ color: "#166534", fontSize: 13 }}>Review Queue is empty — all rows reconciled ✓</p>
              ) : (
                overview.review_queue.map((tx) => (
                  <div
                    key={tx.id}
                    style={{
                      padding: 12,
                      marginBottom: 8,
                      borderRadius: 6,
                      border: "1px solid #fcd34d",
                      background: "#fffbeb",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 12,
                      fontSize: 13,
                    }}
                  >
                    <div>
                      <strong>{tx.date}</strong> · {tx.description_raw} ·{" "}
                      <strong>{formatInrFromPaise(tx.amount_minor)}</strong>
                      <div style={{ fontSize: 11, color: "#92400e", marginTop: 2 }}>
                        Reason: {tx.review_reason ?? "Low confidence"}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <select
                        value={tx.category}
                        onChange={(e) => void handleCategoryChange(tx.id, e.target.value)}
                      >
                        {overview.categories.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>
                      <button onClick={() => void handleApprove(tx.id)}>Approve</button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {tab === "analyst" && (
            <div style={{ maxWidth: 780 }}>
              <p style={{ fontSize: 12, color: "#555", marginTop: 0 }}>
                Sends <strong>code-computed summary totals</strong> with citation IDs through the Privacy Gateway (redaction ON, preview before send, logged in Audit Log). Analysis only — never financial advice.
              </p>
              <div style={{ display: "grid", gap: 8 }}>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", fontSize: 12 }}>
                  <label>
                    Provider{" "}
                    <select
                      value={provider}
                      onChange={(e) => setProvider(e.target.value as "local" | "mock")}
                    >
                      <option value="local">Local (Ollama / freellmapi)</option>
                      <option value="mock">Mock Cloud (testing)</option>
                    </select>
                  </label>
                  {provider === "local" && (
                    <>
                      <input
                        aria-label="Local base URL"
                        value={baseUrl}
                        onChange={(e) => setBaseUrl(e.target.value)}
                        style={{ padding: 4, width: 190 }}
                      />
                      <input
                        aria-label="Vault key id"
                        value={keyId}
                        onChange={(e) => setKeyId(e.target.value)}
                        style={{ padding: 4, width: 150 }}
                      />
                    </>
                  )}
                </div>
                <textarea
                  rows={2}
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  style={{ width: "100%", padding: 8 }}
                />
                <div>
                  <button
                    className="pop-btn-primary"
                    onClick={() => void handleAskAnalyst()}
                    disabled={!question.trim() || !overview || overview.summary.transaction_count === 0}
                  >
                    Ask via Privacy Gateway
                  </button>
                  {overview && overview.summary.transaction_count === 0 && (
                    <span style={{ fontSize: 12, color: "#666", marginLeft: 8 }}>
                      Import a synthetic statement first.
                    </span>
                  )}
                </div>
              </div>

              {preview && analystTarget === "spending" && (
                <GatewayPreviewDialog
                  preview={preview}
                  busy={sending}
                  onSend={(edited) => void handleSendAnalyst(edited)}
                  onCancel={() => {
                    void hubInvoke("gateway_cancel", { approvalId: preview.approval_id }).catch(() => {});
                    setPreview(null);
                  }}
                  onUseLocal={() => {
                    void hubInvoke("gateway_cancel", { approvalId: preview.approval_id }).catch(() => {});
                    setPreview(null);
                    void handleAskAnalyst("local");
                  }}
                />
              )}

              {analystAnswer && (() => {
                try {
                  const parsed = JSON.parse(analystAnswer) as { meta: string; content: string };
                  return (
                    <AiResponseCard
                      title="Spending Analyst"
                      meta={parsed.meta}
                      content={parsed.content}
                    />
                  );
                } catch {
                  return (
                    <AiResponseCard
                      title="Spending Analyst"
                      meta="Analysis"
                      content={analystAnswer}
                    />
                  );
                }
              })()}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
