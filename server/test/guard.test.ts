import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createGuard, hostnameOf } from "../src/guard.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";

test("hostnameOf", () => {
  assert.equal(hostnameOf("LocalHost:3333"), "localhost");
  assert.equal(hostnameOf("[::1]:3333"), "::1");
  assert.equal(hostnameOf("box.tail1234.ts.net"), "box.tail1234.ts.net");
  assert.equal(hostnameOf("box.ts.net."), "box.ts.net");
  assert.equal(hostnameOf("evil.com@localhost"), null);
  assert.equal(hostnameOf("a b"), null);
  assert.equal(hostnameOf(undefined), null);
});

type Res = { status: number; headers: http.IncomingHttpHeaders; body: string };

async function withServer(fn: (request: (path: string, headers?: Record<string, string>, method?: string) => Promise<Res>, port: number) => Promise<void>) {
  const config = loadConfig({});
  const app = createApp(config, createGuard(["localhost", "127.0.0.1", "box.tail1234.ts.net"]));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as AddressInfo).port;
  const request = (path: string, headers: Record<string, string> = {}, method = "GET") =>
    new Promise<Res>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path, method, headers: { host: `localhost:${port}`, ...headers } }, (res) => {
        let body = "";
        res.setEncoding("utf8").on("data", (c) => (body += c)).on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      });
      req.on("error", reject).end();
    });
  try {
    await fn(request, port);
  } finally {
    server.close();
  }
}

test("our own page may call the API", async () => {
  await withServer(async (request, port) => {
    const res = await request("/api/health", { "x-tdz": "1", origin: `http://localhost:${port}`, "sec-fetch-site": "same-origin" });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).name, "tdz");
    assert.equal(res.headers["access-control-allow-origin"], undefined);
    assert.equal(res.headers["x-frame-options"], "DENY");
    assert.match(String(res.headers["content-security-policy"]), /frame-ancestors 'none'/);
  });
});

test("command-line clients work with the header and no Origin", async () => {
  await withServer(async (request) => {
    assert.equal((await request("/api/health", { "x-tdz": "1" })).status, 200);
  });
});

test("behind an HTTPS proxy (tailscale serve) the page must be https too; without one either scheme passes", async () => {
  await withServer(async (request) => {
    const call = async (headers: Record<string, string>) => (await request("/api/health", { host: "box.tail1234.ts.net", "x-tdz": "1", ...headers })).status;
    // the proxy says how the browser reached us
    assert.equal(await call({ "x-forwarded-proto": "https", origin: "https://box.tail1234.ts.net" }), 200);
    assert.equal(await call({ "x-forwarded-proto": "https", origin: "http://box.tail1234.ts.net" }), 403);
    assert.equal(await call({ "x-forwarded-proto": "https, http", origin: "https://box.tail1234.ts.net" }), 200);
    assert.equal(await call({ "x-forwarded-proto": "http", origin: "https://box.tail1234.ts.net" }), 403);
    // nobody says: we cannot know, both are accepted
    assert.equal(await call({ origin: "https://box.tail1234.ts.net" }), 200);
    assert.equal(await call({ origin: "http://box.tail1234.ts.net" }), 200);
  });
});

test("origin: scheme, host and port are compared; only the scheme's own default port may be left out", () => {
  const guard = createGuard(["vm", "localhost"]);
  const check = (headers: Record<string, string>) => guard.checkUpgrade({ headers } as unknown as http.IncomingMessage).ok;
  // a plain-http page on port 80 of the same name is not the https TDZ behind the proxy
  assert.equal(check({ host: "vm", "x-forwarded-proto": "https", origin: "http://vm" }), false);
  assert.equal(check({ host: "vm", "x-forwarded-proto": "https", origin: "https://vm" }), true);
  assert.equal(check({ host: "vm:443", "x-forwarded-proto": "https", origin: "https://vm" }), true);
  // default ports belong to their scheme
  assert.equal(check({ host: "vm:443", origin: "http://vm" }), false);
  assert.equal(check({ host: "vm:80", origin: "https://vm" }), false);
  assert.equal(check({ host: "vm:80", origin: "http://vm" }), true);
  assert.equal(check({ host: "vm", origin: "http://vm:80" }), true);
  assert.equal(check({ host: "vm:3333", origin: "http://vm:3333" }), true);
  assert.equal(check({ host: "vm:3333", origin: "http://vm" }), false);
  assert.equal(check({ host: "vm", origin: "http://vm:3333" }), false);
  // not origins a browser would send for one of our pages
  assert.equal(check({ host: "localhost", origin: "http://evil.example@localhost" }), false);
  assert.equal(check({ host: "localhost", origin: "http://user:pw@localhost" }), false);
  assert.equal(check({ host: "localhost", origin: "file://localhost" }), false);
  assert.equal(check({ host: "localhost", origin: "ftp://localhost" }), false);
  assert.equal(check({ host: "localhost", origin: "localhost" }), false);
});

test("refusals are logged, the same one at most once a minute", async () => {
  const lines: string[] = [];
  let clock = 1_000_000;
  const guard = createGuard(["localhost"], { log: (line) => lines.push(line), now: () => clock });
  const app = createApp(loadConfig({}), guard);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as AddressInfo).port;
  const call = (headers: Record<string, string>) =>
    new Promise<number>((resolve, reject) => {
      http.request({ host: "127.0.0.1", port, path: "/api/health", headers }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      }).on("error", reject).end();
    });
  try {
    const phone = { host: "box.tail1234.ts.net", "x-tdz": "1" };
    for (let i = 0; i < 5; i++) assert.equal(await call(phone), 403);
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /refused: host "box\.tail1234\.ts\.net" is not in the allowed list.*host "box\.tail1234\.ts\.net", origin -/);
    // a different reason or origin is a different line
    await call({ host: `localhost:${port}`, "x-tdz": "1", origin: "https://evil.example" });
    await call({ host: `localhost:${port}`, "x-tdz": "1", origin: "https://evil.example" });
    await call({ host: `localhost:${port}` });
    assert.equal(lines.length, 3);
    assert.match(lines[1]!, /origin "https:\/\/evil\.example"/);
    assert.match(lines[2]!, /X-TDZ/);
    // allowed requests leave no line
    assert.equal(await call({ host: `localhost:${port}`, "x-tdz": "1" }), 200);
    assert.equal(lines.length, 3);
    // a minute later the same refusal is worth a line again
    clock += 61_000;
    await call(phone);
    assert.equal(lines.length, 4);
    // header text cannot forge log lines
    guard.refused({ headers: { host: "a", origin: "x\u001b[31m" + "y".repeat(500) } } as unknown as http.IncomingMessage, { ok: false, status: 403, reason: "test" });
    assert.equal(/[\u0000-\u001f]/.test(lines[4]!), false);
    assert.ok(lines[4]!.length < 300);
  } finally {
    server.close();
  }
});

test("DNS rebinding: an unknown Host is refused everywhere", async () => {
  await withServer(async (request) => {
    assert.equal((await request("/api/health", { host: "evil.example:3333", "x-tdz": "1" })).status, 403);
    assert.equal((await request("/", { host: "evil.example:3333" })).status, 403);
  });
});

test("another site's script is refused", async () => {
  await withServer(async (request, port) => {
    const host = `localhost:${port}`;
    // wrong origin
    assert.equal((await request("/api/health", { host, origin: "https://evil.example", "x-tdz": "1" })).status, 403);
    // another port on the same machine is another origin
    assert.equal((await request("/api/health", { host, origin: "http://localhost:9999", "x-tdz": "1" })).status, 403);
    // sandboxed page
    assert.equal((await request("/api/health", { host, origin: "null", "x-tdz": "1" })).status, 403);
    // browser says cross-site / same-site
    assert.equal((await request("/api/health", { host, "sec-fetch-site": "cross-site", "x-tdz": "1" })).status, 403);
    assert.equal((await request("/api/health", { host, "sec-fetch-site": "same-site", "x-tdz": "1" })).status, 403);
    // plain form / img / script request: no custom header
    assert.equal((await request("/api/health", { host })).status, 403);
    assert.equal((await request("/api/health", { host, origin: `http://${host}` }, "POST")).status, 403);
  });
});

test("WebSocket upgrades need a matching Origin", () => {
  const guard = createGuard(["localhost"]);
  const req = (headers: Record<string, string>) => ({ headers }) as unknown as http.IncomingMessage;
  assert.equal(guard.checkUpgrade(req({ host: "localhost:3333", origin: "http://localhost:3333" })).ok, true);
  assert.equal(guard.checkUpgrade(req({ host: "localhost:3333" })).ok, false);
  assert.equal(guard.checkUpgrade(req({ host: "localhost:3333", origin: "https://evil.example" })).ok, false);
  assert.equal(guard.checkUpgrade(req({ host: "evil.example", origin: "http://evil.example" })).ok, false);
});

test("unknown API paths are 404 JSON; other paths serve the app or a build hint", async () => {
  await withServer(async (request) => {
    const api = await request("/api/nope", { "x-tdz": "1" });
    assert.equal(api.status, 404);
    const page = await request("/sessions");
    assert.ok(page.status === 200 || page.status === 503);
    assert.match(String(page.headers["content-type"]), /text\/html/);
  });
});

test("names learned after start-up are allowed from then on", () => {
  const guard = createGuard(["localhost"]);
  const req = { headers: { host: "box.tail1234.ts.net", origin: "https://box.tail1234.ts.net" } } as unknown as http.IncomingMessage;
  assert.equal(guard.checkHost(req).ok, false);
  assert.equal(guard.checkUpgrade(req).ok, false);
  guard.allow(["Box.Tail1234.ts.net.", "  ", "100.64.0.7"]);
  assert.equal(guard.checkHost(req).ok, true);
  assert.equal(guard.checkUpgrade(req).ok, true);
  assert.deepEqual([...guard.allowed].sort(), ["100.64.0.7", "box.tail1234.ts.net", "localhost"]);
  // still nothing else
  assert.equal(guard.checkHost({ headers: { host: "evil.example" } } as unknown as http.IncomingMessage).ok, false);
});
