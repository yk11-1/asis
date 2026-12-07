/**
 * Standalone Asis daemon registry, start lock, and process control.
 *
 * Registry file: `<dataDir>/planner/daemon.json` (mode 0600), written on
 * server start and left in place on stop so the daemon can reuse its port
 * across restarts.
 */

import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { readProcessInfo, type ProcessInfo } from "@plannotator/shared/inbox/process-proof";
import { directFetchInit } from "@plannotator/shared/loopback-proxy";

export const DAEMON_REGISTRY_FILE = "daemon.json";
export const DAEMON_START_LOCK_FILE = "daemon-start.lock";
export const DAEMON_LOG_FILE = "daemon.log";
export const DAEMON_START_LOCK_STALE_MS = 30_000;

const START_LOCK_HOLDERS = "holders";
const START_SLACK_MS = 2_000;

/** `asis` / `plannotator` (bare or path, optional `.exe`) or `*.[cm]?[jt]s` followed by `daemon` and optional `--no-open` ONLY. */
const DAEMON_SERVER_TAIL = /\sdaemon(?:\s+--no-open)?\s*$/;
const DAEMON_RUNNER = /^(?:(?:asis|plannotator)|.*[\\/](?:asis|plannotator))(?:\.exe)?$|\.[cm]?[jt]s$/;

export interface DaemonRegistryEntry {
  v: 1;
  pid: number;
  port: number;
  url: string;
  version: string;
  token: string;
  serverSession: string;
  startedAt: string;
  home?: string;
}

export interface DaemonHealth {
  ok: true;
  mode: "unified";
  port: number;
  pid: number;
  plannerVersion: 1;
  sseClients: number;
  openGates: number;
  serverSession?: string;
  version?: string;
}

export type DaemonStaleReason = "dead_pid" | "other_session" | "no_answer" | "not_ours";

export type DaemonStatus =
  | { state: "missing" }
  | { state: "running"; entry: DaemonRegistryEntry; health: DaemonHealth }
  | { state: "busy"; entry: DaemonRegistryEntry }
  | { state: "stopped"; entry: DaemonRegistryEntry; reason: DaemonStaleReason };

export type DaemonProof = "health" | "process" | null;

export type DaemonStopResult =
  | { state: "not_running"; stale?: { pid: number; reason: DaemonStaleReason } }
  | { state: "stopped"; pid: number; by: "stop_route" | "SIGTERM" | "SIGKILL" }
  | { state: "still_running"; pid: number; reason: "busy" | "unproven" | "survived" };

export interface StopDaemonOptions {
  /** Also verify by POSIX `ps` and escalate from SIGTERM to SIGKILL if needed. */
  escalate?: boolean;
  /** How long each stop step waits (default 3000ms). */
  timeoutMs?: number;
}

export function daemonDir(dataDir: string): string {
  return join(dataDir, "planner");
}

export function daemonRegistryPath(dataDir: string): string {
  return join(daemonDir(dataDir), DAEMON_REGISTRY_FILE);
}

export function daemonStartLockPath(dataDir: string): string {
  return join(daemonDir(dataDir), DAEMON_START_LOCK_FILE);
}

export function daemonLogPath(dataDir: string): string {
  return join(daemonDir(dataDir), DAEMON_LOG_FILE);
}

/** The `planner/` folder's identity (`dev:ino`), or null if it cannot be read. */
export function daemonHome(dataDir: string): string | null {
  try {
    const stat = statSync(daemonDir(dataDir));
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return null;
  }
}

function daemonFolderIdentity(dataDir: string): { path: string; dev: bigint; ino: bigint } | null {
  try {
    const path = realpathSync.native(daemonDir(resolve(dataDir)));
    const stat = statSync(path, { bigint: true });
    return { path, dev: stat.dev, ino: stat.ino };
  } catch {
    return null;
  }
}

/** Whether a stop request naming `requested` targets the daemon running on `own`. */
export function isOwnDaemonDataDir(own: string, requested: string): boolean {
  const ownDir = daemonFolderIdentity(own);
  const requestedDir = daemonFolderIdentity(requested);
  if (!ownDir || !requestedDir || ownDir.path === requestedDir.path) return true;
  return ownDir.dev === requestedDir.dev && ownDir.ino === requestedDir.ino;
}

function isDaemonEntry(value: unknown): value is DaemonRegistryEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    v.v === 1 &&
    typeof v.pid === "number" &&
    Number.isSafeInteger(v.pid) &&
    v.pid > 0 &&
    typeof v.port === "number" &&
    Number.isInteger(v.port) &&
    v.port > 0 &&
    v.port < 65536 &&
    typeof v.url === "string" &&
    v.url.length > 0 &&
    typeof v.version === "string" &&
    typeof v.token === "string" &&
    v.token.length >= 32 &&
    typeof v.serverSession === "string" &&
    v.serverSession.length > 0 &&
    typeof v.startedAt === "string" &&
    v.startedAt.length > 0 &&
    (v.home === undefined || typeof v.home === "string")
  );
}

export function isDaemonHealth(value: unknown): value is DaemonHealth {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return (
    v.ok === true &&
    v.mode === "unified" &&
    typeof v.port === "number" &&
    Number.isInteger(v.port) &&
    v.port > 0 &&
    v.port < 65536 &&
    typeof v.pid === "number" &&
    Number.isSafeInteger(v.pid) &&
    v.pid > 0 &&
    v.plannerVersion === 1 &&
    typeof v.sseClients === "number" &&
    typeof v.openGates === "number" &&
    (v.serverSession === undefined || typeof v.serverSession === "string") &&
    (v.version === undefined || typeof v.version === "string")
  );
}

/** Read `<dataDir>/planner/daemon.json`, or null when missing or invalid. */
export function readDaemonRegistry(dataDir: string): DaemonRegistryEntry | null {
  try {
    const value: unknown = JSON.parse(readFileSync(daemonRegistryPath(dataDir), "utf8"));
    return isDaemonEntry(value) ? value : null;
  } catch {
    return null;
  }
}

/** Write `<dataDir>/planner/daemon.json` atomically with mode 0600 inside a 0700 dir. */
export function writeDaemonRegistry(dataDir: string, entry: DaemonRegistryEntry): void {
  const dir = daemonDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // Best effort where the filesystem has no POSIX modes.
  }
  const path = daemonRegistryPath(dataDir);
  const temp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify(entry, null, 2)}\n`, { mode: 0o600 });
    try {
      chmodSync(temp, 0o600);
    } catch {
      // Best effort where the filesystem has no POSIX modes.
    }
    renameSync(temp, path);
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
    throw error;
  }
}

/**
 * Safely read `<dataDir>/inbox/inbox.json` and return its positive integer `port`
 * if valid, else `null`. Used only as initial preferred-port fallback when
 * `planner/daemon.json` does not exist yet.
 */
export function readLegacyInboxPort(dataDir: string): number | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(dataDir, "inbox", "inbox.json"), "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const port = (parsed as { port?: unknown }).port;
    if (typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65536) {
      return port;
    }
    return null;
  } catch {
    return null;
  }
}

export function isDaemonPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Matches `asis` or `plannotator` (bare or path, optional `.exe`) or `*.[cm]?[jt]s`
 * followed by `daemon` and optional `--no-open` ONLY.
 */
export function isDaemonServerCommand(command: string): boolean {
  const line = command.trim();
  const tail = DAEMON_SERVER_TAIL.exec(line);
  if (!tail) return false;
  return DAEMON_RUNNER.test(line.slice(0, tail.index));
}

type HealthProbe =
  | { kind: "health"; health: DaemonHealth }
  | { kind: "timeout" }
  | { kind: "none" };

async function probeDaemonHealth(port: number, timeoutMs: number): Promise<HealthProbe> {
  try {
    const response = await fetch(
      `http://127.0.0.1:${port}/api/planner/health`,
      directFetchInit({
        redirect: "error" as const,
        signal: AbortSignal.timeout(timeoutMs),
      }),
    );
    if (!response.ok) return { kind: "none" };
    const body: unknown = await response.json();
    return isDaemonHealth(body) ? { kind: "health", health: body } : { kind: "none" };
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    return name === "TimeoutError" || name === "AbortError" ? { kind: "timeout" } : { kind: "none" };
  }
}

export async function fetchDaemonHealth(port: number, timeoutMs = 1500): Promise<DaemonHealth | null> {
  const probe = await probeDaemonHealth(port, timeoutMs);
  return probe.kind === "health" ? probe.health : null;
}

function daemonProcessMatchesEntry(
  info: ProcessInfo | null,
  entry: Pick<DaemonRegistryEntry, "startedAt">,
): boolean {
  if (!info || !isDaemonServerCommand(info.command)) return false;
  const recorded = Date.parse(entry.startedAt);
  return Number.isFinite(recorded) && info.startedAtMs <= recorded + START_SLACK_MS;
}

function healthMatchesEntry(
  health: DaemonHealth | null,
  entry: Pick<DaemonRegistryEntry, "pid" | "port" | "serverSession">,
): boolean {
  return (
    health !== null &&
    health.ok === true &&
    health.mode === "unified" &&
    health.pid === entry.pid &&
    health.port === entry.port &&
    health.serverSession === entry.serverSession
  );
}

/**
 * Prove that `entry.pid` is the standalone daemon described by `entry`:
 * 1. Health proof: `/api/planner/health` matches `ok`, `mode`, `pid`, `port`, and `serverSession`.
 * 2. Process proof (POSIX): `ps` shows a daemon command started no later than `startedAt + 2000ms`.
 */
export async function proveDaemonProcess(
  entry: Pick<DaemonRegistryEntry, "pid" | "port" | "serverSession" | "startedAt">,
  options: {
    processProof?: boolean;
    timeoutMs?: number;
    health?: (port: number) => Promise<DaemonHealth | null>;
    processInfo?: (pid: number) => ProcessInfo | null;
  } = {},
): Promise<DaemonProof> {
  const health = await (options.health ?? ((port) => fetchDaemonHealth(port, options.timeoutMs ?? 1500)))(entry.port);
  if (healthMatchesEntry(health, entry)) return "health";
  if (options.processProof === false) return null;
  const info = (options.processInfo ?? readProcessInfo)(entry.pid);
  return daemonProcessMatchesEntry(info, entry) ? "process" : null;
}

/** Read the daemon registry and probe live status on loopback. */
export async function daemonStatus(dataDir: string, timeoutMs = 1500): Promise<DaemonStatus> {
  const entry = readDaemonRegistry(dataDir);
  if (!entry) return { state: "missing" };

  const home = daemonHome(dataDir);
  if (entry.home && home && entry.home !== home) {
    return { state: "stopped", entry, reason: "not_ours" };
  }

  const probe = await probeDaemonHealth(entry.port, timeoutMs);
  if (probe.kind === "health") {
    if (healthMatchesEntry(probe.health, entry)) {
      return { state: "running", entry, health: probe.health };
    }
    return { state: "stopped", entry, reason: "other_session" };
  }

  if (!isDaemonPidAlive(entry.pid)) {
    return { state: "stopped", entry, reason: "dead_pid" };
  }
  return probe.kind === "timeout"
    ? { state: "busy", entry }
    : { state: "stopped", entry, reason: "no_answer" };
}

/** Poll until `check` returns a non-null value, or return null on timeout. */
export async function waitForDaemon<T>(
  check: () => Promise<T | null>,
  timeoutMs: number,
  intervalMs = 100,
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== null) return value;
    if (Date.now() >= deadline) return null;
    await new Promise((done) => setTimeout(done, Math.min(intervalMs, Math.max(1, deadline - Date.now()))));
  }
}

function startLockHolders(dataDir: string): number[] | null {
  try {
    return readFileSync(join(daemonStartLockPath(dataDir), START_LOCK_HOLDERS), "utf8")
      .split("\n")
      .map(Number)
      .filter((pid) => Number.isSafeInteger(pid) && pid > 0);
  } catch {
    return null;
  }
}

/** True when all lock holders exited or the lock is older than `DAEMON_START_LOCK_STALE_MS`. */
export function daemonStartLockStale(dataDir: string): boolean {
  const lock = daemonStartLockPath(dataDir);
  if (Date.now() - statSync(lock).mtimeMs > DAEMON_START_LOCK_STALE_MS) return true;
  const pids = startLockHolders(dataDir);
  return pids !== null && pids.length > 0 && !pids.some(isDaemonPidAlive);
}

function createStartLock(lock: string): boolean {
  const named = `${lock}.${process.pid}.${randomBytes(4).toString("hex")}`;
  try {
    mkdirSync(named, { recursive: true, mode: 0o700 });
    writeFileSync(join(named, START_LOCK_HOLDERS), `${process.pid}\n`, { mode: 0o600 });
    renameSync(named, lock);
    return true;
  } catch {
    if (existsSync(lock)) return false;
    try {
      mkdirSync(lock, { mode: 0o700 });
    } catch {
      return false;
    }
    try {
      appendFileSync(join(lock, START_LOCK_HOLDERS), `${process.pid}\n`, { mode: 0o600 });
    } catch {
      // Best effort.
    }
    return true;
  } finally {
    rmSync(named, { recursive: true, force: true });
  }
}

/** Acquire the single-starter lock at `<dataDir>/planner/daemon-start.lock`. */
export function acquireDaemonStartLock(dataDir: string): (() => void) | null {
  const dir = daemonDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = daemonStartLockPath(dataDir);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (!existsSync(lock) && createStartLock(lock)) {
        return () => rmSync(lock, { recursive: true, force: true });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    try {
      if (!daemonStartLockStale(dataDir)) return null;
      rmSync(lock, { recursive: true, force: true });
    } catch {
      // Gone in between; retry.
    }
  }
  return null;
}

/** Register this process as a holder of the daemon start lock (best effort). */
export function joinDaemonStartLock(dataDir: string): void {
  try {
    appendFileSync(join(daemonStartLockPath(dataDir), START_LOCK_HOLDERS), `${process.pid}\n`, { mode: 0o600 });
  } catch {
    // Lock already released or unavailable.
  }
}

async function waitPidGone(pid: number, timeoutMs: number): Promise<boolean> {
  return (await waitForDaemon(async () => (isDaemonPidAlive(pid) ? null : true), timeoutMs, 50)) === true;
}

async function waitInProcessServerStopped(
  entry: Pick<DaemonRegistryEntry, "pid" | "port" | "serverSession">,
  timeoutMs: number,
): Promise<boolean> {
  return (
    (await waitForDaemon(async () => {
      const probe = await probeDaemonHealth(entry.port, 300);
      if (probe.kind === "health" && healthMatchesEntry(probe.health, entry)) return null;
      return probe.kind === "timeout" ? null : true;
    }, timeoutMs, 50)) === true
  );
}

/**
 * Stop the standalone daemon described by `<dataDir>/planner/daemon.json`.
 * Never deletes `daemon.json` so the next start can reuse the port.
 */
export async function stopDaemon(
  dataDir: string,
  options: StopDaemonOptions = {},
): Promise<DaemonStopResult> {
  const timeoutMs = options.timeoutMs ?? 3_000;
  const escalate = options.escalate === true;

  const signalUntilGone = async (entry: DaemonRegistryEntry): Promise<DaemonStopResult> => {
    if (entry.pid === process.pid) {
      return { state: "still_running", pid: entry.pid, reason: "survived" };
    }
    let last: "stop_route" | "SIGTERM" = "stop_route";
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      if (!isDaemonPidAlive(entry.pid)) return { state: "stopped", pid: entry.pid, by: last };
      if (!(await proveDaemonProcess(entry, { processProof: true, timeoutMs: 1_000 }))) {
        return { state: "still_running", pid: entry.pid, reason: "unproven" };
      }
      try {
        process.kill(entry.pid, signal);
      } catch {
        // Exited in between.
      }
      const waitMs = signal === "SIGKILL" ? Math.min(timeoutMs, 2_000) : timeoutMs;
      if (await waitPidGone(entry.pid, waitMs)) {
        return { state: "stopped", pid: entry.pid, by: signal };
      }
      if (signal === "SIGTERM") last = "SIGTERM";
    }
    return { state: "still_running", pid: entry.pid, reason: "survived" };
  };

  let status = await daemonStatus(dataDir);
  if (status.state === "missing") return { state: "not_running" };

  if (status.state === "busy") {
    const busy = status;
    // Try the control stop route first even while busy, then wait for it to answer or exit.
    try {
      await fetch(
        `http://127.0.0.1:${busy.entry.port}/api/planner/control/stop`,
        directFetchInit({
          method: "POST",
          headers: {
            Authorization: `Bearer ${busy.entry.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ data_dir: resolve(dataDir) }),
          signal: AbortSignal.timeout(Math.min(timeoutMs, 1_500)),
        }),
      );
    } catch {
      // Expected if busy; fall through to waiting / escalation.
    }
    if (busy.entry.pid !== process.pid && (await waitPidGone(busy.entry.pid, timeoutMs))) {
      return { state: "stopped", pid: busy.entry.pid, by: "stop_route" };
    }
    const answered = await daemonStatus(dataDir, 1_000);
    if (answered.state === "busy") {
      if (!escalate) return { state: "still_running", pid: busy.entry.pid, reason: "busy" };
      const result = await signalUntilGone(busy.entry);
      return result.state === "still_running" && result.reason === "unproven"
        ? { ...result, reason: "busy" }
        : result;
    }
    status = answered;
  }

  if (status.state === "missing") return { state: "not_running" };

  if (status.state === "stopped") {
    const { entry } = status;
    if (
      status.reason === "no_answer" &&
      escalate &&
      entry.pid !== process.pid &&
      isDaemonPidAlive(entry.pid) &&
      (await proveDaemonProcess(entry, { processProof: true, timeoutMs: 1_000 }))
    ) {
      if (await waitPidGone(entry.pid, timeoutMs)) {
        return { state: "stopped", pid: entry.pid, by: "stop_route" };
      }
      return signalUntilGone(entry);
    }
    return { state: "not_running", stale: { pid: entry.pid, reason: status.reason } };
  }

  const { entry } = status;
  let routeAccepted = false;
  try {
    const response = await fetch(
      `http://127.0.0.1:${entry.port}/api/planner/control/stop`,
      directFetchInit({
        method: "POST",
        headers: {
          Authorization: `Bearer ${entry.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ data_dir: resolve(dataDir) }),
        signal: AbortSignal.timeout(2_000),
      }),
    );
    if (response.status === 409) {
      const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
      if (body?.code === "not_ours") {
        return { state: "not_running", stale: { pid: entry.pid, reason: "not_ours" } };
      }
    }
    routeAccepted = response.ok;
  } catch {
    // May have exited before finishing the HTTP response; check below.
  }

  if (entry.pid === process.pid) {
    if (routeAccepted && (await waitInProcessServerStopped(entry, timeoutMs))) {
      return { state: "stopped", pid: entry.pid, by: "stop_route" };
    }
    return { state: "still_running", pid: entry.pid, reason: "survived" };
  }

  if (routeAccepted && (await waitPidGone(entry.pid, timeoutMs))) {
    return { state: "stopped", pid: entry.pid, by: "stop_route" };
  }
  if (!isDaemonPidAlive(entry.pid)) {
    return { state: "stopped", pid: entry.pid, by: "stop_route" };
  }
  if (!escalate) {
    return { state: "still_running", pid: entry.pid, reason: "survived" };
  }
  return signalUntilGone(entry);
}
