/**
 * Standalone Local Web App server (`npm start`).
 * Serves the built UI (`dist/`) and `/api/command` strictly on 127.0.0.1.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { createHubApp } from "./app.mjs";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const repoRoot = process.cwd();
const distDir = resolve(repoRoot, "dist");
const port = Number(process.env.HUB_PORT ?? 4317);

const app = createHubApp({ repoRoot });

const server = createServer(async (req, res) => {
  try {
    if (await app.handleApiRequest(req, res)) return;

    const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
    const requested = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
    const safePath = normalize(join(distDir, requested));

    if (!safePath.startsWith(distDir)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    const filePath =
      existsSync(safePath) && statSync(safePath).isFile()
        ? safePath
        : join(distDir, "index.html");

    if (!existsSync(filePath)) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Build output missing. Run `npm run build` first.");
      return;
    }

    const ext = extname(filePath);
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";

    if (ext === ".html") {
      const html = app.injectTokenIntoHtml(readFileSync(filePath, "utf-8"));
      res.writeHead(200, {
        "Content-Type": contentType,
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'",
      });
      res.end(html);
      return;
    }

    res.writeHead(200, { "Content-Type": contentType });
    res.end(readFileSync(filePath));
  } catch (err) {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(err instanceof Error ? err.message : "Internal Server Error");
  }
});

// Loopback ONLY — never 0.0.0.0 (Spec §4).
server.listen(port, "127.0.0.1", () => {
  console.log(`Local-First AI Hub running at http://127.0.0.1:${port}`);
  console.log("Loopback only · Per-session token enabled · Press Ctrl+C to stop.");
});

process.on("SIGINT", () => {
  app.close();
  server.close(() => process.exit(0));
});
