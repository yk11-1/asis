import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { accountHome, assertSandboxedDataDir, isScratchDataDir } from "../helpers/real-data-dir";

const REPO_ROOT = resolve(import.meta.dir, "../..");
const REAL_HOME = accountHome() ?? homedir();
const REAL_PLANNOTATOR_DIR = join(REAL_HOME, ".local", "share", "plannotator");
const REAL_ASIS_DIR = join(REAL_HOME, ".local", "share", "asis");
const FAKE_BROWSER_BIN = join(REAL_HOME, ".local", "bin", "brave-single-tab");

describe("ASIS_* test sandbox guards", () => {
  test("feedback-archive-off preload neutralizes real ASIS_* shell exports without shadowing PLANNOTATOR_DATA_DIR", () => {
    const work = mkdtempSync(join(tmpdir(), "asis-preload-probe-"));
    const customScratch = mkdtempSync(join(tmpdir(), "asis-custom-override-"));
    const probeFile = join(work, "probe.test.ts");
    const resultFile = join(work, "result.json");
    try {
      writeFileSync(
        probeFile,
        `
          import { test } from "bun:test";
          import { writeFileSync } from "node:fs";
          import { getPlannotatorDataDir } from ${JSON.stringify(join(REPO_ROOT, "packages/shared/data-dir.ts"))};
          import { resolveBrowserIntent } from ${JSON.stringify(join(REPO_ROOT, "packages/shared/browser-intent.ts"))};
          import { NO_BROWSER } from ${JSON.stringify(join(REPO_ROOT, "tests/helpers/no-browser.ts"))};

          test("preload probe", () => {
            const initialDir = getPlannotatorDataDir();
            const browserIntent = resolveBrowserIntent(process.env);
            const cleared = {
              ASIS_DATA_DIR: process.env.ASIS_DATA_DIR ?? null,
              ASIS_ALLOW_UPSTREAM_SHARE: process.env.ASIS_ALLOW_UPSTREAM_SHARE ?? null,
              ASIS_ALLOW_UPSTREAM_ICONS: process.env.ASIS_ALLOW_UPSTREAM_ICONS ?? null,
              ASIS_ALLOW_UPSTREAM_RELAY: process.env.ASIS_ALLOW_UPSTREAM_RELAY ?? null,
              ASIS_ALLOW_JINA: process.env.ASIS_ALLOW_JINA ?? null,
              ASIS_SHARE_URL: process.env.ASIS_SHARE_URL ?? null,
              ASIS_PASTE_URL: process.env.ASIS_PASTE_URL ?? null,
              ASIS_GUIDE_SHARE_URL: process.env.ASIS_GUIDE_SHARE_URL ?? null,
              ASIS_BROWSER: process.env.ASIS_BROWSER ?? null,
              ASIS_FEEDBACK_HISTORY: process.env.ASIS_FEEDBACK_HISTORY ?? null,
              ASIS_AGENT_TOOL: process.env.ASIS_AGENT_TOOL ?? null,
              ASIS_SPACES_URL: process.env.ASIS_SPACES_URL ?? null,
              ASIS_TAILSCALE: process.env.ASIS_TAILSCALE ?? null,
              ASIS_INBOX_TAILSCALE: process.env.ASIS_INBOX_TAILSCALE ?? null,
              ASIS_UNIFIED_PLANNER: process.env.ASIS_UNIFIED_PLANNER ?? null,
            };
            process.env.PLANNOTATOR_DATA_DIR = ${JSON.stringify(customScratch)};
            const overriddenDir = getPlannotatorDataDir();
            writeFileSync(
              ${JSON.stringify(resultFile)},
              JSON.stringify({ initialDir, browserIntent, NO_BROWSER, cleared, overriddenDir, stateDir: process.env.ASIS_STATE_DIR }),
            );
          });
        `,
      );

      const res = Bun.spawnSync(
        ["bun", "test", "--preload", join(REPO_ROOT, "tests/setup/feedback-archive-off.ts"), probeFile],
        {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            ASIS_DATA_DIR: REAL_PLANNOTATOR_DIR,
            ASIS_STATE_DIR: join(REAL_HOME, ".local", "state", "asis"),
            ASIS_ALLOW_UPSTREAM_SHARE: "1",
            ASIS_ALLOW_UPSTREAM_ICONS: "1",
            ASIS_ALLOW_UPSTREAM_RELAY: "1",
            ASIS_ALLOW_JINA: "1",
            ASIS_SHARE_URL: "https://share.example.com",
            ASIS_PASTE_URL: "https://paste.example.com",
            ASIS_GUIDE_SHARE_URL: "https://guides.example.com",
            ASIS_BROWSER: FAKE_BROWSER_BIN,
            ASIS_FEEDBACK_HISTORY: "1",
            ASIS_AGENT_TOOL: "1",
            ASIS_SPACES_URL: "https://spaces.example.com",
            ASIS_TAILSCALE: "1",
            ASIS_INBOX_TAILSCALE: "1",
            ASIS_UNIFIED_PLANNER: "0",
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );

      expect(res.exitCode).toBe(0);
      const out = JSON.parse(require("node:fs").readFileSync(resultFile, "utf8"));
      for (const value of Object.values(out.cleared)) {
        expect(value).toBeNull();
      }
      expect(isScratchDataDir(out.initialDir)).toBe(true);
      expect(out.stateDir).toBe(join(out.initialDir, "state"));
      expect(out.initialDir).not.toBe(REAL_PLANNOTATOR_DIR);
      expect(out.browserIntent).toEqual({
        kind: "explicit",
        browser: out.NO_BROWSER,
        source: "PLANNOTATOR_BROWSER",
      });
      expect(out.overriddenDir).toBe(customScratch);
    } finally {
      rmSync(work, { recursive: true, force: true });
      rmSync(customScratch, { recursive: true, force: true });
    }
  });

  test("sandbox-data-dir clears non-scratch, whitespace, and symlink-to-real ASIS_DATA_DIR without bunfig preload", () => {
    const linkParent = mkdtempSync(join(tmpdir(), "asis-symlink-probe-"));
    const linkToReal = join(linkParent, "sneaky-link");
    symlinkSync(REAL_PLANNOTATOR_DIR, linkToReal);

    const probe = `
      import "./tests/setup/sandbox-data-dir.ts";
      import { getPlannotatorDataDir } from "./packages/shared/data-dir.ts";
      console.log(JSON.stringify({
        asisDataDir: process.env.ASIS_DATA_DIR ?? null,
        resolved: getPlannotatorDataDir(),
      }));
    `;

    try {
      for (const [label, candidate, expectWarn] of [
        ["real", REAL_ASIS_DIR, true],
        ["whitespace", "   ", false],
        ["symlink-to-real", linkToReal, true],
      ] as const) {
        const cleanEnv = { ...process.env };
        delete cleanEnv.PLANNOTATOR_DATA_DIR;
        delete cleanEnv.PLANNOTATOR_TEST_SANDBOX;
        cleanEnv.ASIS_DATA_DIR = candidate;

        const res = Bun.spawnSync(["bun", "-e", probe], {
          cwd: REPO_ROOT,
          env: cleanEnv,
          stdout: "pipe",
          stderr: "pipe",
        });

        expect(res.exitCode).toBe(0);
        const out = JSON.parse(res.stdout.toString().trim());
        expect(out.asisDataDir).toBeNull();
        expect(isScratchDataDir(out.resolved)).toBe(true);
        expect(out.resolved).not.toBe(REAL_ASIS_DIR);
        expect(out.resolved).not.toBe(REAL_PLANNOTATOR_DIR);
        if (expectWarn) {
          expect(res.stderr.toString()).toContain(`ASIS_DATA_DIR=${candidate} is not a scratch folder`);
        } else {
          expect(res.stderr.toString()).toBe("");
        }
        expect(label.length).toBeGreaterThan(0);
      }
    } finally {
      rmSync(linkParent, { recursive: true, force: true });
    }
  });

  test("assertSandboxedDataDir refuses real ASIS_DATA_DIR and returns ASIS_DATA_DIR precedence when both are scratch", () => {
    const prevAsis = process.env.ASIS_DATA_DIR;
    const asisScratch = mkdtempSync(join(tmpdir(), "asis-scratch-precedence-"));
    try {
      process.env.ASIS_DATA_DIR = REAL_PLANNOTATOR_DIR;
      expect(() => assertSandboxedDataDir("asis-sandbox-guard")).toThrow(/refusing/);

      process.env.ASIS_DATA_DIR = asisScratch;
      expect(assertSandboxedDataDir("asis-sandbox-guard")).toBe(asisScratch);
    } finally {
      if (prevAsis === undefined) delete process.env.ASIS_DATA_DIR;
      else process.env.ASIS_DATA_DIR = prevAsis;
      rmSync(asisScratch, { recursive: true, force: true });
    }
  });
});

test("refuses host share and state roots", () => {
  for (const root of [REAL_PLANNOTATOR_DIR, REAL_ASIS_DIR, join(REAL_HOME, ".local", "state", "asis")]) {
    expect(isScratchDataDir(root)).toBe(false);
    expect(isScratchDataDir(join(root, "wave3"))).toBe(false);
  }
});
