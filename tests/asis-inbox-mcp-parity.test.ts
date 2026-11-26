import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { candidateArgv, INBOX_TOOLS, privateRuntime, probeInbox } from "../scripts/asis-cutover-canary";
import { inboxStatus } from "../packages/shared/inbox/registry";
import { writeAtomicFile } from "../packages/server/install-ownership";
import { removeStubbedHtml, stubHookDistHtml } from "./helpers/hook-dist-stub";

test("Asis MCP stdio starts the same executable on the selected root and serves the legacy protocol", async () => {
  const root = mkdtempSync(join(tmpdir(), "asis-mcp-parity-"));
  const binary = process.env.ASIS_TEST_BIN?.trim();
  const stubs = binary ? [] : stubHookDistHtml();
  try {
    const home = join(root, "home");
    const legacy = join(home, ".plannotator");
    const data = join(root, "selected");
    const state = join(root, "state");
    mkdirSync(legacy, { recursive: true });
    mkdirSync(data);
    writeAtomicFile(join(state, "wave3", "active.json"), JSON.stringify({
      version: 1, mode: "asis-single-root", asisDataDir: data, legacyDataDir: legacy,
    }));
    const argv = candidateArgv(binary || resolve(import.meta.dir, "../apps/hook/server/index.ts"));
    const result = await probeInbox(privateRuntime(argv, home, root, state), data);
    expect(result.name).toBe("plannotator-inbox");
    expect(result.tools).toEqual(INBOX_TOOLS);
    expect(result.threadId).toBeTruthy();
    expect((await inboxStatus(data)).state).not.toBe("running");
    for (const dir of [data, legacy]) {
      expect(existsSync(join(dir, "ping.json"))).toBe(false);
      expect(existsSync(join(dir, "update-state.json"))).toBe(false);
    }
    expect(existsSync(join(legacy, "inbox"))).toBe(false);
  } finally {
    removeStubbedHtml(stubs);
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
