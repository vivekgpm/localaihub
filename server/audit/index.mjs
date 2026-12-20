/**
 * Audit log (Technical Spec §8.9).
 * Records every request through the gateway (including local ₹0 calls).
 */

import { createHash, randomUUID } from "node:crypto";
import { privacyTierLabel } from "../providers/adapter.mjs";

const STORE_PAYLOADS_SETTING = "store_sent_payloads";
const RETENTION_DAYS_SETTING = "audit_retention_days";

export function hashPayload(payload) {
  return createHash("sha256").update(payload, "utf-8").digest("hex");
}

export function shouldStorePayloads(db) {
  const val = db.getSetting(STORE_PAYLOADS_SETTING);
  return val === null ? true : val !== "false";
}

export function recordAudit(db, entry) {
  const id = randomUUID();
  const ts = new Date().toISOString();
  const payloadHash = hashPayload(entry.sent_payload);
  const payloadBlob = shouldStorePayloads(db) ? entry.sent_payload : null;

  db.conn
    .prepare(
      `INSERT INTO audit_log
       (id, ts, module, agent, provider, model, tier, redacted, tokens_in, tokens_out, cost_usd_micros, payload_hash, payload_blob)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      ts,
      entry.module,
      entry.agent,
      entry.provider,
      entry.model,
      entry.tier,
      entry.redacted ? 1 : 0,
      entry.tokens_in,
      entry.tokens_out,
      entry.cost_usd_micros,
      payloadHash,
      payloadBlob
    );
  return id;
}

export function listAuditEntries(db, filter = {}) {
  const limit = Math.min(Math.max(Number(filter?.limit ?? 100), 1), 500);
  const moduleFilter = filter?.module || null;
  const providerFilter = filter?.provider || null;
  const dateFrom = filter?.date_from || null;
  const dateTo = filter?.date_to || null;

  const rows = db.conn
    .prepare(
      `SELECT id, ts, module, agent, provider, model, tier, redacted,
              tokens_in, tokens_out, cost_usd_micros, payload_hash, payload_blob
       FROM audit_log
       WHERE (? IS NULL OR module = ?)
         AND (? IS NULL OR provider = ?)
         AND (? IS NULL OR substr(ts, 1, 10) >= ?)
         AND (? IS NULL OR substr(ts, 1, 10) <= ?)
       ORDER BY ts DESC
       LIMIT ?`
    )
    .all(
      moduleFilter,
      moduleFilter,
      providerFilter,
      providerFilter,
      dateFrom,
      dateFrom,
      dateTo,
      dateTo,
      limit
    );

  return rows.map((r) => ({
    id: String(r.id),
    ts: String(r.ts),
    module: String(r.module),
    agent: String(r.agent),
    provider: String(r.provider),
    model: String(r.model),
    tier: String(r.tier),
    tier_label: privacyTierLabel(String(r.tier)),
    redacted: Number(r.redacted) !== 0,
    tokens_in: Number(r.tokens_in),
    tokens_out: Number(r.tokens_out),
    cost_usd_micros: Number(r.cost_usd_micros),
    payload_hash: String(r.payload_hash),
    payload_blob: r.payload_blob === null ? null : String(r.payload_blob),
  }));
}

export function deleteAllAudit(db) {
  const res = db.conn.prepare("DELETE FROM audit_log").run();
  return Number(res.changes ?? 0);
}

export function setAuditRetention(db, storeSentPayloads, retentionDays) {
  db.setSetting(STORE_PAYLOADS_SETTING, storeSentPayloads ? "true" : "false");
  db.setSetting(RETENTION_DAYS_SETTING, String(Math.max(0, Math.round(retentionDays))));
}
