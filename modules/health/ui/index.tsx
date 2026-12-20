import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from "react";
import { hubInvoke } from "../../../ui/shell/api";
import { AiResponseCard } from "../../../ui/shell/AiResponseCard";
import { formatInrFromPaise } from "../../../ui/shell/format";
import {
  GatewayPreviewDialog,
  type GatewayPreviewData,
} from "../../../ui/preview/GatewayPreviewDialog";

interface HealthEntry {
  id: string;
  date: string;
  weightKg: number;
  systolic: number;
  diastolic: number;
  restingHr: number;
  sleepHrs: number;
  steps: number;
  note: string;
}

interface LabMarker {
  id: string;
  date: string;
  marker: string;
  value: number;
  unit: string;
  refLow: number;
  refHigh: number;
}

interface CandidateMarker extends LabMarker {
  selected: boolean;
  confidence: "high" | "medium" | "low";
  note?: string;
}

interface PdfParseResponse {
  ok: boolean;
  needs_password?: boolean;
  error?: string;
  pages?: number;
  scanned_likely?: boolean;
  report_date?: string;
  markers?: Array<{
    id: string;
    date: string;
    marker: string;
    value: number;
    unit: string;
    refLow: number;
    refHigh: number;
    confidence?: "high" | "medium" | "low";
    note?: string;
  }>;
  preview_text?: string;
  warning?: string | null;
}

interface HealthData {
  heightCm: number;
  entries: HealthEntry[];
  labs: LabMarker[];
  savedSummaries: Array<{ id: string; createdAt: string; label: string; content: string }>;
}

interface GatewaySendResult {
  content: string;
  tier_label: string;
  tokens_in: number;
  tokens_out: number;
  cost_inr_paise: number;
}

const SAMPLE_DATA: HealthData = {
  heightCm: 172,
  entries: [
    { id: "h1", date: "2026-12-01", weightKg: 74.2, systolic: 122, diastolic: 78, restingHr: 68, sleepHrs: 6.8, steps: 7200, note: "Normal weekday" },
    { id: "h2", date: "2026-12-05", weightKg: 73.9, systolic: 118, diastolic: 76, restingHr: 66, sleepHrs: 7.4, steps: 9400, note: "Morning walk" },
    { id: "h3", date: "2026-12-10", weightKg: 73.5, systolic: 124, diastolic: 80, restingHr: 70, sleepHrs: 6.2, steps: 5800, note: "Late work night" },
    { id: "h4", date: "2026-12-15", weightKg: 73.3, systolic: 120, diastolic: 77, restingHr: 65, sleepHrs: 7.6, steps: 10200, note: "Weekend hike" },
  ],
  labs: [
    { id: "l1", date: "2026-11-20", marker: "HbA1c", value: 5.4, unit: "%", refLow: 4.0, refHigh: 5.6 },
    { id: "l2", date: "2026-11-20", marker: "Vitamin D (25-OH)", value: 21, unit: "ng/mL", refLow: 30, refHigh: 100 },
    { id: "l3", date: "2026-11-20", marker: "LDL Cholesterol", value: 112, unit: "mg/dL", refLow: 0, refHigh: 100 },
  ],
  savedSummaries: [],
};

const EMPTY_DATA: HealthData = {
  heightCm: 170,
  entries: [],
  labs: [],
  savedSummaries: [],
};

const HEALTH_SYSTEM_PROMPT =
  "You are a local-first Health Log Analyst. Summarize trends and flag lab values outside the provided reference ranges. " +
  "Cite exact IDs like [AVG_SLEEP], [BMI], [LAB_l2]. " +
  "STRICT RULE: never diagnose, prescribe, or give medical advice. Always recommend discussing out-of-range markers with a qualified doctor.";

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function avg(nums: number[]): number {
  if (nums.length === 0) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

export default function HealthModule() {
  const [data, setData] = useState<HealthData>(EMPTY_DATA);
  const [tab, setTab] = useState<"vitals" | "labs" | "analyst">("vitals");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Add vital form
  const [date, setDate] = useState("2026-12-19");
  const [weightKg, setWeightKg] = useState("73.0");
  const [systolic, setSystolic] = useState("120");
  const [diastolic, setDiastolic] = useState("78");
  const [restingHr, setRestingHr] = useState("67");
  const [sleepHrs, setSleepHrs] = useState("7.2");
  const [steps, setSteps] = useState("8500");
  const [note, setNote] = useState("");

  // Add lab form
  const [marker, setMarker] = useState("");
  const [labVal, setLabVal] = useState("");
  const [unit, setUnit] = useState("mg/dL");
  const [refLow, setRefLow] = useState("0");
  const [refHigh, setRefHigh] = useState("100");

  // Local PDF report import state
  const [pendingPdf, setPendingPdf] = useState<{ fileName: string; base64: string } | null>(null);
  const [pdfPassword, setPdfPassword] = useState("");
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfWarning, setPdfWarning] = useState<string | null>(null);
  const [pdfPreviewText, setPdfPreviewText] = useState<string | null>(null);
  const [showRawText, setShowRawText] = useState(false);
  const [candidates, setCandidates] = useState<CandidateMarker[]>([]);

  // Gateway state
  const [provider, setProvider] = useState<"local" | "mock">("local");
  const [baseUrl, setBaseUrl] = useState("http://localhost:3001/v1");
  const [model, setModel] = useState("llama3");
  const [keyId, setKeyId] = useState("provider:freellmapi");
  const [question, setQuestion] = useState("Summarize my recent vitals trend and highlight any out-of-range lab markers to discuss with a doctor.");
  const [preview, setPreview] = useState<GatewayPreviewData | null>(null);
  const [sending, setSending] = useState(false);

  const loadPersisted = useCallback(async () => {
    try {
      const raw = await hubInvoke<string | null>("module_kv_get", {
        moduleId: "health",
        key: "state",
      });
      if (raw) setData(JSON.parse(raw) as HealthData);
    } catch (err) {
      setError(`Failed to load health log: ${String(err)}`);
    }
  }, []);

  useEffect(() => {
    void loadPersisted();
  }, [loadPersisted]);

  async function persist(next: HealthData) {
    setData(next);
    try {
      await hubInvoke("module_kv_set", {
        moduleId: "health",
        key: "state",
        value: JSON.stringify(next),
      });
    } catch (err) {
      setError(`Failed to save: ${String(err)}`);
    }
  }

  const metrics = useMemo(() => {
    const sorted = [...data.entries].sort((a, b) => a.date.localeCompare(b.date));
    const latest = sorted[sorted.length - 1] ?? null;
    const first = sorted[0] ?? null;
    const heightM = data.heightCm / 100;
    const bmi = latest && heightM > 0 ? latest.weightKg / (heightM * heightM) : null;
    const weightDelta = latest && first ? latest.weightKg - first.weightKg : 0;
    const outOfRangeLabs = data.labs.filter((l) => l.value < l.refLow || l.value > l.refHigh);
    return {
      latest,
      bmi,
      weightDelta,
      avgSleep: avg(data.entries.map((e) => e.sleepHrs)),
      avgSteps: Math.round(avg(data.entries.map((e) => e.steps))),
      avgHr: Math.round(avg(data.entries.map((e) => e.restingHr))),
      outOfRangeLabs,
    };
  }, [data]);

  function handleAddVital() {
    const entry: HealthEntry = {
      id: `h-${Date.now()}`,
      date,
      weightKg: Number(weightKg) || 0,
      systolic: Number(systolic) || 0,
      diastolic: Number(diastolic) || 0,
      restingHr: Number(restingHr) || 0,
      sleepHrs: Number(sleepHrs) || 0,
      steps: Math.round(Number(steps) || 0),
      note: note.trim(),
    };
    setNote("");
    void persist({ ...data, entries: [entry, ...data.entries] });
    setNotice("Added vital log entry to health.db.");
  }

  function handleAddLab() {
    if (!marker.trim() || !labVal.trim()) return;
    const lab: LabMarker = {
      id: `l-${Date.now()}`,
      date,
      marker: marker.trim(),
      value: Number(labVal) || 0,
      unit: unit.trim(),
      refLow: Number(refLow) || 0,
      refHigh: Number(refHigh) || 0,
    };
    setMarker("");
    setLabVal("");
    void persist({ ...data, labs: [lab, ...data.labs] });
    setNotice("Added lab marker to health.db.");
  }

  async function runPdfParse(fileName: string, base64Pdf: string, password = "") {
    setPdfBusy(true);
    setError(null);
    setPdfWarning(null);
    try {
      const res = await hubInvoke<PdfParseResponse>("health_parse_report_pdf", {
        base64Pdf,
        password,
      });
      if (!res.ok) {
        if (res.needs_password) {
          setPendingPdf({ fileName, base64: base64Pdf });
          setPdfWarning(res.error ?? "This PDF is password-protected.");
          return;
        }
        setPendingPdf(null);
        setError(res.error ?? "Failed to parse PDF.");
        return;
      }

      setPendingPdf(null);
      setPdfPassword("");
      setPdfPreviewText(res.preview_text ?? "");
      setPdfWarning(res.warning ?? null);
      const parsedCandidates: CandidateMarker[] = (res.markers ?? []).map((m, i) => ({
        id: `imp-${Date.now()}-${i}`,
        date: m.date,
        marker: m.marker,
        value: m.value,
        unit: m.unit,
        refLow: m.refLow,
        refHigh: m.refHigh,
        confidence: m.confidence ?? "medium",
        note: m.note,
        selected: true,
      }));
      setCandidates(parsedCandidates);
      setTab("labs");
      setNotice(
        parsedCandidates.length > 0
          ? `Extracted ${parsedCandidates.length} marker(s) from '${fileName}' (${res.pages ?? 1} page(s)) locally. Review before importing.`
          : `Read '${fileName}' locally (${res.pages ?? 1} page(s)).`
      );
    } catch (err) {
      setError(`PDF import failed: ${String(err)}`);
    } finally {
      setPdfBusy(false);
    }
  }

  async function handleReportFileUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setCandidates([]);
    setPdfPreviewText(null);
    try {
      if (/\.txt$/i.test(file.name)) {
        const rawText = await file.text();
        const res = await hubInvoke<PdfParseResponse>("health_parse_report_text", { rawText });
        setCandidates(
          (res.markers ?? []).map((m, i) => ({
            id: `imp-${Date.now()}-${i}`,
            date: m.date,
            marker: m.marker,
            value: m.value,
            unit: m.unit,
            refLow: m.refLow,
            refHigh: m.refHigh,
            confidence: m.confidence ?? "medium",
            note: m.note,
            selected: true,
          }))
        );
        setPdfPreviewText(rawText.slice(0, 1200));
        setTab("labs");
        return;
      }
      const base64 = arrayBufferToBase64(await file.arrayBuffer());
      await runPdfParse(file.name, base64, "");
    } finally {
      e.target.value = "";
    }
  }

  function handleImportSelectedCandidates() {
    const selected = candidates.filter((c) => c.selected);
    if (selected.length === 0) return;
    const toAdd: LabMarker[] = selected.map((c) => ({
      id: c.id,
      date: c.date,
      marker: c.marker,
      value: c.value,
      unit: c.unit,
      refLow: c.refLow,
      refHigh: c.refHigh,
    }));
    void persist({ ...data, labs: [...toAdd, ...data.labs] });
    setCandidates([]);
    setPdfPreviewText(null);
    setPdfWarning(null);
    setNotice(`Imported ${toAdd.length} lab marker(s) into health.db.`);
  }

  async function handlePrepareSummary(providerOverride?: "local" | "mock") {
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
        // Gateway surfaces error if endpoint is down.
      }
    }

    const lines = [
      "Deterministic Health Log Summary (cite IDs verbatim, NO medical advice):",
      `[BMI] ${metrics.bmi ? metrics.bmi.toFixed(1) : "N/A"} (height ${data.heightCm} cm)`,
      `[WEIGHT_DELTA] ${metrics.weightDelta >= 0 ? "+" : ""}${metrics.weightDelta.toFixed(1)} kg across ${data.entries.length} logs`,
      `[AVG_SLEEP] ${metrics.avgSleep.toFixed(1)} hrs/night`,
      `[AVG_STEPS] ${metrics.avgSteps} steps/day`,
      `[AVG_HR] ${metrics.avgHr} bpm resting`,
      ...data.entries.map(
        (e) =>
          `[VITAL_${e.id}] ${e.date} weight ${e.weightKg}kg BP ${e.systolic}/${e.diastolic} HR ${e.restingHr} sleep ${e.sleepHrs}h steps ${e.steps}`
      ),
      ...data.labs.map((l) => {
        const flag = l.value < l.refLow ? "LOW" : l.value > l.refHigh ? "HIGH" : "IN_RANGE";
        return `[LAB_${l.id}] ${l.date} ${l.marker}: ${l.value} ${l.unit} (ref ${l.refLow}-${l.refHigh}) -> ${flag}`;
      }),
    ];

    try {
      const p = await hubInvoke<GatewayPreviewData>("gateway_prepare", {
        input: {
          module: "health",
          agent: "health-logger",
          provider: chosen,
          model: chosenModel,
          base_url: chosen === "local" ? baseUrl : null,
          key_id: chosen === "local" ? keyId : null,
          system_prompt: HEALTH_SYSTEM_PROMPT,
          retrieved_context: lines.join("\n"),
          user_message: question,
          max_tokens: 500,
          redact: true,
        },
      });
      if (providerOverride) setProvider(providerOverride);
      setPreview(p);
    } catch (err) {
      setError(`Preview failed: ${String(err)}`);
    }
  }

  async function handleSendSummary(editedPayload?: string) {
    if (!preview) return;
    setSending(true);
    setError(null);
    try {
      const res = await hubInvoke<GatewaySendResult>("gateway_send_approved", {
        approvalId: preview.approval_id,
        editedPayload,
      });
      const nextSummary = {
        id: `hs-${Date.now()}`,
        createdAt: new Date().toISOString().slice(0, 16).replace("T", " "),
        label: `${res.tier_label} · ${res.tokens_in}→${res.tokens_out} tokens · ${formatInrFromPaise(res.cost_inr_paise)}`,
        content: res.content,
      };
      await persist({
        ...data,
        savedSummaries: [nextSummary, ...data.savedSummaries].slice(0, 10),
      });
      setPreview(null);
      setNotice("Saved health trend summary to health.db.");
    } catch (err) {
      setError(`Send failed: ${String(err)}`);
    } finally {
      setSending(false);
    }
  }

  return (
    <div style={{ padding: 24, maxWidth: 1000, fontFamily: "sans-serif" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <div>
          <h1 style={{ margin: 0 }}>Health Tracker</h1>
          <p style={{ margin: "4px 0 0", color: "#555", fontSize: 13 }}>
            Local vitals &amp; lab tracker with deterministic range checks. Tracks &amp; summarizes only — never medical advice.
          </p>
        </div>
        <button
          onClick={() => {
            void persist(SAMPLE_DATA);
            setNotice("Loaded synthetic wellness & lab markers sample.");
          }}
        >
          Load synthetic sample
        </button>
      </div>

      <div
        style={{
          marginTop: 10,
          padding: "6px 12px",
          borderRadius: 6,
          background: "#fffbeb",
          border: "1px solid #fcd34d",
          fontSize: 12,
          color: "#92400e",
        }}
      >
        Disclaimer: not medical advice or diagnosis. Always review out-of-range lab values with a qualified clinician.
      </div>

      {notice && (
        <div style={{ marginTop: 10, padding: "8px 12px", borderRadius: 6, background: "#eff6ff", border: "1px solid #93c5fd", fontSize: 13 }}>
          {notice}
        </div>
      )}
      {error && (
        <div style={{ marginTop: 10, padding: "8px 12px", borderRadius: 6, background: "#fef2f2", border: "1px solid #fca5a5", fontSize: 13, color: "#991b1b" }}>
          {error}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, marginTop: 16 }}>
        <StatCard label="BMI (computed)" value={metrics.bmi ? metrics.bmi.toFixed(1) : "—"} />
        <StatCard label="Avg Sleep" value={data.entries.length ? `${metrics.avgSleep.toFixed(1)} h` : "—"} />
        <StatCard label="Avg Steps" value={data.entries.length ? String(metrics.avgSteps) : "—"} />
        <StatCard
          label="Labs Outside Ref"
          value={`${metrics.outOfRangeLabs.length} marker(s)`}
          warn={metrics.outOfRangeLabs.length > 0}
        />
      </div>

      <div style={{ display: "flex", gap: 6, marginTop: 18, borderBottom: "1px solid #ddd" }}>
        {(
          [
            ["vitals", `Vitals (${data.entries.length})`],
            ["labs", `Lab Markers (${data.labs.length})`],
            ["analyst", "Trend Analyst (AI)"],
          ] as const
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

      {tab === "vitals" && (
        <div style={{ marginTop: 16 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 14, alignItems: "end" }}>
            <label style={{ fontSize: 11 }}>Date<br /><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
            <label style={{ fontSize: 11 }}>Height cm<br /><input type="number" style={{ width: 65 }} value={data.heightCm} onChange={(e) => void persist({ ...data, heightCm: Number(e.target.value) || 170 })} /></label>
            <label style={{ fontSize: 11 }}>Weight kg<br /><input type="number" step="0.1" style={{ width: 65 }} value={weightKg} onChange={(e) => setWeightKg(e.target.value)} /></label>
            <label style={{ fontSize: 11 }}>Sys<br /><input type="number" style={{ width: 55 }} value={systolic} onChange={(e) => setSystolic(e.target.value)} /></label>
            <label style={{ fontSize: 11 }}>Dia<br /><input type="number" style={{ width: 55 }} value={diastolic} onChange={(e) => setDiastolic(e.target.value)} /></label>
            <label style={{ fontSize: 11 }}>HR<br /><input type="number" style={{ width: 50 }} value={restingHr} onChange={(e) => setRestingHr(e.target.value)} /></label>
            <label style={{ fontSize: 11 }}>Sleep h<br /><input type="number" step="0.1" style={{ width: 55 }} value={sleepHrs} onChange={(e) => setSleepHrs(e.target.value)} /></label>
            <label style={{ fontSize: 11 }}>Steps<br /><input type="number" style={{ width: 68 }} value={steps} onChange={(e) => setSteps(e.target.value)} /></label>
            <label style={{ fontSize: 11 }}>Note<br /><input placeholder="Optional" value={note} onChange={(e) => setNote(e.target.value)} /></label>
            <button onClick={handleAddVital}>Add log</button>
          </div>
          {data.entries.length === 0 ? (
            <p style={{ color: "#666", fontSize: 13 }}>No entries yet. Click <strong>Load synthetic sample</strong> or add one above.</p>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
              <thead>
                <tr style={{ textAlign: "left", borderBottom: "2px solid #ddd" }}>
                  <th style={{ padding: 6 }}>Date</th>
                  <th style={{ padding: 6 }}>Weight</th>
                  <th style={{ padding: 6 }}>BP</th>
                  <th style={{ padding: 6 }}>HR</th>
                  <th style={{ padding: 6 }}>Sleep</th>
                  <th style={{ padding: 6 }}>Steps</th>
                  <th style={{ padding: 6 }}>Note</th>
                </tr>
              </thead>
              <tbody>
                {data.entries.map((e) => (
                  <tr key={e.id} style={{ borderBottom: "1px solid #eee" }}>
                    <td style={{ padding: 6 }}>{e.date}</td>
                    <td style={{ padding: 6 }}>{e.weightKg} kg</td>
                    <td style={{ padding: 6 }}>{e.systolic}/{e.diastolic}</td>
                    <td style={{ padding: 6 }}>{e.restingHr}</td>
                    <td style={{ padding: 6 }}>{e.sleepHrs} h</td>
                    <td style={{ padding: 6 }}>{e.steps}</td>
                    <td style={{ padding: 6 }}>{e.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === "labs" && (
        <div style={{ marginTop: 16 }}>
          {/* Local PDF / Report Importer */}
          <div
            style={{
              padding: 14,
              marginBottom: 16,
              borderRadius: 12,
              background: "var(--pop-surface-low)",
              border: "1.5px dashed var(--pop-primary)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div>
              <strong style={{ fontSize: 13.5 }}>Import Lab Report (PDF / TXT)</strong>
              <div style={{ fontSize: 12, color: "#464554", marginTop: 2 }}>
                Parsed 100% locally in memory with PDF.js — never written to disk or uploaded to any AI provider.
              </div>
            </div>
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
                {pdfBusy ? "Reading PDF…" : "Upload Report PDF"}
              </span>
              <input
                type="file"
                accept=".pdf,.txt"
                onChange={(e) => void handleReportFileUpload(e)}
                disabled={pdfBusy}
                style={{ display: "none" }}
              />
            </label>
          </div>

          {/* Password prompt for encrypted lab PDFs */}
          {pendingPdf && (
            <div
              style={{
                padding: 12,
                marginBottom: 14,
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
                onClick={() => void runPdfParse(pendingPdf.fileName, pendingPdf.base64, pdfPassword)}
                disabled={!pdfPassword || pdfBusy}
              >
                Unlock locally
              </button>
              <button
                onClick={() => {
                  setPendingPdf(null);
                  setPdfPassword("");
                  setPdfWarning(null);
                }}
              >
                Cancel
              </button>
            </div>
          )}

          {pdfWarning && !pendingPdf && (
            <div style={{ padding: 10, marginBottom: 12, borderRadius: 8, background: "#fffbeb", border: "1px solid #fcd34d", fontSize: 12.5, color: "#92400e" }}>
              {pdfWarning}
            </div>
          )}

          {/* Review & confirm extracted markers before saving */}
          {candidates.length > 0 && (
            <div
              style={{
                padding: 14,
                marginBottom: 16,
                borderRadius: 12,
                border: "2px solid var(--pop-primary)",
                background: "#fff",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
                <strong style={{ fontSize: 14 }}>
                  Review extracted markers ({candidates.filter((c) => c.selected).length}/{candidates.length} selected)
                </strong>
                <div style={{ display: "flex", gap: 8 }}>
                  <button className="pop-btn-primary" onClick={handleImportSelectedCandidates}>
                    Import selected
                  </button>
                  <button
                    onClick={() => {
                      setCandidates([]);
                      setPdfPreviewText(null);
                      setPdfWarning(null);
                    }}
                  >
                    Discard
                  </button>
                </div>
              </div>
              <div style={{ display: "grid", gap: 6 }}>
                {candidates.map((c) => (
                  <div
                    key={c.id}
                    style={{
                      display: "grid",
                      gridTemplateColumns: "auto 1.8fr 0.7fr 0.7fr 0.65fr 0.65fr auto",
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
                        setCandidates((prev) =>
                          prev.map((x) => (x.id === c.id ? { ...x, selected: !x.selected } : x))
                        )
                      }
                    />
                    <input
                      value={c.marker}
                      onChange={(e) =>
                        setCandidates((prev) =>
                          prev.map((x) => (x.id === c.id ? { ...x, marker: e.target.value } : x))
                        )
                      }
                    />
                    <input
                      type="number"
                      step="0.01"
                      value={c.value}
                      onChange={(e) =>
                        setCandidates((prev) =>
                          prev.map((x) => (x.id === c.id ? { ...x, value: Number(e.target.value) || 0 } : x))
                        )
                      }
                    />
                    <input
                      value={c.unit}
                      onChange={(e) =>
                        setCandidates((prev) =>
                          prev.map((x) => (x.id === c.id ? { ...x, unit: e.target.value } : x))
                        )
                      }
                    />
                    <input
                      type="number"
                      step="0.01"
                      aria-label="Ref low"
                      value={c.refLow}
                      onChange={(e) =>
                        setCandidates((prev) =>
                          prev.map((x) => (x.id === c.id ? { ...x, refLow: Number(e.target.value) || 0 } : x))
                        )
                      }
                    />
                    <input
                      type="number"
                      step="0.01"
                      aria-label="Ref high"
                      value={c.refHigh}
                      onChange={(e) =>
                        setCandidates((prev) =>
                          prev.map((x) => (x.id === c.id ? { ...x, refHigh: Number(e.target.value) || 0 } : x))
                        )
                      }
                    />
                    <span
                      className={
                        c.confidence === "high"
                          ? "studio-chip studio-chip-emerald"
                          : c.confidence === "low"
                            ? "studio-chip studio-chip-magenta"
                            : "studio-chip studio-chip-cobalt"
                      }
                      title={c.note ?? "Check against original PDF"}
                    >
                      {c.confidence === "low" ? "Verify" : c.confidence}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {pdfPreviewText && (
            <div style={{ marginBottom: 14 }}>
              <button onClick={() => setShowRawText((v) => !v)} style={{ fontSize: 12 }}>
                {showRawText ? "Hide extracted PDF text" : "Show extracted PDF text"}
              </button>
              {showRawText && (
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
                  {pdfPreviewText}
                </pre>
              )}
            </div>
          )}

          {/* Manual entry */}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 14, alignItems: "end" }}>
            <label style={{ fontSize: 11 }}>Marker<br /><input placeholder="e.g. Vitamin D" value={marker} onChange={(e) => setMarker(e.target.value)} /></label>
            <label style={{ fontSize: 11 }}>Value<br /><input type="number" step="0.1" style={{ width: 70 }} value={labVal} onChange={(e) => setLabVal(e.target.value)} /></label>
            <label style={{ fontSize: 11 }}>Unit<br /><input style={{ width: 70 }} value={unit} onChange={(e) => setUnit(e.target.value)} /></label>
            <label style={{ fontSize: 11 }}>Ref Low<br /><input type="number" step="0.1" style={{ width: 65 }} value={refLow} onChange={(e) => setRefLow(e.target.value)} /></label>
            <label style={{ fontSize: 11 }}>Ref High<br /><input type="number" step="0.1" style={{ width: 65 }} value={refHigh} onChange={(e) => setRefHigh(e.target.value)} /></label>
            <button onClick={handleAddLab}>Add marker</button>
          </div>
          {data.labs.map((l) => {
            const flag = l.value < l.refLow ? "Below ref" : l.value > l.refHigh ? "Above ref" : "In range";
            const out = flag !== "In range";
            return (
              <div
                key={l.id}
                style={{
                  padding: 10,
                  marginBottom: 8,
                  borderRadius: 10,
                  border: `1.5px solid ${out ? "#fcd34d" : "#86efac"}`,
                  background: out ? "#fffbeb" : "#f0fdf4",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                  fontSize: 13,
                }}
              >
                <div>
                  <strong>{l.marker}</strong> ({l.date}): {l.value} {l.unit}{" "}
                  <span style={{ color: "#555" }}>· ref {l.refLow}–{l.refHigh}</span>
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span className={out ? "studio-chip studio-chip-magenta" : "studio-chip studio-chip-emerald"}>
                    {flag}
                  </span>
                  <button
                    onClick={() => void persist({ ...data, labs: data.labs.filter((x) => x.id !== l.id) })}
                    aria-label={`Remove ${l.marker}`}
                  >
                    ×
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {tab === "analyst" && (
        <div style={{ marginTop: 16, maxWidth: 780 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 8, fontSize: 12 }}>
            <select value={provider} onChange={(e) => setProvider(e.target.value as "local" | "mock")}>
              <option value="local">Local (Ollama / freellmapi)</option>
              <option value="mock">Mock Cloud (testing)</option>
            </select>
            {provider === "local" && (
              <>
                <input aria-label="Local base URL" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} style={{ padding: 4, width: 190 }} />
                <input aria-label="Vault key id" value={keyId} onChange={(e) => setKeyId(e.target.value)} style={{ padding: 4, width: 150 }} />
              </>
            )}
          </div>
          <textarea rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} style={{ width: "100%", padding: 8 }} />
          <div style={{ marginTop: 8 }}>
            <button onClick={() => void handlePrepareSummary()} disabled={data.entries.length === 0 && data.labs.length === 0}>
              Summarize via Privacy Gateway
            </button>
          </div>
          {preview && (
            <GatewayPreviewDialog
              preview={preview}
              busy={sending}
              onSend={(edited) => void handleSendSummary(edited)}
              onCancel={() => {
                void hubInvoke("gateway_cancel", { approvalId: preview.approval_id }).catch(() => {});
                setPreview(null);
              }}
              onUseLocal={() => {
                void hubInvoke("gateway_cancel", { approvalId: preview.approval_id }).catch(() => {});
                setPreview(null);
                void handlePrepareSummary("local");
              }}
            />
          )}
          {data.savedSummaries.map((s, idx) => (
            <AiResponseCard
              key={s.id}
              title="Health Trend Summary"
              meta={`${s.createdAt} · ${s.label}`}
              content={s.content}
              defaultCollapsed={idx > 0}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function StatCard({ label, value, warn = false }: { label: string; value: string; warn?: boolean }) {
  return (
    <div style={{ padding: 12, borderRadius: 8, border: `1px solid ${warn ? "#fcd34d" : "#e2e8f0"}`, background: warn ? "#fffbeb" : "#fff" }}>
      <div style={{ fontSize: 11, color: "#64748b" }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 600, marginTop: 4 }}>{value}</div>
    </div>
  );
}
