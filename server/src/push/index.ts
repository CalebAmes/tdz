// Web Push: telling the person's devices that a session needs them while the app is closed.
//
// A device subscribes from the app (on an iPhone: TDZ added to the Home Screen, opened over https);
// its browser's push service then accepts messages for it from this server only. Sending is always
// "fire and forget" from the caller's point of view: it never throws and never holds anything up,
// and what happened is recorded on the device's row (lastOkAt / lastError) for the System page.
import type { PushDevice, PushInfo } from "../../../shared/api.ts";
import { TEST_NOTICE } from "../../../shared/notices.ts";
import type { PushPayload } from "../../../shared/notices.ts";
import type { Db } from "../db/database.ts";
import { badInput, notFound, wrongState } from "../errors.ts";
import { resolveKind } from "./address.ts";
import { loadVapidKeys } from "./keys.ts";
import type { VapidKeys } from "./keys.ts";
import { createSender } from "./sender.ts";
import type { SendOptions, Sender } from "./sender.ts";
import { createSubscriptionStore } from "./subscriptions.ts";
import type { Subscription } from "./subscriptions.ts";

/** One exchange with a push service may take this long; then it counts as failed. */
const SEND_TIMEOUT_MS = 10_000;

export type PushOptions = {
  db: Db;
  /** The VAPID "subject": how a push service could reach whoever runs this server — a mailto: or https: URL. */
  contact: string;
  log?: (message: string) => void;
  sendTimeoutMs?: number;
  /** Config "pushAllowPrivate": also accept endpoints on private addresses and over plain http (a relay of one's own; tests). */
  allowPrivate?: boolean;
  /** Where the icons are that a device shows with a message (the chosen theme's). */
  icons?: () => string;
};

export type Push = {
  info(): PushInfo;
  subscribe(body: unknown, userAgent: string | undefined): Promise<PushDevice>;
  remove(id: string): void;
  /** Sends the test message to one device or to all; resolves when the push services have answered (or timed out). */
  test(body: unknown): Promise<void>;
  /** Sends to every device. Returns at once; never throws. */
  send(payload: PushPayload, options: SendOptions): void;
};

export function createPush(options: PushOptions): Push {
  const log = options.log ?? (() => {});
  const allowPrivate = options.allowPrivate ?? false;
  const store = createSubscriptionStore(options.db, { allowPrivate });
  const timeoutMs = options.sendTimeoutMs ?? SEND_TIMEOUT_MS;
  // Made on first use: a TDZ that nobody subscribes to never creates keys.
  let keys: VapidKeys | null = null;
  let sender: Sender | null = null;
  const vapid = () => (keys ??= loadVapidKeys(options.db));

  async function deliver(subscription: Subscription, payload: PushPayload, sendOptions: SendOptions): Promise<void> {
    sender ??= createSender({ vapid: { ...vapid(), subject: options.contact }, timeoutMs, allowPrivate });
    const result = await sender(subscription, { ...payload, icons: options.icons?.() }, sendOptions);
    if (result.kind === "ok") store.delivered(subscription.id);
    else if (result.kind === "gone") {
      store.remove(subscription.id);
      log(`push: a device's subscription no longer exists; removed it`);
    } else {
      store.failed(subscription.id, result.reason);
      log(`push: not delivered: ${result.reason}`);
    }
  }

  /** Starts the deliveries; the returned promise never rejects. */
  function sendTo(subscriptions: Subscription[], payload: PushPayload, sendOptions: SendOptions): Promise<void> {
    return Promise.all(subscriptions.map((subscription) => deliver(subscription, payload, sendOptions))).then(
      () => {},
      (err: unknown) => log(`push: sending failed: ${(err as Error).message}`),
    );
  }

  return {
    info: () => ({ publicKey: vapid().publicKey, devices: store.devices() }),

    async subscribe(body, userAgent) {
      if (!body || typeof body !== "object" || Array.isArray(body)) throw badInput("expected a JSON object");
      const { subscription, label } = body as Record<string, unknown>;
      const host = store.hostOf(subscription);
      // A name that leads into this machine or network is refused now; one that cannot be looked up (offline) is
      // taken on trust — the same check is made again, on the connection itself, every time a message is sent.
      if (!allowPrivate && (await resolveKind(host)) === "private") throw badInput(`subscription.endpoint: "${host}" does not lead to a public push service`);
      return store.save(subscription, label, userAgent);
    },

    remove(id) {
      if (!store.remove(id)) throw notFound("device");
    },

    async test(body) {
      const id = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).id : undefined;
      if (id !== undefined && id !== null && typeof id !== "string") throw badInput("id must be text");
      let targets: Subscription[];
      if (typeof id === "string") {
        const one = store.find(id);
        if (!one) throw notFound("device");
        targets = [one];
      } else {
        targets = store.all();
        if (targets.length === 0) throw wrongState("no device is subscribed yet");
      }
      await sendTo(targets, { ...TEST_NOTICE, sessionId: "" }, { urgency: "high" });
    },

    send(payload, sendOptions) {
      try {
        const targets = store.all();
        if (targets.length > 0) void sendTo(targets, payload, sendOptions);
      } catch (err) {
        log(`push: sending failed: ${(err as Error).message}`);
      }
    },
  };
}
