/**
 * Vite dev plugin that mounts the Local Web App backend inside `npm run dev`
 * so the whole Hub runs from ONE command at http://127.0.0.1:1420.
 */

import { createHubApp } from "./app.mjs";

export function localHubDevPlugin(repoRoot = process.cwd()) {
  let hubApp = null;

  return {
    name: "local-hub-dev-server",
    apply: "serve",
    configureServer(server) {
      hubApp = createHubApp({ repoRoot });
      server.middlewares.use(async (req, res, next) => {
        try {
          const handled = await hubApp.handleApiRequest(req, res);
          if (!handled) next();
        } catch (err) {
          next(err);
        }
      });
      server.httpServer?.once("close", () => {
        hubApp?.close();
        hubApp = null;
      });
    },
    transformIndexHtml(html) {
      return hubApp ? hubApp.injectTokenIntoHtml(html) : html;
    },
  };
}
