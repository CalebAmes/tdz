// Knowledge bases over the API: sources, listings, documents edited in place, search that follows the disk, and raw files served sandboxed.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { KbEntry, KbHit, KbSource } from "../../shared/api.ts";
import { openDatabase } from "../src/db/database.ts";
import { KB_RAW_CSP } from "../src/kb/raw.ts";
import { repoRoot } from "../src/config.ts";
import { buildExampleHome, cpuMs, createFakeHosts, startTestServer } from "./helpers.ts";
import type { TestServer } from "./helpers.ts";

let server: TestServer;
let home: string;
let root: string;
let library: string; // a folder registered on its own
let rootKb: KbSource;
let neonKb: KbSource;
let umask: number;

const q = encodeURIComponent;
const file = (path: string, content: string | Buffer = "x\n") => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};
const sources = async (): Promise<KbSource[]> => (await server.api("GET", "/kb/sources")).body;
const entries = async (id: string): Promise<KbEntry[]> => (await server.api("GET", `/kb/${id}/entries`)).body;
const search = async (text: string, source?: string): Promise<KbHit[]> => (await server.api("GET", `/kb/search?q=${q(text)}${source ? "&source=" + source : ""}`)).body;
const doc = (id: string, path: string) => server.api("GET", `/kb/${id}/doc?path=${q(path)}`);
const save = (id: string, path: unknown, content: unknown, expectedMtimeMs?: number) => server.api("PUT", `/kb/${id}/doc`, { path, content, expectedMtimeMs });
/** Where the trash put a path: the newest trash folder that holds it (two deletions may or may not fall into the same second). */
const trashed = (path: string) => {
  const trash = join(server.dataDir, "trash");
  const stamp = readdirSync(trash).sort().reverse().find((name) => lstatSync(join(trash, name, path), { throwIfNoEntry: false }));
  assert.ok(stamp, `${path} is not in the trash`);
  return join(trash, stamp, path);
};
/** The index looks at a folder again two seconds after it last did: wait that out after changing files behind the server's back. */
const untilSeen = () => delay(2100);
/** A raw request, with control over the headers a browser would send. */
const raw = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: server.port, path, method, headers: { host: `127.0.0.1:${server.port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk)).on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject).end();
  });

before(async () => {
  server = await startTestServer({ host: createFakeHosts().api });
  home = server.home;
  root = buildExampleHome(home);
  library = join(home, "library");
  file(join(library, "shelf", "book.md"), "# A book\n\nAbout lanterns and rain.\n");
  file(join(home, ".ssh", "id_rsa"), "PRIVATE KEY\n");
  assert.equal((await server.api("POST", "/agent-roots", { path: root })).status, 201);
  umask = process.umask(0o077); // as the server runs
});
after(async () => {
  await server.destroy();
  process.umask(umask);
});

test("sources: the knowledge bases of the root and of agents are found; folders are registered on their own; ids survive a restart", async () => {
  const found = await sources();
  assert.deepEqual(found.map((s) => [s.display, s.label, s.scope, s.owner, s.ownerName, s.docs]), [
    ["~/agents/kb", "agents", "root", root, "agents", 3], // index.md, howto/deploy.md, report.html — the picture is not a document
    ["~/agents/neon/kb", "neon", "agent", join(root, "neon"), "neon", 1],
  ]);
  [rootKb, neonKb] = found as [KbSource, KbSource];
  assert.match(rootKb.id, /^[0-9a-f]{16}$/);
  assert.notEqual(rootKb.id, neonKb.id);
  assert.equal(rootKb.updatedMs, Math.max(...["index.md", "howto/deploy.md", "report.html"].map((name) => statSync(join(root, "kb", name)).mtimeMs)));

  const added = await server.api("POST", "/kb/sources", { path: "~/library", label: " The library " });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  assert.deepEqual({ ...added.body, id: "", updatedMs: 0 }, { id: "", dir: library, display: "~/library", label: "The library", scope: "standalone", owner: null, ownerName: null, docs: 1, updatedMs: 0 });
  assert.equal((await sources()).length, 3);

  mkdirSync(join(home, ".ssh", "keys"), { recursive: true });
  symlinkSync("/etc", join(home, "etc-link"));
  const refusals: [number, unknown, RegExp][] = [
    [409, { path: library }, /already registered/],
    [409, { path: join(root, "kb") }, /already the knowledge base of agents/],
    [400, { path: join(home, "nope") }, /does not exist/],
    [400, { path: join(library, "shelf", "book.md") }, /not a folder/],
    [400, { path: "~" }, /home directory itself/],
    [400, { path: "/" }, /whole disk/],
    [400, { path: join(home, ".ssh") }, /hidden/],
    [400, { path: join(home, ".ssh", "keys") }, /keys and credentials/],
    [400, { path: server.dataDir }, /data folder/],
    [400, { path: "/etc" }, /outside the home directory/],
    [400, { path: "/var/log" }, /outside the home directory/],
    [400, { path: join(home, "etc-link") }, /outside the home directory/],
    [400, { path: repoRoot }, /TDZ's own folder/],
    [400, { path: join(repoRoot, "docs") }, /inside TDZ's own folder/],
    [400, { path: library, label: 7 }, /label/],
    [400, {}, /folder is required/],
  ];
  for (const [status, body, reason] of refusals) {
    const res = await server.api("POST", "/kb/sources", body);
    assert.equal(res.status, status, JSON.stringify(body));
    assert.match(res.body.reason, reason);
  }

  rmSync(join(home, "etc-link"));
  // a second server on the same data: the same ids
  const again = await startTestServer({ host: createFakeHosts().api, dataDir: server.dataDir, home });
  try {
    const ids = (await again.api("GET", "/kb/sources")).body.map((s: KbSource) => [s.dir, s.id]);
    assert.deepEqual(ids, [[rootKb.dir, rootKb.id], [neonKb.dir, neonKb.id], [library, added.body.id]]);
  } finally {
    await again.close();
  }

  // forgetting: registered ones only; the files stay
  assert.equal((await server.api("DELETE", `/kb/sources/${rootKb.id}`)).status, 409);
  assert.equal((await server.api("DELETE", "/kb/sources/0123456789abcdef")).status, 404);
  assert.equal((await server.api("DELETE", "/kb/sources/nonsense")).status, 404);
  assert.equal((await server.api("DELETE", `/kb/sources/${added.body.id}`)).status, 204);
  assert.ok(existsSync(join(library, "shelf", "book.md")));
  assert.equal((await server.api("GET", `/kb/${added.body.id}/entries`)).status, 404, "a forgotten knowledge base is out of reach again");
  assert.equal((await server.api("POST", "/kb/sources", { path: library })).body.label, "library");
});

test("create: an agent folder gets its kb folder (0755); never twice, never outside agent folders", async () => {
  const made = await server.api("POST", "/kb/create", { levelDir: join(root, "ramen") });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual([made.body.dir, made.body.scope, made.body.owner, made.body.label, made.body.docs, made.body.updatedMs], [join(root, "ramen", "kb"), "agent", join(root, "ramen"), "ramen", 0, 0]);
  assert.equal(statSync(join(root, "ramen", "kb")).mode & 0o777, 0o755);
  assert.ok((await sources()).some((s) => s.id === made.body.id));
  assert.equal((await server.api("GET", "/agents")).body.agents.find((a: { relPath: string }) => a.relPath === "ramen").hasKb, true);
  assert.equal((await server.api("POST", "/kb/create", { levelDir: join(root, "ramen") })).status, 409);
  assert.equal((await server.api("POST", "/kb/create", { levelDir: root })).status, 409);
  assert.equal((await server.api("POST", "/kb/create", { levelDir: home })).status, 400);
  assert.equal((await server.api("POST", "/kb/create", { levelDir: "/etc" })).status, 400);
  assert.equal((await server.api("POST", "/kb/create", { levelDir: join(root, "gone") })).status, 404);
  assert.equal((await server.api("POST", "/kb/create", {})).status, 400);
  // a folder that is not an agent can have one too, and it is listed
  const scratch = await server.api("POST", "/kb/create", { levelDir: join(root, "scratch") });
  assert.deepEqual([scratch.status, scratch.body.ownerName], [201, "scratch"]);
  assert.ok((await sources()).some((s) => s.id === scratch.body.id));
  // a file in the way
  writeFileSync(join(root, "team", "kb"), "not a folder");
  assert.equal((await server.api("POST", "/kb/create", { levelDir: join(root, "team") })).status, 409);
  rmSync(join(root, "team", "kb"));
  rmSync(join(root, "ramen", "kb"), { recursive: true });
  rmSync(join(root, "scratch", "kb"), { recursive: true });
});

test("a knowledge base deeper than the agent scan is reachable through the cascade that showed it", async () => {
  const deep = join(root, "a", "b", "c", "d", "e", "f");
  file(join(deep, "AGENTS.md"));
  file(join(deep, "kb", "deep.md"), "# Deep down\n");
  assert.equal((await sources()).some((s) => s.dir === join(deep, "kb")), false, "beyond the scan depth: not in the list");
  const detail = (await server.api("GET", `/agents/detail?path=${q(deep)}`)).body;
  const ref = detail.levels[0].kb;
  assert.deepEqual([ref.dir, ref.docs], [join(deep, "kb"), 1]);
  assert.deepEqual((await entries(ref.id)).map((e) => e.title), ["Deep down"]);
  assert.equal((await doc(ref.id, "deep.md")).status, 200);
  rmSync(join(root, "a"), { recursive: true });
  assert.equal((await server.api("GET", `/kb/${ref.id}/entries`)).status, 404);
});

test("entries: every file with its kind, title and tags; hidden things and node_modules left out", async () => {
  file(join(root, "kb", ".obsidian", "config.json"), "{}");
  file(join(root, "kb", ".draft.md"), "# hidden\n");
  file(join(root, "kb", "node_modules", "pkg", "readme.md"), "# pkg\n");
  file(join(root, "kb", "data.csv"), "a,b\n");
  await untilSeen();
  assert.deepEqual((await entries(rootKb.id)).map((e) => [e.path, e.kind, e.title, e.tags]), [
    ["data.csv", "text", "data", []], // data next to the notes: listed and readable as text
    ["howto/deploy.md", "markdown", "How to deploy", []],
    ["img/diagram.png", "image", "diagram.png", []],
    ["index.md", "markdown", "The index", ["start", "map"]],
    ["report.html", "html", "Quarterly report", []],
  ]);
  const index = (await entries(rootKb.id)).find((e) => e.path === "index.md")!;
  const stat = statSync(join(root, "kb", "index.md"));
  assert.deepEqual([index.size, index.mtimeMs], [stat.size, stat.mtimeMs]);
  assert.equal((await server.api("GET", "/kb/0123456789abcdef/entries")).status, 404);
  for (const name of [".obsidian", ".draft.md", "node_modules", "data.csv"]) rmSync(join(root, "kb", name), { recursive: true });
});

test("documents: read, save (also through a link, keeping the file's mode), create in new folders, conflict", async () => {
  const read = await doc(rootKb.id, "howto/deploy.md");
  assert.equal(read.status, 200);
  assert.deepEqual([read.body.entry.path, read.body.entry.title, read.body.content], ["howto/deploy.md", "How to deploy", "# How to deploy\n\nPush the red button. Then wait for the ramen to cool.\n"]);

  // save, with the version seen
  chmodSync(join(root, "kb", "howto", "deploy.md"), 0o664);
  const saved = await save(rootKb.id, "howto/deploy.md", "---\ntitle: Deploying\ntags: [ops]\n---\n\nPush the red button twice.\n", read.body.entry.mtimeMs);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual([saved.body.title, saved.body.tags, saved.body.kind, saved.body.size], ["Deploying", ["ops"], "markdown", 65]);
  assert.equal(statSync(join(root, "kb", "howto", "deploy.md")).mode & 0o777, 0o664);
  assert.deepEqual((await entries(rootKb.id)).find((e) => e.path === "howto/deploy.md"), saved.body, "the listing shows TDZ's own save at once");
  // someone else changed it meanwhile
  const stale = await save(rootKb.id, "howto/deploy.md", "mine", read.body.entry.mtimeMs);
  assert.equal(stale.status, 409);
  assert.match(stale.body.reason, /changed by someone else/);

  // create, in folders that do not exist yet
  const created = await save(rootKb.id, "guides/new/first.md", "# First\n", 0);
  assert.equal(created.status, 200);
  assert.deepEqual([statSync(join(root, "kb", "guides")).mode & 0o777, statSync(join(root, "kb", "guides", "new")).mode & 0o777, statSync(join(root, "kb", "guides", "new", "first.md")).mode & 0o777], [0o755, 0o755, 0o644]);
  assert.equal((await save(rootKb.id, "guides/new/first.md", "again", 0)).status, 409);
  assert.equal((await save(rootKb.id, "page.html", "<title>A page</title>")).body.title, "A page");
  assert.equal((await save(rootKb.id, "log.txt", "plain")).body.kind, "text");

  // through a link inside the knowledge base: the real file changes, the link stays
  symlinkSync("howto/deploy.md", join(root, "kb", "shortcut.md"));
  assert.equal((await save(rootKb.id, "shortcut.md", "# Via the link\n")).status, 200);
  assert.ok(lstatSync(join(root, "kb", "shortcut.md")).isSymbolicLink());
  assert.equal(readFileSync(join(root, "kb", "howto", "deploy.md"), "utf8"), "# Via the link\n");

  // data files (.json .yaml .yml .toml .csv .log) are read as text, and never written
  file(join(root, "kb", "data", "prices.json"), '{"ramen": 900}\n');
  file(join(root, "kb", "data", "run.log"), "12:00 started\n");
  const json = await doc(rootKb.id, "data/prices.json");
  assert.deepEqual([json.status, json.body.entry.kind, json.body.entry.title, json.body.content], [200, "text", "prices", '{"ramen": 900}\n']);
  assert.equal((await doc(rootKb.id, "data/run.log")).body.content, "12:00 started\n");
  for (const name of ["data/prices.json", "data/run.log", "data/new.yaml", "data/new.toml", "data/new.csv", "data/new.yml"]) {
    const refused = await save(rootKb.id, name, "changed");
    assert.deepEqual([refused.status, /only \.md, \.html and \.txt documents are written/.test(refused.body.reason)], [400, true], name);
  }
  assert.equal(readFileSync(join(root, "kb", "data", "prices.json"), "utf8"), '{"ramen": 900}\n');
  assert.equal((await raw(`/kb/${rootKb.id}/data/run.log`)).headers["content-type"], "text/plain; charset=utf-8");
  assert.equal((await raw(`/kb/${rootKb.id}/data/prices.json`)).headers["content-type"], "application/json; charset=utf-8");
  rmSync(join(root, "kb", "data"), { recursive: true });

  // only documents, only text, only inside
  for (const [path, content] of [["img/new.png", "x"], ["script.js", "x"], ["noext", "x"], ["a.md", "a\0b"], ["a.md", 5], ["", "x"], [7, "x"]] as const) {
    assert.equal((await save(rootKb.id, path, content)).status, 400, String(path));
  }
  assert.equal((await save(rootKb.id, "big.md", "x".repeat(1024 * 1024 + 1))).status, 413);
  assert.equal((await doc(rootKb.id, "img/diagram.png")).status, 400);
  assert.equal((await doc(rootKb.id, "nope.md")).status, 404);
  assert.equal((await doc(rootKb.id, "howto")).status, 400);
  assert.equal((await server.api("GET", `/kb/${rootKb.id}/doc`)).status, 400);
  assert.equal((await save("0123456789abcdef", "a.md", "x")).status, 404);
  for (const name of ["guides", "page.html", "log.txt", "shortcut.md"]) rmSync(join(root, "kb", name), { recursive: true });
  writeFileSync(join(root, "kb", "howto", "deploy.md"), "# How to deploy\n\nPush the red button. Then wait for the ramen to cool.\n");
});

test("documents: delete goes to the trash; move renames inside the knowledge base and never overwrites", async () => {
  file(join(root, "kb", "old.md"), "# Old\n");
  file(join(root, "kb", "pics", "a.png"), Buffer.from([0x89, 0x50, 0, 1]));
  const moved = await server.api("POST", `/kb/${rootKb.id}/move`, { from: "old.md", to: "archive/2026/older.md" });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.deepEqual([moved.body.path, moved.body.title, moved.body.kind], ["archive/2026/older.md", "Old", "markdown"]);
  assert.equal(existsSync(join(root, "kb", "old.md")), false);
  assert.equal(statSync(join(root, "kb", "archive")).mode & 0o777, 0o755);
  assert.ok((await entries(rootKb.id)).some((e) => e.path === "archive/2026/older.md"));
  const move = (from: unknown, to: unknown) => server.api("POST", `/kb/${rootKb.id}/move`, { from, to });
  assert.equal((await move("archive/2026/older.md", "index.md")).status, 409, "never over an existing file");
  assert.equal(readFileSync(join(root, "kb", "index.md"), "utf8").includes("The index"), true);
  assert.equal((await move("nope.md", "x.md")).status, 404);
  assert.equal((await move("howto", "how-to")).status, 400);
  assert.equal((await move("archive/2026/older.md", "older.png")).status, 400, "a document stays a document");
  assert.equal((await move("archive/2026/older.md", "older.txt")).status, 200);
  assert.equal(existsSync(join(root, "kb", "archive")), false, "the folders the move left empty are gone");
  file(join(root, "kb", "data.json"), "{}\n");
  assert.equal((await move("data.json", "data.md")).status, 400, "a data file does not become a page");
  assert.equal((await move("data.json", "settings/data.yaml")).status, 200);
  assert.equal((await move("older.txt", "older.json")).status, 400, "a note does not become a data file");
  assert.equal((await move("pics/a.png", "pics/a.html")).status, 400, "a picture does not become a page");
  // a folder that is not empty after the move stays, with what is in it — also when that is only a hidden file
  file(join(root, "kb", "pics", ".keep"), "");
  assert.equal((await move("pics/a.png", "img/b.png")).body.kind, "image");
  assert.deepEqual(readdirSync(join(root, "kb", "pics")), [".keep"]);
  for (const [from, to] of [["../AGENTS.md", "x.md"], ["index.md", "../escaped.md"], ["index.md", "/abs.md"], ["index.md", ".hidden.md"], ["index.md", "a//b.md"], [undefined, "x.md"]] as const) {
    assert.equal((await move(from, to)).status, 400, `${from} → ${to}`);
  }
  assert.equal(existsSync(join(root, "escaped.md")), false);

  const del = (path: string) => server.api("DELETE", `/kb/${rootKb.id}/doc?path=${q(path)}`);
  assert.equal((await del("older.txt")).status, 204);
  assert.equal((await del("older.txt")).status, 404);
  assert.equal((await del("img/b.png")).status, 204);
  assert.equal((await del("howto")).status, 400);
  assert.equal((await del("../AGENTS.md")).status, 400);
  assert.equal(readFileSync(trashed(join(root, "kb", "older.txt")), "utf8"), "# Old\n");
  assert.deepEqual([...readFileSync(trashed(join(root, "kb", "img", "b.png")))], [0x89, 0x50, 0, 1]);
  // deleting the last file of nested folders removes them; the knowledge-base folder itself always stays
  assert.equal((await server.api("DELETE", `/kb/${rootKb.id}/doc?path=${q("settings/data.yaml")}`)).status, 204);
  assert.equal(existsSync(join(root, "kb", "settings")), false);
  const lib = (await sources()).find((s) => s.dir === library)!;
  assert.equal((await server.api("DELETE", `/kb/${lib.id}/doc?path=${q("shelf/book.md")}`)).status, 204);
  assert.deepEqual([existsSync(join(library, "shelf")), existsSync(library)], [false, true]);
  file(join(library, "shelf", "book.md"), "# A book\n\nAbout lanterns and rain.\n");
  rmSync(join(root, "kb", "pics"), { recursive: true });
});

test("documents that are too large, unreadable, or not files at all: refused at once, never opened, never a server error", async (t) => {
  const kb = join(root, "kb");
  writeFileSync(join(kb, "huge.md"), "");
  truncateSync(join(kb, "huge.md"), 1500 * 1024 * 1024); // sparse: takes no room, would take seconds to read
  writeFileSync(join(kb, "giant.txt"), "");
  truncateSync(join(kb, "giant.txt"), 3 * 1024 * 1024 * 1024);
  for (const name of ["huge.md", "giant.txt"]) {
    const started = performance.now();
    const res = await doc(rootKb.id, name);
    assert.deepEqual([res.status, res.body.error], [413, "too large"], name);
    assert.ok(performance.now() - started < 1000, "answered from the size alone");
  }
  // moving one is fine (its title is then just its name), and listing and searching go on as before
  const moved = await server.api("POST", `/kb/${rootKb.id}/move`, { from: "huge.md", to: "still-huge.md" });
  assert.deepEqual([moved.status, moved.body.title, moved.body.size], [200, "still-huge.md", 1500 * 1024 * 1024]);
  assert.ok((await entries(rootKb.id)).some((e) => e.path === "giant.txt" && e.title === "giant.txt"));
  assert.deepEqual((await search("ramen", rootKb.id)).map((h) => h.path), ["howto/deploy.md"]);
  rmSync(join(kb, "still-huge.md"));
  rmSync(join(kb, "giant.txt"));

  if (process.getuid?.() !== 0) {
    file(join(kb, "closed.md"), "# Closed\n");
    chmodSync(join(kb, "closed.md"), 0o000);
    const closed = await doc(rootKb.id, "closed.md");
    assert.deepEqual([closed.status, closed.body.reason], [409, "could not read closed.md: permission denied"]);
    chmodSync(join(kb, "closed.md"), 0o444);
    const readOnly = await save(rootKb.id, "closed.md", "changed");
    assert.deepEqual([readOnly.status, readOnly.body.reason], [409, "could not save closed.md: the file is read-only"]);
    assert.equal(readFileSync(join(kb, "closed.md"), "utf8"), "# Closed\n");
    rmSync(join(kb, "closed.md"));
  }

  // a named pipe: opening it would hang the whole server until someone writes to it
  try {
    execFileSync("mkfifo", [join(kb, "pipe.md")]);
  } catch {
    return t.skip("no mkfifo here");
  }
  const move = await server.api("POST", `/kb/${rootKb.id}/move`, { from: "pipe.md", to: "pipe2.md" });
  assert.deepEqual([move.status, move.body.reason], [400, "pipe.md is not a regular file"]);
  assert.ok(statSync(join(kb, "pipe.md")).isFIFO() && !existsSync(join(kb, "pipe2.md")), "not renamed either");
  for (const res of [await doc(rootKb.id, "pipe.md"), await save(rootKb.id, "pipe.md", "text"), await server.api("DELETE", `/kb/${rootKb.id}/doc?path=pipe.md`)]) {
    assert.equal(res.status, 400);
    assert.match(res.body.reason, /not a regular file/);
  }
  assert.equal((await raw(`/kb/${rootKb.id}/pipe.md`)).status, 404);
  assert.equal((await server.api("GET", "/health")).status, 200, "the server is still answering");
  rmSync(join(kb, "pipe.md"));
});

test("a hostile knowledge base: links out, climbing paths and hidden files are refused everywhere", async () => {
  const key = join(home, ".ssh", "id_rsa");
  symlinkSync(key, join(root, "kb", "key.md")); // a document that is a link to a private key
  symlinkSync(home, join(root, "kb", "home")); // a folder that is a link to the home directory
  symlinkSync("../AGENTS.md", join(root, "kb", "instructions.md")); // in scope for the file API — but not part of this knowledge base
  symlinkSync(join(home, "planted.md"), join(root, "kb", "new.md")); // dangling: saving would create a file outside
  await untilSeen();
  assert.deepEqual((await entries(rootKb.id)).map((e) => e.path), ["howto/deploy.md", "img/diagram.png", "index.md", "report.html"], "none of them is listed");
  for (const path of ["key.md", "home/.ssh/id_rsa", "home/library/shelf/book.md", "instructions.md", "../AGENTS.md", "../../.ssh/id_rsa", "howto/../../AGENTS.md", "/etc/passwd", ".git/config", "a/./b.md", "index.md/x.md"]) {
    const read = await doc(rootKb.id, path);
    assert.equal(read.status, 400, path);
    assert.equal(JSON.stringify(read.body).includes("PRIVATE"), false);
    assert.equal((await save(rootKb.id, path, "overwritten")).status, 400, path);
    assert.equal((await raw(`/kb/${rootKb.id}/${path}`)).status, 404, path);
    assert.equal((await raw(`/kb/${rootKb.id}/${path.split("/").map(q).join("/")}`)).status, 404, path);
    assert.equal((await raw(`/kb/${rootKb.id}/${q(path)}`)).status, 404, path + " (with encoded slashes)");
  }
  assert.equal((await save(rootKb.id, "new.md", "planted")).status, 400);
  assert.equal((await save(rootKb.id, "home/planted.md", "planted")).status, 400);
  assert.equal(existsSync(join(home, "planted.md")), false);
  assert.equal(readFileSync(key, "utf8"), "PRIVATE KEY\n");
  assert.equal(readFileSync(join(root, "AGENTS.md"), "utf8"), "# Agents\n\nRoot instructions.\n");
  assert.deepEqual(await search("PRIVATE"), [], "nothing behind a link out is searched");
  // moving onto or through the links is refused; deleting a link removes the link only
  const move = (from: string, to: string) => server.api("POST", `/kb/${rootKb.id}/move`, { from, to });
  assert.equal((await move("index.md", "home/stolen.md")).status, 400);
  assert.equal((await move("home/.zshrc", "zshrc.txt")).status, 400);
  assert.equal((await server.api("DELETE", `/kb/${rootKb.id}/doc?path=${q("home/.ssh/id_rsa")}`)).status, 400);
  assert.equal((await server.api("DELETE", `/kb/${rootKb.id}/doc?path=key.md`)).status, 204);
  assert.equal(readFileSync(key, "utf8"), "PRIVATE KEY\n");
  assert.equal(readlinkSync(trashed(join(root, "kb", "key.md"))), key);
  for (const name of ["home", "instructions.md", "new.md"]) rmSync(join(root, "kb", name));
});

test("search: all words, any case, across sources or in one; HTML as its text; ranked", async () => {
  await untilSeen();
  const ramen = await search("RAMEN button");
  assert.deepEqual(ramen.map((h) => [h.sourceId, h.sourceLabel, h.path, h.title]), [[rootKb.id, "agents", "howto/deploy.md", "How to deploy"]]);
  assert.equal(ramen[0]!.snippet, "How to deploy Push the red button. Then wait for the ramen to cool.");
  assert.deepEqual(ramen[0]!.marks.map(([from, to]) => ramen[0]!.snippet.slice(from, to)), ["button", "ramen"]);
  // the HTML report is found by what it shows, not by its markup or its script
  assert.deepEqual((await search("numbers right")).map((h) => h.path), ["report.html"]);
  assert.deepEqual(await search("fetch"), []);
  assert.deepEqual(await search("doctype"), []);
  // one word in several sources; limited to one
  assert.deepEqual((await search("midnight")).map((h) => [h.sourceLabel, h.path]), [["neon", "notes.md"]]);
  assert.deepEqual((await search("lanterns", neonKb.id)), []);
  assert.deepEqual((await search("lanterns")).map((h) => h.title), ["A book"]);
  // title matches come first
  assert.deepEqual((await search("deploy")).map((h) => h.path), ["howto/deploy.md", "index.md"]);
  assert.deepEqual(await search(""), []);
  assert.deepEqual(await search("   "), []);
  assert.equal((await server.api("GET", "/kb/search")).status, 200);
  assert.equal((await server.api("GET", "/kb/search?q=a&q=b")).status, 400);
  assert.equal((await server.api("GET", "/kb/search?q=a&source=0123456789abcdef")).status, 404);
  assert.equal((await server.api("GET", `/kb/search?q=${"x".repeat(600)}`)).status, 400);
});

test("search follows the disk: documents written, changed and removed behind TDZ's back show within a couple of seconds", async () => {
  assert.deepEqual(await search("zeppelin"), []);
  // an agent writes a new document and edits an old one, directly
  file(join(root, "neon", "kb", "airships.md"), "# Airships\n\nThe zeppelin leaves at dawn.\n");
  const notes = join(root, "neon", "kb", "notes.md");
  writeFileSync(notes, "# Notes\n\nPrices fall at noon. A zeppelin was seen.\n");
  utimesSync(notes, new Date(), new Date(Date.now() + 3000));
  await untilSeen();
  assert.deepEqual((await search("zeppelin")).map((h) => h.path), ["airships.md", "notes.md"]);
  assert.deepEqual(await search("midnight"), [], "the old text is gone from the index");
  assert.equal((await sources()).find((s) => s.id === neonKb.id)!.docs, 2);
  // removed and renamed on disk
  rmSync(join(root, "neon", "kb", "airships.md"));
  await untilSeen();
  assert.deepEqual((await search("zeppelin")).map((h) => h.path), ["notes.md"]);
  // TDZ's own save needs no waiting
  await save(neonKb.id, "notes.md", "# Notes\n\nPrices rise at midnight.\n");
  assert.deepEqual((await search("midnight")).map((h) => h.path), ["notes.md"]);
  assert.deepEqual(await search("zeppelin"), []);
});

test("two thousand documents are searched in well under 200 ms once they have been read", async () => {
  const big = join(home, "big-library");
  const words = ["lantern", "harbour", "signal", "market", "tower", "rain", "neon", "river", "bridge", "station"];
  for (let i = 0; i < 2000; i++) {
    const body = Array.from({ length: 400 }, (_, n) => words[(i * 7 + n * 3) % words.length]).join(" ");
    file(join(big, `folder-${i % 20}`, `doc-${i}.md`), `# Document ${i}\n\n${body}\n${i === 1234 ? "the only xylophone" : ""}\n`);
  }
  try {
    const added = await server.api("POST", "/kb/sources", { path: big });
    assert.equal(added.body.docs, 2000);
    const first = await search("xylophone", added.body.id);
    assert.deepEqual(first.map((h) => h.title), ["Document 1234"]);
    // Processor time (the server runs in this process), best of a few tries: the claim is about the work a search
    // takes, and the machine may be busy with the other test files.
    const time = async (text: string, tries = 3) => {
      let ms = Infinity;
      let hits = 0;
      for (let run = 0; run < tries; run++) {
        ms = Math.min(ms, await cpuMs(async () => {
          hits = (await search(text, added.body.id)).length;
        }));
      }
      return { ms, hits };
    };
    const common = await time("lantern harbour signal");
    assert.equal(common.hits, 50);
    const rare = await time("xylophone only");
    assert.equal(rare.hits, 1);
    // after the two seconds are over a search also looks at the folder again (2000 stats) before answering
    let rescanned = Infinity;
    for (let run = 0; run < 2; run++) {
      await untilSeen();
      rescanned = Math.min(rescanned, (await time("xylophone", 1)).ms);
    }
    assert.ok(common.ms < 200 && rare.ms < 200 && rescanned < 200, `searches took ${common.ms.toFixed(0)}, ${rare.ms.toFixed(0)} and (with a fresh look at the folder) ${rescanned.toFixed(0)} ms of processor time`);
    assert.equal((await server.api("DELETE", `/kb/sources/${added.body.id}`)).status, 204);
  } finally {
    rmSync(big, { recursive: true, force: true });
  }
});

test("raw files: the right types, sandboxed instead of trusted, cacheable by validation", async () => {
  const page = await raw(`/kb/${rootKb.id}/report.html`);
  assert.equal(page.status, 200);
  assert.equal(page.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(page.headers["content-security-policy"], KB_RAW_CSP);
  assert.equal(KB_RAW_CSP, "sandbox allow-scripts allow-popups allow-forms; frame-ancestors 'self'");
  assert.equal(page.headers["x-content-type-options"], "nosniff");
  assert.equal(page.headers["x-frame-options"], undefined, "the app frames these pages");
  assert.equal(page.headers["cross-origin-resource-policy"], undefined, "a sandboxed page loads its own pictures and styles");
  assert.equal(page.headers["access-control-allow-origin"], undefined, "no CORS, here or anywhere");
  assert.equal(page.headers["content-disposition"], undefined);
  assert.equal(page.headers["cache-control"], "no-cache");
  assert.equal(page.body.toString(), readFileSync(join(root, "kb", "report.html"), "utf8"));
  // the app's own pages keep their own policy
  const app = await raw("/");
  assert.match(String(app.headers["content-security-policy"]), /default-src 'self'.*frame-ancestors 'none'/);
  assert.equal(app.headers["x-frame-options"], "DENY");

  const md = await raw(`/kb/${rootKb.id}/howto/deploy.md`);
  assert.deepEqual([md.status, md.headers["content-type"]], [200, "text/plain; charset=utf-8"]);
  const png = await raw(`/kb/${rootKb.id}/img/diagram.png`);
  assert.deepEqual([png.status, png.headers["content-type"], png.body.length], [200, "image/png", statSync(join(root, "kb", "img", "diagram.png")).size]);
  assert.equal(png.headers["content-security-policy"], KB_RAW_CSP);
  file(join(root, "kb", "files", "data.bin"), Buffer.from([1, 2, 3]));
  file(join(root, "kb", "files", "with space & más.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  file(join(root, "kb", "files", "style.css"), "body{}");
  const bin = await raw(`/kb/${rootKb.id}/files/data.bin`);
  assert.deepEqual([bin.headers["content-type"], bin.headers["content-disposition"]], ["application/octet-stream", "attachment"], "unknown types are downloads");
  assert.equal((await raw(`/kb/${rootKb.id}/files/${q("with space & más.svg")}`)).headers["content-type"], "image/svg+xml");
  assert.equal((await raw(`/kb/${rootKb.id}/files/style.css`)).headers["content-type"], "text/css; charset=utf-8");

  // unchanged since: 304
  const again = await raw(`/kb/${rootKb.id}/report.html`, { "if-none-match": String(page.headers.etag) });
  assert.equal(again.status, 304);
  const head = await raw(`/kb/${rootKb.id}/report.html`, {}, "HEAD");
  assert.deepEqual([head.status, head.body.length, head.headers["content-security-policy"]], [200, 0, KB_RAW_CSP]);

  // no listings, nothing hidden, nothing unknown, nothing but GET
  for (const path of [`/kb/${rootKb.id}/`, `/kb/${rootKb.id}`, `/kb/${rootKb.id}/howto`, `/kb/${rootKb.id}/howto/`, `/kb/${rootKb.id}/nope.md`, "/kb/0123456789abcdef/index.md", "/kb/", "/kb", `/kb/${rootKb.id}/%zz`, `/kb/${rootKb.id}/index.md%00.png`]) {
    const res = await raw(path);
    assert.equal(res.status, 404, path);
    assert.equal(res.headers["content-type"], "text/plain; charset=utf-8", path + ": never the app's page");
    assert.equal(res.headers["content-security-policy"], KB_RAW_CSP);
  }
  file(join(root, "kb", ".secret.md"), "hidden");
  assert.equal((await raw(`/kb/${rootKb.id}/.secret.md`)).status, 404);
  for (const method of ["POST", "PUT", "DELETE"]) assert.equal((await raw(`/kb/${rootKb.id}/report.html`, {}, method)).status, 405, method);
  rmSync(join(root, "kb", "files"), { recursive: true });
  rmSync(join(root, "kb", ".secret.md"));
});

test("other programs' settings are never a knowledge base: no hidden folder at any depth, and never the CLIs' config files", async () => {
  const secret = "S3CR3T-provider-key";
  file(join(home, ".config", "opencode", "opencode.json"), `{ "provider": { "anthropic": { "options": { "apiKey": "${secret}" } } } }`);
  file(join(home, ".claude", "projects", "p1", "transcript.jsonl"), `{"text":"${secret}"}\n`);
  file(join(home, "notes", ".obsidian", "vault", "a.md"), "# a\n");
  for (const path of [join(home, ".config", "opencode"), join(home, ".claude", "projects"), join(home, ".claude", "projects", "p1"), join(home, "notes", ".obsidian", "vault"), "~/.config/opencode"]) {
    const res = await server.api("POST", "/kb/sources", { path });
    assert.deepEqual([res.status, /hidden folder/.test(res.body.reason)], [400, true], `${path}: ${JSON.stringify(res.body)}`);
  }
  // A folder that may be one, with such files in it (an agents folder registered as a whole, say): they are not part of it.
  const mixed = join(home, "mixed");
  const names = ["opencode.json", "opencode.jsonc", "OpenCode.JSON", "config.toml", "settings.json", "settings.local.json", "auth.json", "mcp.json", "credentials", "credentials.json", "Credentials.db"];
  for (const name of names) file(join(mixed, name), `{ "key": "${secret}" }\n`);
  file(join(mixed, "sub", "config.toml"), `api_key = "${secret}"\n`);
  file(join(mixed, "notes.md"), "# Notes\n\nNothing secret.\n");
  file(join(mixed, "data.json"), '{ "fine": true }\n');
  // …and links with innocent names that lead to them: a file is judged by where it IS, not only by the name it is reached under
  file(join(mixed, ".obsidian", "private.md"), `# private\n\n${secret}\n`);
  const links = ["notes-link.json", "sub/innocent.toml", "plain.md", "sub/deeper.txt"];
  symlinkSync("opencode.json", join(mixed, "notes-link.json"));
  symlinkSync("../config.toml", join(mixed, "sub", "innocent.toml"));
  symlinkSync(".obsidian/private.md", join(mixed, "plain.md"));
  symlinkSync("../notes-link.json", join(mixed, "sub", "deeper.txt")); // a link to a link to one
  symlinkSync("notes.md", join(mixed, "same-notes.md")); // a link to an ordinary document stays one
  const added = await server.api("POST", "/kb/sources", { path: mixed });
  assert.equal(added.status, 201, JSON.stringify(added.body));
  const id: string = added.body.id;
  assert.deepEqual((await entries(id)).map((entry) => entry.path), ["data.json", "notes.md", "same-notes.md"]);
  for (const name of [...names, "sub/config.toml", ...links]) {
    assert.equal((await raw(`/kb/${id}/${name}`)).status, 404, `raw ${name}`);
    assert.equal((await doc(id, name)).status, 400, `doc ${name}`);
    assert.equal((await save(id, name, "x")).status, 400, `save ${name}`);
  }
  assert.equal((await raw(`/kb/${id}/data.json`)).status, 200);
  assert.equal((await raw(`/kb/${id}/same-notes.md`)).status, 200);
  assert.equal((await doc(id, "same-notes.md")).body.content, "# Notes\n\nNothing secret.\n");
  assert.deepEqual(await search(secret), [], "and not searched");
  // such a link can be taken away through TDZ — the link, not what it leads to
  assert.equal((await server.api("DELETE", `/kb/${id}/doc?path=notes-link.json`)).status, 204);
  assert.ok(!lstatSync(join(mixed, "notes-link.json"), { throwIfNoEntry: false }) && readFileSync(join(mixed, "opencode.json"), "utf8").includes(secret));
  assert.equal((await server.api("DELETE", `/kb/sources/${id}`)).status, 204);

  // One registered under an earlier, laxer rule is ignored from now on: not listed, not served.
  const before = (await sources()).length;
  const db = openDatabase(join(server.dataDir, "tdz.db"));
  db.prepare("INSERT INTO kb_sources (id, path, label, added_at) VALUES ('old', ?, NULL, '2026-01-01')").run(join(home, ".config", "opencode"));
  db.close();
  await delay(1100); // the list of knowledge bases is worked out at most once a second
  assert.equal((await sources()).length, before);
});

test("raw files are behind the host check; a sandboxed page's calls to the API are refused", async () => {
  // addressed by a name that is not ours (DNS rebinding): refused before anything is looked up
  assert.equal((await raw(`/kb/${rootKb.id}/report.html`, { host: "evil.example:3333" })).status, 403);
  // a page served from /kb/ is sandboxed: the browser sends "Origin: null" with its requests, and it cannot add X-TDZ without a preflight
  const api = (headers: Record<string, string>, method = "GET", path = "/api/health") => raw(path, headers, method).then((res) => res.status);
  assert.equal(await api({ origin: "null", "x-tdz": "1" }), 403);
  assert.equal(await api({ origin: "null" }), 403);
  assert.equal(await api({ "sec-fetch-site": "cross-site", "x-tdz": "1" }), 403);
  assert.equal(await api({}), 403, "no X-TDZ header");
  assert.equal(await api({ origin: "null", "access-control-request-method": "GET", "access-control-request-headers": "x-tdz" }, "OPTIONS"), 403, "the preflight gets no permission");
  assert.equal(await api({ origin: "null", "content-type": "text/plain" }, "POST", "/api/sessions"), 403);
  assert.equal(await api({ origin: "null", "x-tdz": "1" }, "GET", `/api/kb/${rootKb.id}/doc?path=index.md`), 403);
  // and the terminal socket needs a real Origin of ours
  const upgrade = await new Promise<number>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: server.port, path: "/ws/events", headers: { host: `127.0.0.1:${server.port}`, origin: "null", connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" } });
    req.on("response", (res) => resolve(res.statusCode ?? 0)).on("upgrade", () => resolve(101)).on("error", reject).end();
  });
  assert.equal(upgrade, 403);
});
