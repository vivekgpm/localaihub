import { afterEach, describe, expect, it, vi } from "vitest";
import { hashPayload } from "./audit/index.mjs";
import { createHubApp } from "./app.mjs";
import { validateCloudBaseUrl } from "./providers/openai.mjs";

const activeApps = [];

function makeTestApp() {
  const app = createHubApp({ inMemory: true });
  activeApps.push(app);
  return app;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (activeApps.length > 0) {
    activeApps.pop()?.close();
  }
});

describe("Runtime egress recorder & cloud host allowlist", () => {
  it("enforces HTTPS and explicit host allowlist for cloud providers", () => {
    expect(() => validateCloudBaseUrl("https://api.openai.com/v1")).not.toThrow();
    expect(() => validateCloudBaseUrl("https://openrouter.ai/api/v1")).not.toThrow();
    expect(() =>
      validateCloudBaseUrl("https://generativelanguage.googleapis.com/v1beta/openai")
    ).not.toThrow();
    expect(() => validateCloudBaseUrl("http://api.openai.com/v1")).toThrow();
    expect(() => validateCloudBaseUrl("https://evil.example.com/v1")).toThrow();
  });

  it("sends zero network requests during prepare and mock send, and re-hydrates locally", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const app = makeTestApp();

    const preview = await app.dispatchCommand("gateway_prepare", {
      input: {
        module: "finance",
        agent: "spending-analyst",
        provider: "mock",
        model: "mock-small-v1",
        user_message: "Spent ₹500.00 on 2026-12-19 with PAN ABCDE1234F and card 4111 1111 1111 1111.",
        redact: true,
      },
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(preview.tier_label).toBe("Minimized exposure");
    expect(preview.payload_redacted).not.toContain("ABCDE1234F");
    expect(preview.payload_redacted).not.toContain("4111 1111 1111 1111");
    expect(preview.payload_redacted).toContain("₹500.00");
    expect(preview.payload_redacted).toContain("2026-12-19");

    const sent = await app.dispatchCommand("gateway_send_approved", {
      approvalId: preview.approval_id,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(sent.rehydrated).toBe(true);
    expect(sent.content).toContain("ABCDE1234F");
    expect(sent.raw_content).not.toContain("ABCDE1234F");
  });

  it("records only the exact redacted payload sent over fetch and matches SHA-256 audit hash", async () => {
    const recorded = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      recorded.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "Checked [PAN_1] and [UPI_1] safely." } }],
          usage: { prompt_tokens: 18, completion_tokens: 9 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const app = makeTestApp();
    const preview = await app.dispatchCommand("gateway_prepare", {
      input: {
        module: "finance",
        agent: "spending-analyst",
        provider: "local",
        base_url: "http://localhost:3001/v1",
        model: "test-model",
        user_message: "Review PAN ABCDE1234F and UPI demo@okhdfcbank.",
        redact: true,
      },
    });
    expect(recorded).toHaveLength(0);

    const res = await app.dispatchCommand("gateway_send_approved", {
      approvalId: preview.approval_id,
    });

    expect(recorded).toHaveLength(1);
    expect(recorded[0].url).toBe("http://localhost:3001/v1/chat/completions");
    const wireText = JSON.stringify(recorded[0].body.messages);
    expect(wireText).not.toContain("ABCDE1234F");
    expect(wireText).not.toContain("demo@okhdfcbank");
    expect(wireText).toContain("[PAN_1]");
    expect(wireText).toContain("[UPI_1]");

    // Local re-hydration restores originals in returned answer
    expect(res.rehydrated).toBe(true);
    expect(res.content).toBe("Checked ABCDE1234F and demo@okhdfcbank safely.");

    // Audit log matches exact bytes/messages sent on the wire
    const audits = await app.dispatchCommand("audit_list", { filter: { provider: "local" } });
    expect(audits).toHaveLength(1);
    expect(JSON.parse(audits[0].payload_blob)).toEqual(recorded[0].body.messages);
    expect(audits[0].payload_hash).toBe(hashPayload(audits[0].payload_blob));
  });

  it("sends and logs user-edited payload from Preview dialog", async () => {
    const app = makeTestApp();
    const preview = await app.dispatchCommand("gateway_prepare", {
      input: {
        module: "finance",
        agent: "test",
        provider: "mock",
        model: "mock-small-v1",
        user_message: "Original text",
        redact: true,
      },
    });

    const edited = JSON.stringify([{ role: "user", content: "Trimmed" }], null, 2);
    await app.dispatchCommand("gateway_send_approved", {
      approvalId: preview.approval_id,
      editedPayload: edited,
    });

    const audits = await app.dispatchCommand("audit_list", { filter: { provider: "mock" } });
    expect(audits[0].payload_blob).toBe(edited);
    expect(audits[0].payload_hash).toBe(hashPayload(edited));
  });

  it("keeps approval alive for retry if provider call fails transiently", async () => {
    let calls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      calls++;
      if (calls === 1) {
        return new Response("upstream timeout", { status: 503 });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "Recovered on retry." } }],
          usage: { prompt_tokens: 10, completion_tokens: 4 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const app = makeTestApp();
    const preview = await app.dispatchCommand("gateway_prepare", {
      input: {
        module: "deal-finder",
        agent: "deal-comparator",
        provider: "local",
        base_url: "http://localhost:3001/v1",
        model: "test-model",
        user_message: "Compare offers.",
        redact: true,
      },
    });

    await expect(
      app.dispatchCommand("gateway_send_approved", { approvalId: preview.approval_id })
    ).rejects.toThrow(/503/);

    const retryRes = await app.dispatchCommand("gateway_send_approved", {
      approvalId: preview.approval_id,
    });
    expect(retryRes.content).toBe("Recovered on retry.");

    const audits = await app.dispatchCommand("audit_list", { filter: { module: "deal-finder" } });
    expect(audits).toHaveLength(1);
  });

  it("forwards max_tokens to local provider and formats TimeoutError helpfully", async () => {
    let sentBody = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      sentBody = JSON.parse(String(init?.body ?? "{}"));
      const err = new Error("The operation was aborted due to timeout");
      err.name = "TimeoutError";
      throw err;
    });

    const app = makeTestApp();
    const preview = await app.dispatchCommand("gateway_prepare", {
      input: {
        module: "tutor",
        agent: "study-planner",
        provider: "local",
        base_url: "http://localhost:3001/v1",
        model: "slow-model",
        user_message: "Create a 7-day plan.",
        max_tokens: 700,
        redact: true,
      },
    });

    await expect(
      app.dispatchCommand("gateway_send_approved", { approvalId: preview.approval_id })
    ).rejects.toThrow(/timed out after 120s.*slow-model/i);
    expect(sentBody?.max_tokens).toBe(700);
  });
});
