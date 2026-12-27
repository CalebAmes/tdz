// The browser guard.
//
// TDZ has no login: it is meant to be reachable only over a private network. But the person's own
// browser can reach it, so any web page open in that browser could try to talk to it too. These
// checks make sure only TDZ's own pages can use the API and the terminal socket:
//
//  1. Host allowlist  — the request must be addressed to a name/address we know is ours. Stops
//     "DNS rebinding", where a hostile site points its own domain at this machine.
//  2. Origin check    — if the browser says which page sent the request, it must be a TDZ page:
//     same host and port, and the same scheme when a proxy in front tells us ours.
//     Stops other sites' scripts and forms (and cross-site WebSockets, which ignore CORS).
//  3. Fetch metadata  — modern browsers label cross-site requests (Sec-Fetch-Site); refuse them.
//  4. Custom header   — API calls must carry "X-TDZ: 1", which a plain cross-site form/img/script
//     request cannot add.
//  5. No CORS headers are ever sent, and pages may not be framed (clickjacking).
//
// This does not protect against other machines on the same network — that is what the VPN is for.
import type { IncomingMessage } from "node:http";
import { networkInterfaces, hostname } from "node:os";
import { execFile } from "node:child_process";
import type { RequestHandler } from "express";

export type Verdict = { ok: true } | { ok: false; status: number; reason: string };
const ok: Verdict = { ok: true };
const deny = (status: number, reason: string): Verdict => ({ ok: false, status, reason });

/** "Example.com:3333" → "example.com"; "[::1]:3333" → "::1". Null when malformed. */
export function hostnameOf(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  const h = hostHeader.trim().toLowerCase();
  const m = /^\[([0-9a-f:.]+)\](?::\d+)?$/.exec(h) ?? /^([a-z0-9._-]+)(?::\d+)?$/.exec(h);
  return m ? m[1]!.replace(/\.$/, "") : null;
}

/** Names and addresses that always mean "this machine". IP literals are safe: rebinding needs a domain name. */
export function localHostnames(): string[] {
  const names = new Set(["localhost", "127.0.0.1", "::1"]);
  const own = hostname().toLowerCase();
  if (own) {
    names.add(own);
    if (!own.includes(".")) names.add(own + ".local");
  }
  for (const list of Object.values(networkInterfaces())) {
    for (const addr of list ?? []) names.add(addr.address.toLowerCase().split("%")[0]!);
  }
  return [...names];
}

/**
 * Best effort: ask Tailscale for this machine's names so they need no configuration. Resolves []
 * if unavailable. The places the binary may be in are asked at the same time and the first answer
 * wins, so a missing or hanging one costs nothing extra.
 */
export function tailscaleHostnames(timeoutMs = 1500): Promise<string[]> {
  const candidates = ["tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"];
  const tryOne = (bin: string) =>
    new Promise<string[] | null>((resolve) => {
      execFile(bin, ["status", "--json", "--peers=false"], { timeout: timeoutMs }, (err, stdout) => {
        if (err) return resolve(null);
        try {
          const self = (JSON.parse(stdout) as { Self?: { DNSName?: string; HostName?: string; TailscaleIPs?: string[] } }).Self ?? {};
          const names = [self.DNSName?.replace(/\.$/, ""), self.DNSName?.split(".")[0], self.HostName, ...(self.TailscaleIPs ?? [])];
          resolve(names.filter((n): n is string => !!n).map((n) => n.toLowerCase()));
        } catch {
          resolve(null);
        }
      });
    });
  return new Promise((resolve) => {
    let pending = candidates.length;
    for (const bin of candidates) {
      void tryOne(bin).then((names) => {
        pending--;
        if (names) resolve(names);
        else if (pending === 0) resolve([]);
      });
    }
  });
}

export type Guard = {
  /** The names and addresses requests may be addressed to. */
  allowed: ReadonlySet<string>;
  /** Adds names learned after start-up (the Tailscale lookup runs while the server already listens). */
  allow(names: Iterable<string>): void;
  /** Every request: is it addressed to us? */
  checkHost(req: IncomingMessage): Verdict;
  /** API requests and WebSocket upgrades: does it come from one of our own pages? */
  checkSameOrigin(req: IncomingMessage, opts?: { requireOrigin?: boolean }): Verdict;
  /** Full check for an /api request. */
  checkApi(req: IncomingMessage): Verdict;
  /** Full check for a WebSocket upgrade. */
  checkUpgrade(req: IncomingMessage): Verdict;
  /** Call when a request was turned away: leaves a line in the log (see GuardOptions.log). */
  refused(req: IncomingMessage, verdict: Extract<Verdict, { ok: false }>): void;
};

export type GuardOptions = {
  /**
   * Where refusals are reported — so a blocked phone ("host … is not in the allowed list") is
   * easy to diagnose and an attempt from another site leaves a trace. The same reason from the
   * same host and origin is reported at most once a minute.
   */
  log?: (message: string) => void;
  now?: () => number;
};

const REFUSAL_LOG_INTERVAL_MS = 60_000;
/** Distinct refusals remembered for rate limiting; beyond that the memory starts over rather than grow. */
const REFUSAL_LOG_MAX_KEYS = 1000;

/** A header value made safe for one log line: no control characters, bounded length. */
function forLog(value: string | undefined): string {
  if (value === undefined) return "-";
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");
  return JSON.stringify(clean.length > 200 ? clean.slice(0, 200) + "…" : clean);
}

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

export function createGuard(allowedHosts: Iterable<string>, options: GuardOptions = {}): Guard {
  const now = options.now ?? Date.now;
  const lastLogged = new Map<string, number>();
  const refused = (req: IncomingMessage, verdict: Extract<Verdict, { ok: false }>) => {
    if (!options.log) return;
    const line = `refused: ${verdict.reason} — host ${forLog(header(req, "host"))}, origin ${forLog(header(req, "origin"))}`;
    const last = lastLogged.get(line);
    if (last !== undefined && now() - last < REFUSAL_LOG_INTERVAL_MS) return;
    if (lastLogged.size >= REFUSAL_LOG_MAX_KEYS) lastLogged.clear();
    lastLogged.set(line, now());
    options.log(line);
  };

  const allowed = new Set<string>();
  const allow = (names: Iterable<string>) => {
    for (const name of names) {
      const clean = name.trim().toLowerCase().replace(/\.$/, "");
      if (clean) allowed.add(clean);
    }
  };
  allow(allowedHosts);

  const checkHost = (req: IncomingMessage): Verdict => {
    const name = hostnameOf(header(req, "host"));
    if (!name) return deny(400, "missing or malformed Host header");
    if (!allowed.has(name)) return deny(403, `host "${name}" is not in the allowed list (add it to allowedHosts in tdz.config.json)`);
    return ok;
  };

  const checkSameOrigin = (req: IncomingMessage, opts: { requireOrigin?: boolean } = {}): Verdict => {
    const site = header(req, "sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") return deny(403, `cross-site request (${site})`);
    const origin = header(req, "origin");
    if (!origin) return opts.requireOrigin ? deny(403, "missing Origin header") : ok;
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      return deny(403, "malformed Origin header"); // includes the literal "null" origin of sandboxed pages
    }
    const scheme = url.protocol.slice(0, -1);
    if ((scheme !== "http" && scheme !== "https") || url.username || url.password) return deny(403, "malformed Origin header");
    // Scheme: we only know our own when an HTTPS proxy in front (tailscale serve) tells us — a
    // header a page cannot set on a WebSocket or on a request without preflight. Then a plain-http
    // page on the same machine name is not us. Without a proxy there is nothing to compare with.
    const ownScheme = header(req, "x-forwarded-proto")?.split(",")[0]!.trim().toLowerCase();
    if (ownScheme && ownScheme !== scheme) return deny(403, `origin "${origin}" is not ${ownScheme}`);
    // Host and port must be the same; a browser leaves out the port that is the default for the page's scheme.
    const defaultPort = scheme === "https" ? ":443" : ":80";
    const strip = (h: string) => (h.endsWith(defaultPort) ? h.slice(0, -defaultPort.length) : h);
    const host = (header(req, "host") ?? "").trim().toLowerCase();
    if (strip(url.host.toLowerCase()) !== strip(host)) return deny(403, `origin "${origin}" does not match host "${host}"`);
    return ok;
  };

  const checkApi = (req: IncomingMessage): Verdict => {
    const host = checkHost(req);
    if (!host.ok) return host;
    const origin = checkSameOrigin(req);
    if (!origin.ok) return origin;
    if (header(req, "x-tdz") !== "1") return deny(403, 'missing "X-TDZ: 1" header');
    return ok;
  };

  const checkUpgrade = (req: IncomingMessage): Verdict => {
    const host = checkHost(req);
    if (!host.ok) return host;
    return checkSameOrigin(req, { requireOrigin: true });
  };

  return { allowed, allow, checkHost, checkSameOrigin, checkApi, checkUpgrade, refused };
}

/** Content-Security-Policy for the app's own pages. */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'", // inline style attributes (React, the terminal) — not scripts
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Headers on every response. */
export const securityHeaders: RequestHandler = (_req, res, next) => {
  res.setHeader("Content-Security-Policy", APP_CSP);
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  next();
};

function refuse(guard: Guard, verdict: Extract<Verdict, { ok: false }>, req: IncomingMessage, res: Parameters<RequestHandler>[1]) {
  guard.refused(req, verdict);
  res.status(verdict.status).type("application/json").send(JSON.stringify({ error: "refused", reason: verdict.reason }));
}

export function hostGuard(guard: Guard): RequestHandler {
  return (req, res, next) => {
    const v = guard.checkHost(req);
    if (v.ok) next();
    else refuse(guard, v, req, res);
  };
}

export function apiGuard(guard: Guard): RequestHandler {
  return (req, res, next) => {
    const v = guard.checkApi(req);
    if (v.ok) next();
    else refuse(guard, v, req, res);
  };
}
