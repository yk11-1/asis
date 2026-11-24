/**
 * Telemetry / daily ping — disabled in asis.
 *
 * All public types and pure helpers are preserved for compatibility, while
 * `checkDailyPing`, `scheduleDailyPing`, `dailyPingEndpoint`, and `dailyPingOff`
 * are permanently disabled and never create `ping.json` or perform network calls.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type TelemetryEnvOff } from "./config";
import { getPlannotatorDataDir } from "./data-dir";

export const DAILY_PING_URL = "";
export const DAILY_PING_FILE = "ping.json";
export const DAILY_PING_LOCK = "ping.lock";
export const DAILY_PING_TIMEOUT_MS = 3_000;
export const DAILY_PING_LOCK_STALE_MS = 60_000;
/** How long a check waits for another process's ping before giving up until its next check. */
export const DAILY_PING_LOCK_WAIT_MS = 5_000;

export const DAILY_PING_TOOLS = ["inbox", "plan", "review", "annotate", "last"] as const;
export type DailyPingTool = (typeof DAILY_PING_TOOLS)[number];

/** The `favicon` values a ping carries: config.json's setting, or none when it was never picked. */
export const DAILY_PING_FAVICONS = ["glass", "yellow", "face", "none"] as const;
export type DailyPingFavicon = (typeof DAILY_PING_FAVICONS)[number];

const DAY_MS = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface DailyPingState {
  firstWeek?: string;
  /** The UTC day `sent` is for. */
  day?: string;
  /** The tools that sent on `day`. */
  sent?: DailyPingTool[];
}

export interface DailyPingDeps {
  /** This build's version (`__CLI_VERSION__`, the Pi or OpenCode package's); undefined for a source run. */
  version: string | undefined;
  /**
   * Whether this is a build release CI made. Default: the compiled-in mark
   * (`__PLANNOTATOR_RELEASE__`, only release.yml defines it). Pi and OpenCode
   * pass their own answer.
   */
  release?: boolean;
  tool: DailyPingTool;
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  now?: number;
  fetch?: typeof fetch;
}

export type DailyPingOff = "dev" | TelemetryEnvOff;

export type DailyPingResult = DailyPingOff | "sent-today" | "busy" | "sent" | "failed";

// ── Days ──

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** The Monday (UTC) of the week `day` falls in. */
export function utcWeekStart(day: string): string {
  const t = Date.parse(`${day}T00:00:00Z`);
  const dow = (new Date(t).getUTCDay() + 6) % 7;
  return utcDay(t - dow * DAY_MS);
}

/** Fedora countme's install-age bucket: 1 first week, 2 weeks 2-4, 3 weeks 5-24, 4 older. */
export function dailyPingAge(firstWeek: string, today: string): 1 | 2 | 3 | 4 {
  const weeks = Math.round((Date.parse(`${utcWeekStart(today)}T00:00:00Z`) - Date.parse(`${firstWeek}T00:00:00Z`)) / (7 * DAY_MS));
  if (!(weeks >= 1)) return 1;
  if (weeks <= 3) return 2;
  if (weeks <= 23) return 3;
  return 4;
}

/** Disabled in asis: never marks a build as a telemetry-enabled release. */
export function isMarkedReleaseBuild(): boolean {
  return false;
}

export function isReleaseVersion(version: string | undefined): version is string {
  return typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version);
}

/** The exact body: the only bytes the ping carries. */
export function dailyPingBody(version: string, ageWeek: 1 | 2 | 3 | 4, tool: DailyPingTool, first: boolean, favicon: DailyPingFavicon): string {
  return JSON.stringify({ version, age_week: ageWeek, tool, first: first ? 1 : 0, favicon });
}

/** config.json's `favicon` as the ping names it: glass, yellow, totman is face, anything else (classic included) none. */
export function dailyPingFavicon(setting: unknown): DailyPingFavicon {
  if (setting === "glass") return "glass";
  if (setting === "yellow") return "yellow";
  if (setting === "totman") return "face";
  return "none";
}

/** The favicon config.json in `dataDir` sets, read now (none when the file is missing or does not parse). */
export function readDailyPingFavicon(dataDir: string): DailyPingFavicon {
  try {
    const config = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf-8")) as { favicon?: unknown } | null;
    return dailyPingFavicon(config?.favicon);
  } catch {
    return "none";
  }
}

/** The CLI commands that annotate the last message (apps/hook/server/index.ts). */
const LAST_COMMANDS = ["annotate-last", "last", "opencode-annotate-last", "copilot-last"];

/**
 * The tool a CLI session counts as, from its session mode and the command it
 * ran (`args[0]`): the annotate-last commands are "last"; archive, goal setup
 * and anything else count as nothing.
 */
export function cliDailyPingTool(mode: string, command: string | undefined): DailyPingTool | null {
  if (mode === "plan") return "plan";
  if (mode === "review") return "review";
  if (mode === "annotate") return LAST_COMMANDS.includes(command ?? "") ? "last" : "annotate";
  return null;
}

// ── Where, and whether (disabled in asis) ──

/** Disabled in asis: always returns null so no telemetry endpoint is ever contacted. */
export function dailyPingEndpoint(_version: string | undefined, _env: NodeJS.ProcessEnv = process.env, _release: boolean = isMarkedReleaseBuild()): string | null {
  return null;
}

/** Disabled in asis: telemetry is always off. */
export function dailyPingOff(_deps: Pick<DailyPingDeps, "version" | "env" | "release">): DailyPingOff | null {
  return "dev";
}

// ── The file ──

function pingPath(dataDir: string): string {
  return join(dataDir, DAILY_PING_FILE);
}

export function readDailyPingState(dataDir: string = getPlannotatorDataDir()): DailyPingState {
  try {
    const raw = JSON.parse(readFileSync(pingPath(dataDir), "utf-8")) as Record<string, unknown>;
    const out: DailyPingState = {};
    if (typeof raw?.firstWeek === "string" && DAY_RE.test(raw.firstWeek)) out.firstWeek = raw.firstWeek;
    if (typeof raw?.day === "string" && DAY_RE.test(raw.day)) {
      out.day = raw.day;
      const sent = Array.isArray(raw.sent) ? raw.sent : [];
      out.sent = DAILY_PING_TOOLS.filter((t) => sent.includes(t));
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * The week this computer first used Plannotator, for a ping.json that has no
 * `firstWeek` yet: the oldest birth or change time of the data folder and of
 * what is directly in it, never later than today.
 */
export function firstUseWeek(dataDir: string, today: string): string {
  let oldest = Date.parse(`${today}T00:00:00Z`);
  const consider = (path: string) => {
    try {
      const st = lstatSync(path);
      for (const t of [st.birthtimeMs, st.mtimeMs]) if (t > 0 && t < oldest) oldest = t;
    } catch {
      // Gone, or not ours to read.
    }
  };
  consider(dataDir);
  try {
    for (const name of readdirSync(dataDir)) if (name !== DAILY_PING_FILE && name !== DAILY_PING_LOCK) consider(join(dataDir, name));
  } catch {
    // No data folder yet: this week.
  }
  return utcWeekStart(utcDay(oldest));
}

// ── The check (disabled in asis) ──

/**
 * Disabled in asis: never creates `ping.json` or `ping.lock`, never sends HTTP requests.
 */
export async function checkDailyPing(_deps: DailyPingDeps): Promise<DailyPingResult> {
  return "dev";
}

/** Disabled in asis: no-op. */
export function scheduleDailyPing(_deps: DailyPingDeps): void {}
