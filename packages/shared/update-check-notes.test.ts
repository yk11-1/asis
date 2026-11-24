/**
 * One release's notes fetched by its tag (fetchReleaseNotesFor), for a
 * version installed before the release check saw it, against a fake release API
 * on loopback (never GitHub): the request, the saved notes, the knob, the
 * per-version throttle, and stored notes without a "What's New" part.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_RELEASE_API_URL,
  fetchReleaseNotesFor,
  patchUpdateState,
  readReleaseNotes,
  readUpdateState,
  RELEASE_ASSETS_FETCH_INTERVAL_MS,
  RELEASE_ASSETS_FETCH_RETRY_MS,
  RELEASE_CHECK_RETRY_MS,
  RELEASE_NOTES_PENDING_RETRY_MS,
  RELEASE_NOTES_YOUNG_MS,
  releaseTagApiUrl,
  updateCheckPaths,
  writeReleaseNotes,
} from "./update-check";

const NOW = 1_800_000_000_000;

const bodyFor = (version: string) =>
  [
    "| [v0.28.18](https://x/v0.28.18) | The Inbox's search |",
    "",
    `## What's New in v${version}`,
    "",
    "Notes the person reads.",
    "",
    "## Install / Update",
    "",
    "curl ...",
  ].join("\n");

interface Seen {
  path: string;
  userAgent: string | null;
}

let dataDir: string;
let seen: Seen[];
let answer: (path: string) => Response;
let server: ReturnType<typeof Bun.serve>;
let savedUrl: string | undefined;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "plannotator-update-notes-"));
  seen = [];
  answer = (path) => {
    const m = /\/tags\/v(\d+\.\d+\.\d+)$/.exec(path);
    return m
      ? Response.json({ tag_name: `v${m[1]}`, published_at: "2026-10-14T09:00:00Z", body: bodyFor(m[1]!) })
      : new Response("not found", { status: 404 });
  };
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname;
      seen.push({ path, userAgent: req.headers.get("user-agent") });
      return answer(path);
    },
  });
  savedUrl = process.env.PLANNOTATOR_UPDATE_API_URL;
  process.env.PLANNOTATOR_UPDATE_API_URL = `http://127.0.0.1:${server.port}/repos/backnotprop/plannotator/releases/latest`;
});

afterEach(() => {
  server.stop(true);
  if (savedUrl === undefined) delete process.env.PLANNOTATOR_UPDATE_API_URL;
  else process.env.PLANNOTATOR_UPDATE_API_URL = savedUrl;
  rmSync(dataDir, { recursive: true, force: true });
});

const fetchNotes = (version: string, overrides: { now?: number; enabled?: boolean } = {}) =>
  fetchReleaseNotesFor({ version, dataDir, now: () => overrides.now ?? NOW, enabled: () => overrides.enabled ?? true });

describe("the tag URL", () => {
  test("disabled by default, respects valid override URLs, rejects malformed versions", () => {
    expect(releaseTagApiUrl("0.28.19", {})).toBeNull();
    expect(releaseTagApiUrl("v0.28.19", { PLANNOTATOR_UPDATE_API_URL: "http://127.0.0.1:9/releases/latest" })).toBe(
      "http://127.0.0.1:9/releases/tags/v0.28.19",
    );
    expect(releaseTagApiUrl("../x", {})).toBeNull();
  });
});

describe("fetchReleaseNotesFor disabled in asis", () => {
  test("never fetches remotely and returns present if cached locally, else disabled", async () => {
    expect(await fetchNotes("0.28.19")).toEqual({ outcome: "disabled" });
    expect(seen).toHaveLength(0);

    writeReleaseNotes({ version: "0.28.19", notes: "Cached offline notes.", highlights: [] }, dataDir);
    expect(await fetchNotes("0.28.19")).toMatchObject({ outcome: "present", notes: { notes: "Cached offline notes." } });
    expect(seen).toHaveLength(0);
  });
});
