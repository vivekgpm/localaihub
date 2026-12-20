import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseManifest } from "./manifest";

describe("ModuleManifest contract", () => {
  it("accepts the finance module manifest", () => {
    const raw = JSON.parse(
      readFileSync(resolve(process.cwd(), "modules/finance/module.json"), "utf-8")
    );
    const parsed = parseManifest(raw);
    expect(parsed.id).toBe("finance");
    expect(parsed.permissions.network).toEqual([]);
  });

  it("rejects non-empty network permissions", () => {
    const raw = JSON.parse(
      readFileSync(resolve(process.cwd(), "modules/finance/module.json"), "utf-8")
    );
    raw.permissions.network = ["https://example.com"];
    expect(() => parseManifest(raw)).toThrow();
  });
});
