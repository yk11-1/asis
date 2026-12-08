import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fstatSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isAskAiChild } from "@plannotator/shared/child-env";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { readInboxRegistry } from "@plannotator/shared/inbox/registry";
import { withoutRexPane } from "../inbox-launch-env";
import { INBOX_REX_SERVER_ENV, inboxRexServerSocket } from "../inbox-rex-where";
import { daemonDir, readDaemonRegistry } from "./registry.ts";
import type {
  ConceptNoteRecord,
  PlanRecord,
  PlanRoundRecord,
  PlanStatus,
  RepositoryConceptNotes,
  UpsertPlanRoundInput,
} from "./types.ts";
import { DEFAULT_GATE_WAIT_CHUNK_MS, type GateDecisionResult, type GateWaitPending } from "./gate-hub";

export class LegacyInboxDaemonError extends Error {
  readonly port: number;
  constructor(port: number) {
    super(`Asis Inbox on :${port} predates unified planner; run 'asis inbox restart'`);
    this.name = "LegacyInboxDaemonError";
    this.port = port;
  }
}

export class PlannerRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;
  constructor(message: string, status: number, code: string, body: unknown) {
    super(message);
    this.name = "PlannerRequestError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

interface LockOwner {
  pid: number;
  nonce: string;
  startedAt: number;
}
interface LockSnapshot {
  identity: string;
  text: string;
  mtime: number;
  owner: LockOwner | null;
}
interface LockOptions {
  staleMs?: number;
  corruptGraceMs?: number;
}

const errno = (error: unknown) => (error as NodeJS.ErrnoException)?.code;

function safeUnlink(path: string): void {
  try { unlinkSync(path); } catch (error) {
    if (errno(error) !== "ENOENT") throw error;
  }
}

function readLock(path: string): LockSnapshot | null {
  let fd: number;
  try { fd = openSync(path, "r"); } catch (error) {
    if (errno(error) === "ENOENT") return null;
    throw error;
  }
  try {
    const stat = fstatSync(fd, { bigint: true });
    const text = stat.size <= 4096n ? readFileSync(fd, "utf8") : "";
    let owner: LockOwner | null = null;
    try {
      const record = JSON.parse(text) as Partial<LockOwner> | null;
      if (record && typeof record.pid === "number" && Number.isSafeInteger(record.pid) && record.pid > 0 &&
          Number.isFinite(record.startedAt) && typeof record.nonce === "string" && record.nonce) {
        owner = record as LockOwner;
      }
    } catch { /* A partially written lock gets the corruption grace period. */ }
    return { identity: `${stat.dev}:${stat.ino}:${stat.mtimeNs}`, text, mtime: Number(stat.mtimeMs), owner };
  } finally {
    closeSync(fd);
  }
}

function isPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) {
    return errno(error) !== "ESRCH";
  }
}

function ownerRecord(): LockOwner {
  return { pid: process.pid, nonce: randomBytes(16).toString("hex"), startedAt: Date.now() };
}

function createExclusive(path: string, owner: LockOwner): boolean {
  let fd: number;
  try { fd = openSync(path, "wx", 0o600); } catch (error) {
    if (errno(error) === "EEXIST") return false;
    throw error;
  }
  try {
    writeFileSync(fd, JSON.stringify(owner), "utf8");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return true;
}

function isStale(lock: LockSnapshot, staleMs: number, graceMs: number): boolean {
  return lock.owner
    ? !isPidAlive(lock.owner.pid) || Date.now() - lock.owner.startedAt > staleMs
    : Date.now() - lock.mtime > graceMs;
}

function unlinkIfStillStale(path: string, snapshot: LockSnapshot, staleMs: number, graceMs: number): void {
  const current = readLock(path);
  if (current && current.identity === snapshot.identity && current.text === snapshot.text &&
      isStale(current, staleMs, graceMs)) safeUnlink(path);
}

/**
 * A reaper's critical section is synchronous. A dead or stalled reaper
 * can be removed under the next guard. Publish each
 * guard as a hard link to a complete record so a preempted writer can never
 * be mistaken for a crashed one during creation.
 */
function acquireReapGuard(path: string, graceMs: number, depth = 0): (() => void) | null {
  const staleMs = 10_000;
  const existing = readLock(path);
  if (existing) {
    if (depth === 8 || !isStale(existing, staleMs, graceMs)) return null;
    const guard = acquireReapGuard(`${path}.reap`, graceMs, depth + 1);
    if (!guard) return null;
    try { unlinkIfStillStale(path, existing, staleMs, graceMs); } finally { guard(); }
  }

  const owner = ownerRecord();
  const staged = join(dirname(path), `.planner-reap-${owner.nonce}`);
  if (!createExclusive(staged, owner)) return null;
  try {
    linkSync(staged, path);
  } catch (error) {
    if (errno(error) === "EEXIST") return null;
    throw error;
  } finally {
    safeUnlink(staged);
  }
  return () => {
    if (readLock(path)?.owner?.nonce === owner.nonce) safeUnlink(path);
  };
}

export function acquireSingleInstanceLock(lockPath: string, { staleMs = 60_000, corruptGraceMs = 2_000 }: LockOptions = {}): (() => Promise<void>) | null {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  const owner = ownerRecord();
  const existing = readLock(lockPath);
  if (existing && !isStale(existing, staleMs, corruptGraceMs)) return null;
  const guard = acquireReapGuard(`${lockPath}.reap`, corruptGraceMs);
  if (!guard) return null;
  try {
    if (existing) unlinkIfStillStale(lockPath, existing, staleMs, corruptGraceMs);
    if (!createExclusive(lockPath, owner)) return null;
  } finally {
    guard();
  }

  return async () => {
    // An aged live owner can race a reaper. Use the same guard for unlink.
    const deadline = performance.now() + 2_000;
    while (performance.now() < deadline && readLock(lockPath)?.owner?.nonce === owner.nonce) {
      const guard = acquireReapGuard(`${lockPath}.reap`, corruptGraceMs);
      if (!guard) {
        await Bun.sleep(10);
        continue;
      }
      try {
        if (readLock(lockPath)?.owner?.nonce === owner.nonce) safeUnlink(lockPath);
      } finally {
        guard();
      }
      return;
    }
  };
}

export interface UnifiedServer {
  port: number;
  url: string;
  token: string;
  pid: number;
}
interface PlannerHealth {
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
interface SpawnOptions {
  dataDir: string;
  env: NodeJS.ProcessEnv;
}
interface EnsureOptions {
  dataDir?: string;
  env?: NodeJS.ProcessEnv;
  startTimeoutMs?: number;
  waitChunkMs?: number;
  signal?: AbortSignal;
  spawnServer?: (options: SpawnOptions) => void | Promise<void>;
}

async function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!signal) return Bun.sleep(ms);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    await new Promise<void>((complete, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      timer = setTimeout(complete, ms);
    });
  } finally {
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

async function probeDaemonEntry(dataDir: string, timeout: number, signal?: AbortSignal): Promise<UnifiedServer | null> {
  signal?.throwIfAborted();
  const entry = readDaemonRegistry(dataDir);
  if (!entry?.port || !entry.token || timeout <= 0) return null;
  const probeTimeout = AbortSignal.timeout(Math.min(300, timeout));
  try {
    const response = await fetch(`http://127.0.0.1:${entry.port}/api/planner/health`, {
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, probeTimeout]) : probeTimeout,
    });
    if (response.status !== 200) return null;
    const health = await response.json() as Partial<PlannerHealth> | null;
    if (health?.ok !== true || health.mode !== "unified" ||
        health.port !== entry.port || health.pid !== entry.pid) return null;
    if (entry.serverSession && health.serverSession !== entry.serverSession) return null;
    // A replacement may have published a fresh token at the same address.
    if (readDaemonRegistry(dataDir)?.token !== entry.token) return null;
    return { port: entry.port, url: entry.url, token: entry.token, pid: entry.pid };
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

async function probeInboxEntry(dataDir: string, timeout: number, signal?: AbortSignal): Promise<UnifiedServer | null> {
  signal?.throwIfAborted();
  const entry = readInboxRegistry(dataDir);
  if (!entry?.port || !entry.token || timeout <= 0) return null;
  const probeTimeout = AbortSignal.timeout(Math.min(300, timeout));
  try {
    const response = await fetch(`http://127.0.0.1:${entry.port}/api/planner/health`, {
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, probeTimeout]) : probeTimeout,
    });
    if (response.status === 404) {
      let legacyLive = typeof entry.pid === "number" && entry.pid > 0 && isPidAlive(entry.pid);
      if (!legacyLive) {
        const healthTimeout = AbortSignal.timeout(Math.min(300, timeout));
        try {
          const inboxHealth = await fetch(`http://127.0.0.1:${entry.port}/api/inbox/health`, {
            redirect: "error",
            signal: signal ? AbortSignal.any([signal, healthTimeout]) : healthTimeout,
          });
          legacyLive = inboxHealth.status === 200;
        } catch {
          signal?.throwIfAborted();
        }
      }
      if (legacyLive) throw new LegacyInboxDaemonError(entry.port);
      return null;
    }
    const health = await response.json() as Partial<PlannerHealth> | null;
    if (response.status !== 200 || health?.ok !== true || health.mode !== "unified" ||
        health.port !== entry.port || health.pid !== entry.pid) return null;
    // A replacement may have published a fresh token at the same address.
    if (readInboxRegistry(dataDir)?.token !== entry.token) return null;
    return { port: entry.port, url: entry.url, token: entry.token, pid: entry.pid };
  } catch (error) {
    if (error instanceof LegacyInboxDaemonError) throw error;
    signal?.throwIfAborted();
    return null;
  }
}

async function probe(dataDir: string, timeout: number, signal?: AbortSignal): Promise<UnifiedServer | null> {
  const daemon = await probeDaemonEntry(dataDir, timeout, signal);
  if (daemon) return daemon;
  return probeInboxEntry(dataDir, timeout, signal);
}

export function isBunfsScriptPath(script: string | undefined): boolean {
  if (!script) return false;
  const normalized = script.replace(/\\/g, "/");
  return normalized.startsWith("/$bunfs/") || /^\/?[A-Za-z]:\/(?:\$bunfs|~BUN)\//i.test(normalized);
}

export function resolveDetachedSpawnArgs(
  script: string | undefined = process.argv[1],
  pathExists: (path: string) => boolean = existsSync,
): string[] {
  if (!script || isBunfsScriptPath(script)) return [];
  return /\.(?:[cm]?[jt]s)$/.test(script) && pathExists(script) ? [resolve(script)] : [];
}

function spawnDetached({ dataDir, env }: SpawnOptions): Promise<void> {
  const args = resolveDetachedSpawnArgs(process.argv[1]);
  const cwd = daemonDir(dataDir);
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const log = openSync(join(cwd, "daemon.log"), "a", 0o600);
  const childEnv: NodeJS.ProcessEnv = {
    ...withoutRexPane(env),
    ASIS_DATA_DIR: dataDir,
    PLANNOTATOR_DATA_DIR: dataDir,
    ASIS_PLANNER_DETACHED: "1",
    ASIS_DAEMON_DETACHED: "1",
    ASIS_SKIP_BROWSER_OPEN: "1",
    PLANNOTATOR_SKIP_BROWSER_OPEN: "1",
  };
  delete childEnv.PLANNOTATOR_INBOX_DETACHED;
  delete childEnv.PLANNOTATOR_INBOX_LOCK_HELD;
  delete childEnv.ASIS_DAEMON_LOCK_HELD;
  const rexServer = inboxRexServerSocket(env.REX_SERVER);
  if (rexServer && !childEnv[INBOX_REX_SERVER_ENV]) childEnv[INBOX_REX_SERVER_ENV] = rexServer;
  if (isAskAiChild(env)) {
    delete childEnv.PLANNOTATOR_ASK_AI_CHILD;
    delete childEnv.PLANNOTATOR_INBOX_TOOL;
    delete childEnv.PLANNOTATOR_AGENT_TOOL;
  }
  try {
    const child = spawn(process.execPath, [...args, "daemon", "--no-open"], {
      detached: true, cwd, windowsHide: true, stdio: ["ignore", log, log], env: childEnv,
    });
    return new Promise((complete, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (code === 0) complete();
        else reject(new Error(`Asis Daemon exited during startup (${signal ?? code}); see daemon.log`));
      });
      child.unref();
    });
  } finally {
    closeSync(log);
  }
}

export async function ensureUnifiedServer({
  dataDir = getPlannotatorDataDir(),
  env = process.env,
  startTimeoutMs = 20_000,
  signal,
  spawnServer = spawnDetached,
}: EnsureOptions = {}): Promise<UnifiedServer> {
  signal?.throwIfAborted();
  dataDir = resolve(dataDir);
  const deadline = Date.now() + startTimeoutMs;
  const remaining = () => Math.max(0, deadline - Date.now());
  const check = () => probe(dataDir, remaining(), signal);
  const pause = () => sleepAbortable(Math.min(50, remaining()), signal);
  const lockPath = join(daemonDir(dataDir), "planner-start.lock");
  const maxSpawnAttempts = 3;
  let spawnAttempts = 0;
  let lastError: unknown;

  while (remaining()) {
    signal?.throwIfAborted();
    const ready = await check();
    signal?.throwIfAborted();
    if (ready) return ready;
    if (spawnAttempts >= maxSpawnAttempts) break;

    const release = acquireSingleInstanceLock(lockPath, { staleMs: Math.max(startTimeoutMs * 2, 60_000) });
    if (!release) {
      await pause();
      continue;
    }
    try {
      const alreadyRunning = await check();
      signal?.throwIfAborted();
      if (alreadyRunning) return alreadyRunning;
      if (!remaining()) break;
      spawnAttempts++;
      let failed = false;
      try {
        // A child can report an early crash after spawn, while startup is being polled.
        void Promise.resolve(spawnServer({
          dataDir,
          env: { ...env, ASIS_DATA_DIR: dataDir, PLANNOTATOR_DATA_DIR: dataDir },
        })).catch((error) => {
          failed = true;
          lastError = error;
        });
      } catch (error) {
        failed = true;
        lastError = error;
      }
      while (remaining() && !failed) {
        signal?.throwIfAborted();
        const started = await check();
        signal?.throwIfAborted();
        if (started) return started;
        await pause();
      }
    } finally {
      await release();
    }
    // Give existing contenders a chance to recover a failed start.
    await pause();
  }

  signal?.throwIfAborted();
  const detail = lastError instanceof Error ? `: ${lastError.message}` : "";
  const reason = spawnAttempts >= maxSpawnAttempts && remaining()
    ? `after ${maxSpawnAttempts} failed startup attempts`
    : "before the startup deadline";
  throw new Error(`Asis unified server did not become healthy ${reason}${detail}`, { cause: lastError });
}

export interface OpenedPlannerGate {
  shouldOpenBrowser?: boolean;
  launchId?: string;
  activeClients?: number;
  gateId: string;
  planId: string;
  projectId: string;
  projectName: string;
  version: number;
  isNewVersion: boolean;
  url: string;
}

export interface PublishedPlanRound {
  ok: true;
  planId: string;
  projectId: string;
  projectName: string;
  version: number;
  isNewVersion: boolean;
  replayed?: boolean;
  appliedFeedbackRef: string | null;
  feedbackRound: number | null;
  activeClients: number;
  plan: PlanRecord;
  round: Omit<PlanRoundRecord, "content">;
  url: string;
}
interface WaitOptions {
  signal?: AbortSignal;
}
interface WaitGateOptions extends WaitOptions {
  waitMs?: number;
}
interface OpenAndWaitOptions extends WaitGateOptions {
  onOpened?: (gate: OpenedPlannerGate) => void | Promise<void>;
}

export function createPlannerClient(options: EnsureOptions = {}) {
  let server: UnifiedServer | undefined;
  async function ensureServer({ signal = options.signal }: WaitOptions = {}): Promise<UnifiedServer> {
    signal?.throwIfAborted();
    // Each cold-start caller can cancel independently. The startup lock coordinates spawning.
    return server ??= await ensureUnifiedServer({ ...options, signal });
  }

  async function request<T>(path: string, init?: RequestInit, authenticated = false): Promise<T> {
    init?.signal?.throwIfAborted();
    const instance = await ensureServer({ signal: init?.signal ?? undefined });
    init?.signal?.throwIfAborted();
    const headers = new Headers(init?.headers);
    if (authenticated) headers.set("Authorization", `Bearer ${instance.token}`);
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${instance.port}/api/planner${path}`, { ...init, headers, redirect: "error" });
    } catch (error) {
      if (!init?.signal?.aborted && server === instance) server = undefined;
      throw error;
    }
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: string } | null;
      if (response.status === 401 && server === instance) server = undefined;
      const code = body?.error ?? "request_failed";
      throw new PlannerRequestError(`Asis planner: ${code} (HTTP ${response.status})`, response.status, code, body);
    }
    return await response.json() as T;
  }

  async function openGate(input: UpsertPlanRoundInput, { signal }: WaitOptions = {}) {
    const opened = await request<OpenedPlannerGate>("/gates", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal,
    }, true);
    // If the response is lost to cancellation, the hub expires the unattached gate.
    signal?.throwIfAborted();
    return opened;
  }
  async function publishPlan(input: UpsertPlanRoundInput, { signal }: WaitOptions = {}) {
    const published = await request<PublishedPlanRound>("/plans", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal,
    }, true);
    signal?.throwIfAborted();
    return published;
  }
  const getPlan = (planId: string, { signal }: WaitOptions = {}) =>
    request<{ plan: PlanRecord; currentRound: PlanRoundRecord; rounds: Array<Omit<PlanRoundRecord, "content">> }>(
      `/plans/${encodeURIComponent(planId)}`,
      { signal },
    );
  const listPlans = (
    filter?: { projectId?: string; status?: PlanStatus },
    { signal }: WaitOptions = {},
  ) => {
    const params = new URLSearchParams();
    if (filter?.projectId) params.set("projectId", filter.projectId);
    if (filter?.status) params.set("status", filter.status);
    const query = params.toString();
    return request<{ plans: PlanRecord[] }>(query ? `/plans?${query}` : "/plans", { signal });
  };
  const getConceptNotes = (planId: string, { signal }: WaitOptions = {}) =>
    request<RepositoryConceptNotes>(
      `/plans/${encodeURIComponent(planId)}/concept-notes`,
      { signal },
    );
  const saveConceptNotes = (
    planId: string,
    notes: ConceptNoteRecord[],
    expectedRevision?: number,
    { signal }: WaitOptions = {},
  ) =>
    request<RepositoryConceptNotes>(
      `/plans/${encodeURIComponent(planId)}/concept-notes`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
          notes,
        }),
        signal,
      },
    );
  const getPlanRound = (planId: string, version: number, { signal }: WaitOptions = {}) =>
    request<{ round: PlanRoundRecord }>(
      `/plans/${encodeURIComponent(planId)}/rounds/${version}`,
      { signal },
    );
  const waitGate = async (gateId: string, { signal, waitMs }: WaitGateOptions = {}): Promise<GateDecisionResult> => {
    const chunkMs = waitMs ?? options.waitChunkMs ?? DEFAULT_GATE_WAIT_CHUNK_MS;
    const path = `/gates/${encodeURIComponent(gateId)}/wait?waitMs=${encodeURIComponent(String(chunkMs))}`;
    for (;;) {
      signal?.throwIfAborted();
      const response = await request<GateDecisionResult | GateWaitPending>(path, { signal }, true);
      if ("pending" in response && response.pending === true) continue;
      return response as GateDecisionResult;
    }
  };
  const updatePlan = (
    planId: string,
    patch: { title?: string; pinned?: boolean; status?: PlanStatus; bindThread?: string },
    { signal }: WaitOptions = {},
  ) =>
    request<{ plan: PlanRecord }>(`/plans/${encodeURIComponent(planId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
      signal,
    }, true);
  const bindPlanThread = (planId: string, bindThread: string, waitOptions?: WaitOptions) =>
    updatePlan(planId, { bindThread }, waitOptions);
  const releaseBrowserLaunch = (launchId: string, { signal }: WaitOptions = {}) =>
    request<{ ok: true; released: boolean }>("/browser-launch/release", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ launchId }),
      signal,
    }, true);

  return {
    ensureServer,
    health: () => request<PlannerHealth>("/health", { signal: AbortSignal.timeout(1000) }),
    openGate,
    publishPlan,
    getPlan,
    listPlans,
    getConceptNotes,
    saveConceptNotes,
    getPlanRound,
    waitGate,
    updatePlan,
    bindPlanThread,
    releaseBrowserLaunch,
    async openAndWaitGate(input: UpsertPlanRoundInput, { signal, waitMs, onOpened }: OpenAndWaitOptions = {}) {
      signal?.throwIfAborted();
      const opened = await openGate(input, { signal });
      // Start the lease even when onOpened is slow.
      const lease = new AbortController();
      const waiting = waitGate(opened.gateId, {
        signal: signal ? AbortSignal.any([signal, lease.signal]) : lease.signal,
        waitMs,
      });
      void waiting.catch(() => {});
      try {
        await onOpened?.(opened);
        return await waiting;
      } finally {
        lease.abort();
      }
    },
  };
}
