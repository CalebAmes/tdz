// The devices that asked to be notified: one row per browser push subscription.
import type { PushDevice } from "../../../shared/api.ts";
import type { Db } from "../db/database.ts";
import { badInput } from "../errors.ts";
import { randomId } from "../ids.ts";
import { cleanName } from "../names.ts";
import { hostProblem } from "./address.ts";

/** A subscription as the sender needs it. */
export type Subscription = { id: string; endpoint: string; keys: { p256dh: string; auth: string } };

type Row = { id: string; endpoint: string; p256dh: string; auth: string; label: string; created_at: string; last_ok_at: string | null; last_error: string | null };

const ENDPOINT_MAX = 2000;
const LABEL_MAX = 60;
const ERROR_MAX = 300;
/** A device that does not get its subscriptions cleaned up must not fill the table. */
const MAX_SUBSCRIPTIONS = 50;

const toDevice = (row: Row): PushDevice => ({ id: row.id, label: row.label, createdAt: row.created_at, lastOkAt: row.last_ok_at, lastError: row.last_error });
const toSubscription = (row: Row): Subscription => ({ id: row.id, endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } });

/** A base64url value that decodes to exactly `bytes` bytes (padding and the "+/" alphabet are tolerated: some browsers send them). */
function keyOf(value: unknown, bytes: number, name: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_\-+/]+=*$/.test(value)) throw badInput(`subscription.keys.${name} must be base64url text`);
  const decoded = Buffer.from(value, "base64");
  if (decoded.length !== bytes) throw badInput(`subscription.keys.${name} must be ${bytes} bytes`);
  return decoded.toString("base64url");
}

/** A name for a device nobody named, from its browser's User-Agent: "iPhone · Safari". */
export function deviceLabel(userAgent: string | undefined): string {
  const ua = userAgent ?? "";
  const device = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Macintosh|Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\/|CriOS\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return [device, browser].filter(Boolean).join(" · ") || "a browser";
}

export type SubscriptionStore = ReturnType<typeof createSubscriptionStore>;

export function createSubscriptionStore(db: Db, options: { allowPrivate?: boolean } = {}) {
  const byId = (id: string) => db.prepare("SELECT * FROM push_subscriptions WHERE id = ?").get(id) as Row | undefined;

  /** What the browser's PushSubscription.toJSON() gave, checked as far as its looks go. */
  function parse(value: unknown): { endpoint: string; host: string; p256dh: string; auth: string } {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw badInput("subscription must be the browser's PushSubscription as JSON");
    const { endpoint, keys } = value as Record<string, unknown>;
    if (typeof endpoint !== "string" || endpoint.length > ENDPOINT_MAX) throw badInput("subscription.endpoint must be a URL");
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      throw badInput("subscription.endpoint must be a URL");
    }
    // Messages are only ever sent to a push service on the internet, over https (config "pushAllowPrivate" lifts both).
    if (url.username || url.password || !(url.protocol === "https:" || (options.allowPrivate && url.protocol === "http:"))) throw badInput("subscription.endpoint must be an https URL");
    const problem = options.allowPrivate ? null : hostProblem(url.hostname);
    if (problem) throw badInput(`subscription.endpoint: "${url.hostname}" ${problem}`);
    if (!keys || typeof keys !== "object" || Array.isArray(keys)) throw badInput("subscription.keys is missing");
    const { p256dh, auth } = keys as Record<string, unknown>;
    return { endpoint, host: url.hostname, p256dh: keyOf(p256dh, 65, "p256dh"), auth: keyOf(auth, 16, "auth") };
  }

  return {
    devices(): PushDevice[] {
      return (db.prepare("SELECT * FROM push_subscriptions ORDER BY created_at, id").all() as Row[]).map(toDevice);
    },
    all(): Subscription[] {
      return (db.prepare("SELECT * FROM push_subscriptions ORDER BY created_at, id").all() as Row[]).map(toSubscription);
    },
    find(id: string): Subscription | null {
      const row = byId(id);
      return row ? toSubscription(row) : null;
    },

    /** The host a subscription's messages would go to. Throws a 400 for anything that cannot be a subscription. */
    hostOf(subscription: unknown): string {
      return parse(subscription).host;
    },

    /** Adds a device, or refreshes the keys (and the label, when one is given) of one that subscribed before. */
    save(subscription: unknown, label: unknown, userAgent: string | undefined): PushDevice {
      const { endpoint, p256dh, auth } = parse(subscription);
      if (label !== undefined && label !== null && typeof label !== "string") throw badInput("label must be text");
      const named = typeof label === "string" ? cleanName(label).slice(0, LABEL_MAX) : "";
      const existing = db.prepare("SELECT * FROM push_subscriptions WHERE endpoint = ?").get(endpoint) as Row | undefined;
      if (existing) {
        db.prepare("UPDATE push_subscriptions SET p256dh = ?, auth = ?, label = ?, last_error = NULL WHERE id = ?").run(p256dh, auth, named || existing.label, existing.id);
        return toDevice(byId(existing.id)!);
      }
      const count = (db.prepare("SELECT COUNT(*) AS n FROM push_subscriptions").get() as { n: number }).n;
      if (count >= MAX_SUBSCRIPTIONS) throw badInput(`${count} devices are subscribed already; remove one first`);
      const id = randomId();
      db.prepare("INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, endpoint, p256dh, auth, named || deviceLabel(userAgent), new Date().toISOString());
      return toDevice(byId(id)!);
    },

    /** False when there was no such device. */
    remove(id: string): boolean {
      return db.prepare("DELETE FROM push_subscriptions WHERE id = ?").run(id).changes > 0;
    },
    delivered(id: string): void {
      db.prepare("UPDATE push_subscriptions SET last_ok_at = ?, last_error = NULL WHERE id = ?").run(new Date().toISOString(), id);
    },
    failed(id: string, reason: string): void {
      db.prepare("UPDATE push_subscriptions SET last_error = ? WHERE id = ?").run(reason.slice(0, ERROR_MAX), id);
    },
  };
}
