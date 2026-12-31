import type { UsageCli } from '../../../../shared/api.ts';
import { ServerSwitch } from '../ServerSwitch.tsx';

const HINTS: { cli: UsageCli; label: string; hint: string }[] = [
  { cli: 'claude', label: 'Claude Code', hint: 'Runs claude -p "/usage" for a few seconds. It uses no tokens.' },
  { cli: 'codex', label: 'Codex', hint: 'Starts codex app-server for a moment and asks it for the rate limits.' },
];

/** Settings.usage: may TDZ ask a CLI how much of its limits is used? */
export function UsageSettings() {
  return (
    <div className="accent-steel">
      {HINTS.map(({ cli, label, hint }) => (
        <ServerSwitch key={cli} label={label} hint={hint} read={(s) => s.usage[cli]} write={(on, s) => ({ usage: { ...s.usage, [cli]: on } })} />
      ))}
    </div>
  );
}
