/**
 * Module loader for Local Web App mode (Technical Spec §6).
 * Scans `modules/<id>/module.json`, enforces the contract (including
 * `permissions.network` === []), and mounts each module's own SQLite DB.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isSafeSingleSegment, openModuleDb } from "../storage/moduleDb.mjs";

const ALLOWED_INGEST = new Set(["pdf", "csv", "xlsx", "json"]);
const ALLOWED_SCHEDULE_MODES = new Set(["draft", "interactive"]);

export function validateManifest(manifest) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    throw new Error("manifest must be a JSON object");
  }
  const required = ["id", "name", "version", "hubApi", "data", "permissions", "ui"];
  for (const field of required) {
    if (!(field in manifest)) {
      throw new Error(`missing required field '${field}'`);
    }
  }
  if (!/^[a-z][a-z0-9-]*$/.test(manifest.id)) {
    throw new Error(`invalid module id '${manifest.id}'`);
  }
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) {
    throw new Error(`invalid semver '${manifest.version}'`);
  }
  if (!manifest.data || !isSafeSingleSegment(manifest.data.db)) {
    throw new Error("data.db must be a safe single filename");
  }
  const perms = manifest.permissions;
  if (!perms || typeof perms !== "object") {
    throw new Error("permissions must be an object");
  }
  if (!Array.isArray(perms.network) || perms.network.length > 0) {
    throw new Error("permissions.network must be an empty array");
  }
  if (!Array.isArray(perms.ingest) || perms.ingest.some((t) => !ALLOWED_INGEST.has(t))) {
    throw new Error("permissions.ingest contains unsupported file types");
  }
  if (!Array.isArray(perms.crossModuleRead)) {
    throw new Error("permissions.crossModuleRead must be an array");
  }
  if (Array.isArray(manifest.schedules)) {
    for (const s of manifest.schedules) {
      if (!ALLOWED_SCHEDULE_MODES.has(s?.mode)) {
        throw new Error(`invalid schedule mode '${s?.mode}'`);
      }
    }
  }
  return manifest;
}

export class ModuleLoader {
  constructor(repoRoot, dataDir) {
    this.modulesRoot = join(repoRoot, "modules");
    this.dataDir = dataDir;
    this.cache = null;
  }

  listModules() {
    if (this.cache) return this.cache;
    const found = [];
    if (!existsSync(this.modulesRoot)) return found;

    for (const entry of readdirSync(this.modulesRoot)) {
      const dir = join(this.modulesRoot, entry);
      if (!statSync(dir).isDirectory()) continue;
      const manifestPath = join(dir, "module.json");
      if (!existsSync(manifestPath)) continue;
      try {
        const parsed = JSON.parse(readFileSync(manifestPath, "utf-8"));
        validateManifest(parsed);
        found.push(parsed);
      } catch (err) {
        console.error(`Skipping invalid module at ${manifestPath}:`, err.message);
      }
    }
    this.cache = found;
    return found;
  }

  mountModule(moduleId) {
    if (!isSafeSingleSegment(moduleId)) {
      throw new Error(`Invalid module id: ${moduleId}`);
    }
    const manifest = this.listModules().find((m) => m.id === moduleId);
    if (!manifest) {
      throw new Error(`Module '${moduleId}' not found or failed validation`);
    }
    const dbPath = openModuleDb(this.dataDir, moduleId, manifest.data.db);
    return {
      module_id: moduleId,
      db_path: dbPath,
      encrypted: false,
      mode: "local_web",
    };
  }
}
