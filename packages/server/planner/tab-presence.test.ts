import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { createPlannerTabPresence } from "./tab-presence.ts";

const tempDirs: string[] = [];
const makeTempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "asis-tab-presence-"));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("cold bootstrap persists pendingLaunch across restart and releases only on positive failure", () => {
  const dataDir = makeTempDir();
  let now = 1_000;
  const server1 = createPlannerTabPresence({ dataDir, now: () => now });

  const first = server1.claimBrowserLaunch();
  expect(first.shouldOpenBrowser).toBe(true);
  expect(first.launchId).toBeTruthy();

  // Restart server BEFORE SSE connects: pendingLaunch survives on disk, preventing duplicate launch.
  now += 3_600_000;
  const server2 = createPlannerTabPresence({ dataDir, now: () => now });
  expect(server2.claimBrowserLaunch()).toEqual({ shouldOpenBrowser: false });

  // Wrong launchId cannot release; exact launchId releases even after restart.
  expect(server2.releaseBrowserLaunch("wrong-launch-id")).toBe(false);
  expect(server2.releaseBrowserLaunch(first.launchId!)).toBe(true);

  const server3 = createPlannerTabPresence({ dataDir, now: () => now });
  const retry = server3.claimBrowserLaunch();
  expect(retry.shouldOpenBrowser).toBe(true);
  expect(retry.launchId).toBeTruthy();
});

test("closing transition survives immediate server restart without intermediate prune and closing after restart clears live doc", () => {
  const dataDir = makeTempDir();
  let now = 1_000;

  // Case A: SSE -> closing -> disconnect -> immediate restart (no intermediate prune).
  const s1 = createPlannerTabPresence({ dataDir, now: () => now, reloadGraceMs: 2_500 });
  s1.onSseConnect("doc-1", "tab-1", 1);
  s1.reportPresence("tab-1", "closing", "doc-1", 1, 1);
  s1.onSseDisconnect("doc-1", "tab-1");

  const s2 = createPlannerTabPresence({ dataDir, now: () => now, reloadGraceMs: 2_500 });
  now += 2_499;
  expect(s2.claimBrowserLaunch()).toEqual({ shouldOpenBrowser: false });
  now += 1;
  expect(s2.claimBrowserLaunch().shouldOpenBrowser).toBe(true);

  // Case B: SSE -> restart while connected -> closing arrives AFTER restart before reconnect.
  s2.onSseConnect("doc-2", "tab-2", 1);
  const s3 = createPlannerTabPresence({ dataDir, now: () => now, reloadGraceMs: 2_500 });
  expect(s3.claimBrowserLaunch()).toEqual({ shouldOpenBrowser: false });
  s3.reportPresence("tab-2", "closing", "doc-2", 1, 1);
  now += 2_500;
  expect(s3.claimBrowserLaunch().shouldOpenBrowser).toBe(true);
});

test("F5 reload with lost closing beacon retires older generation when new doc connects, without retiring connected distinct tabs", () => {
  let now = 1_000;
  const presence = createPlannerTabPresence({ now: () => now, reloadGraceMs: 2_500 });

  // F5 reload: doc-1 (gen 1) disconnects and its closing beacon is LOST; doc-2 (gen 2, same tabId) connects.
  presence.onSseConnect("doc-1", "tab-1", 1);
  presence.onSseDisconnect("doc-1", "tab-1");
  now += 100;
  presence.onSseConnect("doc-2", "tab-1", 2);

  // Later doc-2 authentically closes: lost doc-1 must NOT block relaunch.
  presence.reportPresence("tab-1", "closing", "doc-2", 2, 1);
  presence.onSseDisconnect("doc-2", "tab-1");
  now += 2_500;
  expect(presence.claimBrowserLaunch().shouldOpenBrowser).toBe(true);

  // Distinct duplicated tab: doc-a (gen 1) stays connected while doc-b (gen 2, cloned tabId) connects.
  presence.onSseConnect("doc-a", "tab-dup", 1);
  presence.onSseConnect("doc-b", "tab-dup", 2);
  presence.reportPresence("tab-dup", "closing", "doc-b", 2, 1);
  presence.onSseDisconnect("doc-b", "tab-dup");
  now += 5_000;
  // doc-a is still connected and must NOT have been retired by doc-b.
  expect(presence.claimBrowserLaunch()).toEqual({ shouldOpenBrowser: false });
});

test("out-of-order closing -> delayed suspended/alive cannot resurrect a document before or after prune or restart, while legitimate BFCache works", () => {
  const dataDir = makeTempDir();
  let now = 1_000;
  const presence = createPlannerTabPresence({ dataDir, now: () => now, reloadGraceMs: 2_500 });

  // Legitimate BFCache: suspended (seq 1) -> alive (seq 2) on same docId.
  presence.onSseConnect("doc-bf", "tab-bf", 1);
  presence.reportPresence("tab-bf", "suspended", "doc-bf", 1, 1);
  presence.onSseDisconnect("doc-bf", "tab-bf");
  now += 600_000;
  expect(presence.claimBrowserLaunch()).toEqual({ shouldOpenBrowser: false });
  presence.reportPresence("tab-bf", "alive", "doc-bf", 1, 2);
  presence.onSseConnect("doc-bf", "tab-bf", 1);

  // Authentic close (seq 3), followed by out-of-order delayed suspended (seq 1) and alive (seq 2) BEFORE prune.
  presence.reportPresence("tab-bf", "closing", "doc-bf", 1, 3);
  presence.onSseDisconnect("doc-bf", "tab-bf");
  presence.reportPresence("tab-bf", "suspended", "doc-bf", 1, 1);
  presence.reportPresence("tab-bf", "alive", "doc-bf", 1, 2);
  now += 2_500;
  expect(presence.hasReusableTab()).toBe(false);

  // Delayed alive (seq 2) arriving AFTER prune and AFTER server restart cannot resurrect doc-bf.
  const restarted = createPlannerTabPresence({ dataDir, now: () => now, reloadGraceMs: 2_500 });
  restarted.reportPresence("tab-bf", "alive", "doc-bf", 1, 2);
  restarted.reportPresence("tab-bf", "suspended", "doc-bf", 1, 1);
  expect(restarted.claimBrowserLaunch().shouldOpenBrowser).toBe(true);
});

test("follower registered via alive presence survives leader close handoff > 2.5s without duplicate launch", () => {
  let now = 1_000;
  const presence = createPlannerTabPresence({ now: () => now, reloadGraceMs: 2_500 });

  presence.onSseConnect("doc-leader", "tab-1", 1);
  presence.reportPresence("tab-2", "alive", "doc-follower", 1, 1);

  // Leader closes authentically; follower takes 10s (> 2.5s reloadGraceMs) before opening SSE.
  presence.reportPresence("tab-1", "closing", "doc-leader", 1, 2);
  presence.onSseDisconnect("doc-leader", "tab-1");
  now += 10_000;
  expect(presence.claimBrowserLaunch()).toEqual({ shouldOpenBrowser: false });

  // Follower eventually opens SSE and later closes authentically -> relaunch enabled.
  presence.onSseConnect("doc-follower", "tab-2", 1);
  presence.reportPresence("tab-2", "closing", "doc-follower", 1, 2);
  presence.onSseDisconnect("doc-follower", "tab-2");
  now += 2_500;
  expect(presence.claimBrowserLaunch().shouldOpenBrowser).toBe(true);
});

test("legacy anonymous SSE is order-independent and expires after bounded grace without leaving a permanent ghost", () => {
  for (const disconnectAnonFirst of [true, false]) {
    let now = 1_000;
    const presence = createPlannerTabPresence({
      now: () => now,
      reloadGraceMs: 2_500,
      anonymousDisconnectGraceMs: 3_000,
    });

    presence.onSseConnect();
    presence.onSseConnect("doc-1", "tab-1", 1);

    if (disconnectAnonFirst) {
      presence.onSseDisconnect();
      presence.reportPresence("tab-1", "closing", "doc-1", 1, 1);
      presence.onSseDisconnect("doc-1", "tab-1");
    } else {
      presence.reportPresence("tab-1", "closing", "doc-1", 1, 1);
      presence.onSseDisconnect("doc-1", "tab-1");
      presence.onSseDisconnect();
    }

    now += 2_999;
    expect(presence.claimBrowserLaunch()).toEqual({ shouldOpenBrowser: false });
    now += 1;
    expect(presence.claimBrowserLaunch().shouldOpenBrowser).toBe(true);
  }
});
