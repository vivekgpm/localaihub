/**
 * Cost meter ledger (Technical Spec §8.5).
 * Tracks tokens and integer minor-unit cost (including ₹0 local calls).
 * Enforces monthly caps: 80% soft warning, 100% hard stop.
 */

import { randomUUID } from "node:crypto";

const GLOBAL_CAP_SETTING = "global_monthly_cap_inr_paise";
const RATE_SETTING = "usd_to_inr_rate_paise";
const DEFAULT_GLOBAL_CAP_PAISE = 50_000;
const DEFAULT_RATE_PAISE = 8_500;

function moduleCapKey(moduleId) {
  return `module_cap_inr_paise:${moduleId}`;
}

export function currentMonthPrefix() {
  return new Date().toISOString().slice(0, 7);
}

export function getUsdToInrRatePaise(db) {
  const val = Number(db.getSetting(RATE_SETTING));
  return Number.isFinite(val) && val > 0 ? Math.round(val) : DEFAULT_RATE_PAISE;
}

export function getGlobalCapPaise(db) {
  const val = Number(db.getSetting(GLOBAL_CAP_SETTING));
  return Number.isFinite(val) && val >= 0 ? Math.round(val) : DEFAULT_GLOBAL_CAP_PAISE;
}

export function getModuleCapPaise(db, moduleId) {
  const raw = db.getSetting(moduleCapKey(moduleId));
  if (raw === null) return null;
  const val = Number(raw);
  return Number.isFinite(val) && val >= 0 ? Math.round(val) : null;
}

export function recordCost(db, entry) {
  const id = randomUUID();
  const ts = new Date().toISOString();
  db.conn
    .prepare(
      `INSERT INTO cost_ledger
       (id, ts, module, agent, provider, model, tokens_in, tokens_out, cost_usd_micros, cost_inr_paise)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      ts,
      entry.module,
      entry.agent,
      entry.provider,
      entry.model,
      entry.tokens_in,
      entry.tokens_out,
      entry.cost_usd_micros,
      entry.cost_inr_paise
    );
  return id;
}

export function monthlySpendPaise(db, month, moduleId = null) {
  const like = `${month}%`;
  const row = moduleId
    ? db.conn
        .prepare(
          "SELECT COALESCE(SUM(cost_inr_paise), 0) AS total FROM cost_ledger WHERE ts LIKE ? AND module = ?"
        )
        .get(like, moduleId)
    : db.conn
        .prepare(
          "SELECT COALESCE(SUM(cost_inr_paise), 0) AS total FROM cost_ledger WHERE ts LIKE ?"
        )
        .get(like);
  return Number(row?.total ?? 0);
}

function evaluateThreshold(label, projectedPaise, capPaise) {
  if (capPaise === 0) {
    if (projectedPaise > 0) {
      return {
        kind: "hard_stop",
        message: `${label} monthly cap is ₹0.00; paid request blocked.`,
      };
    }
    return { kind: "ok", message: null };
  }
  const pct = Math.floor((projectedPaise * 100) / capPaise);
  if (projectedPaise > capPaise) {
    return {
      kind: "hard_stop",
      message: `${label} monthly cap reached (${pct}% of ₹${(capPaise / 100).toFixed(2)}). Request blocked.`,
    };
  }
  if (pct >= 80) {
    return {
      kind: "soft_warning",
      message: `${label} monthly spend is at ${pct}% of ₹${(capPaise / 100).toFixed(2)} cap.`,
    };
  }
  return { kind: "ok", message: null };
}

export function checkBudget(db, moduleId, estimatedInrPaise) {
  if (estimatedInrPaise === 0) return { kind: "ok", message: null };

  const month = currentMonthPrefix();
  const globalSpent = monthlySpendPaise(db, month, null);
  const globalCap = getGlobalCapPaise(db);
  const globalStatus = evaluateThreshold("Global", globalSpent + estimatedInrPaise, globalCap);
  if (globalStatus.kind === "hard_stop") return globalStatus;

  let warning = globalStatus.kind === "soft_warning" ? globalStatus : null;
  const modCap = getModuleCapPaise(db, moduleId);
  if (modCap !== null) {
    const modSpent = monthlySpendPaise(db, month, moduleId);
    const modStatus = evaluateThreshold(
      `Module '${moduleId}'`,
      modSpent + estimatedInrPaise,
      modCap
    );
    if (modStatus.kind === "hard_stop") return modStatus;
    if (modStatus.kind === "soft_warning" && !warning) warning = modStatus;
  }
  return warning ?? { kind: "ok", message: null };
}

export function getCostSummary(db, month = null) {
  const targetMonth = month || currentMonthPrefix();
  const like = `${targetMonth}%`;
  const usdToInrRatePaise = getUsdToInrRatePaise(db);
  const globalCapInrPaise = getGlobalCapPaise(db);
  const globalSpendInrPaise = monthlySpendPaise(db, targetMonth, null);

  const rawRows = db.conn
    .prepare(
      `SELECT module,
              COALESCE(SUM(tokens_in), 0) AS tokens_in,
              COALESCE(SUM(tokens_out), 0) AS tokens_out,
              COALESCE(SUM(cost_usd_micros), 0) AS cost_usd_micros,
              COALESCE(SUM(cost_inr_paise), 0) AS cost_inr_paise
       FROM cost_ledger
       WHERE ts LIKE ?
       GROUP BY module
       ORDER BY module ASC`
    )
    .all(like);

  const byModule = rawRows.map((r) => {
    const module = String(r.module);
    const costInrPaise = Number(r.cost_inr_paise);
    const capInrPaise = getModuleCapPaise(db, module);
    return {
      module,
      tokens_in: Number(r.tokens_in),
      tokens_out: Number(r.tokens_out),
      cost_usd_micros: Number(r.cost_usd_micros),
      cost_inr_paise: costInrPaise,
      cap_inr_paise: capInrPaise,
      percent_of_cap:
        capInrPaise && capInrPaise > 0
          ? Math.floor((costInrPaise * 100) / capInrPaise)
          : null,
    };
  });

  const globalPct =
    globalCapInrPaise > 0
      ? Math.floor((globalSpendInrPaise * 100) / globalCapInrPaise)
      : 0;
  const globalStatus = evaluateThreshold("Global", globalSpendInrPaise, globalCapInrPaise).kind;

  return {
    month: targetMonth,
    usd_to_inr_rate_paise: usdToInrRatePaise,
    global_spend_inr_paise: globalSpendInrPaise,
    global_cap_inr_paise: globalCapInrPaise,
    global_percent_of_cap: globalPct,
    global_status: globalStatus,
    by_module: byModule,
  };
}

export function setCostCaps(db, { globalCapInrPaise, usdToInrRatePaise, moduleId, moduleCapInrPaise }) {
  if (typeof globalCapInrPaise !== "number" || globalCapInrPaise < 0) {
    throw new Error("Cap cannot be negative");
  }
  db.setSetting(GLOBAL_CAP_SETTING, String(Math.round(globalCapInrPaise)));
  if (usdToInrRatePaise !== null && usdToInrRatePaise !== undefined) {
    if (typeof usdToInrRatePaise !== "number" || usdToInrRatePaise <= 0) {
      throw new Error("Exchange rate must be positive");
    }
    db.setSetting(RATE_SETTING, String(Math.round(usdToInrRatePaise)));
  }
  if (moduleId && moduleCapInrPaise !== null && moduleCapInrPaise !== undefined) {
    if (moduleCapInrPaise < 0) throw new Error("Module cap cannot be negative");
    db.setSetting(moduleCapKey(moduleId), String(Math.round(moduleCapInrPaise)));
  }
}
