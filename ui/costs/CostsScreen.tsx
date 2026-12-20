import { useCallback, useEffect, useState } from "react";
import { hubInvoke } from "../shell/api";
import { formatInrFromPaise, formatUsdFromMicros } from "../shell/format";

interface ModuleSpendRow {
  module: string;
  tokens_in: number;
  tokens_out: number;
  cost_usd_micros: number;
  cost_inr_paise: number;
  cap_inr_paise: number | null;
  percent_of_cap: number | null;
}

interface CostSummary {
  month: string;
  usd_to_inr_rate_paise: number;
  global_spend_inr_paise: number;
  global_cap_inr_paise: number;
  global_percent_of_cap: number;
  global_status: string;
  by_module: ModuleSpendRow[];
}

/**
 * Costs screen (Technical Spec §8.5).
 * Displays monthly token/cost totals (including ₹0 local calls), 80% soft
 * warning / 100% hard stop status, and editable caps / INR exchange rate.
 */
export function CostsScreen() {
  const [summary, setSummary] = useState<CostSummary | null>(null);
  const [globalCapRupees, setGlobalCapRupees] = useState("");
  const [rateRupees, setRateRupees] = useState("");
  const [status, setStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await hubInvoke<CostSummary>("cost_summary", { month: null });
      setSummary(data);
      setGlobalCapRupees(String(data.global_cap_inr_paise / 100));
      setRateRupees(String(data.usd_to_inr_rate_paise / 100));
    } catch (err) {
      setStatus(`Failed to load cost summary: ${String(err)}`);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleSaveCaps() {
    const capPaise = Math.round(Number(globalCapRupees) * 100);
    const ratePaise = Math.round(Number(rateRupees) * 100);
    if (!Number.isFinite(capPaise) || capPaise < 0) {
      setStatus("Enter a valid non-negative monthly cap.");
      return;
    }
    if (!Number.isFinite(ratePaise) || ratePaise <= 0) {
      setStatus("Enter a valid positive USD→INR exchange rate.");
      return;
    }
    try {
      await hubInvoke("cost_set_caps", {
        globalCapInrPaise: capPaise,
        usdToInrRatePaise: ratePaise,
        moduleId: null,
        moduleCapInrPaise: null,
      });
      setStatus("Saved monthly cap and exchange rate.");
      await load();
    } catch (err) {
      setStatus(`Failed to save: ${String(err)}`);
    }
  }

  return (
    <div style={{ padding: 24, maxWidth: 720 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1 style={{ margin: 0 }}>Costs</h1>
        <button onClick={() => void load()}>Refresh</button>
      </div>
      <p style={{ color: "#555", fontSize: 13 }}>
        All INR figures are estimates converted from USD micro-units using your configured exchange rate.
      </p>

      {summary && (
        <>
          <div
            style={{
              padding: 14,
              borderRadius: 8,
              border: "1px solid #ddd",
              background:
                summary.global_status === "hard_stop"
                  ? "#fef2f2"
                  : summary.global_status === "soft_warning"
                    ? "#fffbeb"
                    : "#f8fafc",
              marginBottom: 16,
            }}
          >
            <div style={{ fontSize: 13, color: "#555" }}>Month: {summary.month}</div>
            <div style={{ fontSize: 22, fontWeight: 600, margin: "4px 0" }}>
              {formatInrFromPaise(summary.global_spend_inr_paise)} /{" "}
              {formatInrFromPaise(summary.global_cap_inr_paise)} ({summary.global_percent_of_cap}%)
            </div>
            <div style={{ fontSize: 12 }}>
              Status:{" "}
              <strong>
                {summary.global_status === "hard_stop"
                  ? "Hard stop (100% cap reached)"
                  : summary.global_status === "soft_warning"
                    ? "Soft warning (≥80% cap used)"
                    : "Within budget"}
              </strong>
            </div>
          </div>

          <h2 style={{ fontSize: 15 }}>By module</h2>
          {summary.by_module.length === 0 ? (
            <p style={{ color: "#666", fontSize: 13 }}>No calls logged this month yet.</p>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, marginBottom: 20 }}>
              <thead>
                <tr style={{ textAlign: "left", borderBottom: "2px solid #ddd" }}>
                  <th style={{ padding: 6 }}>Module</th>
                  <th style={{ padding: 6 }}>Tokens</th>
                  <th style={{ padding: 6 }}>Cost (USD)</th>
                  <th style={{ padding: 6 }}>Est. Cost (INR)</th>
                </tr>
              </thead>
              <tbody>
                {summary.by_module.map((row) => (
                  <tr key={row.module} style={{ borderBottom: "1px solid #eee" }}>
                    <td style={{ padding: 6 }}>{row.module}</td>
                    <td style={{ padding: 6 }}>
                      {row.tokens_in} → {row.tokens_out}
                    </td>
                    <td style={{ padding: 6 }}>{formatUsdFromMicros(row.cost_usd_micros)}</td>
                    <td style={{ padding: 6 }}>{formatInrFromPaise(row.cost_inr_paise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      <div style={{ display: "grid", gap: 10, maxWidth: 320 }}>
        <h2 style={{ fontSize: 15, margin: 0 }}>Budget settings</h2>
        <label>
          Global monthly cap (INR)
          <input
            type="number"
            min="0"
            value={globalCapRupees}
            onChange={(e) => setGlobalCapRupees(e.target.value)}
            style={{ width: "100%", padding: 6, marginTop: 4 }}
          />
        </label>
        <label>
          USD → INR exchange rate (estimate)
          <input
            type="number"
            min="1"
            step="0.5"
            value={rateRupees}
            onChange={(e) => setRateRupees(e.target.value)}
            style={{ width: "100%", padding: 6, marginTop: 4 }}
          />
        </label>
        <button className="pop-btn-primary" onClick={() => void handleSaveCaps()}>Save budget settings</button>
        {status && <div style={{ fontSize: 12, color: "#333" }}>{status}</div>}
      </div>
    </div>
  );
}
