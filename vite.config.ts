import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { localHubDevPlugin } from "./server/vitePlugin.mjs";

const repoRoot = fileURLToPath(new URL(".", import.meta.url));

// Runs strictly on loopback (127.0.0.1:1420) with the Local Web App API mounted.
export default defineConfig({
  plugins: [react(), localHubDevPlugin(repoRoot)],
  resolve: {
    alias: {
      "@contract": fileURLToPath(new URL("./packages/contract/src", import.meta.url)),
    },
  },
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    target: ["es2021", "chrome100", "safari13"],
    outDir: "dist",
    sourcemap: !!process.env.TAURI_DEBUG,
  },
});
