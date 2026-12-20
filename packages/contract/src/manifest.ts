import { z } from "zod";

/**
 * Zod mirror of manifest.schema.json, for runtime validation inside the
 * TypeScript/React layer (the Rust module loader validates independently
 * against the JSON Schema — see src-tauri/src/modules/loader.rs).
 */
export const ModuleManifestZ = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]*$/),
    name: z.string().min(1),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    hubApi: z.string(),
    data: z
      .object({
        db: z.string(),
        migrations: z.string(),
      })
      .strict(),
    permissions: z
      .object({
        ingest: z.array(z.enum(["pdf", "csv", "xlsx", "json"])),
        providers: z
          .object({
            allow: z.boolean(),
            maxSpendPerMonthINR: z.number().min(0),
          })
          .strict(),
        sharedProfile: z
          .object({
            read: z.array(z.string()),
            write: z.array(z.string()),
          })
          .strict(),
        crossModuleRead: z.array(z.string()),
        // Hard rule: no first-party module may declare a network permission.
        network: z.array(z.string()).max(0),
      })
      .strict(),
    skills: z.array(z.string()).default([]),
    agents: z.array(z.string()).default([]),
    schedules: z
      .array(
        z
          .object({
            id: z.string(),
            cron: z.string(),
            agent: z.string(),
            mode: z.enum(["draft", "interactive"]),
          })
          .strict()
      )
      .default([]),
    ui: z
      .object({
        entry: z.string(),
        nav: z
          .object({
            label: z.string(),
            icon: z.string(),
          })
          .strict(),
      })
      .strict(),
    redaction: z
      .object({
        profile: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type ModuleManifestParsed = z.infer<typeof ModuleManifestZ>;

export function parseManifest(json: unknown): ModuleManifestParsed {
  return ModuleManifestZ.parse(json);
}
