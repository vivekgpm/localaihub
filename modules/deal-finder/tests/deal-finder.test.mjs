import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseManifest } from "../../../packages/contract/src/manifest";
import { createHubApp } from "../../../server/app.mjs";

const apps = [];
afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe("Deal Finder module contract & isolation", () => {
  it("validates deal-finder/module.json with empty network permissions", () => {
    const raw = JSON.parse(readFileSync(resolve(process.cwd(), "modules/deal-finder/module.json"), "utf-8"));
    const parsed = parseManifest(raw);
    expect(parsed.id).toBe("deal-finder");
    expect(parsed.permissions.network).toEqual([]);
  });

  it("auto-discovers all 6 modules and isolates deal-finder KV store", async () => {
    const app = createHubApp({ inMemory: true });
    apps.push(app);
    const ids = (await app.dispatchCommand("list_modules")).map((m) => m.id).sort();
    expect(ids).toEqual([
      "deal-finder",
      "finance",
      "health",
      "meal-prep",
      "trip-planner",
      "tutor",
    ]);

    await app.dispatchCommand("module_kv_set", { moduleId: "deal-finder", key: "state", value: '{"ok":1}' });
    expect(await app.dispatchCommand("module_kv_get", { moduleId: "meal-prep", key: "state" })).toBeNull();
  });
});
