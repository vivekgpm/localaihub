import { useCallback, useEffect, useMemo, useState } from "react";
import { hubInvoke } from "../../../ui/shell/api";
import { AiResponseCard } from "../../../ui/shell/AiResponseCard";
import { formatInrFromPaise } from "../../../ui/shell/format";
import {
  GatewayPreviewDialog,
  type GatewayPreviewData,
} from "../../../ui/preview/GatewayPreviewDialog";

type MasteryStatus = "needs_help" | "in_progress" | "confident";

interface TopicItem {
  id: string;
  title: string;
  status: MasteryStatus;
}

interface TutorProfile {
  nickname: string;
  board: "CBSE" | "ICSE" | "State";
  grade: number;
  subject: string;
  dailyMinutes: number;
  teachingMethod: string;
  level: string;
  topics: TopicItem[];
}

interface SavedPlan {
  id: string;
  createdAt: string;
  subject: string;
  grade: number;
  providerLabel: string;
  content: string;
}

interface SavedLesson {
  id: string;
  topicId: string;
  topicTitle: string;
  createdAt: string;
  subject: string;
  grade: number;
  board: string;
  providerLabel: string;
  content: string;
}

interface GatewaySendResult {
  content: string;
  tier_label: string;
  tokens_in: number;
  tokens_out: number;
  cost_inr_paise: number;
}

function buildMostViewedYouTubeUrl(query: string): string {
  // `sp=CAMSAhAB` is YouTube's built-in "Sort by: View count" filter (videos only).
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(query.trim())}&sp=CAMSAhAB`;
}

function buildLessonSystemPrompt(profile: TutorProfile): string {
  return (
    `You are a patient, crystal-clear Home Tutor teaching ${profile.board} Grade ${profile.grade} ${profile.subject}. ` +
    `Adapt to this student's level (${profile.level}) and preferred teaching style (${profile.teachingMethod}). ` +
    "Structure the lesson explanation cleanly with Markdown sections: " +
    "### Big Idea (plain-language intuition), " +
    "### Key Concepts & Formulas, " +
    "### Worked Examples (2 step-by-step examples matching the grade level), " +
    "### Common Mistakes to Avoid, " +
    "### Quick Practice (3 short questions with brief hints), " +
    "and a YouTube video reference link strictly formatted as " +
    "`[Watch most-viewed videos on YouTube](https://www.youtube.com/results?search_query=<board+class+grade+chapter>&sp=CAMSAhAB)` — " +
    "NEVER invent specific `watch?v=` video IDs or view counts. Do not ask for or echo personal identifying details."
  );
}

const SAMPLE_PROFILE: TutorProfile = {
  nickname: "Student A",
  board: "CBSE",
  grade: 8,
  subject: "Mathematics",
  dailyMinutes: 45,
  teachingMethod: "Visual & step-by-step",
  level: "Average — needs extra practice on word problems",
  topics: [
    { id: "t1", title: "Linear Equations in One Variable", status: "needs_help" },
    { id: "t2", title: "Understanding Quadrilaterals", status: "needs_help" },
    { id: "t3", title: "Squares and Square Roots", status: "in_progress" },
    { id: "t4", title: "Comparing Quantities (Percentages & Interest)", status: "needs_help" },
    { id: "t5", title: "Algebraic Expressions and Identities", status: "in_progress" },
    { id: "t6", title: "Rational Numbers", status: "confident" },
  ],
};

const EMPTY_PROFILE: TutorProfile = {
  nickname: "Student A",
  board: "CBSE",
  grade: 8,
  subject: "Mathematics",
  dailyMinutes: 45,
  teachingMethod: "Visual & step-by-step",
  level: "Comfortable with basics",
  topics: [],
};

const STATUS_WEIGHT: Record<MasteryStatus, number> = {
  needs_help: 3,
  in_progress: 2,
  confident: 1,
};

const STATUS_LABEL: Record<MasteryStatus, string> = {
  needs_help: "Needs help",
  in_progress: "In progress",
  confident: "Confident",
};

const TUTOR_SYSTEM_PROMPT =
  "You are a patient, practical Home Tutor for Indian school students (CBSE/ICSE/State boards). " +
  "Build a concrete 7-day study plan matching the exact code-computed weekly minutes provided per topic. " +
  "Match the learner's grade, comfort level, and preferred teaching method. " +
  "Include brief daily activities and 2 short self-check ideas per weak topic. " +
  "Do not ask for or echo personal identifying details.";

/** Deterministic weekly minute allocation (code does the math, never the LLM). */
function allocateWeeklyMinutes(topics: TopicItem[], dailyMinutes: number) {
  const weeklyTotal = Math.max(0, Math.round(dailyMinutes) * 7);
  if (topics.length === 0 || weeklyTotal === 0) return [];
  const totalWeight = topics.reduce((acc, t) => acc + STATUS_WEIGHT[t.status], 0);
  let assigned = 0;
  return topics.map((t, idx) => {
    const minutes =
      idx === topics.length - 1
        ? weeklyTotal - assigned
        : Math.round((weeklyTotal * STATUS_WEIGHT[t.status]) / totalWeight);
    assigned += minutes;
    return { ...t, minutes };
  });
}

export default function TutorModule() {
  const [profile, setProfile] = useState<TutorProfile>(EMPTY_PROFILE);
  const [savedPlans, setSavedPlans] = useState<SavedPlan[]>([]);
  const [savedLessons, setSavedLessons] = useState<SavedLesson[]>([]);
  const [activeTab, setActiveTab] = useState<"planner" | "lessons">("planner");
  const [newTopic, setNewTopic] = useState("");
  const [provider, setProvider] = useState<"local" | "mock">("local");
  const [baseUrl, setBaseUrl] = useState("http://localhost:3001/v1");
  const [model, setModel] = useState("llama3");
  const [keyId, setKeyId] = useState("provider:freellmapi");
  const [preview, setPreview] = useState<GatewayPreviewData | null>(null);
  const [pendingAction, setPendingAction] = useState<
    { kind: "plan" } | { kind: "lesson"; topic: TopicItem }
  >({ kind: "plan" });
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadPersisted = useCallback(async () => {
    try {
      const [rawProfile, rawPlans, rawLessons] = await Promise.all([
        hubInvoke<string | null>("module_kv_get", { moduleId: "tutor", key: "profile" }),
        hubInvoke<string | null>("module_kv_get", { moduleId: "tutor", key: "plans" }),
        hubInvoke<string | null>("module_kv_get", { moduleId: "tutor", key: "lessons" }),
      ]);
      if (rawProfile) setProfile(JSON.parse(rawProfile) as TutorProfile);
      if (rawPlans) setSavedPlans(JSON.parse(rawPlans) as SavedPlan[]);
      if (rawLessons) setSavedLessons(JSON.parse(rawLessons) as SavedLesson[]);
    } catch (err) {
      setError(`Failed to load saved tutor data: ${String(err)}`);
    }
  }, []);

  useEffect(() => {
    void loadPersisted();
  }, [loadPersisted]);

  async function saveProfile(next: TutorProfile) {
    setProfile(next);
    try {
      await hubInvoke("module_kv_set", {
        moduleId: "tutor",
        key: "profile",
        value: JSON.stringify(next),
      });
    } catch (err) {
      setError(`Could not save profile: ${String(err)}`);
    }
  }

  const allocations = useMemo(
    () => allocateWeeklyMinutes(profile.topics, profile.dailyMinutes),
    [profile.topics, profile.dailyMinutes]
  );

  function handleAddTopic() {
    const title = newTopic.trim();
    if (!title) return;
    const next: TutorProfile = {
      ...profile,
      topics: [...profile.topics, { id: `t-${Date.now()}`, title, status: "needs_help" }],
    };
    setNewTopic("");
    void saveProfile(next);
  }

  function handleTopicStatus(id: string, status: MasteryStatus) {
    void saveProfile({
      ...profile,
      topics: profile.topics.map((t) => (t.id === id ? { ...t, status } : t)),
    });
  }

  function handleRemoveTopic(id: string) {
    void saveProfile({
      ...profile,
      topics: profile.topics.filter((t) => t.id !== id),
    });
  }

  async function resolveTutorModel(chosen: "local" | "mock"): Promise<string> {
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
      // Let gateway surface connection error cleanly.
    }
    return chosenModel;
  }

  async function handlePrepareLesson(topic: TopicItem, providerOverride?: "local" | "mock") {
    const chosen = providerOverride ?? provider;
    setError(null);
    setNotice(null);
    const chosenModel = await resolveTutorModel(chosen);

    const ytQuery = `${profile.board} class ${profile.grade} ${profile.subject} ${topic.title} explanation`;
    const contextLines = [
      `Board/Grade/Subject: ${profile.board} Grade ${profile.grade} ${profile.subject}`,
      `Chapter/Topic: ${topic.title}`,
      `Mastery status: ${STATUS_LABEL[topic.status]}`,
      `Learner level: ${profile.level}`,
      `Teaching method: ${profile.teachingMethod}`,
      `Most-viewed YouTube reference query URL: ${buildMostViewedYouTubeUrl(ytQuery)}`,
    ];

    try {
      const p = await hubInvoke<GatewayPreviewData>("gateway_prepare", {
        input: {
          module: "tutor",
          agent: "lesson-explainer",
          provider: chosen,
          model: chosenModel,
          base_url: chosen === "local" ? baseUrl : null,
          key_id: chosen === "local" ? keyId : null,
          system_prompt: buildLessonSystemPrompt(profile),
          retrieved_context: contextLines.join("\n"),
          user_message: `Explain the chapter '${topic.title}' step by step for a ${profile.board} Grade ${profile.grade} student.`,
          max_tokens: 900,
          redact: true,
        },
      });
      if (providerOverride) setProvider(providerOverride);
      setPendingAction({ kind: "lesson", topic });
      setActiveTab("lessons");
      setPreview(p);
    } catch (err) {
      setError(`Lesson preview failed: ${String(err)}`);
    }
  }

  async function handlePreparePlan(providerOverride?: "local" | "mock") {
    const chosen = providerOverride ?? provider;
    setError(null);
    setNotice(null);
    const chosenModel = await resolveTutorModel(chosen);

    const totalWeekly = profile.dailyMinutes * 7;
    const contextLines = [
      `Learner: ${profile.nickname || "Student"} (${profile.board}, Grade ${profile.grade})`,
      `Subject: ${profile.subject}`,
      `Current level: ${profile.level}`,
      `Preferred teaching method: ${profile.teachingMethod}`,
      `Deterministic weekly budget: ${totalWeekly} minutes (${profile.dailyMinutes} min/day)`,
      ...allocations.map(
        (a, i) => `[TOPIC_${i + 1}] ${a.title} — ${STATUS_LABEL[a.status]} — ${a.minutes} min/week`
      ),
    ];

    try {
      const p = await hubInvoke<GatewayPreviewData>("gateway_prepare", {
        input: {
          module: "tutor",
          agent: "study-planner",
          provider: chosen,
          model: chosenModel,
          base_url: chosen === "local" ? baseUrl : null,
          key_id: chosen === "local" ? keyId : null,
          system_prompt: TUTOR_SYSTEM_PROMPT,
          retrieved_context: contextLines.join("\n"),
          user_message: "Create a structured 7-day learning plan using the exact topic minutes above.",
          max_tokens: 800,
          redact: true,
        },
      });
      if (providerOverride) setProvider(providerOverride);
      setPendingAction({ kind: "plan" });
      setActiveTab("planner");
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
      const providerLabel = `${res.tier_label} · ${res.tokens_in}→${res.tokens_out} tokens · ${formatInrFromPaise(res.cost_inr_paise)}`;

      if (pendingAction.kind === "lesson") {
        const newLesson: SavedLesson = {
          id: `lesson-${Date.now()}`,
          topicId: pendingAction.topic.id,
          topicTitle: pendingAction.topic.title,
          createdAt: new Date().toISOString().slice(0, 16).replace("T", " "),
          subject: profile.subject,
          grade: profile.grade,
          board: profile.board,
          providerLabel,
          content: res.content,
        };
        const updated = [newLesson, ...savedLessons.filter((l) => l.topicTitle !== pendingAction.topic.title)].slice(0, 20);
        setSavedLessons(updated);
        await hubInvoke("module_kv_set", {
          moduleId: "tutor",
          key: "lessons",
          value: JSON.stringify(updated),
        });
        setPreview(null);
        setActiveTab("lessons");
        setNotice(`Saved lesson explanation for '${pendingAction.topic.title}' to tutor.db.`);
      } else {
        const newPlan: SavedPlan = {
          id: `plan-${Date.now()}`,
          createdAt: new Date().toISOString().slice(0, 16).replace("T", " "),
          subject: profile.subject,
          grade: profile.grade,
          providerLabel,
          content: res.content,
        };
        const updated = [newPlan, ...savedPlans].slice(0, 10);
        setSavedPlans(updated);
        await hubInvoke("module_kv_set", {
          moduleId: "tutor",
          key: "plans",
          value: JSON.stringify(updated),
        });
        setPreview(null);
        setNotice("Weekly learning plan saved to tutor.db.");
      }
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
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <div>
          <h1 style={{ margin: 0 }}>Home Tutor</h1>
          <p style={{ margin: "4px 0 0", color: "#555", fontSize: 13 }}>
            Syllabus analysis &amp; tailored weekly study plans — zero core changes needed to mount this module.
          </p>
        </div>
        <button
          onClick={() => {
            void saveProfile(SAMPLE_PROFILE);
            setNotice("Loaded synthetic CBSE Class 8 Maths syllabus.");
          }}
        >
          Load CBSE Class 8 sample
        </button>
      </div>

      <div
        style={{
          marginTop: 12,
          padding: "8px 12px",
          borderRadius: 6,
          background: "#fffbeb",
          border: "1px solid #fcd34d",
          fontSize: 12,
          color: "#92400e",
        }}
      >
        Privacy note (DPDP kids&apos; data): use a nickname instead of your child&apos;s real name or school details.
      </div>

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

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 20, marginTop: 18 }}>
        {/* Left: Learner profile */}
        <div style={{ display: "grid", gap: 10, alignContent: "start" }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>Learner profile</h2>
          <label style={{ fontSize: 13 }}>
            Nickname (no real name needed)
            <input
              value={profile.nickname}
              onChange={(e) => void saveProfile({ ...profile, nickname: e.target.value })}
              style={{ width: "100%", padding: 6, marginTop: 4 }}
            />
          </label>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
            <label style={{ fontSize: 13 }}>
              Board
              <select
                value={profile.board}
                onChange={(e) =>
                  void saveProfile({
                    ...profile,
                    board: e.target.value as TutorProfile["board"],
                  })
                }
                style={{ width: "100%", padding: 6, marginTop: 4 }}
              >
                <option value="CBSE">CBSE</option>
                <option value="ICSE">ICSE</option>
                <option value="State">State</option>
              </select>
            </label>
            <label style={{ fontSize: 13 }}>
              Grade
              <input
                type="number"
                min={1}
                max={12}
                value={profile.grade}
                onChange={(e) =>
                  void saveProfile({
                    ...profile,
                    grade: Math.max(1, Math.min(12, Number(e.target.value) || 1)),
                  })
                }
                style={{ width: "100%", padding: 6, marginTop: 4 }}
              />
            </label>
            <label style={{ fontSize: 13 }}>
              Daily min
              <input
                type="number"
                min={15}
                max={240}
                step={5}
                value={profile.dailyMinutes}
                onChange={(e) =>
                  void saveProfile({
                    ...profile,
                    dailyMinutes: Math.max(15, Math.min(240, Number(e.target.value) || 30)),
                  })
                }
                style={{ width: "100%", padding: 6, marginTop: 4 }}
              />
            </label>
          </div>
          <label style={{ fontSize: 13 }}>
            Subject
            <input
              value={profile.subject}
              onChange={(e) => void saveProfile({ ...profile, subject: e.target.value })}
              style={{ width: "100%", padding: 6, marginTop: 4 }}
            />
          </label>
          <label style={{ fontSize: 13 }}>
            Preferred teaching method
            <select
              value={profile.teachingMethod}
              onChange={(e) => void saveProfile({ ...profile, teachingMethod: e.target.value })}
              style={{ width: "100%", padding: 6, marginTop: 4 }}
            >
              <option>Visual &amp; step-by-step</option>
              <option>Story-based &amp; real-world examples</option>
              <option>Practice-heavy (worksheet focus)</option>
              <option>Concept-first &amp; spaced revision</option>
            </select>
          </label>
          <label style={{ fontSize: 13 }}>
            Current understanding level
            <input
              value={profile.level}
              onChange={(e) => void saveProfile({ ...profile, level: e.target.value })}
              style={{ width: "100%", padding: 6, marginTop: 4 }}
            />
          </label>
        </div>

        {/* Right: Syllabus + deterministic time allocation */}
        <div style={{ display: "grid", gap: 10, alignContent: "start" }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>
            Syllabus &amp; weekly time ({profile.dailyMinutes * 7} min total)
          </h2>
          <div style={{ display: "flex", gap: 6 }}>
            <input
              placeholder="Add chapter / topic…"
              value={newTopic}
              onChange={(e) => setNewTopic(e.target.value)}
              style={{ flex: 1, padding: 6 }}
            />
            <button onClick={handleAddTopic}>Add</button>
          </div>

          {allocations.length === 0 ? (
            <p style={{ fontSize: 13, color: "#666" }}>
              Add syllabus topics above, or click <strong>Load CBSE Class 8 sample</strong>.
            </p>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>
              {allocations.map((t) => {
                const baseQuery = `${profile.board} class ${profile.grade} ${profile.subject} ${t.title}`;
                const hasSavedLesson = savedLessons.some((l) => l.topicTitle === t.title);
                return (
                  <div
                    key={t.id}
                    style={{
                      padding: 10,
                      borderRadius: 10,
                      border: "1.5px solid var(--pop-outline-variant)",
                      background: "#fff",
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      fontSize: 12,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13 }}>{t.title}</div>
                        <div style={{ color: "#64748b" }}>
                          {t.minutes} min/week{hasSavedLesson ? " · Explanation saved ✓" : ""}
                        </div>
                      </div>
                      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <select
                          value={t.status}
                          onChange={(e) =>
                            handleTopicStatus(t.id, e.target.value as MasteryStatus)
                          }
                        >
                          <option value="needs_help">Needs help (3×)</option>
                          <option value="in_progress">In progress (2×)</option>
                          <option value="confident">Confident (1×)</option>
                        </select>
                        <button onClick={() => handleRemoveTopic(t.id)} aria-label="Remove topic">
                          ×
                        </button>
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                      <button
                        className="pop-btn-primary"
                        style={{ padding: "4px 10px", fontSize: 11.5 }}
                        onClick={() => void handlePrepareLesson(t)}
                      >
                        Explain lesson
                      </button>
                      <a
                        href={buildMostViewedYouTubeUrl(`${baseQuery} explanation`)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ai-md-link youtube"
                      >
                        ▶ Most viewed
                      </a>
                      <a
                        href={buildMostViewedYouTubeUrl(`${baseQuery} one shot revision`)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ai-md-link youtube"
                      >
                        ▶ One-shot
                      </a>
                      <a
                        href={buildMostViewedYouTubeUrl(`${baseQuery} khan academy`)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ai-md-link youtube"
                      >
                        ▶ Khan Academy
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Gateway planner bar */}
      <div
        style={{
          marginTop: 22,
          padding: 14,
          borderRadius: 8,
          border: "1px solid #cbd5e1",
          background: "#f8fafc",
          display: "flex",
          gap: 10,
          flexWrap: "wrap",
          alignItems: "center",
        }}
      >
        <select
          value={provider}
          onChange={(e) => setProvider(e.target.value as "local" | "mock")}
        >
          <option value="local">Local (Ollama / freellmapi)</option>
          <option value="mock">Mock Cloud (testing)</option>
        </select>
        {provider === "local" && (
          <>
            <input
              aria-label="Local base URL"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              style={{ padding: 5, width: 190 }}
            />
            <input
              aria-label="Vault key id"
              value={keyId}
              onChange={(e) => setKeyId(e.target.value)}
              style={{ padding: 5, width: 150 }}
            />
          </>
        )}
        <button
          onClick={() => void handlePreparePlan()}
          disabled={profile.topics.length === 0}
        >
          Generate weekly learning plan (via Gateway)
        </button>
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
            if (pendingAction.kind === "lesson") {
              void handlePrepareLesson(pendingAction.topic, "local");
            } else {
              void handlePreparePlan("local");
            }
          }}
        />
      )}

      {/* Results tabs: Weekly Plans vs Lesson Explanations */}
      <div style={{ display: "flex", gap: 8, marginTop: 22, borderBottom: "1.5px solid var(--pop-surface-variant)", paddingBottom: 8 }}>
        <button
          className={activeTab === "planner" ? "pop-btn-primary" : undefined}
          onClick={() => setActiveTab("planner")}
        >
          Weekly Plans ({savedPlans.length})
        </button>
        <button
          className={activeTab === "lessons" ? "pop-btn-secondary" : undefined}
          onClick={() => setActiveTab("lessons")}
        >
          Lesson Explanations ({savedLessons.length})
        </button>
      </div>

      {activeTab === "lessons" && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 12, color: "#464554", marginBottom: 8 }}>
            YouTube links use YouTube&apos;s built-in <strong>Sort by: View count</strong> filter so the most-viewed videos for each exact {profile.board} Grade {profile.grade} chapter open directly (zero fake/dead AI video IDs).
          </div>
          {savedLessons.length === 0 ? (
            <p style={{ fontSize: 13, color: "#64748b" }}>
              Click <strong>Explain lesson</strong> next to any chapter above to generate a step-by-step lesson explanation.
            </p>
          ) : (
            savedLessons.map((lesson, idx) => {
              const q = `${lesson.board} class ${lesson.grade} ${lesson.subject} ${lesson.topicTitle}`;
              return (
                <div key={lesson.id}>
                  <div className="yt-quick-bar">
                    <span style={{ fontSize: 11.5, fontWeight: 700, color: "var(--pop-muted)" }}>
                      Top-viewed videos:
                    </span>
                    <a
                      href={buildMostViewedYouTubeUrl(`${q} full explanation`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ai-md-link youtube"
                    >
                      ▶ Most viewed
                    </a>
                    <a
                      href={buildMostViewedYouTubeUrl(`${q} one shot`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ai-md-link youtube"
                    >
                      ▶ One-shot revision
                    </a>
                    <a
                      href={buildMostViewedYouTubeUrl(`${q} solved examples`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ai-md-link youtube"
                    >
                      ▶ Solved examples
                    </a>
                  </div>
                  <AiResponseCard
                    title={`${lesson.topicTitle} (${lesson.board} Gr ${lesson.grade})`}
                    meta={`${lesson.createdAt} · ${lesson.providerLabel}`}
                    content={lesson.content}
                    defaultCollapsed={idx > 0}
                  />
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Saved plans */}
      {activeTab === "planner" && savedPlans.length > 0 && (
        <div style={{ marginTop: 12 }}>
          {savedPlans.map((plan, idx) => (
            <AiResponseCard
              key={plan.id}
              title={`Grade ${plan.grade} ${plan.subject}`}
              meta={`${plan.createdAt} · ${plan.providerLabel}`}
              content={plan.content}
              defaultCollapsed={idx > 0}
            />
          ))}
        </div>
      )}
    </div>
  );
}
