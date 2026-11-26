import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

/** Resolve the state root that holds the cutover selector. */
export function getAsisStateDir(home = homedir()): string {
  const explicit = process.env.ASIS_STATE_DIR?.trim();
  if (explicit) return resolveHomePath(explicit, home);
  const xdg = process.env.XDG_STATE_HOME?.trim();
  return xdg && isAbsolute(xdg) ? join(xdg, "asis") : join(home, ".local", "state", "asis");
}

function resolveHomePath(value: string, home: string): string {
  if (value === "~") return home;
  if (value.startsWith("~/") || value.startsWith("~\\")) return join(home, value.slice(2));
  return resolve(value);
}

// BEGIN active selector reader (mirrored in standalone integrations)
function readActiveDataDir(selector: string): string | null {
  try {
    let stat;
    try {
      stat = lstatSync(selector);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    if (!stat.isFile()) throw new Error("expected a regular selector file");
    const value = JSON.parse(readFileSync(selector, "utf8"));
    if (value?.version !== 1 || value.mode !== "asis-single-root" ||
        typeof value.legacyDataDir !== "string" || !isAbsolute(value.legacyDataDir) ||
        typeof value.asisDataDir !== "string" || !isAbsolute(value.asisDataDir)) {
      throw new Error("invalid selector schema");
    }
    const dir = value.asisDataDir;
    if (!lstatSync(dir).isDirectory() || realpathSync(dir) !== dir) {
      throw new Error("asisDataDir must be a canonical directory without symbolic links");
    }
    return dir;
  } catch (error) {
    throw new Error('Invalid Asis data selector ' + selector + ': ' + String(error));
  }
}
// END active selector reader

function getEnvDataDir(): string | undefined {
  return process.env.ASIS_DATA_DIR?.trim() || process.env.PLANNOTATOR_DATA_DIR?.trim() || undefined;
}

export function getPlannotatorDataDir(): string {
  const home = homedir();

  const envDir = getEnvDataDir();
  if (envDir) return resolveHomePath(envDir, home);
  return readActiveDataDir(join(getAsisStateDir(home), "wave3", "active.json")) ??
    getDefaultPlannotatorDataDir(home);
}

/**
 * Entries that only Plannotator itself writes into its data directory in
 * real use: plan history, the session registry (every server session),
 * annotation drafts, the Inbox, the Claude Code mod, and the installer's
 * flag record. A folder holding none of them has never been used by
 * Plannotator. Entries an agent was told to make (`hooks/`, `plans/`
 * reports, `config.json`) are deliberately absent. Mirrored in the mod, the Amp plugin and the install scripts.
 */
export const DATA_DIR_MARKERS = [
  "history",
  "sessions",
  "drafts",
  "inbox",
  "claude-code-mod",
  "install-flags.json",
] as const;

/** Whether `dir` holds any of Plannotator's own data (DATA_DIR_MARKERS). */
export function holdsPlannotatorData(dir: string): boolean {
  return DATA_DIR_MARKERS.some((entry) => existsSync(join(dir, entry)));
}

/** `$XDG_DATA_HOME/plannotator` when XDG_DATA_HOME is a non-empty absolute path, else null. */
function xdgPlannotatorDataDir(raw = process.env.XDG_DATA_HOME): string | null {
  const xdgDataHome = raw?.trim();
  return xdgDataHome && isAbsolute(xdgDataHome) ? join(xdgDataHome, "plannotator") : null;
}

/**
 * The data directory Plannotator uses when PLANNOTATOR_DATA_DIR is unset:
 * ~/.plannotator when it exists (unless it holds no Plannotator data while
 * $XDG_DATA_HOME/plannotator does), else $XDG_DATA_HOME/plannotator when
 * XDG_DATA_HOME holds an absolute path, else ~/.plannotator. `home` defaults
 * to `homedir()`. Tests and dev scripts compare against it to refuse the
 * person's real data directory (tests/helpers/real-data-dir.ts).
 */
export function getDefaultPlannotatorDataDir(home: string = homedir(), xdgDataHome = process.env.XDG_DATA_HOME): string {
  const legacyDir = join(home, ".plannotator");
  const xdgDir = xdgPlannotatorDataDir(xdgDataHome);

  if (existsSync(legacyDir)) {
    // A stray ~/.plannotator never hides an XDG folder that holds the data.
    // The XDG folder's own existence is checked first: one call, and the
    // markers are probed only on the rare machine where both folders exist.
    if (xdgDir && existsSync(xdgDir) && holdsPlannotatorData(xdgDir) && !holdsPlannotatorData(legacyDir)) {
      return xdgDir;
    }
    return legacyDir;
  }

  return xdgDir ?? legacyDir;
}

/**
 * When ASIS_DATA_DIR and PLANNOTATOR_DATA_DIR are unset and both ~/.plannotator
 * and $XDG_DATA_HOME/plannotator exist: the one `getDefaultPlannotatorDataDir`
 * did not pick. Null otherwise. `plannotator data-dir` names it on stderr, so
 * a person whose files are split between the two can see why.
 */
export function getUnusedPlannotatorDataDir(home: string = homedir()): string | null {
  if (getEnvDataDir() || readActiveDataDir(join(getAsisStateDir(home), "wave3", "active.json"))) return null;
  const legacyDir = join(home, ".plannotator");
  const xdgDir = xdgPlannotatorDataDir();
  if (!xdgDir || !existsSync(legacyDir) || !existsSync(xdgDir)) return null;
  return getDefaultPlannotatorDataDir(home) === legacyDir ? xdgDir : legacyDir;
}
