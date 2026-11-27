/**
 * What's new's releases panel on the server (inbox-whats-new-releases.ts and
 * the What's new route's logic in inbox-updates.ts), against the update
 * control itself (no Inbox server) and a fake release API on loopback
 * (PLANNOTATOR_UPDATE_API_URL), never GitHub: the list asked at most once a
 * day, any listed release opening, saved notes without a TL;DR written again
 * once when the body changed, and no request at all with update checks off.
 */
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  readReleaseNotes,
  releaseBodyStamp,
  writeReleaseNotes,
  type FetchedRelease,
  type FetchReleaseListResult,
  type FetchReleaseResult,
} from "@plannotator/shared/update-check";
import { createInboxUpdates } from "./inbox-updates";
import {
  readReleaseList,
  refreshReleaseList,
  RELEASE_LIST_INTERVAL_MS,
  RELEASE_LIST_RETRY_MS,
  whatsNewReleases,
} from "./inbox-whats-new-releases";

const HOUR = 60 * 60 * 1000;
let dataDir: string;
let clock: number;
let savedEnv: Record<string, string | undefined>;
let listCalls: number;
let tagCalls: string[];
let listAnswer: () => FetchReleaseListResult;

const bodyOf = (version: string, tldr = "", table = "") =>
  [table, `## What's New in v${version}`, "", tldr, `What ${version} brings. More words after it.`, "", "## Install / Update", ""].join("\n");
const rel = (version: string, body = bodyOf(version)): FetchedRelease => ({ tag: `v${version}`, publishedAt: "2026-11-01T10:00:00Z", body });

beforeEach(() => {
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-wn-releases-")));
  savedEnv = { data: process.env.PLANNOTATOR_DATA_DIR, check: process.env.PLANNOTATOR_UPDATE_CHECK, api: process.env.PLANNOTATOR_UPDATE_API_URL };
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  delete process.env.PLANNOTATOR_UPDATE_CHECK;
  clock = Date.parse("2026-11-08T12:00:00Z");
  listCalls = 0;
  tagCalls = [];
  listAnswer = () => ({ ok: true, releases: [rel("0.28.53", bodyOf("0.28.53", "### TL;DR\n\n- **New:** Fifty-three\n")), rel("0.28.52"), rel("0.28.45")] });
});

afterEach(() => {
  const restore = (key: string, value: string | undefined) => (value === undefined ? delete process.env[key] : (process.env[key] = value));
  restore("PLANNOTATOR_DATA_DIR", savedEnv.data);
  restore("PLANNOTATOR_UPDATE_CHECK", savedEnv.check);
  restore("PLANNOTATOR_UPDATE_API_URL", savedEnv.api);
  rmSync(dataDir, { recursive: true, force: true });
});

function updates(version = "0.28.53") {
  return createInboxUpdates({
    dataDir,
    version,
    binaryPath: null,
    healthTickMs: 60_000,
    now: () => clock,
    whatsNewWaitMs: 2_000,
    fetchRelease: async (): Promise<FetchReleaseResult> => ({ ok: false, error: "not in this test" }),
    fetchReleasePage: async (): Promise<FetchReleaseResult> => ({ ok: false, error: "not in this test", skipped: true }),
    fetchReleaseList: async () => {
      listCalls++;
      return listAnswer();
    },
    fetchReleaseTag: async (v): Promise<FetchReleaseResult> => {
      tagCalls.push(v);
      return { ok: true, release: { tag: `v${v}`, body: bodyOf(v) } };
    },
    isManaged: () => false,
    listSessions: () => [],
    onChange: () => {},
  });
}

test("refreshReleaseList and whatsNewReleases make zero upstream requests and read local cache only", async () => {
  const u = updates();
  const fetchList = mock(async () => { throw new Error("Unexpected release list request"); });
  expect(await refreshReleaseList({ dataDir, now: () => clock, enabled: () => true, fetchList })).toEqual({ outcome: "disabled" });
  expect(fetchList).not.toHaveBeenCalled();
  const first = await u.whatsNewReleases();
  expect(listCalls).toBe(0);
  expect(first.releases.map((r) => r.version)).toEqual([]);

  writeReleaseNotes({ version: "0.28.50", notes: "Saved locally.", highlights: [] }, dataDir);
  const panel = await u.whatsNewReleases();
  expect(panel.releases.map((r) => r.version)).toEqual(["0.28.50"]);
  expect(panel.offline).toBe(false);
  expect(await u.whatsNew("0.28.53")).toEqual({ kind: "missing", reason: "checks_off" });
  expect((await u.whatsNew("0.28.50")).kind).toBe("notes");
  expect(listCalls).toBe(0);
  expect(tagCalls).toEqual([]);
  expect(readReleaseList(dataDir)).toBeNull();
});

test("the panel's rows: newest first, the running version always in, each row's table line from the newest saved notes", () => {
  writeReleaseNotes(
    {
      version: "0.28.53",
      notes: "Newest. Second sentence.",
      highlights: [
        { version: "0.28.52", text: "From fifty-three's table" },
        { version: "0.28.40", text: "Forty, from fifty-three" },
      ],
      tldr: [{ label: "New", text: "A" }],
    },
    dataDir,
  );
  writeReleaseNotes({ version: "0.28.52", notes: "Fifty-two opens with this. Then more.", highlights: [{ version: "0.28.40", text: "Forty, older table" }] }, dataDir);
  writeReleaseNotes({ version: "0.28.40", notes: "", highlights: [] }, dataDir);
  const model = whatsNewReleases(dataDir, { current: "0.28.41", refreshing: false, known: ["0.28.41"] });
  expect(model.releases.map((r) => r.version)).toEqual(["0.28.53", "0.28.52", "0.28.41", "0.28.40"]);
  const by = new Map(model.releases.map((r) => [r.version, r]));
  expect(by.get("0.28.52")).toMatchObject({ tldr: [], listed: { text: "From fifty-three's table", in: "0.28.53" }, sentence: "Fifty-two opens with this.", saved: true });
  expect(by.get("0.28.40")).toMatchObject({ listed: { text: "Forty, from fifty-three", in: "0.28.53" }, sentence: null, saved: false });
  expect(by.get("0.28.41")).toMatchObject({ tldr: [], listed: null, sentence: null, saved: false });
});
