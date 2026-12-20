import { invoke as tauriInvoke } from "@tauri-apps/api/core";

/**
 * Single IPC bridge for the UI.
 * - Inside Tauri: delegates directly to native Tauri IPC.
 * - In Local Web App mode: calls same-origin `POST /api/command` with the
 *   per-session token injected into `<meta name="hub-token">`.
 *
 * No UI or module file may call `fetch()` directly — egress-grep.mjs allows
 * it ONLY in this bridge and in `server/providers/` + `server/privacy/`.
 */
export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function getSessionToken(): string {
  if (typeof document === "undefined") return "";
  const el = document.querySelector('meta[name="hub-token"]');
  return el?.getAttribute("content") ?? "";
}

export async function hubInvoke<T>(
  cmd: string,
  args?: Record<string, unknown>
): Promise<T> {
  if (isTauriRuntime()) {
    return tauriInvoke<T>(cmd, args);
  }

  const res = await fetch("/api/command", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Hub-Token": getSessionToken(),
    },
    body: JSON.stringify({ cmd, args: args ?? {} }),
  });

  const payload = (await res.json()) as { ok?: boolean; data?: T; error?: string };
  if (!res.ok || payload.ok === false) {
    throw new Error(payload.error ?? `Request failed (${res.status})`);
  }
  return payload.data as T;
}
