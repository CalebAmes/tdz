// One level of the cascade as a card: the folder (or a CLI's global place), and what it hands
// down — instructions under all their names, skills, a knowledge base — each with the things
// that can be done to it right there.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { AbsPath, CliName, ContextLevel, InstructionDoc, Skill } from '../../../../shared/api.ts';
import { errorText, readFile } from '../../api.ts';
import { cliReads, docNames, filePagePath, firstLines, formatBytes, joinPath, levelLabel } from '../../lib/agents.ts';
import { archiveSourcePath } from '../../lib/kb.ts';
import { Button } from '../Button.tsx';
import { useWords } from '../../hooks/useTheme.ts';
import { PathText } from './PathText.tsx';

const OUTSIDE = 'read-only: it is a link leading outside the folders TDZ looks after';
/** How much of an instructions file a peek shows. */
const PEEK_LINES = 14;

export type CascadeLevelProps = {
  level: ContextLevel;
  /** Its position in AgentDetail.levels. */
  index: number;
  /** The card's DOM id, so the trail above the chain can jump to it. */
  id?: string;
  /** The page's agent is itself a registered root (its own level then carries the ROOT tag too). */
  agentIsRoot: boolean;
  /** The agent whose page this is (the editor's BACK returns to it). */
  agentPath: AbsPath;
  /** Instruction files this level could be given when it has none, the preferred name first. */
  creatable: { name: string; path: AbsPath }[];
  /** The page of this folder itself, when it is another agent folder below a root. */
  openTo?: string;
  /** The CLI the agent is started with, when that is known: documents it does not read in a folder are marked. */
  cli: CliName | null;
  /** A few words after the name ("this agent's CLI"). */
  remark?: string;
  /** Which accounts do not have what is shown here. */
  aside?: string;
  /** Drawn back: a global level of a CLI this agent is not started with. */
  muted?: boolean;
  /** A request is under way: hold the buttons. */
  busy: boolean;
  onLink: (doc: InstructionDoc, name: string) => void;
  onNewSkill: () => void;
  onCopySkill: (skill: Skill) => void;
  onDeleteSkill: (skill: Skill) => void;
  onCreateKb: () => void;
};

export function CascadeLevel({ level, index, id, agentIsRoot, agentPath, creatable, openTo, cli, remark, aside, muted, busy, onLink, onNewSkill, onCopySkill, onDeleteSkill, onCreateKb }: CascadeLevelProps) {
  const label = levelLabel(level, index, agentIsRoot);
  const words = useWords();
  const tone = label.role === 'THIS AGENT' ? 'own' : label.role === 'ROOT' ? 'root' : label.role === 'GLOBAL' ? 'global' : 'parent';
  // a name that is taken by a link leading nowhere cannot be created
  const free = creatable.filter((c) => !level.brokenLinks.some((b) => b.name === c.name));
  const first = free[0];
  // a CLI's own global file is what that CLI reads by definition; only folders are judged
  const judge = level.kind === 'global' ? null : cli;
  return (
    <article id={id} className={'clevel clevel--' + tone + (level.cli ? ' agent-' + level.cli : '') + (muted ? ' is-muted' : '')} aria-label={label.role + ' ' + label.name}>
      <header className="clevel__head">
        <span className="clevel__role">{words(label.role)}</span>
        <h3 className="clevel__name">{label.name}</h3>
        {label.alsoRoot && <span className="tag">root</span>}
        {remark && <span className="clevel__remark">{remark}</span>}
        {aside && <span className="clevel__remark">{aside}</span>}
        <PathText path={level.display} className="clevel__path" />
        {openTo && (
          <Link to={openTo} className="clevel__open">
            Open ›
          </Link>
        )}
      </header>

      <div className="clevel__body">
        <section className="clevel__part" aria-label="Instructions">
          <h4 className="clevel__part-title">Instructions</h4>
          {(level.instructions.length > 0 || level.brokenLinks.length > 0) && (
            <ul className="clevel__list">
              {level.instructions.map((doc) => (
                <DocRow key={doc.path + doc.names.join()} doc={doc} level={level} agentPath={agentPath} cli={judge} busy={busy} onLink={onLink} />
              ))}
              {level.brokenLinks.map((b) => (
                <li key={b.name} className="cdoc cdoc--broken" title="A link that leads nowhere: a CLI reading this name gets nothing">
                  <span className="cdoc__names mono">
                    {b.name} → {b.target}
                  </span>
                  <span className="clevel__warn">broken link</span>
                </li>
              ))}
            </ul>
          )}
          {level.instructions.length === 0 && (
            <div className="clevel__none">
              {level.brokenLinks.length === 0 && <span className="dim">None here.</span>}
              {first && (
                <Link to={filePagePath(first.path, agentPath)} className="clevel__quiet">
                  + create {first.name}
                </Link>
              )}
              {free.slice(1).map((c) => (
                <Link key={c.name} to={filePagePath(c.path, agentPath)} className="clevel__quiet clevel__quiet--alt">
                  or {c.name}
                </Link>
              ))}
            </div>
          )}
        </section>

        <section className="clevel__part" aria-label="Skills">
          <h4 className="clevel__part-title">
            Skills
            {level.skills.length > 0 && <span className="clevel__count">{level.skills.length}</span>}
          </h4>
          {level.skills.length > 0 && (
            <ul className="clevel__list">
              {level.skills.map((skill) => (
                <SkillRow key={skill.dir} skill={skill} agentPath={agentPath} busy={busy} onCopy={() => onCopySkill(skill)} onDelete={() => onDeleteSkill(skill)} />
              ))}
            </ul>
          )}
          <div className="clevel__none">
            {level.skills.length === 0 && <span className="dim">None here.</span>}
            <button type="button" className="clevel__quiet" onClick={onNewSkill} disabled={busy}>
              + new skill
            </button>
          </div>
        </section>

        {/* a CLI's global place has no knowledge base; a folder may */}
        {level.kind !== 'global' && (
          <section className="clevel__part clevel__part--kb" aria-label="Knowledge base">
            <h4 className="clevel__part-title">Knowledge base</h4>
            {level.kb ? (
              <Link to={archiveSourcePath(level.kb.id)} className="clevel__kb">
                <span className="clevel__kb-path mono">{level.kb.display}</span>
                <span className="clevel__kb-docs">
                  {level.kb.docs} {level.kb.docs === 1 ? 'document' : 'documents'}
                </span>
                <span className="clevel__kb-go">Open in the Archive ›</span>
              </Link>
            ) : (
              <div className="clevel__none">
                <span className="dim">None here.</span>
                <button type="button" className="clevel__quiet" onClick={onCreateKb} disabled={busy}>
                  + create one
                </button>
              </div>
            )}
          </section>
        )}
      </div>
    </article>
  );
}

/** One instructions document: every name it goes by (links marked with an arrow), its size, EDIT, and the names it could also get. */
function DocRow({ doc, level, agentPath, cli, busy, onLink }: { doc: InstructionDoc; level: ContextLevel; agentPath: AbsPath; /** the CLI to judge by, if any */ cli: CliName | null; busy: boolean; onLink: (doc: InstructionDoc, name: string) => void }) {
  const { names, elsewhere } = docNames(doc, level.dir);
  const main = names[0];
  const [peeking, setPeeking] = useState(false);
  return (
    <li className="cdoc">
      <div className="cdoc__text">
        <span className="cdoc__names mono">
          {names.map((n, i) => (
            <span key={n.name} className="cdoc__name-wrap">
              {i > 0 && <span className="cdoc__sep"> · </span>}
              {doc.editable ? (
                <Link to={filePagePath(n.path, agentPath)} className={'cdoc__name' + (n.link ? ' is-link' : '')} title={n.link ? n.name + ' is a link; editing it changes the file it leads to' : 'Edit ' + n.name}>
                  {n.name}
                  {n.link && <span aria-label="(a link)"> →</span>}
                </Link>
              ) : (
                <span className={'cdoc__name' + (n.link ? ' is-link' : '')}>
                  {n.name}
                  {n.link && ' →'}
                </span>
              )}
            </span>
          ))}
        </span>
        <span className="cdoc__facts mono">
          {elsewhere && <span className="cdoc__where">→ {elsewhere} · </span>}
          {formatBytes(doc.size)}
        </span>
        {!doc.editable && <span className="clevel__readonly">{OUTSIDE}</span>}
        {cli && !cliReads(cli, doc) && (
          <span className="clevel__warn" title={cli + ' looks for other file names in a folder; under ' + (doc.names.length === 1 ? 'this name' : 'these names') + ' it gets nothing from here'}>
            not read by {cli}
          </span>
        )}
        {doc.editable &&
          doc.missingNames.map((name) => (
            <button key={name} type="button" className="clevel__quiet" onClick={() => onLink(doc, name)} disabled={busy} title={'Adds ' + name + ' here as a relative link to ' + (main?.name ?? 'this file') + ', so both names read the same text'}>
              + add {name} as a link to {main?.name ?? 'it'}
            </button>
          ))}
      </div>
      {doc.editable && main && (
        <div className="cdoc__actions">
          <button type="button" className="clevel__quiet" aria-expanded={peeking} onClick={() => setPeeking(!peeking)} title="Show the first lines here">
            {peeking ? '− close' : '+ peek'}
          </button>
          <Link to={filePagePath(main.path, agentPath)} className="btn btn--primary btn--sm" aria-label={'Edit ' + main.name + ' of ' + level.display}>
            <span className="btn__label">Edit</span>
          </Link>
        </div>
      )}
      {/* the key reads the text again after a save elsewhere changed the file */}
      {peeking && main && <DocPeek key={doc.mtimeMs} path={main.path} />}
    </li>
  );
}

/** The first lines of an instructions file, read when asked for: what the agent is actually told, without leaving the page. */
function DocPeek({ path }: { path: AbsPath }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const aborter = new AbortController();
    readFile(path, aborter.signal)
      .then((got) => setText(got.content))
      .catch((err: unknown) => {
        if (!aborter.signal.aborted) setError(errorText(err));
      });
    return () => aborter.abort();
  }, [path]);

  if (error) return <p className="cdoc__peek cdoc__peek--error">Could not read it — {error}</p>;
  if (text === null) return <p className="cdoc__peek dim cursor">reading</p>;
  if (text.trim() === '') return <p className="cdoc__peek dim">The file is empty.</p>;
  const { lines, more } = firstLines(text, PEEK_LINES);
  return (
    <pre className="cdoc__peek">
      {lines.join('\n')}
      {more > 0 && <span className="cdoc__peek-more">{'\n… ' + more + (more === 1 ? ' more line' : ' more lines')}</span>}
    </pre>
  );
}

function SkillRow({ skill, agentPath, busy, onCopy, onDelete }: { skill: Skill; agentPath: AbsPath; busy: boolean; onCopy: () => void; onDelete: () => void }) {
  return (
    <li className="cskill">
      <div className="cskill__text">
        <span className="cskill__name mono">{skill.name}</span>
        {skill.description ? <span className="cskill__desc">{skill.description}</span> : <span className="cskill__desc cskill__desc--none">No description (add one to the front matter of SKILL.md).</span>}
        <span className="cskill__facts mono">
          in {skill.via.map((v) => v + '/').join(' · ')}
          {skill.files.length > 0 && ' · +' + skill.files.length + (skill.files.length === 1 ? ' file' : ' files')}
        </span>
        {!skill.editable && <span className="clevel__readonly">{OUTSIDE}</span>}
      </div>
      {skill.editable && (
        <div className="cskill__actions">
          <Link to={filePagePath(joinPath(skill.dir, 'SKILL.md'), agentPath)} className="btn btn--ghost btn--sm" aria-label={'Edit the skill ' + skill.name}>
            <span className="btn__label">Edit</span>
          </Link>
          <Button size="sm" onClick={onCopy} disabled={busy} aria-label={'Copy the skill ' + skill.name + ' to another place'}>
            Copy to…
          </Button>
          <Button size="sm" variant="danger" onClick={onDelete} disabled={busy} aria-label={'Delete the skill ' + skill.name}>
            Delete
          </Button>
        </div>
      )}
    </li>
  );
}
