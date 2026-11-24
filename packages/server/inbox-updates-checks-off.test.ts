/**
 * PLANNOTATOR_UPDATE_CHECK=0 stops only the automatic checks, never the
 * person's own way to update (the owner: "we never leave user installs in a
 * state they can't update from"). An Inbox started with checks off showed
 * "0.28.39 is available" in Settings → General with no Update button: Check
 * now fetched the release, but the button's model stayed null.
 *
 * A real Inbox server with an injected clock, a fake GitHub on loopback and a
 * stub installer: never GitHub, never the install script. HOME and the data
 * dir are temp folders.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxUpdate } from "@plannotator/core/inbox-types";
import {
  fetchLatestFromPage,
  fetchLatestRelease,
  forgetUnwrittenUpdateStateForTests,
  RELEASE_CHECK_INTERVAL_MS,
  writeUpdateState,
} from "@plannotator/shared/update-check";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { startInboxServer, type InboxServer } from "./inbox";
import type { InstallerLaunch } from "./auto-update";

const ENV_KEYS = ["HOME", "PLANNOTATOR_DATA_DIR", "PLANNOTATOR_UPDATE_CHECK", "PLANNOTATOR_INBOX_CONNECT", "PLANNOTATOR_BROWSER"] as const;
const T0 = Date.now();
let clock: number;
let root: string;
let dataDir: string;
let saved: { [key: string]: string | undefined };
let gh: ReturnType<typeof Bun.serve>;
let latestTag: string;
let ghRequests: number;
let ghDown: boolean;
let tagRequests: string[];
let launches: InstallerLaunch[];
const servers: InboxServer[] = [];

beforeEach(() => {
  clock = T0;
  root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-checks-off-")));
  dataDir = join(root, "data");
  mkdirSync(dataDir);
  mkdirSync(join(root, "home"));
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.HOME = join(root, "home");
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  process.env.PLANNOTATOR_UPDATE_CHECK = "0";
  process.env.PLANNOTATOR_INBOX_CONNECT = "0";
  process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
  latestTag = "0.28.39";
  ghRequests = 0;
  ghDown = false;
  tagRequests = [];
  launches = [];
  // The fake GitHub: the "latest release" redirect and the API, counted.
  gh = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => {
      ghRequests++;
      if (ghDown) return new Response("unavailable", { status: 503 });
      if (new URL(req.url).pathname.startsWith("/api/")) return Response.json({ tag_name: `v${latestTag}`, body: "" });
      return new Response(null, { status: 302, headers: { location: `${base()}/backnotprop/plannotator/releases/tag/v${latestTag}` } });
    },
  });
});

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  gh.stop(true);
  forgetUnwrittenUpdateStateForTests(dataDir);
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const base = () => `http://127.0.0.1:${gh.port}`;

async function start(): Promise<InboxServer> {
  const server = await startInboxServer({
    dataDir,
    version: "0.28.38",
    binaryPath: null,
    healthTickMs: 30,
    updates: {
      now: () => clock,
      fetchReleasePage: () => fetchLatestFromPage(`${base()}/backnotprop/plannotator/releases/latest`),
      fetchRelease: () => fetchLatestRelease(`${base()}/api/repos/backnotprop/plannotator/releases/latest`),
      fetchReleaseTag: async (v) => {
        tagRequests.push(v);
        return { ok: true, release: { tag: `v${v}`, body: `## What's New in v${v}\n\nNotes for ${v}.\n\n## Install / Update\n` } };
      },
      isManaged: () => true,
      listSessions: () => [],
      launchInstaller: (launch) => {
        launches.push(launch);
      },
    },
  });
  servers.push(server);
  return server;
}

const url = (server: InboxServer, path: string) => `http://127.0.0.1:${server.port}${path}`;
const health = async (server: InboxServer) =>
  ((await (await fetch(url(server, "/api/inbox/health"))).json()) as { update: InboxUpdate | null }).update;
const post = (server: InboxServer, path: string) =>
  fetch(url(server, path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serverSession: server.serverSession }),
  });

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean, ms = 3000): Promise<T> {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!ok(value) && Date.now() < deadline) {
    await Bun.sleep(20);
    value = await read();
  }
  return value;
}

describe("updates disabled in local asis build (even with PLANNOTATOR_UPDATE_CHECK=0)", () => {
  test("the Inbox never asks GitHub on its own: not at start, not on a page load, not on its tick", async () => {
    const server = await start();
    await fetch(url(server, "/"));
    clock += 3 * RELEASE_CHECK_INTERVAL_MS;
    await Bun.sleep(200);
    expect(ghRequests).toBe(0);
    expect(tagRequests).toEqual([]);
    expect(await health(server)).toBeNull();
  });

  test("Check now and Update are disabled without touching GitHub, release notes, or the installer", async () => {
    const server = await start();
    await Bun.sleep(100);
    expect(await health(server)).toBeNull();

    const checked = (await (await post(server, "/api/inbox/update/check")).json()) as {
      checked: { ok: boolean; error?: string };
      latest: { version: string } | null;
      update: InboxUpdate | null;
      check: { on: boolean; env: boolean | null };
    };
    expect(checked.checked).toEqual({ ok: false, error: "Updates are disabled in this local asis build." });
    expect(ghRequests).toBe(0);
    expect(checked.latest).toBeNull();
    expect(checked.check).toMatchObject({ on: false, env: false });
    expect(checked.update).toBeNull();
    expect(await health(server)).toBeNull();

    const whatsNew = (await (await fetch(url(server, "/api/inbox/whats-new?version=0.28.39"))).json()) as {
      notes?: string;
      status?: string;
    };
    expect(whatsNew.notes).toBeUndefined();
    expect(tagRequests).toEqual([]);

    const res = await post(server, "/api/inbox/update");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "update_unmanaged" });
    expect(launches).toEqual([]);
  });

  test("even a cached release in update-state.json offers nothing, cannot install, and cannot snooze", async () => {
    writeUpdateState({ latestRelease: { tag: "0.28.39", fetchedAt: T0 - 60 * 60_000 } }, dataDir);
    const server = await start();
    await Bun.sleep(100);
    expect(await health(server)).toBeNull();
    expect(ghRequests).toBe(0);
    expect(tagRequests).toEqual([]);

    const updateRes = await post(server, "/api/inbox/update");
    expect(updateRes.status).toBe(409);
    expect(launches).toEqual([]);

    const snoozeRes = await post(server, "/api/inbox/update/snooze");
    expect(snoozeRes.status).toBe(409);
    expect(await health(server)).toBeNull();
  });
});
