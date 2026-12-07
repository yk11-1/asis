import { createHash, randomBytes, randomInt } from "node:crypto";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readInboxRegistry } from "@plannotator/shared/inbox/registry";
import { gunzipSync, gzipSync } from "node:zlib";
import { HOOK_DIST_DIR, STUB_HTML } from "../../../../tests/helpers/hook-dist-stub";
import { provenInbox, stopProvenInboxes } from "../../../../tests/helpers/inbox-process";
import { NO_BROWSER } from "../../../../tests/helpers/no-browser";
import { assertSandboxedDataDir, refuseRealDataDir } from "../../../../tests/helpers/real-data-dir";
import { startInboxServer } from "../../inbox";
import { isInsideFolder } from "../../inbox-project-root";
import { testHomeRefusal } from "../../test-home-guard";
import { ensureUnifiedServer } from "../client";
import type { GateDecisionResult } from "../gate-hub";
import { daemonDir } from "../registry";
import type { GateRecord, PlanRecord } from "../types";

export type { PlanRecord, PlanRoundRecord as RoundRecord } from "../types";
export type GateDecision = GateDecisionResult;

export const PLANNER = "/api/planner";
const LOOPBACK = "127.0.0.1";
const FORBIDDEN_PORTS = [45283, 59812];
const REQUEST_TIMEOUT_MS = 2_500;
const LONG_POLL_TIMEOUT_MS = 15_000;
export const DEFAULT_INBOX_HEALTH_PATH = "/api/inbox/health";
const HOOK_CLI = resolve(import.meta.dirname, "../../../../apps/hook/server/index.ts");
const START_TIMEOUT_MS = 3_000;

export interface BreakerTarget {
  readonly port: number;
  readonly token: string;
  readonly inboxHealthPath?: string;
  stop(): Promise<void>;
}

type TargetAddress = Pick<BreakerTarget, "port" | "token">;

interface StartTargetOptions {
  env?: Record<string, string | undefined>;
}

export interface PlannerBreakerDriver {
  readonly name: string;
  startTarget(workspace: BreakerWorkspace, options?: StartTargetOptions): Promise<BreakerTarget>;
  createColdStart(workspace: BreakerWorkspace): ColdStartHarness;
}

type Cleanup = () => void | Promise<void>;

export interface BreakerWorkspace {
  root: string;
  dataDir: string;
  env: Record<string, string>;
  defer(cleanup: Cleanup): void;
  close(): Promise<void>;
}

export function assertBreakerPort(port: number): void {
  if (!Number.isInteger(port) || port < 1 || port > 65535 || FORBIDDEN_PORTS.includes(port)) {
    throw new Error(`Breaker refused port ${port}`);
  }
}

export function createBreakerWorkspace(): BreakerWorkspace {
  for (const key of ["ASIS_PORT", "PLANNOTATOR_PORT", "PLANNOTATOR_LIVE_PORT", "ASIS_PLANNER_PORT"]) {
    const value = process.env[key];
    if (value && FORBIDDEN_PORTS.includes(Number(value))) assertBreakerPort(Number(value));
  }
  const root = realpathSync(mkdtempSync(join(tmpdir(), "asis-planner-breaker-")));
  const dataDir = join(root, "data");
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    TMPDIR: dirname(root),
    HOME: join(root, "home"),
    ...(process.platform === "win32" && { USERPROFILE: join(root, "home") }),
    PLANNOTATOR_DATA_DIR: dataDir,
    ASIS_STATE_DIR: join(root, "state"),
    ASIS_PLANNER_PORT: "0",
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_INBOX_CONNECT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
  };
  const overrides = {
    ASIS_DATA_DIR: undefined,
    ASIS_STATE_DIR: env.ASIS_STATE_DIR,
    HOME: env.HOME,
    ...(process.platform === "win32" && { USERPROFILE: env.HOME }),
    ASIS_BROWSER: undefined,
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_INBOX_CONNECT: "0",
    PLANNOTATOR_DATA_DIR: dataDir,
    PLANNOTATOR_BROWSER: NO_BROWSER,
  };
  const previous = new Map(Object.keys(overrides).map((key) => [key, process.env[key]]));
  const restore = () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  try {
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    assertSandboxedDataDir("Planner breaker");
    refuseRealDataDir(env.ASIS_STATE_DIR, "Planner breaker state");
    for (const path of [dataDir, env.ASIS_STATE_DIR, env.HOME]) mkdirSync(path);
  } catch (error) {
    restore();
    rmSync(root, { recursive: true, force: true });
    throw error;
  }

  const cleanups: Cleanup[] = [];
  let closing: Promise<void> | undefined;
  return {
    root,
    dataDir,
    env,
    defer: (cleanup) => cleanups.push(cleanup),
    close: () => closing ??= (async () => {
      const errors: unknown[] = [];
      for (const cleanup of cleanups.reverse()) {
        try {
          await cleanup();
        } catch (error) {
          errors.push(error);
        }
      }
      restore();
      rmSync(root, { recursive: true, force: true });
      if (errors.length) throw new AggregateError(errors, "Planner breaker cleanup failed");
    })(),
  };
}

function localUrl(target: TargetAddress, path: string): string {
  assertBreakerPort(target.port);
  if (!path.startsWith("/") || path.startsWith("//")) throw new Error("Expected a loopback request path");
  return `http://${LOOPBACK}:${target.port}${path}`;
}

export function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

function gitSync(workspace: BreakerWorkspace, cwd: string, ...args: string[]): void {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    env: { ...workspace.env },
    windowsHide: true,
    timeout: REQUEST_TIMEOUT_MS,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  if (!result.success) throw new Error(`git ${args[0]} failed in ${cwd}: ${result.stderr.toString()}`);
}

export function createRealGitRepoWithWorktrees(workspace: BreakerWorkspace, name: string, count = 0) {
  const root = resolve(workspace.root, name);
  if (root === workspace.root || !isInsideFolder(root, workspace.root) || existsSync(root)) {
    throw new Error("Expected a new repository inside the breaker workspace");
  }
  mkdirSync(root, { recursive: true });
  gitSync(workspace, root, "init", "--quiet", "--template=");
  gitSync(workspace, root, "-c", "user.name=Planner fixture", "-c", "user.email=planner@example.invalid",
    "commit", "--quiet", "--allow-empty", "--no-gpg-sign", "-m", "Create fixture");
  const worktrees = Array.from({ length: count }, (_, index) => {
    const path = `${root}-worktree-${index + 1}`;
    gitSync(workspace, root, "worktree", "add", "--quiet", "--detach", path);
    return path;
  });
  return { root, worktrees };
}

export async function waitUntil<T>(probe: () => T | undefined, label: string, timeout = REQUEST_TIMEOUT_MS): Promise<T> {
  const deadline = performance.now() + timeout;
  do {
    const value = probe();
    if (value !== undefined) return value;
    await delay(5);
  } while (performance.now() < deadline);
  throw new Error(`Timed out waiting for ${label}`);
}

interface HttpOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onFlushed?: () => void;
  onResponse?: () => void;
}

export function sendHttpRequest(target: TargetAddress, path: string, options: HttpOptions = {}) {
  assertBreakerPort(target.port);
  const body = options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
  const headers = body === undefined ? options.headers : {
    "Content-Type": "application/json",
    "Content-Length": String(Buffer.byteLength(body)),
    ...options.headers,
  };
  return new Promise<{ status: number; text: string; json<T>(): T }>((complete, reject) => {
    const req = request({
      hostname: LOOPBACK,
      port: target.port,
      path,
      method: options.method ?? "GET",
      headers,
      signal: options.signal,
      agent: false,
    }, (res) => {
      options.onResponse?.();
      const status = res.statusCode ?? 0;
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        complete({ status, text, json: <T>() => JSON.parse(text) as T });
      });
    });
    req.on("finish", () => {
      setImmediate(() => {
        if (req.socket && !req.socket.connecting) options.onFlushed?.();
      });
    });
    req.setTimeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS, () => req.destroy(new Error(`Planner request timed out: ${path}`)));
    req.on("error", reject);
    req.end(body);
  });
}

export interface BreakerEvent {
  type: string;
  data: { type?: string; plan?: PlanRecord; gate?: GateRecord };
  receivedAt: number;
  latencyMs: number;
}

export async function connectPlannerSse(workspace: BreakerWorkspace, target: TargetAddress) {
  const controller = new AbortController();
  const startedAt = performance.now();
  let drain: Promise<void> | undefined;
  const close = async () => {
    controller.abort();
    await drain;
  };
  workspace.defer(close);

  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  const response = await fetch(localUrl(target, `${PLANNER}/events`), {
    signal: controller.signal,
    redirect: "error",
  }).finally(() => clearTimeout(timer));
  if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream") ||
      !response.headers.get("cache-control")?.split(",").some((directive) => directive.trim() === "no-cache")) {
    await response.body?.cancel();
    throw new Error(`Expected Planner SSE stream, got HTTP ${response.status}`);
  }
  const reader = response.body.getReader();
  const events: BreakerEvent[] = [];
  let streamError: unknown;
  let ended = false;
  drain = (async () => {
    const decoder = new TextDecoder();
    let pending = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        for (let split = /\r?\n\r?\n/.exec(pending); split; split = /\r?\n\r?\n/.exec(pending)) {
          const frame = pending.slice(0, split.index);
          pending = pending.slice(split.index + split[0].length);
          const lines = frame.split(/\r?\n/);
          const payload = lines.filter((line) => /^data:/.test(line)).map((line) => line.replace(/^data: ?/, "")).join("\n");
          if (!payload) continue;
          const data = JSON.parse(payload) as BreakerEvent["data"];
          const type = lines.find((line) => line.startsWith("event:"))?.slice(6).trim() ??
            (typeof data.type === "string" ? data.type : "message");
          const receivedAt = performance.now();
          events.push({ type, data, receivedAt, latencyMs: receivedAt - startedAt });
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) streamError = error;
    } finally {
      ended = true;
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  })();
  return {
    events,
    close,
    waitFor: (type: string, match: (event: BreakerEvent) => boolean = () => true) => waitUntil(() => {
      const event = events.find((item) => item.type === type && match(item));
      if (!event && ended) throw streamError ?? new Error(`Planner SSE ended before ${type}`);
      return event;
    }, type),
  };
}

export function gateAuth(target: TargetAddress): Record<string, string> {
  return { Authorization: `Bearer ${target.token}` };
}

export function waitForGate(workspace: BreakerWorkspace, target: TargetAddress, gateId: string) {
  const controller = new AbortController();
  let flushed = false;
  let responseStarted = false;
  let settled = false;
  const result = sendHttpRequest(target, `${PLANNER}/gates/${gateId}/wait`, {
    headers: gateAuth(target),
    signal: controller.signal,
    timeoutMs: LONG_POLL_TIMEOUT_MS,
    onFlushed: () => { flushed = true; },
    onResponse: () => { responseStarted = true; },
  }).finally(() => { settled = true; });
  const finished = result.catch(() => {});
  workspace.defer(async () => {
    controller.abort();
    await finished;
  });
  return {
    result,
    abort: () => controller.abort(),
    settled: () => settled,
    responseStarted: () => responseStarted,
    connected: async () => { await waitUntil(() => flushed || undefined, "waiter request flush"); },
  };
}

type OwnedChild = Pick<ReturnType<typeof Bun.spawn>, "kill" | "exited" | "exitCode" | "signalCode">;

function childIsRunning(child: Pick<OwnedChild, "exitCode" | "signalCode">): boolean {
  return child.exitCode === null && child.signalCode === null;
}

function ownChild(workspace: BreakerWorkspace, child: OwnedChild): void {
  workspace.defer(async () => {
    if (childIsRunning(child)) child.kill("SIGKILL");
    await child.exited;
  });
}

export function spawnWaiterChild(workspace: BreakerWorkspace, target: TargetAddress, gateId: string) {
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", `
    const { request } = require("node:http");
    const req = request(process.argv[1], {
      headers: { Authorization: "Bearer " + process.env.BREAKER_GATE_TOKEN },
      agent: false,
    }, (res) => {
      if (res.statusCode !== 200) throw new Error("Waiter got HTTP " + res.statusCode);
      res.resume();
    });
    req.on("finish", () => setImmediate(() => {
      if (req.socket && !req.socket.connecting) console.log("connected");
    }));
    req.setTimeout(${LONG_POLL_TIMEOUT_MS}, () => req.destroy(new Error("Waiter timed out")));
    req.end();
  `, localUrl(target, `${PLANNER}/gates/${gateId}/wait`)], {
    cwd: workspace.root,
    env: { ...workspace.env, BREAKER_GATE_TOKEN: target.token },
    windowsHide: true,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
  ownChild(workspace, child);
  const reader = child.stdout.getReader();
  const ready = (async () => {
    const decoder = new TextDecoder();
    let output = "";
    try {
      while (!output.includes("\n")) {
        const { done, value } = await reader.read();
        if (done) throw new Error("Waiter exited before connecting");
        output += decoder.decode(value, { stream: true });
      }
      if (output.trim() !== "connected") throw new Error(`Unexpected waiter output: ${output}`);
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
  })();
  void ready.catch(() => {});
  return {
    pid: child.pid,
    ready,
    exited: child.exited,
    get signalCode() { return child.signalCode; },
    terminate: (signal: NodeJS.Signals = "SIGTERM") => child.kill(signal),
  };
}

export interface GateReceipt {
  gateId: string;
  planId: string;
  projectId: string;
  projectName: string;
  version: number;
  isNewVersion: boolean;
  url: string;
}

export interface PlannerHealth {
  ok: boolean;
  mode: string;
  port: number;
  pid: number;
  plannerVersion: number;
  sseClients: number;
  openGates: number;
}

interface OwnerRecord extends TargetAddress {
  pid: number;
}

export interface ColdStartHarness {
  ensureAll(count: number): Promise<OwnerRecord[]>;
  simulateStaleState(): Promise<void>;
  liveServerPids(): number[];
  stopAll(): Promise<void>;
}

function assertWorkspace(workspace: BreakerWorkspace): void {
  if (assertSandboxedDataDir("Planner breaker server") !== workspace.dataDir) {
    throw new Error("Planner breaker server requires the active workspace data directory");
  }
  refuseRealDataDir(workspace.env.ASIS_STATE_DIR, "Planner breaker state");
}

function readBreakerOwner(workspace: BreakerWorkspace) {
  const owner = readInboxRegistry(workspace.dataDir);
  if (owner) assertBreakerPort(owner.port);
  return owner;
}

// Publish missing hook HTML stubs atomically via temp file + hard link so a
// write failure can never leave partial HTML or invalid gzip in apps/hook/dist,
// while EEXIST preserves any file written concurrently by a real build.
const HOOK_STUB_PAGES = ["index.html", "review.html", "inbox.html", "shape.html.gz"] as const;
let stubUsers = 0;
let stubPaths: string[] = [];
function removeBreakerStubs(paths: string[]): void {
  const errors: unknown[] = [];
  for (const path of paths) {
    try {
      const bytes = readFileSync(path);
      const html = path.endsWith(".gz") ? gunzipSync(bytes) : bytes;
      if (html.toString("utf8") === STUB_HTML) rmSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, "Could not remove Planner breaker HTML stubs");
}

function acquireHookStubs(): () => void {
  if (stubUsers === 0) {
    mkdirSync(HOOK_DIST_DIR, { recursive: true });
    const created: string[] = [];
    try {
      for (const page of HOOK_STUB_PAGES) {
        const dest = join(HOOK_DIST_DIR, page);
        if (existsSync(dest)) continue;
        const staged = join(HOOK_DIST_DIR, `.breaker-stub-${process.pid}-${randomBytes(6).toString("hex")}`);
        const payload = page.endsWith(".gz") ? gzipSync(Buffer.from(STUB_HTML, "utf8")) : Buffer.from(STUB_HTML, "utf8");
        try {
          writeFileSync(staged, payload, { flag: "wx", mode: 0o600 });
          linkSync(staged, dest);
          created.push(dest);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        } finally {
          rmSync(staged, { force: true });
        }
      }
      stubPaths = created;
    } catch (error) {
      try {
        removeBreakerStubs(created);
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], "Could not prepare Planner breaker HTML stubs");
      }
      throw error;
    }
  }
  stubUsers++;
  return () => {
    if (--stubUsers === 0) {
      const paths = stubPaths;
      stubPaths = [];
      removeBreakerStubs(paths);
    }
  };
}

function spawnInbox(workspace: BreakerWorkspace, env: NodeJS.ProcessEnv) {
  // The preload guards the CLI's ephemeral bind before it publishes a port
  // that ensureUnifiedServer or the Inbox CLI could subsequently probe.
  return Bun.spawn([process.execPath, "--no-env-file", "--preload", import.meta.path, HOOK_CLI, "inbox", "--no-open"], {
    cwd: workspace.root,
    env: { ...env, ASIS_PLANNER_DETACHED: "1", ASIS_PLANNER_PORT: "0", ASIS_BREAKER_CHILD: "1" },
    windowsHide: true,
    stdin: "ignore", stdout: "ignore", stderr: "inherit",
  });
}

type InboxChild = ReturnType<typeof spawnInbox>;

async function stopChild(workspace: BreakerWorkspace, child: InboxChild, crash = false): Promise<void> {
  const entry = await waitUntil(() => {
    if (!childIsRunning(child)) return null;
    const owner = readBreakerOwner(workspace);
    return owner?.pid === child.pid ? owner : undefined;
  }, "owned Inbox registry or child exit", START_TIMEOUT_MS + 1_000);
  if (entry) {
    if (!crash && await provenInbox(entry, workspace.root)) {
      try {
        const response = await sendHttpRequest(entry, "/api/inbox/control/stop", {
          method: "POST", headers: gateAuth(entry), body: { data_dir: workspace.dataDir },
        });
        if (response.status !== 200) throw new Error(`Stop returned HTTP ${response.status}`);
        await waitUntil(() => !childIsRunning(child) || undefined, "Inbox shutdown", 500);
      } catch {
        // Fall back to signalling only after the shared helper proves ownership again.
      }
    }
    if (childIsRunning(child)) {
      await stopProvenInboxes([{ entry, root: workspace.root }], crash ? { signal: "SIGKILL" } : { graceMs: 500 });
    }
  }
  if (childIsRunning(child)) throw new Error(`Could not stop owned Inbox child ${child.pid}`);
  await child.exited;
}

async function startTarget(workspace: BreakerWorkspace, options?: StartTargetOptions): Promise<BreakerTarget> {
  assertWorkspace(workspace);
  readBreakerOwner(workspace);

  // A standalone canary launched from the user's shell needs a fresh Bun
  // process as well: Bun caches os.homedir() when the process starts.
  if (options?.env || testHomeRefusal()) {
    const releaseStubs = acquireHookStubs();
    let child: InboxChild;
    try {
      child = spawnInbox(workspace, { ...options?.env, ...workspace.env });
    } catch (error) {
      releaseStubs();
      throw error;
    }
    let stopped: Promise<void> | undefined;
    const stop = () => stopped ??= stopChild(workspace, child).finally(releaseStubs);
    workspace.defer(stop);
    try {
      const owner = await waitUntil(() => {
        if (!childIsRunning(child)) throw new Error(`Breaker Inbox exited (${child.exitCode ?? child.signalCode})`);
        const entry = readBreakerOwner(workspace);
        return entry?.pid === child.pid ? entry : undefined;
      }, "breaker Inbox registry", START_TIMEOUT_MS);
      return { port: owner.port, token: owner.token, inboxHealthPath: DEFAULT_INBOX_HEALTH_PATH, stop };
    } catch (error) {
      await stop();
      throw error;
    }
  }

  let candidatePort = randomInt(49152, 65536);
  while (FORBIDDEN_PORTS.includes(candidatePort)) candidatePort = randomInt(49152, 65536);
  assertBreakerPort(candidatePort);
  const inbox = await startInboxServer({ dataDir: workspace.dataDir, port: candidatePort, binaryPath: null, phones: false });
  try {
    assertBreakerPort(inbox.port);
  } catch (error) {
    inbox.stop();
    throw error;
  }
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    inbox.stop();
  };
  workspace.defer(stop);
  return { port: inbox.port, token: inbox.token, inboxHealthPath: DEFAULT_INBOX_HEALTH_PATH, stop };
}

function createColdStart(workspace: BreakerWorkspace): ColdStartHarness {
  assertWorkspace(workspace);
  const children: InboxChild[] = [];
  const active = new Map<AbortController, Promise<OwnerRecord[]>>();
  const liveServerPids = () => children.filter(childIsRunning).map((child) => child.pid);
  let releaseStubs: (() => void) | undefined;
  let stopped: Promise<void> | undefined;
  const stopAll = () => stopped ??= (async () => {
    for (const controller of active.keys()) controller.abort();
    await Promise.allSettled(active.values());
    const shutdown = await Promise.allSettled(children.map((child) => stopChild(workspace, child)));
    const failures = shutdown.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
    try {
      releaseStubs?.();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length) throw new AggregateError(failures, "Cold-start Inbox cleanup failed");
  })();
  workspace.defer(stopAll);

  return {
    async ensureAll(count) {
      if (stopped) throw new Error("Cold-start Inbox harness is stopped");
      assertWorkspace(workspace);
      readBreakerOwner(workspace);
      releaseStubs ??= acquireHookStubs();
      const controller = new AbortController();
      const contenders = Promise.allSettled(Array.from({ length: count }, () => ensureUnifiedServer({
        dataDir: workspace.dataDir,
        env: workspace.env,
        startTimeoutMs: START_TIMEOUT_MS,
        signal: controller.signal,
        async spawnServer({ env }) {
          const child = spawnInbox(workspace, env);
          children.push(child);
          const code = await child.exited;
          if (code !== 0) throw new Error(`Cold-start Inbox exited (${child.signalCode ?? code})`);
        },
      }))).then((results) => results.map((result) => {
        if (result.status === "rejected") throw result.reason;
        assertBreakerPort(result.value.port);
        if (!liveServerPids().includes(result.value.pid)) throw new Error("Cold-start Inbox is not owned by this breaker");
        const { pid, port, token } = result.value;
        return { pid, port, token };
      }));
      active.set(controller, contenders);
      try {
        return await contenders;
      } finally {
        active.delete(controller);
      }
    },
    liveServerPids,
    async simulateStaleState() {
      const owner = readBreakerOwner(workspace);
      const child = children.find((child) => child.pid === owner?.pid && childIsRunning(child));
      if (!owner || !child) throw new Error("Cold-start Inbox is no longer running");
      await stopChild(workspace, child, true);
      if (child.signalCode !== "SIGKILL") throw new Error("Cold-start Inbox did not receive the simulated crash");
      const inboxDir = join(workspace.dataDir, "inbox");
      const plannerDir = daemonDir(workspace.dataDir);
      mkdirSync(plannerDir, { recursive: true, mode: 0o700 });
      writeFileSync(join(plannerDir, "planner-start.lock"), JSON.stringify({
        pid: child.pid, nonce: "stale", startedAt: Date.now(),
      }), { mode: 0o600 });
      writeFileSync(join(inboxDir, "inbox.json"), JSON.stringify(owner), { mode: 0o600 });
    },
    stopAll,
  };
}

const unifiedServerDriver: PlannerBreakerDriver = {
  name: "unified-real",
  startTarget,
  createColdStart,
};

export function getActiveBreakerDriver(): PlannerBreakerDriver {
  return unifiedServerDriver;
}

if (process.env.ASIS_BREAKER_CHILD === "1") {
  const dataDir = assertSandboxedDataDir("Planner breaker Inbox child");
  const root = process.cwd();
  if (dataDir !== join(root, "data") || process.env.PLANNOTATOR_DATA_DIR !== dataDir ||
      process.env.HOME !== join(root, "home") || process.env.PLANNOTATOR_TEST_SANDBOX !== root ||
      process.env.PLANNOTATOR_BROWSER !== NO_BROWSER || process.env.ASIS_BROWSER !== undefined ||
      process.env.ASIS_PLANNER_PORT !== "0") {
    throw new Error("Planner breaker Inbox child requires its sandbox environment");
  }
  refuseRealDataDir(process.env.ASIS_STATE_DIR, "Planner breaker child state");
  delete process.env.ASIS_BREAKER_CHILD;
  // Before publishing its registry the CLI has no endpoint or Inbox identity
  // to prove for shutdown. Bound that phase so an aborted starter can reap it.
  setTimeout(() => {
    if (readInboxRegistry(dataDir)?.pid === process.pid) return;
    console.error("Planner breaker Inbox exited before publishing its registry");
    process.exit(1);
  }, START_TIMEOUT_MS).unref();

  // An OS-selected port can land in either reserved slot. Choose a candidate
  // before binding, and let Bun atomically detect collisions.
  const serve = Bun.serve;
  Bun.serve = ((options: Parameters<typeof serve>[0]) => {
    if (!("port" in options) || options.port !== 0) {
      if ("port" in options && options.port !== undefined) assertBreakerPort(Number(options.port));
      return serve(options);
    }
    for (let attempt = 0; attempt < 64; attempt++) {
      const port = randomInt(49152, 65536);
      if (FORBIDDEN_PORTS.includes(port)) continue;
      assertBreakerPort(port);
      try {
        return serve({ ...options, port });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
      }
    }
    throw new Error("Could not find an available Planner breaker port");
  }) as typeof Bun.serve;
}
