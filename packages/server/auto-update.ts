/**
 * Opt-in background auto-update (#1634).
 *
 * The whole mechanism is "run the normal install script, the way a user does
 * by hand", on a detached background path:
 *
 *   - Only the compiled CLI (apps/hook/server/index.ts) arms it, and only for
 *     a release build (a real `__CLI_VERSION__`) running from the path the
 *     install script manages. OpenCode and Pi never call into this module's
 *     trigger, so their npm servers are unaffected.
 *   - At most once per 24h (`update-state.json` in the data dir), after a
 *     session's server is up, it reads the latest stable release from the
 *     shared update check (@plannotator/shared/update-check), which asks
 *     GitHub only when its cache is stale and never while update checks are
 *     off (PLANNOTATOR_UPDATE_CHECK=0).
 *   - When that release is newer and no OTHER Plannotator session is open, it
 *     spawns install.sh / install.ps1 for exactly that tag, fully detached,
 *     with output in `update.log`. A wrapper records the script's exit code in
 *     `update-result.json` and releases `update.lock`.
 *   - The next UI load shows a one-time notice derived from those files
 *     ("Updated to vX" once the running binary is that version, or "Auto-update
 *     failed" with the log path when the script exited non-zero).
 *
 * Update now (the Inbox, a review window, `plannotator update`) runs the same
 * wrapper with the same lock, log and result file, without the 24h window and
 * without the open-sessions gate: `beginManualUpdate` / `startManualUpdate`.
 *
 * Nothing here is ever awaited by a caller: `scheduleAutoUpdateCheck` returns
 * immediately and every failure ends in a log line, never a thrown error.
 */

import { UPDATE_EXIT_CHECKSUM_MISMATCH, UPDATE_EXIT_DOWNLOAD_FAILED } from "@plannotator/core/update-exit-codes";
import { lastRunLog, stagingFailureIn } from "./update-log";
import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  linkSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  appendFileSync,
} from "node:fs";
import { homedir, hostname, uptime } from "node:os";
import { join, posix, win32 } from "node:path";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { loadConfig, resolveAutoUpdate, resolveUpdateCheck } from "@plannotator/shared/config";
import {
  compareStableVersions,
  INSTALL_FLAG_SPELLINGS,
  installerFlagArgs,
  isNewerStableVersion,
  normalizeStableVersion,
  parseStableVersion,
  readInstallFlags,
  readUpdateState,
  releaseUrlFor,
  updateLog,
  type FetchReleaseResult,
  type InstallFlagId,
  type UpdateAction,
  type UpdateAdvert,
  type UpdateCheckFailingAdvert,
  type UpdateState,
} from "@plannotator/shared/update-check";

import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import { isLoopbackHostHeader } from "@plannotator/shared/loopback-host";
import { checkServerSession, serverSessionMismatchBody } from "@plannotator/shared/server-session";
import { type SessionInfo } from "./sessions";

// The version helpers and the install-flag allowlist moved to
// @plannotator/shared/update-check (vendored to Pi); re-exported so existing
// importers keep working.
export {
  cachedLatestTag,
  compareStableVersions,
  INSTALL_FLAG_SPELLINGS,
  installerFlagArgs,
  isNewerStableVersion,
  normalizeStableVersion,
  parseInstallFlags,
  parseStableVersion,
  readInstallFlags,
  releaseUrlFor,
  type InstallFlagId,
  type InstallFlagsRead,
} from "@plannotator/shared/update-check";

export const AUTO_UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;
/**
 * The wrapper's exit code when the running binary could not download the
 * install script or the checksums (update-prepare.ts): nothing ran, nothing
 * changed, try again later (sysexits EX_TEMPFAIL; curl, whose exit codes
 * install.sh can pass on, never uses it).
 */
export const UPDATE_PREPARE_FAILED = UPDATE_EXIT_DOWNLOAD_FAILED;
/**
 * The recorded result when install.sh stopped because the binary did not
 * match PLANNOTATOR_EXPECTED_SHA256, before it replaced anything. install.sh
 * exits with it AND first writes the wrapper's marker file; the wrapper
 * records it only when that marker exists and turns any other exit with this
 * number into 1, so "nothing was changed" is never claimed for another error
 * (install.sh runs under `set -e`; curl's own codes stay below 100).
 */
export const UPDATE_CHECKSUM_MISMATCH = UPDATE_EXIT_CHECKSUM_MISMATCH;
/** Auto-update's wait before retrying a version whose download did not match: 1, 3, then 7 days. */
export const MISMATCH_BACKOFF_DAYS: readonly number[] = [1, 3, 7];
/** A lock older than this is from a run that died without cleaning up. */
export const AUTO_UPDATE_LOCK_STALE_MS = 60 * 60 * 1000;
/** A lock whose installer still runs holds past the hour, up to this (a hung install never holds for good). */
export const AUTO_UPDATE_LOCK_LIVE_MAX_MS = 24 * 60 * 60 * 1000;

/** auto-update's view of update-state.json (the shared state file). */
export type AutoUpdateState = UpdateState;

export interface AutoUpdateResult {
  version: string;
  exitCode: number;
}

export interface AutoUpdateNotice {
  /** Stable per install attempt (per version for a mismatch), so a client can remember it was shown. */
  id: string;
  kind: "updated" | "failed";
  version: string;
  releaseUrl: string;
  logPath?: string;
  /**
   * Why a failed install failed, when it is one of the safe-update outcomes:
   * `mismatch` (the download did not match the checksum Plannotator fetched)
   * or `download` (Plannotator could not download the update), or `prepare`
   * (downloaded, but the temp folder could not hold it). Additive.
   */
  reason?: "mismatch" | "download" | "prepare";
}

export function autoUpdatePaths(dataDir: string = getPlannotatorDataDir()) {
  return {
    state: join(dataDir, "update-state.json"),
    result: join(dataDir, "update-result.json"),
    lock: join(dataDir, "update.lock"),
    log: join(dataDir, "update.log"),
    installFlags: join(dataDir, "install-flags.json"),
  };
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

export function isCheckDue(state: AutoUpdateState, now: number): boolean {
  const last = state.lastCheckAt;
  if (typeof last !== "number" || !Number.isFinite(last)) return true;
  // A clock that moved backwards must not freeze updates until it catches up.
  if (last > now) return true;
  return now - last >= AUTO_UPDATE_INTERVAL_MS;
}

/**
 * Live sessions that belong to some other Plannotator process. A server inside
 * a host's process (`host`, OpenCode) does not run the binary, so it never
 * holds an update back.
 */
export function otherOpenSessions(sessions: SessionInfo[], ownPid: number): SessionInfo[] {
  return sessions.filter((s) => s.pid !== ownPid && !s.host);
}

export function deriveAutoUpdateNotice(
  state: AutoUpdateState,
  result: AutoUpdateResult | null,
  currentVersion: string,
  logPath: string,
): AutoUpdateNotice | undefined {
  const pending = state.pending;
  if (!pending) return undefined;
  const version = pending.version.replace(/^v/, "");
  const id = `${version}@${pending.startedAt}`;
  const cmp = compareStableVersions(currentVersion, version);
  if (cmp !== null && cmp >= 0) {
    return { id, kind: "updated", version, releaseUrl: releaseUrlFor(version) };
  }
  if (result && result.version.replace(/^v/, "") === version && result.exitCode !== 0) {
    // A background run that could not download anything changed nothing:
    // update.log only, and the next window tries again. Never a notice.
    if (result.exitCode === UPDATE_PREPARE_FAILED && pending.by !== "person") return undefined;
    // A 75 whose download worked but whose temp folder could not hold it
    // (update-prepare's staging line in this run's log) is `prepare`.
    const reason =
      result.exitCode === UPDATE_CHECKSUM_MISMATCH
        ? "mismatch"
        : result.exitCode === UPDATE_PREPARE_FAILED
          ? stagingFailureIn(lastRunLog(logPath))
            ? "prepare"
            : "download"
          : undefined;
    return {
      // A mismatch shows once per version, however many retries the back-off makes.
      id: reason === "mismatch" ? `${version}@mismatch` : id,
      kind: "failed",
      version,
      releaseUrl: releaseUrlFor(version),
      logPath,
      ...(reason && { reason }),
    };
  }
  return undefined;
}

/** How long auto-update waits after the `attempts`-th mismatching download of one version. */
export function mismatchBackoffMs(attempts: number): number {
  const days = MISMATCH_BACKOFF_DAYS[Math.min(Math.max(attempts, 1), MISMATCH_BACKOFF_DAYS.length) - 1]!;
  return days * AUTO_UPDATE_INTERVAL_MS;
}

/**
 * Count a finished install whose download did not match (UPDATE_CHECKSUM_MISMATCH) into
 * `mismatchBackoff`, once per install attempt (`pending.startedAt`). Returns
 * the back-off as it stands. Pure.
 */
export function noteMismatchResult(state: AutoUpdateState, result: AutoUpdateResult | null): AutoUpdateState["mismatchBackoff"] {
  const backoff = state.mismatchBackoff;
  if (!result || result.exitCode !== UPDATE_CHECKSUM_MISMATCH) return backoff;
  const version = result.version.replace(/^v/, "");
  const pending = state.pending;
  if (!pending || pending.version.replace(/^v/, "") !== version) return backoff;
  if (backoff && backoff.version === version && backoff.lastAttemptAt === pending.startedAt) return backoff;
  const attempts = backoff && backoff.version === version && Number.isFinite(backoff.attempts) ? backoff.attempts + 1 : 1;
  return { version, attempts, lastAttemptAt: pending.startedAt };
}

/** Whether background auto-update holds back `latest` for now. Pure. */
export function isMismatchBackedOff(backoff: AutoUpdateState["mismatchBackoff"], latest: string, now: number): boolean {
  if (!backoff || backoff.version !== latest.replace(/^v/, "")) return false;
  const at = backoff.lastAttemptAt;
  if (typeof at !== "number" || !Number.isFinite(at) || at > now) return false;
  return now - at < mismatchBackoffMs(backoff.attempts);
}

/**
 * Where the install script puts the binary. Auto-update only runs when the
 * running executable IS that file; a binary installed some other way
 * (package manager, custom path, `bun link`) is not the script's to replace.
 */
export function managedBinaryPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  // HOME as the environment says it now (os.homedir() may be fixed at startup).
  home: string = (platform !== "win32" && env.HOME) || homedir(),
): string {
  // Join with the TARGET platform's separator, not the host's.
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA || win32.join(home, "AppData", "Local");
    return win32.join(localAppData, "plannotator", "plannotator.exe");
  }
  return posix.join(home, ".local", "bin", "plannotator");
}

export function isManagedBinary(
  execPath: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  // HOME as the environment says it now (os.homedir() may be fixed at startup).
  home: string = (platform !== "win32" && env.HOME) || homedir(),
): boolean {
  const target = managedBinaryPath(platform, env, home);
  const canon = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return p;
    }
  };
  const a = canon(execPath);
  const b = canon(target);
  return platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// ---------------------------------------------------------------------------
// State files
// ---------------------------------------------------------------------------

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf-8")) as T;
  } catch {
    return null;
  }
}

export function readAutoUpdateState(dataDir?: string): AutoUpdateState {
  return readUpdateState(dataDir);
}

export function readAutoUpdateResult(dataDir?: string): AutoUpdateResult | null {
  const raw = readJson<AutoUpdateResult>(autoUpdatePaths(dataDir).result);
  if (!raw || typeof raw.version !== "string" || typeof raw.exitCode !== "number") return null;
  return raw;
}

function log(message: string, dataDir?: string): void {
  updateLog(message, dataDir, "auto-update");
}

/**
 * A grace after the wrapper wrote the lock before its holder may be judged
 * gone (it is a fresh process group; nothing should race it, but a lock is
 * never reaped in the instant it was written).
 */
export const UPDATE_LOCK_HANDOFF_MS = 5_000;

/**
 * Whether a lock with this mtime is past its life: older than an hour, or
 * more than an hour in the FUTURE (the clock moved back after it was taken),
 * so a lock can never hold "Updating…" until a wrong clock catches up.
 */
function lockExpired(mtimeMs: number, now: number = Date.now()): boolean {
  const age = now - mtimeMs;
  return age >= AUTO_UPDATE_LOCK_STALE_MS || age <= -AUTO_UPDATE_LOCK_STALE_MS;
}

/**
 * Who holds a lock, as launchInstaller writes it right after the spawn and
 * the detached POSIX wrapper again first thing (POSIX_WRAPPER): the wrapper's
 * pid, its process group (it is the group's leader, so the installer it runs
 * and that installer's children are in it too; Windows judges the pid only),
 * and the machine it runs on. A lock in any other form (the bare pid the
 * taker writes, the foreground `plannotator update`, an older binary) keeps
 * the hour's rule only.
 */
export interface UpdateLockHolder {
  pid: number;
  group: number;
  host: string;
  boot: string;
  pidns: string;
}

export function parseUpdateLockHolder(content: string): UpdateLockHolder | null {
  const m = /^pid=(\d+) group=(\d+) host=(\S*) boot=(\S*) pidns=(\S*)\s*$/.exec(content);
  if (!m) return null;
  const pid = Number(m[1]);
  const group = Number(m[2]);
  if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(group) || group <= 1) return null;
  return { pid, group, host: m[3]!, boot: m[4]!, pidns: m[5]! };
}

function readTrimmed(path: string): string {
  try {
    return readFileSync(path, "utf-8").trim();
  } catch {
    return "";
  }
}

/** This machine as the wrapper names it (uname -n, Linux's boot id and pid namespace). */
export function thisLockMachine(): { host: string; boot: string; pidns: string } {
  let pidns = "";
  try {
    pidns = readlinkSync("/proc/self/ns/pid");
  } catch {}
  return { host: hostname(), boot: readTrimmed("/proc/sys/kernel/random/boot_id"), pidns };
}

/**
 * A holder line written on this machine (same host, boot and pid namespace)
 * is "alive" while a process is left in its group (Windows: while its pid
 * runs) and "gone" when none is. Anything else, or anything unreadable, is
 * "unknown" and keeps the hour's rule. A wrapper killed alone leaves its
 * installer in the group: still alive.
 */
function judgeLockHolder(content: string): "alive" | "gone" | "unknown" {
  const holder = parseUpdateLockHolder(content);
  if (!holder || !holder.host) return "unknown";
  const machine = thisLockMachine();
  if (holder.host.toLowerCase() !== machine.host.toLowerCase()) return "unknown";
  if (holder.boot !== machine.boot || holder.pidns !== machine.pidns) return "unknown";
  try {
    process.kill(process.platform === "win32" ? holder.pid : -holder.group, 0);
    return "alive";
  } catch (err) {
    // EPERM: the group exists, under another user.
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === "ESRCH" ? "gone" : code === "EPERM" ? "alive" : "unknown";
  }
}

/** The holder is certainly gone (judgeLockHolder), past the handoff grace. */
function lockHolderGone(content: string, mtimeMs: number, now: number = Date.now()): boolean {
  if (now - mtimeMs < UPDATE_LOCK_HANDOFF_MS) return false;
  return judgeLockHolder(content) === "gone";
}

/**
 * Whether a lock still holds: its holder is not certainly gone, and it is
 * within its hour, or past it while its installer still runs (a slow
 * download), so a second installer never starts beside the first. Past the
 * hour, that ends at AUTO_UPDATE_LOCK_LIVE_MAX_MS, and a lock with no boot id
 * (macOS) must be from this boot (its group id may be reused since). Windows
 * keeps the hour: it reuses a bare pid too soon to trust it for longer.
 */
function lockHeld(lock: { mtimeMs: number; content: string }, now: number = Date.now()): boolean {
  if (lockHolderGone(lock.content, lock.mtimeMs, now)) return false;
  if (!lockExpired(lock.mtimeMs, now)) return true;
  if (process.platform === "win32" || Math.abs(now - lock.mtimeMs) >= AUTO_UPDATE_LOCK_LIVE_MAX_MS) return false;
  if (!parseUpdateLockHolder(lock.content)?.boot && lock.mtimeMs <= bootTime(now)) return false;
  return judgeLockHolder(lock.content) === "alive";
}

let bootTimeOverride: number | undefined;

/** When this machine booted (wall clock, ms). */
function bootTime(now: number): number {
  return bootTimeOverride ?? now - uptime() * 1000;
}

/**
 * Tests only: set or clear (undefined) the boot time lockHeld compares a
 * macOS lock with, so a test that backdates a lock past the hour does not
 * depend on how long the machine has been up (restore it in finally).
 */
export function setBootTimeForTests(at: number | undefined): void {
  bootTimeOverride = at;
}

/**
 * Remove the lock only if it is still the one judged (same inode and content):
 * renamed aside first, so a lock another process took in between is never
 * deleted; if it was not ours, it is put back (link, never over a newer one).
 */
export function removeJudgedLock(lockPath: string, judged: { ino: number; content: string }): boolean {
  const aside = `${lockPath}.reaped.${process.pid}.${Math.random().toString(36).slice(2)}`;
  try {
    renameSync(lockPath, aside);
  } catch {
    return false;
  }
  let same = false;
  try {
    same = statSync(aside).ino === judged.ino && readFileSync(aside, "utf-8") === judged.content;
  } catch {}
  if (!same) {
    try {
      linkSync(aside, lockPath);
    } catch {}
  }
  try {
    unlinkSync(aside);
  } catch {}
  return same;
}

/** The lock as it is now, or null when there is none. */
function readLock(lockPath: string): { ino: number; mtimeMs: number; content: string } | null {
  try {
    const stat = statSync(lockPath);
    return { ino: stat.ino, mtimeMs: stat.mtimeMs, content: readFileSync(lockPath, "utf-8") };
  } catch {
    return null;
  }
}

/**
 * A lock that no longer holds (its holder is gone, or it expired): record the
 * install it was running as failed (exit -1, unless the wrapper recorded a
 * result for it) and release it, so the Inbox shows Failed with the log and
 * Try again, never "Updating…" and then nothing. True when it reaped one.
 */
export function reapDeadUpdateLock(dataDir?: string): boolean {
  const paths = autoUpdatePaths(dataDir);
  const lock = readLock(paths.lock);
  if (!lock || lockHeld(lock)) return false;
  if (!removeJudgedLock(paths.lock, lock)) return false;
  const pending = normalizeStableVersion(readAutoUpdateState(dataDir).pending?.version);
  const result = readAutoUpdateResult(dataDir);
  if (pending && normalizeStableVersion(result?.version) !== pending) {
    try {
      writeFileSync(paths.result, JSON.stringify({ version: pending, exitCode: -1 }) + "\n");
    } catch {}
  }
  log("the update stopped without finishing; the lock is released", dataDir);
  return true;
}

/** Take update.lock, clearing an expired one or one whose holder is gone. False when another run holds it. */
export function acquireUpdateLock(lockPath: string): boolean {
  try {
    const lock = readLock(lockPath);
    if (lock) {
      // Wall clock, not the injected clock: this compares against a file mtime.
      if (lockHeld(lock)) return false;
      if (!removeJudgedLock(lockPath, lock)) return false;
    }
    const fd = openSync(lockPath, "wx");
    writeFileSync(fd, String(process.pid));
    closeSync(fd);
    return true;
  } catch {
    return false;
  }
}

/** True while an install holds update.lock (lockHeld). */
export function isUpdateLockHeld(dataDir?: string): boolean {
  const lock = readLock(autoUpdatePaths(dataDir).lock);
  return !!lock && lockHeld(lock);
}

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

export interface InstallerLaunch {
  version: string;
  logPath: string;
  resultPath: string;
  lockPath: string;
  platform: NodeJS.Platform;
  /** Validated remembered install flags (see readInstallFlags). */
  flags: InstallFlagId[];
  /** Who runs `update-prepare` (POSIX). Default: this process (updatePrepareInvocation). Tests point it at a source entry. */
  prepare?: { binary: string; entry: string };
  /**
   * Folders to add after this process's PATH (POSIX only): the Inbox's last
   * login-shell PATH, so an Inbox started without the person's shell setup
   * still lets the installer find `claude` and nvm's `node`.
   */
  extraPath?: readonly string[];
}

export interface AutoUpdateDeps {
  currentVersion: string | undefined;
  execPath: string;
  platform: NodeJS.Platform;
  pid: number;
  dataDir: string;
  now: () => number;
  /** The auto-update knob (resolveAutoUpdate). */
  enabled: () => boolean;
  /** The update-check knob (resolveUpdateCheck): auto-update needs the check. Default: on. */
  checksEnabled?: () => boolean;
  isManaged: () => boolean;
  /** The release check's primary source (the "latest release" redirect). Default: GitHub's. */
  fetchReleasePage?: () => Promise<FetchReleaseResult>;
  /** Ask the API; the release (with its notes) or why not. Preferred over fetchLatestTag. */
  fetchRelease?: () => Promise<FetchReleaseResult>;
  /** Ask GitHub for the tag only (older seam, kept for tests). */
  fetchLatestTag?: () => Promise<string | null>;
  listSessions: () => SessionInfo[];
  launchInstaller: (launch: InstallerLaunch) => void;
}

export type AutoUpdateOutcome =
  | "dev-build"
  | "disabled"
  | "checks-off"
  | "unmanaged"
  | "throttled"
  | "no-release"
  | "up-to-date"
  | "sessions-open"
  | "locked"
  | "backed-off"
  | "launched"
  | "launch-failed";

/** Disabled in asis: auto-update never checks upstream or spawns an installer. */
export async function runAutoUpdateCheck(_deps: AutoUpdateDeps): Promise<AutoUpdateOutcome> {
  return "disabled";
}

// ---------------------------------------------------------------------------
// Update now (the Inbox, a review window's toast, `plannotator update`)
// ---------------------------------------------------------------------------

export interface ManualUpdateDeps {
  currentVersion: string | undefined;
  dataDir: string;
  now: () => number;
  platform: NodeJS.Platform;
  isManaged: () => boolean;
}

export type ManualUpdateBegin =
  | { outcome: "ready"; launch: InstallerLaunch; fromVersion: string }
  | { outcome: "dev-build" | "unmanaged" | "no-release" | "up-to-date" | "locked" };

/**
 * The person asked for the update: the same installer, lock, log, result file
 * and pinned tag as auto-update, without its 24h throttle and without its
 * "other sessions are open" gate (open sessions keep running their old
 * binary; the person was told). The version is always the newest release the
 * machine knows about, never one a caller names, so a request can never pick
 * a downgrade.
 */
export function beginManualUpdate(_deps: ManualUpdateDeps): ManualUpdateBegin {
  return { outcome: "unmanaged" };
}

export type ManualUpdateOutcome =
  | { outcome: "launched"; version: string }
  | { outcome: "launch-failed"; version: string }
  | { outcome: "dev-build" | "unmanaged" | "no-release" | "up-to-date" | "locked" };

/** Disabled in asis: manual updates never launch an installer. */
export function startManualUpdate(
  _deps: ManualUpdateDeps & { launchInstaller: (launch: InstallerLaunch) => void },
): ManualUpdateOutcome {
  return { outcome: "unmanaged" };
}

/** Disabled in asis: manual updates never launch an installer. */
export function startManualUpdateForThisBinary(_currentVersion: string | undefined): ManualUpdateOutcome {
  return { outcome: "unmanaged" };
}

const DISABLED_UPDATE_MESSAGE = "Updates are disabled in this local asis build.";

/**
 * Disabled in asis: returns a harmless no-op command instead of downloading or
 * invoking install.sh / install.ps1.
 */
export function installerCommand(
  platform: NodeJS.Platform,
  _flags: readonly InstallFlagId[] = [],
): { file: string; args: string[]; env: Record<string, string> } {
  if (platform === "win32") {
    return {
      file: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(`Write-Output '${DISABLED_UPDATE_MESSAGE}'; exit 1`, "utf16le").toString("base64"),
      ],
      env: {},
    };
  }
  return { file: "/bin/sh", args: ["-c", `printf '%s\\n' '${DISABLED_UPDATE_MESSAGE}' >&2; exit 1`, "asis-update-disabled"], env: {} };
}

/** Disabled in asis: never returns an upstream install script URL. */
export function installScriptUrl(_platform: NodeJS.Platform, _env: NodeJS.ProcessEnv = process.env): string {
  return "";
}

/**
 * How the POSIX wrapper reaches `update-prepare`: the compiled binary is its
 * own entry; a source run (`bun …/index.ts`, the process tests' entries)
 * passes its script as the first argument.
 */
export function updatePrepareInvocation(main: string = typeof Bun !== "undefined" ? Bun.main : process.argv[1] ?? ""): {
  binary: string;
  entry: string;
} {
  const normalized = main.replace(/\\/g, "/");
  const compiled = normalized.startsWith("/$bunfs/") || /^\/?[A-Za-z]:\/(?:\$bunfs|~BUN)\//i.test(normalized);
  return { binary: process.execPath, entry: compiled ? "" : main };
}

/**
 * The installer's PATH: `base`, then each folder of `extra` it lacks, in
 * order. Unchanged on Windows (no login shell to add) and when there is
 * nothing to add.
 */
export function installerPathWith(base: string | undefined, extra: readonly string[] = [], platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform === "win32" || extra.length === 0) return base;
  const folders = (base ?? "").split(":").filter(Boolean);
  for (const folder of extra) if (folder && !folders.includes(folder)) folders.push(folder);
  return folders.join(":");
}

/** Disabled in asis: never spawns a background installer. */
export function launchInstaller(_launch: InstallerLaunch): void {}

/**
 * Disabled in asis: never spawns a foreground installer wrapper.
 */
export function runInstallerForeground(
  _launch: InstallerLaunch,
  write: (chunk: string) => void,
  _options: { onSpawn?: (child: ReturnType<typeof spawn>) => void } = {},
): Promise<number> {
  write("Updates are disabled in this local asis build.\n");
  return Promise.resolve(-1);
}

// ---------------------------------------------------------------------------
// CLI wiring
// ---------------------------------------------------------------------------

let noticeVersion: string | undefined;

/**
 * Disabled in asis: never schedules a background release check or auto-update.
 */
export function scheduleAutoUpdateCheck(_currentVersion: string | undefined): void {}

/** Disabled in asis: post-update notices remain off. */
export function enableAutoUpdateNotice(_currentVersion: string | undefined): void {}

/** Tests only: set or clear the version enableAutoUpdateNotice recorded (restore it in finally). */
export function setCliNoticeVersionForTests(version: string | undefined): void {
  noticeVersion = version;
}

/** The release version the compiled CLI runs, once enableAutoUpdateNotice saw it. */
export function cliNoticeVersion(): string | undefined {
  return noticeVersion;
}

/** Disabled in asis: auto-update is never active. */
export function isAutoUpdateActive(): boolean {
  return false;
}

/**
 * Whether auto-update can actually install now: an install is running, or its
 * 24 h window has elapsed and no other Plannotator session is open. It skips
 * every start that finds another session, and installs at most once a day,
 * so without these a person would be neither updated nor told for up to a
 * day, or for good while a session is always open. Pure, for the tests.
 */
export function autoUpdateCanInstall(input: { lockHeld: boolean; windowOpen: boolean; sessions: SessionInfo[]; ownPid: number }): boolean {
  if (input.lockHeld) return true;
  return input.windowOpen && otherOpenSessions(input.sessions, input.ownPid).length === 0;
}

/** Disabled in asis: returns an empty advert. */
export function getAutoUpdateAdvert(): {
  autoUpdateSupported?: true;
  autoUpdateActive?: true;
  autoUpdateNotice?: AutoUpdateNotice;
} {
  return {};
}

/** Disabled in asis: always returns undefined. */
export function getAutoUpdateNotice(): AutoUpdateNotice | undefined {
  return undefined;
}

/** What updating means for a server the compiled CLI started for `origin`. */
export function updateActionFor(origin: string | null | undefined, managed: boolean, exposed = false): UpdateAction {
  if (origin === "opencode") return "opencode";
  if (origin === "pi") return "pi";
  // A session other devices can reach (remote mode, --tailscale) never offers
  // to start the installer: it shows the command instead.
  return managed && !exposed ? "script" : "copy";
}

/** Disabled in asis: never advertises upstream updates. */
export function getUpdateAdvert(
  _origin?: string | null,
  _options: { exposed?: boolean } = {},
): { updateAvailable?: UpdateAdvert; updateCheckFailing?: UpdateCheckFailingAdvert } {
  return {};
}


/**
 * POST /api/update: preserves request-origin / host / session security
 * guards and rejects update execution because updates are disabled in asis.
 */
export function handleUpdateRoute(
  req: Request,
  url: URL,
  ctx: { port: number | null | undefined; exposed: boolean; serverSession: string; localHostname?: string | null },
): Promise<Response> | null {
  if (url.pathname !== "/api/update") return null;
  return (async () => {
    if (req.method !== "POST") return Response.json({ error: "Use POST." }, { status: 405 });
    if (!isLoopbackHostHeader(req.headers.get("host"), ctx.port, ctx.localHostname)) {
      return Response.json({ error: "Update answers only this computer.", code: "forbidden_host" }, { status: 403 });
    }
    if (!isSameOriginOrNoOrigin(req.headers.get("origin"), url.host, req.headers.get("sec-fetch-site"))) {
      return Response.json({ error: "Cross-origin requests are not accepted." }, { status: 403 });
    }
    if (ctx.exposed) {
      return Response.json(
        { error: "This session is reachable from other devices, so it does not start the installer. Run the install command instead.", code: "update_exposed" },
        { status: 403 },
      );
    }
    let body: unknown = {};
    try {
      body = await req.json();
    } catch {}
    if (checkServerSession(body, ctx.serverSession) === "mismatch") return Response.json(serverSessionMismatchBody(), { status: 409 });
    return Response.json(
      { error: "Updates are disabled in this local asis build.", code: "update_disabled" },
      { status: 409 },
    );
  })();
}
