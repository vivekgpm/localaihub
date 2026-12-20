import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseManifest } from "../../../packages/contract/src/manifest";
import { createHubApp } from "../../../server/app.mjs";

const apps = [];
afterEach(() => {
  while (apps.length > 0) apps.pop()?.close();
});

describe("Trip Planner module contract & isolation", () => {
  it("validates trip-planner/module.json with empty network permissions", () => {
    const raw = JSON.parse(readFileSync(resolve(process.cwd(), "modules/trip-planner/module.json"), "utf-8"));
    const parsed = parseManifest(raw);
    expect(parsed.id).toBe("trip-planner");
    expect(parsed.permissions.network).toEqual([]);
  });

  it("auto-discovers trip-planner and isolates its KV store", async () => {
    const app = createHubApp({ inMemory: true });
    apps.push(app);
    expect((await app.dispatchCommand("list_modules")).map((m) => m.id)).toContain("trip-planner");
    await app.dispatchCommand("module_kv_set", { moduleId: "trip-planner", key: "state", value: '{"destination":"Coorg"}' });
    expect(await app.dispatchCommand("module_kv_get", { moduleId: "health", key: "state" })).toBeNull();
  });
});
