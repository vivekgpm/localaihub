import { useCallback, useEffect, useMemo, useState } from "react";
import { hubInvoke } from "../../../ui/shell/api";
import { AiResponseCard } from "../../../ui/shell/AiResponseCard";
import { formatInrFromPaise } from "../../../ui/shell/format";
import {
  GatewayPreviewDialog,
  type GatewayPreviewData,
} from "../../../ui/preview/GatewayPreviewDialog";

interface PackingItem {
  id: string;
  label: string;
  done: boolean;
}

interface TripState {
  destination: string;
  origin: string;
  days: number;
  travelers: number;
  totalBudgetInr: number;
  style: string;
  packing: PackingItem[];
  savedItineraries: Array<{ id: string; createdAt: string; label: string; content: string }>;
}

interface GatewaySendResult {
  content: string;
  tier_label: string;
  tokens_in: number;
  tokens_out: number;
  cost_inr_paise: number;
}

const SAMPLE_TRIP: TripState = {
  destination: "Coorg (Kodagu), Karnataka",
  origin: "Bengaluru",
  days: 4,
  travelers: 2,
  totalBudgetInr: 32000,
  style: "Relaxed nature & coffee estates",
  packing: [
    { id: "p1", label: "Light rain jacket", done: false },
    { id: "p2", label: "Walking shoes", "done": false },
    { id: "p3", label: "ID proofs (keep offline)", done: false },
    { id: "p4", label: "Power bank & chargers", done: false },
  ],
  savedItineraries: [],
};

const EMPTY_TRIP: TripState = {
  destination: "",
  origin: "",
  days: 3,
  travelers: 2,
  totalBudgetInr: 25000,
  style: "Balanced sightseeing & local food",
  packing: [],
  savedItineraries: [],
};

const TRIP_SYSTEM_PROMPT =
  "You are a local-first Trip Planner for Indian and international travelers. " +
  "Create a realistic day-by-day itinerary matching the exact code-computed INR budget breakdown provided. " +
  "Note transparently that live ticket/hotel prices are NOT fetched by this offline module; estimates should be double-checked before booking.";

/** Deterministic INR budget split in integer paise (Transport 25%, Stay 35%, Food 20%, Activities 10%, Buffer 10%). */
function computeBudgetSplitPaise(totalBudgetInr: number, days: number, travelers: number) {
  const total = Math.max(0, Math.round(totalBudgetInr * 100));
  const transport = Math.round(total * 0.25);
  const stay = Math.round(total * 0.35);
  const food = Math.round(total * 0.2);
  const activities = Math.round(total * 0.1);
  const buffer = total - transport - stay - food - activities;
  const perPersonPerDay = Math.round(total / Math.max(1, days * travelers));
  return { total, transport, stay, food, activities, buffer, perPersonPerDay };
}

export default function TripPlannerModule() {
  const [trip, setTrip] = useState<TripState>(EMPTY_TRIP);
  const [newPacking, setNewPacking] = useState("");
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
        moduleId: "trip-planner",
        key: "state",
      });
      if (raw) setTrip(JSON.parse(raw) as TripState);
    } catch (err) {
      setError(`Failed to load trip data: ${String(err)}`);
    }
  }, []);

  useEffect(() => {
    void loadPersisted();
  }, [loadPersisted]);

  async function persist(next: TripState) {
    setTrip(next);
    try {
      await hubInvoke("module_kv_set", {
        moduleId: "trip-planner",
        key: "state",
        value: JSON.stringify(next),
      });
    } catch (err) {
      setError(`Failed to save: ${String(err)}`);
    }
  }

  const split = useMemo(
    () => computeBudgetSplitPaise(trip.totalBudgetInr, trip.days, trip.travelers),
    [trip.totalBudgetInr, trip.days, trip.travelers]
  );

  function addPackingItem() {
    const label = newPacking.trim();
    if (!label) return;
    setNewPacking("");
    void persist({
      ...trip,
      packing: [...trip.packing, { id: `pk-${Date.now()}`, label, done: false }],
    });
  }

  async function handlePrepareItinerary(providerOverride?: "local" | "mock") {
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
        // Gateway reports endpoint errors cleanly.
      }
    }

    const context = [
      `Route: ${trip.origin || "Home"} -> ${trip.destination}`,
      `Duration: ${trip.days} days, ${trip.travelers} traveler(s)`,
      `Style: ${trip.style}`,
      `[BUDGET_TOTAL] ${formatInrFromPaise(split.total)} (${formatInrFromPaise(split.perPersonPerDay)}/person/day)`,
      `[BUDGET_TRANSPORT] ${formatInrFromPaise(split.transport)}`,
      `[BUDGET_STAY] ${formatInrFromPaise(split.stay)}`,
      `[BUDGET_FOOD] ${formatInrFromPaise(split.food)}`,
      `[BUDGET_ACTIVITIES] ${formatInrFromPaise(split.activities)}`,
      `[BUDGET_BUFFER] ${formatInrFromPaise(split.buffer)}`,
    ].join("\n");

    try {
      const p = await hubInvoke<GatewayPreviewData>("gateway_prepare", {
        input: {
          module: "trip-planner",
          agent: "itinerary-planner",
          provider: chosen,
          model: chosenModel,
          base_url: chosen === "local" ? baseUrl : null,
          key_id: chosen === "local" ? keyId : null,
          system_prompt: TRIP_SYSTEM_PROMPT,
          retrieved_context: context,
          user_message: `Build a ${trip.days}-day itinerary for ${trip.destination}.`,
          max_tokens: 750,
          redact: true,
        },
      });
      if (providerOverride) setProvider(providerOverride);
      setPreview(p);
    } catch (err) {
      setError(`Preview failed: ${String(err)}`);
    }
  }

  async function handleSendItinerary(editedPayload?: string) {
    if (!preview) return;
    setSending(true);
    setError(null);
    try {
      const res = await hubInvoke<GatewaySendResult>("gateway_send_approved", {
        approvalId: preview.approval_id,
        editedPayload,
      });
      const entry = {
        id: `tp-${Date.now()}`,
        createdAt: new Date().toISOString().slice(0, 16).replace("T", " "),
        label: `${trip.destination} (${trip.days}d) · ${res.tier_label} · ${formatInrFromPaise(res.cost_inr_paise)}`,
        content: res.content,
      };
      await persist({
        ...trip,
        savedItineraries: [entry, ...trip.savedItineraries].slice(0, 10),
      });
      setPreview(null);
      setNotice("Saved itinerary to trip-planner.db.");
    } catch (err) {
      setError(`Send failed: ${String(err)}`);
    } finally {
      setSending(false);
    }
  }

  return (
    <div style={{ padding: 24, maxWidth: 980, fontFamily: "sans-serif" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <div>
          <h1 style={{ margin: 0 }}>Trip Planner</h1>
          <p style={{ margin: "4px 0 0", color: "#555", fontSize: 13 }}>
            Deterministic INR budget split, packing checklist, and offline-first day-by-day itineraries.
          </p>
        </div>
        <button
          onClick={() => {
            void persist(SAMPLE_TRIP);
            setNotice("Loaded sample 4-day Coorg trip.");
          }}
        >
          Load Coorg sample
        </button>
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

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20, marginTop: 18 }}>
        <div style={{ display: "grid", gap: 10, alignContent: "start" }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>Trip details</h2>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <label style={{ fontSize: 13 }}>
              Origin
              <input value={trip.origin} onChange={(e) => void persist({ ...trip, origin: e.target.value })} placeholder="e.g. Bengaluru" style={{ width: "100%", padding: 6, marginTop: 4 }} />
            </label>
            <label style={{ fontSize: 13 }}>
              Destination
              <input value={trip.destination} onChange={(e) => void persist({ ...trip, destination: e.target.value })} placeholder="e.g. Coorg" style={{ width: "100%", padding: 6, marginTop: 4 }} />
            </label>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
            <label style={{ fontSize: 13 }}>
              Days
              <input type="number" min={1} max={30} value={trip.days} onChange={(e) => void persist({ ...trip, days: Math.max(1, Number(e.target.value) || 1) })} style={{ width: "100%", padding: 6, marginTop: 4 }} />
            </label>
            <label style={{ fontSize: 13 }}>
              Travelers
              <input type="number" min={1} max={20} value={trip.travelers} onChange={(e) => void persist({ ...trip, travelers: Math.max(1, Number(e.target.value) || 1) })} style={{ width: "100%", padding: 6, marginTop: 4 }} />
            </label>
            <label style={{ fontSize: 13 }}>
              Budget (INR)
              <input type="number" min={0} step={500} value={trip.totalBudgetInr} onChange={(e) => void persist({ ...trip, totalBudgetInr: Math.max(0, Number(e.target.value) || 0) })} style={{ width: "100%", padding: 6, marginTop: 4 }} />
            </label>
          </div>
          <label style={{ fontSize: 13 }}>
            Style
            <input value={trip.style} onChange={(e) => void persist({ ...trip, style: e.target.value })} style={{ width: "100%", padding: 6, marginTop: 4 }} />
          </label>

          <div style={{ padding: 12, borderRadius: 8, background: "#f8fafc", border: "1px solid #e2e8f0", fontSize: 12 }}>
            <strong>Computed INR Budget Split ({formatInrFromPaise(split.perPersonPerDay)}/person/day)</strong>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, marginTop: 6 }}>
              <span>Transport (25%): <strong>{formatInrFromPaise(split.transport)}</strong></span>
              <span>Stay (35%): <strong>{formatInrFromPaise(split.stay)}</strong></span>
              <span>Food (20%): <strong>{formatInrFromPaise(split.food)}</strong></span>
              <span>Activities (10%): <strong>{formatInrFromPaise(split.activities)}</strong></span>
              <span>Buffer (10%): <strong>{formatInrFromPaise(split.buffer)}</strong></span>
              <span>Total: <strong>{formatInrFromPaise(split.total)}</strong></span>
            </div>
          </div>
        </div>

        <div style={{ display: "grid", gap: 10, alignContent: "start" }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>Packing checklist</h2>
          <div style={{ display: "flex", gap: 6 }}>
            <input placeholder="Add item…" value={newPacking} onChange={(e) => setNewPacking(e.target.value)} style={{ flex: 1, padding: 6 }} />
            <button onClick={addPackingItem}>Add</button>
          </div>
          <div style={{ display: "grid", gap: 6 }}>
            {trip.packing.map((item) => (
              <div key={item.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 8px", border: "1px solid #e2e8f0", borderRadius: 6, background: "#fff", fontSize: 13 }}>
                <label style={{ display: "flex", gap: 8, alignItems: "center", textDecoration: item.done ? "line-through" : "none" }}>
                  <input
                    type="checkbox"
                    checked={item.done}
                    onChange={() =>
                      void persist({
                        ...trip,
                        packing: trip.packing.map((p) => (p.id === item.id ? { ...p, done: !p.done } : p)),
                      })
                    }
                  />
                  {item.label}
                </label>
                <button
                  onClick={() => void persist({ ...trip, packing: trip.packing.filter((p) => p.id !== item.id) })}
                  aria-label="Remove item"
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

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
        <button onClick={() => void handlePrepareItinerary()} disabled={!trip.destination.trim()}>
          Generate itinerary (via Gateway)
        </button>
      </div>

      {preview && (
        <GatewayPreviewDialog
          preview={preview}
          busy={sending}
          onSend={(edited) => void handleSendItinerary(edited)}
          onCancel={() => {
            void hubInvoke("gateway_cancel", { approvalId: preview.approval_id }).catch(() => {});
            setPreview(null);
          }}
          onUseLocal={() => {
            void hubInvoke("gateway_cancel", { approvalId: preview.approval_id }).catch(() => {});
            setPreview(null);
            void handlePrepareItinerary("local");
          }}
        />
      )}

      {trip.savedItineraries.map((it, idx) => (
        <AiResponseCard
          key={it.id}
          title={`Saved Itinerary`}
          meta={`${it.createdAt} · ${it.label}`}
          content={it.content}
          defaultCollapsed={idx > 0}
        />
      ))}
    </div>
  );
}
