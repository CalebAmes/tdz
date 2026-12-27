// Saved conversations, one JSON file each, so the resume flags have something to resume.

import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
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
}

const SAFE_ID = /^[A-Za-z0-9_-]+$/;

/** FAKE_AGENT_HOME, or data/fake-agent at the top of the repository this package lives in. */
export function defaultHome(): string {
  return process.env.FAKE_AGENT_HOME || fileURLToPath(new URL('../../data/fake-agent', import.meta.url));
}

export function sessionTitle(session: Session): string {
  return (session.turns[0]?.prompt ?? '(empty)').replace(/\s+/g, ' ').trim();
}

export class History {
  private readonly home: string;

  constructor(home: string = defaultHome()) {
    this.home = home;
  }

  private dir(flavor: Flavor): string {
    return join(this.home, 'sessions', flavor);
  }

  /** A new, unsaved session. Ids look like the real tools' ids. */
  create(flavor: Flavor, cwd: string, model: string): Session {
    const id = flavor === 'opencode' ? 'ses_' + randomBytes(8).toString('hex') : randomUUID();
    const now = new Date().toISOString();
    return { id, flavor, cwd, model, createdAt: now, updatedAt: now, turns: [] };
  }

  save(session: Session): void {
    session.updatedAt = new Date().toISOString();
    const dir = this.dir(session.flavor);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, session.id + '.json');
    // Write then rename, so a reader never sees half a file.
    writeFileSync(file + '.tmp', JSON.stringify(session, null, 2) + '\n');
    renameSync(file + '.tmp', file);
  }

  load(flavor: Flavor, id: string): Session | null {
    if (!SAFE_ID.test(id)) return null;
    try {
      return JSON.parse(readFileSync(join(this.dir(flavor), id + '.json'), 'utf8')) as Session;
    } catch {
      return null;
    }
  }

  /** All saved sessions of a flavour, most recently used first. */
  list(flavor: Flavor): Session[] {
    let names: string[];
    try {
      names = readdirSync(this.dir(flavor));
    } catch {
      return [];
    }
    return names
      .filter((name) => name.endsWith('.json'))
      .map((name) => this.load(flavor, name.slice(0, -'.json'.length)))
      .filter((session): session is Session => session !== null)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** The most recent session started in this folder, for --continue. */
  latest(flavor: Flavor, cwd: string): Session | null {
    return this.list(flavor).find((session) => session.cwd === cwd) ?? null;
  }
}
