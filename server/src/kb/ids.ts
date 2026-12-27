// Ids of knowledge bases: the same folder has the same id after a restart, and an id cannot be
// worked out from the folder's path by anyone else. That matters because raw files are served
// at /kb/<id>/… to sandboxed pages, which cannot identify themselves: another web site open in the
// person's browser must not be able to guess such an address.
import { createHmac, randomBytes } from "node:crypto";
import type { Db } from "../db/database.ts";

const KEY = "kbIdSecret";
export const KB_ID_PATTERN = /^[0-9a-f]{16}$/;

export type KbIds = (realDir: string) => string;

/** The id function for this installation; its secret is made once and kept in the database. */
export function createKbIds(db: Db): KbIds {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(KEY) as { value: string } | undefined;
  let secret: unknown = null;
  try {
    secret = row ? JSON.parse(row.value) : null;
  } catch {
    // unreadable: make a new one below
  }
  if (typeof secret !== "string" || secret.length < 32) {
    secret = randomBytes(32).toString("hex");
    db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(KEY, JSON.stringify(secret));
  }
  const key = secret as string;
  return (realDir) => createHmac("sha256", key).update(realDir).digest("hex").slice(0, 16);
}
