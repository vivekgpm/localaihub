import { afterEach, describe, expect, it } from "vitest";
import { createHubApp } from "./app.mjs";
import { buildOpenAiUrl, validateLoopbackUrl } from "./providers/local.mjs";
import { LocalVault } from "./vault/index.mjs";

const activeApps = [];

function makeTestApp() {
  const app = createHubApp({ inMemory: true });
  activeApps.push(app);
  return app;
}

afterEach(() => {
  while (activeApps.length > 0) {
    activeApps.pop()?.close();
  }
});

describe("Local Web App backend", () => {
  it("validates loopback URLs strictly", () => {
    expect(() => validateLoopbackUrl("http://127.0.0.1:11434")).not.toThrow();
    expect(() => validateLoopbackUrl("http://localhost:8000")).not.toThrow();
    expect(() => validateLoopbackUrl("http://[::1]:11434")).not.toThrow();
    expect(() => validateLoopbackUrl("https://evil.com/?localhost")).toThrow();
    expect(() => validateLoopbackUrl("https://127.0.0.1.evil.com")).toThrow();
    expect(() => validateLoopbackUrl("file:///etc/passwd")).toThrow();
  });

  it("joins OpenAI-compatible URLs without duplicating /v1", () => {
    expect(buildOpenAiUrl("http://localhost:3001", "chat/completions")).toBe(
      "http://localhost:3001/v1/chat/completions"
    );
    expect(buildOpenAiUrl("http://localhost:3001/", "chat/completions")).toBe(
      "http://localhost:3001/v1/chat/completions"
    );
    expect(buildOpenAiUrl("http://localhost:3001/v1", "chat/completions")).toBe(
      "http://localhost:3001/v1/chat/completions"
    );
    expect(buildOpenAiUrl("http://localhost:3001/v1/", "models")).toBe(
      "http://localhost:3001/v1/models"
    );
  });

  it("masks secrets to last four chars safely", () => {
    expect(LocalVault.lastFour("sk-123456")).toBe("*****3456");
    expect(LocalVault.lastFour("abcd")).toBe("****");
    expect(LocalVault.lastFour("")).toBe("");
    expect(LocalVault.lastFour("αβγδεζη")).toBe("***δεζη");
  });

  it("runs the full 7-stage gateway pipeline against mock provider and logs audit + cost", async () => {
    const app = makeTestApp();

    const modules = await app.dispatchCommand("list_modules");
    expect(modules.map((m) => m.id)).toContain("finance");

    const preview = await app.dispatchCommand("gateway_prepare", {
      input: {
        module: "finance",
        agent: "spending-analyst",
        provider: "mock",
        model: "mock-small-v1",
        user_message: "Summarize my spending.",
        max_tokens: 64,
        redact: false,
      },
    });
    expect(preview.tier_label).toBe("Provider sees your data");
    expect(preview.free_tier_notice).toBeTruthy();

    const res = await app.dispatchCommand("gateway_send_approved", {
      approvalId: preview.approval_id,
    });
    expect(res.content).toContain("Gateway round-trip OK");

    const audits = await app.dispatchCommand("audit_list", { filter: { provider: "mock" } });
    expect(audits).toHaveLength(1);
    expect(audits[0].id).toBe(res.audit_id);

    const costs = await app.dispatchCommand("cost_summary", {});
    expect(costs.global_spend_inr_paise).toBeGreaterThan(0);
    expect(costs.by_module[0].module).toBe("finance");
  });

  it("enforces hard stop at 100% monthly cap while allowing ₹0 local calls", async () => {
    const app = makeTestApp();
    await app.dispatchCommand("cost_set_caps", { globalCapInrPaise: 0 });

    await expect(
      app.dispatchCommand("gateway_prepare", {
        input: {
          module: "finance",
          agent: "test",
          provider: "mock",
          model: "mock-reason-v1",
          user_message: "Hello",
          max_tokens: 256,
        },
      })
    ).rejects.toThrow(/blocked/i);

    const localPreview = await app.dispatchCommand("gateway_prepare", {
      input: {
        module: "finance",
        agent: "test",
        provider: "local",
        model: "llama3",
        user_message: "Hello local",
      },
    });
    expect(localPreview.tier_label).toBe("Fully offline");
    expect(localPreview.cost_inr_paise).toBe(0);
  });

  it("stores and masks keys in the vault without exposing secrets", async () => {
    const app = makeTestApp();
    const stored = await app.dispatchCommand("vault_store_key", {
      keyId: "provider:freellmapi",
      secret: "sk-local-test-9876",
    });
    expect(stored.ok).toBe(true);
    expect(stored.last_four).toBe("**************9876");

    const list = await app.dispatchCommand("vault_list_keys");
    expect(list).toEqual([
      { key_id: "provider:freellmapi", last_four: "**************9876" },
    ]);
  });
});
