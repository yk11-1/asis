import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BRAVE_SINGLE_TAB } from "./asis-cutover";

test.skipIf(process.platform !== "linux")("Brave helper requires a window, an owned socket, and ACK", async () => {
  // Linux sockaddr_un has a 108-byte path limit.
  const home = mkdtempSync("/tmp/asis-bst-");
  const bin = join(home, "bin");
  const path = join(home, "config", "BraveSoftware", "Brave-Browser", "SingletonSocket");
  const marker = join(home, "brave-launched");
  const helper = join(bin, "brave-single-tab");
  mkdirSync(bin);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(helper, BRAVE_SINGLE_TAB, { mode: 0o700 });
  const writeHyprctl = (windows: string) => writeFileSync(join(bin, "hyprctl"),
    '#!/bin/sh\nif [ "$1" = clients ]; then printf \'%s\\n\' \'' + windows + '\'; else echo ok; fi\n',
    { mode: 0o700 });
  writeHyprctl('[{"class":"brave-browser","address":"0x1"}]');
  writeFileSync(join(bin, "brave"), '#!/bin/sh\ntouch "$HOME/brave-launched"\n', { mode: 0o700 });
  const url = "http://127.0.0.1:8181/sample";
  const run = async () => {
    const child = Bun.spawn([helper, url], {
      cwd: home, env: { PATH: bin + ":" + process.env.PATH, HOME: home, XDG_CONFIG_HOME: join(home, "config") },
      stdout: "ignore", stderr: "pipe",
    });
    const [code, error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    return { code, error };
  };
  try {
    const missing = await run();
    expect(missing.code).not.toBe(0);
    expect(missing.error).toContain("SingletonSocket");
    for (const response of ["ACK", "NACK", null]) {
      let payload = "";
      const server = createServer({ allowHalfOpen: true }, (client) => {
        client.on("data", (bytes) => { payload += bytes.toString(); });
        client.on("end", () => { if (response) client.end(response); });
        client.on("error", () => {});
        if (!response) setTimeout(() => client.destroy(), 2_150);
      });
      await new Promise<void>((ready) => server.listen(path, ready));
      try {
        const result = await run();
        if (response === "ACK") {
          expect(result.code).toBe(0);
          expect(result.error).toBe("");
          expect(payload).toBe(["START", home, "browser", url].join("\0"));
          writeHyprctl("[]");
          expect((await run()).error).toContain("no Brave window");
          writeHyprctl('[{"class":"brave-browser","address":"0x1"}]');
        } else {
          expect(result.code).not.toBe(0);
          expect(result.error).toMatch(/acknowledge|timed out/);
        }
      } finally {
        await new Promise<void>((close) => server.close(() => close()));
        rmSync(path, { force: true });
      }
    }
    expect(existsSync(marker)).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
}, 4_000);

test.skipIf(process.platform !== "linux")("applies both cuts and reverses configuration and selector without deleting new data", async () => {
  const home = mkdtempSync(join(tmpdir(), "asis-cutover-"));
  const runDir = join(home, ".local", "state", "asis", "wave3", "fixture");
  const bin = join(home, ".local", "bin");
  const legacy = join(home, ".plannotator");
  const target = join(home, ".local", "share", "asis");
  const antigravity = join(home, ".t3", "mcp_config.json");
  const hooks = join(home, ".codex", "hooks.json");
  const config = join(home, ".codex", "config.toml");
  const browser = join(bin, "brave-single-tab");
  const asis = join(bin, "asis");
  const candidate = join(home, "candidate");
  const before = new Map<string, string>([
    [hooks, JSON.stringify({ hooks: { PreToolUse: [], Stop: [{ hooks: [
      { type: "command", command: join(bin, "plannotator"), timeout: 321 }, { type: "command", command: "other" },
    ] }] } })],
    [config, `# preserve formatting\r\n[mcp_servers.plannotator-inbox]\r\ncommand = "plannotator" # only this value\r\nargs = ["inbox", "mcp"]\r\n[other]\r\ncommand="untouched"\r\n[hooks.state."${hooks}:stop:0:0"]\r\ntrusted_hash = "sha256:deadbeef"\r\n`],
    [antigravity, JSON.stringify({ mcpServers: { "plannotator-inbox": { command: "plannotator", args: ["inbox", "mcp"] }, other: { command: "untouched" } } })],
    [browser, "before helper"],
    [asis, "old binary with drift"],
    [join(legacy, "history", "sample.md"), "# Original\n"],
  ]);
  try {
    for (const [file, content] of before) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content, { mode: file === asis ? 0o755 : 0o600 });
    }
    writeFileSync(candidate, "new candidate", { mode: 0o755 });
    const module = JSON.stringify(join(import.meta.dir, "asis-cutover.ts"));
    const fixture = JSON.stringify({ runDir, antigravity, candidate, asis, hooks, config, legacy, target });
    const driver = [
      'import assert from "node:assert/strict";',
      'import { readFileSync, writeFileSync, existsSync } from "node:fs";',
      'import { join } from "node:path";',
      'import { createHash } from "node:crypto";',
      'import { cutover } from ' + module + ';',
      'const p = ' + fixture + ';',
      'const events = []; let running = null;',
      'const inbox = { status: async () => ({ state: "missing" }), start: async (_, root) => { running = root; events.push(["start", root]); }, stop: async (root) => { running = null; events.push(["stop", root]); } };',
      'const run = (...args) => cutover([...args, "--run-dir", p.runDir], inbox);',
      'const inspected = await run("inspect");',
      'assert.equal(inspected.codexStopHookReapprovalRequired, true);',
      'const prepare = ["apply", "--phase", "1", "--step", "prepare", "--candidate", p.candidate, "--antigravity-config", p.antigravity, "--include-claude"];',
      'await assert.rejects(run(...prepare), /binary drift/);',
      'const sha = createHash("sha256").update(readFileSync(p.asis)).digest("hex");',
      'await run(...prepare, "--expected-binary-sha", sha);',
      'for (const step of ["browser", "binary"]) await run("apply", "--phase", "1", "--step", step);',
      'const originalConfig = readFileSync(p.config, "utf8");',
      'writeFileSync(p.config, originalConfig + "# changed externally");',
      'const originalHooks = readFileSync(p.hooks, "utf8");',
      'await assert.rejects(run("apply", "--phase", "1", "--step", "hooks-and-mcp"), /changed since preparation/);',
      'assert.equal(readFileSync(p.hooks, "utf8"), originalHooks);',
      'writeFileSync(p.config, originalConfig);',
      'await run("apply", "--phase", "1", "--step", "hooks-and-mcp");',
      'assert.equal(readFileSync(p.config, "utf8"), originalConfig.replace(\'"plannotator" # only\', JSON.stringify(p.asis) + " # only"));',
      'const stop = JSON.parse(readFileSync(p.hooks, "utf8")).hooks.Stop[0].hooks;',
      'assert.deepEqual(stop.map((hook) => hook.timeout ?? hook.command), [321, "other"]);',
      'assert.ok(stop[0].command.startsWith(p.asis + " --browser "));',
      'await run("apply", "--phase", "1", "--step", "inbox-restart");',
      'for (const step of ["quiesce", "migrate", "selector", "resume"]) await run("apply", "--phase", "2", "--step", step);',
      'assert.equal(running, p.target);',
      'assert.equal(JSON.parse(readFileSync(join(p.runDir, "../active.json"), "utf8")).asisDataDir, p.target);',
      'writeFileSync(join(p.target, "new-plan.md"), "written after cutover");',
      'await run("rollback", "--phase", "2", "--all");',
      'assert.equal(running, p.legacy);',
      'assert.equal(existsSync(join(p.runDir, "../active.json")), false);',
      'assert.equal(readFileSync(p.target + ".wave3-hold.fixture/new-plan.md", "utf8"), "written after cutover");',
      'await run("rollback", "--phase", "1", "--all");',
      'assert.equal(running, null);',
      'assert.equal(events.length, 7);',
    ].join("\n");
    const result = Bun.spawnSync([process.execPath, "--no-env-file", "-e", driver], {
      env: { PATH: process.env.PATH!, HOME: home, TMPDIR: tmpdir() }, cwd: home,
    });
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
    expect(statSync(runDir).mode & 0o777).toBe(0o700);
    for (const [file, content] of before) expect(readFileSync(file, "utf8")).toBe(content);
    expect(existsSync(join(home, ".claude.json"))).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
