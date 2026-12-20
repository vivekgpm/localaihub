import React, { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { hubInvoke } from "../shell/api";
import type { LoadedModule } from "./loader";

type ModuleLoaderFn = () => Promise<{ default: React.ComponentType }>;

// Auto-discover bundled first-party module UIs so adding a new module under
// `modules/<id>/` requires ZERO changes to Hub core (Technical Spec §1, §14).
const DISCOVERED_MODULE_MODULES = import.meta.glob<{ default: React.ComponentType }>(
  "../../modules/*/ui/index.tsx"
);

const MODULE_UIS: Record<string, React.LazyExoticComponent<React.ComponentType>> =
  Object.fromEntries(
    Object.entries(DISCOVERED_MODULE_MODULES).map(([path, loader]) => {
      const match = /modules\/([^/]+)\/ui\/index\.tsx$/.exec(path);
      const id = match ? match[1] : path;
      return [id, lazy(loader as ModuleLoaderFn)];
    })
  );

interface MountModuleResult {
  module_id: string;
  db_path: string;
  encrypted: boolean;
}

/**
 * Mounts a module's UI by id, lazy-loaded (Technical Spec §4: "Module UIs
 * (lazy-loaded)"). Only modules present in MODULE_UIS (i.e. bundled
 * first-party modules) can be mounted — there is no dynamic/third-party
 * module loading in v1 (see spec §1 non-goals: no module marketplace).
 */
export function ModuleHost({
  moduleId,
  modules,
}: {
  moduleId: string;
  modules: LoadedModule[];
}) {
  const manifest = useMemo(
    () => modules.find((m) => m.manifest.id === moduleId)?.manifest,
    [modules, moduleId]
  );
  const [mountError, setMountError] = useState<string | null>(null);
  const [mountInfo, setMountInfo] = useState<MountModuleResult | null>(null);

  useEffect(() => {
    if (!manifest) return;
    let cancelled = false;
    setMountError(null);
    hubInvoke<MountModuleResult>("mount_module", { moduleId: manifest.id })
      .then((res) => {
        if (!cancelled) setMountInfo(res);
      })
      .catch((err) => {
        if (!cancelled) setMountError(String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [manifest]);

  const Component = MODULE_UIS[moduleId];

  if (!manifest || !Component) {
    return (
      <div style={{ padding: 24 }}>
        <p>Module "{moduleId}" is not available.</p>
      </div>
    );
  }

  return (
    <div>
      {mountError && (
        <div className="studio-db-banner err">
          Failed to mount local database: {mountError}
        </div>
      )}
      {mountInfo && (
        <div className="studio-db-banner ok">
          <span aria-hidden="true">●</span>
          {mountInfo.encrypted
            ? `Encrypted DB ready (${mountInfo.module_id})`
            : `Local DB ready (${mountInfo.module_id} — web mode, not SQLCipher-encrypted)`}
        </div>
      )}
      <Suspense fallback={<div style={{ padding: 24 }}>Loading {manifest.name}…</div>}>
        <Component />
      </Suspense>
    </div>
  );
}
