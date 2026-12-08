/**
 * Every active copy of the data-dir rule picks the same folder (#2305).
 *
 * The failure this catches: the rule lives in packages/shared/data-dir.ts and
 * is copied into the Claude Code mod (a hooks module imports only its own
 * files). If a copy drifts, that host reads or writes a different folder than
 * the binary, for example the mod hands the Inbox a stray ~/.plannotator while
 * the CLI uses $XDG_DATA_HOME/plannotator. The shared resolver and the mod run
 * here against the same folders.
 *
 * Each scenario gets its own temp home; nothing outside it is touched.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DATA_DIR_MARKERS, getDefaultPlannotatorDataDir } from "../packages/shared/data-dir";
import { DATA_DIR_MARKERS as MOD_MARKERS, activeSelectorArgv, resolveDataDir } from "../apps/hook/hooks/mod/launch";

const root = mkdtempSync(join(tmpdir(), "plannotator-data-dir-mirrors-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

type Layout = { legacy?: string[]; xdg?: string[]; xdgVar?: "set" | "padded" | "relative" | "unset" };
type Expected = "legacy" | "xdg";

let counter = 0;
/** A fresh home holding the layout: each entry is a path inside the folder ("" makes just the folder). */
function makeHome(layout: Layout): { home: string; xdgDataHome: string | undefined; xdgBase: string } {
  const home = join(root, `h${counter++}`);
  mkdirSync(home);
  const xdgBase = join(home, "xdg-data");
  const place = (dir: string, entries: string[] | undefined) => {
    if (!entries) return;
    mkdirSync(dir, { recursive: true });
    for (const entry of entries) {
      if (!entry) continue;
      const path = join(dir, entry);
      if (entry.endsWith(".json") || entry.endsWith(".txt") || entry.endsWith(".html")) {
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, "{}");
      } else mkdirSync(path, { recursive: true });
    }
  };
  place(join(home, ".plannotator"), layout.legacy);
  place(join(xdgBase, "plannotator"), layout.xdg);
  const xdgVar = layout.xdgVar ?? "set";
  const xdgDataHome =
    xdgVar === "set"
      ? xdgBase
      : xdgVar === "padded"
        ? ` \t${xdgBase}  `
        : xdgVar === "relative"
          ? "relative/xdg-data"
          : undefined;
  return { home, xdgDataHome, xdgBase };
}

const STRAY = ["hooks/compound/enterplanmode-improve-hook.txt", "plans/compound-planning-report.html", "config.json"];

const SCENARIOS: Array<{ name: string; layout: Layout; expected: Expected }> = [
  { name: "nothing exists, XDG unset", layout: { xdgVar: "unset" }, expected: "legacy" },
  { name: "nothing exists, XDG set", layout: {}, expected: "xdg" },
  { name: "only ~/.plannotator", layout: { legacy: ["history"] }, expected: "legacy" },
  { name: "only the XDG folder", layout: { xdg: ["history"] }, expected: "xdg" },
  { name: "XDG_DATA_HOME padded with whitespace", layout: { xdg: ["history"], xdgVar: "padded" }, expected: "xdg" },
  { name: "empty ~/.plannotator, XDG folder with no data", layout: { legacy: [""], xdg: ["hooks"] }, expected: "legacy" },
  { name: "stray ~/.plannotator, XDG folder with data", layout: { legacy: STRAY, xdg: ["history", "plans"] }, expected: "xdg" },
  { name: "stray ~/.plannotator, XDG_DATA_HOME padded", layout: { legacy: STRAY, xdg: ["history"], xdgVar: "padded" }, expected: "xdg" },
  { name: "both hold data", layout: { legacy: ["history"], xdg: ["history"] }, expected: "legacy" },
  { name: "~/.plannotator with data, XDG folder missing", layout: { legacy: ["history"] }, expected: "legacy" },
  { name: "relative XDG_DATA_HOME", layout: { legacy: [""], xdg: ["history"], xdgVar: "relative" }, expected: "legacy" },
  // Each marker alone counts, on either side, so no copy may leave one out.
  ...DATA_DIR_MARKERS.map((marker) => ({
    name: `XDG folder holds only ${marker}, ~/.plannotator is stray`,
    layout: { legacy: STRAY, xdg: [marker] },
    expected: "xdg" as const,
  })),
  ...DATA_DIR_MARKERS.map((marker) => ({
    name: `~/.plannotator holds only ${marker}, XDG folder holds data`,
    layout: { legacy: [marker], xdg: ["sessions", "history"] },
    expected: "legacy" as const,
  })),
];

function expectedPath(home: string, xdgBase: string, expected: Expected): string {
  return expected === "legacy" ? join(home, ".plannotator") : join(xdgBase, "plannotator");
}

function withXdg<T>(xdgDataHome: string | undefined, fn: () => T): T {
  const saved = process.env.XDG_DATA_HOME;
  try {
    if (xdgDataHome === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = xdgDataHome;
    return fn();
  } finally {
    if (saved === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = saved;
  }
}

function childEnv(home: string, xdgDataHome: string | undefined): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    USERPROFILE: home,
    ...(xdgDataHome === undefined ? {} : { XDG_DATA_HOME: xdgDataHome }),
  };
}

describe("every copy of the data-dir rule picks the same folder", () => {
  for (const scenario of SCENARIOS) {
    test(scenario.name, async () => {
      const { home, xdgDataHome, xdgBase } = makeHome(scenario.layout);
      const want = expectedPath(home, xdgBase, scenario.expected);

      expect(withXdg(xdgDataHome, () => getDefaultPlannotatorDataDir(home))).toBe(want);

      const mod = await resolveDataDir({ home, xdgDataHome }, async (path) => existsSync(path));
      expect(mod).toBe(want);
    }, 20_000);
  }

  test("the Claude Code mod names the same data-dir markers as shared", () => {
    expect([...MOD_MARKERS]).toEqual([...DATA_DIR_MARKERS]);
  });
});

test.skipIf(process.platform === "win32")("Asis selector and override precedence hold in the Claude Code mod", async () => {
  const { home, xdgDataHome } = makeHome({});
  const stateHome = join(home, "state");
  const selector = join(stateHome, "asis", "wave3", "active.json");
  const data = join(home, "selected");
  mkdirSync(join(selector, ".."), { recursive: true });
  mkdirSync(data);
  writeFileSync(selector, JSON.stringify({ version: 1, mode: "asis-single-root", asisDataDir: data, legacyDataDir: join(home, ".plannotator") }));
  const run = (cmd: string[], extras: Record<string, string> = {}) => Bun.spawnSync({
    cmd, cwd: home, env: { ...childEnv(home, xdgDataHome), XDG_STATE_HOME: stateHome, ...extras },
  });
  const mod = (extras = {}) => resolveDataDir({ home, xdgDataHome, xdgStateHome: stateHome, cwd: home, ...extras },
    async (path) => existsSync(path), async (path) => {
      const probe = run(activeSelectorArgv(path));
      if (probe.exitCode !== 0) throw new Error(probe.stderr.toString());
      return probe.stdout.toString() || null;
    });
  expect(await mod()).toBe(data);
  expect(await mod({ asisDataDir: "  override  ", dataDir: "ignored" })).toBe(join(home, "override"));
  writeFileSync(selector, "invalid");
  await expect(mod()).rejects.toThrow("Invalid Asis data selector");
});
