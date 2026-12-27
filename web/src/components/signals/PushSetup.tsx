// PUSH on the System page: this device (turn it on, or what stands in the way — an iPhone must
// run TDZ from the Home Screen, every browser needs https), and the list of devices the server
// sends to, each with when it last worked, a test and a way to remove it.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { PushDevice, PushInfo } from '../../../../shared/api.ts';
import { addPushDevice, errorText, getPushInfo, removePushDevice, sendTestPush } from '../../api.ts';
import { formatAgo, formatMoment } from '../../format.ts';
import { useNow } from '../../hooks/useNow.ts';
import { useServerLink } from '../../hooks/useServerLink.ts';
import { useVisiblePoll } from '../../hooks/useVisiblePoll.ts';
import { useDevicePref, writeDevicePref } from '../../lib/devicePrefs.ts';
import { deviceLabel, isIos, pushReadiness } from '../../lib/push.ts';
import type { DeviceFacts } from '../../lib/push.ts';
import { Button } from '../Button.tsx';
import { readDeviceFacts } from './device.ts';
import { PushRefused, hasLocalSubscription, subscribeThisDevice, unsubscribeThisDevice } from './pushClient.ts';

/** How often the list is read again while the page is visible: "last delivered" should not be stale for long. */
const REFRESH_MS = 15_000;
/** A push service takes a moment to answer the server; the list is read again this long after a test. */
const AFTER_TEST_MS = 2500;

type Note = { tone: 'ok' | 'error'; text: string };

/** What an iPhone needs before push can be turned on, with what is already so ticked off. */
function HomeScreenSteps({ secure }: { secure: boolean }) {
  return (
    <div className="sig__steps">
      <p>On an iPhone or iPad, push reaches TDZ only as an app on the Home Screen:</p>
      <ol>
        <li className={secure ? 'is-done' : undefined}>
          Open TDZ over <strong>https</strong>. {secure ? 'You are.' : 'Right now this is plain http: use the https address of your TDZ.'}
        </li>
        <li>
          Tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>.
        </li>
        <li>
          Open TDZ from its new icon, come back to <strong>System</strong> and turn push on here.
        </li>
      </ol>
    </div>
  );
}

/** Why push cannot be turned on in this browser, when it cannot. */
function Obstacle({ facts }: { facts: DeviceFacts }) {
  const readiness = pushReadiness(facts);
  if (readiness === 'ios-home-screen') return <HomeScreenSteps secure={facts.secure} />;
  if (readiness === 'insecure') return <p className="sig__obstacle">Push needs https. Open TDZ through its https address, then turn it on here.</p>;
  return (
    <p className="sig__obstacle">
      {isIos(facts) ? 'This iOS version has no push for web apps (it came with iOS 16.4).' : 'This browser has no web push.'} Other devices can still be subscribed; they are listed below.
    </p>
  );
}

function DeviceRow({ device, mine, now, busy, onTest, onRemove }: { device: PushDevice; mine: boolean; now: number; busy: string | null; onTest: () => void; onRemove: () => void }) {
  const lastOk = device.lastOkAt ? Date.parse(device.lastOkAt) : null;
  return (
    <li className="sig__device">
      <div className="sig__device-text">
        <span className="sig__device-name">
          {device.label || 'Unnamed device'}
          {mine && <span className="tag sig__here">this device</span>}
        </span>
        <span className="sig__device-facts mono">
          added {formatMoment(Date.parse(device.createdAt), now)} · {lastOk !== null ? 'last delivered ' + formatAgo(lastOk, now) : 'nothing delivered yet'}
        </span>
        {device.lastError && <span className="sig__device-error">last attempt failed — {device.lastError}</span>}
      </div>
      <div className="sig__device-actions">
        <Button size="sm" onClick={onTest} busy={busy === 'test:' + device.id} disabled={busy !== null} aria-label={'Send a test to ' + device.label}>
          Send a test
        </Button>
        <Button size="sm" variant="danger" onClick={onRemove} busy={busy === 'remove:' + device.id} disabled={busy !== null} aria-label={'Remove ' + device.label}>
          Remove
        </Button>
      </div>
    </li>
  );
}

export function PushSetup() {
  const online = useServerLink().status === 'online';
  const facts = useMemo(readDeviceFacts, []);
  const ready = pushReadiness(facts) === 'ready';
  const myId = useDevicePref('tdz.push.device');
  const now = useNow(30_000);
  const [info, setInfo] = useState<PushInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** What is under way: "enable", "test:<id>", "remove:<id>". */
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const fresh = await getPushInfo(signal);
      if (signal?.aborted) return;
      setInfo((prev) => (JSON.stringify(prev) === JSON.stringify(fresh) ? prev : fresh));
      setLoadError(null);
    } catch (err) {
      if (!signal?.aborted) setLoadError(errorText(err));
    }
  }, []);
  useEffect(() => {
    if (!online) return;
    const aborter = new AbortController();
    void load(aborter.signal);
    return () => aborter.abort();
  }, [online, load]);
  useVisiblePoll(() => void load(), REFRESH_MS, online);

  // This browser believes it is one of the server's devices. When the server no longer lists it
  // (removed from another device), or the browser's own subscription is gone (site data cleared),
  // that is no longer true: forget it, and take the dead entry off the server's list.
  useEffect(() => {
    if (!info || myId === null || busy !== null) return;
    if (!info.devices.some((d) => d.id === myId)) {
      writeDevicePref('tdz.push.device', null);
      return;
    }
    let stale = false;
    void hasLocalSubscription()
      .then(async (has) => {
        if (has || stale) return;
        writeDevicePref('tdz.push.device', null);
        await removePushDevice(myId);
        await load();
      })
      .catch(() => undefined); // asked again with the next list
    return () => {
      stale = true;
    };
  }, [info, myId, busy, load]);

  async function enable() {
    if (!info) return;
    setBusy('enable');
    setNote(null);
    try {
      const subscription = await subscribeThisDevice(info.publicKey);
      const device = await addPushDevice(subscription, deviceLabel(facts));
      writeDevicePref('tdz.push.device', device.id);
      await load();
      setNote({ tone: 'ok', text: 'This device is subscribed. Send a test to see one arrive.' });
    } catch (err) {
      setNote({ tone: 'error', text: err instanceof PushRefused ? err.message : 'The server did not take the subscription — ' + errorText(err) });
    }
    setBusy(null);
  }

  async function test(device: PushDevice) {
    setBusy('test:' + device.id);
    setNote(null);
    try {
      await sendTestPush(device.id);
      setNote({ tone: 'ok', text: 'Test sent to ' + device.label + '. It should arrive within a few seconds; if it does not, “last attempt failed” below says why.' });
      window.setTimeout(() => void load(), AFTER_TEST_MS);
    } catch (err) {
      setNote({ tone: 'error', text: 'The test was not sent — ' + errorText(err) });
    }
    await load();
    setBusy(null);
  }

  async function remove(device: PushDevice) {
    setBusy('remove:' + device.id);
    setNote(null);
    try {
      await removePushDevice(device.id);
      if (device.id === myId) {
        writeDevicePref('tdz.push.device', null);
        // the server has forgotten it either way; a browser that cannot let go only keeps a subscription nobody sends to
        await unsubscribeThisDevice().catch(() => undefined);
      }
    } catch (err) {
      setNote({ tone: 'error', text: 'Not removed — ' + errorText(err) });
    }
    await load();
    setBusy(null);
  }

  const mine = info?.devices.find((d) => d.id === myId) ?? null;
  return (
    <div className="sig__push">
      <div className="sig__here-row">
        <div className="sig__here-text">
          <span className="sig__label">This device</span>
          <span className="sig__hint">
            {mine
              ? 'Push is on: the server sends this device a message when a session wants you, with the tab closed or the phone asleep.'
              : 'A push message reaches this device with the tab closed or the phone asleep. It carries the session’s name and what it said.'}
          </span>
        </div>
        {ready && !mine && (
          <Button variant="primary" onClick={() => void enable()} busy={busy === 'enable'} disabled={!info || busy !== null}>
            {busy === 'enable' ? 'Asking the browser…' : 'Enable push'}
          </Button>
        )}
        {mine && <span className="tag sig__on">on</span>}
      </div>
      {!ready && <Obstacle facts={facts} />}
      {note && (
        <p className={'sig__note sig__note--' + note.tone} role={note.tone === 'error' ? 'alert' : 'status'}>
          {note.text}
        </p>
      )}

      <h4 className="sig__head">Devices</h4>
      {!online && !info ? (
        <p className="sig__none">Not known while the server cannot be reached.</p>
      ) : loadError && !info ? (
        <p className="sig__none" role="alert">
          Could not read the list — {loadError}
        </p>
      ) : !info ? (
        <div className="sig__skeleton skeleton" role="status" aria-label="Reading the device list" />
      ) : info.devices.length === 0 ? (
        <p className="sig__none">No device is subscribed yet.</p>
      ) : (
        <ul className="sig__devices">
          {info.devices.map((device) => (
            <DeviceRow key={device.id} device={device} mine={device.id === myId} now={now} busy={busy} onTest={() => void test(device)} onRemove={() => void remove(device)} />
          ))}
        </ul>
      )}
    </div>
  );
}
