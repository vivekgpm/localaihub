import { useCallback, useEffect, useMemo, useState } from "react";
import { hubInvoke } from "../../../ui/shell/api";
import { AiResponseCard } from "../../../ui/shell/AiResponseCard";
import { formatInrFromPaise } from "../../../ui/shell/format";
import {
  GatewayPreviewDialog,
  type GatewayPreviewData,
} from "../../../ui/preview/GatewayPreviewDialog";

interface DealOffer {
  id: string;
  store: string;
  title: string;
  mrpInr: number;
  listPriceInr: number;
  cardOfferInr: number;
  couponInr: number;
  warrantyMonths: number;
  note: string;
}

interface DealState {
  targetProduct: string;
  maxBudgetInr: number;
  priorities: string;
  offers: DealOffer[];
  savedComparisons: Array<{ id: string; createdAt: string; label: string; content: string }>;
}

interface GatewaySendResult {
  content: string;
  tier_label: string;
  tokens_in: number;
  tokens_out: number;
  cost_inr_paise: number;
}

const SAMPLE_DEALS: DealState = {
  targetProduct: "HEPA Air Purifier for Bedroom (300–400 sq ft)",
  maxBudgetInr: 12000,
  priorities: "Low filter replacement cost, quiet sleep mode, 2+ yr warranty",
  offers: [
    { id: "d1", store: "Store A", title: "AeroPure H13 Compact", mrpInr: 16999, listPriceInr: 11999, cardOfferInr: 1000, couponInr: 500, warrantyMonths: 24, note: "Filter ~₹1,400/yr" },
    { id: "d2", store: "Store B", title: "CleanAir Mini Plus", mrpInr: 14999, listPriceInr: 9999, cardOfferInr: 500, couponInr: 0, warrantyMonths: 12, note: "Filter ~₹2,200/yr" },
    { id: "d3", store: "Store C", title: "AeroPure H13 Compact", mrpInr: 16999, listPriceInr: 12499, cardOfferInr: 1500, couponInr: 0, warrantyMonths: 24, note: "Includes spare pre-filter" },
  ],
  savedComparisons: [],
};

const EMPTY_DEALS: DealState = {
  targetProduct: "",
  maxBudgetInr: 10000,
  priorities: "Best value and warranty",
  offers: [],
  savedComparisons: [],
};

const DEAL_SYSTEM_PROMPT =
  "You are an objective Deal & Product Comparator. Compare the pasted offers using ONLY the exact code-computed effective prices and discount percentages provided. " +
  "Cite IDs like [OFFER_d1]. Flag caveats (warranty, consumables, store terms). Do not invent live prices or reviews you were not given.";

function evaluateOffer(o: DealOffer, maxBudgetPaise: number) {
  const mrpPaise = Math.max(0, Math.round(o.mrpInr * 100));
  const listPaise = Math.max(0, Math.round(o.listPriceInr * 100));
  const cardPaise = Math.max(0, Math.round(o.cardOfferInr * 100));
  const couponPaise = Math.max(0, Math.round(o.couponInr * 100));
  const effectivePaise = Math.max(0, listPaise - cardPaise - couponPaise);
  const discountPct = mrpPaise > 0 ? Math.round(((mrpPaise - effectivePaise) * 100) / mrpPaise) : 0;
  return {
    ...o,
    mrpPaise,
    effectivePaise,
    discountPct,
    withinBudget: maxBudgetPaise === 0 || effectivePaise <= maxBudgetPaise,
  };
}

export default function DealFinderModule() {
  const [state, setState] = useState<DealState>(EMPTY_DEALS);
  const [store, setStore] = useState("");
  const [title, setTitle] = useState("");
  const [mrp, setMrp] = useState("");
  const [listPrice, setListPrice] = useState("");
  const [cardOffer, setCardOffer] = useState("0");
  const [coupon, setCoupon] = useState("0");
  const [warranty, setWarranty] = useState("12");
  const [note, setNote] = useState("");

  const [provider, setProvider] = useState<"local" | "mock">("local");
  const [baseUrl, setBaseUrl] = useState("http://localhost:3001/v1");
  const [model, setModel] = useState("llama3");
  const [keyId, setKeyId] = useState("provider:freellmapi");
  const [preview, setPreview] = useState<GatewayPreviewData | null>(null);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPersisted = useCallback(async () => {
    try {
      const raw = await hubInvoke<string | null>("module_kv_get", {
        moduleId: "deal-finder",
        key: "state",
      });
      if (raw) setState(JSON.parse(raw) as DealState);
    } catch (err) {
      setError(`Failed to load deals: ${String(err)}`);
    }
  }, []);

  useEffect(() => {
    void loadPersisted();
  }, [loadPersisted]);

  async function persist(next: DealState) {
    setState(next);
    try {
      await hubInvoke("module_kv_set", {
        moduleId: "deal-finder",
        key: "state",
        value: JSON.stringify(next),
      });
    } catch (err) {
      setError(`Failed to save: ${String(err)}`);
    }
  }

  const maxBudgetPaise = Math.max(0, Math.round(state.maxBudgetInr * 100));
  const evaluated = useMemo(() => {
    const rows = state.offers.map((o) => evaluateOffer(o, maxBudgetPaise));
    rows.sort((a, b) => a.effectivePaise - b.effectivePaise);
    return rows;
  }, [state.offers, maxBudgetPaise]);

  function handleAddOffer() {
    if (!title.trim() || !listPrice.trim()) return;
    const offer: DealOffer = {
      id: `d-${Date.now()}`,
      store: store.trim() || "Store",
      title: title.trim(),
      mrpInr: Number(mrp) || Number(listPrice) || 0,
      listPriceInr: Number(listPrice) || 0,
      cardOfferInr: Number(cardOffer) || 0,
      couponInr: Number(coupon) || 0,
      warrantyMonths: Math.max(0, Math.round(Number(warranty) || 0)),
      note: note.trim(),
    };
    setStore("");
    setTitle("");
    setMrp("");
    setListPrice("");
    setCardOffer("0");
    setCoupon("0");
    setNote("");
    void persist({ ...state, offers: [...state.offers, offer] });
  }

  async function handlePrepareCompare(providerOverride?: "local" | "mock") {
    const chosen = providerOverride ?? provider;
    setError(null);
    let chosenModel = chosen === "mock" ? "mock-small-v1" : model;
    if (chosen === "local") {
      try {
        const models = await hubInvoke<Array<{ id: string }>>("local_list_models", { keyId, baseUrl });
        if (models.length > 0 && !models.some((m) => m.id === chosenModel)) {
          chosenModel = models[0].id;
          setModel(chosenModel);
        }
      } catch {
        // Gateway surfaces endpoint error.
      }
    }

    const lines = [
      `Target product: ${state.targetProduct || "Product comparison"}`,
      `Max budget: ${formatInrFromPaise(maxBudgetPaise)}`,
      `Priorities: ${state.priorities}`,
      ...evaluated.map(
        (o) =>
          `[OFFER_${o.id}] ${o.store} | ${o.title} | Effective: ${formatInrFromPaise(o.effectivePaise)} (MRP ${formatInrFromPaise(o.mrpPaise)}, ${o.discountPct}% off) | Warranty: ${o.warrantyMonths}m | ${o.withinBudget ? "WITHIN_BUDGET" : "OVER_BUDGET"} | ${o.note}`
      ),
    ];

    try {
      const p = await hubInvoke<GatewayPreviewData>("gateway_prepare", {
        input: {
          module: "deal-finder",
          agent: "deal-comparator",
          provider: chosen,
          model: chosenModel,
          base_url: chosen === "local" ? baseUrl : null,
          key_id: chosen === "local" ? keyId : null,
          system_prompt: DEAL_SYSTEM_PROMPT,
          retrieved_context: lines.join("\n"),
          user_message: "Compare these offers, highlight true effective value vs hidden ongoing costs, and summarize trade-offs.",
          max_tokens: 600,
          redact: true,
        },
      });
      if (providerOverride) setProvider(providerOverride);
      setPreview(p);
    } catch (err) {
      setError(`Preview failed: ${String(err)}`);
    }
  }

  async function handleSendCompare(editedPayload?: string) {
    if (!preview) return;
    setSending(true);
    setError(null);
    try {
      const res = await hubInvoke<GatewaySendResult>("gateway_send_approved", {
        approvalId: preview.approval_id,
        editedPayload,
      });
      const entry = {
        id: `dc-${Date.now()}`,
        createdAt: new Date().toISOString().slice(0, 16).replace("T", " "),
        label: `${res.tier_label} · ${res.tokens_in}→${res.tokens_out} tokens · ${formatInrFromPaise(res.cost_inr_paise)}`,
        content: res.content,
      };
      await persist({
        ...state,
        savedComparisons: [entry, ...state.savedComparisons].slice(0, 10),
      });
      setPreview(null);
      setNotice("Saved deal comparison to deal-finder.db.");
    } catch (err) {
      const msg = String(err);
      if (msg.includes("Preview expired or already sent")) {
        setPreview(null);
      }
      setError(`Send failed: ${msg}`);
    } finally {
      setSending(false);
    }
  }

  return (
    <div style={{ padding: 24, maxWidth: 1000, fontFamily: "sans-serif" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <div>
          <h1 style={{ margin: 0 }}>Deal Finder</h1>
          <p style={{ margin: "4px 0 0", color: "#555", fontSize: 13 }}>
            Effective-price calculator (list − bank offer − coupon) &amp; AI trade-off comparison.
          </p>
        </div>
        <button
          onClick={() => {
            void persist(SAMPLE_DEALS);
            setNotice("Loaded synthetic air purifier offer comparison.");
          }}
        >
          Load sample deals
        </button>
      </div>

      <div
        style={{
          marginTop: 10,
          padding: "6px 12px",
          borderRadius: 6,
          background: "#eff6ff",
          border: "1px solid #93c5fd",
          fontSize: 12,
          color: "#1e3a8a",
        }}
      >
        Honest scope: live store scraping is OFF (<code>network: []</code>). Paste offers you&apos;re evaluating so your browsing stays local.
      </div>

      {notice && (
        <div style={{ marginTop: 10, padding: "8px 12px", borderRadius: 6, background: "#f0fdf4", border: "1px solid #86efac", fontSize: 13 }}>
          {notice}
        </div>
      )}
      {error && (
        <div style={{ marginTop: 10, padding: "8px 12px", borderRadius: 6, background: "#fef2f2", border: "1px solid #fca5a5", fontSize: 13, color: "#991b1b" }}>
          {error}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 2fr", gap: 8, marginTop: 16 }}>
        <label style={{ fontSize: 12 }}>
          Target product
          <input value={state.targetProduct} onChange={(e) => void persist({ ...state, targetProduct: e.target.value })} placeholder="e.g. HEPA Air Purifier" style={{ width: "100%", padding: 6, marginTop: 4 }} />
        </label>
        <label style={{ fontSize: 12 }}>
          Max budget (INR)
          <input type="number" min={0} step={500} value={state.maxBudgetInr} onChange={(e) => void persist({ ...state, maxBudgetInr: Math.max(0, Number(e.target.value) || 0) })} style={{ width: "100%", padding: 6, marginTop: 4 }} />
        </label>
        <label style={{ fontSize: 12 }}>
          Priorities
          <input value={state.priorities} onChange={(e) => void persist({ ...state, priorities: e.target.value })} style={{ width: "100%", padding: 6, marginTop: 4 }} />
        </label>
      </div>

      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 16, alignItems: "end" }}>
        <label style={{ fontSize: 11 }}>Store<br /><input placeholder="Store A" style={{ width: 90 }} value={store} onChange={(e) => setStore(e.target.value)} /></label>
        <label style={{ fontSize: 11 }}>Product title<br /><input placeholder="Model name" style={{ width: 170 }} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label style={{ fontSize: 11 }}>MRP<br /><input type="number" style={{ width: 75 }} value={mrp} onChange={(e) => setMrp(e.target.value)} /></label>
        <label style={{ fontSize: 11 }}>List ₹<br /><input type="number" style={{ width: 75 }} value={listPrice} onChange={(e) => setListPrice(e.target.value)} /></label>
        <label style={{ fontSize: 11 }}>Card off ₹<br /><input type="number" style={{ width: 70 }} value={cardOffer} onChange={(e) => setCardOffer(e.target.value)} /></label>
        <label style={{ fontSize: 11 }}>Coupon ₹<br /><input type="number" style={{ width: 70 }} value={coupon} onChange={(e) => setCoupon(e.target.value)} /></label>
        <label style={{ fontSize: 11 }}>Warranty (m)<br /><input type="number" style={{ width: 65 }} value={warranty} onChange={(e) => setWarranty(e.target.value)} /></label>
        <label style={{ fontSize: 11 }}>Notes<br /><input placeholder="Filter cost…" style={{ width: 120 }} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <button onClick={handleAddOffer}>Add offer</button>
      </div>

      {evaluated.length > 0 && (
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, marginTop: 16 }}>
          <thead>
            <tr style={{ textAlign: "left", borderBottom: "2px solid #ddd" }}>
              <th style={{ padding: 6 }}>Store</th>
              <th style={{ padding: 6 }}>Listing</th>
              <th style={{ padding: 6, textAlign: "right" }}>Effective Price</th>
              <th style={{ padding: 6 }}>Discount</th>
              <th style={{ padding: 6 }}>Warranty</th>
              <th style={{ padding: 6 }}>Notes</th>
              <th style={{ padding: 6 }} />
            </tr>
          </thead>
          <tbody>
            {evaluated.map((o, idx) => (
              <tr key={o.id} style={{ borderBottom: "1px solid #eee", background: idx === 0 ? "#f0fdf4" : undefined }}>
                <td style={{ padding: 6 }}>{o.store}</td>
                <td style={{ padding: 6 }}>
                  {o.title}{" "}
                  {idx === 0 && (
                    <span style={{ fontSize: 10, padding: "1px 5px", borderRadius: 4, background: "#16a34a", color: "#fff" }}>
                      Lowest
                    </span>
                  )}
                  {!o.withinBudget && (
                    <span style={{ fontSize: 10, marginLeft: 4, padding: "1px 5px", borderRadius: 4, background: "#f59e0b", color: "#fff" }}>
                      Over budget
                    </span>
                  )}
                </td>
                <td style={{ padding: 6, textAlign: "right", fontWeight: 600 }}>
                  {formatInrFromPaise(o.effectivePaise)}
                </td>
                <td style={{ padding: 6 }}>{o.discountPct}% off MRP</td>
                <td style={{ padding: 6 }}>{o.warrantyMonths} mo</td>
                <td style={{ padding: 6 }}>{o.note}</td>
                <td style={{ padding: 6 }}>
                  <button onClick={() => void persist({ ...state, offers: state.offers.filter((x) => x.id !== o.id) })} aria-label="Remove offer">×</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div style={{ marginTop: 20, padding: 14, borderRadius: 8, border: "1px solid #cbd5e1", background: "#f8fafc", display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <select value={provider} onChange={(e) => setProvider(e.target.value as "local" | "mock")}>
          <option value="local">Local (Ollama / freellmapi)</option>
          <option value="mock">Mock Cloud (testing)</option>
        </select>
        {provider === "local" && (
          <>
            <input aria-label="Local base URL" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} style={{ padding: 5, width: 190 }} />
            <input aria-label="Vault key id" value={keyId} onChange={(e) => setKeyId(e.target.value)} style={{ padding: 5, width: 150 }} />
          </>
        )}
        <button onClick={() => void handlePrepareCompare()} disabled={evaluated.length === 0}>
          Compare deals (via Gateway)
        </button>
      </div>

      {preview && (
        <GatewayPreviewDialog
          preview={preview}
          busy={sending}
          onSend={(edited) => void handleSendCompare(edited)}
          onCancel={() => {
            void hubInvoke("gateway_cancel", { approvalId: preview.approval_id }).catch(() => {});
            setPreview(null);
          }}
          onUseLocal={() => {
            void hubInvoke("gateway_cancel", { approvalId: preview.approval_id }).catch(() => {});
            setPreview(null);
            void handlePrepareCompare("local");
          }}
        />
      )}

      {state.savedComparisons.map((c, idx) => (
        <AiResponseCard
          key={c.id}
          title="Deal Comparison"
          meta={`${c.createdAt} · ${c.label}`}
          content={c.content}
          defaultCollapsed={idx > 0}
        />
      ))}
    </div>
  );
}
