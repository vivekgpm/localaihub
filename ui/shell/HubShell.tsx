import { useEffect, useState, type CSSProperties } from "react";
import { AuditLogScreen } from "../audit-log/AuditLogScreen";
import { CostsScreen } from "../costs/CostsScreen";
import { EvalLearningScreen } from "../eval-learning/EvalLearningScreen";
import { ModuleHost } from "../module-host/ModuleHost";
import { loadInstalledModules, type LoadedModule } from "../module-host/loader";
import { SettingsScreen } from "../settings/SettingsScreen";
import { isTauriRuntime } from "./api";
import { ActiveModuleContext } from "./feedbackContext";

interface ModuleVisualMeta {
  accent: string;
  tint: string;
  borderClass: "accent-cobalt" | "accent-magenta" | "accent-emerald" | "accent-crimson";
  tagline: string;
  ringPct: number;
}

const MODULE_META: Record<string, ModuleVisualMeta> = {
  finance: {
    accent: "#2A14B4",
    tint: "#E3DFFF",
    borderClass: "accent-cobalt",
    tagline: "INR · Statements",
    ringPct: 78,
  },
  tutor: {
    accent: "#B4136D",
    tint: "#FFD9E4",
    borderClass: "accent-magenta",
    tagline: "Board · Weekly",
    ringPct: 74,
  },
  health: {
    accent: "#BA1A1A",
    tint: "#FFDAD6",
    borderClass: "accent-crimson",
    tagline: "Vitals · Labs",
    ringPct: 66,
  },
  "meal-prep": {
    accent: "#00442D",
    tint: "#BEFFDC",
    borderClass: "accent-emerald",
    tagline: "Pantry · Plans",
    ringPct: 86,
  },
  "trip-planner": {
    accent: "#2A14B4",
    tint: "#E3DFFF",
    borderClass: "accent-cobalt",
    tagline: "Budget · Route",
    ringPct: 62,
  },
  "deal-finder": {
    accent: "#00442D",
    tint: "#BEFFDC",
    borderClass: "accent-emerald",
    tagline: "Offers · Value",
    ringPct: 92,
  },
};

const DEFAULT_META: ModuleVisualMeta = {
  accent: "#2A14B4",
  tint: "#E3DFFF",
  borderClass: "accent-cobalt",
  tagline: "Local module",
  ringPct: 70,
};

/**
 * Hub shell — Option C: Bold Pop-Color Studio (adapted from Stitch).
 * Features a top Studio Header, core Hub pill nav, visible mode badge,
 * and an interactive 6-module progress-ring launcher strip.
 */
export function HubShell() {
  const [modules, setModules] = useState<LoadedModule[]>([]);
  const [activeModuleId, setActiveModuleId] = useState<string | null>(null);
  const [activeNav, setActiveNav] = useState<"module" | "audit" | "costs" | "eval" | "settings">(
    "module"
  );

  useEffect(() => {
    loadInstalledModules().then((loaded) => {
      setModules(loaded);
      if (loaded.length > 0) setActiveModuleId(loaded[0].manifest.id);
    });
  }, []);

  const activeMeta =
    activeNav === "module" && activeModuleId
      ? (MODULE_META[activeModuleId] ?? DEFAULT_META)
      : activeNav === "audit"
        ? { borderClass: "accent-emerald" as const }
        : activeNav === "costs"
          ? { borderClass: "accent-magenta" as const }
          : activeNav === "eval"
            ? { borderClass: "accent-crimson" as const }
            : { borderClass: "accent-cobalt" as const };

  return (
    <div className="studio-shell">
      {/* Studio Header */}
      <header className="studio-header">
        <div className="studio-brand">
          <div className="studio-logo" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
            </svg>
          </div>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <h1 className="studio-title">Local-First AI Hub</h1>
              <span className="studio-chip studio-chip-emerald">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                </svg>
                {isTauriRuntime() ? "Desktop vault mode" : "Local web mode"}
              </span>
            </div>
            <p className="studio-subtitle">
              All {modules.length} personal AI apps under one local roof · BYOK Privacy Gateway
            </p>
          </div>
        </div>

        <div className="studio-header-right">
          <nav className="studio-nav-pills" aria-label="Core Hub destinations">
            {(
              [
                ["audit", "Audit Log"],
                ["costs", "Costs"],
                ["eval", "Eval & Learning"],
                ["settings", "Settings"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveNav(key)}
                className={`studio-nav-pill${activeNav === key ? " active" : ""}`}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>
      </header>

      {/* 6-Module Pop-Color Progress-Ring Strip */}
      {modules.length > 0 && (
        <section className="studio-module-strip" aria-label="Installed Hub modules">
          {modules.map((m) => {
            const meta = MODULE_META[m.manifest.id] ?? DEFAULT_META;
            const isActive = activeNav === "module" && activeModuleId === m.manifest.id;
            const tileStyle = {
              "--tile-accent": meta.accent,
              "--tile-tint": meta.tint,
            } as CSSProperties;

            return (
              <button
                key={m.manifest.id}
                type="button"
                style={tileStyle}
                onClick={() => {
                  setActiveNav("module");
                  setActiveModuleId(m.manifest.id);
                }}
                className={`studio-module-tile${isActive ? " active" : ""}`}
                aria-pressed={isActive}
              >
                <div className="studio-module-meta">
                  <span className="studio-module-name">{m.manifest.ui.nav.label}</span>
                  <span className="studio-module-tagline">{meta.tagline}</span>
                  <span className="studio-module-status">
                    {m.manifest.permissions.network.length === 0 ? "Isolated DB" : "Network"}
                  </span>
                </div>
                <svg className="studio-ring" viewBox="0 0 36 36" aria-hidden="true">
                  <circle
                    cx="18"
                    cy="18"
                    r="14.5"
                    fill="none"
                    stroke="#E4E0F3"
                    strokeWidth="4"
                  />
                  <circle
                    cx="18"
                    cy="18"
                    r="14.5"
                    fill="none"
                    stroke={meta.accent}
                    strokeWidth="4"
                    strokeDasharray={`${Math.round((meta.ringPct * 91.1) / 100)} 92`}
                    strokeLinecap="round"
                    transform="rotate(-90 18 18)"
                  />
                </svg>
              </button>
            );
          })}
        </section>
      )}

      {/* Main Workspace */}
      <ActiveModuleContext.Provider
        value={activeNav === "module" && activeModuleId ? activeModuleId : activeNav}
      >
        <main className={`studio-main ${activeMeta.borderClass}`}>
          {activeNav === "module" && activeModuleId && (
            <ModuleHost moduleId={activeModuleId} modules={modules} />
          )}
          {activeNav === "audit" && <AuditLogScreen />}
          {activeNav === "costs" && <CostsScreen />}
          {activeNav === "eval" && <EvalLearningScreen />}
          {activeNav === "settings" && <SettingsScreen />}
          {activeNav === "module" && !activeModuleId && (
            <div style={{ padding: 32 }}>
              <h1>No modules loaded</h1>
              <p style={{ color: "#464554" }}>Check modules/*/module.json</p>
            </div>
          )}
        </main>
      </ActiveModuleContext.Provider>

      <footer className="studio-footer-note">
        <span>
          Privacy tiers: <strong>Fully offline</strong> · <strong>Minimized exposure</strong> ·{" "}
          <strong>Provider sees your data</strong>
        </span>
        <span>Data stays on 127.0.0.1 · Every AI call goes through preview &amp; audit</span>
      </footer>
    </div>
  );
}
