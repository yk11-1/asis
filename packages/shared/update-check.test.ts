import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildUpdateAdvert,
  buildUpdateCheckFailing,
  extractReleaseNotes,
  installCommandFor,
  isAllowedOverrideUrl,
  isReleaseCheckDue,
  readReleaseNotes,
  readUpdateState,
  RELEASE_CHECK_INTERVAL_MS,
  RELEASE_CHECK_RETRY_MS,
  RELEASE_CHECK_ON_START_MS,
  RELEASE_API_FALLBACK_INTERVAL_MS,
  DEFAULT_RELEASE_PAGE_URL,
  DEFAULT_RELEASE_API_URL,
  fetchLatestFromPage,
  fetchLatestRelease,
  isApiFallbackDue,
  releasePageUrl,
  releaseUrlFor,
  versionFromLatestRedirect,
  fetchReleaseNotesFor,
  scheduleReleaseCheck,
  updateLog,
  UPDATE_LOG_MAX_BYTES,
  RELEASE_NOTES_MAX_BYTES,
  releaseSummary,
  runReleaseCheck,
  takeUpdateHint,
  updateCheckPaths,
  writeReleaseNotes,
  writeUpdateState,
  type FetchReleaseResult,
} from "./update-check";
import { resolveUpdateCheck, type PlannotatorConfig } from "./config";

const NOW = 1_800_000_000_000;

const BODY = [
  "Follow us",
  "",
  "<details><summary>Missed recent releases?</summary>",
  "",
  "| Release | Highlights |",
  "|---|---|",
  "| [v0.28.10](https://github.com/x/releases/tag/v0.28.10) | Inbox over your tailnet |",
  "| [v0.28.9](https://github.com/x/releases/tag/v0.28.9) | Large Inbox messages fixed |",
  "",
  "</details>",
  "",
  "## What's New in v0.28.11",
  "",
  "A one-change Inbox release.",
  "",
  "### Detail",
  "",
  "More words.",
  "",
  "## Install / Update",
  "",
  "curl ...",
].join("\n");

let dataDir: string;
let fetches: number;
const release = (tag = "v0.28.11", body = BODY): (() => Promise<FetchReleaseResult>) => async () => {
  fetches++;
  return { ok: true, release: { tag, publishedAt: "2026-10-10T15:49:28Z", body } };
};
const failing = (): (() => Promise<FetchReleaseResult>) => async () => {
  fetches++;
  return { ok: false, error: "HTTP 503" };
};

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-update-check-"));
  fetches = 0;
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

describe("resolveUpdateCheck", () => {
  test("on by default; config and env turn it off; env wins in both directions", () => {
    expect(resolveUpdateCheck({}, {})).toBe(true);
    expect(resolveUpdateCheck({ updateCheck: false }, {})).toBe(false);
    for (const v of ["0", "false", "off", "disabled", "OFF"]) {
      expect(resolveUpdateCheck({ updateCheck: true }, { PLANNOTATOR_UPDATE_CHECK: v })).toBe(false);
    }
    for (const v of ["1", "true", "on"]) {
      expect(resolveUpdateCheck({ updateCheck: false }, { PLANNOTATOR_UPDATE_CHECK: v })).toBe(true);
    }
    // Empty or unrecognized env counts as unset; garbage config keeps the default.
    expect(resolveUpdateCheck({ updateCheck: false }, { PLANNOTATOR_UPDATE_CHECK: "" })).toBe(false);
    expect(resolveUpdateCheck({ updateCheck: "maybe" } as unknown as PlannotatorConfig, {})).toBe(true);
  });
});

describe("release check & updater endpoints disabled in asis", () => {
  test("runReleaseCheck and scheduleReleaseCheck make zero fetches, write nothing, and return disabled", async () => {
    const pageSpy = async (): Promise<FetchReleaseResult> => {
      fetches++;
      return { ok: true, release: { tag: "v0.28.11", body: BODY } };
    };
    expect(await runReleaseCheck({ dataDir, enabled: () => true, force: true, now: () => NOW, fetchReleasePage: pageSpy, fetchRelease: pageSpy })).toEqual({
      outcome: "disabled",
    });
    scheduleReleaseCheck({ dataDir, enabled: () => true, force: true, now: () => NOW, fetchReleasePage: pageSpy, fetchRelease: pageSpy });
    await Bun.sleep(20);
    expect(fetches).toBe(0);
    expect(existsSync(updateCheckPaths(dataDir).state)).toBe(false);
  });

  test("fetchLatestFromPage and fetchLatestRelease return disabled/skipped with zero HTTP calls", async () => {
    expect(await fetchLatestFromPage("https://github.com/x/y/releases/latest")).toMatchObject({ ok: false, skipped: true });
    expect(await fetchLatestRelease("https://api.github.com/repos/x/y/releases/latest")).toMatchObject({ ok: false });
    expect(DEFAULT_RELEASE_PAGE_URL).toBe("");
    expect(DEFAULT_RELEASE_API_URL).toBe("");
    expect(releasePageUrl({})).toBeNull();
    expect(releasePageUrl({ PLANNOTATOR_UPDATE_LATEST_URL: "http://127.0.0.1:9/x/y/releases/latest" })).toBe("http://127.0.0.1:9/x/y/releases/latest");
    expect(releaseUrlFor("0.28.11")).toBe("");
    expect(installCommandFor("linux")).toBe("");
    expect(installCommandFor("win32", ["skip-codex"])).toBe("");
  });

  test("updateLog is bounded: past the cap it moves to update.log.1", () => {
    const { log } = updateCheckPaths(dataDir);
    writeFileSync(log, "x".repeat(UPDATE_LOG_MAX_BYTES + 1));
    updateLog("after the cap", dataDir);
    expect(readFileSync(log, "utf-8")).toContain("after the cap");
    expect(readFileSync(log, "utf-8").length).toBeLessThan(200);
    expect(readFileSync(`${log}.1`, "utf-8").length).toBe(UPDATE_LOG_MAX_BYTES + 1);
  });
});

describe("pure version/cache helpers", () => {
  test("a clock that moved backwards does not freeze checks", () => {
    expect(isReleaseCheckDue({ releaseCheck: { attemptedAt: NOW + 1000 } }, NOW)).toBe(true);
    expect(isReleaseCheckDue({ latestRelease: { tag: "0.28.11", fetchedAt: NOW + 1000 } }, NOW)).toBe(true);
    expect(isApiFallbackDue({ releaseCheck: { attemptedAt: NOW, apiAttemptedAt: NOW + 1000 } }, NOW)).toBe(true);
  });

  test("cadence constants remain defined", () => {
    expect(RELEASE_CHECK_INTERVAL_MS).toBe(10 * 60 * 1000);
    expect(RELEASE_CHECK_RETRY_MS).toBeLessThanOrEqual(RELEASE_CHECK_INTERVAL_MS);
    expect(RELEASE_CHECK_ON_START_MS).toBe(60 * 1000);
    expect(RELEASE_API_FALLBACK_INTERVAL_MS).toBe(60 * 60 * 1000);
  });

  test("versionFromLatestRedirect parses exact tag URLs and ignores forged redirects", () => {
    const URL_ = "https://github.com/backnotprop/plannotator/releases/latest";
    expect(versionFromLatestRedirect(URL_, "https://github.com/backnotprop/plannotator/releases/tag/v0.28.30")).toBe("0.28.30");
    expect(versionFromLatestRedirect(URL_, "/backnotprop/plannotator/releases/tag/v0.28.30")).toBe("0.28.30");
    expect(versionFromLatestRedirect(URL_, "https://github.com/backnotprop/plannotator/releases/tag/0.28.30/")).toBe("0.28.30");
    for (const bad of [
      null,
      "",
      "https://github.com/backnotprop/plannotator/releases",
      "https://github.com/backnotprop/plannotator/releases/tag/v0.29.0-rc.1",
      "https://github.com/someone/else/releases/tag/v9.9.9",
      "https://evil.example/backnotprop/plannotator/releases/tag/v9.9.9",
    ]) {
      expect(versionFromLatestRedirect(URL_, bad)).toBeNull();
    }
  });
});

describe("release notes extraction & local storage", () => {
  test("extracts What's New, highlights, caps at 64 KB, and rejects path traversal", () => {
    const extracted = extractReleaseNotes(BODY);
    expect(extracted.notes.startsWith("A one-change Inbox release.")).toBe(true);
    expect(extracted.notes).toContain("### Detail");
    expect(extracted.notes).not.toContain("Install / Update");
    expect(extracted.highlights.map((h) => h.version)).toEqual(["0.28.10", "0.28.9"]);
    expect(releaseSummary(extracted.notes)).toBe("A one-change Inbox release.");

    writeReleaseNotes({ version: "0.28.11", notes: extracted.notes, highlights: extracted.highlights, publishedAt: "2026-10-10T15:49:28Z" }, dataDir);
    const notes = readReleaseNotes("0.28.11", dataDir)!;
    expect(notes.notes).toBe(extracted.notes);
    expect(notes.publishedAt).toBe("2026-10-10T15:49:28Z");

    const huge = `## What's New in v1.0.0\n\n${"é".repeat(RELEASE_NOTES_MAX_BYTES)}`;
    expect(new TextEncoder().encode(extractReleaseNotes(huge).notes).length).toBeLessThanOrEqual(RELEASE_NOTES_MAX_BYTES);
    expect(readReleaseNotes("../../etc/passwd", dataDir)).toBeNull();
  });
});

describe("adverts and terminal hints return null in asis", () => {
  test("buildUpdateAdvert, buildUpdateCheckFailing and takeUpdateHint return null", () => {
    const state = { latestRelease: { tag: "0.28.11", fetchedAt: NOW, publishedAt: "2026-10-10T15:49:28Z" } };
    expect(buildUpdateAdvert({ state, current: "0.28.10", action: "script", platform: "darwin", flags: ["skip-gemini"] })).toBeNull();
    expect(buildUpdateCheckFailing(state, NOW, "")).toBeNull();
    writeUpdateState(state, dataDir);
    expect(takeUpdateHint({ current: "0.28.10", enabled: true, now: NOW, dataDir })).toBeNull();
  });

  test("override URLs: https or loopback http only", () => {
    expect(isAllowedOverrideUrl("https://mirror.example/api")).toBe(true);
    expect(isAllowedOverrideUrl("http://127.0.0.1:9/x")).toBe(true);
    expect(isAllowedOverrideUrl("http://localhost:9/x")).toBe(true);
    expect(isAllowedOverrideUrl("http://evil.example/x")).toBe(false);
    expect(isAllowedOverrideUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedOverrideUrl("https://u:p@mirror.example/")).toBe(false);
  });
});
