import { useState } from "react";
import { hubInvoke, isTauriRuntime } from "../shell/api";
import {
  GatewayPreviewDialog,
  type GatewayPreviewData,
} from "../preview/GatewayPreviewDialog";
import { formatInrFromPaise } from "../shell/format";

interface StoreKeyResult {
  ok: boolean;
  last_four: string;
}

interface TestKeyResult {
  ok: boolean;
  tier: string;
  message: string;
}

interface GatewaySendResult {
  content: string;
  raw_content?: string;
  rehydrated?: boolean;
  redaction_counts?: Record<string, number>;
  tier: string;
  tier_label: string;
  tokens_in: number;
  tokens_out: number;
  cost_usd_micros: number;
  cost_inr_paise: number;
  audit_id: string;
  cost_id: string;
}

type GatewayProvider = "local" | "mock" | "openai" | "openrouter";

const SYNTHETIC_PII_SAMPLE =
  "On 2026-12-19, spent ₹12,500.00 using card 4111 1111 1111 1111 from A/c 00123456789012 (IFSC HDFC0001234). PAN ABCDE1234F, Aadhaar 2345 6789 0123, UPI demo@okhdfcbank, email test@example.com, phone +91 98765 43210. Summarize this expense.";

/**
 * Settings screen — Vault, local provider test, and Sprint 2–3 Gateway test.
 */
export function SettingsScreen() {
  const [keyId, setKeyId] = useState("provider:freellmapi");
  const [secret, setSecret] = useState("");
  const [baseUrl, setBaseUrl] = useState("http://localhost:3001/v1");
  const [model, setModel] = useState("llama3");
  const [savedMask, setSavedMask] = useState<string | null>(null);
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [status, setStatus] = useState<string | null>(null);

  // Gateway test state (Sprint 2 & Sprint 3)
  const [gwProvider, setGwProvider] = useState<GatewayProvider>("mock");
  const [redactPii, setRedactPii] = useState(true);
  const [gwPrompt, setGwPrompt] = useState("Reply with a short greeting.");
  const [preview, setPreview] = useState<GatewayPreviewData | null>(null);
  const [sending, setSending] = useState(false);
  const [gwReply, setGwReply] = useState<string | null>(null);

  async function handleStoreKey() {
    setStatus("Saving key to vault…");
    try {
      const res = await hubInvoke<StoreKeyResult>("vault_store_key", { keyId, secret });
      setSavedMask(res.last_four);
      setSecret("");
      setStatus(`Saved (${res.last_four})`);
    } catch (err) {
      setStatus(`Failed to store key: ${String(err)}`);
    }
  }

  async function handleFetchModels() {
    setStatus("Fetching models from local endpoint…");
    try {
      const rows = await hubInvoke<Array<{ id: string }>>("local_list_models", {
        keyId,
        baseUrl,
      });
      const ids = rows.map((r) => r.id).filter(Boolean);
      setAvailableModels(ids);
      if (ids.length > 0 && !ids.includes(model)) {
        setModel(ids[0]);
      }
      setStatus(
        ids.length > 0
          ? `Found ${ids.length} model(s). Selected '${ids.includes(model) ? model : ids[0]}'.`
          : "Endpoint responded, but returned no models."
      );
    } catch (err) {
      setStatus(`Failed to list models: ${String(err)}`);
    }
  }

  async function handleTestKey() {
    setStatus("Testing key against local endpoint…");
    try {
      const res = await hubInvoke<TestKeyResult>("vault_test_key", {
        keyId,
        baseUrl,
        model,
      });
      setStatus(`${res.ok ? "OK" : "Failed"} [${res.tier}]: ${res.message}`);
    } catch (err) {
      setStatus(`Test error: ${String(err)}`);
    }
  }

  async function prepareForProvider(providerOverride?: GatewayProvider) {
    const provider = providerOverride ?? gwProvider;
    setGwReply(null);
    setStatus("Preparing gateway preview…");
    const chosenModel =
      provider === "mock"
        ? "mock-small-v1"
        : provider === "openai"
          ? "gpt-4o-mini"
          : provider === "openrouter"
            ? "openai/gpt-4o-mini"
            : model;
    const chosenBaseUrl =
      provider === "local"
        ? baseUrl
        : provider === "openai"
          ? "https://api.openai.com/v1"
          : provider === "openrouter"
            ? "https://openrouter.ai/api/v1"
            : null;
    const chosenKeyId =
      provider === "local"
        ? keyId
        : provider === "openai"
          ? "provider:openai"
          : provider === "openrouter"
            ? "provider:openrouter"
            : null;

    try {
      const p = await hubInvoke<GatewayPreviewData>("gateway_prepare", {
        input: {
          module: "finance",
          agent: "placeholder-test",
          provider,
          model: chosenModel,
          base_url: chosenBaseUrl,
          key_id: chosenKeyId,
          user_message: gwPrompt,
          redact: redactPii,
        },
      });
      if (providerOverride) setGwProvider(providerOverride);
      setPreview(p);
      setStatus(null);
    } catch (err) {
      setStatus(`Gateway prepare blocked/failed: ${String(err)}`);
    }
  }

  async function handleSendApproved(editedPayload?: string) {
    if (!preview) return;
    setSending(true);
    try {
      const res = await hubInvoke<GatewaySendResult>("gateway_send_approved", {
        approvalId: preview.approval_id,
        editedPayload,
      });
      const rehydrateNote = res.rehydrated ? " · re-hydrated locally" : "";
      setGwReply(
        `[${res.tier_label}${rehydrateNote}] ${res.tokens_in}→${res.tokens_out} tokens, ${formatInrFromPaise(res.cost_inr_paise)}: ${res.content}`
      );
      setPreview(null);
    } catch (err) {
      setStatus(`Gateway send failed: ${String(err)}`);
    } finally {
      setSending(false);
    }
  }

  async function handleCancelPreview() {
    if (!preview) return;
    await hubInvoke("gateway_cancel", { approvalId: preview.approval_id }).catch(() => {});
    setPreview(null);
  }

  return (
    <div style={{ padding: 24, maxWidth: 820 }}>
      <h1>Settings — Vault &amp; Gateway (M0–M1)</h1>
      <p style={{ color: "#666", fontSize: 13 }}>
        {isTauriRuntime()
          ? "Keys are stored in the OS keychain."
          : "Local web mode: keys are encrypted with AES-256-GCM under data/vault.enc.json (key beside file). When packaged with Electron/Tauri, OS keychain storage replaces this."}{" "}
        Only the last four characters are ever returned to the UI.
      </p>

      <div style={{ display: "grid", gap: 10, marginTop: 16, maxWidth: 540 }}>
        <label>
          Key ID (e.g. <code>provider:freellmapi</code>, <code>provider:openai</code>, <code>provider:openrouter</code>)
          <input
            value={keyId}
            onChange={(e) => setKeyId(e.target.value)}
            style={{ width: "100%", padding: 6, marginTop: 4 }}
          />
        </label>
        <label>
          API Key (cleared from memory on save)
          <input
            type="password"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            placeholder="Paste key to store"
            style={{ width: "100%", padding: 6, marginTop: 4 }}
          />
        </label>
        {savedMask && (
          <div style={{ fontSize: 12, color: "#444" }}>
            Stored key: <code>{savedMask}</code>
          </div>
        )}
        <label>
          Local Base URL (Ollama / freellmapi loopback only)
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            style={{ width: "100%", padding: 6, marginTop: 4 }}
          />
        </label>
        <label>
          Model
          <input
            value={model}
            onChange={(e) => setModel(e.target.value)}
            list="local-models-list"
            style={{ width: "100%", padding: 6, marginTop: 4 }}
          />
          {availableModels.length > 0 && (
            <datalist id="local-models-list">
              {availableModels.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          )}
        </label>
        <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
          <button onClick={() => void handleStoreKey()} disabled={!secret || !keyId}>
            Store key
          </button>
          <button onClick={() => void handleFetchModels()}>
            Fetch models
          </button>
          <button onClick={() => void handleTestKey()} disabled={!keyId}>
            Test key
          </button>
        </div>
      </div>

      <hr style={{ margin: "24px 0" }} />

      <h2 style={{ fontSize: 16, marginBottom: 8 }}>Test Privacy Gateway (Sprint 2–3)</h2>
      <p style={{ color: "#555", fontSize: 12, marginTop: 0 }}>
        Runs Assemble → Redact (Indian PII detectors) → Budget check → Side-by-side Preview → Send → Log (Audit + Cost) → Re-hydrate.
      </p>
      <div style={{ display: "grid", gap: 8, maxWidth: 680 }}>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center" }}>
          <label>
            Provider{" "}
            <select
              value={gwProvider}
              onChange={(e) => setGwProvider(e.target.value as GatewayProvider)}
            >
              <option value="local">Local (Ollama / freellmapi — Fully offline)</option>
              <option value="mock">Mock Cloud (testing — echoes redaction tokens)</option>
              <option value="openai">OpenAI (HTTPS allowlisted — requires provider:openai key)</option>
              <option value="openrouter">OpenRouter (HTTPS allowlisted — requires provider:openrouter key)</option>
            </select>
          </label>
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
            <input
              type="checkbox"
              checked={redactPii}
              onChange={(e) => setRedactPii(e.target.checked)}
            />
            Redact PII before sending (default ON)
          </label>
        </div>
        <textarea
          rows={3}
          value={gwPrompt}
          onChange={(e) => setGwPrompt(e.target.value)}
          style={{ width: "100%", padding: 6 }}
        />
        <div style={{ display: "flex", gap: 8 }}>
          <button className="pop-btn-primary" onClick={() => void prepareForProvider()} disabled={!gwPrompt.trim()}>
            Prepare preview
          </button>
          <button onClick={() => setGwPrompt(SYNTHETIC_PII_SAMPLE)}>
            Insert synthetic PII sample
          </button>
        </div>
      </div>

      {preview && (
        <GatewayPreviewDialog
          preview={preview}
          busy={sending}
          onSend={(edited) => void handleSendApproved(edited)}
          onCancel={() => void handleCancelPreview()}
          onUseLocal={() => {
            void handleCancelPreview();
            void prepareForProvider("local");
          }}
        />
      )}

      {gwReply && (
        <div
          style={{
            marginTop: 12,
            padding: 10,
            background: "#eef8ee",
            border: "1px solid #86efac",
            borderRadius: 6,
            fontSize: 13,
          }}
        >
          {gwReply}
        </div>
      )}

      {status && (
        <div
          style={{
            marginTop: 12,
            padding: 8,
            borderRadius: 6,
            background: "#f5f5f5",
            fontSize: 13,
          }}
        >
          {status}
        </div>
      )}
    </div>
  );
}
