// CONTEXT SETTINGS on the Agents page, folded away until asked for: which file names count as
// instructions, which folders hold skills and knowledge bases, how deep to look below a root,
// and where each CLI keeps its user-level ("global") context. Edits are a draft until SAVE.
import { useEffect, useId, useState } from 'react';
import type { FormEvent } from 'react';
import { DEFAULT_CONTEXT_SETTINGS } from '../../../../shared/api.ts';
import type { CliName, ContextSettings } from '../../../../shared/api.ts';
import { errorText, getContextSettings, putContextSettings } from '../../api.ts';
import { Button } from '../Button.tsx';
import { TextField } from '../TextField.tsx';
import { useToast } from '../Toaster.tsx';
import './ContextSettingsPanel.css';

const CLIS: CliName[] = ['claude', 'codex', 'opencode'];
/** The range the contract gives ContextSettings.scanDepth. */
const MIN_DEPTH = 1;
const MAX_DEPTH = 8;
const same = (a: ContextSettings, b: ContextSettings) => JSON.stringify(a) === JSON.stringify(b);
/** A fresh copy, so a draft never shares arrays with the shipped defaults. */
const defaults = (): ContextSettings => JSON.parse(JSON.stringify(DEFAULT_CONTEXT_SETTINGS)) as ContextSettings;

export type ContextSettingsPanelProps = {
  /** Folded away or not; the page owns this, because a tree's "change" opens the panel too. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What counts as an agent may have changed: scan again. Gets what the server stored. */
  onSaved: (settings: ContextSettings) => void;
};

export function ContextSettingsPanel({ open, onOpenChange, onSaved }: ContextSettingsPanelProps) {
  const bodyId = useId();
  const notify = useToast();
  const [saved, setSaved] = useState<ContextSettings | null>(null);
  const [draft, setDraft] = useState<ContextSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // read when first opened, not with the page: most visits never look in here
  useEffect(() => {
    if (!open || saved) return;
    const aborter = new AbortController();
    setLoadError(null);
    getContextSettings(aborter.signal)
      .then((s) => {
        setSaved(s);
        setDraft(s);
      })
      .catch((err: unknown) => {
        if (!aborter.signal.aborted) setLoadError(errorText(err));
      });
    return () => aborter.abort();
  }, [open, saved, attempt]);

  const dirty = saved !== null && draft !== null && !same(saved, draft);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !dirty || saving) return;
    setSaving(true);
    setError(null);
    try {
      const next = await putContextSettings(draft);
      setSaved(next);
      setDraft(next);
      notify('Context settings saved; the folders are being read again', 'info');
      onSaved(next);
    } catch (err) {
      setError(errorText(err));
    }
    setSaving(false);
  }

  const set = (patch: Partial<ContextSettings>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  return (
    <section className={'ctxset' + (open ? ' is-open' : '')}>
      <button type="button" className="ctxset__toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => onOpenChange(!open)}>
        <span className="ctxset__mark" aria-hidden="true">
          {open ? '−' : '+'}
        </span>
        <span className="ctxset__title">Context settings</span>
        <span className="jp" aria-hidden="true">
          設定
        </span>
        <span className="ctxset__sum">what counts as instructions, skills and a knowledge base; where the CLIs keep their own</span>
      </button>
      {open && (
        <div className="ctxset__body" id={bodyId}>
          {loadError && (
            <p className="ctxset__error" role="alert">
              Could not read the settings — {loadError}{' '}
              <Button size="sm" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </Button>
            </p>
          )}
          {!draft && !loadError && <div className="ctxset__skeleton skeleton" role="status" aria-label="Reading the settings" />}
          {draft && (
            <form className="ctxset__form" onSubmit={(e) => void save(e)}>
              <div className="ctxset__grid">
                <ListField label="Instruction names" hint="Files with these names, directly in a folder, are its instructions. The first is preferred when TDZ creates one." placeholder="AGENTS.md" items={draft.instructionNames} onChange={(instructionNames) => set({ instructionNames })} />
                <ListField label="Skills folders" hint="Where a folder keeps its skills (each skill a folder with a SKILL.md), relative to it." placeholder=".claude/skills" items={draft.skillDirs} onChange={(skillDirs) => set({ skillDirs })} />
                <ListField label="Knowledge-base folders" hint="A folder with one of these names, directly in a root or an agent, is its knowledge base (the Archive)." placeholder="kb" items={draft.kbDirs} onChange={(kbDirs) => set({ kbDirs })} />
              </div>

              <div className="ctxset__depth field">
                <span className="field__label" id={bodyId + '-depth'}>
                  Scan depth
                </span>
                <div className="ctxset__stepper" role="group" aria-labelledby={bodyId + '-depth'}>
                  <button type="button" onClick={() => set({ scanDepth: Math.max(MIN_DEPTH, draft.scanDepth - 1) })} disabled={draft.scanDepth <= MIN_DEPTH} aria-label="One level less">
                    −
                  </button>
                  <output className="mono" aria-live="polite">
                    {draft.scanDepth}
                  </output>
                  <button type="button" onClick={() => set({ scanDepth: Math.min(MAX_DEPTH, draft.scanDepth + 1) })} disabled={draft.scanDepth >= MAX_DEPTH} aria-label="One level more">
                    +
                  </button>
                </div>
                <p className="field__hint">How many folders below a root TDZ looks for agents ({MIN_DEPTH}–{MAX_DEPTH}); anything deeper is not listed. Deeper takes longer on big folders.</p>
              </div>

              <div className="ctxset__clis">
                <span className="field__label">Global locations</span>
                <p className="field__hint">Where each CLI keeps the context every one of its sessions gets, whatever the folder. Shown as the last level of every cascade.</p>
                {CLIS.map((cli) => (
                  <div key={cli} className={'ctxset__cli agent-' + cli}>
                    <span className="ctxset__cli-name">{cli}</span>
                    <TextField label="Instructions file" value={draft.clis[cli].instructions} onChange={(e) => set({ clis: { ...draft.clis, [cli]: { ...draft.clis[cli], instructions: e.target.value } } })} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={300} />
                    <TextField label="Skills folder" value={draft.clis[cli].skills} onChange={(e) => set({ clis: { ...draft.clis, [cli]: { ...draft.clis[cli], skills: e.target.value } } })} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={300} />
                  </div>
                ))}
              </div>

              {error && (
                <p className="ctxset__error" role="alert">
                  {error}
                </p>
              )}
              <div className="ctxset__foot">
                <Button onClick={() => setDraft(defaults())} disabled={same(draft, DEFAULT_CONTEXT_SETTINGS)} title="Fill in TDZ's defaults; nothing changes until you save">
                  Reset to defaults
                </Button>
                <span className="ctxset__spacer" />
                {dirty && (
                  <Button onClick={() => setDraft(saved)} disabled={saving}>
                    Discard
                  </Button>
                )}
                <Button variant="primary" type="submit" disabled={!dirty} busy={saving}>
                  Save
                </Button>
              </div>
            </form>
          )}
        </div>
      )}
    </section>
  );
}

/** An ordered list of short names: each with "earlier" and "remove", and a box to add one. */
function ListField({ label, hint, placeholder, items, onChange }: { label: string; hint: string; placeholder: string; items: string[]; onChange: (items: string[]) => void }) {
  const [adding, setAdding] = useState('');
  const value = adding.trim();
  const canAdd = value !== '' && !items.includes(value);

  function add() {
    if (!canAdd) return;
    onChange([...items, value]);
    setAdding('');
  }
  const moveUp = (i: number) => onChange(items.map((item, at) => (at === i - 1 ? items[i]! : at === i ? items[i - 1]! : item)));

  return (
    <div className="ctxlist field">
      <span className="field__label">{label}</span>
      <ul className="ctxlist__items">
        {items.map((item, i) => (
          <li key={item} className="ctxlist__item">
            <span className="ctxlist__name mono">{item}</span>
            {i > 0 && (
              <button type="button" className="ctxlist__btn" onClick={() => moveUp(i)} aria-label={'Move ' + item + ' earlier'} title="Earlier in the order">
                ↑
              </button>
            )}
            <button type="button" className="ctxlist__btn ctxlist__btn--remove" onClick={() => onChange(items.filter((_, at) => at !== i))} disabled={items.length === 1} aria-label={'Remove ' + item} title={items.length === 1 ? 'At least one is needed' : 'Remove'}>
              ×
            </button>
          </li>
        ))}
      </ul>
      <div className="ctxlist__add">
        <input
          className="ctxlist__input mono"
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault(); // add to the list; do not submit the whole form
            add();
          }}
          placeholder={placeholder}
          aria-label={'Add to ' + label.toLowerCase()}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={100}
        />
        <button type="button" className="ctxlist__btn ctxlist__btn--add" onClick={add} disabled={!canAdd} aria-label={'Add ' + (value || 'a name') + ' to ' + label.toLowerCase()}>
          Add
        </button>
      </div>
      <p className="field__hint">{hint}</p>
    </div>
  );
}
