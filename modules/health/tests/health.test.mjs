import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseManifest } from "../../../packages/contract/src/manifest";
import { createHubApp } from "../../../server/app.mjs";

const apps = [];
afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe("Health Tracker module contract & isolation", () => {
  it("validates health/module.json with empty network permissions", () => {
    const raw = JSON.parse(readFileSync(resolve(process.cwd(), "modules/health/module.json"), "utf-8"));
    const parsed = parseManifest(raw);
    expect(parsed.id).toBe("health");
    expect(parsed.permissions.network).toEqual([]);
  });

  it("auto-discovers health and isolates its KV store from other modules", async () => {
    const app = createHubApp({ inMemory: true });
    apps.push(app);
    const ids = (await app.dispatchCommand("list_modules")).map((m) => m.id);
    expect(ids).toContain("health");

    await app.dispatchCommand("module_kv_set", { moduleId: "health", key: "state", value: '{"ok":true}' });
    expect(await app.dispatchCommand("module_kv_get", { moduleId: "finance", key: "state" })).toBeNull();
    expect(await app.dispatchCommand("module_kv_get", { moduleId: "health", key: "state" })).toBe('{"ok":true}');
  });
});
