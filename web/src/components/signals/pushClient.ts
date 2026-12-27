// This browser's side of Web Push: the service worker (public/sw.js), the subscription with the
// browser's push service, and taking both away again. The worker is registered only here — when
// the person turns push on — and unregistered when they turn it off.
import { applicationServerKey, sameBytes } from '../../lib/push.ts';

const WORKER_URL = '/sw.js';
const SCOPE = '/';
/** A push service that does not answer (no internet on this device, a browser without one) must not leave the button spinning. */
const SUBSCRIBE_TIMEOUT_MS = 20_000;

/** Why push could not be turned on in this browser, in words for the person. */
export class PushRefused extends Error {}

const asRefusal = (what: string) => (err: unknown) => {
  throw err instanceof PushRefused ? err : new PushRefused(what + ' — ' + (err instanceof Error ? err.message : String(err)));
};

function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new PushRefused(message)), ms);
    work.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        window.clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/**
 * Asks for permission (this must run inside the click that asked for it — Safari insists),
 * registers the worker and subscribes with the server's key. A subscription left over from
 * another server key (TDZ's data was reset) is replaced. Answers with what the server needs.
 */
export async function subscribeThisDevice(publicKey: string): Promise<PushSubscriptionJSON> {
  const permission = await Notification.requestPermission();
  if (permission === 'denied') throw new PushRefused('Notifications are blocked for this site in the browser. Allow them in its site settings, then try again.');
  if (permission !== 'granted') throw new PushRefused('The browser did not get an answer to its question. Try again and choose Allow.');

  const registration = await navigator.serviceWorker.register(WORKER_URL, { scope: SCOPE }).catch(asRefusal('The service worker could not be installed'));
  try {
    await withTimeout(navigator.serviceWorker.ready, SUBSCRIBE_TIMEOUT_MS, 'The service worker did not start.');
    const key = applicationServerKey(publicKey);
    let subscription = await registration.pushManager.getSubscription();
    if (subscription && !sameBytes(subscription.options.applicationServerKey, key)) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await withTimeout(
      registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }),
      SUBSCRIBE_TIMEOUT_MS,
      "The browser's push service did not answer. It needs an internet connection on this device.",
    ).catch(asRefusal('The browser could not subscribe to its push service'));
    return subscription.toJSON();
  } catch (err) {
    // push is not on, so the worker has no reason to stay
    await registration.unregister().catch(() => undefined);
    throw err;
  }
}

/** Is there a live subscription in this browser? (The person can clear it in the browser's settings behind our back.) */
export async function hasLocalSubscription(): Promise<boolean> {
  if (!('serviceWorker' in navigator)) return false;
  const registration = await navigator.serviceWorker.getRegistration(SCOPE);
  return (await registration?.pushManager.getSubscription()) != null;
}

/** Ends the subscription and removes the worker: the page is as it was before push was turned on. */
export async function unsubscribeThisDevice(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration(SCOPE);
  if (!registration) return;
  const subscription = await registration.pushManager.getSubscription();
  await subscription?.unsubscribe();
  await registration.unregister();
}
