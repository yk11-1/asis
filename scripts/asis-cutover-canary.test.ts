import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { recordBuild, runCanary } from "./asis-cutover-canary";
import { removeStubbedHtml, stubHookDistHtml } from "../tests/helpers/hook-dist-stub";

const repo = resolve(import.meta.dir, "..");
const gitHead = () => Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: repo }).stdout.toString().trim();

test("records candidate, committed tree, lockfile and Bun in a private receipt", async () => {
  const root = mkdtempSync(join(tmpdir(), "asis-build-receipt-"));
  try {
    const binary = join(root, "candidate");
    writeFileSync(binary, '#!/bin/sh\nprintf "asis fixture\\n"\n', { mode: 0o700 });
    const receipt = await recordBuild(root, binary, gitHead(), repo);
    expect(receipt).toMatchObject({ commit: gitHead(), version: "asis fixture", bun: Bun.version });
    expect(receipt.tree).toMatch(/^[0-9a-f]{40}$/);
    expect(receipt.lockfileSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(receipt.binarySha256).toMatch(/^[0-9a-f]{64}$/);
    const path = join(root, "build-receipt.json");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(receipt);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("cleans its private copy and leaves legacy bytes and mtime alone on candidate failure", async () => {
  const root = mkdtempSync(join(tmpdir(), "asis-canary-fail-"));
  try {
    const legacyRoot = join(root, "legacy");
    const scratch = join(root, "scratch");
    const sample = join(legacyRoot, "history", "project", "plan", "001.md");
    const binary = join(root, "candidate");
    mkdirSync(join(sample, ".."), { recursive: true });
    mkdirSync(scratch, { mode: 0o700 });
    writeFileSync(sample, "# Canary fixture\n");
    writeFileSync(binary, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    const time = statSync(sample, { bigint: true }).mtimeNs;
    await expect(runCanary({ legacyRoot, sample, scratch, candidate: binary, commit: gitHead() })).rejects.toThrow("data-dir failed");
    expect(readFileSync(sample, "utf8")).toBe("# Canary fixture\n");
    expect(statSync(sample, { bigint: true }).mtimeNs).toBe(time);
    expect(existsSync(join(scratch, "_canary"))).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const configuredBin = process.env.ASIS_TEST_BIN?.trim();
const hasSemAssets = existsSync(join(repo, "apps/hook/dist/sem-diff/tree-sitter-typescript.wasm"));
test.skipIf(!configuredBin && !hasSemAssets)("runs the full private canary with the real candidate and rolls back", async () => {
  const root = mkdtempSync(join(tmpdir(), "asis-canary-e2e-"));
  const stubs = configuredBin ? [] : stubHookDistHtml();
  try {
    const legacyRoot = join(root, "legacy");
    const scratch = join(root, "scratch");
    const sample = join(legacyRoot, "history", "project", "plan", "001.md");
    mkdirSync(join(sample, ".."), { recursive: true });
    mkdirSync(scratch, { mode: 0o700 });
    writeFileSync(sample, "# Canary legacy plan\n\nOne step.\n");
    const time = statSync(sample, { bigint: true }).mtimeNs;
    const result = await runCanary({
      legacyRoot, sample, scratch, candidate: configuredBin || join(repo, "apps/hook/server/index.ts"), commit: gitHead(),
    });
    expect(result.rolledBack).toBe(true);
    expect(result.inbox.tools).toHaveLength(8);
    expect(statSync(sample, { bigint: true }).mtimeNs).toBe(time);
    expect(existsSync(join(scratch, "_canary"))).toBe(false);
  } finally {
    removeStubbedHtml(stubs);
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
