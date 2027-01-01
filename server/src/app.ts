import express from "express";
import type { Express } from "express";
import { hostname } from "node:os";
import type { Config } from "./config.ts";
import { apiGuard, hostGuard, securityHeaders } from "./guard.ts";
import type { Guard } from "./guard.ts";
import { apiErrorHandler, apiRouter } from "./api/index.ts";
import type { Services } from "./api/index.ts";
import { kbRawHandler } from "./kb/raw.ts";
import { themedFiles } from "./theme-page.ts";
import { DEFAULT_THEME } from "../../shared/themes.ts";

const NOT_BUILT = `<!doctype html><meta charset="utf-8"><title>TDZ</title>
<body style="background:#07060d;color:#3df2ff;font:16px ui-monospace,monospace;padding:2rem">
<h1>TDZ // no signal</h1><p>The server is up, but the frontend has not been built yet.</p>
<p>Run <code>npm run build</code> in the tdz folder, then reload. (Or use <code>npm run dev</code> and open port 5173.)</p></body>`;

/** Without `services` only /api/health and the frontend are served. */
export function createApp(config: Config, guard: Guard, services?: Services): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders);
  app.use(hostGuard(guard));

  const api = express.Router();
  api.use(apiGuard(guard));
  // A signal from a session is a few words; its own small limit comes first (a body that was read is not read again).
  api.use("/signal", express.json({ limit: "16kb" }));
  // A file being saved may be 1 MB of text (checked where it is saved), and JSON escaping makes the request larger than the text.
  api.use(express.json({ limit: "4mb" }));
  api.get("/health", (_req, res) => {
    res.json({
      name: "tdz",
      version: config.version,
      uptime: Math.round(process.uptime()),
      node: process.version,
      platform: process.platform,
      hostname: hostname(),
      time: new Date().toISOString(),
    });
  });
  if (services) api.use(apiRouter(services));
  api.use((_req, res) => {
    res.status(404).json({ error: "not found" });
  });
  api.use(apiErrorHandler(services?.log ?? console.error));
  app.use("/api", api);

  // Raw knowledge-base files: behind the host check like everything, but sandboxed instead of trusted (see kb/raw.ts).
  if (services) app.use("/kb", kbRawHandler(services.kb.documents));

  // The built frontend, with every other path falling back to index.html (client-side routes).
  const themed = themedFiles(config.webDist, () => services?.settings.get().theme ?? DEFAULT_THEME);
  app.get("/manifest.webmanifest", themed.manifest);
  app.get("/favicon.ico", themed.favicon);
  app.get("/index.html", themed.page);
  app.use(express.static(config.webDist, { index: false, maxAge: "1h", setHeaders: (res, path) => {
    if (!path.includes("/assets/")) res.setHeader("Cache-Control", "no-cache");
  } }));
  app.get(/.*/, themed.page, (_req, res) => {
    res.status(503).type("html").send(NOT_BUILT);
  });
  return app;
}
