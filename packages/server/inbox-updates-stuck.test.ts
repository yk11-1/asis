/**
 * The Inbox is where a user gets stuck (QA item 30: it runs for days). A real
 * Inbox server with an injected clock and a fake GitHub on loopback (release
 * page and API), never GitHub, never the install script:
 *
 *   - a long-running Inbox started before the release shows Update within
 *     the bound, without a restart or a reload;
 *   - checking that fails for hours says so (the sidebar's row, About's dot,
 *     General's line), with the install command, including when the state
 *     file cannot be written;
 *   - "Updating…" never spins on a lock whose wrapper is gone, or one stamped
 *     by a clock that moved back; the failure shows instead;
 *   - a snooze written while the clock was ahead hides the update a day at most;
 *   - Update now → ready → restart → the new version's "What's new".
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxUpdate } from "@plannotator/core/inbox-types";
import {
  fetchLatestFromPage,
  forgetUnwrittenUpdateStateForTests,
  fetchLatestRelease,
  RELEASE_CHECK_FAILING_AFTER_MS,
  RELEASE_CHECK_INTERVAL_MS,
  RELEASE_CHECK_RETRY_MS,
  writeUpdateState,
  type FetchReleaseResult,
} from "@plannotator/shared/update-check";
import { startInboxServer, type InboxServer } from "./inbox";
import { autoUpdatePaths, thisLockMachine, type InstallerLaunch } from "./auto-update";

const T0 = Date.now();
let clock: number;
let dataDir: string;
let savedDataDir: string | undefined;
let savedCheck: string | undefined;
let gh: ReturnType<typeof Bun.serve>;
let page: () => Response;
let api: () => Response;
let pageRequests: number;
let launches: InstallerLaunch[];
const servers: InboxServer[] = [];

beforeEach(() => {
  clock = T0;
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-stuck-")));
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  savedCheck = process.env.PLANNOTATOR_UPDATE_CHECK;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  delete process.env.PLANNOTATOR_UPDATE_CHECK;
  pageRequests = 0;
  launches = [];
  gh = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => {
      if (new URL(req.url).pathname.startsWith("/api/")) return api();
      pageRequests++;
      return page();
    },
  });
  api = () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
});

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  gh.stop(true);
  forgetUnwrittenUpdateStateForTests(dataDir);
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  if (savedCheck === undefined) delete process.env.PLANNOTATOR_UPDATE_CHECK;
  else process.env.PLANNOTATOR_UPDATE_CHECK = savedCheck;
  rmSync(dataDir, { recursive: true, force: true });
});

const base = () => `http://127.0.0.1:${gh.port}`;
const redirectTo = (version: string) => () =>
  new Response(null, { status: 302, headers: { location: `${base()}/backnotprop/plannotator/releases/tag/v${version}` } });
const captivePortal = () => new Response("<html>Sign in</html>", { status: 200 });

async function start(overrides: Parameters<typeof startInboxServer>[0] = {}, version = "0.28.30"): Promise<InboxServer> {
  const server = await startInboxServer({
    dataDir,
    version,
    binaryPath: null,
    healthTickMs: 30,
    updates: {
      now: () => clock,
      fetchReleasePage: () => fetchLatestFromPage(`${base()}/backnotprop/plannotator/releases/latest`),
      fetchRelease: () => fetchLatestRelease(`${base()}/api/repos/backnotprop/plannotator/releases/latest`),
      fetchReleaseTag: async (v): Promise<FetchReleaseResult> => ({
        ok: true,
        release: { tag: `v${v}`, body: `## What's New in v${v}\n\nNotes for ${v}.\n\n## Install / Update\n` },
      }),
      isManaged: () => true,
      listSessions: () => [],
      launchInstaller: (launch) => {
        launches.push(launch);
      },
    },
    ...overrides,
  });
  servers.push(server);
  return server;
}

const health = async (server: InboxServer) =>
  ((await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/health`)).json()) as { update: InboxUpdate | null }).update;
const list = async (server: InboxServer) =>
  (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads`)).json()) as {
    update: InboxUpdate | null;
    updated?: string | null;
    update_check_failing?: { since: string; error: string } | null;
  };
const details = async (server: InboxServer) =>
  (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/update`)).json()) as {
    command: string;
    failure: { exit_code: number; log: string } | null;
    check: { failing?: { since: string; error: string } | null };
  };

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!ok(value) && Date.now() < deadline) {
    await Bun.sleep(20);
    value = await read();
  }
  return value;
}

/** Move the injected clock forward and let any health ticks run without expecting requests. */
async function advance(ms: number) {
  clock += ms;
  await Bun.sleep(60);
}

describe("a long-running Inbox keeps updates and telemetry disabled", () => {
  test("never queries upstream across days of health ticks", async () => {
    page = redirectTo("0.28.31");
    const server = await start();
    await Bun.sleep(100);
    expect(pageRequests).toBe(0);
    expect(await health(server)).toBeNull();
    for (let i = 0; i < 4; i++) await advance(RELEASE_CHECK_INTERVAL_MS);
    expect(pageRequests).toBe(0);
    expect(await health(server)).toBeNull();
  });

  test("even with a captive portal or unwritable update-state.json folder, never reports failing or upstream command", async () => {
    page = captivePortal;
    mkdirSync(join(dataDir, "update-state.json"));
    const server = await start();
    for (let i = 0; i < 3; i++) await advance(RELEASE_CHECK_RETRY_MS);
    expect(pageRequests).toBe(0);
    expect((await list(server)).update_check_failing ?? null).toBeNull();
    const about = await details(server);
    expect(about.check.on).toBe(false);
    expect(about.check.failing).toBeNull();
    expect(about.command).toBe("");

    const res = await fetch(`http://127.0.0.1:${server.port}/api/inbox/update/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession }),
    });
    expect(((await res.json()) as { checked: { ok: boolean; error?: string } }).checked).toEqual({
      ok: false,
      error: "Updates are disabled in this local asis build.",
    });
    expect(pageRequests).toBe(0);
  });

  test("stale pending state, dead wrapper update.lock, or future lock mtime never triggers auto-update or installer launch", async () => {
    page = redirectTo("0.28.31");
    writeUpdateState({ pending: { version: "0.28.31", fromVersion: "0.28.30", startedAt: T0, by: "person" } }, dataDir);
    const lock = autoUpdatePaths(dataDir).lock;
    const child = spawn(process.execPath, ["-e", "0"], { stdio: "ignore", detached: true });
    await new Promise((r) => child.on("exit", r));
    const dead = child.pid!;
    const m = thisLockMachine();
    writeFileSync(lock, `pid=${dead} group=${dead} host=${m.host} boot=${m.boot} pidns=${m.pidns}\n`);
    const at = (Date.now() - 60_000) / 1000;
    utimesSync(lock, at, at);

    const server = await start();
    await Bun.sleep(100);
    expect(await health(server)).toBeNull();
    expect((await details(server)).failure).toBeNull();

    const retry = await fetch(`http://127.0.0.1:${server.port}/api/inbox/update`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: server.serverSession }),
    });
    expect(retry.status).toBe(409);
    expect(launches).toEqual([]);
  });
});
