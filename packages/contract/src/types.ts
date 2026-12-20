/**
 * Shared TypeScript types for the module contract.
 * These mirror the JSON Schema in manifest.schema.json — keep both in sync.
 */

export interface ModuleManifest {
  id: string;
  name: string;
  version: string;
  hubApi: string; // semver range, e.g. "^1.0"
  data: {
    db: string;
    migrations: string;
  };
  permissions: {
    ingest: string[]; // e.g. ["pdf", "csv", "xlsx"]
    providers: {
      allow: boolean;
      maxSpendPerMonthINR: number;
    };
    sharedProfile: {
      read: string[];
      write: string[];
    };
    crossModuleRead: string[]; // module ids this module may read from (default: empty)
    network: string[]; // MUST be empty for every first-party module
  };
  skills: string[];
  agents: string[];
  schedules: Array<{
    id: string;
    cron: string;
    agent: string;
    mode: "draft" | "interactive";
  }>;
  ui: {
    entry: string;
    nav: {
      label: string;
      icon: string;
    };
  };
  redaction: {
    profile: string;
  };
}

export type PrivacyTier = "local" | "cloud_redacted" | "cloud_full";

export interface PrivacyTierInfo {
  tier: PrivacyTier;
  label: "Fully offline" | "Minimized exposure" | "Provider sees your data";
}

export interface CompletionRequest {
  model: string;
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  maxTokens?: number;
  temperature?: number;
}

export interface CompletionChunk {
  delta: string;
  done: boolean;
}

export interface CostEstimate {
  tokensIn: number;
  tokensOutEstimate: number;
  costUsd: number;
  costInrEst: number;
}

export type KeyTier = "free" | "paid" | "unknown";

export interface ModelInfo {
  id: string;
  label: string;
  maxContext: number;
  supportsTools: boolean;
  supportsJson: boolean;
  supportsVision: boolean;
}

export interface ProviderCapabilities {
  tools: boolean;
  json: boolean;
  vision: boolean;
  maxContext: number;
}

/**
 * One interface, many backends (Technical Spec §8.4).
 * All provider adapters — including local ones like Ollama/freellmapi — implement this.
 */
export interface ProviderAdapter {
  id: string; // "openai" | "gemini" | "anthropic" | "openrouter" | "ollama" | "freellmapi" | ...
  capabilities(): ProviderCapabilities;
  listModels(): Promise<ModelInfo[]>;
  complete(
    req: CompletionRequest,
    signal: AbortSignal
  ): AsyncIterable<CompletionChunk>;
  estimateCost(req: CompletionRequest): CostEstimate;
  classifyKey(key: string): KeyTier;
}

export interface AuditLogEntry {
  id: string;
  ts: string;
  module: string;
  agent: string;
  provider: string;
  model: string;
  tier: PrivacyTier;
  redacted: boolean;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
  payloadHash: string;
  payloadBlob?: string; // only present if "store sent payloads" is enabled
}
