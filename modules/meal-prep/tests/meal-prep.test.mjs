import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseManifest } from "../../../packages/contract/src/manifest";
import { createHubApp } from "../../../server/app.mjs";

const apps = [];
afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe("Meal Prep module contract & isolation", () => {
  it("validates meal-prep/module.json with empty network permissions", () => {
    const raw = JSON.parse(readFileSync(resolve(process.cwd(), "modules/meal-prep/module.json"), "utf-8"));
    const parsed = parseManifest(raw);
    expect(parsed.id).toBe("meal-prep");
    expect(parsed.permissions.network).toEqual([]);
  });

  it("auto-discovers meal-prep and isolates its KV store", async () => {
    const app = createHubApp({ inMemory: true });
    apps.push(app);
    expect((await app.dispatchCommand("list_modules")).map((m) => m.id)).toContain("meal-prep");
    await app.dispatchCommand("module_kv_set", { moduleId: "meal-prep", key: "state", value: '{"diet":"Jain"}' });
    expect(await app.dispatchCommand("module_kv_get", { moduleId: "tutor", key: "state" })).toBeNull();
  });
});
