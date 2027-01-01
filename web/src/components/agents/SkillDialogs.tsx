// The two small sheets about skills on an agent's page: NEW SKILL in a level (with the exact list
// of what will be created, which is also what is sent), and COPY TO… another level of the cascade
// or another agent.
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { AbsPath, AgentSummary, ContextLevel, Skill } from '../../../../shared/api.ts';
import { errorText } from '../../api.ts';
import { filterAgents, hasSkillNamed, isValidSkillName, joinPath, levelLabel } from '../../lib/agents.ts';
import { useQuiet, useWords } from '../../hooks/useTheme.ts';
import { Button } from '../Button.tsx';
import { Modal } from '../Modal.tsx';
import { TextField } from '../TextField.tsx';
import './AgentDialogs.css';

/** "THIS AGENT · neon", "ROOT · agents", "GLOBAL · claude". */
function useLevelTitle(): (level: ContextLevel, index: number) => string {
  const words = useWords();
  return (level, index) => {
    const label = levelLabel(level, index);
    return words(label.role) + ' · ' + label.name;
  };
}

export function NewSkillDialog({ level, index, onCreate, onClose }: { level: ContextLevel; /** its position in the cascade */ index: number; onCreate: (name: string, description: string) => Promise<void>; onClose: () => void }) {
  const levelTitle = useLevelTitle();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();
  const problem = trimmed === '' ? null : !isValidSkillName(trimmed) ? 'Letters, digits, - and _ only (up to 64)' : hasSkillNamed(level, trimmed) ? 'There is already a skill with this name here' : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || trimmed === '' || problem) return;
    setBusy(true);
    setError(null);
    try {
      await onCreate(trimmed, description.trim());
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <Modal
      title="New skill"
      jp="新しいスキル"
      accent="pink"
      kind="alert"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="newskill-form" disabled={trimmed === '' || problem !== null} busy={busy}>
            Create
          </Button>
        </>
      }
    >
      <form id="newskill-form" className="adlg" onSubmit={(e) => void submit(e)}>
        <p className="dim adlg__small">
          A skill of <strong>{levelTitle(level, index)}</strong>: a folder named after it with a SKILL.md from a short template.
        </p>
        <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} error={problem ?? undefined} placeholder="code-review" autoComplete="off" autoCapitalize="off" spellCheck={false} data-autofocus maxLength={64} />
        <TextField label="Description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="When to use it, in one line" hint="Goes into the front matter of SKILL.md; the CLIs show it when they pick a skill." maxLength={200} />
        <div className="adlg__plan" aria-label="What will be created">
          <span className="adlg__plan-title">Will be created</span>
          {trimmed === '' || problem !== null ? (
            <span className="adlg__plan-note">{trimmed === '' ? 'Type a name to see the files.' : 'Nothing, with this name — see the field above.'}</span>
          ) : (
            <ul className="mono">
              <li>
                <span className="adlg__plan-what">{joinPath(joinPath(joinPath(level.display, level.newSkill.via), trimmed), 'SKILL.md')}</span>
                <span className="adlg__plan-note">the skill, with its folders where they are not there yet</span>
              </li>
              {/* only when this is the level's first skills folder: the root's own links to its skills folder, repeated here */}
              {level.newSkill.links.map((link) => (
                <li key={link.name}>
                  <span className="adlg__plan-what">
                    {joinPath(level.display, link.name)} → {link.target}
                  </span>
                  <span className="adlg__plan-note">a link, as the root has it, so a CLI that looks there finds the skill too</span>
                </li>
              ))}
            </ul>
          )}
          <span className="adlg__plan-foot">Nothing else. An existing file is never overwritten.</span>
        </div>
        {error && (
          <p className="adlg__error" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}

export type CopySkillDialogProps = {
  skill: Skill;
  /** The level the skill is in. */
  from: ContextLevel;
  /** The whole cascade of the page's agent. */
  levels: ContextLevel[];
  /** Every agent TDZ knows, for "another agent". */
  agents: AgentSummary[];
  /** Copies into that folder; the dialog shows a failure and stays open. */
  onCopy: (toLevelDir: AbsPath, label: string) => Promise<void>;
  onClose: () => void;
};

/** Above this many other agents the list gets a search box. */
const SEARCH_FROM = 8;

export function CopySkillDialog({ skill, from, levels, agents, onCopy, onClose }: CopySkillDialogProps) {
  const levelTitle = useLevelTitle();
  const quiet = useQuiet();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<AbsPath | null>(null);
  const [error, setError] = useState<string | null>(null);

  const inCascade = new Set(levels.map((l) => l.dir));
  const others = agents.filter((a) => !inCascade.has(a.path));
  const shown = filterAgents(others, query);

  async function copy(dir: AbsPath, label: string) {
    if (busy) return;
    setBusy(dir);
    setError(null);
    try {
      await onCopy(dir, label);
    } catch (err) {
      setError(errorText(err));
      setBusy(null);
    }
  }

  return (
    <Modal title={'Copy ' + skill.name + ' to…'} jp="コピー" accent="pink" onClose={onClose} footer={<Button onClick={onClose}>Cancel</Button>}>
      <div className="adlg">
        <p className="dim adlg__small">The whole skill folder is copied; the original stays where it is. A folder that already has a skill of this name is not overwritten. Where it is a folder's first skill, the root's links to its skills folder (such as .claude/skills) are made there too.</p>
        {error && (
          <p className="adlg__error" role="alert">
            {error}
          </p>
        )}
        <section className="adlg__section" aria-label="This cascade">
          <h3 className="adlg__group">This cascade</h3>
          <ul className="adlg__targets">
            {levels.map((level, i) => {
              const here = level.dir === from.dir;
              const has = !here && hasSkillNamed(level, skill.name);
              return (
                <li key={level.dir + (level.cli ?? '')}>
                  <button type="button" className="adlg__target" disabled={here || has || busy !== null} onClick={() => void copy(level.dir, levelTitle(level, i))}>
                    <span className="adlg__target-name">{levelTitle(level, i)}</span>
                    <span className="adlg__target-path mono">
                      {here ? 'it is here' : has ? 'already has one called ' + skill.name : level.display}
                      {/* its first skills folder: the server repeats the root's links to its skills folder there */}
                      {!here && !has && level.newSkill.links.map((link) => ' · also makes ' + link.name + ' → ' + link.target)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
        {others.length > 0 && (
          <section className="adlg__section" aria-label="Another agent">
            <h3 className="adlg__group">Another agent</h3>
            {others.length > SEARCH_FROM && <TextField label="Find an agent" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="name or folder" autoComplete="off" autoCapitalize="off" spellCheck={false} />}
            {shown.length === 0 ? (
              <p className="dim adlg__small">No agent matches.</p>
            ) : (
              <ul className="adlg__targets">
                {shown.map((a) => (
                  <li key={a.path}>
                    <button type="button" className="adlg__target" disabled={busy !== null} onClick={() => void copy(a.path, a.name)}>
                      <span className="adlg__target-name" style={quiet ? undefined : { color: a.color }}>
                        {a.name}
                      </span>
                      <span className="adlg__target-path mono">{a.display}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </Modal>
  );
}
