/**
 * Per-module SQLite storage for Local Web App mode.
 * Each module gets its own DB file under `<dataDir>/modules/<moduleId>/<dbFilename>`.
 * No module may open another module's database file (Spec §6.2).
 */

import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join } from "node:path";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite");

export function isSafeSingleSegment(name) {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name === basename(name) &&
    !name.includes("..") &&
    !name.includes("/") &&
    !name.includes("\\")
  );
}

function ensureKvSchema(conn) {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS module_kv (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

export function openModuleDb(dataDir, moduleId, dbFilename) {
  if (!isSafeSingleSegment(moduleId)) {
    throw new Error(`Invalid module id: ${moduleId}`);
  }
  if (!isSafeSingleSegment(dbFilename)) {
    throw new Error(`Invalid db filename: ${dbFilename}`);
  }
  const dir = join(dataDir, "modules", moduleId);
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, dbFilename);
  const conn = new DatabaseSync(dbPath);
  ensureKvSchema(conn);
  conn.close();
  return dbPath;
}

export function moduleKvGet(dataDir, moduleId, dbFilename, key) {
  const dbPath = openModuleDb(dataDir, moduleId, dbFilename);
  const conn = new DatabaseSync(dbPath);
  try {
    const row = conn.prepare("SELECT value FROM module_kv WHERE key = ?").get(String(key));
    return row ? String(row.value) : null;
  } finally {
    conn.close();
  }
}

export function moduleKvSet(dataDir, moduleId, dbFilename, key, value) {
  const dbPath = openModuleDb(dataDir, moduleId, dbFilename);
  const conn = new DatabaseSync(dbPath);
  try {
    conn.prepare(
      `INSERT INTO module_kv (key, value, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).run(String(key), String(value), new Date().toISOString());
    return { ok: true };
  } finally {
    conn.close();
  }
}

export function moduleKvDelete(dataDir, moduleId, dbFilename, key) {
  const dbPath = openModuleDb(dataDir, moduleId, dbFilename);
  const conn = new DatabaseSync(dbPath);
  try {
    conn.prepare("DELETE FROM module_kv WHERE key = ?").run(String(key));
    return { ok: true };
  } finally {
    conn.close();
  }
}
