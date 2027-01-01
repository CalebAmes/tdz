// The page and the web manifest in the chosen theme's colors and with its icons, written by the server so that they are
// right before any script runs: no flash of another theme, and the phone finds the right icon when TDZ is put on its home
// screen. The files in the web build are those of "original"; here the few things that differ are replaced.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { RequestHandler } from "express";
import { iconFolder, isThemeId, manifestPath, themeOf } from "../../shared/themes.ts";
import type { ThemeId } from "../../shared/themes.ts";

const PLAIN = themeOf("original");

/** web/index.html or web/public/manifest.webmanifest in another theme. */
export function dress(text: string, id: ThemeId): string {
  const theme = themeOf(id);
  return text
    .replace(`data-theme="${PLAIN.id}"`, `data-theme="${id}"` + (theme.quiet ? " data-quiet" : ""))
    .replace('"/manifest.webmanifest"', `"${manifestPath(id)}"`)
    .replaceAll(`"${iconFolder(PLAIN.id)}`, `"${iconFolder(id)}`)
    .replaceAll(`"${PLAIN.ground}"`, `"${theme.ground}"`);
}

/** GET for what depends on the theme: the page (any address that is not a file), the manifest and /favicon.ico. */
export function themedFiles(webDist: string, chosen: () => ThemeId): { page: RequestHandler; manifest: RequestHandler; favicon: RequestHandler } {
  const send = (file: string, type: string, id: ThemeId): RequestHandler => (_req, res, next) => {
    const path = join(webDist, file);
    if (!existsSync(path)) return next();
    res.setHeader("Cache-Control", "no-cache").type(type).send(dress(readFileSync(path, "utf8"), id));
  };
  return {
    page: (req, res, next) => send("index.html", "html", chosen())(req, res, next),
    // (the address names the theme, for a page that changed it a moment ago)
    manifest: (req, res, next) => send("manifest.webmanifest", "application/manifest+json", isThemeId(req.query.theme) ? req.query.theme : chosen())(req, res, next),
    favicon: (_req, res, next) => {
      const path = join(webDist, iconFolder(chosen()), "favicon.ico");
      if (!existsSync(path)) return next(); // that of "original" is in the usual place
      res.setHeader("Cache-Control", "no-cache").sendFile(path);
    },
  };
}
