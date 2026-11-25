import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { assertSandboxedDataDir, isScratchDataDir } from "../helpers/real-data-dir";

const REPO_ROOT = resolve(import.meta.dir, "../..");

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
              ASIS_BROWSER: process.env.ASIS_BROWSER ?? null,
              ASIS_FEEDBACK_HISTORY: process.env.ASIS_FEEDBACK_HISTORY ?? null,
              ASIS_AGENT_TOOL: process.env.ASIS_AGENT_TOOL ?? null,
              ASIS_SPACES_URL: process.env.ASIS_SPACES_URL ?? null,
              ASIS_TAILSCALE: process.env.ASIS_TAILSCALE ?? null,
              ASIS_INBOX_TAILSCALE: process.env.ASIS_INBOX_TAILSCALE ?? null,
            };
            process.env.PLANNOTATOR_DATA_DIR = ${JSON.stringify(customScratch)};
            const overriddenDir = getPlannotatorDataDir();
            writeFileSync(
              ${JSON.stringify(resultFile)},
              JSON.stringify({ initialDir, browserIntent, NO_BROWSER, cleared, overriddenDir }),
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
            ASIS_DATA_DIR: "/tmp/demo-home/.local/share/plannotator",
            ASIS_BROWSER: "/tmp/demo-home/.local/bin/brave-single-tab",
            ASIS_FEEDBACK_HISTORY: "1",
            ASIS_AGENT_TOOL: "1",
            ASIS_SPACES_URL: "https://spaces.example.com",
            ASIS_TAILSCALE: "1",
            ASIS_INBOX_TAILSCALE: "1",
          },
          stdout: "pipe",
          stderr: "pipe",
        },
      );

      expect(res.exitCode).toBe(0);
      const out = JSON.parse(require("node:fs").readFileSync(resultFile, "utf8"));
      expect(out.cleared).toEqual({
        ASIS_DATA_DIR: null,
        ASIS_BROWSER: null,
        ASIS_FEEDBACK_HISTORY: null,
        ASIS_AGENT_TOOL: null,
        ASIS_SPACES_URL: null,
        ASIS_TAILSCALE: null,
        ASIS_INBOX_TAILSCALE: null,
      });
      expect(isScratchDataDir(out.initialDir)).toBe(true);
      expect(out.initialDir).not.toContain("/.local/share/plannotator");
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

  test("sandbox-data-dir clears non-scratch ASIS_DATA_DIR when imported without bunfig preload", () => {
    const probe = `
      import "./tests/setup/sandbox-data-dir.ts";
      import { getPlannotatorDataDir } from "./packages/shared/data-dir.ts";
      console.log(JSON.stringify({
        asisDataDir: process.env.ASIS_DATA_DIR ?? null,
        resolved: getPlannotatorDataDir(),
      }));
    `;

    const cleanEnv = { ...process.env };
    delete cleanEnv.PLANNOTATOR_DATA_DIR;
    delete cleanEnv.PLANNOTATOR_TEST_SANDBOX;
    cleanEnv.ASIS_DATA_DIR = "/tmp/demo-home/.local/share/asis";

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
    expect(out.resolved).not.toBe("/tmp/demo-home/.local/share/asis");
    expect(res.stderr.toString()).toContain("ASIS_DATA_DIR=/tmp/demo-home/.local/share/asis is not a scratch folder");
  });

  test("assertSandboxedDataDir refuses a real ASIS_DATA_DIR even when PLANNOTATOR_DATA_DIR is scratch", () => {
    const prevAsis = process.env.ASIS_DATA_DIR;
    try {
      process.env.ASIS_DATA_DIR = "/tmp/demo-home/.local/share/plannotator";
      expect(() => assertSandboxedDataDir("asis-sandbox-guard")).toThrow(/refusing/);
    } finally {
      if (prevAsis === undefined) delete process.env.ASIS_DATA_DIR;
      else process.env.ASIS_DATA_DIR = prevAsis;
    }
  });
});
