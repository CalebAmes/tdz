// One prompt in, plain text out, exit: claude -p, codex exec, opencode run.
// Nothing here touches terminal modes, so the output is safe to pipe.

import type { Conversation } from './conversation.ts';
import type { Decision, Flavor, ToolCall, TurnContext, TurnView, Usage } from './engine.ts';
import { WORD_MS } from './engine.ts';
import type { Block } from './render.ts';
import { blocksToMarkdown, countWords } from './render.ts';

const out = (text: string) => process.stdout.write(text + '\n');
const err = (text: string) => process.stderr.write(text + '\n');

/** What each real tool prints around the answer in its one-shot mode. */
interface Dialect {
  begin(conversation: Conversation, prompt: string): void;
  tool(call: ToolCall): void;
  end(usage: Usage): void;
}

const DIALECTS: Record<Flavor, Dialect> = {
  // claude -p prints the answer and nothing else.
  claude: { begin() {}, tool() {}, end() {} },

  // codex exec reports progress on stderr and keeps stdout for the answer.
  codex: {
    begin(conversation, prompt) {
      err('OpenAI Codex (fake)');
      err('--------');
      err('workdir: ' + conversation.cwd);
      err('model: ' + conversation.model);
      err('session id: ' + conversation.session.id);
      err('--------');
      err('user');
      err(prompt);
      err('');
    },
    tool(call) {
      err(call.tool === 'bash' ? 'exec' : call.tool);
      err((call.tool === 'bash' ? '$ ' : '') + call.target);
      for (const line of call.output) err('  ' + line);
      err('');
    },
    end(usage) {
      err('tokens used');
      err(String(usage.inputTokens + usage.outputTokens));
    },
  },

  // opencode run shows tool calls in line with the answer.
  opencode: {
    begin() {},
    tool(call) {
      out('|  ' + call.tool.padEnd(6) + call.target);
    },
    end() {},
  },
};

class PlainView implements TurnView {
  private readonly dialect: Dialect;

  constructor(dialect: Dialect) {
    this.dialect = dialect;
  }

  thinking(ms: number, ctx: TurnContext): Promise<void> {
    return ctx.pace.sleep(ms, ctx.signal);
  }

  async text(blocks: Block[], ctx: TurnContext): Promise<void> {
    // No word-by-word animation on plain output, but the answer takes as long to arrive.
    await ctx.pace.sleep(countWords(blocks) * WORD_MS, ctx.signal);
    out(blocksToMarkdown(blocks) + '\n');
  }

  async tool(call: ToolCall): Promise<void> {
    this.dialect.tool(call);
  }

  async askPermission(): Promise<Decision> {
    // Never reached: one-shot conversations are set up not to ask.
    return 'yes';
  }

  bulk(lines: string[]): void {
    out(lines.join('\n'));
  }

  interrupted(): void {}

  finished(usage: Usage): void {
    this.dialect.end(usage);
  }
}

/** Answer one prompt; resolves with the exit code. */
export async function runOneShot(conversation: Conversation, prompt: string): Promise<number> {
  // The reader going away (for example "| head") ends the run quietly.
  process.stdout.on('error', () => process.exit(0));
  const dialect = DIALECTS[conversation.flavor];
  dialect.begin(conversation, prompt);
  const result = await conversation.ask(prompt, new PlainView(dialect), new AbortController().signal);
  return result.exitCode ?? 0;
}
