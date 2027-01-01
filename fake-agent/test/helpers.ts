// Running the real command-line programs from tests.

import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BIN = fileURLToPath(new URL('../bin/', import.meta.url));

export function tempDir(label: string): string {
  // (the real path: on macOS the temp folder is reached through a link)
  return realpathSync(mkdtempSync(join(tmpdir(), `fake-agent-${label}-`)));
}

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface CliOptions {
  cwd?: string;
  home?: string;
  /** Text for the program's stdin; without it stdin is closed at once. */
  stdin?: string;
  env?: Record<string, string>;
}

/** Run bin/<command> with no delays and a state folder of its own. stdin is a pipe, never a terminal. */
export function cli(command: string, args: string[], options: CliOptions = {}): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(resolvePath(BIN, command), args, {
      cwd: options.cwd ?? tmpdir(),
      env: {
        ...process.env,
        CLAUDE_CONFIG_DIR: '', // (the tests may run in a session of the real thing)
        FAKE_AGENT_SPEED: '0',
        FAKE_AGENT_SEED: 'test',
        FAKE_AGENT_HOME: options.home ?? tempDir('home'),
        ...options.env,
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(options.stdin ?? '');
  });
}
