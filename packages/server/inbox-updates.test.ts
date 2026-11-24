/**
 * The Inbox's update control against a real Inbox server: the release check
 * (stubbed fetch, never GitHub), the button's states on health, Update now
 * (a recording launcher, never the install script), Remind me tomorrow, the
 * Settings switches (the dialog's "Install new versions automatically"
 * checkbox writes autoUpdate), What's new, and the pure state rules.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InboxUpdate } from "@plannotator/core/inbox-types";
import { loadConfig, saveConfig } from "@plannotator/shared/config";
import {
  readUpdateState,
  RELEASE_NOTES_PENDING_RETRY_MS,
  writeReleaseNotes,
  writeUpdateState,
  type FetchReleaseResult,
} from "@plannotator/shared/update-check";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { inboxUsedBefore, startInboxServer, type InboxServer } from "./inbox";
import { deriveInboxUpdate, failureDetails } from "./inbox-updates";
import type { InstallerLaunch } from "./auto-update";
import { UPDATE_STAGING_PREFIX, UPDATE_TLS_HINT } from "./update-log";

const NOW = Date.now();
const BODY = [
  "| [v0.28.11](https://x/v0.28.11) | Inbox over your tailnet |",
  "| [v0.28.10](https://x/v0.28.10) | Older |",
  "",
  "## What's New in v0.28.12",
  "",
  "A patch release for the Inbox.",
  "",
  "## Install / Update",
].join("\n");

let dataDir: string;
let savedDataDir: string | undefined;
let savedCheck: string | undefined;
let savedAuto: string | undefined;
let fetches: number;
let launches: InstallerLaunch[];
const servers: InboxServer[] = [];

beforeEach(() => {
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-inbox-updates-")));
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  savedCheck = process.env.PLANNOTATOR_UPDATE_CHECK;
  savedAuto = process.env.PLANNOTATOR_AUTO_UPDATE;
  // config.json and the sessions registry are read from the data dir env.
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  delete process.env.PLANNOTATOR_UPDATE_CHECK;
  delete process.env.PLANNOTATOR_AUTO_UPDATE;
  fetches = 0;
  launches = [];
});

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  if (savedCheck === undefined) delete process.env.PLANNOTATOR_UPDATE_CHECK;
  else process.env.PLANNOTATOR_UPDATE_CHECK = savedCheck;
  if (savedAuto === undefined) delete process.env.PLANNOTATOR_AUTO_UPDATE;
  else process.env.PLANNOTATOR_AUTO_UPDATE = savedAuto;
  rmSync(dataDir, { recursive: true, force: true });
});

const latest = (tag = "v0.28.12"): (() => Promise<FetchReleaseResult>) => async () => {
  fetches++;
  return { ok: true, release: { tag, publishedAt: "2026-10-11T00:00:00Z", body: BODY } };
};

/** A release by its tag, with notes (the What's new link's fetch). */
const tagged = (): ((version: string) => Promise<FetchReleaseResult>) => async (version) => ({
  ok: true,
  release: { tag: `v${version}`, body: `## What's New in v${version}\n\nNotes for ${version}.\n\n## Install / Update\n` },
});

async function start(overrides: Parameters<typeof startInboxServer>[0] = {}): Promise<InboxServer> {
  const server = await startInboxServer({
    dataDir,
    version: "0.28.10",
    binaryPath: null,
    healthTickMs: 40,
    updates: {
      fetchRelease: latest(),
      fetchReleaseTag: tagged(),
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

async function waitFor<T>(read: () => Promise<T>, ok: (value: T) => boolean, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!ok(value) && Date.now() < deadline) {
    await Bun.sleep(25);
    value = await read();
  }
  return value;
}

const post = (server: InboxServer, path: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

describe("updates disabled in local asis build", () => {
  test("the Inbox never fetches releases, never offers an update button, and never exposes upgrade command", async () => {
    writeUpdateState({ latestRelease: { tag: "0.28.12", fetchedAt: NOW - 1000 } }, dataDir);
    const server = await start();
    await Bun.sleep(150);
    expect(await health(server)).toBeNull();
    expect(fetches).toBe(0);

    const list = await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/threads`)).json();
    expect(list.update).toBeNull();
    expect(list.updated).toBeNull();

    const details = await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/update`)).json();
    expect(details.update).toBeNull();
    expect(details.updated).toBeNull();
    expect(details.command).toBe("");
    expect(details.check).toMatchObject({ on: false, env: false, failing: null });
    expect(details.auto_update).toEqual({ on: false, env: false, supported: false });
  });

  test("POST update, check, and snooze are safely rejected without launching anything, while session/origin guards stay intact", async () => {
    writeUpdateState({ latestRelease: { tag: "0.28.12", fetchedAt: NOW - 1000 } }, dataDir);
    const server = await start();

    // Session & origin guards remain active before disabled handlers.
    for (const path of ["/api/inbox/update", "/api/inbox/update/snooze", "/api/inbox/update/check"]) {
      const stale = await post(server, path, { serverSession: "0".repeat(32) });
      expect([path, stale.status, (await stale.json()).code]).toEqual([path, 409, "session_mismatch"]);
    }
    expect((await post(server, "/api/inbox/update", {}, { Origin: "https://evil.example" })).status).toBe(403);

    const checkRes = await post(server, "/api/inbox/update/check", { serverSession: server.serverSession });
    expect(checkRes.status).toBe(200);
    expect(await checkRes.json()).toMatchObject({
      checked: { ok: false, error: "Updates are disabled in this local asis build." },
      latest: null,
      update: null,
      check: { on: false, env: false },
    });

    const updateRes = await post(server, "/api/inbox/update", { serverSession: server.serverSession });
    expect(updateRes.status).toBe(409);
    expect((await updateRes.json()).code).toBe("update_unmanaged");

    const snoozeRes = await post(server, "/api/inbox/update/snooze", { serverSession: server.serverSession });
    expect(snoozeRes.status).toBe(409);
    expect(fetches).toBe(0);
    expect(launches).toHaveLength(0);
  });

  test("settings route still persists config flags and rejects invalid types without enabling checks", async () => {
    const server = await start();
    const saved = await post(server, "/api/inbox/settings", { serverSession: server.serverSession, auto_update: true });
    expect(saved.status).toBe(200);
    expect(loadConfig().autoUpdate).toBe(true);
    expect((await post(server, "/api/inbox/settings", { serverSession: server.serverSession, auto_update: "yes" })).status).toBe(422);
    expect((await post(server, "/api/inbox/settings", { serverSession: server.serverSession, update_check: false })).status).toBe(200);
    expect(loadConfig().updateCheck).toBe(false);
    expect(await health(server)).toBeNull();
    expect(fetches).toBe(0);
  });

  test("What's new reads only locally saved release notes and never triggers upstream fetches", async () => {
    writeReleaseNotes({ version: "0.28.10", notes: "Saved locally.", highlights: [] }, dataDir);
    const server = await start();
    const hit = await fetch(`http://127.0.0.1:${server.port}/api/inbox/whats-new?version=0.28.10`);
    expect(hit.status).toBe(200);
    expect(await hit.json()).toMatchObject({ version: "0.28.10", current: "0.28.10", notes: "Saved locally.", since: null, skipped: [] });

    const missing = await fetch(`http://127.0.0.1:${server.port}/api/inbox/whats-new?version=0.28.12`);
    expect(missing.status).toBe(404);
    expect((await missing.json()).code).toBe("notes_not_found");
    expect((await fetch(`http://127.0.0.1:${server.port}/api/inbox/whats-new?version=../x`)).status).toBe(404);
    expect(fetches).toBe(0);
  });

  test("pure failureDetails classifies TLS and staging reasons from update.log", () => {
    const log = join(dataDir, "update.log");
    writeFileSync(log, `${UPDATE_TLS_HINT.untrusted}\n[2026-10-27T00:00:00Z] update: install.sh exited 75\n`);
    expect(failureDetails(75, log, "darwin")).toEqual({ exit_code: 75, log, tls: "untrusted", release_first: true });
    expect(failureDetails(75, log, "linux")).toEqual({ exit_code: 75, log, tls: "untrusted" });
    writeFileSync(log, `${UPDATE_TLS_HINT.revoked}\n[2026-10-27T00:00:00Z] update: install.sh exited 75\n`);
    expect(failureDetails(75, log, "darwin")).toEqual({ exit_code: 75, log, tls: "revoked" });

    writeFileSync(log, `${UPDATE_STAGING_PREFIX}the temp folder /tmp is full (ENOSPC); nothing was changed\n[t] update: install.sh exited 75\n`);
    expect(failureDetails(75, log, "linux")).toEqual({ exit_code: 75, log, prepare: "the temp folder /tmp is full (ENOSPC)" });
    expect(failureDetails(1, log, "linux")).toEqual({ exit_code: 1, log });
  });
});

describe("the sound (config.json inboxSound)", () => {
  const settingsOf = async (server: InboxServer) => (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/settings`)).json()).sound;
  // These tests restart servers; never reuse a socket from a stopped instance.
  const postJson = (server: InboxServer, path: string, body: unknown) =>
    fetch(`http://127.0.0.1:${server.port}${path}`, { keepalive: false, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const claim = async (server: InboxServer) => (await (await postJson(server, "/api/inbox/sound/dialog", { serverSession: server.serverSession })).json()).show;

  test("on at 60 for every agent message unless set; saved field by field; anything else refused with nothing written", async () => {
    writeUpdateState({ inboxVersion: "0.28.9" }, dataDir);
    const server = await start();
    expect(await settingsOf(server)).toEqual({ enabled: true, volume: 60, when: "messages", dialog_shown_for: null, dialog_due: true });
    for (const bad of [
      { enabled: "yes" },
      { volume: 0 },
      { volume: 5 },
      { volume: 101 },
      { volume: 55.5 },
      { volume: "60" },
      { dialog_shown_for: "0.28.10" },
      { dialog_due: false },
      { ring: true },
      { when: "always" },
      { when: true },
      [true],
    ]) {
      const refused = await postJson(server, "/api/inbox/settings", { serverSession: server.serverSession, sound: bad });
      expect([JSON.stringify(bad), refused.status]).toEqual([JSON.stringify(bad), 422]);
    }
    expect(loadConfig().inboxSound).toEqual({ dialogDueFor: "0.28.10" });
    const saved = await postJson(server, "/api/inbox/settings", { serverSession: server.serverSession, sound: { volume: 30 } });
    expect((await saved.json()).sound).toEqual({ enabled: true, volume: 30, when: "messages", dialog_shown_for: null, dialog_due: true });
    await postJson(server, "/api/inbox/settings", { serverSession: server.serverSession, sound: { enabled: false } });
    expect(await settingsOf(server)).toEqual({ enabled: false, volume: 30, when: "messages", dialog_shown_for: null, dialog_due: true });
    await postJson(server, "/api/inbox/settings", { serverSession: server.serverSession, sound: { when: "asks" } });
    expect(await settingsOf(server)).toEqual({ enabled: false, volume: 30, when: "asks", dialog_shown_for: null, dialog_due: true });
    expect(loadConfig().inboxSound).toEqual({ dialogDueFor: "0.28.10", volume: 30, enabled: false, when: "asks" });
  });

  test("an update keeps the sound off for someone who turned it off; everyone who never chose gets every agent message", async () => {
    // Saved by an Inbox from before the choice: off, and no `when`.
    writeUpdateState({ inboxVersion: "0.28.9" }, dataDir);
    saveConfig({ inboxSound: { enabled: false, volume: 40 } });
    const server = await start();
    expect(await settingsOf(server)).toMatchObject({ enabled: false, volume: 40, when: "messages" });
    // Nothing is written for it: the default is read, never stored.
    expect(loadConfig().inboxSound).toMatchObject({ enabled: false, volume: 40 });
    expect(loadConfig().inboxSound?.when).toBeUndefined();
  });

  test("a save reaches every other open window at once (event: sound): the choice, the switch and the volume", async () => {
    writeUpdateState({ inboxVersion: "0.28.9" }, dataDir);
    const server = await start();
    // Two other windows listening (another tab, another browser).
    const listen = async (window: string) => {
      const controller = new AbortController();
      const stream = await fetch(`http://127.0.0.1:${server.port}/api/inbox/events?cursor=${server.store.cursor()}&window=${window}&permission=granted`, { signal: controller.signal });
      const reader = stream.body!.getReader();
      const decoder = new TextDecoder();
      const seen = { text: "" };
      while (!seen.text.includes("event: hello")) seen.text += decoder.decode((await reader.read()).value);
      const until = async (frames: number) => {
        const deadline = Date.now() + 3000;
        while (seen.text.split("event: sound\n").length - 1 < frames && Date.now() < deadline) {
          const chunk = await Promise.race([reader.read(), new Promise<null>((resolve) => setTimeout(() => resolve(null), 200))]);
          if (chunk && chunk.value) seen.text += decoder.decode(chunk.value);
        }
        return seen.text.split("event: sound\ndata: ").slice(1).map((frame) => JSON.parse(frame.split("\n")[0]!) as { sound: unknown; rev: number });
      };
      return { until, stop: () => controller.abort() };
    };
    const a = await listen("window-sound-a");
    const b = await listen("window-sound-b");
    const revs: number[] = [];
    for (const sound of [{ when: "asks" }, { enabled: false }, { volume: 30 }]) {
      revs.push((await (await postJson(server, "/api/inbox/settings", { serverSession: server.serverSession, sound })).json()).sound_rev);
    }
    // A refused save tells no one.
    await postJson(server, "/api/inbox/settings", { serverSession: server.serverSession, sound: { when: "always" } });
    const expected = [
      { enabled: true, volume: 60, when: "asks", dialog_shown_for: null, dialog_due: true },
      { enabled: false, volume: 60, when: "asks", dialog_shown_for: null, dialog_due: true },
      { enabled: false, volume: 30, when: "asks", dialog_shown_for: null, dialog_due: true },
    ];
    const heardA = await a.until(3);
    expect(heardA.map((frame) => frame.sound)).toEqual(expected);
    expect((await b.until(4)).map((frame) => frame.sound)).toEqual(expected);
    // Each frame carries its save's count, the one the save answered, and a later save's is larger (the page's order guard).
    expect(heardA.map((frame) => frame.rev)).toEqual(revs);
    expect(revs[0]! < revs[1]! && revs[1]! < revs[2]!).toBe(true);
    a.stop();
    b.stop();
  });

  test("after an update the dialog is claimed once: of two tabs asking together one shows it, and a reload never does", async () => {
    writeUpdateState({ inboxVersion: "0.28.9" }, dataDir);
    const server = await start();
    const answers = await Promise.all([claim(server), claim(server)]);
    expect(answers.sort()).toEqual([false, true]);
    expect(loadConfig().inboxSound).toEqual({ dialogShownFor: "0.28.10" });
    expect((await settingsOf(server)).dialog_due).toBe(false);
    expect(await claim(server)).toBe(false);
    // The choice the page makes later keeps the mark.
    await postJson(server, "/api/inbox/settings", { serverSession: server.serverSession, sound: { enabled: false } });
    expect(loadConfig().inboxSound).toEqual({ dialogShownFor: "0.28.10", enabled: false });
    // A stale tab (another server's session) is refused before anything is claimed.
    expect((await postJson(server, "/api/inbox/sound/dialog", { serverSession: "stale" })).status).toBe(409);
  });

  test("due survives a start that ended before any window opened; once claimed it never comes back", async () => {
    writeUpdateState({ inboxVersion: "0.28.9" }, dataDir);
    const first = await start();
    expect((await settingsOf(first)).dialog_due).toBe(true);
    first.stop();
    // The same version starts again: no update this run, but the dialog still waits for a page.
    const second = await start();
    expect((await (await fetch(`http://127.0.0.1:${second.port}/api/inbox/threads`)).json()).updated).toBeNull();
    expect((await settingsOf(second)).dialog_due).toBe(true);
    expect(await claim(second)).toBe(true);
    second.stop();
    const third = await start();
    expect((await settingsOf(third)).dialog_due).toBe(false);
    expect(await claim(third)).toBe(false);
    third.stop();
    const later = await start({ version: "0.28.12" });
    expect(await claim(later)).toBe(false);
    expect(loadConfig().inboxSound).toEqual({ dialogShownFor: "0.28.10" });
  });

  test("someone who used a 0.28.7–0.28.11 Inbox (no recorded version, but its registry and a project) gets the dialog", async () => {
    // An Inbox from before versions were recorded: the registry it wrote and a project in its store.
    const old = await start({ version: "dev" });
    old.stop();
    InboxStore.open(dataDir).ensureProject({ name: "billing-svc", root: dataDir });
    expect(readUpdateState(dataDir).inboxVersion).toBeUndefined();
    const server = await start();
    expect((await settingsOf(server)).dialog_due).toBe(true);
    expect(await claim(server)).toBe(true);
  });

  test("a fresh install marks it shown at start: no dialog now, and none after a later update", async () => {
    const first = await start();
    expect((await settingsOf(first)).dialog_shown_for).toBe("0.28.10");
    expect(await claim(first)).toBe(false);
    first.stop();
    const updated = await start({ version: "0.28.12" });
    expect((await (await fetch(`http://127.0.0.1:${updated.port}/api/inbox/threads`)).json()).updated).toBeNull();
    expect(await claim(updated)).toBe(false);
    expect(loadConfig().inboxSound).toEqual({ dialogShownFor: "0.28.10" });
  });

  test("no update this run: nothing to claim", async () => {
    writeUpdateState({ inboxVersion: "0.28.10" }, dataDir);
    const server = await start();
    expect(await claim(server)).toBe(false);
    expect(loadConfig().inboxSound).toBeUndefined();
  });
});

describe("inboxUsedBefore", () => {
  test("any one piece of evidence an earlier Inbox left is enough; none is a fresh install", () => {
    expect(inboxUsedBefore(dataDir)).toBe(false);
    const evidence: [string, () => void][] = [
      ["a recorded version", () => writeUpdateState({ inboxVersion: "0.28.12" }, dataDir)],
      ["the registry", () => {
        mkdirSync(join(dataDir, "inbox"), { recursive: true });
        writeFileSync(join(dataDir, "inbox", "inbox.json"), "{}");
      }],
      ["a project", () => mkdirSync(join(dataDir, "inbox", "projects", "billing-svc-abc123"), { recursive: true })],
      ["the notification settings", () => saveConfig({ inboxNotifications: { dismissed: true } })],
      ["the inbox tool switch", () => saveConfig({ inboxTool: { pi: true } })],
    ];
    for (const [what, leave] of evidence) {
      rmSync(dataDir, { recursive: true, force: true });
      mkdirSync(dataDir, { recursive: true });
      leave();
      expect([what, inboxUsedBefore(dataDir)]).toEqual([what, true]);
    }
    // An empty projects folder (an Inbox that opened its store and never saw an agent) is not evidence on its own.
    rmSync(dataDir, { recursive: true, force: true });
    mkdirSync(join(dataDir, "inbox", "projects"), { recursive: true });
    expect(inboxUsedBefore(dataDir)).toBe(false);
  });
});

describe("deriveInboxUpdate", () => {
  const base = {
    current: "0.28.10",
    onDisk: null,
    managed: true,
    lockHeld: false,
    state: { latestRelease: { tag: "0.28.12", fetchedAt: NOW } },
    result: null,
    now: NOW,
  };
  test("ready beats updating beats failed beats available", () => {
    expect(deriveInboxUpdate(base)?.state).toBe("available");
    expect(deriveInboxUpdate({ ...base, lockHeld: true })?.state).toBe("updating");
    expect(deriveInboxUpdate({ ...base, lockHeld: true, onDisk: "0.28.12" })).toMatchObject({ state: "ready", version: "0.28.12" });
  });
  test("nothing when up to date, or snoozed for this version", () => {
    expect(deriveInboxUpdate({ ...base, current: "0.28.12" })).toBeNull();
    expect(deriveInboxUpdate({ ...base, state: { ...base.state, snooze: { version: "0.28.12", until: NOW + 1 } } })).toBeNull();
    expect(deriveInboxUpdate({ ...base, state: { ...base.state, snooze: { version: "0.28.12", until: NOW - 1 } } })?.state).toBe("available");
  });
});
