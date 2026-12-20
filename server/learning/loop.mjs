/**
 * Self-learning feedback & lessons loop (Technical Spec §8.6).
 *
 * All lessons are stored strictly locally in `hub.db` (`learning_lessons`),
 * start as `pending`, and require explicit user approval before being injected
 * into future prompts through the Privacy Gateway (where they still pass
 * through PII redaction and the Preview dialog).
 */

import { randomUUID } from "node:crypto";

const REASON_TO_LESSON = {
  "uncited numbers":
    "Always include the exact bracketed citation ID next to every INR number from the supplied context.",
  "raw html tags":
    "Use clean Markdown only — never emit raw HTML tags like <br>.",
  "hallucinated link":
    "Never invent direct youtube.com/watch?v= or external URLs. Use real YouTube search URLs only.",
  "missed diet":
    "Strictly verify every ingredient matches the user's saved default diet before finalizing.",
  "too verbose":
    "Keep responses crisp, scannable, and concise with bullet points and short tables.",
  "generic advice":
    "Ground recommendations in the user's exact supplied metrics and avoid generic or advisory disclaimers.",
};

export function proposeLesson(
  db,
  { moduleId, source = "manual", status = "pending", code = null, text }
) {
  const cleanText = String(text ?? "").trim().slice(0, 280);
  if (!cleanText || !moduleId) return null;

  const existing = db.conn
    .prepare("SELECT id, status FROM learning_lessons WHERE module = ? AND text = ?")
    .get(moduleId, cleanText);
  if (existing) {
    return { id: String(existing.id), status: String(existing.status), created: false };
  }

  const id = randomUUID();
  const now = new Date().toISOString();
  db.conn
    .prepare(
      `INSERT INTO learning_lessons (id, ts, updated_at, module, source, status, code, text)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, now, now, moduleId, source, status, code, cleanText);
  return { id, status, created: true };
}

export function recordFeedback(
  db,
  { auditId = null, moduleId, agent = "assistant", rating, reason = "", comment = "" }
) {
  if (rating !== "up" && rating !== "down") {
    throw new Error("rating must be 'up' or 'down'");
  }
  const id = randomUUID();
  const ts = new Date().toISOString();
  const cleanReason = String(reason ?? "").trim();
  const cleanComment = String(comment ?? "").trim().slice(0, 400);

  db.conn
    .prepare(
      `INSERT INTO response_feedback (id, ts, audit_id, module, agent, rating, reason, comment)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, ts, auditId, String(moduleId), String(agent), rating, cleanReason || null, cleanComment || null);

  let proposed = null;
  if (rating === "down") {
    const mapped = REASON_TO_LESSON[cleanReason.toLowerCase()];
    const lessonText = mapped ?? (cleanComment.length >= 12 ? cleanComment : null);
    if (lessonText) {
      proposed = proposeLesson(db, {
        moduleId: String(moduleId),
        source: "feedback",
        status: "pending",
        code: cleanReason || "user_feedback",
        text: lessonText,
      });
    }
  }

  return { ok: true, id, proposed_lesson: proposed };
}

export function listLessons(db, moduleId = null, status = null) {
  const rows = db.conn
    .prepare(
      `SELECT id, ts, updated_at, module, source, status, code, text
       FROM learning_lessons
       WHERE (? IS NULL OR module = ?)
         AND (? IS NULL OR status = ?)
       ORDER BY
         CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
         updated_at DESC`
    )
    .all(moduleId || null, moduleId || null, status || null, status || null);

  return rows.map((r) => ({
    id: String(r.id),
    ts: String(r.ts),
    updated_at: String(r.updated_at),
    module: String(r.module),
    source: String(r.source),
    status: String(r.status),
    code: r.code === null ? null : String(r.code),
    text: String(r.text),
  }));
}

export function updateLesson(db, { id, status, text }) {
  const existing = db.conn
    .prepare("SELECT id, status, text FROM learning_lessons WHERE id = ?")
    .get(String(id));
  if (!existing) throw new Error(`Lesson '${id}' not found`);

  const nextStatus = status ?? String(existing.status);
  if (!["pending", "approved", "disabled"].includes(nextStatus)) {
    throw new Error(`Invalid lesson status '${nextStatus}'`);
  }
  const nextText = typeof text === "string" && text.trim() ? text.trim().slice(0, 280) : String(existing.text);

  db.conn
    .prepare("UPDATE learning_lessons SET status = ?, text = ?, updated_at = ? WHERE id = ?")
    .run(nextStatus, nextText, new Date().toISOString(), String(id));
  return { ok: true, id: String(id), status: nextStatus, text: nextText };
}

export function deleteLesson(db, id) {
  db.conn.prepare("DELETE FROM learning_lessons WHERE id = ?").run(String(id));
  return { ok: true };
}

/**
 * Returns up to `maxLessons` approved lessons for injection into the module's
 * system prompt (still visible in Preview and still redacted by the gateway).
 */
export function getApprovedLessonsForPrompt(db, moduleId, maxLessons = 8) {
  const rows = db.conn
    .prepare(
      `SELECT text FROM learning_lessons
       WHERE module = ? AND status = 'approved'
       ORDER BY updated_at DESC
       LIMIT ?`
    )
    .all(String(moduleId), maxLessons);
  return rows.map((r) => String(r.text));
}

export function getFeedbackStats(db) {
  const rows = db.conn
    .prepare(
      `SELECT module,
              SUM(CASE WHEN rating = 'up' THEN 1 ELSE 0 END) AS up_count,
              SUM(CASE WHEN rating = 'down' THEN 1 ELSE 0 END) AS down_count
       FROM response_feedback
       GROUP BY module
       ORDER BY module ASC`
    )
    .all();

  const totalPending = Number(
    db.conn
      .prepare("SELECT COUNT(*) AS c FROM learning_lessons WHERE status = 'pending'")
      .get()?.c ?? 0
  );
  const totalApproved = Number(
    db.conn
      .prepare("SELECT COUNT(*) AS c FROM learning_lessons WHERE status = 'approved'")
      .get()?.c ?? 0
  );

  return {
    by_module: rows.map((r) => ({
      module: String(r.module),
      up_count: Number(r.up_count ?? 0),
      down_count: Number(r.down_count ?? 0),
    })),
    pending_lessons: totalPending,
    approved_lessons: totalApproved,
  };
}

export function exportLessonsMarkdown(db, moduleId = null) {
  const rows = listLessons(db, moduleId, "approved");
  const lines = [
    `# Approved Lessons${moduleId ? ` — ${moduleId}` : ""}`,
    "",
    "_Exported locally from Local-First AI Hub. Applied automatically during Gateway assembly (still visible in Preview and redacted)._",
    "",
  ];
  if (rows.length === 0) {
    lines.push("- (No approved lessons yet.)");
  } else {
    for (const r of rows) {
      lines.push(`- **[${r.module}]** ${r.text} _(${r.source})_`);
    }
  }
  return lines.join("\n");
}

export function recordEvalRun(db, { totalCases, passed, scorePct, details }) {
  const id = randomUUID();
  const ts = new Date().toISOString();
  db.conn
    .prepare(
      `INSERT INTO eval_runs (id, ts, total_cases, passed, score_pct, details_json)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(id, ts, totalCases, passed, scorePct, JSON.stringify(details));
  return { id, ts, total_cases: totalCases, passed, score_pct: scorePct };
}

export function listEvalRuns(db, limit = 15) {
  const rows = db.conn
    .prepare("SELECT * FROM eval_runs ORDER BY ts DESC LIMIT ?")
    .all(limit);
  return rows.map((r) => ({
    id: String(r.id),
    ts: String(r.ts),
    total_cases: Number(r.total_cases),
    passed: Number(r.passed),
    score_pct: Number(r.score_pct),
    details: JSON.parse(String(r.details_json)),
  }));
}
