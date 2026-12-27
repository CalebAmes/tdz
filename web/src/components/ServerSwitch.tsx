import { useState } from 'react';
import type { ReactNode } from 'react';
import type { Settings } from '../../../shared/api.ts';
import { useServerLink } from '../hooks/useServerLink.ts';
import { useServerSettings } from '../stores/settings.tsx';
import { Toggle } from './Toggle.tsx';

export type ServerSwitchProps = {
  label: ReactNode;
  /** What the setting does, in a line. */
  hint: ReactNode;
  /** The switch's position in the server's settings. */
  read: (settings: Settings) => boolean;
  /** The change to send for a new position (a nested group is sent whole, so it is built from the current settings). */
  write: (on: boolean, settings: Settings) => Partial<Settings>;
  /** Why it cannot be used right now (tmux is not installed, …); shown instead of the hint. */
  unavailable?: string | null;
};

/**
 * A switch for one of the server's settings (Settings in shared/api.ts). It shows the stored
 * value; a change the server refuses snaps back and says why. Until the server has said what the
 * value is (or while it cannot be reached) the switch shows no position: "off" would be a claim.
 */
export function ServerSwitch({ label, hint, read, write, unavailable = null }: ServerSwitchProps) {
  const online = useServerLink().status === 'online';
  const { settings, error, saving, patch } = useServerSettings();
  const [refused, setRefused] = useState<string | null>(null);

  async function change(on: boolean) {
    if (!settings) return;
    setRefused(await patch(write(on, settings)));
  }

  const words = refused
    ? 'Not changed — ' + refused
    : settings === null
      ? error && online
        ? 'Could not read the setting — ' + error
        : online
          ? hint
          : 'Not known while the server cannot be reached.'
      : (unavailable ?? hint);
  return <Toggle checked={settings ? read(settings) : null} onChange={(on) => void change(on)} disabled={saving || (unavailable !== null && settings !== null && !read(settings))} label={label} hint={words} />;
}
