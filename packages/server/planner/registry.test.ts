import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acquireDaemonStartLock,
  daemonDir,
  daemonHome,
  daemonLogPath,
  daemonRegistryPath,
  daemonStartLockPath,
  daemonStatus,
  isDaemonPidAlive,
  isDaemonServerCommand,
  proveDaemonProcess,
  readDaemonRegistry,
  readLegacyInboxPort,
  stopDaemon,
  waitForDaemon,
  writeDaemonRegistry,
  type DaemonRegistryEntry,
} from "./registry.ts";

const roots: string[] = [];
const servers: Array<ReturnType<typeof Bun.serve>> = [];
const children: Array<{ kill: (signal?: number | NodeJS.Signals) => void }> = [];

afterEach(() => {
  for (const child of children.splice(0)) {
    try {
      child.kill("SIGKILL");
    } catch {
      // Already exited.
    }
  }
  for (const server of servers.splice(0)) {
    server.stop(true);
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function makeRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "asis-daemon-registry-")));
  roots.push(root);
  return root;
}

function makeEntry(overrides: Partial<DaemonRegistryEntry> = {}): DaemonRegistryEntry {
  return {
    v: 1,
    pid: process.pid,
    port: 45283,
    url: "http://asis.localhost:45283/",
    version: "0.1.0-test",
    token: "a".repeat(64),
    serverSession: "b".repeat(32),
    startedAt: new Date().toISOString(),
    ...overrides,
  };
}

function freeDeadPort(): number {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  const port = probe.port as number;
  probe.stop(true);
  return port;
}

describe("daemon registry paths, atomic read/write, and legacy inbox port fallback", () => {
  test("writes atomically with 0600 permissions and reads back identically", () => {
    const dataDir = makeRoot();
    expect(readDaemonRegistry(dataDir)).toBeNull();
    expect(daemonDir(dataDir)).toBe(join(dataDir, "planner"));
    expect(daemonRegistryPath(dataDir)).toBe(join(dataDir, "planner", "daemon.json"));
    expect(daemonStartLockPath(dataDir)).toBe(join(dataDir, "planner", "daemon-start.lock"));
    expect(daemonLogPath(dataDir)).toBe(join(dataDir, "planner", "daemon.log"));

    const entry = makeEntry({ port: 41234, url: "http://asis.localhost:41234/" });
    writeDaemonRegistry(dataDir, entry);

    const read = readDaemonRegistry(dataDir);
    expect(read).toEqual(entry);
    if (process.platform !== "win32") {
      expect(statSync(daemonRegistryPath(dataDir)).mode & 0o777).toBe(0o600);
      expect(statSync(daemonDir(dataDir)).mode & 0o777).toBe(0o700);
    }
    expect(daemonHome(dataDir)).toMatch(/^\d+:\d+$/);
  });

  test("returns null for corrupt or schema-invalid JSON", () => {
    const dataDir = makeRoot();
    mkdirSync(daemonDir(dataDir), { recursive: true });
    writeFileSync(daemonRegistryPath(dataDir), "{ not-json", "utf8");
    expect(readDaemonRegistry(dataDir)).toBeNull();

    writeFileSync(daemonRegistryPath(dataDir), JSON.stringify({ v: 2, pid: 1, port: 8080 }), "utf8");
    expect(readDaemonRegistry(dataDir)).toBeNull();

    writeFileSync(
      daemonRegistryPath(dataDir),
      JSON.stringify({ ...makeEntry(), token: "too-short" }),
      "utf8",
    );
    expect(readDaemonRegistry(dataDir)).toBeNull();
  });

  test("readLegacyInboxPort reads valid integer port from inbox/inbox.json and ignores invalid values", () => {
    const dataDir = makeRoot();
    expect(readLegacyInboxPort(dataDir)).toBeNull();

    mkdirSync(join(dataDir, "inbox"), { recursive: true });
    writeFileSync(join(dataDir, "inbox", "inbox.json"), JSON.stringify({ port: 45283 }), "utf8");
    expect(readLegacyInboxPort(dataDir)).toBe(45283);

    writeFileSync(join(dataDir, "inbox", "inbox.json"), JSON.stringify({ port: 0 }), "utf8");
    expect(readLegacyInboxPort(dataDir)).toBeNull();

    writeFileSync(join(dataDir, "inbox", "inbox.json"), JSON.stringify({ port: 70000 }), "utf8");
    expect(readLegacyInboxPort(dataDir)).toBeNull();

    writeFileSync(join(dataDir, "inbox", "inbox.json"), JSON.stringify({ port: "45283" }), "utf8");
    expect(readLegacyInboxPort(dataDir)).toBeNull();

    writeFileSync(join(dataDir, "inbox", "inbox.json"), "corrupt", "utf8");
    expect(readLegacyInboxPort(dataDir)).toBeNull();
  });

  test("start lock prevents concurrent starters and releases cleanly", () => {
    const dataDir = makeRoot();
    const release = acquireDaemonStartLock(dataDir);
    expect(release).not.toBeNull();
    expect(acquireDaemonStartLock(dataDir)).toBeNull();
    release!();
    const second = acquireDaemonStartLock(dataDir);
    expect(second).not.toBeNull();
    second!();
  });
});

describe("isDaemonServerCommand", () => {
  test("accepts asis/plannotator binaries and script invocations for daemon with optional --no-open", () => {
    for (const cmd of [
      "asis daemon",
      "asis daemon --no-open",
      "/home/mr/.local/bin/asis daemon --no-open",
      "/Users/a b/.local/bin/asis daemon",
      "C:\\Users\\me\\asis.exe daemon",
      "plannotator daemon",
      "/usr/local/bin/plannotator daemon --no-open",
      "bun run index.ts daemon --no-open",
      "/opt/bun /work/apps/hook/server/index.ts daemon",
      "node dist/cli.mjs daemon --no-open",
    ]) {
      expect(isDaemonServerCommand(cmd)).toBe(true);
    }
  });

  test("rejects subcommands, non-server flags, and unrelated commands", () => {
    for (const cmd of [
      "asis daemon status",
      "asis daemon stop",
      "asis daemon restart",
      "asis daemon --background",
      "asis daemon --open",
      "plannotator daemon status",
      "grep asis daemon",
      "my-asis daemon",
      "asis inbox --no-open",
      "vim daemon",
      "",
    ]) {
      expect(isDaemonServerCommand(cmd)).toBe(false);
    }
  });
});

describe("daemonStatus and proveDaemonProcess", () => {
  test("reports missing when daemon.json does not exist", async () => {
    const dataDir = makeRoot();
    expect(await daemonStatus(dataDir)).toEqual({ state: "missing" });
  });

  test("reports running when health matches pid, port, and serverSession", async () => {
    const dataDir = makeRoot();
    const session = "s".repeat(32);
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/api/planner/health") {
          return Response.json({
            ok: true,
            mode: "unified",
            port: server.port,
            pid: process.pid,
            plannerVersion: 1,
            sseClients: 0,
            openGates: 0,
            serverSession: session,
            version: "0.1.0-test",
          });
        }
        return new Response("not found", { status: 404 });
      },
    });
    servers.push(server);
    mkdirSync(daemonDir(dataDir), { recursive: true });
    const entry = makeEntry({
      pid: process.pid,
      port: server.port as number,
      url: `http://asis.localhost:${server.port}/`,
      serverSession: session,
      home: daemonHome(dataDir) ?? undefined,
    });
    writeDaemonRegistry(dataDir, entry);

    const status = await daemonStatus(dataDir);
    expect(status.state).toBe("running");
    if (status.state === "running") {
      expect(status.entry).toEqual(entry);
      expect(status.health.serverSession).toBe(session);
    }
    expect(await proveDaemonProcess(entry)).toBe("health");
  });

  test("reports other_session when server responds with a different serverSession", async () => {
    const dataDir = makeRoot();
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/api/planner/health") {
          return Response.json({
            ok: true,
            mode: "unified",
            port: server.port,
            pid: process.pid,
            plannerVersion: 1,
            sseClients: 0,
            openGates: 0,
            serverSession: "different-session",
          });
        }
        return new Response("", { status: 404 });
      },
    });
    servers.push(server);
    const entry = makeEntry({
      pid: process.pid,
      port: server.port as number,
      serverSession: "expected-session",
    });
    writeDaemonRegistry(dataDir, entry);

    expect(await daemonStatus(dataDir)).toEqual({
      state: "stopped",
      entry,
      reason: "other_session",
    });
  });

  test("reports dead_pid when pid has exited and port does not answer", async () => {
    const dataDir = makeRoot();
    // Spawn a tiny short-lived child so we get a guaranteed-dead PID.
    const exited = Bun.spawn([process.execPath, "-e", ""], { stdout: "ignore", stderr: "ignore", stdin: "ignore" });
    await exited.exited;
    expect(isDaemonPidAlive(exited.pid)).toBe(false);

    const entry = makeEntry({
      pid: exited.pid,
      port: freeDeadPort(),
    });
    writeDaemonRegistry(dataDir, entry);

    expect(await daemonStatus(dataDir)).toEqual({
      state: "stopped",
      entry,
      reason: "dead_pid",
    });
  });

  test("reports not_ours when entry.home differs from current planner dir identity", async () => {
    const dataDir = makeRoot();
    mkdirSync(daemonDir(dataDir), { recursive: true });
    const entry = makeEntry({
      home: "0:0",
      port: freeDeadPort(),
    });
    writeDaemonRegistry(dataDir, entry);

    expect(await daemonStatus(dataDir)).toEqual({
      state: "stopped",
      entry,
      reason: "not_ours",
    });
  });

  test("waitForDaemon resolves once predicate returns non-null and returns null on timeout", async () => {
    let attempts = 0;
    const hit = await waitForDaemon(async () => (++attempts >= 3 ? "ready" : null), 500, 10);
    expect(hit).toBe("ready");

    const miss = await waitForDaemon(async () => null, 40, 10);
    expect(miss).toBeNull();
  });
});

describe("stopDaemon", () => {
  test("verifies Bearer token on POST /api/planner/control/stop, leaves daemon.json intact", async () => {
    const dataDir = makeRoot();
    const expectedToken = "t".repeat(64);
    const session = "c".repeat(32);
    let stopRequests = 0;
    let authorizedStops = 0;

    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/api/planner/health") {
          return Response.json({
            ok: true,
            mode: "unified",
            port: server.port,
            pid: process.pid,
            plannerVersion: 1,
            sseClients: 0,
            openGates: 0,
            serverSession: session,
          });
        }
        if (path === "/api/planner/control/stop" && req.method === "POST") {
          stopRequests++;
          if (req.headers.get("authorization") !== `Bearer ${expectedToken}`) {
            return Response.json({ error: "unauthorized" }, { status: 401 });
          }
          authorizedStops++;
          setTimeout(() => server.stop(true), 10);
          return Response.json({ ok: true });
        }
        return new Response("", { status: 404 });
      },
    });
    servers.push(server);
    const boundPort = server.port as number;

    mkdirSync(daemonDir(dataDir), { recursive: true });
    const home = daemonHome(dataDir) ?? undefined;

    // Wrong token is rejected (401) and server keeps running.
    writeDaemonRegistry(
      dataDir,
      makeEntry({
        pid: process.pid,
        port: boundPort,
        token: "w".repeat(64),
        serverSession: session,
        home,
      }),
    );
    const rejected = await stopDaemon(dataDir, { timeoutMs: 300 });
    expect(rejected).toEqual({ state: "still_running", pid: process.pid, reason: "survived" });
    expect(stopRequests).toBe(1);
    expect(authorizedStops).toBe(0);
    expect((await daemonStatus(dataDir)).state).toBe("running");

    // Matching token stops the server cleanly and preserves daemon.json for port reuse.
    writeDaemonRegistry(
      dataDir,
      makeEntry({
        pid: process.pid,
        port: boundPort,
        token: expectedToken,
        serverSession: session,
        home,
      }),
    );
    const stopped = await stopDaemon(dataDir, { timeoutMs: 1_000 });
    expect(stopped).toEqual({ state: "stopped", pid: process.pid, by: "stop_route" });
    expect(authorizedStops).toBe(1);
    expect(existsSync(daemonRegistryPath(dataDir))).toBe(true);
    expect(readDaemonRegistry(dataDir)?.port).toBe(boundPort);
    expect((await daemonStatus(dataDir)).state).toBe("stopped");
  });

  test("escalates to SIGTERM/SIGKILL only on a proven external daemon process", async () => {
    const root = makeRoot();
    const fakeDir = join(root, "fake");
    mkdirSync(fakeDir, { recursive: true });
    const script = join(fakeDir, "index.ts");
    const portFile = join(fakeDir, "port");
    const session = "e".repeat(32);
    writeFileSync(
      script,
      `
      process.on("SIGTERM", () => {});
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(req) {
          const path = new URL(req.url).pathname;
          if (path === "/api/planner/health") {
            return Response.json({
              ok: true,
              mode: "unified",
              port: server.port,
              pid: process.pid,
              plannerVersion: 1,
              sseClients: 0,
              openGates: 0,
              serverSession: ${JSON.stringify(session)},
            });
          }
          if (path === "/api/planner/control/stop") {
            return Response.json({ ok: true });
          }
          return new Response("", { status: 404 });
        },
      });
      await Bun.write(${JSON.stringify(portFile)}, String(server.port));
      setInterval(() => {}, 1000);
      `,
      "utf8",
    );

    const proc = Bun.spawn([process.execPath, script, "daemon", "--no-open"], {
      cwd: fakeDir,
      stdout: "ignore",
      stderr: "ignore",
      stdin: "ignore",
    });
    children.push(proc);

    const port = await waitForDaemon(
      async () => (existsSync(portFile) ? Number(await Bun.file(portFile).text()) : null),
      5_000,
      25,
    );
    expect(port).toBeGreaterThan(0);

    const dataDir = join(root, "data");
    mkdirSync(daemonDir(dataDir), { recursive: true });
    writeDaemonRegistry(
      dataDir,
      makeEntry({
        pid: proc.pid,
        port: port!,
        url: `http://asis.localhost:${port}/`,
        serverSession: session,
        home: daemonHome(dataDir) ?? undefined,
      }),
    );

    // Without escalate, it survives stop_route and reports still_running.
    const noEscalate = await stopDaemon(dataDir, { timeoutMs: 300, escalate: false });
    expect(noEscalate).toEqual({ state: "still_running", pid: proc.pid, reason: "survived" });
    expect(isDaemonPidAlive(proc.pid)).toBe(true);

    // With escalate, SIGTERM is ignored so SIGKILL terminates it.
    const escalated = await stopDaemon(dataDir, { timeoutMs: 300, escalate: true });
    expect(escalated).toEqual({ state: "stopped", pid: proc.pid, by: "SIGKILL" });
    expect(isDaemonPidAlive(proc.pid)).toBe(false);
    expect(existsSync(daemonRegistryPath(dataDir))).toBe(true);
  }, 15_000);
});
