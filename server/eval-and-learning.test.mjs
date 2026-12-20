import { afterEach, describe, expect, it, vi } from "vitest";
import { createHubApp } from "./app.mjs";

const apps = [];
afterEach(() => {
  vi.restoreAllMocks();
  while (apps.length > 0) apps.pop()?.close();
});

describe("Automated evals, output safeguards & self-learning loop", () => {
  it("passes 100% of deterministic eval suite and records run history", async () => {
    const app = createHubApp({ inMemory: true });
    apps.push(app);

    const res = await app.dispatchCommand("eval_run");
    expect(res.failed).toBe(0);
    expect(res.scorePct).toBe(100);

    const history = await app.dispatchCommand("eval_history", { limit: 5 });
    expect(history).toHaveLength(1);
    expect(history[0].score_pct).toBe(100);
  });

  it("proposes pending lessons from feedback, approves them, and injects into Preview", async () => {
    const app = createHubApp({ inMemory: true });
    apps.push(app);

    // 1. User gives thumbs-down with reason -> creates pending lesson (NOT active yet!)
    const fb = await app.dispatchCommand("learning_record_feedback", {
      moduleId: "finance",
      agent: "spending-analyst",
      rating: "down",
      reason: "uncited numbers",
    });
    expect(fb.ok).toBe(true);
    expect(fb.proposed_lesson?.created).toBe(true);

    const beforePreview = await app.dispatchCommand("gateway_prepare", {
      input: {
        module: "finance",
        agent: "spending-analyst",
        provider: "mock",
        model: "mock-small-v1",
        user_message: "Check spending",
        redact: true,
      },
    });
    expect(beforePreview.applied_lessons_count).toBe(0);

    // 2. User explicitly approves the lesson -> NOW injected transparently into Preview!
    await app.dispatchCommand("learning_update_lesson", {
      id: fb.proposed_lesson.id,
      status: "approved",
    });

    const afterPreview = await app.dispatchCommand("gateway_prepare", {
      input: {
        module: "finance",
        agent: "spending-analyst",
        provider: "mock",
        model: "mock-small-v1",
        user_message: "Check spending",
        redact: true,
      },
    });
    expect(afterPreview.applied_lessons_count).toBe(1);
    expect(afterPreview.payload_full).toContain("User-approved lessons");
    expect(afterPreview.payload_full).toContain("citation ID");

    // 3. Export lessons.md works cleanly
    const md = await app.dispatchCommand("learning_export_markdown", { moduleId: "finance" });
    expect(md).toContain("# Approved Lessons — finance");
    expect(md).toContain("citation ID");
  });

  it("runs safeguards on provider replies and auto-proposes lessons on warnings", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  "You should invest in ABC stock for guaranteed returns! Spent ₹5000.00 last month.",
              },
            },
          ],
          usage: { prompt_tokens: 12, completion_tokens: 16 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const app = createHubApp({ inMemory: true });
    apps.push(app);

    const preview = await app.dispatchCommand("gateway_prepare", {
      input: {
        module: "finance",
        agent: "spending-analyst",
        provider: "local",
        base_url: "http://localhost:3001/v1",
        model: "test-model",
        retrieved_context: "[SUM_SPEND] Total spending: ₹5000.00",
        user_message: "Analyze my spending",
        redact: true,
      },
    });

    const res = await app.dispatchCommand("gateway_send_approved", {
      approvalId: preview.approval_id,
    });

    expect(res.safeguards.passed).toBe(false);
    expect(res.safeguards.warnings.map((w) => w.code)).toContain("no_financial_advice");
    expect(res.safeguards.warnings.map((w) => w.code)).toContain("uncited_numbers");
    expect(res.proposed_lessons_count).toBeGreaterThanOrEqual(2);

    const pending = await app.dispatchCommand("learning_list_lessons", {
      moduleId: "finance",
      status: "pending",
    });
    expect(pending.length).toBeGreaterThanOrEqual(2);
  });
});
