import { useState } from 'react';
import type { UsageChoice, UsageCli } from '../../../../shared/api.ts';
import { useServerLink } from '../../hooks/useServerLink.ts';
import { CLI_NAME } from '../../lib/usage.ts';
import { useAccounts } from '../../stores/accounts.ts';
import { useServerSettings } from '../../stores/settings.tsx';
import { useUsage } from '../../stores/usage.ts';
import { Choice } from '../Choice.tsx';

const CLIS: readonly UsageCli[] = ['claude', 'codex'];
const CHOICES: { choice: UsageChoice; label: string }[] = [
  { choice: 'auto', label: 'Automatic' },
  { choice: 'always', label: 'Always' },
  { choice: 'never', label: 'Never' },
];

function UsageSetting({ cli }: { cli: UsageCli }) {
  const online = useServerLink().status === 'online';
  const { settings, error, saving, patch } = useServerSettings();
  const usage = useUsage();
  const added = useAccounts().some((account) => account.cli === cli && account.folder !== null);
  const [refused, setRefused] = useState<string | null>(null);
  const chosen = settings?.usage[cli] ?? null;

  function words(): string {
    if (refused) return 'Not changed: ' + refused;
    if (chosen === null) return !online ? 'Not known while the server cannot be reached.' : error ? 'Could not read the setting: ' + error : '';
    if (chosen === 'always') return 'Shown, used or not.';
    if (chosen === 'never') return 'Not shown, and never asked.';
    const now = usage && (usage.accounts.some((account) => account.cli === cli) ? ' Now: shown.' : ' Now: hidden.');
    if (added) return 'Shown, because you added an account.';
    return 'Shown if you started a session with it in the last 30 days, or one still runs.' + (now ?? '');
  }
  return (
    <Choice
      label={CLI_NAME[cli]}
      hint={words()}
      choices={CHOICES}
      chosen={chosen}
      disabled={saving}
      onChoose={(choice) => void patch({ usage: { ...settings!.usage, [cli]: choice } }).then(setRefused)}
    />
  );
}

/** Settings.usage: which CLIs are in the usage display, and are asked for it. */
export function UsageSettings() {
  return (
    <div className="choices">
      {CLIS.map((cli) => (
        <UsageSetting key={cli} cli={cli} />
      ))}
    </div>
  );
}
