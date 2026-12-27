// This server's identity towards the push services: one VAPID key pair, made the first time it is
// needed and kept in the database. Browsers get the public half when they subscribe; the private
// half signs every message and never leaves this module's callers on the server.
import webpush from "web-push";
import { transaction } from "../db/database.ts";
import type { Db } from "../db/database.ts";

export type VapidKeys = { publicKey: string; privateKey: string };

export function loadVapidKeys(db: Db): VapidKeys {
  const read = () => db.prepare("SELECT public_key, private_key FROM push_keys WHERE id = 1").get() as { public_key: string; private_key: string } | undefined;
  // In a transaction, so two servers on one data directory cannot both make a pair.
  const row = transaction(db, () => {
    const existing = read();
    if (existing) return existing;
    const fresh = webpush.generateVAPIDKeys();
    db.prepare("INSERT INTO push_keys (id, public_key, private_key, created_at) VALUES (1, ?, ?, ?)").run(fresh.publicKey, fresh.privateKey, new Date().toISOString());
    return read()!;
  });
  return { publicKey: row.public_key, privateKey: row.private_key };
}
