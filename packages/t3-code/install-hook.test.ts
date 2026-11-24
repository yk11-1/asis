import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { configureT3Hook, hasPlanHookOverlap } from "./install-hook";
import { parseT3HookCommand, quoteHookWord, t3HookCommand } from "@plannotator/shared/t3-hook-command";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-t3-hook-settings-"));
  roots.push(root);
  const profile = join(root, "Claude's profile");
  mkdirSync(profile);
  return { file: join(profile, "settings.json"), executable: join(root, "bin", "plannotator"), dataDir: join(root, "Review data's home") };
}

test("install updates only the T3 hook, preserving shared settings and mixed Bash hooks", () => {
  const { file, executable, dataDir } = fixture();
  const custom = { type: "command", command: "custom-check" };
  const original = { theme: "dark", permissions: { deny: ["Bash(rm *)"] }, hooks: {
    PermissionRequest: [{ matcher: "ExitPlanMode", hooks: [{ type: "command", command: "plannotator" }] }],
    PreToolUse: [{ matcher: "Bash", custom: true, hooks: [custom, { type: "command", command: "plannotator t3-hook" }] }],
  } };
  const before = JSON.stringify(original);
  writeFileSync(file, before, { mode: 0o640 });
  expect(configureT3Hook(file, executable, dataDir, true)).toBe(true);
  const settings = JSON.parse(readFileSync(file, "utf8"));
  expect(settings.permissions).toEqual(original.permissions);
  expect(settings.hooks.PermissionRequest).toEqual(original.hooks.PermissionRequest);
  expect(settings.hooks.PreToolUse[0]).toEqual({ matcher: "Bash", custom: true, hooks: [custom] });
  const command = settings.hooks.PreToolUse[1].hooks[0].command;
  expect(parseT3HookCommand(command)).toEqual({ executable });
  expect(statSync(file).mode & 0o777).toBe(0o640);
  expect(readFileSync(file + ".plannotator-t3.bak", "utf8")).toBe(before);
  expect(configureT3Hook(file, executable, dataDir, true)).toBe(false);
  expect(configureT3Hook(file, executable, dataDir, false)).toBe(true);
  expect(JSON.parse(readFileSync(file, "utf8")).hooks.PreToolUse).toEqual([{ matcher: "Bash", custom: true, hooks: [custom] }]);
  expect(configureT3Hook(file, executable, dataDir, false)).toBe(false);
});

test("reinstall replaces the SDK-only gate earlier builds wrote, so T3's own entrypoint reaches the binary", () => {
  // What regresses: a hook written before T3 named its entrypoint staying in
  // settings beside the new one (or never opening inside a T3 thread).
  const { file, executable, dataDir } = fixture();
  const old = `case "$CLAUDE_CODE_ENTRYPOINT" in sdk*) PLANNOTATOR_DATA_DIR=${quoteHookWord(dataDir)} ${quoteHookWord(executable)} t3-hook;; esac`;
  writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: old }] }] } }));
  expect(configureT3Hook(file, executable, dataDir, true)).toBe(true);
  const hooks = JSON.parse(readFileSync(file, "utf8")).hooks.PreToolUse;
  expect(hooks).toHaveLength(1);
  expect(hooks[0].hooks).toEqual([{ type: "command", command: t3HookCommand(executable, dataDir), timeout: 10 }]);
  writeFileSync(file, JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: old }] }] } }));
  expect(configureT3Hook(file, executable, dataDir, false)).toBe(true);
  expect(JSON.parse(readFileSync(file, "utf8")).hooks?.PreToolUse ?? []).toEqual([]);
});

test("remove without an installed hook writes nothing and malformed settings stay intact", () => {
  const { file, executable, dataDir } = fixture();
  expect(configureT3Hook(file, executable, dataDir, false)).toBe(false);
  expect(existsSync(file)).toBe(false);
  for (const before of ["{malformed", '{"hooks":{"PreToolUse":"custom"}}', '{"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":null}]}}']) {
    writeFileSync(file, before);
    expect(() => configureT3Hook(file, executable, dataDir, true)).toThrow();
    expect(readFileSync(file, "utf8")).toBe(before);
  }
});

test("an optional T3 hook never creates a false plan-hook overlap, including compact mixed JSON", () => {
  const { file, executable, dataDir } = fixture();
  configureT3Hook(file, executable, dataDir, true);
  expect(hasPlanHookOverlap(file)).toBe(false);
  const settings = JSON.parse(readFileSync(file, "utf8"));
  settings.hooks.PermissionRequest = [{ matcher: "ExitPlanMode", hooks: [{ type: "command", command: "plannotator" }] }];
  writeFileSync(file, JSON.stringify(settings));
  expect(hasPlanHookOverlap(file)).toBe(true);
});

test("hook command quoting executes safely with spaces and apostrophes and pins its data directory", () => {
  const { executable, dataDir } = fixture();
  mkdirSync(join(executable, ".."), { recursive: true });
  writeFileSync(executable, '#!/bin/sh\nprintf "%s\\n%s\\n" "$PLANNOTATOR_DATA_DIR" "$1"\n', { mode: 0o755 });
  const run = (entrypoint?: string) => Bun.spawnSync(["/bin/sh", "-c", t3HookCommand(executable, dataDir)],
    { env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME!, ...(entrypoint === undefined ? {} : { CLAUDE_CODE_ENTRYPOINT: entrypoint }) }, stdout: "pipe", stderr: "pipe" });
  // T3 Code names itself `t3-code`; other Agent SDK apps report `sdk-…`.
  for (const entrypoint of ["sdk-ts", "sdk-py", "t3-code"]) {
    const result = run(entrypoint);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe(dataDir + "\nt3-hook\n");
  }
  // Every other Claude session: the shell answers, the binary never starts.
  for (const entrypoint of ["cli", "claude-desktop", "", undefined]) {
    const result = run(entrypoint);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe("");
  }
  expect(parseT3HookCommand(t3HookCommand(executable, dataDir) + " && echo unrelated")).toBeUndefined();
  expect(parseT3HookCommand("/other/custom-command t3-hook")).toBeUndefined();
  expect(parseT3HookCommand('case "$CLAUDE_CODE_ENTRYPOINT" in sdk*) /other/custom-command t3-hook;; esac')).toBeUndefined();
  // The SDK-only gate earlier builds wrote is still found, so reinstall and uninstall replace it.
  expect(parseT3HookCommand('case "$CLAUDE_CODE_ENTRYPOINT" in sdk*) PLANNOTATOR_DATA_DIR=\'/d\' \'/bin/plannotator\' t3-hook;; esac')).toEqual({ executable: "/bin/plannotator" });
  // The ungated form earlier builds wrote is still recognized, so reinstall and uninstall replace it.
  expect(parseT3HookCommand(`PLANNOTATOR_DATA_DIR='/data' '${executable}' t3-hook`)).toEqual({ executable });
});

// Five starts of the compiled binary, about 1.3 s each on a loaded CI runner:
// past bun's 5 s default (it timed out at 6.4 s in CI), so the limit is explicit.
test.skipIf(!process.env.T3_TEST_EXECUTABLE)("the compiled installer helper registers an executable hook and removes only its registration", () => {
  const { file, executable, dataDir } = fixture();
  mkdirSync(join(executable, ".."), { recursive: true });
  symlinkSync(resolve(process.env.T3_TEST_EXECUTABLE!), executable);
  const env = { HOME: join(file, ".."), PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", PLANNOTATOR_DATA_DIR: dataDir, PATH: "/usr/bin:/bin" };
  const installed = Bun.spawnSync([executable, "t3-hook", "install", "--settings", file, "--executable", executable], { env, stdout: "pipe", stderr: "pipe" });
  expect(installed.exitCode).toBe(0);
  const command = JSON.parse(readFileSync(file, "utf8")).hooks.PreToolUse[0].hooks[0].command;
  const hook = (entrypoint: string) => Bun.spawnSync(["/bin/sh", "-c", command], {
    env: { ...env, CLAUDE_CODE_ENTRYPOINT: entrypoint },
    stdin: Buffer.from(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "toolu_fixture", session_id: "fixture", cwd: join(file, ".."), tool_input: { command: "plannotator annotate notes.md --gate" } })),
    stdout: "pipe", stderr: "pipe",
  });
  for (const entrypoint of ["sdk-ts", "t3-code"]) {
    const hooked = hook(entrypoint);
    expect(hooked.exitCode).toBe(0);
    expect(JSON.parse(hooked.stdout.toString())).toEqual({});
  }
  const interactive = hook("cli");
  expect(interactive.exitCode).toBe(0);
  expect(interactive.stdout.toString()).toBe("");
  // The binary's own gate, for a hook registered without the shell's: `{}` before any startup work.
  // Unparseable input that gets past the binary's entrypoint checks is logged to t3-code/hook.log,
  // so the log shows whether `t3-code` got through them.
  const hookLog = join(dataDir, "t3-code", "hook.log");
  mkdirSync(join(dataDir, "t3-code"), { recursive: true });
  const direct = (entrypoint: string) => Bun.spawnSync([executable, "t3-hook"], { env: { ...env, CLAUDE_CODE_ENTRYPOINT: entrypoint }, stdin: Buffer.from("not json"), stdout: "pipe", stderr: "pipe" });
  const gated = direct("cli");
  expect(gated.exitCode).toBe(0);
  expect(JSON.parse(gated.stdout.toString())).toEqual({});
  expect(gated.stderr.toString()).toBe("");
  expect(existsSync(hookLog)).toBe(false);
  // T3's own entrypoint passes the binary's gate.
  const t3 = direct("t3-code");
  expect(t3.exitCode).toBe(0);
  expect(JSON.parse(t3.stdout.toString())).toEqual({});
  expect(existsSync(hookLog)).toBe(true);
  const removed = Bun.spawnSync([executable, "t3-hook", "remove", "--settings", file], { env, stdout: "pipe", stderr: "pipe" });
  expect(removed.exitCode).toBe(0);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({});
}, 30_000);

test("isolates asis and plannotator T3 hooks and backups (.asis-t3.bak vs .plannotator-t3.bak)", () => {
  const { file, dataDir } = fixture();
  const root = dirname(dirname(file));
  const plannotatorExec = join(root, "bin", "plannotator");
  const asisExec = join(root, "bin", "asis");
  const asisWinExec = join(root, "bin", "asis.exe");
  const plannotatorData = join(root, "plannotator-data");
  const asisData = join(root, "asis-data");

  const initial = JSON.stringify({ theme: "dark" }) + "\n";
  writeFileSync(file, initial, { mode: 0o640 });

  // Install plannotator T3 hook first -> creates .plannotator-t3.bak
  expect(configureT3Hook(file, plannotatorExec, plannotatorData, true)).toBe(true);
  expect(readFileSync(file + ".plannotator-t3.bak", "utf8")).toBe(initial);
  expect(existsSync(file + ".asis-t3.bak")).toBe(false);

  // Install asis T3 hook -> creates .asis-t3.bak and keeps plannotator's hook + backup intact
  const beforeAsis = readFileSync(file, "utf8");
  expect(configureT3Hook(file, asisExec, asisData, true)).toBe(true);
  expect(readFileSync(file + ".asis-t3.bak", "utf8")).toBe(beforeAsis);
  expect(readFileSync(file + ".plannotator-t3.bak", "utf8")).toBe(initial);

  const afterBoth = JSON.parse(readFileSync(file, "utf8"));
  expect(afterBoth.hooks.PreToolUse).toHaveLength(2);
  expect(parseT3HookCommand(afterBoth.hooks.PreToolUse[0].hooks[0].command)).toEqual({ executable: resolve(plannotatorExec) });
  expect(parseT3HookCommand(afterBoth.hooks.PreToolUse[1].hooks[0].command)).toEqual({ executable: resolve(asisExec) });

  // Remove asis T3 hook -> plannotator hook and .plannotator-t3.bak survive untouched
  expect(configureT3Hook(file, asisExec, asisData, false)).toBe(true);
  const afterAsisRemove = JSON.parse(readFileSync(file, "utf8"));
  expect(afterAsisRemove.hooks.PreToolUse).toHaveLength(1);
  expect(parseT3HookCommand(afterAsisRemove.hooks.PreToolUse[0].hooks[0].command)).toEqual({ executable: resolve(plannotatorExec) });
  expect(readFileSync(file + ".plannotator-t3.bak", "utf8")).toBe(initial);

  // Re-install with asis.exe also uses .asis-t3.bak and preserves plannotator
  rmSync(file + ".asis-t3.bak", { force: true });
  expect(configureT3Hook(file, asisWinExec, asisData, true)).toBe(true);
  expect(existsSync(file + ".asis-t3.bak")).toBe(true);

  // Remove plannotator T3 hook -> asis.exe hook survives
  expect(configureT3Hook(file, plannotatorExec, plannotatorData, false)).toBe(true);
  const afterPlannotatorRemove = JSON.parse(readFileSync(file, "utf8"));
  expect(afterPlannotatorRemove.hooks.PreToolUse).toHaveLength(1);
  expect(parseT3HookCommand(afterPlannotatorRemove.hooks.PreToolUse[0].hooks[0].command)).toEqual({ executable: resolve(asisWinExec) });

  // Product-scoped overlap check ignores parent folder names like asis-dev
  afterPlannotatorRemove.hooks.PermissionRequest = [
    { matcher: "ExitPlanMode", hooks: [{ type: "command", command: "/tmp/asis-dev/bin/plannotator" }] },
  ];
  writeFileSync(file, JSON.stringify(afterPlannotatorRemove));
  expect(hasPlanHookOverlap(file, "plannotator")).toBe(true);
  expect(hasPlanHookOverlap(file, "asis")).toBe(false);
  expect(hasPlanHookOverlap(file)).toBe(true);

  // Custom non-standard executable name defaults consistently to Asis backup + ASIS_DATA_DIR
  const customExec = join(root, "bin", "custom-helper");
  expect(configureT3Hook(file, customExec, asisData, true)).toBe(true);
  expect(existsSync(file + ".asis-t3.bak")).toBe(true);
  const customHooks = JSON.parse(readFileSync(file, "utf8")).hooks.PreToolUse;
  expect(customHooks[customHooks.length - 1].hooks[0].command).toContain("ASIS_DATA_DIR=");
  expect(dataDir).toBeTruthy();
});
