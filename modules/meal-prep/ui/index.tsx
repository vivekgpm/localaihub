import { useCallback, useEffect, useState } from "react";
import { hubInvoke } from "../../../ui/shell/api";
import { AiResponseCard } from "../../../ui/shell/AiResponseCard";
import { formatInrFromPaise } from "../../../ui/shell/format";
import {
  GatewayPreviewDialog,
  type GatewayPreviewData,
} from "../../../ui/preview/GatewayPreviewDialog";

type DietType = "Vegetarian" | "Eggetarian" | "Non-Vegetarian" | "Vegan" | "Jain";
type MealSlot =
  | "Evening healthy snack"
  | "Breakfast"
  | "Lunch"
  | "Dinner"
  | "Post-workout bite";

interface SavedMealItem {
  id: string;
  kind?: "weekly" | "quick";
  title?: string;
  createdAt: string;
  label: string;
  content: string;
}

interface MealPrefs {
  diet: DietType;
  region: string;
  servings: number;
  maxPrepMinutes: number;
  weeklyBudgetInr: number;
  goal: string;
  pantry: string[];
  savedPlans: SavedMealItem[];
}

interface GatewaySendResult {
  content: string;
  tier_label: string;
  tokens_in: number;
  tokens_out: number;
  cost_inr_paise: number;
}

const SAMPLE_PREFS: Omit<MealPrefs, "savedPlans" | "diet"> = {
  region: "South & North Indian mix",
  servings: 2,
  maxPrepMinutes: 30,
  weeklyBudgetInr: 2500,
  goal: "High protein, weekday office-friendly tiffins",
  pantry: [
    "Moong dal",
    "Paneer",
    "Ragi flour",
    "Brown rice",
    "Curd",
    "Spinach",
    "Soya chunks",
    "Besan",
  ],
};

const EMPTY_PREFS: MealPrefs = {
  diet: "Vegetarian",
  region: "Pan-Indian",
  servings: 2,
  maxPrepMinutes: 30,
  weeklyBudgetInr: 2500,
  goal: "Balanced everyday meals",
  pantry: [],
  savedPlans: [],
};

function youtubeSearchUrl(query: string): string {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query.trim())}`;
}

/** Extracts likely recipe/dish names from saved Markdown tables or headings for deterministic YouTube search links. */
function extractDishQueries(content: string, fallbackQuery: string): string[] {
  const found = new Set<string>();
  const boldRe = /\*\*([A-Za-z][A-Za-z0-9 '&\-()]{3,38})\*\*/g;
  const skip = /^(day|breakfast|lunch|dinner|mon|tue|wed|thu|fri|sat|sun|note|ingredients|steps|step|prep|cook|time|tip|swap|produce|proteins|dairy|staples|spices|grocery|nutrition|summary|total)/i;
  let m: RegExpExecArray | null;
  while ((m = boldRe.exec(content)) !== null) {
    const candidate = m[1].trim();
    if (!skip.test(candidate) && candidate.split(/\s+/).length >= 2) {
      found.add(candidate);
    }
    if (found.size >= 4) break;
  }
  if (found.size === 0) found.add(fallbackQuery);
  return Array.from(found);
}

function buildWeeklySystemPrompt(diet: DietType): string {
  return (
    "You are a practical Indian home-cooking Meal Prep Planner. " +
    `STRICT DIET RULE: ALL recipes MUST strictly follow '${diet}'. Never include ingredients outside this diet. ` +
    "Create a 7-day breakfast/lunch/dinner plan with trending high-protein Indian options matching the user's region, prep-time limit, and INR budget. " +
    "Use the exact code-computed daily budget per person provided. " +
    "Use clean plain text inside table cells (no raw HTML like <br> tags). " +
    "For key dishes, include a Markdown YouTube search link formatted strictly as `[Watch on YouTube](https://www.youtube.com/results?search_query=<dish+name>+recipe)` — NEVER invent specific `watch?v=` video IDs. " +
    "End with a grouped grocery list (Produce, Proteins/Dairy, Staples/Spices). " +
    "Keep advice culinary only — never prescribe diets for medical conditions."
  );
}

function buildQuickRecipeSystemPrompt(diet: DietType, mealSlot: MealSlot): string {
  return (
    "You are a quick Indian home-cooking recipe helper. " +
    `STRICT DIET RULE: the recipe MUST strictly follow '${diet}'. Never include ingredients outside this diet. ` +
    `Create ONE delicious, practical recipe for '${mealSlot}' within the user's time limit, preferring pantry ingredients on hand. ` +
    "Format cleanly with short sections: Ingredients (exact quantities for servings), Step-by-step (5–6 crisp steps), Prep & Cook Time, Quick Swap/Nutrition Note, and a YouTube Video Reference link formatted strictly as `[Watch recipe videos on YouTube](https://www.youtube.com/results?search_query=<recipe+name>+recipe)` — NEVER invent `watch?v=` video IDs. " +
    "Do not use raw HTML tags like <br>. Culinary guidance only — never medical advice."
  );
}

export default function MealPrepModule() {
  const [prefs, setPrefs] = useState<MealPrefs>(EMPTY_PREFS);
  const [dietRemembered, setDietRemembered] = useState(false);
  const [mode, setMode] = useState<"weekly" | "quick">("weekly");
  const [pantryInput, setPantryInput] = useState("");

  // Quick single-meal / evening snack options
  const [mealSlot, setMealSlot] = useState<MealSlot>("Evening healthy snack");
  const [quickMinutes, setQuickMinutes] = useState(15);
  const [quickCraving, setQuickCraving] = useState("Crunchy, savory, high-protein");

  const [provider, setProvider] = useState<"local" | "mock">("local");
  const [baseUrl, setBaseUrl] = useState("http://localhost:3001/v1");
  const [model, setModel] = useState("llama3");
  const [keyId, setKeyId] = useState("provider:freellmapi");
  const [preview, setPreview] = useState<GatewayPreviewData | null>(null);
  const [pendingMeta, setPendingMeta] = useState<{ kind: "weekly" | "quick"; title: string }>({
    kind: "weekly",
    title: "Weekly Meal Plan",
  });
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPersisted = useCallback(async () => {
    try {
      const [rawState, rawDefaultDiet] = await Promise.all([
        hubInvoke<string | null>("module_kv_get", {
          moduleId: "meal-prep",
          key: "state",
        }),
        hubInvoke<string | null>("module_kv_get", {
          moduleId: "meal-prep",
          key: "default_diet",
        }),
      ]);

      const rememberedDiet = rawDefaultDiet as DietType | null;
      if (rawState) {
        const parsed = JSON.parse(rawState) as MealPrefs;
        const diet = rememberedDiet ?? parsed.diet ?? "Vegetarian";
        setPrefs({ ...parsed, diet });
        setDietRemembered(true);
      } else if (rememberedDiet) {
        setPrefs((prev) => ({ ...prev, diet: rememberedDiet }));
        setDietRemembered(true);
      }
    } catch (err) {
      setError(`Failed to load meal prep data: ${String(err)}`);
    }
  }, []);

  useEffect(() => {
    void loadPersisted();
  }, [loadPersisted]);

  async function persist(next: MealPrefs) {
    setPrefs(next);
    try {
      await hubInvoke("module_kv_set", {
        moduleId: "meal-prep",
        key: "state",
        value: JSON.stringify(next),
      });
    } catch (err) {
      setError(`Failed to save: ${String(err)}`);
    }
  }

  async function handleDietChange(diet: DietType) {
    setDietRemembered(true);
    try {
      await hubInvoke("module_kv_set", {
        moduleId: "meal-prep",
        key: "default_diet",
        value: diet,
      });
    } catch (err) {
      setError(`Failed to save default diet: ${String(err)}`);
    }
    await persist({ ...prefs, diet });
    setNotice(`Remembered '${diet}' as your default diet for all future meal plans & quick recipes.`);
  }

  // Deterministic INR budget math (integer paise)
  const weeklyBudgetPaise = Math.max(0, Math.round(prefs.weeklyBudgetInr * 100));
  const dailyPerPersonPaise = Math.round(
    weeklyBudgetPaise / Math.max(1, prefs.servings * 7)
  );

  function addPantryItem() {
    const item = pantryInput.trim();
    if (!item) return;
    if (prefs.pantry.some((p) => p.toLowerCase() === item.toLowerCase())) {
      setPantryInput("");
      return;
    }
    setPantryInput("");
    void persist({ ...prefs, pantry: [...prefs.pantry, item] });
  }

  async function resolveLocalModel(chosen: "local" | "mock"): Promise<string> {
    if (chosen === "mock") return "mock-small-v1";
    let chosenModel = model;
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
      // Gateway surfaces errors.
    }
    return chosenModel;
  }

  async function handlePrepareWeekly(providerOverride?: "local" | "mock") {
    const chosen = providerOverride ?? provider;
    setError(null);
    const chosenModel = await resolveLocalModel(chosen);

    const context = [
      `Default Diet (STRICT): ${prefs.diet}`,
      `Regional style: ${prefs.region}`,
      `Servings: ${prefs.servings}`,
      `Max active prep time: ${prefs.maxPrepMinutes} min/meal`,
      `Goal: ${prefs.goal}`,
      `[BUDGET_WEEK] Weekly budget: ${formatInrFromPaise(weeklyBudgetPaise)}`,
      `[BUDGET_DAY_PERSON] Computed per-person daily target: ${formatInrFromPaise(dailyPerPersonPaise)}`,
      `Already in pantry: ${prefs.pantry.length ? prefs.pantry.join(", ") : "none listed"}`,
    ].join("\n");

    try {
      const p = await hubInvoke<GatewayPreviewData>("gateway_prepare", {
        input: {
          module: "meal-prep",
          agent: "meal-planner",
          provider: chosen,
          model: chosenModel,
          base_url: chosen === "local" ? baseUrl : null,
          key_id: chosen === "local" ? keyId : null,
          system_prompt: buildWeeklySystemPrompt(prefs.diet),
          retrieved_context: context,
          user_message: `Generate a trending 7-day ${prefs.diet} Indian meal prep plan and consolidated grocery list.`,
          max_tokens: 900,
          redact: true,
        },
      });
      if (providerOverride) setProvider(providerOverride);
      setPendingMeta({ kind: "weekly", title: `7-Day Meal Plan · ${prefs.diet}` });
      setPreview(p);
    } catch (err) {
      setError(`Preview failed: ${String(err)}`);
    }
  }

  async function handlePrepareQuick(providerOverride?: "local" | "mock") {
    const chosen = providerOverride ?? provider;
    setError(null);
    const chosenModel = await resolveLocalModel(chosen);

    const context = [
      `Default Diet (STRICT): ${prefs.diet}`,
      `Meal slot: ${mealSlot}`,
      `Regional style: ${prefs.region}`,
      `Servings: ${prefs.servings}`,
      `Time available: ${quickMinutes} minutes`,
      `Craving / style note: ${quickCraving || "healthy & tasty"}`,
      `Pantry on hand (prefer these): ${prefs.pantry.length ? prefs.pantry.join(", ") : "basic Indian kitchen staples"}`,
    ].join("\n");

    try {
      const p = await hubInvoke<GatewayPreviewData>("gateway_prepare", {
        input: {
          module: "meal-prep",
          agent: "quick-recipe",
          provider: chosen,
          model: chosenModel,
          base_url: chosen === "local" ? baseUrl : null,
          key_id: chosen === "local" ? keyId : null,
          system_prompt: buildQuickRecipeSystemPrompt(prefs.diet, mealSlot),
          retrieved_context: context,
          user_message: `Give me one quick ${prefs.diet} ${mealSlot.toLowerCase()} recipe I can make in ${quickMinutes} minutes.`,
          max_tokens: 550,
          redact: true,
        },
      });
      if (providerOverride) setProvider(providerOverride);
      setPendingMeta({ kind: "quick", title: `${mealSlot} · ${prefs.diet}` });
      setPreview(p);
    } catch (err) {
      setError(`Preview failed: ${String(err)}`);
    }
  }

  async function handleSendPlan(editedPayload?: string) {
    if (!preview) return;
    setSending(true);
    setError(null);
    try {
      const res = await hubInvoke<GatewaySendResult>("gateway_send_approved", {
        approvalId: preview.approval_id,
        editedPayload,
      });
      const saved: SavedMealItem = {
        id: `mp-${Date.now()}`,
        kind: pendingMeta.kind,
        title: pendingMeta.title,
        createdAt: new Date().toISOString().slice(0, 16).replace("T", " "),
        label: `${res.tier_label} · ${res.tokens_in}→${res.tokens_out} tokens · ${formatInrFromPaise(res.cost_inr_paise)}`,
        content: res.content,
      };
      await persist({ ...prefs, savedPlans: [saved, ...prefs.savedPlans].slice(0, 15) });
      setPreview(null);
      setNotice(`Saved '${pendingMeta.title}' to meal-prep.db.`);
    } catch (err) {
      const msg = String(err);
      if (msg.includes("Preview expired or already sent")) setPreview(null);
      setError(`Send failed: ${msg}`);
    } finally {
      setSending(false);
    }
  }

  return (
    <div style={{ padding: 24, maxWidth: 1000, fontFamily: "sans-serif" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ margin: 0 }}>Meal Prep</h1>
          <p style={{ margin: "4px 0 0", color: "#555", fontSize: 13 }}>
            Remembered default diet, 7-day Indian meal plans, and quick single-meal / evening snack recipes.
          </p>
        </div>
        <button
          onClick={() => {
            void persist({ ...prefs, ...SAMPLE_PREFS, diet: prefs.diet });
            setNotice(`Loaded sample pantry & budget (kept your default diet: ${prefs.diet}).`);
          }}
        >
          Load sample prefs
        </button>
      </div>

      {/* Mode tabs */}
      <div style={{ display: "flex", gap: 8, marginTop: 14, borderBottom: "1.5px solid var(--pop-surface-variant)", paddingBottom: 8 }}>
        <button
          className={mode === "weekly" ? "pop-btn-primary" : undefined}
          onClick={() => setMode("weekly")}
        >
          Weekly Meal Prep (7 days)
        </button>
        <button
          className={mode === "quick" ? "pop-btn-secondary" : undefined}
          onClick={() => setMode("quick")}
        >
          Quick Single Recipe (Snack / 1 Meal)
        </button>
      </div>

      {notice && (
        <div style={{ marginTop: 10, padding: "8px 12px", borderRadius: 8, background: "#eff6ff", border: "1px solid #93c5fd", fontSize: 13 }}>
          {notice}
        </div>
      )}
      {error && (
        <div style={{ marginTop: 10, padding: "8px 12px", borderRadius: 8, background: "#fef2f2", border: "1px solid #fca5a5", fontSize: 13, color: "#991b1b" }}>
          {error}
        </div>
      )}

      {/* Always-visible Default Diet + Pantry summary */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20, marginTop: 16 }}>
        <div style={{ display: "grid", gap: 10, alignContent: "start" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <h2 style={{ fontSize: 15, margin: 0 }}>
              {mode === "weekly" ? "Preferences & budget" : "Your quick-recipe setup"}
            </h2>
            {dietRemembered && (
              <span className="studio-chip studio-chip-emerald">
                Default: {prefs.diet}
              </span>
            )}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <label style={{ fontSize: 13 }}>
              Default Diet (remembered)
              <select
                value={prefs.diet}
                onChange={(e) => void handleDietChange(e.target.value as DietType)}
                style={{ width: "100%", padding: 6, marginTop: 4 }}
              >
                <option>Vegetarian</option>
                <option>Eggetarian</option>
                <option>Non-Vegetarian</option>
                <option>Vegan</option>
                <option>Jain</option>
              </select>
            </label>
            <label style={{ fontSize: 13 }}>
              Servings
              <input
                type="number"
                min={1}
                max={12}
                value={prefs.servings}
                onChange={(e) =>
                  void persist({ ...prefs, servings: Math.max(1, Number(e.target.value) || 1) })
                }
                style={{ width: "100%", padding: 6, marginTop: 4 }}
              />
            </label>
          </div>

          {mode === "weekly" ? (
            <>
              <label style={{ fontSize: 13 }}>
                Cuisine / region
                <input
                  value={prefs.region}
                  onChange={(e) => void persist({ ...prefs, region: e.target.value })}
                  style={{ width: "100%", padding: 6, marginTop: 4 }}
                />
              </label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <label style={{ fontSize: 13 }}>
                  Weekly budget (INR)
                  <input
                    type="number"
                    min={0}
                    step={100}
                    value={prefs.weeklyBudgetInr}
                    onChange={(e) =>
                      void persist({
                        ...prefs,
                        weeklyBudgetInr: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    style={{ width: "100%", padding: 6, marginTop: 4 }}
                  />
                </label>
                <label style={{ fontSize: 13 }}>
                  Max prep (min)
                  <input
                    type="number"
                    min={10}
                    max={120}
                    value={prefs.maxPrepMinutes}
                    onChange={(e) =>
                      void persist({
                        ...prefs,
                        maxPrepMinutes: Math.max(10, Number(e.target.value) || 30),
                      })
                    }
                    style={{ width: "100%", padding: 6, marginTop: 4 }}
                  />
                </label>
              </div>
              <div style={{ fontSize: 12, padding: 8, background: "#f0fdf4", border: "1px solid #86efac", borderRadius: 8 }}>
                Computed target: <strong>{formatInrFromPaise(dailyPerPersonPaise)}</strong> / person / day
              </div>
              <label style={{ fontSize: 13 }}>
                Goal
                <input
                  value={prefs.goal}
                  onChange={(e) => void persist({ ...prefs, goal: e.target.value })}
                  style={{ width: "100%", padding: 6, marginTop: 4 }}
                />
              </label>
            </>
          ) : (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "1.4fr 0.8fr", gap: 8 }}>
                <label style={{ fontSize: 13 }}>
                  What are you cooking?
                  <select
                    value={mealSlot}
                    onChange={(e) => setMealSlot(e.target.value as MealSlot)}
                    style={{ width: "100%", padding: 6, marginTop: 4 }}
                  >
                    <option>Evening healthy snack</option>
                    <option>Breakfast</option>
                    <option>Lunch</option>
                    <option>Dinner</option>
                    <option>Post-workout bite</option>
                  </select>
                </label>
                <label style={{ fontSize: 13 }}>
                  Time (min)
                  <select
                    value={quickMinutes}
                    onChange={(e) => setQuickMinutes(Number(e.target.value))}
                    style={{ width: "100%", padding: 6, marginTop: 4 }}
                  >
                    <option value={10}>10 min</option>
                    <option value={15}>15 min</option>
                    <option value={20}>20 min</option>
                    <option value={30}>30 min</option>
                  </select>
                </label>
              </div>
              <label style={{ fontSize: 13 }}>
                Craving / ingredient mood
                <input
                  value={quickCraving}
                  onChange={(e) => setQuickCraving(e.target.value)}
                  placeholder="e.g. Crunchy makhana, spicy sprouts chaat, low oil…"
                  style={{ width: "100%", padding: 6, marginTop: 4 }}
                />
              </label>
            </>
          )}
        </div>

        <div style={{ display: "grid", gap: 10, alignContent: "start" }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>Pantry (use first)</h2>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              placeholder="e.g. Paneer, Moong dal, Makhana, Oats…"
              value={pantryInput}
              onChange={(e) => setPantryInput(e.target.value)}
              style={{ flex: 1, padding: 6 }}
            />
            <button onClick={addPantryItem}>Add</button>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {prefs.pantry.map((item) => (
              <span
                key={item}
                className="studio-chip studio-chip-cobalt"
                style={{ gap: 6, padding: "4px 10px" }}
              >
                {item}
                <button
                  onClick={() =>
                    void persist({ ...prefs, pantry: prefs.pantry.filter((p) => p !== item) })
                  }
                  style={{ border: "none", background: "transparent", cursor: "pointer", padding: 0, fontWeight: 800 }}
                  aria-label={`Remove ${item}`}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Gateway action bar */}
      <div
        style={{
          marginTop: 20,
          padding: 14,
          borderRadius: 12,
          border: "1.5px solid var(--pop-outline-variant)",
          background: "var(--pop-surface-low)",
          display: "flex",
          gap: 10,
          flexWrap: "wrap",
          alignItems: "center",
        }}
      >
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
        {mode === "weekly" ? (
          <button className="pop-btn-primary" onClick={() => void handlePrepareWeekly()}>
            Generate 7-day {prefs.diet} plan (via Gateway)
          </button>
        ) : (
          <button className="pop-btn-secondary" onClick={() => void handlePrepareQuick()}>
            Get 1 quick {prefs.diet} {mealSlot.toLowerCase()} (via Gateway)
          </button>
        )}
      </div>

      {preview && (
        <GatewayPreviewDialog
          preview={preview}
          busy={sending}
          onSend={(edited) => void handleSendPlan(edited)}
          onCancel={() => {
            void hubInvoke("gateway_cancel", { approvalId: preview.approval_id }).catch(() => {});
            setPreview(null);
          }}
          onUseLocal={() => {
            void hubInvoke("gateway_cancel", { approvalId: preview.approval_id }).catch(() => {});
            setPreview(null);
            if (mode === "weekly") void handlePrepareWeekly("local");
            else void handlePrepareQuick("local");
          }}
        />
      )}

      {prefs.savedPlans.map((p, idx) => {
        const ytQueries = extractDishQueries(
          p.content,
          `${p.title ?? "Indian healthy recipe"} ${prefs.diet}`
        );
        return (
          <div key={p.id}>
            <div className="yt-quick-bar">
              <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--pop-muted)" }}>
                Video references:
              </span>
              {ytQueries.map((q) => (
                <a
                  key={q}
                  href={youtubeSearchUrl(`${q} ${prefs.diet} recipe`)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ai-md-link youtube"
                >
                  ▶ {q}
                </a>
              ))}
            </div>
            <AiResponseCard
              title={p.title ?? (p.kind === "quick" ? "Quick Recipe" : "Weekly Meal Plan")}
              meta={`${p.createdAt} · ${p.label}`}
              content={p.content}
              defaultCollapsed={idx > 0}
            />
          </div>
        );
      })}
    </div>
  );
}
