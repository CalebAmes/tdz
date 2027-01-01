// claude auth login, without an account or a browser: Enter stands for having signed in there.
//
// The real tool keeps one sign-in per config folder (CLAUDE_CONFIG_DIR). So does this: a marker file in that folder, and only there.
// Without the variable it is signed in already, as far as anybody can tell (see currentScene in usage.ts).

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';

const MARKER = 'fake-login';

/** The folder CLAUDE_CONFIG_DIR names; null: the usual one. */
export const configFolder = (): string | null => process.env.CLAUDE_CONFIG_DIR || null;

export const isSignedIn = (folder: string): boolean => existsSync(join(folder, MARKER));

/** Resolves with the exit code. "no" is a code the server does not take; leaving with Ctrl-C changes nothing. */
export async function signIn(): Promise<number> {
  console.log('Opening browser to sign in (not really: this is a stand-in)...');
  console.log("If the browser didn't open, visit: https://example.com/oauth/authorize?code=true&client_id=fake&response_type=code&scope=made-up&state=" + 'x'.repeat(43) + '\n');
  const input = createInterface({ input: process.stdin, output: process.stdout });
  const closed = new Promise<null>((resolve) => input.once('close', () => resolve(null)));
  const code = await Promise.race([input.question('Paste code here if prompted > '), closed]);
  input.close();
  if (code === null || code.trim() === 'no') {
    console.log('\nLogin failed: no valid code');
    return 1;
  }
  const folder = configFolder();
  if (folder !== null) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, MARKER), '');
  }
  console.log('\nLogin successful.');
  return 0;
}
