// The list of launch profiles on the SYSTEM page: what each one runs, with add / edit / delete.
import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { useWords } from '../hooks/useTheme.ts';
import type { AgentKind, Profile, ProfileInput } from '../../../shared/api.ts';
import { accountCliOf } from '../../../shared/command.ts';
import { createProfile, deleteProfile, errorText, listProfiles, updateProfile } from '../api.ts';
import { accountsOf, colorStyle } from '../lib/accounts.ts';
import { useAccounts } from '../stores/accounts.ts';
import { AgentTag } from './AgentTag.tsx';
import { Button } from './Button.tsx';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { TextField } from './TextField.tsx';
import './ProfilesEditor.css';

const KINDS: AgentKind[] = ['claude', 'codex', 'opencode', 'shell', 'custom'];
const BLANK: ProfileInput = { name: '', agent: 'custom', command: '', account: null };

/** The add / edit form. Saving is the caller's job; this only collects and checks the fields. */
function ProfileForm({ initial, submitLabel, onSubmit, onCancel }: { initial: ProfileInput; submitLabel: string; onSubmit: (input: ProfileInput) => Promise<void>; onCancel: () => void }) {
  const words = useWords();
  const kindLabelId = useId();
  const accountLabelId = useId();
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const accounts = accountsOf(useAccounts(), accountCliOf(draft.command.trim(), draft.agent));
  const kept = accounts.find((account) => account.id === draft.account) ?? null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSubmit({ ...draft, name: draft.name.trim(), command: draft.command.trim(), account: kept?.id ?? null });
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  }

  return (
    <form className="pform" aria-label={initial.name ? 'Edit profile ' + initial.name : 'New profile'} onSubmit={(e) => void submit(e)}>
      <TextField label="Name" autoFocus value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={60} required autoComplete="off" spellCheck={false} placeholder="claude (resume)" />
      <div className="field">
        <span className="field__label" id={kindLabelId}>
          Agent kind
        </span>
        <div className="pform__kinds" role="radiogroup" aria-labelledby={kindLabelId}>
          {KINDS.map((kind) => (
            <button key={kind} type="button" role="radio" aria-checked={draft.agent === kind} className={'pform__kind agent-' + kind + (draft.agent === kind ? ' is-selected' : '')} onClick={() => setDraft({ ...draft, agent: kind })}>
              {kind}
            </button>
          ))}
        </div>
        <p className="field__hint">Sets the color, and which commands the fake agents stand in for.</p>
      </div>
      <TextField
        label="Command"
        prefix="$"
        value={draft.command}
        onChange={(e) => setDraft({ ...draft, command: e.target.value })}
        maxLength={500}
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        placeholder="claude -r"
        hint="Run through your login shell in the chosen folder. Leave empty for a plain shell."
      />
      {accounts.length > 1 && (
        <div className="field">
          <span className="field__label" id={accountLabelId}>
            Account
          </span>
          <div className="pform__kinds" role="radiogroup" aria-labelledby={accountLabelId}>
            {[null, ...accounts].map((account) => (
              <button key={account?.id ?? ''} type="button" role="radio" aria-checked={kept === account} className={'pform__kind agent-' + (account?.cli ?? 'shell') + (kept === account ? ' is-selected' : '')} style={colorStyle(account?.color ?? null)} onClick={() => setDraft({ ...draft, account: account?.id ?? null })}>
                {account?.name ?? 'Any'}
              </button>
            ))}
          </div>
          <p className="field__hint">{`What ${words('NEW SESSION')} begins with when this profile is picked. Any: the one used last.`}</p>
        </div>
      )}
      {error && (
        <p className="pform__error" role="alert">
          {error}
        </p>
      )}
      <div className="pform__buttons">
        <Button size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={saving || draft.name.trim() === ''}>
          {saving ? 'Saving…' : submitLabel}
        </Button>
      </div>
    </form>
  );
}

export function ProfilesEditor() {
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** id of the profile being edited, 'new' for the add form, null for none */
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Profile | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const aborter = new AbortController();
    setError(null);
    listProfiles(aborter.signal)
      .then(setProfiles)
      .catch((err: unknown) => {
        if (!aborter.signal.aborted) setError(errorText(err));
      });
    return () => aborter.abort();
  }, [attempt]);

  const sorted = profiles ? [...profiles].sort((a, b) => a.sort - b.sort) : [];

  async function save(id: string | null, input: ProfileInput) {
    const saved = id === null ? await createProfile(input) : await updateProfile(id, input);
    setProfiles((prev) => (prev === null ? [saved] : prev.some((p) => p.id === saved.id) ? prev.map((p) => (p.id === saved.id ? saved : p)) : [...prev, saved]));
    setEditing(null);
  }
  async function remove(profile: Profile) {
    setDeleting(null);
    try {
      await deleteProfile(profile.id);
      setProfiles((prev) => prev?.filter((p) => p.id !== profile.id) ?? null);
    } catch (err) {
      setError('Could not delete ' + profile.name + ' — ' + errorText(err));
    }
  }

  return (
    <div className="profed">
      {error && (
        <div className="pform__error" role="alert">
          <span>{error}</span>
          {profiles === null && (
            <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </Button>
          )}
        </div>
      )}
      {profiles === null && !error && <p className="dim cursor">loading</p>}

      <ul className="profed__list">
        {sorted.map((p) =>
          editing === p.id ? (
            <li key={p.id} className="profed__editing">
              <ProfileForm initial={{ name: p.name, agent: p.agent, command: p.command, account: p.account }} submitLabel="Save" onSubmit={(input) => save(p.id, input)} onCancel={() => setEditing(null)} />
            </li>
          ) : (
            <li key={p.id} className={'profed__row agent-' + p.agent}>
              <div className="profed__what">
                <span className="profed__name">{p.name}</span>
                <AgentTag agent={p.agent} account={p.account} />
                {p.builtin && <span className="tag tag--dim">builtin</span>}
                <code className="profed__cmd">{p.command === '' ? 'login shell' : '$ ' + p.command}</code>
              </div>
              <div className="profed__actions">
                <Button size="sm" onClick={() => setEditing(p.id)} aria-label={'Edit profile ' + p.name}>
                  Edit
                </Button>
                {!p.builtin && (
                  <Button size="sm" variant="danger" onClick={() => setDeleting(p)} aria-label={'Delete profile ' + p.name}>
                    Delete
                  </Button>
                )}
              </div>
            </li>
          ),
        )}
      </ul>

      {editing === 'new' ? (
        <div className="profed__editing">
          <ProfileForm initial={BLANK} submitLabel="Add profile" onSubmit={(input) => save(null, input)} onCancel={() => setEditing(null)} />
        </div>
      ) : (
        profiles !== null && (
          <Button variant="primary" size="sm" onClick={() => setEditing('new')} className="profed__add">
            + Add profile
          </Button>
        )
      )}

      {deleting && (
        <ConfirmDialog title="Delete profile" confirmLabel="Delete" onCancel={() => setDeleting(null)} onConfirm={() => void remove(deleting)}>
          <p>
            Remove the profile <strong className="mono">{deleting.name}</strong>? Sessions already started from it keep running.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}
