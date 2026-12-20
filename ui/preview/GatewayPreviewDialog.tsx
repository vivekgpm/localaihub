import { useEffect, useState } from "react";
import { formatInrFromPaise } from "../shell/format";

export interface GatewayPreviewData {
  approval_id: string;
  module: string;
  agent: string;
  provider: string;
  model: string;
  tier: string;
  tier_label: string;
  redacted: boolean;
  redaction_counts?: Record<string, number>;
  redaction_total?: number;
  applied_lessons_count?: number;
  payload_full: string;
  payload_redacted: string;
  tokens_in: number;
  tokens_out_estimate: number;
  cost_usd_micros: number;
  cost_inr_paise: number;
  budget_warning: string | null;
  free_tier_notice: string | null;
}

/**
 * Side-by-side Preview dialog (Technical Spec §10).
 * Shows "what stays local" (full) vs "what the provider sees" (redacted),
 * exact §7.1 tier badge, token count, INR estimate, and Send / Edit / Remove /
 * Cancel / "Use local model instead".
 */
export function GatewayPreviewDialog({
  preview,
  busy,
  onSend,
  onCancel,
  onUseLocal,
}: {
  preview: GatewayPreviewData;
  busy: boolean;
  onSend: (editedPayload?: string) => void;
  onCancel: () => void;
  onUseLocal?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editedText, setEditedText] = useState(preview.payload_redacted);
  const [editError, setEditError] = useState<string | null>(null);

  useEffect(() => {
    setEditedText(preview.payload_redacted);
    setEditing(false);
    setEditError(null);
  }, [preview.approval_id, preview.payload_redacted]);

  const countEntries = Object.entries(preview.redaction_counts ?? {});
  const isDirty = editedText.trim() !== preview.payload_redacted.trim();

  function handleRemoveLastUserMessage() {
    setEditError(null);
    try {
      const parsed = JSON.parse(editedText) as Array<{ role: string; content: string }>;
      if (!Array.isArray(parsed) || parsed.length <= 1) {
        setEditError("Keep at least one message, or click Cancel.");
        return;
      }
      setEditedText(JSON.stringify(parsed.slice(0, -1), null, 2));
      setEditing(true);
    } catch {
      setEditError("Current payload is not valid JSON.");
    }
  }

  function handleApprove() {
    setEditError(null);
    if (isDirty) {
      try {
        const parsed = JSON.parse(editedText);
        if (!Array.isArray(parsed)) {
          setEditError("Edited payload must be a JSON array of messages.");
          return;
        }
      } catch {
        setEditError("Edited payload must be valid JSON.");
        return;
      }
    }
    onSend(isDirty ? editedText : undefined);
  }

  const badgeClass =
    preview.tier === "local"
      ? "studio-chip studio-chip-emerald"
      : preview.tier === "cloud_redacted"
        ? "studio-chip studio-chip-cobalt"
        : "studio-chip studio-chip-error";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Outgoing request preview"
      className="pop-preview-panel"
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0, fontSize: 16 }}>Preview outgoing request</h3>
        <span className={badgeClass}>{preview.tier_label}</span>
      </div>

      <p style={{ fontSize: 12, color: "#464554", margin: "8px 0" }}>
        Provider: <strong>{preview.provider}</strong> · Model: <strong>{preview.model}</strong> ·
        Tokens in: <strong>{preview.tokens_in}</strong> · Est. out:{" "}
        <strong>{preview.tokens_out_estimate}</strong> · Est. cost:{" "}
        <strong>{formatInrFromPaise(preview.cost_inr_paise)}</strong> (estimate)
      </p>

      {(countEntries.length > 0 || (preview.applied_lessons_count ?? 0) > 0) && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8, alignItems: "center" }}>
          {(preview.applied_lessons_count ?? 0) > 0 && (
            <span className="studio-chip studio-chip-emerald">
              {preview.applied_lessons_count} approved lesson(s) applied
            </span>
          )}
          {countEntries.length > 0 && (
            <span style={{ fontSize: 12, fontWeight: 700, color: "#2A14B4" }}>Redacted:</span>
          )}
          {countEntries.map(([kind, count]) => (
            <span key={kind} className="studio-chip studio-chip-cobalt">
              {kind}: {count}
            </span>
          ))}
        </div>
      )}

      {preview.free_tier_notice && (
        <div
          style={{
            marginBottom: 8,
            padding: "8px 12px",
            background: "#FFD9E4",
            color: "#3E0022",
            borderRadius: 10,
            fontSize: 12,
            fontWeight: 500,
          }}
        >
          {preview.free_tier_notice}
        </div>
      )}

      {preview.budget_warning && (
        <div
          style={{
            marginBottom: 8,
            padding: "8px 12px",
            background: "#FFDAD6",
            color: "#93000A",
            borderRadius: 10,
            fontSize: 12,
            fontWeight: 600,
          }}
        >
          Budget warning: {preview.budget_warning}
        </div>
      )}

      <div className="pop-preview-grid">
        <div className="pop-preview-box-local">
          <div style={{ fontSize: 12, fontWeight: 700, color: "#00442D", marginBottom: 6 }}>
            What stays local (full)
          </div>
          <pre
            style={{
              margin: 0,
              maxHeight: 220,
              overflow: "auto",
              fontSize: 11.5,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
            }}
          >
            {preview.payload_full}
          </pre>
        </div>

        <div className="pop-preview-box-remote">
          <div style={{ fontSize: 12, fontWeight: 700, color: "#2A14B4", marginBottom: 6 }}>
            What the provider sees {isDirty ? "(edited)" : preview.redacted ? "(redacted)" : "(unredacted)"}
          </div>
          {editing ? (
            <textarea
              value={editedText}
              onChange={(e) => setEditedText(e.target.value)}
              rows={10}
              style={{
                width: "100%",
                fontFamily: "var(--pop-font-mono)",
                fontSize: 11.5,
              }}
            />
          ) : (
            <pre
              style={{
                margin: 0,
                maxHeight: 220,
                overflow: "auto",
                fontSize: 11.5,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
              }}
            >
              {editedText}
            </pre>
          )}
        </div>
      </div>

      {editError && (
        <div style={{ color: "#93000A", fontSize: 12, fontWeight: 600, marginBottom: 8 }}>{editError}</div>
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button className="pop-btn-primary" onClick={handleApprove} disabled={busy}>
          {busy ? "Sending…" : isDirty ? "Send edited" : "Approve & Send"}
        </button>
        <button onClick={() => setEditing((v) => !v)} disabled={busy}>
          {editing ? "Done editing" : "Edit"}
        </button>
        <button onClick={handleRemoveLastUserMessage} disabled={busy}>
          Remove part
        </button>
        {preview.provider !== "local" && onUseLocal && (
          <button className="pop-btn-secondary" onClick={onUseLocal} disabled={busy}>
            Use local model instead
          </button>
        )}
        <button onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </div>
  );
}
