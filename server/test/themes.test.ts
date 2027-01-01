// What the server serves in the chosen theme: the page, the web manifest and the icons they name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import express from "express";
import { THEMES, iconFolder } from "../../shared/themes.ts";
import type { ThemeId } from "../../shared/themes.ts";
import { dress, themedFiles } from "../src/theme-page.ts";
import { openEvents, startTestServer, tempDir, until } from "./helpers.ts";

const WEB = join(import.meta.dirname, "../../web");
const page = readFileSync(join(WEB, "index.html"), "utf8");
const manifest = readFileSync(join(WEB, "public/manifest.webmanifest"), "utf8");
const iconsIn = (text: string) => [...text.matchAll(/"(\/icons\/[^"]+)"/g)].map((m) => m[1]!);

test("the page and the manifest name the theme, its icons and its ground", () => {
  for (const theme of THEMES) {
    const html = dress(page, theme.id);
    assert.match(html, new RegExp(`<html [^>]*data-theme="${theme.id}"${theme.quiet ? " data-quiet" : ""}>`));
    assert.ok(html.includes(`<meta name="theme-color" content="${theme.ground}" />`));
    assert.ok(html.includes(`<link rel="icon" type="image/png" href="${iconFolder(theme.id)}favicon.png" />`));
    assert.ok(html.includes(`<link rel="apple-touch-icon" href="${iconFolder(theme.id)}icon-180.png" />`));
    assert.ok(html.includes(`<link rel="manifest" href="/manifest.webmanifest?theme=${theme.id}" />`));
    const app = JSON.parse(dress(manifest, theme.id)) as { background_color: string; theme_color: string; icons: { src: string; purpose: string }[] };
    assert.deepEqual([app.background_color, app.theme_color], [theme.ground, theme.ground]);
    assert.ok(app.icons.some((icon) => icon.purpose === "maskable"));
    for (const src of [...iconsIn(html), ...app.icons.map((icon) => icon.src), `${iconFolder(theme.id)}badge-96.png`]) {
      assert.ok(src.startsWith(iconFolder(theme.id)) && src.split("/").length === iconFolder(theme.id).split("/").length, src);
      assert.equal(readFileSync(join(WEB, "public", src)).subarray(1, 4).toString(), "PNG", src);
    }
  }
  assert.equal(dress(manifest, "original"), manifest);
});

test("served: every address that is not a file is the page in the theme chosen now; the manifest also in the one its address names", async (t) => {
  const dist = tempDir();
  mkdirSync(join(dist, "icons"), { recursive: true });
  cpSync(join(WEB, "index.html"), join(dist, "index.html"));
  cpSync(join(WEB, "public"), dist, { recursive: true });
  let chosen: ThemeId = "night-city";
  const files = themedFiles(dist, () => chosen);
  const app = express().get("/manifest.webmanifest", files.manifest).get("/favicon.ico", files.favicon).use(express.static(dist, { index: false })).get(/.*/, files.page);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => {
    server.close();
    rmSync(dist, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const get = async (path: string) => {
    const res = await fetch(origin + path);
    assert.equal(res.status, 200, path);
    if (path !== "/favicon.ico") assert.equal(res.headers.get("cache-control"), "no-cache", path);
    return { type: res.headers.get("content-type"), body: Buffer.from(await res.arrayBuffer()) };
  };
  for (const id of ["night-city", "original", "night-city"] as const) {
    chosen = id;
    for (const path of ["/", "/sessions/abc"]) {
      const { type, body } = await get(path);
      assert.match(type!, /^text\/html/);
      assert.equal(body.toString(), dress(page, id));
    }
    const { type, body } = await get("/manifest.webmanifest");
    assert.match(type!, /^application\/manifest\+json/);
    assert.equal(body.toString(), dress(manifest, id));
    assert.deepEqual((await get("/favicon.ico")).body, readFileSync(join(WEB, "public", id === "original" ? "" : iconFolder(id), "favicon.ico")));
  }
  assert.equal((await get("/manifest.webmanifest?theme=original")).body.toString(), manifest);
  assert.equal((await get("/manifest.webmanifest?theme=../x")).body.toString(), dress(manifest, "night-city"));
});

test("a theme chosen on one device is told to the others, and kept", async (t) => {
  const server = await startTestServer();
  t.after(() => server.destroy());
  const events = await openEvents(server);
  assert.equal((await server.api("GET", "/settings")).body.theme, "night-city");
  assert.equal((await server.api("PATCH", "/settings", { theme: "original" })).body.theme, "original");
  assert.equal((await until(() => events.settings[0], "the settings to be told")).theme, "original");
  assert.equal((await server.api("PATCH", "/settings", { theme: "nope" })).status, 400);
  assert.equal((await server.api("GET", "/settings")).body.theme, "original");
  assert.equal(events.settings.length, 1, "a refused change is not news");
  await events.close();
});
