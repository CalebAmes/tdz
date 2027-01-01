// Saved conversations, one JSON file each, so the resume flags have something to resume.

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Flavor, Outcome, ShownStep } from './engine.ts';

export interface Turn {
  prompt: string;
  at: string;
  outcome: Outcome;
  steps: ShownStep[];
}

export interface Session {
  id: string;
  flavor: Flavor;
  cwd: string;
  model: string;
  createdAt: string;
  updatedAt: string;
  turns: Turn[];
  /** The config folder it was begun in, where conversations are saved per config folder (see projectsFolder). */
  account?: string;
}

const SAFE_ID = /^[A-Za-z0-9_-]+$/;

/** FAKE_AGENT_HOME, or data/fake-agent at the top of the repository this package lives in. */
export function defaultHome(): string {
  return process.env.FAKE_AGENT_HOME || fileURLToPath(new URL('../../data/fake-agent', import.meta.url));
}

/** The folder that stands for the account: CLAUDE_CONFIG_DIR, or ~/.claude. */
export const accountFolder = (): string => process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME || homedir(), '.claude');

/**
 * With FAKE_AGENT_PROJECTS=1 the claude stand-in saves its conversations where the real one does, in "projects" of the config folder,
 * so that they can be shared between accounts, or not. Never by itself: that folder may be somebody's real one. Null: not asked for.
 */
export const projectsFolder = (): string | null => (process.env.FAKE_AGENT_PROJECTS === '1' ? join(accountFolder(), 'projects') : null);

export function sessionTitle(session: Session): string {
  return (session.turns[0]?.prompt ?? '(empty)').replace(/\s+/g, ' ').trim();
}

export class History {
  private readonly home: string;
  private readonly projects: string | null;

  constructor(home: string = defaultHome(), projects: string | null = projectsFolder()) {
    this.home = home;
    this.projects = projects;
  }

  private dir(flavor: Flavor, cwd: string): string {
    return flavor === 'claude' && this.projects !== null ? join(this.projects, cwd.replace(/[^A-Za-z0-9]/g, '-')) : join(this.home, 'sessions', flavor);
  }

  /** Every folder with sessions of a flavour: one per folder worked in, where they are saved as the real tool does. */
  private dirs(flavor: Flavor): string[] {
    if (flavor !== 'claude' || this.projects === null) return [this.dir(flavor, '')];
    try {
      return readdirSync(this.projects).map((name) => join(this.projects as string, name));
    } catch {
      return [];
    }
  }

  private extension(flavor: Flavor): string {
    return flavor === 'claude' && this.projects !== null ? '.jsonl' : '.json';
  }

  /** Where a session is saved, once something was said in it. */
  fileOf(session: Session): string {
    return join(this.dir(session.flavor, session.cwd), session.id + this.extension(session.flavor));
  }

  /** The same conversation under a new id, as one of the account it is opened in now. */
  copy(session: Session): Session {
    return { ...structuredClone(session), id: randomUUID(), account: accountFolder() };
  }

  /** A new, unsaved session. Ids look like the real tools' ids. */
  create(flavor: Flavor, cwd: string, model: string): Session {
    const id = flavor === 'opencode' ? 'ses_' + randomBytes(8).toString('hex') : randomUUID();
    const now = new Date().toISOString();
    return { id, flavor, cwd, model, createdAt: now, updatedAt: now, turns: [], ...(flavor === 'claude' && this.projects !== null ? { account: accountFolder() } : {}) };
  }

  save(session: Session): void {
    session.updatedAt = new Date().toISOString();
    const file = this.fileOf(session);
    mkdirSync(join(file, '..'), { recursive: true });
    // Write then rename, so a reader never sees half a file.
    writeFileSync(file + '.tmp', JSON.stringify(session, null, 2) + '\n');
    renameSync(file + '.tmp', file);
  }

  load(flavor: Flavor, id: string): Session | null {
    if (!SAFE_ID.test(id)) return null;
    for (const dir of this.dirs(flavor)) {
      try {
        return JSON.parse(readFileSync(join(dir, id + this.extension(flavor)), 'utf8')) as Session;
      } catch {
        // not in this one
      }
    }
    return null;
  }

  /** All saved sessions of a flavour, most recently used first. */
  list(flavor: Flavor): Session[] {
    const names = this.dirs(flavor).flatMap((dir) => {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    });
    const extension = this.extension(flavor);
    return names
      .filter((name) => name.endsWith(extension))
      .map((name) => this.load(flavor, name.slice(0, -extension.length)))
      .filter((session): session is Session => session !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** The most recent session started in this folder, for --continue. */
  latest(flavor: Flavor, cwd: string): Session | null {
    return this.list(flavor).find((session) => session.cwd === cwd) ?? null;
  }
}
