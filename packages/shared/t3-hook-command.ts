import { basename, isAbsolute } from "node:path";
import { simpleShellCommandWords } from "./plannotator-tool";

/** `<settings.json><suffix>`: the copy `t3-hook install` keeps of settings before its first change; uninstall removes it. */
export const T3_SETTINGS_BACKUP_SUFFIX = ".plannotator-t3.bak";
export const ASIS_T3_SETTINGS_BACKUP_SUFFIX = ".asis-t3.bak";

export type T3HookProduct = "asis" | "plannotator";

export function t3HookProduct(executable: string): T3HookProduct | undefined {
  const trimmed = executable.trim();
  if (trimmed === "asis" || trimmed === "asis.exe") return "asis";
  if (trimmed === "plannotator" || trimmed === "plannotator.exe") return "plannotator";
  if (!isAbsolute(trimmed)) return undefined;
  const name = basename(trimmed).toLowerCase();
  if (name === "asis" || name === "asis.exe") return "asis";
  if (name === "plannotator" || name === "plannotator.exe") return "plannotator";
  return undefined;
}

export function t3SettingsBackupSuffix(executable: string): string {
  return t3HookProduct(executable) === "asis"
    ? ASIS_T3_SETTINGS_BACKUP_SUFFIX
    : T3_SETTINGS_BACKUP_SUFFIX;
}

export function quoteHookWord(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * The shell gate in front of the hook. T3 Code runs Claude through the Agent
 * SDK and names itself in CLAUDE_CODE_ENTRYPOINT (`t3-code`); other SDK apps
 * report `sdk-ts` (`sdk-py`, `sdk-cli`, …) and an interactive `claude` `cli`.
 * The hook runs on every Bash call of every Claude session that loads this
 * settings file, so outside an SDK session the shell answers on its own (no
 * output, no decision) and the Plannotator binary never starts.
 *
 * One list, as shell `case` patterns, for the shell gate and
 * `isAgentSdkEntrypoint` (the binary's own check), so the two cannot drift.
 * Each entry is an exact name or a name with one trailing `*` (a prefix):
 * `isAgentSdkEntrypoint` reads no other glob syntax.
 */
const T3_ENTRYPOINT_PATTERNS = ["sdk*", "t3-code"] as const;
const T3_HOOK_GATE_OPEN = `case "$CLAUDE_CODE_ENTRYPOINT" in ${T3_ENTRYPOINT_PATTERNS.join("|")}) `;
/** The gate earlier builds wrote, before T3 named its entrypoint: still read, so reinstall and uninstall clean it up. */
const T3_HOOK_GATE_OPEN_SDK_ONLY = 'case "$CLAUDE_CODE_ENTRYPOINT" in sdk*) ';
const T3_HOOK_GATE_CLOSE = ";; esac";

export function t3HookCommand(executable: string, dataDir: string): string {
  const envVar = t3HookProduct(executable) === "asis" ? "ASIS_DATA_DIR" : "PLANNOTATOR_DATA_DIR";
  return `${T3_HOOK_GATE_OPEN}${envVar}=${quoteHookWord(dataDir)} ${quoteHookWord(executable)} t3-hook${T3_HOOK_GATE_CLOSE}`;
}

/** Whether a Claude session can be T3's: only Agent SDK sessions (T3's own `t3-code` included) are. */
export function isAgentSdkEntrypoint(value: string | undefined): boolean {
  return typeof value === "string"
    && T3_ENTRYPOINT_PATTERNS.some((pattern) => pattern.endsWith("*") ? value.startsWith(pattern.slice(0, -1)) : value === pattern);
}

const T3_HOOK_EXECUTABLES = new Set(["asis", "plannotator"]);
const T3_HOOK_BINARY_NAMES = new Set(["asis", "asis.exe", "plannotator", "plannotator.exe"]);

/** Whether `executable` names an `asis` or `plannotator` hook binary (bare or absolute path). */
function isSupportedT3HookExecutable(executable: string): boolean {
  if (T3_HOOK_EXECUTABLES.has(executable)) return true;
  if (!isAbsolute(executable)) return false;
  return T3_HOOK_BINARY_NAMES.has(basename(executable).toLowerCase());
}

/**
 * The executable a T3 hook command runs, or undefined when the command is not
 * one. Accepts the gated form `t3HookCommand` writes, the SDK-only gate and
 * the ungated form earlier builds of this integration wrote, so reinstall and
 * uninstall clean up any of them. Supports both `asis` and `plannotator`
 * binaries and `ASIS_DATA_DIR=` / `PLANNOTATOR_DATA_DIR=` prefixes.
 */
export function parseT3HookCommand(command: string): { executable: string } | undefined {
  let inner = command.trim();
  const gate = [T3_HOOK_GATE_OPEN, T3_HOOK_GATE_OPEN_SDK_ONLY].find((open) => inner.startsWith(open) && inner.endsWith(T3_HOOK_GATE_CLOSE));
  if (gate) inner = inner.slice(gate.length, -T3_HOOK_GATE_CLOSE.length);
  const words = simpleShellCommandWords(inner);
  if (!words) return;
  if (words[0]?.startsWith("ASIS_DATA_DIR=") || words[0]?.startsWith("PLANNOTATOR_DATA_DIR=")) words.shift();
  if (words.length !== 2 || words[1] !== "t3-hook") return;
  const executable = words[0]!;
  if (isSupportedT3HookExecutable(executable)) return { executable };
}
