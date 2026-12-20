import { useCallback, useEffect, useState } from "react";
import { hubInvoke } from "../shell/api";
import { formatUsdFromMicros } from "../shell/format";

interface AuditLogRow {
  id: string;
  ts: string;
  module: string;
  agent: string;
  provider: string;
  model: string;
  tier: string;
  tier_label: string;
  redacted: boolean;
  tokens_in: number;
  tokens_out: number;
  cost_usd_micros: number;
  payload_hash: string;
  payload_blob: string | null;
}

/**
 * Audit log screen (Technical Spec §8.9).
 * Lists every provider call (including local ₹0 calls), filterable by
 * module, provider, and date. Shows the honest §7.1 tier label in effect.
 */
export function AuditLogScreen() {
  const [rows, setRows] = useState<AuditLogRow[]>([]);
  const [moduleFilter, setModuleFilter] = useState("");
  const [providerFilter, setProviderFilter] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await hubInvoke<AuditLogRow[]>("audit_list", {
        filter: {
          module: moduleFilter || null,
          provider: providerFilter || null,
          date_from: dateFrom || null,
          date_to: dateTo || null,
          limit: 100,
        },
      });
      setRows(data);
    } catch (err) {
      setError(String(err));
    }
  }, [moduleFilter, providerFilter, dateFrom, dateTo]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleDeleteAll() {
    try {
      await hubInvoke<number>("audit_delete_all");
      setRows([]);
    } catch (err) {
      setError(String(err));
    }
  }

  return (
    <div style={{ padding: 24 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1 style={{ margin: 0 }}>Audit log</h1>
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={() => void load()}>Refresh</button>
          <button onClick={() => void handleDeleteAll()} disabled={rows.length === 0}>
            Delete all history
          </button>
        </div>
      </div>

      <p style={{ color: "#555", fontSize: 13 }}>
        Every request routed through the privacy gateway is recorded here (including local calls).
      </p>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
        <input
          placeholder="Module (e.g. finance)"
          value={moduleFilter}
          onChange={(e) => setModuleFilter(e.target.value)}
        />
        <input
          placeholder="Provider (local / mock)"
          value={providerFilter}
          onChange={(e) => setProviderFilter(e.target.value)}
        />
        <input type="date" aria-label="From date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
        <input type="date" aria-label="To date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
      </div>

      {error && (
        <div style={{ padding: 8, background: "#fee", border: "1px solid #d88", borderRadius: 6, marginBottom: 12 }}>
          {error}
        </div>
      )}

      {rows.length === 0 ? (
        <p style={{ color: "#666" }}>No audit entries match the current filter.</p>
      ) : (
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead>
            <tr style={{ textAlign: "left", borderBottom: "2px solid #ddd" }}>
              <th style={{ padding: 6 }}>Time</th>
              <th style={{ padding: 6 }}>Module / Agent</th>
              <th style={{ padding: 6 }}>Provider / Model</th>
              <th style={{ padding: 6 }}>Tier</th>
              <th style={{ padding: 6 }}>Tokens</th>
              <th style={{ padding: 6 }}>Cost (USD)</th>
              <th style={{ padding: 6 }}>Payload</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} style={{ borderBottom: "1px solid #eee", verticalAlign: "top" }}>
                <td style={{ padding: 6, whiteSpace: "nowrap" }}>{r.ts.slice(0, 19).replace("T", " ")}</td>
                <td style={{ padding: 6 }}>
                  {r.module} / {r.agent}
                </td>
                <td style={{ padding: 6 }}>
                  {r.provider} / {r.model}
                </td>
                <td style={{ padding: 6 }}>
                  {r.tier_label}
                  {r.redacted ? " (redacted)" : ""}
                </td>
                <td style={{ padding: 6 }}>
                  {r.tokens_in} → {r.tokens_out}
                </td>
                <td style={{ padding: 6 }}>{formatUsdFromMicros(r.cost_usd_micros)}</td>
                <td style={{ padding: 6 }}>
                  <button
                    onClick={() => setExpandedId(expandedId === r.id ? null : r.id)}
                    style={{ fontSize: 11 }}
                  >
                    {expandedId === r.id ? "Hide" : "Inspect"}
                  </button>
                  {expandedId === r.id && (
                    <div style={{ marginTop: 6, maxWidth: 320 }}>
                      <div style={{ fontSize: 11, color: "#666", wordBreak: "break-all" }}>
                        SHA-256: {r.payload_hash}
                      </div>
                      {r.payload_blob ? (
                        <pre style={{ fontSize: 11, background: "#f8fafc", padding: 6, overflow: "auto", maxHeight: 160 }}>
                          {r.payload_blob}
                        </pre>
                      ) : (
                        <div style={{ fontSize: 11, color: "#888" }}>Payload retention disabled.</div>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
