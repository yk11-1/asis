import { basename, isAbsolute, resolve } from "node:path";
import { simpleShellCommandWords } from "@plannotator/shared/plannotator-tool";
import { parseT3HookCommand } from "@plannotator/shared/t3-hook-command";

type HookSuffix = "" | "improve-context" | "t3-hook";
export type ManagedHookSpec = { readonly event: string; readonly matcher?: string; readonly suffix: HookSuffix };

export interface RecordedHookRef {
  readonly path: string;
  readonly command: string;
  readonly event?: string;
  readonly matcher?: string;
}

export interface HookMatchContext {
  readonly filePath?: string;
  readonly recordedHooks?: readonly RecordedHookRef[];
  readonly recordedBinaries?: readonly string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function sameCommand(left: string, right: string, platform: NodeJS.Platform): boolean {
  const normalizedLeft = left.replace(/\\/g, "/");
  const normalizedRight = right.replace(/\\/g, "/");
  return platform === "win32"
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

function stripTrailingHookArgs(command: string, expectedSuffix: HookSuffix): string | null {
  const trimmed = command.trim();
  if (expectedSuffix === "t3-hook") {
    return parseT3HookCommand(trimmed)?.executable ?? null;
  }
  if (expectedSuffix === "improve-context") {
    const match = /^(.*?)\s+improve-context(?:\s+--browser\s+\S+)?$/.exec(trimmed);
    return match?.[1]?.trim() ?? null;
  }
  if (/\s(?:improve-context|t3-hook)(?:\s|$)/.test(trimmed)) return null;
  const browserStripped = trimmed.replace(/\s+--browser\s+\S+$/, "").trim();
  return browserStripped || null;
}

function isAsisExecutableName(executable: string): boolean {
  const trimmed = executable.trim();
  if (!trimmed) return false;
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const name = (slash >= 0 ? trimmed.slice(slash + 1) : trimmed).toLowerCase();
  return name === "asis" || name === "asis.exe";
}

function knownExecutablesForContext(
  binaryPaths: readonly string[],
  context?: HookMatchContext,
): string[] {
  const all = new Set<string>(binaryPaths);
  for (const bin of context?.recordedBinaries ?? []) {
    if (bin.trim()) all.add(bin.trim());
  }
  return [...all];
}

function recordedHookExecutables(
  binaryPaths: readonly string[],
  context?: HookMatchContext,
): string[] {
  const all = new Set<string>(knownExecutablesForContext(binaryPaths, context));
  for (const ref of context?.recordedHooks ?? []) {
    const cmd = ref.command.trim();
    const t3Exec = parseT3HookCommand(cmd)?.executable;
    if (t3Exec && isAsisExecutableName(t3Exec)) {
      all.add(t3Exec);
      continue;
    }
    const baseExec =
      stripTrailingHookArgs(cmd, "improve-context") ??
      stripTrailingHookArgs(cmd, "") ??
      "";
    if (baseExec && !/^['"]/.test(baseExec)) {
      if (isAsisExecutableName(baseExec)) all.add(baseExec);
      continue;
    }
    const parsed = commandParts(cmd);
    if (parsed?.executable && isAsisExecutableName(parsed.executable)) {
      all.add(parsed.executable);
    }
  }
  return [...all];
}

function matchesRecordedHookContext(
  hookCommand: string,
  spec: ManagedHookSpec,
  platform: NodeJS.Platform,
  context?: HookMatchContext,
): boolean {
  if (!context?.filePath || !context.recordedHooks?.length) return false;
  const filePath = resolve(context.filePath);
  const trimmedHook = hookCommand.trim();
  const baseFromHook = stripTrailingHookArgs(trimmedHook, spec.suffix);
  if (!baseFromHook) return false;

  return context.recordedHooks.some((ref) => {
    if (!ref.path || resolve(ref.path) !== filePath) return false;
    if (ref.event !== spec.event || ref.matcher !== spec.matcher) return false;
    if (stripTrailingHookArgs(ref.command, spec.suffix) === null) return false;
    return sameCommand(ref.command.trim(), trimmedHook, platform);
  });
}

/** Read a literal executable, never shell wrappers or commands that merely mention it. */
function commandParts(command: string) {
  const match = /^(?:"([^"$`]+)"|'([^']+)'|([^\s"';&|<>()$`*?\[{}]+))(?=\s|[;&|<>()]|$)([\s\S]*)$/.exec(command.trim());
  if (!match) return null;
  const executable = match[1] ?? match[2] ?? match[3];
  if (!executable) return null;
  const tail = match[4] ?? "";
  // Trimming the tail must not turn a shell command separator into whitespace.
  return { executable, args: /[\r\n]/.test(tail) ? null : simpleShellCommandWords(tail) };
}

function isAsisExecutable(
  executable: string,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
  allowRelocatedBinary: boolean,
): boolean {
  const trimmed = executable.trim();
  const lower = trimmed.toLowerCase();
  if (lower === "asis" || lower === "asis.exe") return true;
  if (binaryPaths.some((path) => sameCommand(trimmed, path, platform))) return true;
  if (!allowRelocatedBinary || !isAbsolute(trimmed)) return false;
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  const name = (slash >= 0 ? trimmed.slice(slash + 1) : basename(trimmed)).toLowerCase();
  return name === "asis" || name === "asis.exe";
}

/** The whole command is an install path, as written: install.sh writes hooks unquoted, so a path with spaces is one prefix there. */
function isBinaryPathCommand(command: string, binaryPaths: readonly string[], tail: string, platform: NodeJS.Platform): boolean {
  const trimmed = command.trim();
  return binaryPaths.some((path) => sameCommand(trimmed, `${path}${tail}`, platform));
}

/** Only supported Asis hook arguments are safe to remove automatically. */
export function isManagedHook(
  value: unknown,
  binaryPaths: readonly string[],
  specOrSuffix: HookSuffix | ManagedHookSpec,
  platform: NodeJS.Platform,
  allowRelocatedBinary = false,
  context?: HookMatchContext,
): boolean {
  const hook = asRecord(value);
  if (!hook || hook.type !== "command" || typeof hook.command !== "string") return false;
  const spec: ManagedHookSpec =
    typeof specOrSuffix === "string"
      ? { event: "", suffix: specOrSuffix }
      : specOrSuffix;
  const suffix = spec.suffix;
  const knownPaths = knownExecutablesForContext(binaryPaths, context);

  if (suffix === "t3-hook") {
    const parsed = parseT3HookCommand(hook.command);
    if (!parsed) return false;
    return isAsisExecutable(parsed.executable, knownPaths, platform, false);
  }

  if (spec.event && matchesRecordedHookContext(hook.command, spec, platform, context)) {
    const base = stripTrailingHookArgs(hook.command, suffix);
    if (base && isAsisExecutable(base, knownPaths, platform, true)) return true;
  }

  if (isBinaryPathCommand(hook.command, knownPaths, suffix ? ` ${suffix}` : "", platform)) return true;

  const trimmed = hook.command.trim();
  for (const knownPath of knownPaths) {
    if (trimmed.length > knownPath.length && sameCommand(trimmed.slice(0, knownPath.length), knownPath, platform)) {
      const tail = trimmed.slice(knownPath.length);
      if (/^\s/.test(tail)) {
        const args = /[\r\n]/.test(tail) ? null : simpleShellCommandWords(tail);
        if (args && argsMatchSuffix(args, suffix)) return true;
      }
    }
  }

  const parsed = commandParts(hook.command);
  if (!parsed || !parsed.args || !isAsisExecutable(parsed.executable, knownPaths, platform, allowRelocatedBinary)) return false;
  return argsMatchSuffix(parsed.args, suffix);
}

function argsMatchSuffix(args: readonly string[], suffix: HookSuffix): boolean {
  const remaining: string[] = [];
  let browserSeen = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg !== "--browser") {
      if (arg !== undefined) remaining.push(arg);
      continue;
    }
    const browser = args[++index];
    if (browserSeen || !browser || browser.startsWith("-")) return false;
    browserSeen = true;
  }
  return suffix === ""
    ? remaining.length === 0
    : remaining.length === 1 && remaining[0] === suffix;
}

/** Split only outside quotes/comments. These segments are inspected, never executed or auto-removed. */
function commandSegments(command: string): string[] {
  const segments: string[] = [];
  let start = 0;
  let quote: "'" | '"' | null = null;
  let comment = false;
  for (let index = 0; index < command.length; index++) {
    const char = command[index];
    if (comment) {
      if (char !== "\n" && char !== "\r") continue;
      comment = false;
      start = index + 1;
      continue;
    }
    if (char === "\\" && quote !== "'") {
      index++;
      continue;
    }
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === "#" && (index === start || /\s/.test(command[index - 1] ?? ""))) {
      segments.push(command.slice(start, index));
      comment = true;
      continue;
    }
    if (char && ";&|()\r\n".includes(char)) {
      segments.push(command.slice(start, index));
      start = index + 1;
    }
  }
  if (!comment) segments.push(command.slice(start));
  return segments;
}

/** Skip literal shell assignments, keeping quoted values intact. */
function withoutAssignments(segment: string): string {
  let rest = segment.trimStart();
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(rest)) {
    let quote: "'" | '"' | null = null;
    let index = 0;
    for (; index < rest.length; index++) {
      const char = rest[index];
      if (char === "\\" && quote !== "'") { index++; continue; }
      if (quote) { if (char === quote) quote = null; continue; }
      if (char === "'" || char === '"') { quote = char; continue; }
      if (char && /\s/.test(char)) break;
    }
    rest = rest.slice(index).trimStart();
  }
  return rest;
}

/** Find surviving invocations in any event/matcher, including commands we must not edit. */
export function remainingHookReferences(
  config: unknown,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
  allowRelocatedBinary: boolean,
  projectedRemovals: readonly ManagedHookSpec[] = [],
  removedVibeIndices: ReadonlySet<number> = new Set(),
  context?: HookMatchContext,
): string[] {
  const root = asRecord(config);
  const knownPaths = recordedHookExecutables(binaryPaths, context);
  const invokesAsis = (command: unknown): boolean => {
    if (typeof command !== "string") return false;
    const trimmed = command.trim();
    if (knownPaths.some((path) => sameCommand(trimmed.slice(0, path.length), path, platform) && /^(?:\s|$)/.test(trimmed.slice(path.length)))) return true;
    const gated = parseT3HookCommand(command)?.executable;
    if (gated && isAsisExecutable(gated, knownPaths, platform, allowRelocatedBinary)) return true;
    return commandSegments(command).some((segment) => {
      const stripped = withoutAssignments(segment);
      if (knownPaths.some((path) => sameCommand(stripped.slice(0, path.length), path, platform) && /^(?:\s|$)/.test(stripped.slice(path.length)))) return true;
      const executable = commandParts(stripped)?.executable;
      return executable !== undefined && isAsisExecutable(executable, knownPaths, platform, allowRelocatedBinary);
    });
  };
  // Vibe stores commands directly in [[hooks]], rather than nested event entries.
  if (Array.isArray(root?.hooks)) {
    return root.hooks.flatMap((value: unknown, index) =>
      !removedVibeIndices.has(index) && invokesAsis(asRecord(value)?.command) ? [`hooks[${index}].command`] : [],
    );
  }
  const hooks = root ? asRecord(root.hooks) : null;
  if (!hooks) return [];
  const references: string[] = [];
  for (const [event, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries)) continue;
    entries.forEach((value: unknown, entryIndex) => {
      const entry = asRecord(value);
      if (!entry || !Array.isArray(entry.hooks)) return;
      const matcher = entry.matcher;
      entry.hooks.forEach((value: unknown, hookIndex: number) => {
        const hook = asRecord(value);
        if (!hook || hook.type !== "command" || typeof hook.command !== "string") return;
        const willRemove = (matcher === undefined || typeof matcher === "string")
          && projectedRemovals.some((spec) => spec.event === event
            && (spec.matcher === undefined || spec.matcher === matcher)
            && isManagedHook(hook, binaryPaths, { ...spec, matcher }, platform, allowRelocatedBinary, context));
        if (!willRemove && invokesAsis(hook.command)) {
          references.push(`hooks.${event}[${entryIndex}].hooks[${hookIndex}].command`);
        }
      });
    });
  }
  return references;
}
