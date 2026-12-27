// Raw files of a knowledge base at /kb/<id>/<path>: exactly what is on disk, for pictures in
// documents, HTML pages an agent wrote, downloads.
//
// These files are not TDZ's own pages and must not be able to act as them. Every response
// carries "Content-Security-Policy: sandbox …" (no allow-same-origin): the browser gives the page
// an origin of its own, so its scripts run but cannot read TDZ's storage, cannot call the API (the
// API refuses "Origin: null" and requests without the X-TDZ header, which such a page cannot
// add without a preflight TDZ never answers), and cannot reach into the app that frames it.
import type { RequestHandler } from "express";
import { extname } from "node:path";
import type { KbDocuments } from "./documents.ts";

/** From the contract: scripts, pop-ups and forms of the page itself are fine; only TDZ's own pages may frame it. */
export const KB_RAW_CSP = "sandbox allow-scripts allow-popups allow-forms; frame-ancestors 'self'";

const TEXT = "; charset=utf-8";
// Types a browser shows in place. Markdown goes out as plain text: nothing renders it by itself, and nothing may mistake it for a page.
const TYPES: Record<string, string> = {
  ".md": "text/plain" + TEXT, ".markdown": "text/plain" + TEXT, ".txt": "text/plain" + TEXT, ".csv": "text/csv" + TEXT,
  ".yaml": "text/plain" + TEXT, ".yml": "text/plain" + TEXT, ".toml": "text/plain" + TEXT, ".log": "text/plain" + TEXT,
  ".html": "text/html" + TEXT, ".htm": "text/html" + TEXT, ".css": "text/css" + TEXT, ".js": "text/javascript" + TEXT, ".mjs": "text/javascript" + TEXT,
  ".json": "application/json" + TEXT, ".xml": "application/xml" + TEXT, ".pdf": "application/pdf",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".mp4": "video/mp4", ".webm": "video/webm",
};

/** Mount at "/kb", after the host check. Answers every request itself: nothing here falls through to the app's pages. */
export function kbRawHandler(documents: KbDocuments): RequestHandler {
  return (req, res) => {
    // Set before anything can go wrong, so an error answer is sandboxed like any other.
    // Instead of the app's own policy, not in addition to it; and framing by the app is the point.
    res.setHeader("Content-Security-Policy", KB_RAW_CSP);
    res.removeHeader("X-Frame-Options");
    // A sandboxed page's own pictures, styles and scripts are "cross-origin" requests to the browser: they must be allowed to load.
    res.removeHeader("Cross-Origin-Resource-Policy");
    // A link a sandboxed page opens in a new window is sandboxed too, and browsers refuse to load an opener-isolated page into such a window.
    res.removeHeader("Cross-Origin-Opener-Policy");
    res.setHeader("Cache-Control", "no-cache");
    const notFound = () => {
      res.status(404).type("text/plain").send("Not found\n");
    };
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      res.status(405).type("text/plain").send("Method not allowed\n");
      return;
    }
    let segments: string[];
    try {
      segments = req.path.split("/").slice(1).map((segment) => decodeURIComponent(segment));
    } catch {
      return notFound();
    }
    const [id, ...rest] = segments;
    // A decoded "/" inside a segment would smuggle a path separator past the checks on segments.
    if (!id || rest.length === 0 || rest.some((segment) => segment.includes("/"))) return notFound();
    const real = documents.rawFile(id, rest.join("/"));
    if (!real) return notFound(); // unknown id, a folder, a hidden or missing file, a link that leads out: all the same answer

    const type = TYPES[extname(real).toLowerCase()];
    res.setHeader("Content-Type", type ?? "application/octet-stream");
    if (!type) res.setHeader("Content-Disposition", "attachment");
    res.sendFile(real, { dotfiles: "allow", cacheControl: false, acceptRanges: false }, (err) => {
      if (!err) return;
      if (!res.headersSent) notFound();
      else res.destroy();
    });
  };
}
