import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicationServerKey, deviceLabel, isIos, pushReadiness, sameBytes } from './push.ts';
import type { DeviceFacts } from './push.ts';

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1';
const IPAD_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const MAC_SAFARI = IPAD_SAFARI; // the same words: only the touch points tell them apart
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const WIN_EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const LINUX_FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

function facts(over: Partial<DeviceFacts> = {}): DeviceFacts {
  return { userAgent: MAC_CHROME, platform: 'MacIntel', maxTouchPoints: 0, secure: true, standalone: false, hasServiceWorker: true, hasPushManager: true, hasNotification: true, ...over };
}
/** An iPhone in a Safari tab offers none of the push APIs. */
const iphoneTab = (over: Partial<DeviceFacts> = {}) => facts({ userAgent: IPHONE_SAFARI, platform: 'iPhone', maxTouchPoints: 5, hasPushManager: false, hasNotification: false, ...over });

test('an iPad that says it is a Mac is still an iPad; a Mac is not', () => {
  assert.equal(isIos({ userAgent: IPHONE_SAFARI, platform: 'iPhone', maxTouchPoints: 5 }), true);
  assert.equal(isIos({ userAgent: IPAD_SAFARI, platform: 'MacIntel', maxTouchPoints: 5 }), true);
  assert.equal(isIos({ userAgent: MAC_SAFARI, platform: 'MacIntel', maxTouchPoints: 0 }), false);
  assert.equal(isIos({ userAgent: ANDROID_CHROME, platform: 'Linux armv81', maxTouchPoints: 5 }), false);
});

test('a desktop browser on https is ready; on plain http it is not', () => {
  assert.equal(pushReadiness(facts()), 'ready');
  assert.equal(pushReadiness(facts({ secure: false })), 'insecure');
  assert.equal(pushReadiness(facts({ hasPushManager: false })), 'unsupported');
  assert.equal(pushReadiness(facts({ hasServiceWorker: false })), 'unsupported');
});

test('an iPhone in a browser tab is shown the Home Screen steps, https or not', () => {
  assert.equal(pushReadiness(iphoneTab()), 'ios-home-screen');
  assert.equal(pushReadiness(iphoneTab({ secure: false })), 'ios-home-screen');
  assert.equal(pushReadiness(iphoneTab({ userAgent: IPHONE_CHROME })), 'ios-home-screen');
});

test('an iPhone opened from the Home Screen is ready when iOS has web push, and told so when it has not', () => {
  assert.equal(pushReadiness(iphoneTab({ standalone: true, hasPushManager: true, hasNotification: true })), 'ready');
  assert.equal(pushReadiness(iphoneTab({ standalone: true })), 'unsupported', 'iOS before 16.4');
  assert.equal(pushReadiness(iphoneTab({ standalone: true, secure: false, hasServiceWorker: false })), 'insecure');
});

test('device labels the person can tell apart', () => {
  const label = (userAgent: string, platform = '', maxTouchPoints = 0) => deviceLabel({ userAgent, platform, maxTouchPoints });
  assert.equal(label(IPHONE_SAFARI, 'iPhone', 5), 'iPhone · Safari');
  assert.equal(label(IPHONE_CHROME, 'iPhone', 5), 'iPhone · Chrome');
  assert.equal(label(IPAD_SAFARI, 'MacIntel', 5), 'iPad · Safari');
  assert.equal(label(MAC_SAFARI, 'MacIntel', 0), 'Mac · Safari');
  assert.equal(label(MAC_CHROME, 'MacIntel', 0), 'Mac · Chrome');
  assert.equal(label(WIN_EDGE, 'Win32'), 'Windows · Edge');
  assert.equal(label(LINUX_FIREFOX, 'Linux x86_64'), 'Linux · Firefox');
  assert.equal(label(ANDROID_CHROME, 'Linux armv81', 5), 'Android · Chrome');
  assert.equal(label('curl/8'), 'Device · browser');
});

test('the VAPID key becomes the 65 bytes the browser wants', () => {
  // an uncompressed P-256 point: 0x04, then 64 bytes
  const point = new Uint8Array(65).map((_, i) => (i === 0 ? 4 : (i * 7) % 256));
  const base64url = Buffer.from(point).toString('base64url');
  assert.ok(/^[A-Za-z0-9_-]+$/.test(base64url) && !base64url.includes('='));
  assert.deepEqual([...applicationServerKey(base64url)], [...point]);
});

test('sameBytes compares a stored key with the wanted one', () => {
  const key = new Uint8Array([4, 1, 2, 3]);
  assert.equal(sameBytes(key.buffer.slice(0), key), true);
  assert.equal(sameBytes(new Uint8Array([4, 1, 2, 9]), key), false);
  assert.equal(sameBytes(new Uint8Array([4, 1, 2]), key), false);
  assert.equal(sameBytes(null, key), false);
});
