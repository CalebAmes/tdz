// Can this device receive push messages, and if not, what is in the way? Pure: the facts are read
// from the browser by components/signals/device.ts and judged here, so the iPhone's rules (only
// from the Home Screen, only over https) can be tested without an iPhone.

/** What the browser says about itself and how the page was opened. */
export type DeviceFacts = {
  userAgent: string;
  /** navigator.platform ("MacIntel", "iPhone", "Linux x86_64", …). */
  platform: string;
  maxTouchPoints: number;
  /** https, or localhost. */
  secure: boolean;
  /** Opened from the Home Screen / as an installed app, not in a browser tab. */
  standalone: boolean;
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
};

/** An iPhone or iPad. An iPad says it is a Mac; a Mac with a touch screen does not exist. */
export function isIos(facts: Pick<DeviceFacts, 'userAgent' | 'platform' | 'maxTouchPoints'>): boolean {
  return /iPhone|iPad|iPod/.test(facts.userAgent) || (facts.platform === 'MacIntel' && facts.maxTouchPoints > 1);
}

export type PushReadiness =
  | 'ready' // ENABLE PUSH can work
  | 'ios-home-screen' // an iPhone/iPad in a browser tab: push exists only for the app on the Home Screen (and needs https)
  | 'insecure' // push needs https
  | 'unsupported'; // this browser has no web push (on an iPhone from the Home Screen: iOS older than 16.4)

export function pushReadiness(facts: DeviceFacts): PushReadiness {
  // first, because in a tab an iPhone offers none of the APIs whatever the address is
  if (isIos(facts) && !facts.standalone) return 'ios-home-screen';
  if (!facts.secure) return 'insecure';
  if (!facts.hasServiceWorker || !facts.hasPushManager || !facts.hasNotification) return 'unsupported';
  return 'ready';
}

/** A name for this device in the list of subscribed ones: "iPhone · Safari", "Mac · Chrome". The person can tell their devices apart by it. */
export function deviceLabel(facts: Pick<DeviceFacts, 'userAgent' | 'platform' | 'maxTouchPoints'>): string {
  const ua = facts.userAgent;
  const device = /iPhone|iPod/.test(ua)
    ? 'iPhone'
    : isIos(facts)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac/.test(ua)
          ? 'Mac'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Linux|X11|CrOS/.test(ua)
              ? 'Linux'
              : 'Device';
  // order matters: Edge and Chrome also say "Safari", Edge also says "Chrome"
  const browser = /Edg(e|A|iOS)?\//.test(ua) ? 'Edge' : /Firefox\/|FxiOS\//.test(ua) ? 'Firefox' : /Chrome\/|CriOS\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'browser';
  return device + ' · ' + browser;
}

/** The server's VAPID public key (base64url) as the bytes PushManager.subscribe wants. */
export function applicationServerKey(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = base64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/** Do two keys hold the same bytes? (An existing subscription made for another server key cannot be reused.) */
export function sameBytes(a: ArrayBuffer | Uint8Array | null, b: Uint8Array): boolean {
  if (!a) return false;
  const left = a instanceof Uint8Array ? a : new Uint8Array(a);
  return left.length === b.length && left.every((byte, i) => byte === b[i]);
}
