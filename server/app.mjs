/**
 * Shared Local Web App core wiring (Technical Spec §4, §7.3).
 * Exposes `POST /api/command` with strict loopback Host/Origin checks and
 * per-session token verification (timing-safe).
 */

import { randomBytes, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import {
  deleteAllAudit,
  listAuditEntries,
  setAuditRetention,
} from "./audit/index.mjs";
import { getCostSummary, setCostCaps } from "./cost/index.mjs";
import { runAllEvals } from "./eval/runner.mjs";
import { FinanceStore } from "./finance/store.mjs";
import { parseCasText } from "./ingest/casParser.mjs";
import { parseLabReportText } from "./ingest/labReportParser.mjs";
import { extractPdfLines } from "./ingest/pdfExtract.mjs";
import {
  deleteLesson,
  exportLessonsMarkdown,
  getFeedbackStats,
  listEvalRuns,
  listLessons,
  proposeLesson,
  recordEvalRun,
  recordFeedback,
  updateLesson,
} from "./learning/loop.mjs";
import { ModuleLoader } from "./modules/loader.mjs";
import { PrivacyGateway } from "./privacy/gateway.mjs";
import { createLocalAdapter } from "./providers/local.mjs";
import { HubDb } from "./storage/hubDb.mjs";
import { moduleKvDelete, moduleKvGet, moduleKvSet } from "./storage/moduleDb.mjs";
import { LocalVault } from "./vault/index.mjs";

const ALLOWED_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

function parseHostname(hostHeader) {
  if (!hostHeader) return "";
  if (hostHeader.startsWith("[")) {
    const end = hostHeader.indexOf("]");
    return end === -1 ? "" : hostHeader.slice(0, end + 1).toLowerCase();
  }
  return hostHeader.split(":")[0].toLowerCase();
}

function tokenMatches(expected, provided) {
  if (typeof provided !== "string" || provided.length !== expected.length) {
    return false;
  }
  return timingSafeEqual(Buffer.from(expected, "utf-8"), Buffer.from(provided, "utf-8"));
}

function readJsonBody(req, maxBytes = 15 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf-8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

export function createHubApp({
  repoRoot = process.cwd(),
  dataDir = join(repoRoot, "data"),
  inMemory = false,
} = {}) {
  const sessionToken = randomBytes(32).toString("hex");
  const db = inMemory ? HubDb.openInMemory() : HubDb.openDefault(dataDir);
  const vault = new LocalVault(inMemory ? ":memory:" : dataDir);
  const loader = new ModuleLoader(repoRoot, inMemory ? ":memory:" : dataDir);
  const financeStore = inMemory
    ? FinanceStore.openInMemory(repoRoot)
    : FinanceStore.openDefault(dataDir, repoRoot);
  const gateway = new PrivacyGateway(db, vault, repoRoot);
  const memoryKv = new Map();

  function getModuleDbFilename(moduleId) {
    const manifest = loader.listModules().find((m) => m.id === moduleId);
    if (!manifest) throw new Error(`Module '${moduleId}' not found or invalid`);
    return manifest.data.db;
  }

  async function dispatchCommand(cmd, args = {}) {
    switch (cmd) {
      case "list_modules":
        return loader.listModules();
      case "mount_module":
        return inMemory
          ? {
              module_id: String(args.moduleId ?? ""),
              db_path: ":memory:",
              encrypted: false,
              mode: "local_web",
            }
          : loader.mountModule(String(args.moduleId ?? ""));
      case "vault_store_key": {
        const keyId = String(args.keyId ?? "");
        const secret = String(args.secret ?? "");
        if (!keyId || !secret) throw new Error("keyId and secret are required");
        vault.store(keyId, secret);
        return { ok: true, last_four: LocalVault.lastFour(secret) };
      }
      case "vault_list_keys":
        return vault.listMaskedKeys();
      case "local_list_models": {
        const keyId = String(args.keyId ?? "");
        let apiKey = null;
        if (keyId) {
          try {
            apiKey = vault.retrieve(keyId);
          } catch {
            apiKey = null;
          }
        }
        const baseUrl = args.baseUrl || "http://127.0.0.1:11434";
        const adapter = createLocalAdapter({ baseUrl, apiKey });
        return adapter.listModels();
      }
      case "vault_test_key": {
        const keyId = String(args.keyId ?? "");
        let secret;
        try {
          secret = vault.retrieve(keyId);
        } catch (err) {
          return {
            ok: false,
            tier: "unknown",
            message: err.message,
          };
        }
        const baseUrl = args.baseUrl || "http://127.0.0.1:11434";
        const model = args.model || "llama3";
        try {
          const adapter = createLocalAdapter({ baseUrl, model, apiKey: secret });
          const resp = await adapter.complete({
            model,
            messages: [{ role: "user", content: "Reply with the single word: pong" }],
            maxTokens: 32,
          });
          return {
            ok: true,
            tier: "free",
            message: `Local provider round-trip OK (${baseUrl}): ${String(resp.content).trim()}`,
          };
        } catch (err) {
          return {
            ok: false,
            tier: "unknown",
            message: `Key retrieved from vault, but local test call failed (${baseUrl}): ${err.message}`,
          };
        }
      }
      case "gateway_prepare":
        return gateway.prepare(args.input);
      case "gateway_send_approved":
        return gateway.sendApproved(
          String(args.approvalId ?? ""),
          typeof args.editedPayload === "string" ? args.editedPayload : null
        );
      case "gateway_cancel":
        gateway.cancel(String(args.approvalId ?? ""));
        return null;
      case "cost_summary":
        return getCostSummary(db, args.month ?? null);
      case "cost_set_caps":
        setCostCaps(db, args);
        return null;
      case "audit_list":
        return listAuditEntries(db, args.filter ?? {});
      case "audit_delete_all":
        return deleteAllAudit(db);
      case "audit_set_retention":
        setAuditRetention(
          db,
          Boolean(args.storeSentPayloads),
          Number(args.retentionDays ?? 90)
        );
        return null;
      case "finance_list_fixtures":
        return financeStore.listSyntheticFixtures();
      case "finance_import_fixture":
        return financeStore.importSyntheticFixture(String(args.fixtureId ?? ""));
      case "finance_import_csv":
        return financeStore.importCsvStatement(
          String(args.csvText ?? ""),
          args.accountName ? String(args.accountName) : null
        );
      case "finance_overview":
        return financeStore.getOverview();
      case "finance_update_category":
        return financeStore.updateTransactionCategory(
          String(args.txId ?? ""),
          String(args.category ?? "Uncategorized"),
          args.saveRule !== false
        );
      case "finance_approve_review":
        return financeStore.approveReviewItem(String(args.txId ?? ""));
      case "finance_analyst_context":
        return financeStore.buildAnalystContext();
      case "finance_reset_demo":
        return financeStore.resetAll();
      case "finance_import_cc_pdf": {
        const base64Pdf = String(args.base64Pdf ?? "");
        const password = String(args.password ?? "");
        const accountName = args.accountName ? String(args.accountName) : null;
        if (!base64Pdf) throw new Error("Empty PDF payload.");
        const extracted = await extractPdfLines({
          bytes: new Uint8Array(Buffer.from(base64Pdf, "base64")),
          password,
        });
        if (!extracted.ok) {
          return {
            ok: false,
            needs_password: Boolean(extracted.needsPassword),
            error: extracted.error,
          };
        }
        if (extracted.scannedLikely) {
          return {
            ok: true,
            scanned_likely: true,
            imported_count: 0,
            review_count: 0,
            preview_text: "",
            review_reason:
              "This credit card PDF appears to be scanned with no selectable text. OCR isn't bundled yet — try CSV export from your bank portal.",
          };
        }
        const imported = financeStore.importCreditCardPdfText(extracted.text, accountName);
        return {
          ok: true,
          scanned_likely: false,
          preview_text: extracted.text.slice(0, 1200),
          ...imported,
        };
      }
      case "finance_set_budget":
        return financeStore.setCategoryBudget(
          String(args.category ?? ""),
          Number(args.monthlyCapMinor ?? 0)
        );
      case "finance_add_manual_expense":
        return financeStore.addManualExpense({
          date: args.date ? String(args.date) : undefined,
          description: String(args.description ?? "Manual expense"),
          category: String(args.category ?? "Uncategorized"),
          amountMinor: Number(args.amountMinor ?? 0),
        });
      case "finance_upsert_holding":
        return financeStore.upsertHolding({
          id: args.id ? String(args.id) : null,
          name: String(args.name ?? ""),
          asset_class: String(args.asset_class ?? "Mutual Fund"),
          units: Number(args.units ?? 0),
          avg_cost_minor: Number(args.avg_cost_minor ?? 0),
          current_price_minor: Number(args.current_price_minor ?? 0),
        });
      case "finance_delete_holding":
        return financeStore.deleteHolding(String(args.id ?? ""));
      case "finance_load_sample_portfolio":
        return financeStore.loadSyntheticPortfolio();
      case "finance_portfolio_analyst_context":
        return financeStore.buildPortfolioAnalystContext();
      case "finance_parse_cas_pdf": {
        const base64Pdf = String(args.base64Pdf ?? "");
        const password = String(args.password ?? "");
        if (!base64Pdf) throw new Error("Empty CAS PDF payload.");
        const extracted = await extractPdfLines({
          bytes: new Uint8Array(Buffer.from(base64Pdf, "base64")),
          password,
        });
        if (!extracted.ok) {
          return {
            ok: false,
            needs_password: Boolean(extracted.needsPassword),
            error: extracted.error,
          };
        }
        if (extracted.scannedLikely) {
          return {
            ok: true,
            pages: extracted.pages,
            scanned_likely: true,
            holdings: [],
            preview_text: "",
            warning:
              "This CAS PDF appears to be scanned with no selectable text. OCR isn't bundled yet — export the digital PDF from CAMS / KFintech / NSDL / CDSL.",
          };
        }
        const parsed = parseCasText(extracted.text);
        return {
          ok: true,
          pages: extracted.pages,
          scanned_likely: false,
          holdings: parsed.holdings,
          raw_line_count: parsed.rawLineCount,
          preview_text: extracted.text.slice(0, 1500),
          warning:
            parsed.holdings.length === 0
              ? "CAS PDF unlocked and read, but no holdings matched automatically. Expand the extracted text below or add holdings manually."
              : null,
        };
      }
      case "finance_import_holdings_batch": {
        const list = Array.isArray(args.holdings) ? args.holdings : [];
        let imported = 0;
        for (const h of list) {
          financeStore.upsertHolding({
            name: String(h.name ?? ""),
            asset_class: String(h.asset_class ?? "Mutual Fund"),
            units: Number(h.units ?? 0),
            avg_cost_minor: Number(h.avg_cost_minor ?? 0),
            current_price_minor: Number(h.current_price_minor ?? 0),
          });
          imported++;
        }
        return { ok: true, imported };
      }
      case "learning_record_feedback":
        return recordFeedback(db, {
          auditId: args.auditId ? String(args.auditId) : null,
          moduleId: String(args.moduleId ?? "hub"),
          agent: String(args.agent ?? "assistant"),
          rating: String(args.rating ?? ""),
          reason: args.reason ? String(args.reason) : "",
          comment: args.comment ? String(args.comment) : "",
        });
      case "learning_list_lessons":
        return listLessons(
          db,
          args.moduleId ? String(args.moduleId) : null,
          args.status ? String(args.status) : null
        );
      case "learning_add_lesson":
        return proposeLesson(db, {
          moduleId: String(args.moduleId ?? "finance"),
          source: "manual",
          status: args.status === "approved" ? "approved" : "pending",
          code: "manual",
          text: String(args.text ?? ""),
        });
      case "learning_update_lesson":
        return updateLesson(db, {
          id: String(args.id ?? ""),
          status: args.status ? String(args.status) : undefined,
          text: typeof args.text === "string" ? args.text : undefined,
        });
      case "learning_delete_lesson":
        return deleteLesson(db, String(args.id ?? ""));
      case "learning_stats":
        return getFeedbackStats(db);
      case "learning_export_markdown":
        return exportLessonsMarkdown(db, args.moduleId ? String(args.moduleId) : null);
      case "eval_run": {
        const report = runAllEvals(repoRoot);
        const saved = recordEvalRun(db, {
          totalCases: report.totalCases,
          passed: report.passed,
          scorePct: report.scorePct,
          details: report.byCategory,
        });
        return { ...report, run: saved };
      }
      case "eval_history":
        return listEvalRuns(db, Number(args.limit ?? 15));
      case "module_kv_get": {
        const moduleId = String(args.moduleId ?? "");
        const key = String(args.key ?? "");
        const dbFile = getModuleDbFilename(moduleId);
        if (inMemory) return memoryKv.get(`${moduleId}:${key}`) ?? null;
        return moduleKvGet(dataDir, moduleId, dbFile, key);
      }
      case "module_kv_set": {
        const moduleId = String(args.moduleId ?? "");
        const key = String(args.key ?? "");
        const value = String(args.value ?? "");
        const dbFile = getModuleDbFilename(moduleId);
        if (inMemory) {
          memoryKv.set(`${moduleId}:${key}`, value);
          return { ok: true };
        }
        return moduleKvSet(dataDir, moduleId, dbFile, key, value);
      }
      case "module_kv_delete": {
        const moduleId = String(args.moduleId ?? "");
        const key = String(args.key ?? "");
        const dbFile = getModuleDbFilename(moduleId);
        if (inMemory) {
          memoryKv.delete(`${moduleId}:${key}`);
          return { ok: true };
        }
        return moduleKvDelete(dataDir, moduleId, dbFile, key);
      }
      case "health_parse_report_pdf": {
        const base64Pdf = String(args.base64Pdf ?? "");
        const password = String(args.password ?? "");
        if (!base64Pdf) throw new Error("Empty PDF payload.");
        const buffer = Buffer.from(base64Pdf, "base64");
        const extracted = await extractPdfLines({
          bytes: new Uint8Array(buffer),
          password,
        });
        if (!extracted.ok) {
          return {
            ok: false,
            needs_password: Boolean(extracted.needsPassword),
            error: extracted.error,
          };
        }
        if (extracted.scannedLikely) {
          return {
            ok: true,
            pages: extracted.pages,
            scanned_likely: true,
            report_date: new Date().toISOString().slice(0, 10),
            markers: [],
            preview_text: "",
            warning:
              "This PDF appears to be a scanned image with no selectable text. OCR isn't bundled yet — paste the values or add markers manually below.",
          };
        }
        const parsed = parseLabReportText(extracted.text, args.reportDate || null);
        return {
          ok: true,
          pages: extracted.pages,
          scanned_likely: false,
          report_date: parsed.reportDate,
          raw_line_count: parsed.rawLineCount,
          markers: parsed.markers,
          preview_text: extracted.text.slice(0, 1200),
          warning:
            parsed.markers.length === 0
              ? "Text extracted, but no structured lab rows matched automatically. Expand the extracted text below or add markers manually."
              : null,
        };
      }
      case "health_parse_report_text": {
        const parsed = parseLabReportText(
          String(args.rawText ?? ""),
          args.reportDate || null
        );
        return {
          ok: true,
          report_date: parsed.reportDate,
          raw_line_count: parsed.rawLineCount,
          markers: parsed.markers,
        };
      }
      default:
        throw new Error(`Unknown command: ${cmd}`);
    }
  }

  function verifyRequestOrigin(req) {
    const host = parseHostname(req.headers.host);
    if (!ALLOWED_HOSTNAMES.has(host)) {
      return "Forbidden Host header (loopback only)";
    }
    const origin = req.headers.origin;
    if (origin) {
      try {
        const originUrl = new URL(origin);
        if (!ALLOWED_HOSTNAMES.has(originUrl.hostname.toLowerCase())) {
          return "Forbidden Origin header";
        }
        if (originUrl.host.toLowerCase() !== String(req.headers.host).toLowerCase()) {
          return "Origin does not match Host";
        }
      } catch {
        return "Invalid Origin header";
      }
    }
    return null;
  }

  /**
   * Returns `true` if the request was handled by `/api/command`.
   */
  async function handleApiRequest(req, res) {
    const urlPath = (req.url ?? "").split("?")[0];
    if (urlPath !== "/api/command") return false;

    if (req.method !== "POST") {
      sendJson(res, 405, { error: "Method not allowed" });
      return true;
    }

    const originError = verifyRequestOrigin(req);
    if (originError) {
      sendJson(res, 403, { error: originError });
      return true;
    }

    const providedToken = req.headers["x-hub-token"];
    if (!tokenMatches(sessionToken, providedToken)) {
      sendJson(res, 401, { error: "Missing or invalid session token" });
      return true;
    }

    try {
      const body = await readJsonBody(req);
      const data = await dispatchCommand(body.cmd, body.args ?? {});
      sendJson(res, 200, { ok: true, data });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  function injectTokenIntoHtml(html) {
    const meta = `<meta name="hub-token" content="${sessionToken}" />`;
    return html.includes("</head>") ? html.replace("</head>", `  ${meta}\n  </head>`) : html;
  }

  return {
    sessionToken,
    db,
    vault,
    loader,
    financeStore,
    gateway,
    dispatchCommand,
    handleApiRequest,
    injectTokenIntoHtml,
    close() {
      financeStore.close();
      db.close();
    },
  };
}
