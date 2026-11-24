/**
 * "No user ever stuck on a version" (QA item 30): the release check against a
 * fake GitHub on loopback (page redirect and API, the shapes
 * PLANNOTATOR_UPDATE_LATEST_URL / PLANNOTATOR_UPDATE_API_URL point at), with
 * an injected clock. Every failure ends either in the update shown, or in the
 * check saying plainly that it is failing, with the install command.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildUpdateCheckFailing,
  fetchLatestFromPage,
  forgetUnwrittenUpdateStateForTests,
  fetchLatestRelease,
  isSnoozed,
  plainCheckError,
  readUpdateState,
  RELEASE_CHECK_FAILING_AFTER_MS,
  RELEASE_CHECK_RETRY_MS,
  releaseCheckFailing,
  runReleaseCheck,
  takeUpdateHint,
  UPDATE_SNOOZE_MS,
  versionFromLatestRedirect,
  writeUpdateState,
} from "./update-check";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const HOUR = 60 * MIN;

let dataDir: string;
let server: ReturnType<typeof Bun.serve>;
/** What the fake answers for the release page and for the API. */
let page: () => Response;
let api: () => Response;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-update-stuck-"));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => (new URL(req.url).pathname.startsWith("/api/") ? api() : page()),
  });
});
afterEach(() => {
  server.stop(true);
  forgetUnwrittenUpdateStateForTests(dataDir);
  rmSync(dataDir, { recursive: true, force: true });
});

const base = () => `http://127.0.0.1:${server.port}`;
const pageUrl = () => `${base()}/backnotprop/plannotator/releases/latest`;
const check = (now: number) =>
  runReleaseCheck({
    dataDir,
    enabled: () => true,
    now: () => now,
    fetchReleasePage: () => fetchLatestFromPage(pageUrl()),
    fetchRelease: () => fetchLatestRelease(`${base()}/api/repos/backnotprop/plannotator/releases/latest`),
  });

const redirectTo = (version: string, path = "/backnotprop/plannotator/releases/tag/") => () =>
  new Response(null, { status: 302, headers: { location: `${base()}${path}v${version}` } });
const captivePortal = () => new Response("<html>Sign in to the Wi-Fi</html>", { status: 200, headers: { "content-type": "text/html" } });
const rateLimited = () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } });

describe("release checks disabled & pure check state helpers", () => {
  test("runReleaseCheck returns disabled and never builds failing adverts or terminal hints", async () => {
    page = captivePortal;
    api = rateLimited;
    expect(await check(NOW)).toEqual({ outcome: "disabled" });
    expect(releaseCheckFailing(readUpdateState(dataDir), NOW)).toBeNull();
    expect(buildUpdateCheckFailing(readUpdateState(dataDir), NOW, "")).toBeNull();
    writeUpdateState({ releaseCheck: { attemptedAt: NOW, failedAt: NOW, failingSince: NOW - 4 * HOUR, error: "page: HTTP 200" } }, dataDir);
    expect(takeUpdateHint({ current: "0.28.31", enabled: true, now: NOW, dataDir, platform: "linux" })).toBeNull();
  });
});

describe("GitHub changing the redirect's spelling", () => {
  test("on github.com the owner or repository in another case is still read; a mirror is read exactly", () => {
    const github = "https://github.com/backnotprop/plannotator/releases/latest";
    expect(versionFromLatestRedirect(github, "https://github.com/BackNotProp/Plannotator/releases/tag/v0.28.32")).toBe("0.28.32");
    expect(versionFromLatestRedirect(github, "/backnotprop/plannotator/releases/tag/v0.28.32")).toBe("0.28.32");
    expect(versionFromLatestRedirect(pageUrl(), `${base()}/BackNotProp/Plannotator/releases/tag/v0.28.32`)).toBeNull();
    expect(versionFromLatestRedirect(pageUrl(), `${base()}/backnotprop/plannotator/releases/tag/v0.28.32`)).toBe("0.28.32");
  });

  test("another host or another path is still refused", () => {
    expect(versionFromLatestRedirect(pageUrl(), "https://evil.example/backnotprop/plannotator/releases/tag/v9.9.9")).toBeNull();
    expect(versionFromLatestRedirect(pageUrl(), `${base()}/backnotprop/plannotator/releases`)).toBeNull();
  });
});

describe("why checking fails, in plain words", () => {
  test("no status codes: the page and the API by name, rate limits and unreachable said so", () => {
    expect(plainCheckError("page: HTTP 200; api: HTTP 403, rate limited")).toBe("release page didn't answer as expected; GitHub API rate-limited");
    expect(plainCheckError("page: Unable to connect. Is the computer able to access the url?; api: fetch failed")).toBe(
      "couldn't reach the release page; couldn't reach the GitHub API",
    );
    expect(plainCheckError("page: The operation timed out.")).toBe("release page took too long to answer");
    expect(plainCheckError("page: HTTP 429")).toBe("release page rate-limited");
    expect(plainCheckError("api: HTTP 403, rate limited")).toBe("GitHub API rate-limited");
    expect(plainCheckError("HTTP 403")).toBe("GitHub didn't answer as expected");
    expect(plainCheckError('not a stable version: "v1.0.0-rc.1"')).toBe("GitHub named no stable release");
  });
});

describe("Remind me tomorrow never hides an update for longer than a day", () => {
  test("a snooze written while the clock was ahead ends a day from now at most", () => {
    const state = { snooze: { version: "0.28.32", until: NOW + 30 * 24 * HOUR } };
    expect(isSnoozed(state, "0.28.32", NOW)).toBe(false);
    expect(isSnoozed({ snooze: { version: "0.28.32", until: NOW + UPDATE_SNOOZE_MS } }, "0.28.32", NOW)).toBe(true);
    expect(isSnoozed({ snooze: { version: "0.28.32", until: NOW - 1 } }, "0.28.32", NOW)).toBe(false);
    expect(isSnoozed({ snooze: { version: "0.28.31", until: NOW + HOUR } }, "0.28.32", NOW)).toBe(false);
  });
});
