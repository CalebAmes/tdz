// Web Push against a stand-in for the push service: a local http server that records what arrives.
// What the real services (Apple, Google, Mozilla) require is checked as far as it can be offline:
// the VAPID signature verifies with our public key, and the body decrypts with the device's keys.
// The stand-in is on this machine and speaks plain http, so these servers run with "pushAllowPrivate";
// what is refused without it has tests of its own.
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import type { ECDH } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { openDatabase } from "../src/db/database.ts";
import { ApiFailure } from "../src/errors.ts";
import { hostProblem, isPublicAddress, PRIVATE_ADDRESS, publicLookup, resolveKind } from "../src/push/address.ts";
import { createPush } from "../src/push/index.ts";
import { deviceLabel } from "../src/push/subscriptions.ts";
import { setTimeout as delay } from "node:timers/promises";

/** Polls until `probe` is true. (Not the helpers' one: this file needs nothing of the server but the push module.) */
async function until(probe: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!probe()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await delay(20);
  }
}

type Arrived = { path: string; headers: IncomingHttpHeaders; body: Buffer };

/** What the stand-in says in every refusal: it must never reach the person or the log. */
const ITS_WORDS = "INTERNAL-SECRET-RESPONSE admin_password=hunter2";
const FLOOD_BYTES = 64 * 1024 * 1024;

/** The push service. `answers`: per path, the status to answer with (201 by default), "never", or "flood" (500 with a huge body). */
async function pushService(t: TestContext) {
  const arrived: Arrived[] = [];
  const answers = new Map<string, number | "never" | "flood">();
  /** How much of a "flood" answer the client let us send before it hung up. */
  const flooded = { bytes: 0, closed: false };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      arrived.push({ path: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks) });
      const answer = answers.get(req.url ?? "") ?? 201;
      if (answer === "never") return;
      if (answer !== "flood") return void res.writeHead(answer, { "content-type": "text/plain" }).end(answer >= 400 ? ITS_WORDS : "");
      res.writeHead(500, { "content-type": "text/plain" });
      const block = Buffer.alloc(64 * 1024, "x");
      const pour = () => {
        while (flooded.bytes < FLOOD_BYTES && !res.destroyed) {
          flooded.bytes += block.length;
          if (!res.write(block)) return void res.once("drain", pour);
        }
        res.end();
      };
      res.on("close", () => (flooded.closed = true));
      pour();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, arrived, answers, flooded };
}

/** An address on this machine where nothing listens. */
async function closedPort(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

/** A browser's side of a subscription: its key pair and secret, and the JSON it would hand to the server. */
function device(endpoint: string) {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return { ecdh, auth, json: { endpoint, expirationTime: null, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") } } };
}

/** RFC 8291: what the browser does with an "aes128gcm" push message. */
function decrypt(body: Buffer, ecdh: ECDH, auth: Buffer): string {
  const salt = body.subarray(0, 16);
  const keyLength = body.readUInt8(20);
  const serverKey = body.subarray(21, 21 + keyLength);
  const sealed = body.subarray(21 + keyLength);
  const hkdf = (salt_: Buffer, ikm: Buffer, info: Buffer, length: number) => Buffer.from(hkdfSync("sha256", ikm, salt_, info, length));
  const ikm = hkdf(auth, ecdh.computeSecret(serverKey), Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), serverKey]), 32);
  const key = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const decipher = createDecipheriv("aes-128-gcm", key, nonce);
  decipher.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
  return plain.subarray(0, plain.lastIndexOf(2)).toString("utf8"); // the record ends with 0x02 and padding
}

/** Checks the VAPID header's signature with the server's public key and returns the token's claims. */
function vapidClaims(authorization: string | undefined, publicKey: string): { aud: string; exp: number; sub: string } {
  const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(authorization ?? "");
  assert.ok(match, `a VAPID Authorization header, got ${authorization}`);
  const [, head, claims, signature, key] = match as unknown as [string, string, string, string, string];
  assert.equal(key, publicKey);
  const point = Buffer.from(key, "base64url");
  const jwk = { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") };
  const genuine = verify("sha256", Buffer.from(`${head}.${claims}`), { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
  assert.ok(genuine, "signed with the private half of the advertised key");
  assert.deepEqual(JSON.parse(Buffer.from(head, "base64url").toString()), { typ: "JWT", alg: "ES256" });
  return JSON.parse(Buffer.from(claims, "base64url").toString());
}

function setup(t: TestContext, options: { allowPrivate?: boolean; sendTimeoutMs?: number } = {}) {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const log: string[] = [];
  const push = createPush({ db, contact: "mailto:me@example.com", allowPrivate: options.allowPrivate ?? true, sendTimeoutMs: options.sendTimeoutMs ?? 2000, log: (line) => log.push(line) });
  return { db, push, log };
}

const NOTICE = { title: "claude · neon needs you", body: "Claude needs your permission to use Bash", tag: "tdz-abc", url: "/sessions/abc", sessionId: "abc" };
const failsWith = (status: number) => (err: unknown) => err instanceof ApiFailure && err.status === status;

test("the key pair is made once and kept; only the public half is handed out", (t) => {
  const { db, push } = setup(t);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM push_keys").get() as { n: number }).n, 0, "not before anyone asks");
  const info = push.info();
  assert.equal(Buffer.from(info.publicKey, "base64url").length, 65, "an uncompressed P-256 point, as PushManager.subscribe wants it");
  assert.deepEqual(info.devices, []);
  const again = createPush({ db, contact: "mailto:me@example.com" });
  assert.equal(again.info().publicKey, info.publicKey, "a restarted server is still the same sender");
  const row = db.prepare("SELECT * FROM push_keys").get() as { private_key: string };
  assert.ok(!JSON.stringify(info).includes(row.private_key));
});

test("subscribing: checked, labelled, and the same browser twice is one device", async (t) => {
  const { push } = setup(t, { allowPrivate: false });
  const phone = device("https://web.push.apple.com/QGx-example");
  const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
  const first = await push.subscribe({ subscription: phone.json }, iphone);
  assert.deepEqual({ ...first, id: "", createdAt: "" }, { id: "", label: "iPhone · Safari", createdAt: "", lastOkAt: null, lastError: null });
  const renewed = await push.subscribe({ subscription: { ...phone.json, keys: device("x").json.keys }, label: "  my phone\u202e " }, iphone);
  assert.deepEqual([renewed.id, renewed.label], [first.id, "my phone"]);
  assert.equal(push.info().devices.length, 1);
  const laptop = await push.subscribe({ subscription: device("https://fcm.googleapis.com/fcm/send/abc").json }, undefined);
  assert.equal(laptop.label, "a browser");
  assert.deepEqual(push.info().devices.map((d) => d.id), [first.id, laptop.id]);

  const bad = (body: unknown) => assert.rejects(push.subscribe(body, undefined), failsWith(400), JSON.stringify(body));
  await bad(null);
  await bad({});
  await bad({ subscription: "https://x.example" });
  await bad({ subscription: { ...phone.json, endpoint: "http://push.example/plain" } });
  await bad({ subscription: { ...phone.json, endpoint: "https://user:pw@push.example/x" } });
  await bad({ subscription: { ...phone.json, endpoint: "file:///etc/passwd" } });
  await bad({ subscription: { ...phone.json, endpoint: "not a url" } });
  await bad({ subscription: { endpoint: phone.json.endpoint } });
  await bad({ subscription: { ...phone.json, keys: { ...phone.json.keys, p256dh: "AAAA" } } });
  await bad({ subscription: { ...phone.json, keys: { ...phone.json.keys, auth: "!!!" } } });
  await bad({ subscription: device("https://x.example/1").json, label: 7 });

  push.remove(laptop.id);
  assert.throws(() => push.remove(laptop.id), failsWith(404));
  assert.deepEqual(push.info().devices.map((d) => d.id), [first.id]);
});

test("only a public push service is accepted: no addresses, no names of this machine or network", async (t) => {
  const { push } = setup(t, { allowPrivate: false });
  for (const endpoint of [
    "https://127.0.0.1:3551/x", "https://[::1]/x", "https://169.254.169.254/latest/meta-data", "https://0x7f.1/x", "https://2130706433/x", "https://10.0.0.7/x",
    "https://192.168.1.1/admin", "https://100.101.102.103/x", "https://8.8.8.8/x", "https://localhost/x", "https://LOCALHOST./x", "https://printer.local/x", "https://nas/x", "https://db.internal/x",
  ]) {
    await assert.rejects(push.subscribe({ subscription: device(endpoint).json }, undefined), (err: unknown) => failsWith(400)(err) && /not (the name of )?a push service|address/.test((err as ApiFailure).reason ?? ""), endpoint);
  }
  assert.deepEqual(push.info().devices, []);
  // and with the config switch, a relay of one's own is fine
  const relaxed = setup(t, { allowPrivate: true });
  assert.equal((await relaxed.push.subscribe({ subscription: device("http://192.168.1.20:8080/push").json }, undefined)).lastError, null);
});

test("addresses: what counts as out on the internet", async () => {
  for (const address of ["127.0.0.1", "127.8.8.8", "0.0.0.0", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.0.10", "169.254.169.254", "100.64.0.1", "100.127.255.255", "198.18.0.1", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:1", "64:ff9b::7f00:1", "not an address"]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  for (const address of ["17.57.144.1", "142.250.74.10", "172.15.0.1", "172.32.0.1", "100.63.0.1", "100.128.0.1", "2a00:1450:4001::5f", "2620:149:a44::1", "::ffff:17.57.144.1"]) {
    assert.equal(isPublicAddress(address), true, address);
  }
  assert.equal(hostProblem("web.push.apple.com"), null);
  assert.equal(hostProblem("updates.push.services.mozilla.com."), null);
  for (const name of ["localhost", "foo.localhost", "mac.local", "nas", "127.0.0.1", "[::1]", "db.internal"]) assert.notEqual(hostProblem(name), null, name);

  // the lookup used for the connection itself: a name that leads into this machine fails, whatever it is called
  const looked = await new Promise<{ code?: string } | null>((resolve) => publicLookup("localhost", { all: true }, (err) => resolve(err)));
  assert.equal(looked?.code, PRIVATE_ADDRESS);
  assert.equal(await resolveKind("localhost"), "private");
  assert.equal(await resolveKind("no-such-host.invalid"), "unknown", "offline, or no such name: not known");
});

test("device names from the browser's User-Agent", () => {
  assert.equal(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15"), "Mac · Safari");
  assert.equal(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"), "Mac · Chrome");
  assert.equal(deviceLabel("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0"), "Linux · Firefox");
  assert.equal(deviceLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1"), "iPhone · Chrome");
  assert.equal(deviceLabel("curl/8.0"), "a browser");
});

test("a message arrives signed and encrypted for that device, and is recorded as delivered", async (t) => {
  const service = await pushService(t);
  const { push } = setup(t);
  const phone = device(`${service.origin}/push/phone`);
  const laptop = device(`${service.origin}/push/laptop`);
  await push.subscribe({ subscription: phone.json, label: "phone" }, undefined);
  await push.subscribe({ subscription: laptop.json, label: "laptop" }, undefined);

  push.send(NOTICE, { urgency: "high", topic: "abc" });
  await until(() => service.arrived.length === 2, "both messages");
  for (const [path, owner] of [["/push/phone", phone], ["/push/laptop", laptop]] as const) {
    const message = service.arrived.find((m) => m.path === path)!;
    assert.deepEqual(
      [message.headers["content-encoding"], message.headers["content-type"], message.headers.ttl, message.headers.urgency, message.headers.topic],
      ["aes128gcm", "application/octet-stream", "600", "high", "abc"],
    );
    const claims = vapidClaims(message.headers.authorization, push.info().publicKey);
    assert.deepEqual([claims.aud, claims.sub], [service.origin, "mailto:me@example.com"]);
    assert.ok(claims.exp > Date.now() / 1000 && claims.exp <= Date.now() / 1000 + 24 * 3600, "expires within a day");
    assert.ok(!message.body.includes("needs you"), "nothing readable on the wire");
    assert.deepEqual(JSON.parse(decrypt(message.body, owner.ecdh, owner.auth)), NOTICE);
  }
  assert.throws(() => decrypt(service.arrived[0]!.body, device("x").ecdh, phone.auth), "another device cannot read it");
  await until(() => push.info().devices.every((d) => d.lastOkAt !== null), "deliveries recorded");
  assert.deepEqual(push.info().devices.map((d) => d.lastError), [null, null]);
});

test("a subscription the push service no longer knows is removed; other failures are recorded in our own words", async (t) => {
  const service = await pushService(t);
  const { push, log } = setup(t, { sendTimeoutMs: 1000 });
  const names = ["gone", "missing", "refused", "broken", "limited", "silent", "fine"] as const;
  const ids: Record<string, string> = {};
  for (const name of names) ids[name] = (await push.subscribe({ subscription: device(`${service.origin}/${name}`).json, label: name }, undefined)).id;
  const unreachable = await push.subscribe({ subscription: device(`${await closedPort()}/nobody`).json, label: "unreachable" }, undefined);
  service.answers.set("/gone", 410).set("/missing", 404).set("/refused", 403).set("/broken", 503).set("/limited", 429).set("/silent", "never");

  assert.doesNotThrow(() => push.send(NOTICE, { urgency: "normal" }));
  await until(() => push.info().devices.length === 6 && push.info().devices.every((d) => d.lastOkAt !== null || d.lastError !== null), "every delivery settled", 5000);
  const devices = new Map(push.info().devices.map((d) => [d.label, d]));
  assert.deepEqual([...devices.keys()].sort(), ["broken", "fine", "limited", "refused", "silent", "unreachable"], "410 and 404 mean the subscription is dead");
  assert.match(devices.get("refused")!.lastError!, /^the push service refused this server's message \(403\); if it keeps happening, set "pushContact"/);
  assert.equal(devices.get("broken")!.lastError, "the push service has a problem of its own (503)");
  assert.equal(devices.get("limited")!.lastError, "the push service is slowing this server down (429); it will work again later");
  assert.equal(devices.get("silent")!.lastError, "the push service did not answer within 1 s");
  assert.equal(devices.get("unreachable")!.lastError, "could not reach the push service");
  assert.deepEqual([devices.get("fine")!.lastError, devices.get("fine")!.lastOkAt !== null], [null, true]);
  assert.ok(log.some((line) => line.includes("removed")) && log.some((line) => line.includes("403")));
  // What the other side said is nobody's business: not on the device, not in the log.
  assert.ok(!JSON.stringify([push.info(), log]).includes("INTERNAL-SECRET"), "the answer's text goes nowhere");
  assert.ok(service.arrived.find((m) => m.path === "/fine")!.headers.topic === undefined);

  // The next success wipes the error.
  service.answers.delete("/refused");
  await push.test({ id: ids.refused });
  const healed = push.info().devices.find((d) => d.id === ids.refused)!;
  assert.deepEqual([healed.lastError, healed.lastOkAt !== null], [null, true]);
  assert.equal(unreachable.lastError, null);
});

test("an answer is never read: a huge one costs nothing, and a stalled one cannot hold the others up", async (t) => {
  const service = await pushService(t);
  const { push } = setup(t, { sendTimeoutMs: 1500 });
  for (const name of ["flood", "silent", "fine"]) await push.subscribe({ subscription: device(`${service.origin}/${name}`).json, label: name }, undefined);
  service.answers.set("/flood", "flood").set("/silent", "never");
  const before = process.memoryUsage().rss;
  const started = Date.now();
  await push.test({});
  const took = Date.now() - started;
  assert.ok(took >= 1400 && took < 4000, `all three settled when the time limit ended the silent one (${took} ms)`);
  const devices = new Map(push.info().devices.map((d) => [d.label, d.lastError]));
  assert.deepEqual([devices.get("flood"), devices.get("silent"), devices.get("fine")], ["the push service has a problem of its own (500)", "the push service did not answer within 2 s", null]);
  await until(() => service.flooded.closed, "the flooding answer to be cut off");
  assert.ok(service.flooded.bytes < FLOOD_BYTES / 4, `hung up on after ${service.flooded.bytes} of ${FLOOD_BYTES} bytes`);
  assert.ok(process.memoryUsage().rss - before < 48 * 1024 * 1024, "and none of it was kept");
});

test("sending checks the address again: a stored endpoint that leads into this machine gets nothing", async (t) => {
  const service = await pushService(t);
  const { db, push } = setup(t, { allowPrivate: false });
  const port = new URL(service.origin).port;
  const add = db.prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?, '2026-01-01')");
  // rows from before the rule, or edited by hand: a name that resolves to this machine, an address, plain http
  for (const [id, endpoint] of [["byname", `https://localhost:${port}/a`], ["byaddress", `https://127.0.0.1:${port}/b`], ["plain", `${service.origin}/c`]] as const) {
    const { keys } = device(endpoint).json;
    add.run(id, endpoint, keys.p256dh, keys.auth, id);
  }
  await push.test({});
  assert.deepEqual(push.info().devices.map((d) => d.lastError), Array(3).fill("the device's push address does not lead to a public push service"));
  assert.deepEqual(service.arrived, [], "nothing was sent there");
});

test("the test message: to one device or to all, answered once the push service has", async (t) => {
  const service = await pushService(t);
  const { push } = setup(t);
  await assert.rejects(push.test({}), failsWith(409), "nobody to send to");
  const one = device(`${service.origin}/one`);
  const two = device(`${service.origin}/two`);
  const first = await push.subscribe({ subscription: one.json }, undefined);
  await push.subscribe({ subscription: two.json }, undefined);
  await push.test({ id: first.id });
  assert.deepEqual(service.arrived.map((m) => m.path), ["/one"]);
  assert.deepEqual(JSON.parse(decrypt(service.arrived[0]!.body, one.ecdh, one.auth)), { title: "TDZ", body: "Test — notifications reach this device.", tag: "tdz-test", url: "/system", sessionId: "" });
  assert.ok(push.info().devices.find((d) => d.id === first.id)!.lastOkAt, "already recorded when test() resolves");
  await push.test(undefined);
  assert.deepEqual(service.arrived.map((m) => m.path).sort(), ["/one", "/one", "/two"]);
  await assert.rejects(push.test({ id: "nobody" }), failsWith(404));
  await assert.rejects(push.test({ id: 7 }), failsWith(400));
});

test("sending with nobody subscribed does nothing — and makes no keys", (t) => {
  const { db, push } = setup(t);
  push.send(NOTICE, { urgency: "high" });
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM push_keys").get() as { n: number }).n, 0);
});
