/**
 * Privacy gateway — the single egress choke point (Technical Spec §7.3).
 *
 * Stages in strict order:
 *   1. Assemble  — combine system prompt, skill instructions, retrieved context, user message
 *   2. Redact    — pass-through stub in Sprint 2 (Sprint 3 adds PII detectors & tokens)
 *   3. Budget    — check module + global monthly caps (80% warning, 100% hard stop)
 *   4. Preview   — return exact payload, honest §7.1 tier label, tokens, INR estimate
 *   5. Send      — invoke adapter with the EXACT previewed request
 *   6. Log       — write to audit_log and cost_ledger (including ₹0 local calls)
 *   7. Rehydrate — pass-through stub in Sprint 2
 */

import { randomUUID } from "node:crypto";
import {
  createRedactionSession,
  redactMessages,
  rehydrateText,
} from "../../packages/redaction/src/redactor.mjs";
import { recordAudit } from "../audit/index.mjs";
import {
  checkBudget,
  getUsdToInrRatePaise,
  recordCost,
} from "../cost/index.mjs";
import {
  getApprovedLessonsForPrompt,
  proposeLesson,
} from "../learning/loop.mjs";
import {
  loadFreeTierNotices,
  privacyTierLabel,
} from "../providers/adapter.mjs";
import { createLocalAdapter } from "../providers/local.mjs";
import { createMockCloudAdapter } from "../providers/mock.mjs";
import { createOpenAiCloudAdapter } from "../providers/openai.mjs";
import { evaluateResponseSafeguards } from "./safeguards.mjs";

function stageAssemble(input, approvedLessons = []) {
  const messages = [];
  const lessonsBlock =
    approvedLessons.length > 0
      ? "User-approved lessons (follow strictly):\n" +
        approvedLessons.map((l) => `- ${l}`).join("\n")
      : "";
  const systemParts = [
    input.system_prompt,
    input.skill_instructions,
    lessonsBlock,
    input.retrieved_context,
  ]
    .map((s) => (typeof s === "string" ? s.trim() : ""))
    .filter(Boolean);

  if (systemParts.length > 0) {
    messages.push({ role: "system", content: systemParts.join("\n\n") });
  }
  messages.push({ role: "user", content: String(input.user_message ?? "") });
  return messages;
}

function stageRedact(messages, shouldRedact) {
  const session = createRedactionSession();
  if (!shouldRedact) {
    return {
      messages: messages.map((m) => ({ ...m })),
      redacted: false,
      counts: {},
      totalRedactions: 0,
      session,
    };
  }
  const result = redactMessages(messages, session);
  return {
    messages: result.messages,
    redacted: result.totalRedactions > 0,
    counts: result.counts,
    totalRedactions: result.totalRedactions,
    session: result.session,
  };
}

function stageRehydrate(text, session) {
  return rehydrateText(text, session);
}

export class PrivacyGateway {
  constructor(db, vault, repoRoot = process.cwd()) {
    this.db = db;
    this.vault = vault;
    this.repoRoot = repoRoot;
    this.pending = new Map();
  }

  getVaultKey(keyId) {
    if (!keyId) return null;
    try {
      return this.vault.retrieve(keyId);
    } catch {
      return null;
    }
  }

  buildAdapter(input) {
    if (input.provider === "local") {
      return createLocalAdapter({
        baseUrl: input.base_url || "http://127.0.0.1:11434",
        model: input.model || "llama3",
        apiKey: this.getVaultKey(input.key_id),
      });
    }
    if (input.provider === "mock") {
      return createMockCloudAdapter(this.repoRoot);
    }
    if (input.provider === "openai") {
      return createOpenAiCloudAdapter({
        id: "openai",
        baseUrl: input.base_url || "https://api.openai.com/v1",
        model: input.model || "gpt-4o-mini",
        apiKey: this.getVaultKey(input.key_id) ?? "",
        repoRoot: this.repoRoot,
      });
    }
    if (input.provider === "openrouter") {
      return createOpenAiCloudAdapter({
        id: "openrouter",
        baseUrl: input.base_url || "https://openrouter.ai/api/v1",
        model: input.model || "openai/gpt-4o-mini",
        apiKey: this.getVaultKey(input.key_id) ?? "",
        repoRoot: this.repoRoot,
      });
    }
    throw new Error(`Unsupported provider '${input.provider}'.`);
  }

  freeTierNoticeFor(provider) {
    const file = loadFreeTierNotices(this.repoRoot);
    return file?.providers?.[provider] ?? file?.defaultNotice ?? null;
  }

  prepare(input) {
    const adapter = this.buildAdapter(input);
    const approvedLessons = getApprovedLessonsForPrompt(this.db, input.module, 8);
    const fullMessages = stageAssemble(input, approvedLessons);
    const payloadFull = JSON.stringify(fullMessages, null, 2);

    const shouldRedact = input.redact !== false;
    const redaction = stageRedact(fullMessages, shouldRedact);
    const payloadRedacted = JSON.stringify(redaction.messages, null, 2);

    const req = {
      model: input.model,
      messages: redaction.messages,
      maxTokens: input.max_tokens ?? 256,
      temperature: 0.2,
    };

    const ratePaise = getUsdToInrRatePaise(this.db);
    const est = adapter.estimateCost(req, ratePaise);

    const budget = checkBudget(this.db, input.module, est.cost_inr_paise);
    if (budget.kind === "hard_stop") {
      throw new Error(budget.message);
    }

    const tier = adapter.isLocal
      ? "local"
      : shouldRedact
        ? "cloud_redacted"
        : "cloud_full";
    const approvalId = randomUUID();

    this.pending.set(approvalId, {
      input,
      req,
      tier,
      redacted: redaction.redacted,
      redactionCounts: redaction.counts,
      redactionSession: redaction.session,
      serializedPayload: payloadRedacted,
      ratePaise,
      approvedLessonsCount: approvedLessons.length,
      inFlight: false,
    });

    return {
      approval_id: approvalId,
      module: input.module,
      agent: input.agent,
      provider: input.provider,
      model: input.model,
      tier,
      tier_label: privacyTierLabel(tier),
      redacted: redaction.redacted,
      redaction_counts: redaction.counts,
      redaction_total: redaction.totalRedactions,
      applied_lessons_count: approvedLessons.length,
      payload_full: payloadFull,
      payload_redacted: payloadRedacted,
      tokens_in: est.tokens_in,
      tokens_out_estimate: est.tokens_out_estimate,
      cost_usd_micros: est.cost_usd_micros,
      cost_inr_paise: est.cost_inr_paise,
      budget_warning: budget.kind === "soft_warning" ? budget.message : null,
      free_tier_notice: this.freeTierNoticeFor(input.provider),
    };
  }

  async sendApproved(approvalId, editedPayload = null) {
    const entry = this.pending.get(approvalId);
    if (!entry) {
      throw new Error(
        "Preview expired or already sent (for example, after a server restart). Click the action button again to prepare a fresh preview."
      );
    }
    if (entry.inFlight) {
      throw new Error("This request is already being sent. Please wait.");
    }
    entry.inFlight = true;

    let response;
    let finalReq = entry.req;
    let finalSerialized = entry.serializedPayload;
    let adapter;
    let costUsdMicros = 0;
    let costInrPaise = 0;

    try {
      // If the user edited the payload in the Preview dialog, validate and send
      // that EXACT edited payload so audit_log matches bytes on the wire.
      if (typeof editedPayload === "string" && editedPayload.trim() !== entry.serializedPayload.trim()) {
        let parsed;
        try {
          parsed = JSON.parse(editedPayload);
        } catch {
          throw new Error("Edited payload must be valid JSON array of { role, content } messages.");
        }
        if (
          !Array.isArray(parsed) ||
          parsed.some((m) => !m || typeof m.role !== "string" || typeof m.content !== "string")
        ) {
          throw new Error("Edited payload messages must each have string 'role' and 'content'.");
        }
        finalReq = { ...entry.req, messages: parsed };
        finalSerialized = JSON.stringify(parsed, null, 2);
      }

      adapter = this.buildAdapter(entry.input);
      const est = adapter.estimateCost(finalReq, entry.ratePaise);
      const budget = checkBudget(this.db, entry.input.module, est.cost_inr_paise);
      if (budget.kind === "hard_stop") {
        throw new Error(budget.message);
      }

      response = await adapter.complete(finalReq);
    } catch (err) {
      // Keep the preview alive so the user can retry after fixing a transient error.
      entry.inFlight = false;
      throw err;
    }

    // Consume the approval once the provider call succeeds.
    this.pending.delete(approvalId);

    if (!adapter.isLocal) {
      const actualEst = adapter.estimateCost(
        {
          model: finalReq.model,
          messages: finalReq.messages,
          maxTokens: response.tokens_out,
        },
        entry.ratePaise
      );
      costUsdMicros = actualEst.cost_usd_micros;
      costInrPaise = actualEst.cost_inr_paise;
    }

    const auditId = recordAudit(this.db, {
      module: entry.input.module,
      agent: entry.input.agent,
      provider: entry.input.provider,
      model: entry.input.model,
      tier: entry.tier,
      redacted: entry.redacted,
      tokens_in: response.tokens_in,
      tokens_out: response.tokens_out,
      cost_usd_micros: costUsdMicros,
      sent_payload: finalSerialized,
    });

    const costId = recordCost(this.db, {
      module: entry.input.module,
      agent: entry.input.agent,
      provider: entry.input.provider,
      model: entry.input.model,
      tokens_in: response.tokens_in,
      tokens_out: response.tokens_out,
      cost_usd_micros: costUsdMicros,
      cost_inr_paise: costInrPaise,
    });

    const safeguards = evaluateResponseSafeguards({
      moduleId: entry.input.module,
      rawResponse: response.content,
      contextText: entry.input.retrieved_context ?? "",
      wasRedacted: entry.redacted,
    });

    // Propose pending self-learning lessons from safeguard warnings (user approves before active!).
    let proposedLessonsCount = 0;
    for (const w of safeguards.warnings) {
      if (w.suggestedLesson) {
        const res = proposeLesson(this.db, {
          moduleId: entry.input.module,
          source: "safeguard",
          status: "pending",
          code: w.code,
          text: w.suggestedLesson,
        });
        if (res?.created) proposedLessonsCount++;
      }
    }

    const rehydrated = stageRehydrate(response.content, entry.redactionSession);

    return {
      content: rehydrated,
      raw_content: response.content,
      rehydrated: rehydrated !== response.content,
      redaction_counts: entry.redactionCounts,
      safeguards,
      proposed_lessons_count: proposedLessonsCount,
      applied_lessons_count: entry.approvedLessonsCount ?? 0,
      tier: entry.tier,
      tier_label: privacyTierLabel(entry.tier),
      tokens_in: response.tokens_in,
      tokens_out: response.tokens_out,
      cost_usd_micros: costUsdMicros,
      cost_inr_paise: costInrPaise,
      audit_id: auditId,
      cost_id: costId,
    };
  }

  cancel(approvalId) {
    this.pending.delete(approvalId);
  }
}
