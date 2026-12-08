/** Commands published by the Inbox CLI guide and skill, in the order they appear. */
export const TURN_ON = 'plannotator inbox --open';
const OPEN_INBOX = 'plannotator inbox';

/**
 * The `plannotator` commands a text gives, in order: its code spans and the lines of its fenced blocks that start
 * with `plannotator`, an environment assignment first allowed (`PLANNOTATOR_INBOX_CONNECT=0 plannotator inbox --open`).
 * A span its sentence forbids before it ("Never run `plannotator inbox stop`"), or gives to the person ("the person's own
 * `plannotator inbox`"), is not given.
 */
export function setupCommands(text: string): string[] {
  const found: { at: number; command: string }[] = [];
  for (const match of text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
    let at = match.index ?? 0;
    for (const line of match[1]!.split('\n')) {
      at += line.length + 1;
      if (/^\s*(?:[A-Z_]+=\S+\s+)*plannotator(?:\s|$)/.test(line)) found.push({ at, command: line.trim() });
    }
  }
  const fences = [...text.matchAll(/```[^\n]*\n[\s\S]*?```/g)].map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length]);
  for (const match of text.matchAll(/`([^`\n]+)`/g)) {
    const at = match.index ?? 0;
    if (fences.some(([a, b]) => at >= a! && at < b!)) continue;
    const sentenceStart = Math.max(text.lastIndexOf('. ', at), text.lastIndexOf('\n', at));
    if (/\bnever run\b|\bthe person's\b/i.test(text.slice(sentenceStart + 1, at))) continue;
    if (/^(?:[A-Z_]+=\S+\s+)*plannotator(?:\s|$)/.test(match[1]!)) found.push({ at, command: match[1]!.trim() });
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.command);
}

/** A command without its environment assignments. */
const bareCommand = (command: string) => command.replace(/^(?:[A-Z_]+=\S+\s+)*/, '');

/** An Inbox command that reads only: it needs the Inbox neither on nor off. */
const readsOnly = (command: string) => /^plannotator inbox (?:call )?--help$/.test(bareCommand(command)) || /^plannotator (?:--version|--help)$/.test(bareCommand(command));

/** An Inbox command (anything under `plannotator inbox`) that is not read-only. */
export const inboxCommand = (command: string) => /^plannotator inbox(?:\s|$)/.test(bareCommand(command)) && !readsOnly(command);

/** What a setup text must never give: `--background` to anyone, and bare `plannotator inbox` / `asis inbox` to an agent. */
export function forbiddenCommand(command: string): string | null {
  const bare = bareCommand(command);
  if (bare === OPEN_INBOX || bare === 'asis inbox') return 'bare `plannotator inbox` / `asis inbox` serves in the foreground when no Inbox runs: it never returns in an agent\'s shell';
  if (/^(?:plannotator|asis) inbox\b.*\s--background(?:\s|$)/.test(bare)) return '`--background` is refused while the Inbox is off';
  return null;
}
