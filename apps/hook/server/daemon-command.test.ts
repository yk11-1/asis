/**
 * Real-process lifecycle tests for `asis daemon` (`--background`, `--open`,
 * `status`, `stop`, `restart`, `--help`), sandboxed in a temp HOME + data dir.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  daemonLogPath,
  daemonRegistryPath,
  daemonStatus,
  isDaemonPidAlive,
  readDaemonRegistry,
  stopDaemon,
} from "@plannotator/server/planner";
import { removeStubbedHtml, stubHookDistHtml } from "../../../tests/helpers/hook-dist-stub";
import { NO_BROWSER } from "../../../tests/helpers/no-browser";
import { DAEMON_COMMAND_USAGE } from "./cli";

const entry = resolve(import.meta.dir, "index.ts");
const roots: string[] = [];
const dataDirs: string[] = [];
let stubs: string[] = [];

beforeAll(() => {
  stubs = stubHookDistHtml();
});

afterAll(() => {
  removeStubbedHtml(stubs);
});

afterEach(async () => {
  for (const dataDir of dataDirs.splice(0)) {
    try {
      await stopDaemon(dataDir, { escalate: true, timeoutMs: 2_000 });
    } catch {
      // Best-effort cleanup of sandboxed daemon.
    }
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

interface Sandbox {
  root: string;
  dataDir: string;
  env: Record<string, string>;
}

function createSandbox(extraEnv: Record<string, string> = {}): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "asis-daemon-cli-")));
  roots.push(root);
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const dataDir = join(root, "data");
  dataDirs.push(dataDir);
  return {
    root,
    dataDir,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: home,
      USERPROFILE: home,
      TMPDIR: tmpdir(),
      ASIS_DATA_DIR: dataDir,
      PLANNOTATOR_DATA_DIR: dataDir,
      ASIS_STATE_DIR: join(root, "state"),
      ASIS_PLANNER_PORT: "0",
      ASIS_BROWSER: NO_BROWSER,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      BROWSER: NO_BROWSER,
      PLANNOTATOR_TEST_SANDBOX: root,
      PLANNOTATOR_UPDATE_CHECK: "0",
      ...extraEnv,
    },
  };
}

async function runCli(
  box: Sandbox,
  args: string[],
  envOverrides: Record<string, string | undefined> = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const env: Record<string, string | undefined> = { ...box.env, ...envOverrides };
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete env[key];
  }
  const proc = Bun.spawn([process.execPath, "run", entry, ...args], {
    cwd: box.root,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

describe("asis daemon CLI", () => {
  test("--help prints DAEMON_COMMAND_USAGE without starting a daemon", async () => {
    const box = createSandbox();
    const res = await runCli(box, ["daemon", "--help"]);
    expect(res.code).toBe(0);
    expect(res.stdout.trim()).toBe(DAEMON_COMMAND_USAGE.trim());
    expect(res.stderr).toBe("");
    expect(readDaemonRegistry(box.dataDir)).toBeNull();
    expect(existsSync(join(box.dataDir, "planner"))).toBe(false);
    expect(existsSync(join(box.dataDir, "inbox"))).toBe(false);
  }, 30_000);

  test("--background starts detached standalone daemon without inbox or sessions, and reuses same PID & token", async () => {
    const box = createSandbox();

    const first = await runCli(box, ["daemon", "--background"]);
    expect(first.code).toBe(0);
    const url = first.stdout.trim();
    expect(url).toMatch(/^http:\/\/asis\.localhost:\d+\/$/);
    expect(first.stderr).not.toContain("Plannotator Inbox");

    const reg = readDaemonRegistry(box.dataDir);
    expect(reg).not.toBeNull();
    expect(reg!.url).toBe(url);
    expect(isDaemonPidAlive(reg!.pid)).toBe(true);
    expect(existsSync(daemonRegistryPath(box.dataDir))).toBe(true);
    expect(existsSync(daemonLogPath(box.dataDir))).toBe(true);
    expect(existsSync(join(box.dataDir, "inbox"))).toBe(false);
    expect(existsSync(join(box.dataDir, "sessions"))).toBe(false);

    // Health endpoint responds with unified mode and matching identity.
    const healthRes = await fetch(`http://127.0.0.1:${reg!.port}/api/planner/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({
      ok: true,
      mode: "unified",
      port: reg!.port,
      pid: reg!.pid,
      serverSession: reg!.serverSession,
    });

    // Second --background reuses the exact same PID and token.
    const second = await runCli(box, ["daemon", "--background"]);
    expect(second.code).toBe(0);
    expect(second.stdout.trim()).toBe(url);
    const regAfter = readDaemonRegistry(box.dataDir);
    expect(regAfter!.pid).toBe(reg!.pid);
    expect(regAfter!.token).toBe(reg!.token);
    expect(regAfter!.serverSession).toBe(reg!.serverSession);
  }, 60_000);

  test("status, status --json, restart, and stop full lifecycle with Asis Daemon branding", async () => {
    const box = createSandbox();

    // Never started -> status exits 1.
    const beforePlain = await runCli(box, ["daemon", "status"]);
    expect(beforePlain.code).toBe(1);
    expect(beforePlain.stdout).toContain("Asis Daemon: not running");
    expect(beforePlain.stdout).not.toContain("Plannotator Inbox");

    const beforeJson = await runCli(box, ["daemon", "status", "--json"]);
    expect(beforeJson.code).toBe(1);
    expect(JSON.parse(beforeJson.stdout)).toMatchObject({
      state: "never_started",
      running: false,
      pid: null,
      url: null,
      data_dir: box.dataDir,
    });

    // Start detached.
    const started = await runCli(box, ["daemon", "--background"]);
    expect(started.code).toBe(0);
    const initial = readDaemonRegistry(box.dataDir)!;
    expect(initial).not.toBeNull();

    // Running -> status and status --json exit 0 with Asis Daemon text.
    const runningPlain = await runCli(box, ["daemon", "status"]);
    expect(runningPlain.code).toBe(0);
    expect(runningPlain.stdout).toContain("Asis Daemon: running");
    expect(runningPlain.stdout).toContain(initial.url);
    expect(runningPlain.stdout).toContain(String(initial.pid));
    expect(runningPlain.stdout).toContain(box.dataDir);
    expect(runningPlain.stdout).not.toContain("Plannotator Inbox");

    const runningJson = await runCli(box, ["daemon", "status", "--json"]);
    expect(runningJson.code).toBe(0);
    expect(JSON.parse(runningJson.stdout)).toMatchObject({
      state: "running",
      running: true,
      reason: null,
      url: initial.url,
      port: initial.port,
      pid: initial.pid,
      version: initial.version,
      started_at: initial.startedAt,
      data_dir: box.dataDir,
      record: daemonRegistryPath(box.dataDir),
    });

    // Restart -> rotates token & serverSession, keeps port (unset ASIS_PLANNER_PORT=0 so previousPort is reused).
    const restarted = await runCli(box, ["daemon", "restart"], { ASIS_PLANNER_PORT: undefined });
    expect(restarted.code).toBe(0);
    expect(restarted.stderr).toContain("Asis Daemon");
    expect(restarted.stderr).not.toContain("Plannotator Inbox");
    const next = readDaemonRegistry(box.dataDir)!;
    expect(restarted.stdout.trim()).toBe(next.url);
    expect(next.port).toBe(initial.port);
    expect(next.pid).not.toBe(initial.pid);
    expect(next.token).not.toBe(initial.token);
    expect(next.serverSession).not.toBe(initial.serverSession);
    expect(isDaemonPidAlive(initial.pid)).toBe(false);
    expect(isDaemonPidAlive(next.pid)).toBe(true);

    // Stop -> clean stop via /api/planner/control/stop (no SIG escalation), exits 0.
    const stopped = await runCli(box, ["daemon", "stop"]);
    expect(stopped.code).toBe(0);
    expect(stopped.stdout).toContain(`Stopped the Asis Daemon (pid ${next.pid}).`);
    expect(stopped.stdout).not.toContain("SIG");
    expect(stopped.stdout).not.toContain("Plannotator Inbox");
    expect(isDaemonPidAlive(next.pid)).toBe(false);

    // Status after stop -> exits 1 with stopped / dead_pid.
    const afterPlain = await runCli(box, ["daemon", "status"]);
    expect(afterPlain.code).toBe(1);
    expect(afterPlain.stdout).toContain("Asis Daemon: not running");
    expect(afterPlain.stdout).not.toContain("Plannotator Inbox");

    const afterJson = await runCli(box, ["daemon", "status", "--json"]);
    expect(afterJson.code).toBe(1);
    expect(JSON.parse(afterJson.stdout)).toMatchObject({
      state: "stopped",
      running: false,
      reason: "dead_pid",
      pid: next.pid,
    });
    expect((await daemonStatus(box.dataDir)).state).toBe("stopped");

    // Stopping again exits 0 cleanly and starts nothing.
    const stopAgain = await runCli(box, ["daemon", "stop"]);
    expect(stopAgain.code).toBe(0);
    expect(stopAgain.stdout).toContain("No Asis Daemon is running");
  }, 60_000);

  test("--open starts detached and prints SSH port-forward hint in remote session", async () => {
    const box = createSandbox();
    const localRes = await runCli(box, ["daemon", "--open"]);
    expect(localRes.code).toBe(0);
    const reg = readDaemonRegistry(box.dataDir)!;
    expect(reg).not.toBeNull();
    expect(localRes.stdout.trim()).toBe(reg.url);
    expect(existsSync(join(box.dataDir, "inbox"))).toBe(false);

    // Remote session with default browser intent: openBrowserDetached skips
    // local openers and returns "remote", printing the SSH port-forward hint.
    const remoteRes = await runCli(box, ["daemon", "--open"], {
      ASIS_REMOTE: "1",
      PLANNOTATOR_REMOTE: "1",
      ASIS_BROWSER: undefined,
      PLANNOTATOR_BROWSER: undefined,
      BROWSER: undefined,
      WAYLAND_DISPLAY: undefined,
      DISPLAY: undefined,
    });
    expect(remoteRes.code).toBe(0);
    expect(remoteRes.stdout.trim()).toBe(reg.url);
    expect(remoteRes.stderr).toContain(`ssh -L ${reg.port}:127.0.0.1:${reg.port}`);
  }, 60_000);

  test("refuses --json on stop/restart and unknown options without starting a daemon", async () => {
    const box = createSandbox();
    for (const args of [
      ["daemon", "stop", "--json"],
      ["daemon", "restart", "--json"],
      ["daemon", "status", "--xml"],
      ["daemon", "--open", "--background"],
      ["daemon", "--bogus"],
    ]) {
      const res = await runCli(box, args);
      expect(res.code).toBe(1);
      expect(res.stderr).toContain("asis daemon --help");
    }
    expect(readDaemonRegistry(box.dataDir)).toBeNull();
  }, 30_000);

  test("concurrent --background starters converge on a single daemon PID", async () => {
    const box = createSandbox();
    const results = await Promise.all([
      runCli(box, ["daemon", "--background"]),
      runCli(box, ["daemon", "--background"]),
      runCli(box, ["daemon", "--background"]),
    ]);
    for (const res of results) expect(res.code).toBe(0);
    const urls = new Set(results.map((r) => r.stdout.trim()));
    expect(urls.size).toBe(1);
    const reg = readDaemonRegistry(box.dataDir)!;
    expect(urls.has(reg.url)).toBe(true);
    expect(isDaemonPidAlive(reg.pid)).toBe(true);
  }, 60_000);
});
