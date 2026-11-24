import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { getPriority, tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUTO_UPDATE_INTERVAL_MS,
  AUTO_UPDATE_LOCK_STALE_MS,
  autoUpdatePaths,
  autoUpdateCanInstall,
  compareStableVersions,
  deriveAutoUpdateNotice,
  installerCommand,
  installerFlagArgs,
  installerPathWith,
  parseInstallFlags,
  readInstallFlags,
  isCheckDue,
  isManagedBinary,
  isMismatchBackedOff,
  isNewerStableVersion,
  managedBinaryPath,
  mismatchBackoffMs,
  noteMismatchResult,
  readAutoUpdateState,
  runAutoUpdateCheck,
  runInstallerForeground,
  startManualUpdate,
  type AutoUpdateDeps,
  type InstallerLaunch,
} from "./auto-update";
import { RELEASE_API_FALLBACK_INTERVAL_MS, RELEASE_CHECK_RETRY_MS } from "@plannotator/shared/update-check";
import { sweepStaleUpdateDirs } from "./update-prepare";
import { UPDATE_STAGING_PREFIX } from "./update-log";
import { UPDATE_EXIT_CHECKSUM_MISMATCH as MISMATCH } from "@plannotator/core/update-exit-codes";
import type { SessionInfo } from "./sessions";

const NOW = 1_800_000_000_000;

function session(pid: number): SessionInfo {
  return { pid, port: 1, url: "http://localhost:1", mode: "review", project: "p", startedAt: "2026-01-01", label: "x" };
}

let dataDir: string;
let launches: InstallerLaunch[];
let fetches: number;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-auto-update-"));
  launches = [];
  fetches = 0;
});
afterEach(() => {
  rmSync(dataDir, { recursive: true, force: true });
});

function deps(overrides: Partial<AutoUpdateDeps> = {}): AutoUpdateDeps {
  return {
    currentVersion: "0.27.22",
    execPath: "/home/u/.local/bin/plannotator",
    platform: "linux",
    pid: 100,
    dataDir,
    now: () => NOW,
    enabled: () => true,
    isManaged: () => true,
    fetchLatestTag: async () => {
      fetches++;
      return "v0.28.0";
    },
    listSessions: () => [session(100)],
    launchInstaller: (launch) => {
      launches.push(launch);
    },
    ...overrides,
  };
}

describe("version comparison", () => {
  test("numeric, not lexicographic", () => {
    expect(isNewerStableVersion("v0.10.0", "0.9.9")).toBe(true);
    expect(isNewerStableVersion("v1.0.0", "0.99.99")).toBe(true);
  });

  test("never a downgrade or a same-version reinstall", () => {
    expect(isNewerStableVersion("v0.27.21", "0.27.22")).toBe(false);
    expect(isNewerStableVersion("v0.27.22", "0.27.22")).toBe(false);
  });

  test("pre-release and malformed tags are never newer", () => {
    expect(isNewerStableVersion("v0.28.0-rc.1", "0.27.22")).toBe(false);
    expect(isNewerStableVersion("latest", "0.27.22")).toBe(false);
    expect(compareStableVersions("v1.2.3", "dev")).toBeNull();
  });
});

describe("24h throttle", () => {
  test("due with no record, not due inside 24h, due again after", () => {
    expect(isCheckDue({}, NOW)).toBe(true);
    expect(isCheckDue({ lastCheckAt: NOW - 1000 }, NOW)).toBe(false);
    expect(isCheckDue({ lastCheckAt: NOW - AUTO_UPDATE_INTERVAL_MS + 1 }, NOW)).toBe(false);
    expect(isCheckDue({ lastCheckAt: NOW - AUTO_UPDATE_INTERVAL_MS }, NOW)).toBe(true);
  });
});

describe("runAutoUpdateCheck disabled in asis", () => {
  test("never fetches, never launches installer, and writes nothing", async () => {
    expect(await runAutoUpdateCheck(deps())).toBe("disabled");
    expect(fetches).toBe(0);
    expect(launches).toHaveLength(0);
    expect(existsSync(autoUpdatePaths(dataDir).state)).toBe(false);
  });
});

describe("post-update notice", () => {
  const pending = { version: "0.28.0", fromVersion: "0.27.22", startedAt: NOW };

  test("updated once the running binary is the new version", () => {
    const n = deriveAutoUpdateNotice({ pending }, null, "0.28.0", "/d/update.log");
    expect(n?.kind).toBe("updated");
    expect(n?.releaseUrl).toBe("");
  });

  test("failed with the log path when the script exited non-zero", () => {
    const n = deriveAutoUpdateNotice({ pending }, { version: "v0.28.0", exitCode: 1 }, "0.27.22", "/d/update.log");
    expect(n).toMatchObject({ kind: "failed", logPath: "/d/update.log" });
  });

  test("nothing while the install is still running or succeeded but this process is the old binary", () => {
    expect(deriveAutoUpdateNotice({ pending }, null, "0.27.22", "/d/update.log")).toBeUndefined();
    expect(deriveAutoUpdateNotice({ pending }, { version: "v0.28.0", exitCode: 0 }, "0.27.22", "/d/update.log")).toBeUndefined();
    expect(deriveAutoUpdateNotice({}, null, "0.28.0", "/d/update.log")).toBeUndefined();
  });
});

describe("safe-update failures in the notice", () => {
  const bg = { version: "0.28.0", fromVersion: "0.27.22", startedAt: NOW };
  const person = { ...bg, by: "person" as const };

  test("a mismatch is shown once per version, whatever the attempt", () => {
    const a = deriveAutoUpdateNotice({ pending: bg }, { version: "v0.28.0", exitCode: MISMATCH }, "0.27.22", "/d/update.log");
    const b = deriveAutoUpdateNotice({ pending: { ...bg, startedAt: NOW + 5 } }, { version: "v0.28.0", exitCode: MISMATCH }, "0.27.22", "/d/update.log");
    expect(a).toMatchObject({ kind: "failed", reason: "mismatch" });
    expect(a!.id).toBe(b!.id);
  });

  test("a background run that couldn't download (75) changed nothing and shows nothing; one the person asked for does", () => {
    expect(deriveAutoUpdateNotice({ pending: bg }, { version: "v0.28.0", exitCode: 75 }, "0.27.22", "/d/update.log")).toBeUndefined();
    expect(deriveAutoUpdateNotice({ pending: person }, { version: "v0.28.0", exitCode: 75 }, "0.27.22", "/d/update.log")).toMatchObject({
      kind: "failed",
      reason: "download",
    });
  });

  // Downloaded, but the temp folder could not hold it: not "couldn't download".
  test("a person's 75 whose run could not stage the update is `prepare`, read from that run's log lines", () => {
    const log = join(dataDir, "update.log");
    writeFileSync(
      log,
      `update: could not download the update (offline); nothing was changed\n[t] update: install.sh exited 75\n` +
        `${UPDATE_STAGING_PREFIX}the temp folder /tmp is full (ENOSPC); nothing was changed\n[t] update: install.sh exited 75\n`,
    );
    expect(deriveAutoUpdateNotice({ pending: person }, { version: "v0.28.0", exitCode: 75 }, "0.27.22", log)).toMatchObject({ reason: "prepare" });
    writeFileSync(log, `${UPDATE_STAGING_PREFIX}the temp folder /tmp is full (ENOSPC); nothing was changed\n[t] update: install.sh exited 75\nupdate: could not download the update (offline); nothing was changed\n[t] update: install.sh exited 75\n`);
    expect(deriveAutoUpdateNotice({ pending: person }, { version: "v0.28.0", exitCode: 75 }, "0.27.22", log)).toMatchObject({ reason: "download" });
  });
});

describe("mismatch back-off helpers", () => {
  test("a clock that went backwards or a garbled record never holds an update back", () => {
    const DAY = AUTO_UPDATE_INTERVAL_MS;
    const state = { pending: { version: "0.28.0", fromVersion: "0.27.22", startedAt: NOW } };
    const first = noteMismatchResult(state, { version: "v0.28.0", exitCode: MISMATCH });
    expect(first).toEqual({ version: "0.28.0", attempts: 1, lastAttemptAt: NOW });
    expect(noteMismatchResult({ ...state, mismatchBackoff: first }, { version: "v0.28.0", exitCode: MISMATCH })).toBe(first);
    expect(noteMismatchResult(state, { version: "v0.28.0", exitCode: 75 })).toBeUndefined();
    expect(noteMismatchResult(state, { version: "v0.28.0", exitCode: 1 })).toBeUndefined();
    expect(isMismatchBackedOff({ version: "0.28.0", attempts: 3, lastAttemptAt: NOW }, "0.28.1", NOW + 1)).toBe(false);
    expect(isMismatchBackedOff({ version: "0.28.0", attempts: 1, lastAttemptAt: NOW + DAY }, "0.28.0", NOW)).toBe(false);
    expect(isMismatchBackedOff({ version: "0.28.0", attempts: 1, lastAttemptAt: Number.NaN }, "0.28.0", NOW)).toBe(false);
    expect(mismatchBackoffMs(0)).toBe(DAY);
    expect(mismatchBackoffMs(99)).toBe(7 * DAY);
  });
});

describe("managed binary", () => {
  test("only the path the install script writes counts", () => {
    const env = { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local" };
    expect(isManagedBinary("/home/u/.local/bin/plannotator", "linux", env, "/home/u")).toBe(true);
    expect(isManagedBinary("/opt/homebrew/bin/plannotator", "darwin", env, "/home/u")).toBe(false);
    expect(managedBinaryPath("win32", env, "C:\\Users\\u")).toBe("C:\\Users\\u\\AppData\\Local\\plannotator\\plannotator.exe");
  });
});

describe("installer command disabled in asis", () => {
  test("returns harmless disabled command on both win32 and POSIX", () => {
    const win = installerCommand("win32");
    expect(win.file).toBe("powershell.exe");
    const script = Buffer.from(win.args[win.args.indexOf("-EncodedCommand") + 1], "base64").toString("utf16le");
    expect(script).toContain("Updates are disabled in this local asis build.");
    expect(script).not.toContain("Invoke-WebRequest");

    const posixCmd = installerCommand("darwin");
    expect(posixCmd.file).toBe("/bin/sh");
    expect(posixCmd.args[1]).toContain("Updates are disabled in this local asis build.");
    expect(posixCmd.args[1]).not.toContain("install.sh");
  });
});

describe("remembered install flags", () => {
  const writeFlags = (body: string) => writeFileSync(autoUpdatePaths(dataDir).installFlags, body);

  test("a well-formed file yields its flags in a stable order", () => {
    writeFlags('{"v":1,"flags":["skip-skills","minimal","skip-codex"]}\n');
    expect(readInstallFlags(dataDir)).toEqual({ flags: ["minimal", "skip-codex", "skip-skills"] });
  });

  test("an empty set is a valid file, not a problem", () => {
    writeFlags('{"v":1,"flags":[]}\n');
    expect(readInstallFlags(dataDir)).toEqual({ flags: [] });
  });

  test("missing and malformed files mean no flags, with a reason for update.log", () => {
    expect(readInstallFlags(dataDir).flags).toEqual([]);
    expect(readInstallFlags(dataDir).problem).toContain("no install-flags.json");
    writeFlags("{not json");
    expect(readInstallFlags(dataDir)).toMatchObject({ flags: [], problem: expect.stringContaining("malformed") });
    writeFlags('{"flags":"--minimal"}');
    expect(readInstallFlags(dataDir)).toMatchObject({ flags: [], problem: expect.stringContaining("malformed") });
  });

  test("unknown and hostile entries are dropped, known ones kept", () => {
    const r = parseInstallFlags({
      flags: ["skip-codex", "--minimal", "evil; rm -rf ~", "-SkipSkills", "version", 7, null, { id: "minimal" }, "__proto__", "toString"],
    });
    expect(r.flags).toEqual(["skip-codex"]);
    expect(r.problem).toContain("dropped");
  });

  test("a mutually-exclusive pair drops both sides", () => {
    expect(parseInstallFlags({ flags: ["minimal", "no-minimal", "skip-kiro"] }).flags).toEqual(["skip-kiro"]);
    expect(parseInstallFlags({ flags: ["verify-attestation", "skip-attestation"] }).flags).toEqual([]);
    expect(parseInstallFlags({ flags: ["with-t3", "without-t3", "skip-skills"] }).flags).toEqual(["skip-skills"]);
  });

  test("skip-claude-plugin is replayed with each installer's spelling", () => {
    // Recorded by install.sh / install.ps1 / install.cmd for --skip-claude-plugin
    // (-SkipClaudePlugin), so an auto-update keeps a plugin opt-out. A binary
    // that predates the id drops it as unrecognized (the test above).
    const r = parseInstallFlags({ v: 1, flags: ["skip-claude-plugin", "skip-codex", "skip-future-thing"] });
    expect(r.flags).toEqual(["skip-codex", "skip-claude-plugin"]);
    expect(r.problem).toContain("dropped 1");
    expect(installerFlagArgs(["skip-claude-plugin"], "linux")).toEqual(["--skip-claude-plugin"]);
    expect(installerFlagArgs(["skip-claude-plugin"], "win32")).toEqual(["-SkipClaudePlugin"]);
  });

  test("flags are spelled for each installer", () => {
    const flags = ["minimal", "with-call-flow", "skip-opencode"] as const;
    expect(installerFlagArgs(flags, "linux")).toEqual(["--minimal", "--with-call-flow", "--skip-opencode"]);
    expect(installerFlagArgs(flags, "win32")).toEqual(["-Minimal", "-WithCallFlow", "-SkipOpencode"]);
  });

  test("T3 hook choices survive updates only on the Bash installer platforms", () => {
    const flags = parseInstallFlags({ flags: ["with-t3", "skip-skills"] }).flags;
    expect(installerFlagArgs(flags, "darwin")).toEqual(["--with-t3", "--skip-skills"]);
    expect(installerFlagArgs(flags, "linux")).toEqual(["--with-t3", "--skip-skills"]);
    expect(installerFlagArgs(flags, "win32")).toEqual(["-SkipSkills"]);
    expect(installerFlagArgs(parseInstallFlags({ flags: ["without-t3"] }).flags, "linux")).toEqual(["--without-t3"]);
  });

});

describe("updates disabled in local asis build", () => {
  test("startManualUpdate returns unmanaged and launches nothing even when managed and cached", () => {
    writeFileSync(autoUpdatePaths(dataDir).state, JSON.stringify({ latestRelease: { tag: "0.28.0", fetchedAt: NOW - 1000 } }));
    const res = startManualUpdate({
      currentVersion: "0.27.22",
      dataDir,
      now: () => NOW,
      platform: "linux",
      isManaged: () => true,
      launchInstaller: (launch) => {
        launches.push(launch);
      },
    });
    expect(res).toEqual({ outcome: "unmanaged" });
    expect(launches).toHaveLength(0);
  });

  test("runInstallerForeground reports disabled and resolves -1 without touching lock or result", async () => {
    const paths = autoUpdatePaths(dataDir);
    writeFileSync(paths.lock, "1");
    let out = "";
    const code = await runInstallerForeground(
      { version: "v0.28.0", logPath: paths.log, resultPath: paths.result, lockPath: paths.lock, platform: "linux", flags: [] },
      (chunk) => (out += chunk),
    );
    expect(code).toBe(-1);
    expect(out).toBe("Updates are disabled in this local asis build.\n");
    expect(existsSync(paths.result)).toBe(false);
  });

  test("pure helpers: autoUpdateCanInstall, installerPathWith, and sweepStaleUpdateDirs", () => {
    const can = (lockHeld: boolean, windowOpen: boolean, sessions: SessionInfo[]) =>
      autoUpdateCanInstall({ lockHeld, windowOpen, sessions, ownPid: 100 });
    expect(can(false, true, [session(100)])).toBe(true);
    expect(can(false, true, [session(100), session(200)])).toBe(false);
    expect(can(false, false, [session(100)])).toBe(false);
    expect(can(true, false, [session(100), session(200)])).toBe(true);

    expect(installerPathWith("C:\\bin", ["/opt/x"], "win32")).toBe("C:\\bin");
    expect(installerPathWith("/usr/bin", ["/opt/x", "/usr/bin"], "linux")).toBe("/usr/bin:/opt/x");

    const stale = join(dataDir, "plannotator-update-stale");
    const fresh = join(dataDir, "plannotator-update-fresh");
    mkdirSync(stale);
    mkdirSync(fresh);
    const oldSec = (Date.now() - AUTO_UPDATE_LOCK_STALE_MS - 10_000) / 1000;
    utimesSync(stale, oldSec, oldSec);
    expect(sweepStaleUpdateDirs(dataDir, Date.now())).toBe(1);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });
});
