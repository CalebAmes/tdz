// THE CASCADE: what a session started in this agent's folder is given, and from where. The
// levels of AgentDetail.levels as a chain down the page, nearest first — the agent's own folder,
// each folder above it (the root marked), then each CLI's global place. Folders on the way that
// add nothing are thin links in the chain, so the chain is honest about every step.
import { useId, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { AbsPath, AgentDetail, AgentRoot, ContextLevel, ContextSettings, InstructionDoc, Skill } from '../../../../shared/api.ts';
import { copySkill, createKb, createSkill, deleteSkill, errorText, linkInstructions } from '../../api.ts';
import { agentPagePath, baseName, cliOfKind, cliReadsText, expandHome, hasLaunch, isEmptyLevel, isInside, joinPath, levelLabel, levelSummary } from '../../lib/agents.ts';
import { accountsOf } from '../../lib/accounts.ts';
import { archiveSourcePath } from '../../lib/kb.ts';
import { MCP_PANEL_ID } from '../../lib/mcp.ts';
import { useAccounts } from '../../stores/accounts.ts';
import { useAgents } from '../../stores/agents.tsx';
import { useSessions } from '../../stores/sessions.tsx';
import { ConfirmDialog } from '../ConfirmDialog.tsx';
import { useToast } from '../Toaster.tsx';
import { CascadeLevel } from './CascadeLevel.tsx';
import { CopySkillDialog, NewSkillDialog } from './SkillDialogs.tsx';
import './Cascade.css';

export type CascadeProps = {
  agent: AgentDetail;
  settings: ContextSettings;
  /** Something on disk changed: read the cascade again. */
  onChanged: () => Promise<void>;
};

type Placed = { level: ContextLevel; index: number };

export function Cascade({ agent, settings, onChanged }: CascadeProps) {
  const navigate = useNavigate();
  const notify = useToast();
  const domId = useId();
  const { home } = useSessions();
  const { roots, agents } = useAgents();
  const [busy, setBusy] = useState(false);
  const [newSkillAt, setNewSkillAt] = useState<Placed | null>(null);
  const [copying, setCopying] = useState<{ skill: Skill; from: ContextLevel } | null>(null);
  const [deleting, setDeleting] = useState<{ skill: Skill; from: Placed } | null>(null);
  /** Empty folders on the way up that the person opened to add something there. */
  const [opened, setOpened] = useState<ReadonlySet<AbsPath>>(new Set());

  const placed: Placed[] = agent.levels.map((level, index) => ({ level, index }));
  const folders = placed.filter((p) => p.level.kind !== 'global');
  const globals = placed.filter((p) => p.level.kind === 'global');
  const root: AgentRoot | undefined = roots.find((r) => r.id === agent.rootId);
  const ownCli = hasLaunch(agent) ? cliOfKind(agent.kind) : null;

  /** Runs one change, then reads the cascade again; a failure becomes a toast in the server's words. */
  async function change(what: string, call: () => Promise<unknown>, done?: string) {
    setBusy(true);
    try {
      await call();
      if (done) notify(done, 'info');
    } catch (err) {
      notify(what + ' failed — ' + errorText(err));
    }
    await onChanged();
    setBusy(false);
  }

  /** The instruction files a level without any could be given. */
  function creatable(level: ContextLevel): { name: string; path: AbsPath }[] {
    if (level.kind !== 'global') return settings.instructionNames.map((name) => ({ name, path: joinPath(level.dir, name) }));
    if (!level.cli || home === null) return [];
    const file = expandHome(settings.clis[level.cli].instructions, home);
    return [{ name: baseName(file), path: file }];
  }

  async function makeKb(level: ContextLevel) {
    setBusy(true);
    try {
      const kb = await createKb(level.dir);
      navigate(archiveSourcePath(kb.id));
    } catch (err) {
      notify('Could not create a knowledge base — ' + errorText(err));
      setBusy(false);
    }
  }

  // TDZ looks in the first account's folder; the others have that too, or nothing TDZ shows
  const apart = accountsOf(useAccounts(), 'claude').filter((account) => account.folder !== null && !account.shared);
  const claudeAside = apart.length > 0 ? 'not in ' + apart.map((account) => account.name).join(', ') : undefined;

  const idOf = (index: number) => domId + 'level' + index;
  const jumpTo = (index: number) => document.getElementById(idOf(index))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  // the trail names the global level this agent's CLI reads; with no CLI known, all of them in one link
  const trailGlobals = ownCli ? globals.filter((p) => p.level.cli === ownCli) : globals.slice(0, 1);

  const card = ({ level, index }: Placed, extra: { remark?: string; muted?: boolean } = {}) => (
    <CascadeLevel
      level={level}
      aside={level.cli === 'claude' ? claudeAside : undefined}
      index={index}
      id={idOf(index)}
      agentIsRoot={agent.depth === 0}
      agentPath={agent.path}
      creatable={creatable(level)}
      // any folder at or below a root has a page of its own; folders above the root and the CLIs' places do not
      openTo={index > 0 && level.kind !== 'global' && root && isInside(level.dir, root.path) ? agentPagePath(level.dir) : undefined}
      cli={ownCli}
      busy={busy}
      onLink={(doc: InstructionDoc, name) => {
        const target = joinPath(level.dir, doc.names[0] ?? baseName(doc.path));
        void change('Link', () => linkInstructions(target, name), name + ' now links to ' + baseName(target) + ' in ' + level.display);
      }}
      onNewSkill={() => setNewSkillAt({ level, index })}
      onCopySkill={(skill) => setCopying({ skill, from: level })}
      onDeleteSkill={(skill) => setDeleting({ skill, from: { level, index } })}
      onCreateKb={() => void makeKb(level)}
      {...extra}
    />
  );

  return (
    <section className="cascade" aria-label="Cascade">
      <h2 className="section-title">
        <span>Cascade</span>
        <span className="jp">カスケード</span>
      </h2>
      <p className="cascade__lead dim">
        What a session started in <strong>{agent.name}</strong> is given, nearest first: its own folder, each folder above it, then what the CLI keeps for every session.
      </p>
      {/* what that CLI looks for in a folder — file names only; nothing is claimed about skills folders */}
      {ownCli && (
        <p className="cascade__cli mono">
          started with <strong className={'agent-' + ownCli}>{ownCli}</strong>: reads {cliReadsText(ownCli)}
        </p>
      )}

      {/* the whole cascade in one line: each level and what it hands down; a tap jumps to its card */}
      <ol className="cascade__trail" aria-label="The cascade at a glance">
        {folders.map((p) => {
          const label = levelLabel(p.level, p.index, agent.depth === 0);
          const thin = p.index > 0 && p.level.kind === 'parent' && isEmptyLevel(p.level);
          return (
            <li key={p.level.dir} className={'ctrail ctrail--' + (p.index === 0 ? 'own' : p.level.kind) + (thin ? ' ctrail--thin' : '')}>
              {thin ? (
                <span className="ctrail__link">
                  <span className="ctrail__name">{label.name}</span>
                  <span className="ctrail__sum">nothing</span>
                </span>
              ) : (
                <button type="button" className="ctrail__link" onClick={() => jumpTo(p.index)}>
                  <span className="ctrail__name">{label.name}</span>
                  <span className="ctrail__sum">{levelSummary(p.level, ownCli)}</span>
                </button>
              )}
            </li>
          );
        })}
        {trailGlobals.map((p) => (
          <li key={p.level.cli ?? p.level.dir} className="ctrail ctrail--global">
            <button type="button" className="ctrail__link" onClick={() => jumpTo(p.index)}>
              <span className="ctrail__name">{ownCli ? 'global · ' + ownCli : 'global'}</span>
              <span className="ctrail__sum">{ownCli ? levelSummary(p.level, ownCli) : globals.length + ' CLIs'}</span>
            </button>
          </li>
        ))}
        {/* not a level of the cascade, but given to the session all the same: a way down to its panel */}
        {agent.mcp.length > 0 && (
          <li className="ctrail ctrail--mcp">
            <button type="button" className="ctrail__link" onClick={() => document.getElementById(MCP_PANEL_ID)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
              <span className="ctrail__name">MCP</span>
              <span className="ctrail__sum">{agent.mcpCount === 1 ? '1 server' : agent.mcpCount + ' servers'}</span>
            </button>
          </li>
        )}
      </ol>

      <ol className="cascade__chain">
        {folders.map((p) => {
          const label = levelLabel(p.level, p.index);
          // a folder on the way up that adds nothing: one thin line, unless opened to add something
          if (p.index > 0 && p.level.kind === 'parent' && isEmptyLevel(p.level) && !opened.has(p.level.dir)) {
            return (
              <li key={p.level.dir} className="cascade__step cascade__step--thin">
                <span className="cascade__node" aria-hidden="true" />
                <button type="button" className="cascade__thin" onClick={() => setOpened(new Set(opened).add(p.level.dir))} title="Open this folder's level to add instructions or a skill there">
                  <span className="cascade__thin-name mono">{label.name}/</span>
                  <span className="cascade__thin-text">nothing here — passes through</span>
                  <span className="cascade__thin-add">+ add</span>
                </button>
              </li>
            );
          }
          return (
            <li key={p.level.dir} className={'cascade__step cascade__step--' + (p.index === 0 ? 'own' : p.level.kind)}>
              <span className="cascade__node" aria-hidden="true" />
              {card(p)}
            </li>
          );
        })}
        {globals.length > 0 && (
          <li className="cascade__step cascade__step--global">
            <span className="cascade__node" aria-hidden="true" />
            <div className="cascade__globals-head">
              <span className="cascade__globals-title">Global</span>
              <span className="dim">what each CLI keeps for every session, whatever the folder{ownCli ? ' — ' + agent.name + ' starts with ' + ownCli : ''}</span>
            </div>
            <div className="cascade__globals">
              {globals.map((p) => (
                <div key={p.level.cli ?? p.level.dir} className="cascade__global">
                  {card(p, ownCli ? (p.level.cli === ownCli ? { remark: "this agent's CLI" } : { muted: true }) : {})}
                </div>
              ))}
            </div>
          </li>
        )}
      </ol>

      {newSkillAt && (
        <NewSkillDialog
          level={newSkillAt.level}
          index={newSkillAt.index}
          onClose={() => setNewSkillAt(null)}
          onCreate={async (name, description) => {
            // the folder the dialog showed is the folder asked for
            await createSkill({ levelDir: newSkillAt.level.dir, via: newSkillAt.level.newSkill.via, name, ...(description ? { description } : {}) });
            setNewSkillAt(null);
            await onChanged();
          }}
        />
      )}
      {copying && (
        <CopySkillDialog
          skill={copying.skill}
          from={copying.from}
          levels={agent.levels}
          agents={agents}
          onClose={() => setCopying(null)}
          onCopy={async (toLevelDir, label) => {
            await copySkill(copying.skill.dir, toLevelDir);
            setCopying(null);
            notify(copying.skill.name + ' copied to ' + label, 'info');
            await onChanged();
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete skill"
          confirmLabel="Delete"
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const { skill } = deleting;
            setDeleting(null);
            void change('Delete', () => deleteSkill(skill.dir), skill.name + ' moved to the trash');
          }}
        >
          <p>
            Remove the skill <strong className="mono">{deleting.skill.name}</strong> from {levelLabel(deleting.from.level, deleting.from.index).role.toLowerCase()} ({deleting.from.level.display})?
          </p>
          <p>
            Its folder <span className="mono">{deleting.skill.display}</span> is moved to TDZ's trash, not deleted for good. {deleting.from.index > 0 ? 'Every agent that gets this level loses the skill.' : ''}
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
