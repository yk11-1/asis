/**
 * `asis daemon`: the standalone Asis Daemon subcommand.
 *
 *   asis daemon               start the Asis Daemon here and open it in the
 *                             browser, or open the one already running
 *   asis daemon --no-open     run here without opening a browser (systemd / detached)
 *   asis daemon --background  ensure it is running detached (no browser), print
 *                             the URL, exit 0
 *   asis daemon --open        ensure it is running detached, open it in the
 *                             browser (or print SSH hint if remote), print the
 *                             URL, exit 0
 *   asis daemon status        whether it runs, where, which pid and version
 *                             (--json too); exit 0 running, 1 not running, 2 busy
 *   asis daemon stop          stop it cleanly, escalating only when proven
 *   asis daemon restart       stop it, then start it detached; print the URL
 *
 * Never registers in `sessions/` and never creates `inbox/`; its own registry
 * is `planner/daemon.json`.
 */

import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, rmSync, utimesSync } from "node:fs";
import { isAskAiChild } from "@plannotator/shared/child-env";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { isNewerStableVersion } from "@plannotator/shared/update-check";
import { openBrowser, openBrowserDetached } from "@plannotator/server/browser";
import { withoutRexPane } from "@plannotator/server/inbox-launch-env";
import { INBOX_REX_SERVER_ENV, inboxRexServerSocket } from "@plannotator/server/inbox-rex-where";
import {
  acquireDaemonStartLock,
  DAEMON_START_LOCK_STALE_MS,
  daemonDir,
  daemonLogPath,
  daemonRegistryPath,
  daemonStartLockPath,
  daemonStartLockStale,
  daemonStatus,
  handlePlannerDaemonReady,
  joinDaemonStartLock,
  readDaemonRegistry,
  resolveDetachedSpawnArgs,
  startPlannerDaemonServer,
  stopDaemon,
  waitForDaemon,
  type DaemonRegistryEntry,
  type DaemonStopResult,
} from "@plannotator/server/planner";
import { isRemoteSession } from "@plannotator/server/remote";
import { getCliVersion } from "./cli";
import { writeWholeToStdout } from "./write-whole-stdout";

/** Set by a starter that holds `planner/daemon-start.lock` for the detached daemon it spawns. */
const LOCK_HELD_ENV = "ASIS_DAEMON_LOCK_HELD";
/** Marker for a detached daemon start (`--background`, `--open`, `restart`). */
const DETACHED_ENV = "ASIS_DAEMON_DETACHED";
/** How long a starter waits for a detached Asis Daemon to answer its health check. */
const START_TIMEOUT_MS = 20_000;

/** The argv that runs this same CLI: compiled binary alone, or bun plus the entry script. */
export function selfCommand(): string[] {
  return [process.execPath, ...resolveDetachedSpawnArgs(process.argv[1])];
}

/**
 * The detached Asis Daemon's environment. Scrubs Rex pane IDs and Ask AI child
 * switches so a long-lived daemon never inherits transient agent session markers.
 */
export function detachedDaemonEnv(
  env: Readonly<Record<string, string | undefined>>,
  dataDir: string,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {
    ...withoutRexPane(env),
    ASIS_DATA_DIR: dataDir,
    PLANNOTATOR_DATA_DIR: dataDir,
    [LOCK_HELD_ENV]: "1",
    [DETACHED_ENV]: "1",
    ASIS_SKIP_BROWSER_OPEN: "1",
    PLANNOTATOR_SKIP_BROWSER_OPEN: "1",
  };
  const rexServer = inboxRexServerSocket(env.REX_SERVER);
  if (rexServer && !out[INBOX_REX_SERVER_ENV]) out[INBOX_REX_SERVER_ENV] = rexServer;
  if (isAskAiChild(env)) {
    delete out.PLANNOTATOR_ASK_AI_CHILD;
    delete out.PLANNOTATOR_INBOX_TOOL;
    delete out.PLANNOTATOR_AGENT_TOOL;
  }
  return out;
}

/** Spawn `asis daemon --no-open` detached, appending output to `planner/daemon.log`. */
function spawnDetachedDaemon(dataDir: string): number | undefined {
  const dir = daemonDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const log = openSync(daemonLogPath(dataDir), "a", 0o600);
  const [command, ...rest] = selfCommand();
  try {
    const child = spawn(command!, [...rest, "daemon", "--no-open"], {
      detached: true,
      cwd: dir,
      windowsHide: true,
      stdio: ["ignore", log, log],
      env: detachedDaemonEnv(process.env, dataDir),
    });
    child.unref();
    return child.pid;
  } finally {
    closeSync(log);
  }
}

export function daemonStartTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PLANNOTATOR_TEST_SANDBOX
    ? (env.ASIS_DAEMON_START_TIMEOUT_MS ?? env.PLANNOTATOR_INBOX_START_TIMEOUT_MS)?.trim()
    : undefined;
  const ms = raw && /^\d+$/.test(raw) ? Number(raw) : NaN;
  return Number.isSafeInteger(ms) && ms > 0 ? ms : START_TIMEOUT_MS;
}

function waitUntilRunning(dataDir: string): Promise<DaemonRegistryEntry | null> {
  return waitForDaemon(
    async () => {
      const next = await daemonStatus(dataDir, 1000);
      return next.state === "running" ? next.entry : null;
    },
    daemonStartTimeoutMs(),
    100,
  );
}

async function waitForBusyDaemon(dataDir: string, pid: number): Promise<DaemonRegistryEntry> {
  const running = await waitUntilRunning(dataDir);
  if (!running) {
    throw new Error(`The Asis Daemon (pid ${pid}) is running but not answering; stop it and try again.`);
  }
  return running;
}

async function startDetachedDaemon(
  dataDir: string,
  release: (() => void) | null,
): Promise<DaemonRegistryEntry> {
  if (release) {
    try {
      spawnDetachedDaemon(dataDir);
    } catch (error) {
      release();
      throw error;
    }
  }
  try {
    const running = await waitUntilRunning(dataDir);
    if (!running) {
      throw new Error(`The Asis Daemon did not start; see ${daemonLogPath(dataDir)}.`);
    }
    return running;
  } finally {
    release?.();
  }
}

/**
 * Ensure the Asis Daemon is running detached and return its registry entry.
 * Never opens a browser.
 */
export async function ensureDaemonRunning(dataDir: string): Promise<DaemonRegistryEntry> {
  const status = await daemonStatus(dataDir);
  if (status.state === "running") return status.entry;
  if (status.state === "busy") {
    return waitForBusyDaemon(dataDir, status.entry.pid);
  }
  return startDetachedDaemon(dataDir, acquireDaemonStartLock(dataDir));
}

/** `--open` over SSH: no browser opened on the remote host, so print the port-forward hint. */
export function daemonRemoteOpenHint(port: number): string {
  return `No browser opened: this is a remote session. Forward the port (ssh -L ${port}:127.0.0.1:${port} <this host>) and open the URL.`;
}

/** Run the standalone Asis Daemon server in this process until a signal or stop route ends it. */
async function serveDaemon(
  dataDir: string,
  open: boolean,
  plannerHtmlContent: string | (() => string | undefined) | undefined,
): Promise<never> {
  const lockHeldByStarter = process.env[LOCK_HELD_ENV] === "1";
  delete process.env[LOCK_HELD_ENV];
  delete process.env[DETACHED_ENV];
  if (lockHeldByStarter) joinDaemonStartLock(dataDir);

  const rawRelease = lockHeldByStarter ? null : acquireDaemonStartLock(dataDir);
  let released = false;
  const releaseLock = () => {
    if (!released) {
      released = true;
      rawRelease?.();
    }
  };

  if (!lockHeldByStarter && !rawRelease) {
    const running = await waitUntilRunning(dataDir);
    if (!running) {
      process.stderr.write("Another Asis Daemon is starting and did not come up; try again.\n");
      process.exit(1);
    }
    process.stderr.write(`Asis Daemon: ${running.url}\n`);
    if (open) await openBrowser(running.url);
    process.exit(0);
  }

  let daemon: Awaited<ReturnType<typeof startPlannerDaemonServer>>;
  try {
    const status = await daemonStatus(dataDir);
    if (status.state === "running" || status.state === "busy") {
      const entry = status.state === "running" ? status.entry : await waitForBusyDaemon(dataDir, status.entry.pid);
      releaseLock();
      process.stderr.write(`Asis Daemon: ${entry.url}\n`);
      if (open) await openBrowser(entry.url);
      process.exit(0);
    }
    daemon = await startPlannerDaemonServer({
      dataDir,
      version: getCliVersion() ?? "dev",
      plannerHtmlContent,
      onStopRequested: () => process.exit(0),
    });
  } finally {
    releaseLock();
  }

  const shutdown = (code: number) => {
    daemon.stop();
    process.exit(code);
  };
  process.once("SIGINT", () => shutdown(130));
  process.once("SIGTERM", () => shutdown(143));
  await handlePlannerDaemonReady(daemon, { open });
  return new Promise<never>(() => {});
}

/**
 * `asis daemon status [--json]`.
 * Exit 0: running, 1: not running / missing, 2: busy / not answering.
 */
async function statusCommand(dataDir: string, asJson: boolean): Promise<number> {
  const status = await daemonStatus(dataDir);
  const entry = status.state === "missing" ? null : status.entry;
  const cliVersion = getCliVersion() ?? "dev";
  const code = status.state === "running" ? 0 : status.state === "busy" ? 2 : 1;
  const liveVersion = status.state === "running"
    ? (status.health.version ?? entry?.version ?? cliVersion)
    : (entry?.version ?? null);

  if (asJson) {
    const report = {
      state: status.state === "busy" ? "not_answering" : status.state === "missing" ? "never_started" : status.state,
      running: status.state === "running",
      reason: status.state === "stopped" ? status.reason : null,
      url: entry?.url ?? null,
      port: entry?.port ?? null,
      pid: entry?.pid ?? null,
      version: liveVersion,
      started_at: entry?.startedAt ?? null,
      data_dir: dataDir,
      record: daemonRegistryPath(dataDir),
      cli_version: cliVersion,
    };
    await writeWholeToStdout(`${JSON.stringify(report, null, 2)}\n`);
    return code;
  }

  let lines = "";
  const out = (line: string) => void (lines += `${line}\n`);
  if (status.state === "missing") {
    out("Asis Daemon: not running (it has never run with this data dir)");
  } else if (status.state === "stopped") {
    const why = {
      dead_pid: "that process has exited",
      other_session: "its port answers for another Asis Daemon now",
      no_answer: `nothing answers on its port; pid ${status.entry.pid} may be another program now`,
      not_ours: "its record names the Asis Daemon of another data dir",
    }[status.reason];
    out("Asis Daemon: not running");
    out(`  last ran: pid ${status.entry.pid} on port ${status.entry.port}, version ${status.entry.version}, started ${status.entry.startedAt} (${why})`);
  } else {
    const live = status.entry;
    out(status.state === "running"
      ? "Asis Daemon: running"
      : `Asis Daemon: not answering (pid ${live.pid} holds port ${live.port} but did not answer)`);
    out(`  URL:      ${live.url}`);
    out(`  pid:      ${live.pid}`);
    out(`  version:  ${liveVersion ?? live.version}`);
    out(`  started:  ${live.startedAt}`);
  }
  out(`  data dir: ${dataDir}`);
  if (status.state === "running" && liveVersion && liveVersion !== cliVersion) {
    out(
      isNewerStableVersion(cliVersion, liveVersion)
        ? `This asis is ${cliVersion}; asis daemon restart starts it in the Asis Daemon's place.`
        : `This asis is ${cliVersion}; the Asis Daemon runs ${liveVersion}.`,
    );
  }
  await writeWholeToStdout(lines);
  return code;
}

/**
 * Wait out an active start lock, or remove a stale one.
 * Returns true if a stale lock was removed.
 */
async function waitOutStartLock(dataDir: string): Promise<boolean> {
  const lock = daemonStartLockPath(dataDir);
  const deadline = Date.now() + 2 * DAEMON_START_LOCK_STALE_MS;
  for (;;) {
    let stale: boolean;
    try {
      stale = daemonStartLockStale(dataDir);
    } catch {
      return false;
    }
    if (stale) {
      rmSync(lock, { recursive: true, force: true });
      return true;
    }
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Acquire the start lock for `restart`, waiting out an active starter. */
async function takeStartLock(dataDir: string): Promise<(() => void) | null> {
  const deadline = Date.now() + DAEMON_START_LOCK_STALE_MS + 1_000;
  for (;;) {
    const release = acquireDaemonStartLock(dataDir);
    if (release || Date.now() >= deadline) return release;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

function stopReport(result: DaemonStopResult, hadRecord: boolean): { ok: boolean; line: string } {
  if (result.state === "stopped") {
    const how = {
      stop_route: "",
      SIGTERM: ": it did not stop when asked, so it was sent SIGTERM",
      SIGKILL: ": it outlived SIGTERM, so it was killed (SIGKILL)",
    }[result.by];
    return { ok: true, line: `Stopped the Asis Daemon (pid ${result.pid})${how}.` };
  }
  if (result.state === "not_running") {
    if (!result.stale) {
      return {
        ok: true,
        line: hadRecord
          ? "No Asis Daemon is running."
          : "No Asis Daemon is running (it has never run with this data dir).",
      };
    }
    const { pid, reason } = result.stale;
    const why = {
      dead_pid: `its record named pid ${pid}, which has already exited`,
      other_session: "its port answers for another Asis Daemon now, which was left alone",
      no_answer: `its record names pid ${pid}, which is another program now (pids are reused); it was left alone`,
      not_ours: `its record names the Asis Daemon of another data dir (pid ${pid}; this data dir looks copied from that one), which was left alone`,
    }[reason];
    return { ok: true, line: `No Asis Daemon is running: ${why}.` };
  }
  const why = {
    busy: `is not answering, and pid ${result.pid} could not be proven to be the Asis Daemon, so nothing was sent to it`,
    unproven: `did not stop when asked, and pid ${result.pid} could not be proven to be the Asis Daemon, so nothing was sent to it`,
    survived: "is still running after SIGTERM and SIGKILL",
  }[result.reason];
  const end = process.platform === "win32" ? "end it in Task Manager" : `end it yourself (kill ${result.pid})`;
  return {
    ok: false,
    line: `The Asis Daemon (pid ${result.pid}) ${why}. If it is the Asis Daemon, ${end} and run this again.`,
  };
}

/** `asis daemon stop`. Exit 0 when stopped/not_running, 1 when still_running. */
async function stopCommand(dataDir: string): Promise<number> {
  if (await waitOutStartLock(dataDir)) {
    process.stderr.write("Removed a stale start lock (a start that never finished).\n");
  }
  const hadRecord = readDaemonRegistry(dataDir) !== null;
  const report = stopReport(await stopDaemon(dataDir, { escalate: true }), hadRecord);
  if (!report.ok) {
    process.stderr.write(`${report.line}\n`);
    return 1;
  }
  process.stdout.write(`${report.line}\n`);
  return 0;
}

/**
 * `asis daemon restart`: hold the start lock, stop the daemon with escalation,
 * refresh the lock mtime, spawn detached `asis daemon --no-open`, and print URL.
 */
async function restartCommand(dataDir: string): Promise<number> {
  const release = await takeStartLock(dataDir);
  if (!release) {
    process.stderr.write("Another Asis Daemon start holds the start lock and did not finish; try again.\n");
    return 1;
  }
  let handedOver = false;
  try {
    const hadRecord = readDaemonRegistry(dataDir) !== null;
    const stopped = await stopDaemon(dataDir, { escalate: true });
    const report = stopReport(stopped, hadRecord);
    process.stderr.write(`${report.line}\n`);
    if (!report.ok) return 1;
    if (stopped.state === "not_running" && stopped.stale?.reason === "not_ours") {
      process.stderr.write("Nothing was restarted: while that Asis Daemon runs, this data dir's record names it.\n");
      return 1;
    }
    try {
      const now = new Date();
      utimesSync(daemonStartLockPath(dataDir), now, now);
    } catch {
      // Best effort.
    }
    handedOver = true;
    const entry = await startDetachedDaemon(dataDir, release);
    process.stderr.write(`Started the Asis Daemon (pid ${entry.pid}, version ${entry.version}).\n`);
    process.stdout.write(`${entry.url}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    if (!handedOver) release();
  }
}

function usageError(message: string): never {
  process.stderr.write(`${message}\nRun 'asis daemon --help' for usage.\n`);
  process.exit(1);
}

export interface DaemonCommandAssets {
  plannerHtmlContent?: string | (() => string | undefined);
  /** Global `--json` flag stripped by `index.ts`; only `status` accepts it. */
  json?: boolean;
}

export async function runDaemonCommand(
  args: readonly string[],
  assets: DaemonCommandAssets = {},
): Promise<never> {
  const dataDir = getPlannotatorDataDir();

  if (args[0] === "status") {
    if (args.length > 1) usageError(`Unknown daemon status option: ${args[1]} (status takes only --json)`);
    process.exit(await statusCommand(dataDir, assets.json === true));
  }

  if ((args[0] === "stop" || args[0] === "restart") && assets.json === true) {
    usageError(`daemon ${args[0]} has no --json output; asis daemon status --json reports the Asis Daemon as JSON.`);
  }

  if (args[0] === "stop") {
    if (args.length > 1) usageError(`Unknown daemon stop option: ${args[1]}`);
    process.exit(await stopCommand(dataDir));
  }

  if (args[0] === "restart") {
    if (args.length > 1) usageError(`Unknown daemon restart option: ${args[1]}`);
    process.exit(await restartCommand(dataDir));
  }

  if (assets.json === true) {
    usageError("daemon has no --json output; asis daemon status --json reports the Asis Daemon as JSON.");
  }

  let background = false;
  let noOpen = false;
  let open = false;
  for (const arg of args) {
    if (arg === "--background") background = true;
    else if (arg === "--no-open") noOpen = true;
    else if (arg === "--open") open = true;
    else usageError(`Unknown daemon option: ${arg}`);
  }

  if (open && (background || noOpen)) {
    usageError(`--open does not go with ${background ? "--background" : "--no-open"}: it starts the Asis Daemon in the background itself and opens it.`);
  }

  if (background || open) {
    try {
      const entry = await ensureDaemonRunning(dataDir);
      if (open && (await openBrowserDetached(entry.url, { isRemote: isRemoteSession() })) === "remote") {
        process.stderr.write(`${daemonRemoteOpenHint(entry.port)}\n`);
      }
      process.stdout.write(`${entry.url}\n`);
      process.exit(0);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    }
  }

  const status = await daemonStatus(dataDir);
  if (status.state === "running" || status.state === "busy") {
    let entry: DaemonRegistryEntry;
    try {
      entry = status.state === "running" ? status.entry : await waitForBusyDaemon(dataDir, status.entry.pid);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    }
    process.stderr.write(`Asis Daemon: ${entry.url}\n`);
    if (!noOpen) await openBrowser(entry.url);
    process.exit(0);
  }

  return serveDaemon(dataDir, !noOpen, assets.plannerHtmlContent);
}
