// One push message to one device: encrypted and signed by the web-push package, delivered by us.
//
// web-push builds the request (payload encryption for that browser's keys, the VAPID
// "Authorization" header that proves the message comes from the server the browser subscribed
// to). Sending it is done here, with Node's own http(s) client, to keep a few things in hand:
//  - the connection goes only to a public address (address.ts), checked at the moment of connecting;
//  - one timer of our own ends the whole exchange, whatever the other side does;
//  - nothing of the answer is read beyond its status: an endpoint cannot make the server download
//    anything, and nothing it says ends up in front of the person (or in the log).
import http from "node:http";
import https from "node:https";
import webpush from "web-push";
import type { PushPayload } from "../../../shared/notices.ts";
import { hostProblem, PRIVATE_ADDRESS, publicLookup } from "./address.ts";
import type { VapidKeys } from "./keys.ts";
import type { Subscription } from "./subscriptions.ts";

/** How long a push service holds a message for a device that is offline. After ten minutes "needs you" is old news. */
const TTL_SECONDS = 600;

export type SendOptions = {
  /** "high" wakes a sleeping phone at once; "normal" may wait for it to wake. */
  urgency: "high" | "normal";
  /** Messages with the same topic replace each other while still undelivered (at most 32 base64url characters). */
  topic?: string;
};

export type SendResult =
  | { kind: "ok" }
  /** The push service says this subscription no longer exists (the person removed the app or revoked permission). */
  | { kind: "gone" }
  /** `reason` is one of the fixed sentences below — never the other side's words. */
  | { kind: "failed"; reason: string };

export type Sender = (subscription: Subscription, payload: PushPayload, options: SendOptions) => Promise<SendResult>;

export type SenderOptions = {
  vapid: VapidKeys & { subject: string };
  timeoutMs: number;
  /** Also deliver to private addresses and over plain http (config "pushAllowPrivate"). */
  allowPrivate: boolean;
};

/** What a status other than "accepted" or "gone" means, in our own words. */
function refusal(status: number): string {
  if (status === 401 || status === 403) return `the push service refused this server's message (${status}); if it keeps happening, set "pushContact" in tdz.config.json to your own address and enable notifications on the device again`;
  if (status === 413) return "the push service found the message too large (413)";
  if (status === 429) return "the push service is slowing this server down (429); it will work again later";
  if (status >= 500) return `the push service has a problem of its own (${status})`;
  return `the push service did not accept the message (${status})`;
}

type Outcome = { status: number } | { error: "timeout" | "private" | "unreachable" };

/** POSTs and resolves with the answer's status as soon as it is known. Never rejects, never reads the answer's body. */
function post(endpoint: string, headers: Record<string, string>, body: Buffer, options: SenderOptions): Promise<Outcome> {
  return new Promise((resolve) => {
    const url = new URL(endpoint);
    let request: http.ClientRequest | null = null;
    const finish = (outcome: Outcome) => {
      clearTimeout(timer);
      request?.destroy();
      resolve(outcome);
    };
    const timer = setTimeout(() => finish({ error: "timeout" }), options.timeoutMs);
    // An address written out is never looked up, so it is judged here (subscribing refuses these; a row may be older than that rule).
    if (!options.allowPrivate && (url.protocol !== "https:" || hostProblem(url.hostname) !== null)) return finish({ error: "private" });
    try {
      // No shared agent: one connection per message, closed when we are done with it.
      request = (url.protocol === "https:" ? https : http).request(url, { method: "POST", headers, agent: false, ...(options.allowPrivate ? {} : { lookup: publicLookup }) }, (response) => {
        response.destroy();
        finish({ status: response.statusCode ?? 0 });
      });
      request.on("error", (err) => finish({ error: (err as NodeJS.ErrnoException).code === PRIVATE_ADDRESS ? "private" : "unreachable" }));
      request.end(body);
    } catch {
      finish({ error: "unreachable" });
    }
  });
}

export function createSender(options: SenderOptions): Sender {
  return async (subscription, payload, sendOptions) => {
    let request: { endpoint: string; headers: Record<string, string | number>; body?: Buffer | null };
    try {
      request = webpush.generateRequestDetails({ endpoint: subscription.endpoint, keys: subscription.keys }, JSON.stringify(payload), {
        vapidDetails: options.vapid,
        TTL: TTL_SECONDS,
        urgency: sendOptions.urgency,
        ...(sendOptions.topic ? { topic: sendOptions.topic } : {}),
      }) as typeof request;
    } catch {
      return { kind: "failed", reason: "the message could not be prepared for this device (its keys do not fit); enable notifications on it again" };
    }
    const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name, String(value)]));
    const outcome = await post(request.endpoint, headers, request.body ?? Buffer.alloc(0), options);
    if ("error" in outcome) {
      if (outcome.error === "timeout") return { kind: "failed", reason: `the push service did not answer within ${Math.round(options.timeoutMs / 1000)} s` };
      if (outcome.error === "private") return { kind: "failed", reason: "the device's push address does not lead to a public push service" };
      return { kind: "failed", reason: "could not reach the push service" };
    }
    if (outcome.status >= 200 && outcome.status < 300) return { kind: "ok" };
    if (outcome.status === 404 || outcome.status === 410) return { kind: "gone" };
    return { kind: "failed", reason: refusal(outcome.status) };
  };
}
