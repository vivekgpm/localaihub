import { hubInvoke } from "../shell/api";
import { parseManifest, type ModuleManifestParsed } from "@contract/manifest";

export interface LoadedModule {
  manifest: ModuleManifestParsed;
}

/**
 * Asks the Hub core (Node local backend or Rust Tauri core) for the list of
 * installed modules and their manifests, then re-validates each manifest on
 * the TypeScript side with the Zod mirror schema.
 */
export async function loadInstalledModules(): Promise<LoadedModule[]> {
  try {
    const rawManifests = await hubInvoke<unknown[]>("list_modules");
    return rawManifests.map((raw) => ({ manifest: parseManifest(raw) }));
  } catch (err) {
    console.error("Failed to load modules from core:", err);
    return [];
  }
}
