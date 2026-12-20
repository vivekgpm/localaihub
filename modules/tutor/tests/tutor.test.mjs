import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseManifest } from "../../../packages/contract/src/manifest";
import { createHubApp } from "../../../server/app.mjs";

const apps = [];
function makeApp() {
  const app = createHubApp({ inMemory: true });
  apps.push(app);
  return app;
}

afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe("Home Tutor module contract & isolation", () => {
  it("validates tutor/module.json against the shared contract schema", () => {
    const raw = JSON.parse(
      readFileSync(resolve(process.cwd(), "modules/tutor/module.json"), "utf-8")
    );
    const parsed = parseManifest(raw);
    expect(parsed.id).toBe("tutor");
    expect(parsed.permissions.network).toEqual([]);
    expect(parsed.permissions.crossModuleRead).toEqual([]);
  });

  it("auto-discovers both finance and tutor and isolates per-module KV data", async () => {
    const app = makeApp();
    const modules = await app.dispatchCommand("list_modules");
    const ids = modules.map((m) => m.id);
    expect(ids).toContain("finance");
    expect(ids).toContain("tutor");

    await app.dispatchCommand("module_kv_set", {
      moduleId: "tutor",
      key: "profile",
      value: JSON.stringify({ grade: 8 }),
    });
    expect(
      await app.dispatchCommand("module_kv_get", { moduleId: "tutor", key: "profile" })
    ).toBe(JSON.stringify({ grade: 8 }));
    // Strictly isolated: finance cannot see tutor's key under its own namespace
    expect(
      await app.dispatchCommand("module_kv_get", { moduleId: "finance", key: "profile" })
    ).toBeNull();
  });

  it("routes tutor requests through the privacy gateway and logs module=tutor", async () => {
    const app = makeApp();
    const preview = await app.dispatchCommand("gateway_prepare", {
      input: {
        module: "tutor",
        agent: "study-planner",
        provider: "mock",
        model: "mock-small-v1",
        user_message: "Build a 7-day plan for CBSE Grade 8 Maths.",
        redact: true,
      },
    });
    expect(preview.module).toBe("tutor");

    await app.dispatchCommand("gateway_send_approved", {
      approvalId: preview.approval_id,
    });

    const audits = await app.dispatchCommand("audit_list", {
      filter: { module: "tutor" },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0].agent).toBe("study-planner");
  });

  it("supports per-lesson explanation agent logging and separate lessons storage", async () => {
    const app = makeApp();
    await app.dispatchCommand("module_kv_set", {
      moduleId: "tutor",
      key: "lessons",
      value: JSON.stringify([{ id: "l1", topicTitle: "Linear Equations" }]),
    });
    expect(
      JSON.parse(await app.dispatchCommand("module_kv_get", { moduleId: "tutor", key: "lessons" }))
    ).toHaveLength(1);

    const preview = await app.dispatchCommand("gateway_prepare", {
      input: {
        module: "tutor",
        agent: "lesson-explainer",
        provider: "mock",
        model: "mock-small-v1",
        user_message: "Explain Linear Equations for CBSE Grade 8.",
        redact: true,
      },
    });
    await app.dispatchCommand("gateway_send_approved", { approvalId: preview.approval_id });

    const audits = await app.dispatchCommand("audit_list", { filter: { module: "tutor" } });
    expect(audits[0].agent).toBe("lesson-explainer");
  });
});
