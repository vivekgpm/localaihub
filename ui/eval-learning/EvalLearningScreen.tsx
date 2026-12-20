import { useCallback, useEffect, useState } from "react";
import { hubInvoke } from "../shell/api";

interface EvalCase {
  category: string;
  name: string;
  passed: boolean;
  error: string | null;
}

interface EvalReport {
  totalCases: number;
  passed: number;
  failed: number;
  scorePct: number;
  byCategory: Record<string, { passed: number; total: number }>;
  cases: EvalCase[];
}

interface EvalRunRow {
  id: string;
  ts: string;
  total_cases: number;
  passed: number;
  score_pct: number;
  details: Record<string, { passed: number; total: number }>;
}

interface LessonRow {
  id: string;
  ts: string;
  updated_at: string;
  module: string;
  source: string;
  status: "pending" | "approved" | "disabled";
  code: string | null;
  text: string;
}

interface FeedbackStats {
  by_module: Array<{ module: string; up_count: number; down_count: number }>;
  pending_lessons: number;
  approved_lessons: number;
}

const MODULES = ["finance", "tutor", "health", "meal-prep", "trip-planner", "deal-finder"];

/**
 * Eval & Self-Learning Loop screen (Technical Spec §8.6, §12).
 * - Run the deterministic local eval suite and track score history.
 * - Review, edit, approve, disable, or delete proposed lessons before they
 *   are injected into future prompts through the Privacy Gateway.
 */
export function EvalLearningScreen() {
  const [report, setReport] = useState<EvalReport | null>(null);
  const [history, setHistory] = useState<EvalRunRow[]>([]);
  const [lessons, setLessons] = useState<LessonRow[]>([]);
  const [stats, setStats] = useState<FeedbackStats | null>(null);
  const [moduleFilter, setModuleFilter] = useState("");
  const [newMod, setNewMod] = useState("finance");
  const [newText, setNewText] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exportedMd, setExportedMd] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [h, l, s] = await Promise.all([
        hubInvoke<EvalRunRow[]>("eval_history", { limit: 10 }),
        hubInvoke<LessonRow[]>("learning_list_lessons", {
          moduleId: moduleFilter || null,
          status: null,
        }),
        hubInvoke<FeedbackStats>("learning_stats"),
      ]);
      setHistory(h);
      setLessons(l);
      setStats(s);
    } catch (err) {
      setError(String(err));
    }
  }, [moduleFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleRunEval() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await hubInvoke<EvalReport>("eval_run");
      setReport(res);
      setNotice(`Eval complete: ${res.passed}/${res.totalCases} passed (${res.scorePct}%).`);
      await loadAll();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleLessonAction(id: string, status: "approved" | "disabled" | "pending", text?: string) {
    try {
      await hubInvoke("learning_update_lesson", { id, status, text });
      await loadAll();
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleDeleteLesson(id: string) {
    try {
      await hubInvoke("learning_delete_lesson", { id });
      await loadAll();
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleAddLesson() {
    if (!newText.trim()) return;
    try {
      await hubInvoke("learning_add_lesson", {
        moduleId: newMod,
        text: newText.trim(),
        status: "approved",
      });
      setNewText("");
      setNotice(`Added approved lesson for '${newMod}'.`);
      await loadAll();
    } catch (err) {
      setError(String(err));
    }
  }

  async function handleExportMarkdown() {
    try {
      const md = await hubInvoke<string>("learning_export_markdown", {
        moduleId: moduleFilter || null,
      });
      setExportedMd(md);
    } catch (err) {
      setError(String(err));
    }
  }

  return (
    <div style={{ padding: 24, maxWidth: 1020 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ margin: 0 }}>Eval &amp; Self-Learning</h1>
          <p style={{ margin: "4px 0 0", color: "#464554", fontSize: 13 }}>
            Local deterministic eval gates + user-approved lesson memory (§8.6). Approved lessons pass through PII redaction and Preview before every call.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="pop-btn-primary" onClick={() => void handleRunEval()} disabled={busy}>
            {busy ? "Running eval…" : "Run Local Eval Suite"}
          </button>
          <button onClick={() => void handleExportMarkdown()}>Export lessons.md</button>
        </div>
      </div>

      {notice && (
        <div style={{ marginTop: 12, padding: "8px 12px", borderRadius: 8, background: "#BEFFDC", color: "#002114", fontSize: 13, fontWeight: 600 }}>
          {notice}
        </div>
      )}
      {error && (
        <div style={{ marginTop: 12, padding: "8px 12px", borderRadius: 8, background: "#FFDAD6", color: "#93000A", fontSize: 13 }}>
          {error}
        </div>
      )}

      {/* Summary KPIs */}
      <div className="pop-kpi-grid">
        <div className="pop-kpi-tile pop-kpi-cobalt">
          <div className="pop-kpi-label">Latest Eval Score</div>
          <div className="pop-kpi-value">
            {report ? `${report.scorePct}%` : history[0] ? `${history[0].score_pct}%` : "—"}
          </div>
        </div>
        <div className="pop-kpi-tile pop-kpi-magenta">
          <div className="pop-kpi-label">Pending Lessons</div>
          <div className="pop-kpi-value">{stats?.pending_lessons ?? 0}</div>
        </div>
        <div className="pop-kpi-tile pop-kpi-emerald">
          <div className="pop-kpi-label">Active Approved Lessons</div>
          <div className="pop-kpi-value">{stats?.approved_lessons ?? 0}</div>
        </div>
        <div className="pop-kpi-tile pop-kpi-neutral">
          <div className="pop-kpi-label">Recorded Eval Runs</div>
          <div className="pop-kpi-value">{history.length}</div>
        </div>
      </div>

      {/* Latest eval scorecard */}
      {report && (
        <div style={{ marginTop: 18 }}>
          <h2 style={{ fontSize: 15, marginBottom: 8 }}>
            Latest Scorecard ({report.passed}/{report.totalCases} passed)
          </h2>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
            {Object.entries(report.byCategory).map(([cat, res]) => (
              <span
                key={cat}
                className={
                  res.passed === res.total
                    ? "studio-chip studio-chip-emerald"
                    : "studio-chip studio-chip-error"
                }
              >
                {cat}: {res.passed}/{res.total}
              </span>
            ))}
          </div>
          <table style={{ width: "100%", fontSize: 12.5 }}>
            <thead>
              <tr style={{ textAlign: "left" }}>
                <th>Category</th>
                <th>Check</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {report.cases.map((c, idx) => (
                <tr key={idx}>
                  <td>{c.category}</td>
                  <td>{c.name}</td>
                  <td>
                    <span className={c.passed ? "studio-chip studio-chip-emerald" : "studio-chip studio-chip-error"}>
                      {c.passed ? "PASS" : `FAIL: ${c.error ?? ""}`}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Self-learning lessons queue */}
      <div style={{ marginTop: 22 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>Learned Lessons Memory</h2>
          <select value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)}>
            <option value="">All modules</option>
            {MODULES.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 14 }}>
          <select value={newMod} onChange={(e) => setNewMod(e.target.value)}>
            {MODULES.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
          <input
            placeholder="Add a custom rule/lesson for this module (e.g. Keep summaries under 5 bullets)…"
            value={newText}
            onChange={(e) => setNewText(e.target.value)}
            style={{ flex: 1, minWidth: 260 }}
          />
          <button className="pop-btn-primary" onClick={() => void handleAddLesson()} disabled={!newText.trim()}>
            Add &amp; Approve
          </button>
        </div>

        {lessons.length === 0 ? (
          <p style={{ fontSize: 13, color: "#464554" }}>
            No lessons yet. Click 👎 on any AI response or trigger a safeguard check to propose one automatically.
          </p>
        ) : (
          <div style={{ display: "grid", gap: 8 }}>
            {lessons.map((l) => (
              <div
                key={l.id}
                style={{
                  padding: 12,
                  borderRadius: 12,
                  border: `1.5px solid ${l.status === "approved" ? "#00442D" : l.status === "pending" ? "#B4136D" : "#C7C4D7"}`,
                  background: "#fff",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "flex-start",
                  gap: 12,
                  flexWrap: "wrap",
                }}
              >
                <div style={{ flex: 1, minWidth: 260 }}>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
                    <span className="studio-chip studio-chip-cobalt">{l.module}</span>
                    <span
                      className={
                        l.status === "approved"
                          ? "studio-chip studio-chip-emerald"
                          : l.status === "pending"
                            ? "studio-chip studio-chip-magenta"
                            : "studio-chip"
                      }
                    >
                      {l.status}
                    </span>
                    <span style={{ fontSize: 11.5, color: "#464554" }}>source: {l.source}</span>
                  </div>
                  {editingId === l.id ? (
                    <div style={{ display: "flex", gap: 6 }}>
                      <input
                        value={editingText}
                        onChange={(e) => setEditingText(e.target.value)}
                        style={{ flex: 1 }}
                      />
                      <button
                        className="pop-btn-primary"
                        onClick={() => {
                          void handleLessonAction(l.id, l.status, editingText);
                          setEditingId(null);
                        }}
                      >
                        Save
                      </button>
                      <button onClick={() => setEditingId(null)}>Cancel</button>
                    </div>
                  ) : (
                    <div style={{ fontSize: 13 }}>{l.text}</div>
                  )}
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {l.status !== "approved" && (
                    <button
                      className="pop-btn-primary"
                      onClick={() => void handleLessonAction(l.id, "approved")}
                    >
                      Approve
                    </button>
                  )}
                  {l.status === "approved" && (
                    <button onClick={() => void handleLessonAction(l.id, "disabled")}>
                      Disable
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setEditingId(l.id);
                      setEditingText(l.text);
                    }}
                  >
                    Edit
                  </button>
                  <button onClick={() => void handleDeleteLesson(l.id)}>Delete</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {exportedMd && (
        <div style={{ marginTop: 18 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 13 }}>Exported lessons.md</strong>
            <button onClick={() => setExportedMd(null)}>Close</button>
          </div>
          <pre
            style={{
              marginTop: 6,
              padding: 12,
              borderRadius: 10,
              background: "var(--pop-surface-low)",
              border: "1px solid var(--pop-outline-variant)",
              fontSize: 12,
              overflow: "auto",
            }}
          >
            {exportedMd}
          </pre>
        </div>
      )}

      {/* Feedback stats by module */}
      {stats && stats.by_module.length > 0 && (
        <div style={{ marginTop: 22 }}>
          <h2 style={{ fontSize: 15, marginBottom: 8 }}>User Feedback by Module</h2>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {stats.by_module.map((row) => (
              <span key={row.module} className="studio-chip studio-chip-cobalt">
                {row.module}: 👍 {row.up_count} · 👎 {row.down_count}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
