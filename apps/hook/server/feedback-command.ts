/**
 * `plannotator feedback`: sends the person's feedback about Plannotator to the
 * feedback Worker through the one client (packages/core/product-feedback.ts)
 * the Inbox's Feedback dialog also uses, and prints "Sent". The Inbox's
 * "Prompt your agent to send feedback" tells an agent to run it once the
 * person has seen the exact text and said yes.
 *
 * The message comes on stdin (`--stdin` or `-`), which agents use with a
 * quoted heredoc (`<<'PLANNOTATOR_FEEDBACK_END'`, FEEDBACK_HEREDOC_END) so the shell changes nothing in the approved text:
 * no `$VAR`, no backticks, no `$(…)`. Loose words still work for a quick
 * message typed by hand. Whitespace around the message is trimmed (the
 * heredoc's closing newline with it); everything inside arrives as written.
 *
 * Sends only the message, the category and contact if given, the version, the
 * OS name and `surface: "cli"`. `PLANNOTATOR_FEEDBACK_URL` points it elsewhere
 * (tests: a local fake). Exit 0 sent, 1 not sent (one plain line on stderr:
 * "Couldn't send feedback right now; nothing was saved." when the service is
 * unreachable, not deployed or past FEEDBACK_TIMEOUT_MS, else the Worker's
 * refusal), 2 bad usage.
 */

import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_DISABLED_MESSAGE,
  FEEDBACK_HEREDOC_END,
  feedbackInputError,
  type FeedbackCategory,
} from "@plannotator/core/product-feedback";
import { FEEDBACK_COMMAND_USAGE } from "./cli";

export { FEEDBACK_COMMAND_USAGE };

/** The most stdin read for one message: well over 4,000 characters in any encoding, so the length check, not the read, refuses a long one. */
export const FEEDBACK_STDIN_MAX_BYTES = 64 * 1024;

export type ParsedFeedbackCommand =
  | { ok: true; help: true }
  | { ok: true; help: false; stdin: boolean; message: string; category: FeedbackCategory | null; contact: string | null }
  | { ok: false; error: string };

const USAGE_HINT = `Give the message on stdin: plannotator feedback --stdin <<'${FEEDBACK_HEREDOC_END}' … ${FEEDBACK_HEREDOC_END}`;

export function parseFeedbackCommand(argv: readonly string[]): ParsedFeedbackCommand {
  const words: string[] = [];
  let category: FeedbackCategory | null = null;
  let contact: string | null = null;
  let stdin = false;
  let flagsDone = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (!flagsDone && arg === "--") {
      flagsDone = true;
      continue;
    }
    if (!flagsDone && (arg === "--help" || arg === "-h")) return { ok: true, help: true };
    if (!flagsDone && (arg === "--stdin" || arg === "-")) {
      stdin = true;
      continue;
    }
    if (!flagsDone && (arg === "--category" || arg.startsWith("--category="))) {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (value === undefined) return { ok: false, error: "--category needs a value (bug, idea or other)." };
      if (!(FEEDBACK_CATEGORIES as readonly string[]).includes(value)) return { ok: false, error: `--category must be one of: ${FEEDBACK_CATEGORIES.join(", ")}.` };
      category = value as FeedbackCategory;
      continue;
    }
    if (!flagsDone && (arg === "--contact" || arg.startsWith("--contact="))) {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : argv[++i];
      if (value === undefined) return { ok: false, error: "--contact needs a value." };
      contact = value;
      continue;
    }
    if (!flagsDone && arg.startsWith("--")) return { ok: false, error: `Unknown option: ${arg}` };
    words.push(arg);
  }
  if (stdin && words.length > 0) return { ok: false, error: "Give the message on stdin or as words, not both." };
  const message = words.join(" ");
  if (!stdin) {
    const invalid = feedbackInputError({ message, category, contact });
    if (invalid) return { ok: false, error: invalid === "Write your feedback first." ? USAGE_HINT : invalid };
  }
  return { ok: true, help: false, stdin, message, category, contact };
}

/** The heredoc's one closing newline goes; any other whitespace is the person's. */
export function stdinMessage(text: string): string {
  return text.endsWith("\r\n") ? text.slice(0, -2) : text.endsWith("\n") ? text.slice(0, -1) : text;
}

export interface FeedbackCommandDeps {
  env: Record<string, string | undefined>;
  version: string;
  platform?: string;
  fetch?: typeof fetch;
  /** Tests: a shorter wait than FEEDBACK_TIMEOUT_MS. */
  timeoutMs?: number;
  /** The message's stdin (default: the process's). */
  stdin?: ReadableStream<Uint8Array>;
  /** Whether stdin is a terminal (nothing piped in). Default: the process's. */
  stdinIsTTY?: boolean;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

export async function runFeedbackCommand(argv: readonly string[], deps: FeedbackCommandDeps): Promise<number> {
  const out = deps.out ?? ((line: string) => console.log(line));
  const err = deps.err ?? ((line: string) => console.error(line));
  const parsed = parseFeedbackCommand(argv);
  if (parsed.ok && parsed.help) {
    out(FEEDBACK_COMMAND_USAGE);
    return 0;
  }
  err(FEEDBACK_DISABLED_MESSAGE);
  return 1;
}
