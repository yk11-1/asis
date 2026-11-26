import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { quoteHookWord, t3HookCommand } from "@plannotator/shared/t3-hook-command";
import {
  buildEntryFromDisk,
  executeWithJournal,
  getJournalPath,
  getManifestPath,
  readManifest,
  resolveAsisOwnershipDir,
  type OwnershipJournalRecord,
  type OwnershipKind,
} from "./install-ownership";
import {
  isManagedHook,
  remainingHookReferences,
} from "./uninstall-hooks";
import {
  formatPurgeWarning,
  runPlannotatorUninstall,
  type UninstallEnvironment,
  WINDOWS_PATH_RESTORE_SCRIPT,
  WINDOWS_PATH_SCRIPT,
  WINDOWS_SELF_DELETE_SCRIPT,
} from "./uninstall";

type CommandCall = {
  command: string;
  args: readonly string[];
  env?: Readonly<Record<string, string>>;
};

type Fixture = {
  root: string;
  homeDir: string;
  dataDir: string;
  commandCalls: CommandCall[];
  scheduledDeletes: Array<{ target: string; parent: string | null }>;
  environment: UninstallEnvironment;
};

const temporaryRoots: string[] = [];
let supportsCaseVariantPaths = false;

function detectCaseVariantPathSupport(): boolean {
  const root = mkdtempSync(join(tmpdir(), "plannotator-case-probe-"));
  try {
    const exact = join(root, "case-probe");
    const variant = join(root, "CASE-PROBE");
    mkdirSync(exact);
    const exactStat = statSync(exact, { bigint: true });
    const variantStat = statSync(variant, { bigint: true });
    return exactStat.dev === variantStat.dev && exactStat.ino === variantStat.ino;
  } catch {
    return false;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

beforeAll(() => {
  supportsCaseVariantPaths = detectCaseVariantPathSupport();
});

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("Windows self-delete worker", () => {
  test("keeps PowerShell statements on separate lines", () => {
    expect(WINDOWS_SELF_DELETE_SCRIPT).toContain(
      "$target=$env:PLANNOTATOR_UNINSTALL_TARGET\nfor",
    );
    expect(WINDOWS_SELF_DELETE_SCRIPT).toContain("}\n$parent=");
    expect(WINDOWS_SELF_DELETE_SCRIPT).toContain("if($parent){Remove-Item");
  });
});

describe("Windows PATH scripts", () => {
  const scripts = {
    remove: WINDOWS_PATH_SCRIPT,
    restore: WINDOWS_PATH_RESTORE_SCRIPT,
  } as const;

  test("edit the registry directly and never call the blocking .NET setter", () => {
    // SetEnvironmentVariable('Path', ..., 'User') broadcasts WM_SETTINGCHANGE
    // synchronously to every window and can stall past the 15 s command
    // timeout on a machine with a hung GUI process (the CI smoke flake).
    for (const script of Object.values(scripts)) {
      expect(script).not.toContain("SetEnvironmentVariable");
      expect(script).toContain("Microsoft.Win32.Registry");
      // The broadcast that replaces it must be bounded (SMTO_ABORTIFHUNG) and
      // must not be able to reach the exit code.
      expect(script).toContain("SendMessageTimeout");
      expect(script).toMatch(/'Environment',0x2,\d+,\[ref\]\$r\)\}catch\{\}; exit 0$/);
    }
    // The value is read unexpanded and written back with its own kind so
    // %VARS% in unrelated entries survive.
    expect(scripts.remove).toContain("DoNotExpandEnvironmentNames");
    expect(scripts.remove).toContain("$k.SetValue('Path',$n,$kind)");
    // The completed-write echo must come after the write and before the
    // broadcast in BOTH scripts: it is what lets the caller trust a write
    // whose process was killed or faulted while broadcasting.
    const echoes = {
      remove: "Write-Output (ConvertTo-Json",
      restore: "Write-Output 'PLANNOTATOR_PATH_RESTORED'",
    } as const;
    for (const [name, script] of Object.entries(scripts) as Array<
      [keyof typeof scripts, string]
    >) {
      const writeIndex = script.indexOf("$k.SetValue(");
      const echoIndex = script.indexOf(echoes[name]);
      const broadcastIndex = script.indexOf("SendMessageTimeout(");
      expect(`${name}: ${writeIndex}`).not.toBe(`${name}: -1`);
      expect(echoIndex).toBeGreaterThan(writeIndex);
      expect(broadcastIndex).toBeGreaterThan(echoIndex);
    }
  });

  test("stay single-quoted so they survive -Command argv quoting", () => {
    // Both scripts travel as one argv element to powershell.exe; a literal
    // double quote would be re-escaped by the spawn layer and break parsing.
    for (const script of Object.values(scripts)) {
      expect(script).not.toContain('"');
    }
  });

  const powershell =
    Bun.which("pwsh") ||
    Bun.which("pwsh.exe") ||
    Bun.which("powershell.exe") ||
    process.env.PLANNOTATOR_TEST_POWERSHELL ||
    null;

  test.skipIf(!powershell)(
    "parse cleanly in a real PowerShell (no registry access)",
    async () => {
      // Parser.ParseInput only parses; nothing is executed, so this touches
      // neither the registry nor the environment. Runs on Windows CI and on
      // any dev box with pwsh.
      //
      // One PowerShell parses both scripts: its start is the slow part (on a
      // loaded Linux runner 0.5 to 2 s each; two starts in a row went past
      // Bun's 5 s default and failed the lane). Each script's errors are
      // printed under its name, so a failure still says which one broke.
      const proc = Bun.spawn(
        [
          powershell!,
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          // A missing variable would parse as an empty script with no errors: that fails too.
          "$bad=0; foreach($name in 'remove','restore'){ $s=[Environment]::GetEnvironmentVariable('PLANNOTATOR_TEST_SCRIPT_' + $name); if([string]::IsNullOrEmpty($s)){ Write-Output ($name + ': no script'); $bad=1; continue }; $errors=$null; [void][System.Management.Automation.Language.Parser]::ParseInput($s,[ref]$null,[ref]$errors); foreach($e in $errors){ Write-Output ($name + ': ' + $e.Message); $bad=1 } }; exit $bad",
        ],
        {
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
          env: {
            ...process.env,
            PLANNOTATOR_TEST_SCRIPT_remove: scripts.remove,
            PLANNOTATOR_TEST_SCRIPT_restore: scripts.restore,
          },
        },
      );
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      // stdout names each parse error; stderr says why PowerShell itself failed, if it did.
      expect({ errors: stdout.trim(), exitCode, stderr: exitCode === 0 ? "" : stderr.trim() }).toEqual({
        errors: "",
        exitCode: 0,
        stderr: "",
      });
    },
    // The two starts this replaced took 0.6 to 3.9 s together on green Test
    // lanes (12 runs, 2 Nov 2026), and past 5 s on the failed ones: PowerShell's
    // start is slow on a busy runner, so this leaves it room.
    15_000,
  );
});

function createFixture(
  overrides: Partial<UninstallEnvironment> = {},
): Fixture {
  const root = mkdtempSync(join(tmpdir(), "asis-uninstall-test-"));
  temporaryRoots.push(root);
  const homeDir = join(root, "home");
  const dataDir = join(homeDir, ".asis");
  mkdirSync(dataDir, { recursive: true });

  const commandCalls: CommandCall[] = [];
  const scheduledDeletes: Array<{ target: string; parent: string | null }> = [];
  const environment: UninstallEnvironment = {
    platform: "linux",
    homeDir,
    tempDir: tmpdir(),
    dataDir,
    execPath: join(root, "running-asis"),
    env: {},
    which: () => null,
    runCommand: async (command, args, env) => {
      commandCalls.push({ command, args, env });
      return {
        exitCode: 0,
        timedOut: false,
        stdout: JSON.stringify("C:\\Tools;C:\\Users\\fixture\\AppData\\Local\\asis;C:\\Windows;;"),
      };
    },
    scheduleWindowsSelfDelete: async (target, parent) => {
      scheduledDeletes.push({ target, parent });
      return true;
    },
    ...overrides,
  };

  return {
    root,
    homeDir,
    dataDir,
    commandCalls,
    scheduledDeletes,
    environment,
  };
}

function getOwnershipDir(fixture: Fixture, overrides?: Partial<UninstallEnvironment>): string {
  const env = overrides ? { ...fixture.environment, ...overrides } : fixture.environment;
  return resolveAsisOwnershipDir({
    platform: env.platform,
    homeDir: env.homeDir,
    env: env.env,
  });
}

function recordAsisEntry(
  fixture: Fixture,
  targetPath: string,
  kind: OwnershipKind,
  key: string,
  options: {
    origin?: "created" | "shared";
    command?: string;
    matcher?: string;
    overrides?: Partial<UninstallEnvironment>;
  } = {},
): void {
  const ownershipDir = getOwnershipDir(fixture, options.overrides);
  executeWithJournal(
    ownershipDir,
    {
      op: "install",
      entryKey: key,
      kind,
      origin: options.origin ?? "created",
      targetPath,
      command: options.command,
      matcher: options.matcher,
      computePlannedEntry: (pre, now) =>
        buildEntryFromDisk({
          key,
          kind,
          path: targetPath,
          origin: options.origin ?? "created",
          command: options.command,
          matcher: options.matcher,
          previousState: pre,
          now,
        }),
    },
    () => {},
  );
}

function writeOwnedBinary(
  fixture: Fixture,
  binaryPath: string,
  content = "#!/bin/sh\necho asis\n",
  overrides?: Partial<UninstallEnvironment>,
): void {
  writeText(binaryPath, content);
  recordAsisEntry(fixture, binaryPath, "binary", `binary:${binaryPath}`, { overrides });
}

function writeOwnedSkill(
  fixture: Fixture,
  skillDir: string,
  skillContent = "# Asis Skill\n",
  overrides?: Partial<UninstallEnvironment>,
): void {
  writeText(join(skillDir, "SKILL.md"), skillContent);
  recordAsisEntry(fixture, skillDir, "skill", `skill:${skillDir}`, { overrides });
}

function writeOwnedFile(
  fixture: Fixture,
  filePath: string,
  kind: OwnershipKind,
  key: string,
  content = "owned",
  overrides?: Partial<UninstallEnvironment>,
): void {
  writeText(filePath, content);
  recordAsisEntry(fixture, filePath, kind, key, { overrides });
}

function writeText(filePath: string, content = "owned"): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

function writeJson(filePath: string, value: unknown): void {
  writeText(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function readJson(filePath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>;
}

function snapshotTree(root: string): string[] {
  const snapshot: string[] = [];
  const visit = (path: string, relativePath: string): void => {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      snapshot.push(`link:${relativePath}:${readlinkSync(path)}`);
      return;
    }
    if (stat.isDirectory()) {
      snapshot.push(`dir:${relativePath}`);
      for (const entry of readdirSync(path).sort()) {
        visit(join(path, entry), join(relativePath, entry));
      }
      return;
    }
    snapshot.push(
      `file:${relativePath}:${readFileSync(path).toString("base64")}`,
    );
  };
  visit(root, ".");
  return snapshot;
}

/**
 * A stand-in for a T3 Code per-thread worker: registers itself the way the
 * real one does (`t3-code/<endpoint>/threads/<thread>/daemon.json`), answers
 * `/health` and exits on `/stop`.
 */
async function startFakeT3Worker(dataDir: string) {
  const directory = join(dataDir, "t3-code", "e".repeat(64), "threads", "t".repeat(64));
  mkdirSync(directory, { recursive: true });
  const script = `
    const token = "x".repeat(40);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
      if (req.headers.get("authorization") !== "Bearer " + token) return new Response("no", { status: 403 });
      const path = new URL(req.url).pathname;
      if (path === "/health") return Response.json({ running: true, endpoint: "http://127.0.0.1:3773/mcp", thread: "thread-a", pid: process.pid });
      if (path === "/stop") { setTimeout(() => process.exit(0), 20); return Response.json({ stopped: true }); }
      return new Response("no", { status: 404 });
    } });
    await Bun.write(${JSON.stringify(join(directory, "daemon.json"))}, JSON.stringify({ endpoint: "http://127.0.0.1:3773/mcp", thread: "thread-a", pid: process.pid, port: server.port, token }));
  `;
  const child = Bun.spawn([process.execPath, "-e", script], { stdout: "ignore", stderr: "ignore" });
  const deadline = Date.now() + 10_000;
  while (!existsSync(join(directory, "daemon.json")) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  return child;
}

describe("a leftover usage-counts/ folder (the removed usage counts)", () => {
  function seed(dataDir: string): string {
    const dir = join(dataDir, "usage-counts");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "counts.json"), JSON.stringify({ v: 1, days: { "2026-10-23": { decisionMode: { rev: 1, events: { opened: 2 } } } } }));
    writeFileSync(join(dir, "facts.json"), JSON.stringify({ v: 1, features: { decisionMode: { used: true } } }));
    return dir;
  }

  test("a plain uninstall removes it and leaves config.json as it was", async () => {
    const fixture = createFixture();
    const dir = seed(fixture.dataDir);
    writeFileSync(join(fixture.dataDir, "config.json"), JSON.stringify({ usageCounts: false }));
    const planned = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    expect(planned.planned.filter((line) => line === dir)).toHaveLength(1);
    expect(existsSync(dir)).toBe(true);
    await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(existsSync(dir)).toBe(false);
    expect(JSON.parse(readFileSync(join(fixture.dataDir, "config.json"), "utf-8")).usageCounts).toBe(false);
  });

  test("the numbers Decision data keeps from deleted threads go with a purge, and stay through a plain uninstall", async () => {
    const fixture = createFixture();
    const lines = join(fixture.dataDir, "inbox", "decision-lines.jsonl");
    writeText(lines);
    await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(existsSync(lines)).toBe(true);
    await runPlannotatorUninstall({ purge: true, dryRun: false }, fixture.environment);
    expect(existsSync(lines)).toBe(false);
  });

  test("purge removes it, listed once in a dry run", async () => {
    const fixture = createFixture();
    const dir = seed(fixture.dataDir);
    const planned = await runPlannotatorUninstall({ purge: true, dryRun: true }, fixture.environment);
    expect(planned.planned.filter((line) => line === dir)).toHaveLength(1);
    await runPlannotatorUninstall({ purge: true, dryRun: false }, fixture.environment);
    expect(existsSync(dir)).toBe(false);
  });
});

describe("the optional T3 Code connection", () => {
  test("uninstall stops its running workers, and purge removes t3-code/", async () => {
    const fixture = createFixture();
    const child = await startFakeT3Worker(fixture.dataDir);
    try {
      const planned = await runPlannotatorUninstall({ purge: true, dryRun: true }, fixture.environment);
      expect(planned.planned.some((line) => line.includes(`Stop the T3 Code companion for thread thread-a (pid ${child.pid})`))).toBe(true);
      expect(child.exitCode).toBeNull();
      const result = await runPlannotatorUninstall({ purge: true, dryRun: false }, fixture.environment);
      expect(result.removed.some((line) => line.includes(`Stopped the T3 Code companion for thread thread-a (pid ${child.pid})`))).toBe(true);
      expect(await child.exited).toBe(0);
      expect(existsSync(join(fixture.dataDir, "t3-code"))).toBe(false);
    } finally {
      child.kill(); // inbox-guard: own child
    }
  });

  test("without a T3 connection, uninstall reports nothing about it", async () => {
    const fixture = createFixture();
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect([...result.removed, ...result.planned, ...result.warnings, ...result.errors].some((line) => line.includes("T3"))).toBe(false);
  });
});

describe("routines' start at login", () => {
  test("a plain uninstall removes the macOS login item (the file only) and the Linux unit (disabling it)", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const fixture = createFixture({ platform });
      const path = platform === "darwin" ? join(fixture.homeDir, "Library", "LaunchAgents", "ai.plannotator.inbox.plist") : join(fixture.homeDir, ".config", "systemd", "user", "plannotator-inbox.service");
      writeText(path);
      const planned = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
      expect(planned.planned).toContain(`Remove the Inbox's start at login (${path})`);
      expect(existsSync(path)).toBe(true);
      const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
      expect(result.removed).toContain(`Removed the Inbox's start at login (${path})`);
      expect(existsSync(path)).toBe(false);
      expect(fixture.commandCalls.some((call) => call.command === "launchctl")).toBe(false);
      if (platform === "linux") expect(fixture.commandCalls.find((call) => call.command === "systemctl")?.args.at(-1)).toBe("plannotator-inbox.service");
    }
  });

  test("with none, uninstall says nothing of it", async () => {
    const fixture = createFixture({ platform: "darwin" });
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect([...result.removed, ...result.planned].some((line) => line.includes("start at login"))).toBe(false);
  });
});

describe("default uninstall", () => {
  test("removes the optional T3 hook only for the installed binary, preserving other Bash and Plannotator hooks", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const upstreamBinary = join(fixture.homeDir, ".local", "bin", "plannotator");
    writeOwnedBinary(fixture, binary);
    writeText(upstreamBinary, "#!/bin/sh\necho plannotator\n");
    const settings = join(fixture.homeDir, ".claude", "settings.json");
    const customHooks = [
      { type: "command", command: "my-custom-hook" },
      { type: "command", command: t3HookCommand("/custom/asis", fixture.dataDir) },
      { type: "command", command: t3HookCommand(upstreamBinary, join(fixture.homeDir, ".plannotator")) },
    ];
    writeJson(settings, {
      theme: "dark",
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [
        { type: "command", command: t3HookCommand(binary, fixture.dataDir), timeout: 10 },
        { type: "command", command: `case "$CLAUDE_CODE_ENTRYPOINT" in sdk*) ASIS_DATA_DIR=${quoteHookWord(fixture.dataDir)} ${quoteHookWord(binary)} t3-hook;; esac`, timeout: 10 },
        ...customHooks,
      ] }] },
    });
    const backup = `${settings}.asis-t3.bak`;
    const upstreamBackup = `${settings}.plannotator-t3.bak`;
    writeOwnedFile(fixture, backup, "backup", `backup:${backup}`);
    writeText(upstreamBackup, "upstream-backup");

    const planned = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    expect(planned.planned).toContain(backup);
    expect(planned.planned).not.toContain(upstreamBackup);
    expect(existsSync(backup)).toBe(true);

    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.ok).toBe(true);
    expect(readJson(settings)).toEqual({
      theme: "dark", hooks: { PreToolUse: [{ matcher: "Bash", hooks: customHooks }] },
    });
    expect(existsSync(backup)).toBe(false);
    expect(existsSync(upstreamBackup)).toBe(true);
    expect(existsSync(upstreamBinary)).toBe(true);
    expect(result.removed).toContain(backup);
  });

  test("removes recognized installer components and preserves local data and upstream plannotator", async () => {
    const fixture = createFixture();
    const { homeDir, dataDir } = fixture;
    const alternateConfig = join(fixture.root, "xdg-config");
    fixture.environment = {
      ...fixture.environment,
      env: { XDG_CONFIG_HOME: alternateConfig },
    };

    const binary = join(homeDir, ".local", "bin", "asis");
    const upstreamBinary = join(homeDir, ".local", "bin", "plannotator");
    writeOwnedBinary(fixture, binary);
    writeText(upstreamBinary, "upstream-plannotator");
    writeText(join(dataDir, "plans", "approved.md"), "# plan");
    writeJson(join(dataDir, "config.json"), { theme: "dark" });
    writeText(join(dataDir, "vendor", "sem", "v0.7.0", "sem"));
    writeText(
      join(dataDir, "vendor", "agent-terminal", "webtui-0.0.9", "server.js"),
    );
    writeText(
      join(dataDir, "vendor", "call-flow", "calldiff-0.6.0", "package.json"),
    );
    writeText(join(dataDir, "vendor", "other-tool", "keep.txt"));
    const ownershipDir = getOwnershipDir(fixture);
    writeText(join(ownershipDir, "install-prefs"), "full\n");
    writeText(join(ownershipDir, "migrations", "legacy"));

    for (const skill of [
      "asis-review",
      "asis-annotate",
      "asis-last",
      "asis-inbox",
      "asis",
    ]) {
      writeOwnedSkill(fixture, join(homeDir, ".claude", "skills", skill));
      writeOwnedSkill(fixture, join(homeDir, ".agents", "skills", skill));
    }
    // Upstream Plannotator skills and caches must survive Asis uninstall.
    const upstreamClaudeSkill = join(homeDir, ".claude", "skills", "plannotator-review", "SKILL.md");
    const upstreamAgentsSkill = join(homeDir, ".agents", "skills", "plannotator", "SKILL.md");
    writeText(upstreamClaudeSkill, "upstream");
    writeText(upstreamAgentsSkill, "upstream");

    writeText(
      join(homeDir, ".agents", "skills", "asis-compound", "SKILL.md"),
      "user-managed extra skill",
    );
    writeOwnedSkill(fixture, join(homeDir, ".kiro", "skills", "asis-setup-goal"));
    writeOwnedFile(
      fixture,
      join(homeDir, ".kiro", "skills", "asis-inbox", "SKILL.md"),
      "hook-file",
      `skill-file:${join(homeDir, ".kiro", "skills", "asis-inbox", "SKILL.md")}`,
    );
    // Custom layout entry unrelated to Asis
    const customStaleLayoutEntry = join(
      homeDir,
      ".claude",
      "skills",
      "core",
      "my-custom-skill",
      "SKILL.md",
    );
    writeText(customStaleLayoutEntry, "custom");

    const vibeHooks = join(homeDir, ".vibe", "hooks.toml");
    writeText(
      vibeHooks,
      [
        '[[hooks]]',
        'name = "my-own-hook"',
        'type = "pre_tool"',
        'match = "write_file"',
        'command = "/usr/local/bin/notify"',
        "",
        "# >>> asis-managed-vibe-hooks (managed; do not edit) >>>",
        "[[hooks]]",
        'name = "asis-exit-plan-mode"',
        'type = "pre_tool"',
        'match = "exit_plan_mode"',
        `command = ${JSON.stringify(binary)}`,
        "timeout = 345600",
        'description = "Asis plan review (managed)"',
        "# <<< asis-managed-vibe-hooks <<<",
      ].join("\n"),
    );
    writeOwnedSkill(fixture, join(homeDir, ".vibe", "skills", "asis-review"));
    writeOwnedSkill(fixture, join(homeDir, ".vibe", "skills", "asis-inbox"));
    writeText(
      join(homeDir, ".vibe", "skills", "my-custom-skill", "SKILL.md"),
      "user's own",
    );

    const openCode2PluginCache = join(
      homeDir,
      ".cache",
      "opencode",
      "npm",
      "@plannotator",
      "opencode@latest",
      "1790000000000",
      "package.json",
    );
    writeText(openCode2PluginCache);

    const claudeSettings = join(homeDir, ".claude", "settings.json");
    writeJson(claudeSettings, {
      theme: "dark",
      hooks: {
        PermissionRequest: [
          {
            matcher: "ExitPlanMode",
            hooks: [
              { type: "command", command: binary, timeout: 345600 },
              { type: "command", command: "custom-review-hook" },
            ],
          },
        ],
        PreToolUse: [
          {
            matcher: "EnterPlanMode",
            hooks: [
              {
                type: "command",
                command: `${binary} improve-context`,
                timeout: 10,
              },
            ],
          },
        ],
      },
    });

    const codexHooks = join(homeDir, ".codex", "hooks.json");
    writeJson(codexHooks, {
      hooks: {
        Stop: [
          {
            hooks: [
              { type: "command", command: binary, timeout: 345600 },
              { type: "command", command: upstreamBinary, timeout: 345600 },
              { type: "command", command: "custom-stop-hook" },
            ],
          },
        ],
      },
    });
    const codexConfig = join(homeDir, ".codex", "config.toml");
    writeText(codexConfig, "[features]\nhooks = true\n\nmodel = \"custom\"\n");

    const geminiSettings = join(homeDir, ".gemini", "settings.json");
    writeJson(geminiSettings, {
      theme: "custom",
      hooks: {
        BeforeTool: [
          {
            matcher: "exit_plan_mode",
            hooks: [
              { type: "command", command: "asis", timeout: 345600 },
              { type: "command", command: "plannotator", timeout: 345600 },
              { type: "command", command: "custom-gemini-hook" },
            ],
          },
        ],
      },
    });
    const geminiPolicy = join(homeDir, ".gemini", "policies", "asis.toml");
    const geminiReviewCmd = join(homeDir, ".gemini", "commands", "asis-review.toml");
    const geminiInboxCmd = join(homeDir, ".gemini", "commands", "asis-inbox.toml");
    const openCodeInboxCmd = join(alternateConfig, "opencode", "commands", "asis-inbox.md");
    const openCodeAnnotateCmd = join(alternateConfig, "opencode", "commands", "asis-annotate.md");
    writeOwnedFile(fixture, geminiPolicy, "hook-file", `hook-file:${geminiPolicy}`);
    writeOwnedFile(fixture, geminiReviewCmd, "hook-file", `command:${geminiReviewCmd}`);
    writeOwnedFile(fixture, geminiInboxCmd, "hook-file", `command:${geminiInboxCmd}`);
    writeOwnedFile(fixture, openCodeInboxCmd, "hook-file", `command:${openCodeInboxCmd}`);
    writeOwnedFile(fixture, openCodeAnnotateCmd, "hook-file", `command:${openCodeAnnotateCmd}`);

    const upstreamOpenCodeCmd = join(alternateConfig, "opencode", "commands", "plannotator-review.md");
    writeText(upstreamOpenCodeCmd, "upstream command");

    // A user command of that name in Claude without an ownership entry is preserved.
    const ownInboxCommand = join(homeDir, ".claude", "commands", "asis-inbox.md");
    writeText(ownInboxCommand, "my own command");

    const conventionalOpenCode = join(
      homeDir,
      ".config",
      "opencode",
      "opencode.json",
    );
    writeJson(conventionalOpenCode, {
      plugin: ["@plannotator/opencode@latest", "keep-plugin"],
      theme: "keep",
    });

    const customKiroAgent = join(
      homeDir,
      ".kiro",
      "agents",
      "asis.json",
    );
    writeJson(customKiroAgent, {
      name: "asis",
      description: "my custom agent",
      prompt: "custom",
    });

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      fixture.environment,
    );

    expect(result.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
    expect(existsSync(upstreamBinary)).toBe(true);
    expect(existsSync(upstreamClaudeSkill)).toBe(true);
    expect(existsSync(upstreamAgentsSkill)).toBe(true);
    expect(existsSync(upstreamOpenCodeCmd)).toBe(true);
    expect(existsSync(openCode2PluginCache)).toBe(true);
    expect(existsSync(join(homeDir, ".claude", "skills", "asis-review"))).toBe(false);
    expect(existsSync(join(homeDir, ".claude", "skills", "asis"))).toBe(false);
    expect(existsSync(join(homeDir, ".agents", "skills", "asis"))).toBe(false);
    // Unrecorded extra stays untouched
    expect(existsSync(join(homeDir, ".agents", "skills", "asis-compound"))).toBe(true);
    expect(existsSync(join(homeDir, ".kiro", "skills", "asis-setup-goal"))).toBe(false);
    expect(existsSync(join(homeDir, ".vibe", "skills", "asis-review"))).toBe(false);
    expect(existsSync(join(homeDir, ".vibe", "skills", "my-custom-skill"))).toBe(true);
    for (const installed of [
      join(homeDir, ".claude", "skills", "asis-inbox"),
      join(homeDir, ".agents", "skills", "asis-inbox"),
      join(homeDir, ".vibe", "skills", "asis-inbox"),
      geminiInboxCmd,
      openCodeInboxCmd,
      openCodeAnnotateCmd,
      geminiPolicy,
      geminiReviewCmd,
    ]) {
      expect(existsSync(installed)).toBe(false);
    }
    expect(readFileSync(ownInboxCommand, "utf8")).toBe("my own command");
    const vibeHooksAfter = readFileSync(vibeHooks, "utf8");
    expect(vibeHooksAfter).toContain("my-own-hook");
    expect(vibeHooksAfter).not.toContain("asis-managed-vibe-hooks");
    expect(vibeHooksAfter).not.toContain("exit_plan_mode");
    expect(existsSync(customStaleLayoutEntry)).toBe(true);

    expect(existsSync(join(dataDir, "plans", "approved.md"))).toBe(true);
    expect(readJson(join(dataDir, "config.json"))).toEqual({ theme: "dark" });
    expect(existsSync(join(dataDir, "vendor", "sem"))).toBe(false);
    expect(existsSync(join(dataDir, "vendor", "agent-terminal"))).toBe(false);
    expect(existsSync(join(dataDir, "vendor", "call-flow"))).toBe(false);
    expect(existsSync(join(dataDir, "vendor", "other-tool", "keep.txt"))).toBe(true);
    expect(existsSync(join(ownershipDir, "install-prefs"))).toBe(true);
    expect(existsSync(join(ownershipDir, "migrations"))).toBe(true);

    expect(readJson(claudeSettings)).toEqual({
      theme: "dark",
      hooks: {
        PermissionRequest: [
          {
            matcher: "ExitPlanMode",
            hooks: [{ type: "command", command: "custom-review-hook" }],
          },
        ],
      },
    });
    expect(readJson(codexHooks)).toEqual({
      hooks: {
        Stop: [
          {
            hooks: [
              { type: "command", command: upstreamBinary, timeout: 345600 },
              { type: "command", command: "custom-stop-hook" },
            ],
          },
        ],
      },
    });
    expect(readFileSync(codexConfig, "utf8")).toContain('model = "custom"');
    expect(readJson(geminiSettings)).toEqual({
      theme: "custom",
      hooks: {
        BeforeTool: [
          {
            matcher: "exit_plan_mode",
            hooks: [
              { type: "command", command: "plannotator", timeout: 345600 },
              { type: "command", command: "custom-gemini-hook" },
            ],
          },
        ],
      },
    });
    // Upstream OpenCode plugin config is preserved untouched.
    expect(readJson(conventionalOpenCode)).toEqual({
      plugin: ["@plannotator/opencode@latest", "keep-plugin"],
      theme: "keep",
    });
    expect(existsSync(customKiroAgent)).toBe(true);
    expect(result.preserved).toContain(
      `${customKiroAgent} (custom or unrecognized Kiro agent)`,
    );
    expect(fixture.commandCalls).toEqual([]);
  });

  test("removes the asis knowledge skill from every scope that installs it, and only those", async () => {
    const fixture = createFixture();
    const { homeDir } = fixture;
    const alternateConfig = join(fixture.root, "xdg-config");
    fixture.environment = {
      ...fixture.environment,
      env: { XDG_CONFIG_HOME: alternateConfig },
    };

    const installedScopes = [
      join(homeDir, ".claude", "skills", "asis"),
      join(homeDir, ".agents", "skills", "asis"),
      join(homeDir, ".kiro", "skills", "asis"),
      join(alternateConfig, "opencode", "skills", "asis"),
    ];
    for (const scope of installedScopes) {
      writeOwnedSkill(fixture, scope, "# Asis CLI Reference");
    }

    const userOwned = [
      join(homeDir, ".claude", "commands", "asis.md"),
      join(alternateConfig, "opencode", "commands", "asis.md"),
      join(homeDir, ".codex", "skills", "asis", "SKILL.md"),
      join(homeDir, ".agents", "skills", "plannotator", "SKILL.md"),
    ];
    for (const path of userOwned) {
      writeText(path, "the user's own file");
    }

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      fixture.environment,
    );

    expect(result.ok).toBe(true);
    for (const scope of installedScopes) {
      expect(existsSync(scope), `${scope} should have been removed`).toBe(false);
    }
    for (const path of userOwned) {
      expect(existsSync(path), `${path} must survive uninstall`).toBe(true);
      expect(readFileSync(path, "utf8")).toBe("the user's own file");
    }
  });

  test("dry-run reports work without mutating files or invoking hosts", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    writeOwnedBinary(fixture, binary);
    writeJson(join(fixture.homeDir, ".claude", "settings.json"), {
      enabledPlugins: { "plannotator@plannotator": true },
    });
    const vibeHooks = join(fixture.homeDir, ".vibe", "hooks.toml");
    writeText(
      vibeHooks,
      [
        "[[hooks]]",
        'name = "my-own-hook"',
        'type = "pre_tool"',
        'match = "write_file"',
        'command = "/usr/local/bin/notify"',
        "",
        "# >>> asis-managed-vibe-hooks (managed; do not edit) >>>",
        "[[hooks]]",
        'name = "asis-exit-plan-mode"',
        `command = ${JSON.stringify(binary)}`,
        "# <<< asis-managed-vibe-hooks <<<",
        "",
      ].join("\n"),
    );
    const before = snapshotTree(fixture.root);

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: true },
      {
        ...fixture.environment,
        which: () => "/fake/claude",
      },
    );

    expect(result.ok).toBe(true);
    expect(result.planned).toContain(binary);
    expect(result.planned.join("\n")).not.toContain("Claude Code plugin");
    expect(result.planned).toContain(
      `Asis Vibe plan-review hook in ${vibeHooks}`,
    );
    expect(existsSync(binary)).toBe(true);
    expect(fixture.commandCalls).toEqual([]);
    expect(snapshotTree(fixture.root)).toEqual(before);
  });

  test("strips the managed Vibe block, reports it, preserves Plannotator Vibe block, and keeps CRLF line endings", async () => {
    const fixture = createFixture();
    const vibeHooks = join(fixture.homeDir, ".vibe", "hooks.toml");
    writeText(
      vibeHooks,
      [
        "[[hooks]]",
        'name = "my-own-hook"',
        'command = "/usr/local/bin/notify"',
        "",
        "# >>> plannotator-managed-vibe-hooks (managed; do not edit) >>>",
        "[[hooks]]",
        'name = "plannotator-exit-plan-mode"',
        "# <<< plannotator-managed-vibe-hooks <<<",
        "",
        "# >>> asis-managed-vibe-hooks (managed; do not edit) >>>",
        "[[hooks]]",
        'name = "asis-exit-plan-mode"',
        "# <<< asis-managed-vibe-hooks <<<",
        "",
      ].join("\r\n"),
    );

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      fixture.environment,
    );

    expect(result.errors).toEqual([]);
    expect(result.removed).toContain(
      `Asis Vibe plan-review hook in ${vibeHooks}`,
    );
    const updated = readFileSync(vibeHooks, "utf8");
    expect(updated).toContain('name = "my-own-hook"');
    expect(updated).toContain('name = "plannotator-exit-plan-mode"');
    expect(updated).not.toContain("asis-managed-vibe-hooks");
    expect(updated).toContain("\r\n");
  });

  test("preserves upstream OpenCode JSONC config even when malformed", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    writeOwnedBinary(fixture, binary);
    const configPath = join(fixture.homeDir, ".config", "opencode", "opencode.jsonc");
    const contents = '{ "plugin": ["@plannotator/opencode", } untouched upstream';
    writeText(configPath, contents);

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      fixture.environment,
    );

    expect(result.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
    expect(readFileSync(configPath, "utf8")).toBe(contents);
  });

  test("removes @asis/opencode from JSONC while preserving comments, @plannotator/opencode, and unrelated plugins", async () => {
    const fixture = createFixture();
    const configPath = join(fixture.homeDir, ".config", "opencode", "opencode.jsonc");
    const contents = [
      "{",
      "  // custom JSONC",
      '  "plugin": [',
      '    "@plannotator/opencode",',
      '    "@asis/opencode", // managed',
      "    // keep this plugin because it configures the user's workflow",
      '    "keep-plugin",',
      '    ["@asis/opencode@0.25.1", { "enabled": true }],',
      "  ],",
      '  "theme": "keep",',
      "}",
      "",
    ].join("\n");
    writeText(configPath, contents);

    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);

    const updated = readFileSync(configPath, "utf8");
    expect(updated).toContain("// custom JSONC");
    expect(updated).toContain("// keep this plugin because it configures the user's workflow");
    expect(updated).toContain('"@plannotator/opencode"');
    expect(updated).toContain('"keep-plugin"');
    expect(updated).toContain('"theme": "keep"');
    expect(updated).not.toContain("@asis/opencode");
    expect(result.errors).toEqual([]);
  });

  test("keeps the binary until malformed OpenCode config with @asis/opencode is cleaned manually", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    writeOwnedBinary(fixture, binary);
    const configPath = join(fixture.homeDir, ".config", "opencode", "opencode.jsonc");
    const contents = '{ "plugin": ["@asis/opencode", } broken';
    writeText(configPath, contents);

    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);

    expect(readFileSync(configPath, "utf8")).toBe(contents);
    expect(existsSync(binary)).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain(
      `Preserved ${configPath}: it is not valid JSON or JSONC, so @asis/opencode plugin entries cannot be classified safely.`,
    );
    expect(result.errors[0]).toContain("Then rerun `asis uninstall`.");

    writeJson(configPath, { plugin: ["keep-plugin"] });
    const retry = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(retry.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
  });

  test("preserves a custom Gemini hook sharing the managed matcher", async () => {
    const fixture = createFixture();
    const settingsPath = join(
      fixture.homeDir,
      ".gemini",
      "settings.json",
    );
    writeJson(settingsPath, {
      hooks: {
        BeforeTool: [
          {
            matcher: "exit_plan_mode",
            hooks: [
              { type: "command", command: "asis", timeout: 345600 },
              { type: "command", command: "my-custom-plan-hook" },
            ],
          },
        ],
      },
      experimental: { plan: true },
    });

    await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      fixture.environment,
    );

    expect(readJson(settingsPath)).toEqual({
      hooks: {
        BeforeTool: [
          {
            matcher: "exit_plan_mode",
            hooks: [
              { type: "command", command: "my-custom-plan-hook" },
            ],
          },
        ],
      },
      experimental: { plan: true },
    });
  });

  test("preserves strict JSON indentation, line endings, and trailing newline", async () => {
    const fixture = createFixture();
    const settingsPath = join(
      fixture.homeDir,
      ".gemini",
      "settings.json",
    );
    const contents = [
      "{",
      '    "theme": "custom",',
      '    "hooks": {',
      '        "BeforeTool": [',
      "            {",
      '                "matcher": "exit_plan_mode",',
      '                "hooks": [{ "type": "command", "command": "asis" }]',
      "            }",
      "        ]",
      "    }",
      "}",
      "",
    ].join("\r\n");
    writeText(settingsPath, contents);

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      fixture.environment,
    );

    expect(result.ok).toBe(true);
    expect(readFileSync(settingsPath, "utf8")).toBe(
      ['{', '    "theme": "custom"', '}', ''].join("\r\n"),
    );
  });

  test.skipIf(process.platform === "win32")(
    "keeps the binary and hook when Gemini settings cannot be edited",
    async () => {
      const fixture = createFixture();
      const binary = join(fixture.homeDir, ".local", "bin", "asis");
      const settingsPath = join(
        fixture.homeDir,
        ".gemini",
        "settings.json",
      );
      writeOwnedBinary(fixture, binary);
      writeJson(settingsPath, {
        theme: "custom",
        hooks: {
          BeforeTool: [
            {
              matcher: "exit_plan_mode",
              hooks: [{ type: "command", command: "asis" }],
            },
          ],
        },
      });
      chmodSync(settingsPath, 0o400);

      const blocked = await runPlannotatorUninstall(
        { purge: false, dryRun: false },
        fixture.environment,
      );

      expect(blocked.ok).toBe(false);
      expect(existsSync(binary)).toBe(true);
      expect(readFileSync(settingsPath, "utf8")).toContain("asis");
      expect(blocked.errors[0]).toContain(
        `Could not update ${settingsPath}`,
      );
      expect(blocked.errors[0]).toContain(
        'Remove only Asis command hooks from hooks.BeforeTool entries whose matcher is "exit_plan_mode"',
      );
      expect(blocked.errors[0]).toContain(
        "Then rerun `asis uninstall`.",
      );

      chmodSync(settingsPath, 0o600);
      writeJson(settingsPath, { theme: "custom" });
      const retry = await runPlannotatorUninstall(
        { purge: false, dryRun: false },
        fixture.environment,
      );
      expect(retry.ok).toBe(true);
      expect(existsSync(binary)).toBe(false);
      expect(readJson(settingsPath)).toEqual({ theme: "custom" });
    },
  );

  test("removes a relocated Codex hook adopted by the installer", async () => {
    const fixture = createFixture();
    const hooksPath = join(fixture.homeDir, ".codex", "hooks.json");
    const relocatedAsis = join(fixture.root, "relocated", "asis");
    writeJson(hooksPath, {
      hooks: {
        Stop: [
          {
            hooks: [
              {
                type: "command",
                command: relocatedAsis,
              },
              {
                type: "command",
                command: join(fixture.root, "relocated", "asis-helper"),
              },
            ],
          },
        ],
      },
    });
    recordAsisEntry(fixture, hooksPath, "shared-config", `codex-hooks:${hooksPath}`, {
      origin: "shared",
      command: relocatedAsis,
    });

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      fixture.environment,
    );

    expect(result.ok).toBe(true);
    expect(readJson(hooksPath)).toEqual({
      hooks: {
        Stop: [
          {
            hooks: [
              {
                type: "command",
                command: join(fixture.root, "relocated", "asis-helper"),
              },
            ],
          },
        ],
      },
    });
  });

  test("preserves upstream binary and Codex Stop", async () => {
    const fixture = createFixture();
    const upstreamBinary = join(fixture.homeDir, ".local", "bin", "plannotator");
    const asisBinary = join(fixture.homeDir, ".local", "bin", "asis");
    const codexHooks = join(fixture.homeDir, ".codex", "hooks.json");
    const codexConfig = join(fixture.homeDir, ".codex", "config.toml");

    writeText(upstreamBinary, "#!/bin/sh\necho plannotator\n");
    writeOwnedBinary(fixture, asisBinary, "#!/bin/sh\necho asis\n");
    const hooksContent = `${JSON.stringify({
      hooks: {
        Stop: [
          {
            hooks: [
              { type: "command", command: upstreamBinary, timeout: 345600 },
            ],
          },
        ],
      },
    }, null, 2)}\n`;
    writeText(codexHooks, hooksContent);
    const configContent = "[features]\nhooks = true\n";
    writeText(codexConfig, configContent);

    const env: UninstallEnvironment = {
      ...fixture.environment,
      execPath: asisBinary,
    };

    const dry = await runPlannotatorUninstall({ purge: false, dryRun: true }, env);
    expect(dry.ok).toBe(true);
    expect(dry.planned).not.toContain(upstreamBinary);
    expect(dry.planned.some((item) => item.includes(codexHooks))).toBe(false);
    expect(dry.planned).not.toContain(codexConfig);
    expect(dry.planned).toContain(asisBinary);

    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, env);
    expect(result.ok).toBe(true);
    expect(existsSync(upstreamBinary)).toBe(true);
    expect(readFileSync(upstreamBinary, "utf8")).toBe("#!/bin/sh\necho plannotator\n");
    expect(existsSync(codexHooks)).toBe(true);
    expect(readFileSync(codexHooks, "utf8")).toBe(hooksContent);
    expect(existsSync(codexConfig)).toBe(true);
    expect(readFileSync(codexConfig, "utf8")).toBe(configContent);
    expect(existsSync(asisBinary)).toBe(false);
  });

  test("default uninstall preserves upstream artifacts in both removal orders", async () => {
    const setupCoexisting = () => {
      const fixture = createFixture();
      const upstreamBin = join(fixture.homeDir, ".local", "bin", "plannotator");
      const asisBin = join(fixture.homeDir, ".local", "bin", "asis");
      const upstreamSkill = join(fixture.homeDir, ".claude", "skills", "plannotator-review", "SKILL.md");
      const asisSkill = join(fixture.homeDir, ".claude", "skills", "asis-review");
      const codexHooks = join(fixture.homeDir, ".codex", "hooks.json");
      const codexConfig = join(fixture.homeDir, ".codex", "config.toml");
      const upstreamDataDir = join(fixture.homeDir, ".plannotator");

      writeText(upstreamBin, "#!/bin/sh\necho plannotator\n");
      writeOwnedBinary(fixture, asisBin, "#!/bin/sh\necho asis\n");
      writeText(upstreamSkill, "# upstream review\n");
      writeOwnedSkill(fixture, asisSkill, "# asis review\n");
      writeText(join(upstreamDataDir, "history", "plan.md"), "# upstream plan\n");
      writeJson(codexHooks, {
        hooks: {
          Stop: [
            { hooks: [{ type: "command", command: upstreamBin, timeout: 345600 }] },
            { hooks: [{ type: "command", command: asisBin, timeout: 345600 }] },
          ],
        },
      });
      recordAsisEntry(fixture, codexHooks, "shared-config", `codex-hooks:${codexHooks}`, { origin: "shared", command: asisBin });
      writeText(codexConfig, "[features]\nhooks = true\n# Managed by asis\n");
      recordAsisEntry(fixture, codexConfig, "shared-config", `codex-config:${codexConfig}`, { origin: "shared" });

      const env: UninstallEnvironment = { ...fixture.environment, execPath: asisBin, dataDir: upstreamDataDir };
      return { fixture, env, upstreamBin, asisBin, upstreamSkill, asisSkill, codexHooks, codexConfig, upstreamDataDir };
    };

    // Order A: asis uninstall runs FIRST -> upstream artifacts remain 100% intact.
    {
      const s = setupCoexisting();
      const res = await runPlannotatorUninstall({ purge: false, dryRun: false }, s.env);
      expect(res.ok).toBe(true);
      expect(existsSync(s.asisBin)).toBe(false);
      expect(existsSync(s.asisSkill)).toBe(false);
      expect(existsSync(s.upstreamBin)).toBe(true);
      expect(existsSync(s.upstreamSkill)).toBe(true);
      expect(existsSync(join(s.upstreamDataDir, "history", "plan.md"))).toBe(true);
      const hooksAfterAsis = JSON.parse(readFileSync(s.codexHooks, "utf8"));
      expect(hooksAfterAsis.hooks.Stop).toEqual([
        { hooks: [{ type: "command", command: s.upstreamBin, timeout: 345600 }] },
      ]);
    }

    // Order B: upstream removal runs FIRST -> asis uninstall afterward still cleans all remaining Asis artifacts.
    {
      const s = setupCoexisting();
      rmSync(s.upstreamBin, { force: true });
      rmSync(dirname(s.upstreamSkill), { recursive: true, force: true });
      rmSync(s.upstreamDataDir, { recursive: true, force: true });
      const parsed = JSON.parse(readFileSync(s.codexHooks, "utf8"));
      parsed.hooks.Stop = parsed.hooks.Stop.filter(
        (entry: { hooks: Array<{ command: string }> }) => entry.hooks[0].command !== s.upstreamBin,
      );
      writeJson(s.codexHooks, parsed);

      const res = await runPlannotatorUninstall({ purge: false, dryRun: false }, s.env);
      expect(res.ok).toBe(true);
      expect(existsSync(s.asisBin)).toBe(false);
      expect(existsSync(s.asisSkill)).toBe(false);
      expect(existsSync(s.codexHooks)).toBe(true);
      const hooksAfterBoth = JSON.parse(readFileSync(s.codexHooks, "utf8"));
      expect(hooksAfterBoth.hooks?.Stop ?? []).toEqual([]);
      expect(existsSync(join(getOwnershipDir(s.fixture), "install-manifest.json"))).toBe(false);
    }
  });

  test("requires manual repair for unrelated malformed Gemini settings", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const settingsPath = join(
      fixture.homeDir,
      ".gemini",
      "settings.json",
    );
    const contents = '{ "theme": "custom" // comments are not strict JSON\n}';
    writeOwnedBinary(fixture, binary);
    writeText(settingsPath, contents);

    const blocked = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      fixture.environment,
    );

    expect(blocked.ok).toBe(false);
    expect(existsSync(binary)).toBe(true);
    expect(readFileSync(settingsPath, "utf8")).toBe(contents);
    expect(blocked.errors[0]).toContain(
      `Preserved ${settingsPath}: it is not strict JSON, so managed Gemini hooks cannot be classified safely.`,
    );
    expect(blocked.errors[0]).toContain(
      'Remove only Asis command hooks from hooks.BeforeTool entries whose matcher is "exit_plan_mode"',
    );
    expect(blocked.errors[0]).toContain(
      "Then rerun `asis uninstall`.",
    );

    writeJson(settingsPath, { theme: "custom" });
    const retry = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      fixture.environment,
    );
    expect(retry.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
    expect(readJson(settingsPath)).toEqual({ theme: "custom" });
  });

  test("fails safe for escaped managed spellings in malformed host config", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const settingsPath = join(
      fixture.homeDir,
      ".gemini",
      "settings.json",
    );
    const kiroAgentPath = join(
      fixture.homeDir,
      ".kiro",
      "agents",
      "asis.json",
    );
    const contents = '{ "command": "\\u0061sis" // malformed managed hook\n}';
    const kiroContents = '{ "name": "asis" // malformed agent\n}';
    writeOwnedBinary(fixture, binary);
    writeText(settingsPath, contents);
    writeText(kiroAgentPath, kiroContents);

    const blocked = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      fixture.environment,
    );

    expect(blocked.ok).toBe(false);
    expect(existsSync(binary)).toBe(true);
    expect(blocked.errors).toHaveLength(2);
    expect(blocked.errors[0]).toContain(
      "managed Gemini hooks cannot be classified safely",
    );
    expect(blocked.errors[1]).toContain(
      "the Asis Kiro agent cannot be classified safely",
    );
    expect(
      blocked.errors.every((error) =>
        error.includes("Then rerun `asis uninstall`.")
      ),
    ).toBe(true);
    expect(readFileSync(settingsPath, "utf8")).toBe(contents);
    expect(readFileSync(kiroAgentPath, "utf8")).toBe(kiroContents);
  });

  test("skips data-contained runtimes when the configured data root is broad", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const unrelatedVendorFile = join(
      fixture.homeDir,
      "vendor",
      "sem",
      "keep.txt",
    );
    writeOwnedBinary(fixture, binary);
    writeText(unrelatedVendorFile, "unrelated");

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      {
        ...fixture.environment,
        dataDir: fixture.homeDir,
      },
    );

    expect(result.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
    expect(existsSync(unrelatedVendorFile)).toBe(true);
    expect(result.warnings[0]).toContain(
      "Preserved managed runtime paths",
    );
  });

  test("preserves Codex Stop hook order/fields for Plannotator & third-party, and keeps hooks.json & config.toml", async () => {
    const fixture = createFixture();
    const asisBinary = join(fixture.homeDir, ".local", "bin", "asis");
    const plannotatorBinary = join(fixture.homeDir, ".local", "bin", "plannotator");
    writeOwnedBinary(fixture, asisBinary);
    writeText(plannotatorBinary, "#!/bin/sh\necho plannotator\n");

    const codexHooks = join(fixture.homeDir, ".codex", "hooks.json");
    const codexConfig = join(fixture.homeDir, ".codex", "config.toml");
    writeJson(codexHooks, {
      version: 2,
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "third-party-pre" }] }],
        Stop: [
          {
            label: "upstream-first",
            hooks: [
              { type: "command", command: plannotatorBinary, timeout: 345600, customFlag: true },
              { type: "command", command: asisBinary, timeout: 345600 },
              { type: "command", command: "third-party-stop", timeout: 30 },
            ],
          },
        ],
      },
    });
    recordAsisEntry(fixture, codexHooks, "shared-config", `codex-hooks:${codexHooks}`, {
      origin: "shared",
      command: asisBinary,
    });
    writeOwnedFile(fixture, codexConfig, "hook-file", `codex-config:${codexConfig}`, "# Managed by asis\n[features]\nhooks = true\n");

    const dryRun = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    expect(dryRun.ok).toBe(true);
    expect(dryRun.planned).not.toContain(codexConfig);
    expect(dryRun.planned.join("\n")).toContain(codexHooks);

    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.ok).toBe(true);
    expect(existsSync(codexHooks)).toBe(true);
    expect(existsSync(codexConfig)).toBe(true);
    expect(readJson(codexHooks)).toEqual({
      version: 2,
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "third-party-pre" }] }],
        Stop: [
          {
            label: "upstream-first",
            hooks: [
              { type: "command", command: plannotatorBinary, timeout: 345600, customFlag: true },
              { type: "command", command: "third-party-stop", timeout: 30 },
            ],
          },
        ],
      },
    });
  });

  test("preserves unrecorded, corrupt-manifest, user-edited, symlinked, and reappeared files with exact dry-run parity", async () => {
    const fixture = createFixture();
    const ownershipDir = getOwnershipDir(fixture);
    const editedBin = join(fixture.homeDir, ".local", "bin", "asis");
    const symlinkTarget = join(fixture.root, "foreign-bin");
    const symlinkSkill = join(fixture.homeDir, ".claude", "skills", "asis");
    const unrecordedCmd = join(fixture.homeDir, ".gemini", "commands", "asis-review.toml");

    writeOwnedBinary(fixture, editedBin, "original-asis");
    writeText(editedBin, "user-modified-asis");
    writeText(symlinkTarget, "foreign");
    mkdirSync(join(fixture.homeDir, ".claude", "skills"), { recursive: true });
    symlinkSync(symlinkTarget, symlinkSkill);
    writeText(unrecordedCmd, "reappeared-from-backup");

    const dry = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    const real = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(dry.planned).toEqual(real.removed);
    expect(existsSync(editedBin)).toBe(true);
    expect(readFileSync(editedBin, "utf8")).toBe("user-modified-asis");
    expect(existsSync(symlinkTarget)).toBe(true);
    expect(lstatSync(symlinkSkill).isSymbolicLink()).toBe(true);
    expect(existsSync(unrecordedCmd)).toBe(true);

    // Corrupt manifest preserves everything ambiguous too (binary, skills, commands, backups, plugins)
    const validOwnedSkill = join(fixture.homeDir, ".agents", "skills", "asis-review");
    const unrecordedBackup = join(fixture.homeDir, ".claude", "settings.json.asis-t3.bak");
    const validOwnedBackup = join(fixture.homeDir, ".claude", "custom-backup.asis-t3.bak");
    writeOwnedSkill(fixture, validOwnedSkill);
    writeText(unrecordedBackup, "user-backup");
    writeText(validOwnedBackup, "owned-backup");
    recordAsisEntry(fixture, validOwnedBackup, "backup");
    writeText(getManifestPath(ownershipDir), "{corrupt-json");
    const corruptResult = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(corruptResult.ok).toBe(true);
    expect(existsSync(editedBin)).toBe(true);
    expect(existsSync(validOwnedSkill)).toBe(true);
    expect(existsSync(unrecordedBackup)).toBe(true);
    expect(existsSync(validOwnedBackup)).toBe(true);

    // Missing manifest also strictly preserves unrecorded asis binary, skills, commands, backups, Kiro agent, Amp plugin
    rmSync(getManifestPath(ownershipDir), { force: true });
    const kiroAgent = join(fixture.homeDir, ".kiro", "agents", "asis.json");
    writeJson(kiroAgent, {
      name: "asis",
      description: "Kiro custom agent wiring for Asis",
      prompt: "Each skill runs an `asis` shell command",
    });
    const missingResult = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(missingResult.ok).toBe(true);
    expect(existsSync(editedBin)).toBe(true);
    expect(existsSync(validOwnedSkill)).toBe(true);
    expect(existsSync(unrecordedBackup)).toBe(true);
    expect(existsSync(unrecordedCmd)).toBe(true);
    expect(existsSync(kiroAgent)).toBe(true);
  });

  test("preserves mode-drifted targets, scopes recorded hooks by file/event/suffix, guards custom shared PLANNOTATOR_DATA_DIR, and matches dry-run across Codex/Gemini/Vibe", async () => {
    const fixture = createFixture();
    const ownershipDir = getOwnershipDir(fixture);

    // 1. Permission drift (chmod) preserves owned binary with identical dry-run & real output
    const chmodBin = join(fixture.homeDir, ".local", "bin", "asis");
    writeOwnedBinary(fixture, chmodBin, "#!/bin/sh\necho asis\n");
    chmodSync(chmodBin, 0o600);

    // 2. Empty subdirectory inside owned skill preserves skill
    const skillWithEmptySubdir = join(fixture.homeDir, ".claude", "skills", "asis-review");
    writeOwnedSkill(fixture, skillWithEmptySubdir);
    mkdirSync(join(skillWithEmptySubdir, "extra-empty-dir"));

    // 3. Codex Stop recorded command does NOT authorize matching Claude EnterPlanMode (improve-context)
    const codexHooks = join(fixture.homeDir, ".codex", "hooks.json");
    const claudeSettings = join(fixture.homeDir, ".claude", "settings.json");
    const relocatedBin = join(fixture.root, "custom dir", "asis");
    writeJson(codexHooks, {
      hooks: {
        Other: [],
        Stop: [{ hooks: [{ type: "command", command: relocatedBin }] }],
      },
    });
    recordAsisEntry(fixture, codexHooks, "shared-config", `codex-hooks:${codexHooks}`, {
      origin: "shared",
      command: relocatedBin,
    });
    const codexConfig = join(fixture.homeDir, ".codex", "config.toml");
    writeText(codexConfig, "[features]\nhooks = true\n# Managed by asis\n");
    recordAsisEntry(fixture, codexConfig, "hook-file", `codex-config:${codexConfig}`, { origin: "created" });

    // Relocated command without event/file registration in claude settings still blocks as remaining reference (EnterPlanMode uses improve-context!)
    writeJson(claudeSettings, {
      hooks: {
        PreToolUse: [{ matcher: "EnterPlanMode", hooks: [{ type: "command", command: relocatedBin }] }],
      },
    });

    // 4. Gemini settings created by installer, but user ran chmod -> preserved without falling back to writeJson
    const geminiSettings = join(fixture.homeDir, ".gemini", "settings.json");
    writeJson(geminiSettings, {
      hooks: { BeforeTool: [{ matcher: "exit_plan_mode", hooks: [{ type: "command", command: "asis", timeout: 345600 }] }] },
      experimental: { plan: true },
    });
    recordAsisEntry(fixture, geminiSettings, "hook-file", `gemini-settings:${geminiSettings}`, {
      origin: "created",
      command: "asis",
    });
    chmodSync(geminiSettings, 0o600);

    // 5. Vibe hooks.toml created solely by Asis, but chmod drifted -> preserved identically in dry-run and real
    const vibeHooks = join(fixture.homeDir, ".vibe", "hooks.toml");
    writeText(vibeHooks, '# >>> asis-managed-vibe-hooks\n[[hooks]]\ncommand = "asis"\n# <<< asis-managed-vibe-hooks\n');
    recordAsisEntry(fixture, vibeHooks, "hook-file", `vibe-hooks:${vibeHooks}`, {
      origin: "created",
      command: "asis",
    });
    chmodSync(vibeHooks, 0o600);

    const dry = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    const real = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);

    expect(dry.ok).toBe(false);
    expect(real.ok).toBe(false);
    expect(dry.planned).toEqual(real.removed);
    expect(dry.preserved).toEqual(real.preserved);
    expect(existsSync(chmodBin)).toBe(true);
    expect(existsSync(skillWithEmptySubdir)).toBe(true);
    expect(existsSync(geminiSettings)).toBe(true);
    expect(readFileSync(geminiSettings, "utf8")).toContain("exit_plan_mode");
    expect(existsSync(vibeHooks)).toBe(true);
    expect(readFileSync(vibeHooks, "utf8")).toContain("asis-managed-vibe-hooks");
    expect(existsSync(codexConfig)).toBe(false);
    expect(readFileSync(claudeSettings, "utf8")).toContain("EnterPlanMode");

    // 6. Custom-named shared PLANNOTATOR_DATA_DIR is protected against --purge when plannotator is on PATH
    const sharedFixture = createFixture();
    const sharedCustomDir = join(sharedFixture.root, "custom-shared-store");
    writeText(join(sharedCustomDir, "plans", "upstream.md"), "# keep\n");
    const purgeResult = await runPlannotatorUninstall(
      { purge: true, dryRun: false },
      {
        ...sharedFixture.environment,
        dataDir: sharedCustomDir,
        env: { PLANNOTATOR_DATA_DIR: sharedCustomDir },
        which: (cmd) => (cmd === "plannotator" ? "/usr/local/bin/plannotator" : null),
      },
    );
    expect(purgeResult.ok).toBe(true);
    expect(existsSync(join(sharedCustomDir, "plans", "upstream.md"))).toBe(true);
    expect(purgeResult.preserved.some((p) => p.includes(sharedCustomDir))).toBe(true);
    expect(ownershipDir).toBeTruthy();
  });

  test("recovers interrupted ownership journal before running uninstall", async () => {
    const fixture = createFixture();
    const ownershipDir = getOwnershipDir(fixture);
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    writeText(binary, "committed-after-crash");
    const journal: OwnershipJournalRecord = {
      version: 1,
      id: "crash-test",
      op: "install",
      entryKey: `binary:${binary}`,
      targetPath: binary,
      canonicalPath: binary,
      kind: "binary",
      origin: "created",
      preState: { existed: false },
      plannedEntry: buildEntryFromDisk({
        key: `binary:${binary}`,
        kind: "binary",
        path: binary,
        origin: "created",
      }),
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    writeJson(getJournalPath(ownershipDir), journal);

    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
    expect(existsSync(getJournalPath(ownershipDir))).toBe(false);
    expect(readManifest(ownershipDir).status).toBe("missing");
  });
});

describe("purge uninstall", () => {
  test("dry-run does not report a managed-only vendor directory as custom", async () => {
    const fixture = createFixture();
    writeText(join(fixture.dataDir, "vendor", "sem", "v0.8.0", "sem"));

    const result = await runPlannotatorUninstall(
      { purge: true, dryRun: true },
      fixture.environment,
    );

    expect(result.planned).toContain(join(fixture.dataDir, "vendor"));
    expect(result.preserved).not.toContain(
      `${join(fixture.dataDir, "vendor")} (unrecognized custom entry)`,
    );
  });

  test("preserves an empty vendor directory when no managed sidecar existed", async () => {
    const fixture = createFixture();
    const vendorDirectory = join(fixture.dataDir, "vendor");
    mkdirSync(vendorDirectory, { recursive: true });

    const preview = await runPlannotatorUninstall(
      { purge: true, dryRun: true },
      fixture.environment,
    );
    expect(preview.preserved).toContain(
      `${vendorDirectory} (unrecognized custom entry)`,
    );

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      fixture.environment,
    );

    expect(result.ok).toBe(true);
    expect(existsSync(vendorDirectory)).toBe(true);
  });

  test("refuses dry-run and destructive purge of the legacy backup", async () => {
    const fixture = createFixture();
    const sharedPlannotatorData = join(fixture.homeDir, ".plannotator");
    const planPath = join(sharedPlannotatorData, "plans", "upstream-plan.md");
    const upstreamConfig = join(sharedPlannotatorData, "config.json");
    const asisBin = join(fixture.homeDir, ".local", "bin", "asis");
    writeText(planPath, "# upstream user plan\n");
    writeJson(upstreamConfig, { theme: "light" });
    writeOwnedBinary(fixture, asisBin);

    const dry = await runPlannotatorUninstall(
      { purge: true, dryRun: true },
      { ...fixture.environment, dataDir: sharedPlannotatorData },
    );
    expect(dry.ok).toBe(false);
    expect(dry.errors.join(" ")).toContain("legacy Plannotator backup");
    expect(dry.planned).not.toContain(planPath);
    expect(dry.planned).not.toContain(upstreamConfig);

    const real = await runPlannotatorUninstall(
      { purge: true, dryRun: false },
      { ...fixture.environment, dataDir: sharedPlannotatorData },
    );
    expect(real.ok).toBe(false);
    expect(existsSync(asisBin)).toBe(true);
    expect(readFileSync(planPath, "utf8")).toBe("# upstream user plan\n");
    expect(readJson(upstreamConfig)).toEqual({ theme: "light" });
  });

  test("refuses destructive purge below the cold XDG backup", async () => {
    const fixture = createFixture();
    const xdg = join(fixture.homeDir, ".local", "share");
    const dataDir = join(xdg, "plannotator", "nested");
    const plan = join(dataDir, "plans", "retained.md");
    writeText(plan, "# Original bytes\n");
    const result = await runPlannotatorUninstall({ purge: true, dryRun: false }, {
      ...fixture.environment, dataDir, env: { XDG_DATA_HOME: xdg },
    });
    expect(result.ok).toBe(false);
    expect(result.errors.join(" ")).toContain("legacy Plannotator backup");
    expect(readFileSync(plan, "utf8")).toBe("# Original bytes\n");
  });

  test("refuses purge before modifying data or recovering an unsafe ownership journal", async () => {
    const fixture = createFixture();
    const journal = getJournalPath(getOwnershipDir(fixture));
    const plan = join(fixture.dataDir, "plans", "plan.md");
    writeText(journal, "incomplete");
    writeText(plan, "# Original");
    for (const dryRun of [true, false]) {
      const result = await runPlannotatorUninstall({ purge: true, dryRun }, fixture.environment);
      expect(result.ok).toBe(false);
      expect(result.errors.join(" ")).toContain("ownership journal");
      expect(readFileSync(journal, "utf8")).toBe("incomplete");
      expect(readFileSync(plan, "utf8")).toBe("# Original");
      expect(fixture.commandCalls).toHaveLength(0);
    }
  });

  test("removes known local data while preserving unknown top-level entries", async () => {
    const fixture = createFixture();
    writeText(join(fixture.dataDir, "plans", "approved.md"));
    writeText(join(fixture.dataDir, "history", "repo", "001.md"));
    writeText(join(fixture.dataDir, "feedback", "repo", "index.jsonl"));
    writeJson(join(fixture.dataDir, "config.json"), { theme: "dark" });
    writeJson(join(fixture.dataDir, "state.json"), { inboxTour: { version: 2 } });
    writeText(join(fixture.dataDir, "vendor", "sem", "v0.8.0", "sem"));
    const customVendorPath = join(
      fixture.dataDir,
      "vendor",
      "other-tool",
      "keep.txt",
    );
    writeText(customVendorPath, "not installer-owned");
    const customPath = join(fixture.dataDir, "my-notes", "keep.md");
    writeText(customPath, "not installer-owned");

    const result = await runPlannotatorUninstall(
      { purge: true, dryRun: false },
      fixture.environment,
    );

    expect(result.ok).toBe(true);
    expect(existsSync(join(fixture.dataDir, "plans"))).toBe(false);
    expect(existsSync(join(fixture.dataDir, "history"))).toBe(false);
    expect(existsSync(join(fixture.dataDir, "feedback"))).toBe(false);
    expect(existsSync(join(fixture.dataDir, "config.json"))).toBe(false);
    expect(existsSync(join(fixture.dataDir, "state.json"))).toBe(false);
    expect(result.preserved).not.toContain(
      `${join(fixture.dataDir, "feedback")} (unrecognized custom entry)`,
    );
    expect(existsSync(join(fixture.dataDir, "vendor", "sem"))).toBe(false);
    expect(existsSync(customVendorPath)).toBe(true);
    expect(existsSync(customPath)).toBe(true);
    expect(result.preserved).toContain(
      `${join(fixture.dataDir, "my-notes")} (unrecognized custom entry)`,
    );
  });

  test("removes the data directory when no custom entries remain", async () => {
    const fixture = createFixture();
    writeText(join(fixture.dataDir, "drafts", "draft.json"));
    writeText(join(fixture.dataDir, "active", "session", "plan.md"));
    writeText(join(fixture.dataDir, "vendor", "sem", "v0.8.0", "sem"));

    const result = await runPlannotatorUninstall(
      { purge: true, dryRun: false },
      fixture.environment,
    );

    expect(result.ok).toBe(true);
    expect(existsSync(fixture.dataDir)).toBe(false);
  });

  test("states that purged data is local-only and unrecoverable", () => {
    const warning = formatPurgeWarning("/tmp/example-data");
    expect(warning).toContain("permanently delete");
    expect(warning).toContain("local-only");
    expect(warning).toContain("not stored on a remote server");
    expect(warning).toContain("cannot be recovered");
  });

  test("refuses a broad purge before removing any component", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    writeOwnedBinary(fixture, binary);

    const result = await runPlannotatorUninstall(
      { purge: true, dryRun: false },
      {
        ...fixture.environment,
        dataDir: fixture.homeDir,
      },
    );

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("Refusing to purge");
    expect(result.errors[0]).toContain("home directory");
    expect(existsSync(binary)).toBe(true);
  });

  test("refuses a data-directory swap after awaited host cleanup", async () => {
    const fixture = createFixture();
    const validatedDirectory = join(fixture.root, "validated-data");
    const replacementTarget = join(fixture.root, "replacement-target");
    const originalPlan = join(fixture.dataDir, "plans", "original.md");
    const replacementPlan = join(replacementTarget, "plans", "must-survive.md");
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    writeText(originalPlan, "original data");
    writeText(replacementPlan, "unrelated replacement data");
    writeOwnedBinary(fixture, binary);
    writeJson(join(fixture.dataDir, "inbox", "qwen-trust.json"), {
      v: 1,
      home: join(fixture.homeDir, ".qwen"),
      id: "c_0a1b2c3d",
      token: `qpc_${"ab".repeat(32)}`,
      created_at: "2026-10-27T00:00:00.000Z",
    });

    const result = await runPlannotatorUninstall(
      { purge: true, dryRun: false },
      {
        ...fixture.environment,
        which: (command) => command === "qwen" ? "/fake/qwen" : null,
        runCommand: async () => {
          renameSync(fixture.dataDir, validatedDirectory);
          symlinkSync(replacementTarget, fixture.dataDir, "dir");
          return { exitCode: 0, timedOut: false };
        },
      },
    );

    expect(result.ok).toBe(false);
    expect(result.errors).toContain(
      `Refusing to remove managed paths under ${fixture.dataDir}: the data directory changed after initial validation (the data directory is a symlink; set PLANNOTATOR_DATA_DIR to its resolved target and retry).`,
    );
    expect(readFileSync(join(validatedDirectory, "plans", "original.md"), "utf8"))
      .toBe("original data");
    expect(readFileSync(replacementPlan, "utf8")).toBe(
      "unrelated replacement data",
    );
    expect(existsSync(binary)).toBe(true);
  });

  test(
    "refuses a case-variant data-dir spelling that resolves to HOME",
    async () => {
      if (!supportsCaseVariantPaths) return;
      const fixture = createFixture();
      const caseVariantHome = join(dirname(fixture.homeDir), "HOME");
      const plan = join(fixture.homeDir, "plans", "must-survive.md");
      const binary = join(fixture.homeDir, ".local", "bin", "asis");
      writeText(plan, "local-only data");
      writeOwnedBinary(fixture, binary);

      const result = await runPlannotatorUninstall(
        { purge: true, dryRun: false },
        {
          ...fixture.environment,
          dataDir: caseVariantHome,
        },
      );

      expect(result.ok).toBe(false);
      expect(result.errors[0]).toContain("home directory");
      expect(readFileSync(plan, "utf8")).toBe("local-only data");
      expect(existsSync(binary)).toBe(true);
    },
  );

  test("refuses filesystem-root, home-ancestor, and shared-temp targets", async () => {
    const cases = [
      {
        name: "filesystem root",
        configure: (fixture: Fixture) => ({
          dataDir: parse(fixture.homeDir).root,
        }),
        expected: "filesystem root",
      },
      {
        name: "home ancestor",
        configure: (fixture: Fixture) => ({ dataDir: fixture.root }),
        expected: "contains the home directory",
      },
      {
        name: "shared temp",
        configure: (fixture: Fixture) => {
          const sharedTemp = join(fixture.root, "shared-temp");
          mkdirSync(sharedTemp);
          return { dataDir: sharedTemp, tempDir: sharedTemp };
        },
        expected: "shared temporary directory",
      },
    ] as const;

    for (const safetyCase of cases) {
      const fixture = createFixture();
      const binary = join(fixture.homeDir, ".local", "bin", "asis");
      writeOwnedBinary(fixture, binary);

      const result = await runPlannotatorUninstall(
        { purge: true, dryRun: false },
        {
          ...fixture.environment,
          ...safetyCase.configure(fixture),
        },
      );

      expect(result.ok, safetyCase.name).toBe(false);
      expect(result.errors[0], safetyCase.name).toContain(safetyCase.expected);
      expect(existsSync(binary), safetyCase.name).toBe(true);
    }
  });

  test("unlinks owned symlinks and hardlinks without touching their targets", async () => {
    const fixture = createFixture();
    const externalDirectory = join(fixture.root, "external-directory");
    const externalDirectoryFile = join(externalDirectory, "keep.md");
    const externalFile = join(fixture.root, "external-config.json");
    writeText(externalDirectoryFile, "keep directory target");
    writeText(externalFile, "keep hardlink target");
    symlinkSync(externalDirectory, join(fixture.dataDir, "plans"), "dir");
    linkSync(externalFile, join(fixture.dataDir, "config.json"));

    const result = await runPlannotatorUninstall(
      { purge: true, dryRun: false },
      fixture.environment,
    );

    expect(result.ok).toBe(true);
    expect(readFileSync(externalDirectoryFile, "utf8")).toBe(
      "keep directory target",
    );
    expect(readFileSync(externalFile, "utf8")).toBe("keep hardlink target");
  });

  test("refuses a symlinked purge target before removing any component", async () => {
    const fixture = createFixture();
    const target = join(fixture.root, "real-data");
    const symlink = join(fixture.root, "linked-data");
    mkdirSync(target, { recursive: true });
    symlinkSync(target, symlink, "dir");
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    writeOwnedBinary(fixture, binary);

    const result = await runPlannotatorUninstall(
      { purge: true, dryRun: false },
      {
        ...fixture.environment,
        dataDir: symlink,
      },
    );

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("Refusing to purge");
    expect(result.errors[0]).toContain("data directory is a symlink");
    expect(existsSync(binary)).toBe(true);
  });

  test("refuses a data path that is a file before removing any component", async () => {
    const fixture = createFixture();
    const dataFile = join(fixture.root, "not-a-directory");
    writeText(dataFile);
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    writeOwnedBinary(fixture, binary);

    const result = await runPlannotatorUninstall(
      { purge: true, dryRun: false },
      {
        ...fixture.environment,
        dataDir: dataFile,
      },
    );

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain("data path is not a directory");
    expect(existsSync(binary)).toBe(true);
  });
});

describe("host and platform integrations", () => {
  test.each([
    [".claude", "settings.json", "PermissionRequest", "ExitPlanMode"],
    [".codex", "hooks.json", "Stop", ""],
    [".gemini", "settings.json", "BeforeTool", "exit_plan_mode"],
  ])("cleans customized %s hooks in dry-run and real uninstall", async (directory, file, event, matcher) => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const settings = join(fixture.homeDir, directory, file);
    const custom = { type: "command", command: "my-custom-hook" };
    writeOwnedBinary(fixture, binary);
    writeJson(settings, { hooks: { [event]: [{ matcher, hooks: [
      { type: "command", command: "asis --browser Safari" }, custom,
    ] }] } });
    const before = snapshotTree(fixture.homeDir);
    const dryRun = await runPlannotatorUninstall(
      { purge: false, dryRun: true }, fixture.environment,
    );
    expect(dryRun.ok).toBe(true);
    expect(dryRun.planned.join("\n")).toContain(settings);
    expect(snapshotTree(fixture.homeDir)).toEqual(before);

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false }, fixture.environment,
    );
    expect(result.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
    expect(readJson(settings)).toEqual({ hooks: { [event]: [{ matcher, hooks: [custom] }] } });
  });

  test("cleans browser overrides on improve-context and Windows executable paths", async () => {
    const fixture = createFixture({
      platform: "win32",
      which: (command) => command === "powershell.exe" ? "C:\\Windows\\powershell.exe" : null,
    });
    const binary = join(fixture.homeDir, "AppData", "Local", "asis", "asis.exe");
    const settings = join(fixture.homeDir, ".claude", "settings.json");
    writeOwnedBinary(fixture, binary);
    writeJson(settings, { theme: "dark", hooks: { PreToolUse: [{
      matcher: "EnterPlanMode", hooks: [
        { type: "command", command: `"${binary.replaceAll("/", "\\")}" improve-context --browser "Google Chrome"` },
        { type: "command", command: "asis --browser Safari improve-context" },
      ],
    }] } });
    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false }, fixture.environment,
    );
    expect(result.ok).toBe(true);
    expect(readJson(settings)).toEqual({ theme: "dark" });
    expect(existsSync(binary)).toBe(false);
  });

  test.each([
    "asis --custom-option",
    "asis --browser Safari && my-custom-hook",
    "asis&&my-custom-hook",
    "asis review",
  ])("preserves and blocks on unsupported or composite hook %s", async (command) => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const settings = join(fixture.homeDir, ".claude", "settings.json");
    writeOwnedBinary(fixture, binary);
    const config = { hooks: { PermissionRequest: [{ matcher: "ExitPlanMode", hooks: [
      { type: "command", command },
    ] }] } };
    writeJson(settings, config);
    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false }, fixture.environment,
    );
    expect(result.ok).toBe(false);
    expect(existsSync(binary)).toBe(true);
    expect(readJson(settings)).toEqual(config);
    expect(result.errors.join("\n")).toContain("hooks.PermissionRequest[0].hooks[0].command");
  });

  test("blocks on a Vibe command outside the managed block without deleting custom hooks", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const settings = join(fixture.homeDir, ".vibe", "hooks.toml");
    const content = '[[hooks]]\nname = "custom-plan"\ncommand = "asis --browser Safari"\n';
    writeOwnedBinary(fixture, binary);
    writeText(settings, content);
    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false }, fixture.environment,
    );
    expect(result.ok).toBe(false);
    expect(existsSync(binary)).toBe(true);
    expect(readFileSync(settings, "utf8")).toBe(content);
    expect(result.errors.join("\n")).toContain(settings);
    expect(result.errors.join("\n")).toContain("hooks[0].command");
  });

  test("removes browser-customized hooks but preserves unrelated commands", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const settings = join(fixture.homeDir, ".claude", "settings.json");
    const custom = [
      { type: "command", command: "my-custom-hook" },
      { type: "command", command: "echo asis --browser Safari" },
      { type: "command", command: "asis-helper --browser Safari" },
    ];
    writeOwnedBinary(fixture, binary);
    writeJson(settings, { theme: "dark", hooks: { PermissionRequest: [{
      matcher: "ExitPlanMode", hooks: [
        { type: "command", command: "asis --browser Safari" },
        { type: "command", command: `"${binary}" --browser "Google Chrome"` },
        ...custom,
      ],
    }] } });

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false }, fixture.environment,
    );

    expect(result.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
    expect(readJson(settings)).toEqual({ theme: "dark", hooks: {
      PermissionRequest: [{ matcher: "ExitPlanMode", hooks: custom }],
    } });
  });

  test("blocks binary removal for a surviving recognized command until manual cleanup", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const settings = join(fixture.homeDir, ".claude", "settings.json");
    const hooks = [{ matcher: "custom-tool", hooks: [
      { type: "command", command: "asis --browser Safari" },
      { type: "command", command: "my-custom-hook" },
    ] }];
    writeOwnedBinary(fixture, binary);
    writeJson(settings, { hooks: { PreToolUse: hooks } });

    const blocked = await runPlannotatorUninstall(
      { purge: false, dryRun: false }, fixture.environment,
    );
    expect(blocked.ok).toBe(false);
    expect(existsSync(binary)).toBe(true);
    expect(readJson(settings)).toEqual({ hooks: { PreToolUse: hooks } });
    expect(blocked.errors.join("\n")).toContain(settings);
    expect(blocked.errors.join("\n")).toContain("hooks.PreToolUse[0].hooks[0].command");
    expect(blocked.errors.join("\n")).toContain("asis uninstall");

    writeJson(settings, { hooks: { PreToolUse: [{ matcher: "custom-tool", hooks: [
      { type: "command", command: "my-custom-hook" },
    ] }] } });
    const retry = await runPlannotatorUninstall(
      { purge: false, dryRun: false }, fixture.environment,
    );
    expect(retry.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
  });

  test("preserves upstream Claude, Droid, Copilot, Pi, and VSCode Plannotator plugins without invoking host CLIs", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    writeOwnedBinary(fixture, binary);
    writeJson(join(fixture.homeDir, ".claude", "settings.json"), {
      enabledPlugins: { "plannotator@plannotator": true },
    });
    writeJson(join(fixture.homeDir, ".copilot", "settings.json"), {
      enabledPlugins: { "plannotator-copilot@plannotator": true },
    });
    writeJson(join(fixture.homeDir, ".factory", "settings.json"), {
      enabledPlugins: { "plannotator@plannotator": true },
    });
    writeJson(join(fixture.homeDir, ".pi", "agent", "settings.json"), {
      packages: [{ source: "npm:@plannotator/pi-extension@0.25.1" }],
    });
    const vscodeExt = join(
      fixture.homeDir,
      ".vscode",
      "extensions",
      "backnotprop.plannotator-webview-0.25.1",
      "package.json",
    );
    writeText(vscodeExt);

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      {
        ...fixture.environment,
        which: (command) => `/fake/${command}`,
      },
    );

    expect(result.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
    expect(fixture.commandCalls).toEqual([]);
    expect(existsSync(vscodeExt)).toBe(true);
    expect(readJson(join(fixture.homeDir, ".claude", "settings.json"))).toEqual({
      enabledPlugins: { "plannotator@plannotator": true },
    });
  });

  test("removes Windows PATH registration and schedules the running exe", async () => {
    const fixture = createFixture();
    const localAppData = join(fixture.homeDir, "AppData", "Local");
    const currentExe = join(localAppData, "asis", "asis.exe");
    const legacyExe = join(
      fixture.homeDir,
      ".local",
      "bin",
      "asis.exe",
    );
    const winOverrides: Partial<UninstallEnvironment> = {
      platform: "win32",
      env: { LOCALAPPDATA: localAppData },
    };
    writeOwnedBinary(fixture, currentExe, "asis-exe", winOverrides);
    writeOwnedBinary(fixture, legacyExe, "legacy-exe", winOverrides);

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      {
        ...fixture.environment,
        platform: "win32",
        execPath: currentExe.toUpperCase(),
        env: { LOCALAPPDATA: localAppData },
        which: (command) =>
          command === "powershell.exe" ? "C:\\Windows\\powershell.exe" : null,
      },
    );

    expect(result.ok).toBe(true);
    expect(existsSync(legacyExe)).toBe(false);
    expect(existsSync(currentExe)).toBe(true);
    expect(fixture.scheduledDeletes).toEqual([
      {
        target: currentExe,
        parent: dirname(currentExe),
      },
    ]);
    expect(fixture.commandCalls).toHaveLength(1);
    expect(fixture.commandCalls[0]?.env).toEqual({
      PLANNOTATOR_UNINSTALL_PATH: dirname(currentExe),
    });
  });

  test("never schedules removal of a shared parent for a legacy Windows exe", async () => {
    const fixture = createFixture();
    const localAppData = join(fixture.homeDir, "AppData", "Local");
    const sharedBin = join(fixture.homeDir, ".local", "bin");
    const currentExe = join(sharedBin, "asis.exe");
    const unrelatedFile = join(sharedBin, "unrelated-tool.exe");
    writeOwnedBinary(fixture, currentExe, "asis-exe", {
      platform: "win32",
      env: { LOCALAPPDATA: localAppData },
    });
    writeText(unrelatedFile);

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      {
        ...fixture.environment,
        platform: "win32",
        execPath: currentExe,
        env: { LOCALAPPDATA: localAppData },
        which: (command) =>
          command === "powershell.exe" ? "C:\\Windows\\powershell.exe" : null,
      },
    );

    expect(result.ok).toBe(true);
    expect(fixture.scheduledDeletes).toEqual([
      { target: currentExe, parent: null },
    ]);
    expect(existsSync(unrelatedFile)).toBe(true);
  });

  test("keeps the running Windows CLI when PATH cleanup fails", async () => {
    const fixture = createFixture();
    const localAppData = join(fixture.homeDir, "AppData", "Local");
    const currentExe = join(localAppData, "asis", "asis.exe");
    writeOwnedBinary(fixture, currentExe, "asis-exe", {
      platform: "win32",
      env: { LOCALAPPDATA: localAppData },
    });

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      {
        ...fixture.environment,
        platform: "win32",
        execPath: currentExe,
        env: { LOCALAPPDATA: localAppData },
        which: () => "C:\\Windows\\powershell.exe",
        runCommand: async () => ({ exitCode: 1, timedOut: false }),
      },
    );

    expect(result.ok).toBe(false);
    expect(result.errors).toContain(
      `Could not remove ${dirname(currentExe)} from the Windows user PATH (exit 1).`,
    );
    expect(existsSync(currentExe)).toBe(true);
    expect(fixture.scheduledDeletes).toEqual([]);
  });

  test("proceeds without a PATH error when the entry is not present (exit 3)", async () => {
    const fixture = createFixture();
    const localAppData = join(fixture.homeDir, "AppData", "Local");
    const currentExe = join(localAppData, "asis", "asis.exe");
    writeOwnedBinary(fixture, currentExe, "asis-exe", {
      platform: "win32",
      env: { LOCALAPPDATA: localAppData },
    });

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      {
        ...fixture.environment,
        platform: "win32",
        execPath: currentExe,
        env: { LOCALAPPDATA: localAppData },
        which: () => "C:\\Windows\\powershell.exe",
        runCommand: async () => ({ exitCode: 3, timedOut: false }),
      },
    );

    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.removed).not.toContain(
      `Windows user PATH entry ${dirname(currentExe)}`,
    );
    expect(fixture.scheduledDeletes).toEqual([
      { target: currentExe, parent: dirname(currentExe) },
    ]);
  });

  test("reports a timed-out PATH edit as a timeout and keeps the CLI", async () => {
    const fixture = createFixture();
    const localAppData = join(fixture.homeDir, "AppData", "Local");
    const currentExe = join(localAppData, "asis", "asis.exe");
    writeOwnedBinary(fixture, currentExe, "asis-exe", {
      platform: "win32",
      env: { LOCALAPPDATA: localAppData },
    });

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      {
        ...fixture.environment,
        platform: "win32",
        execPath: currentExe,
        env: { LOCALAPPDATA: localAppData },
        which: () => "C:\\Windows\\powershell.exe",
        runCommand: async () => ({ exitCode: 124, timedOut: true, stdout: "" }),
      },
    );

    expect(result.ok).toBe(false);
    expect(result.errors).toContain(
      `Could not remove ${dirname(currentExe)} from the Windows user PATH (command timed out).`,
    );
    expect(existsSync(currentExe)).toBe(true);
    expect(fixture.scheduledDeletes).toEqual([]);
  });

  test("treats a timeout after the rollback echo as a completed PATH edit", async () => {
    const fixture = createFixture();
    const localAppData = join(fixture.homeDir, "AppData", "Local");
    const currentExe = join(localAppData, "asis", "asis.exe");
    writeOwnedBinary(fixture, currentExe, "asis-exe", {
      platform: "win32",
      env: { LOCALAPPDATA: localAppData },
    });
    const originalPath = `C:\\Before;${dirname(currentExe)};C:\\After;;`;

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      {
        ...fixture.environment,
        platform: "win32",
        execPath: currentExe,
        env: { LOCALAPPDATA: localAppData },
        which: () => "C:\\Windows\\powershell.exe",
        runCommand: async () => ({
          exitCode: 124,
          timedOut: true,
          stdout: `${JSON.stringify(originalPath)}\n`,
        }),
      },
    );

    const pathLabel = `Windows user PATH entry ${dirname(currentExe)}`;
    expect(result.ok).toBe(true);
    expect(result.removed).toContain(pathLabel);
    expect(result.warnings.some((w) => w.includes("timed out"))).toBe(true);
    expect(fixture.scheduledDeletes).toEqual([
      { target: currentExe, parent: dirname(currentExe) },
    ]);
  });

  test("treats a non-zero exit after the rollback echo as a completed PATH edit", async () => {
    const fixture = createFixture();
    const localAppData = join(fixture.homeDir, "AppData", "Local");
    const currentExe = join(localAppData, "asis", "asis.exe");
    writeOwnedBinary(fixture, currentExe, "asis-exe", {
      platform: "win32",
      env: { LOCALAPPDATA: localAppData },
    });
    const originalPath = `C:\\Before;${dirname(currentExe)};C:\\After;;`;

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      {
        ...fixture.environment,
        platform: "win32",
        execPath: currentExe,
        env: { LOCALAPPDATA: localAppData },
        which: () => "C:\\Windows\\powershell.exe",
        runCommand: async () => ({
          exitCode: -1073741819,
          timedOut: false,
          stdout: `${JSON.stringify(originalPath)}\n`,
        }),
      },
    );

    const pathLabel = `Windows user PATH entry ${dirname(currentExe)}`;
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.removed).toContain(pathLabel);
    expect(result.warnings.some((w) => w.includes("exit -1073741819"))).toBe(true);
    expect(fixture.scheduledDeletes).toEqual([
      { target: currentExe, parent: dirname(currentExe) },
    ]);
  });

  test("treats a restore that printed its sentinel as completed however the process ended", async () => {
    for (const ending of [
      { exitCode: 124, timedOut: true, needle: "timed out" },
      { exitCode: -1073741819, timedOut: false, needle: "exit -1073741819" },
    ]) {
      const fixture = createFixture();
      const localAppData = join(fixture.homeDir, "AppData", "Local");
      const currentExe = join(localAppData, "asis", "asis.exe");
      writeOwnedBinary(fixture, currentExe, "asis-exe", {
        platform: "win32",
        env: { LOCALAPPDATA: localAppData },
      });
      let commandCount = 0;

      const result = await runPlannotatorUninstall(
        { purge: false, dryRun: false },
        {
          ...fixture.environment,
          platform: "win32",
          execPath: currentExe,
          env: { LOCALAPPDATA: localAppData },
          which: () => "C:\\Windows\\powershell.exe",
          runCommand: async () => {
            commandCount += 1;
            if (commandCount === 1) {
              return {
                exitCode: 0,
                timedOut: false,
                stdout: JSON.stringify(
                  `C:\\Before;${dirname(currentExe)};C:\\After;;`,
                ),
              };
            }
            return {
              exitCode: ending.exitCode,
              timedOut: ending.timedOut,
              stdout: "PLANNOTATOR_PATH_RESTORED\r\n",
            };
          },
          scheduleWindowsSelfDelete: async () => false,
        },
      );

      const pathLabel = `Windows user PATH entry ${dirname(currentExe)}`;
      expect(result.ok).toBe(false);
      expect(existsSync(currentExe)).toBe(true);
      expect(result.errors.some((e) => e.includes("Could not restore"))).toBe(false);
      expect(result.removed).not.toContain(pathLabel);
      expect(result.preserved).toContain(`${pathLabel} (restored for retry)`);
      expect(
        result.warnings.some(
          (w) => w.startsWith("Restored ") && w.includes(ending.needle),
        ),
      ).toBe(true);
    }
  });

  test("reports a restore that never printed its sentinel as failed", async () => {
    const fixture = createFixture();
    const localAppData = join(fixture.homeDir, "AppData", "Local");
    const currentExe = join(localAppData, "asis", "asis.exe");
    writeOwnedBinary(fixture, currentExe, "asis-exe", {
      platform: "win32",
      env: { LOCALAPPDATA: localAppData },
    });
    let commandCount = 0;

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      {
        ...fixture.environment,
        platform: "win32",
        execPath: currentExe,
        env: { LOCALAPPDATA: localAppData },
        which: () => "C:\\Windows\\powershell.exe",
        runCommand: async () => {
          commandCount += 1;
          if (commandCount === 1) {
            return {
              exitCode: 0,
              timedOut: false,
              stdout: JSON.stringify(
                `C:\\Before;${dirname(currentExe)};C:\\After;;`,
              ),
            };
          }
          return { exitCode: 124, timedOut: true, stdout: "" };
        },
        scheduleWindowsSelfDelete: async () => false,
      },
    );

    const pathLabel = `Windows user PATH entry ${dirname(currentExe)}`;
    expect(result.ok).toBe(false);
    expect(result.removed).toContain(pathLabel);
    expect(result.errors).toContain(
      `Could not restore ${dirname(currentExe)} to the Windows user PATH after self-delete scheduling failed (command timed out).`,
    );
  });

  test("restores Windows PATH when scheduling self-delete fails", async () => {
    const fixture = createFixture();
    const localAppData = join(fixture.homeDir, "AppData", "Local");
    const currentExe = join(localAppData, "asis", "asis.exe");
    writeOwnedBinary(fixture, currentExe, "asis-exe", {
      platform: "win32",
      env: { LOCALAPPDATA: localAppData },
    });

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      {
        ...fixture.environment,
        platform: "win32",
        execPath: currentExe,
        env: { LOCALAPPDATA: localAppData },
        which: () => "C:\\Windows\\powershell.exe",
        scheduleWindowsSelfDelete: async () => false,
      },
    );

    const pathLabel = `Windows user PATH entry ${dirname(currentExe)}`;
    expect(result.ok).toBe(false);
    expect(existsSync(currentExe)).toBe(true);
    expect(result.removed).not.toContain(pathLabel);
    expect(result.preserved).toContain(`${pathLabel} (restored for retry)`);
    expect(fixture.commandCalls).toHaveLength(2);
    expect(fixture.commandCalls[1]?.env).toEqual({
      PLANNOTATOR_UNINSTALL_ORIGINAL_PATH:
        "C:\\Tools;C:\\Users\\fixture\\AppData\\Local\\asis;C:\\Windows;;",
    });
  });

  test("reports the full CLI path when Windows PATH restoration also fails", async () => {
    const fixture = createFixture();
    const localAppData = join(fixture.homeDir, "AppData", "Local");
    const currentExe = join(localAppData, "asis", "asis.exe");
    writeOwnedBinary(fixture, currentExe, "asis-exe", {
      platform: "win32",
      env: { LOCALAPPDATA: localAppData },
    });
    let commandCount = 0;

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      {
        ...fixture.environment,
        platform: "win32",
        execPath: currentExe,
        env: { LOCALAPPDATA: localAppData },
        which: () => "C:\\Windows\\powershell.exe",
        runCommand: async (command, args, env) => {
          fixture.commandCalls.push({ command, args, env });
          commandCount += 1;
          return {
            exitCode: commandCount === 1 ? 0 : 1,
            timedOut: false,
            stdout:
              commandCount === 1
                ? JSON.stringify(
                    `C:\\Before;${dirname(currentExe)};C:\\After;;`,
                  )
                : undefined,
          };
        },
        scheduleWindowsSelfDelete: async () => false,
      },
    );

    const pathLabel = `Windows user PATH entry ${dirname(currentExe)}`;
    expect(result.ok).toBe(false);
    expect(existsSync(currentExe)).toBe(true);
    expect(result.removed).toContain(pathLabel);
    expect(result.errors).toContain(
      `Could not restore ${dirname(currentExe)} to the Windows user PATH after self-delete scheduling failed (exit 1).`,
    );
    expect(result.warnings).toContain(
      `The Asis CLI remains at ${currentExe}, but its Windows PATH entry could not be restored. Run that full path to retry, then restore PATH manually if needed.`,
    );
    expect(result.warnings).not.toContain(
      "Preserved the Asis CLI and its Windows PATH entry so you can resolve the errors and retry uninstall.",
    );
    expect(fixture.commandCalls[1]?.env).toEqual({
      PLANNOTATOR_UNINSTALL_ORIGINAL_PATH:
        `C:\\Before;${dirname(currentExe)};C:\\After;;`,
    });
  });
});

describe("the Inbox's agent connections (inbox-agents.ts)", () => {
  const cursorFile = (fixture: Fixture) => join(fixture.homeDir, ".cursor", "mcp.json");
  const ours = { command: "/old/bin/plannotator", args: ["inbox", "mcp"] };

  function seed(fixture: Fixture): void {
    writeJson(cursorFile(fixture), { mcpServers: { mine: { command: "x" }, "plannotator-inbox": ours } });
    writeJson(join(fixture.dataDir, "inbox", "agents.json"), {
      v: 1,
      agents: { cursor: { state: "added", reach: "mcp", path: cursorFile(fixture), command: ["/old/bin/plannotator", "inbox", "mcp"], at: "2026-10-12T00:00:00.000Z" } },
    });
  }

  test("--dry-run lists the entry and changes nothing", async () => {
    const fixture = createFixture();
    seed(fixture);
    const result = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    expect(result.planned).toContain(`MCP server plannotator-inbox from Cursor (${join("~", ".cursor", "mcp.json")}, that entry only)`);
    expect((readJson(cursorFile(fixture)).mcpServers as Record<string, unknown>)["plannotator-inbox"]).toEqual(ours);
  });

  test("a plain uninstall removes the entry, keeps the person's others, and forgets the record", async () => {
    const fixture = createFixture();
    seed(fixture);
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.removed).toContain(`MCP server plannotator-inbox from Cursor (${join("~", ".cursor", "mcp.json")}, that entry only)`);
    expect(readJson(cursorFile(fixture)).mcpServers).toEqual({ mine: { command: "x" } });
    expect((readJson(join(fixture.dataDir, "inbox", "agents.json")).agents as Record<string, unknown>).cursor).toBeUndefined();
  });

  test("Plannotator's trusted-sender token in Qwen Code is revoked through qwen before the data goes (also with --purge); --dry-run only lists it", async () => {
    const fixture = createFixture();
    const trust = join(fixture.dataDir, "inbox", "qwen-trust.json");
    writeJson(trust, { v: 1, home: join(fixture.homeDir, ".qwen"), id: "c_0a1b2c3d", token: `qpc_${"ab".repeat(32)}`, created_at: "2026-10-27T00:00:00.000Z" });
    const describe = "Plannotator's trusted-sender token in Qwen Code (qwen sessions controllers remove c_0a1b2c3d)";
    const environment = { ...fixture.environment, which: (command: string) => (command === "qwen" ? "/fake/qwen" : null) };

    const dry = await runPlannotatorUninstall({ purge: false, dryRun: true }, environment);
    expect(dry.planned).toContain(describe);
    expect(fixture.commandCalls.filter((call) => call.command === "/fake/qwen")).toEqual([]);
    expect(existsSync(trust)).toBe(true);

    const result = await runPlannotatorUninstall({ purge: true, dryRun: false }, environment);
    expect(result.removed).toContain(describe);
    expect(fixture.commandCalls.filter((call) => call.command === "/fake/qwen").map((call) => call.args)).toEqual([["sessions", "controllers", "remove", "c_0a1b2c3d"]]);
  });

  test("a connected Hermes Agent plugin is left to Hermes and uninstall names the one command that removes it and its switch, without running hermes", async () => {
    const fixture = createFixture();
    const hermesConfig = join(fixture.homeDir, ".hermes", "config.yaml");
    writeText(hermesConfig, "plugins:\n  entries:\n    plannotator:\n      allow_gateway_injection: true\n");
    writeText(join(fixture.homeDir, ".hermes", "plugins", "plannotator", "plugin.yaml"), "name: plannotator\nhomepage: https://github.com/backnotprop/plannotator/tree/main/apps/hermes-plugin\n");
    const environment = { ...fixture.environment, which: (command: string) => (command === "hermes" ? "/fake/hermes" : null) };

    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, environment);
    expect(result.warnings.filter((line) => line.includes("`hermes plugins remove plannotator`"))).toHaveLength(1);
    expect(fixture.commandCalls.filter((call) => call.command === "/fake/hermes")).toEqual([]);
    expect(readFileSync(hermesConfig, "utf8")).toContain("allow_gateway_injection: true");
  });

  test.skipIf(process.getuid?.() === 0)("a grant Qwen will not revoke while the data folder can't be written: the uninstall still removes the binary, and says so", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    writeOwnedBinary(fixture, binary);
    const inbox = join(fixture.dataDir, "inbox");
    writeJson(join(inbox, "qwen-trust.json"), { v: 1, home: join(fixture.homeDir, ".qwen"), id: "c_0a1b2c3d", token: `qpc_${"ab".repeat(32)}`, created_at: "2026-10-27T00:00:00.000Z" });
    const environment = {
      ...fixture.environment,
      which: (command: string) => (command === "qwen" ? "/fake/qwen" : null),
      runCommand: async (command: string, args: string[], env?: Record<string, string>) => {
        fixture.commandCalls.push({ command, args, env });
        return command === "/fake/qwen" ? { exitCode: 1, timedOut: false, stdout: "", stderr: "Error: could not write" } : { exitCode: 0, timedOut: false, stdout: "" };
      },
    };
    chmodSync(inbox, 0o500);
    try {
      const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, environment);
      expect(result.warnings.join("\n")).toContain("qwen sessions controllers remove c_0a1b2c3d");
      expect(existsSync(binary)).toBe(false);
    } finally {
      chmodSync(inbox, 0o700);
    }
  });

  test("an agent with one entry left (of two a move left) keeps its whole record, so the next uninstall tries again", async () => {
    const fixture = createFixture();
    const stray = join(fixture.homeDir, "elsewhere", "mcp.json");
    writeJson(stray, { mcpServers: { "plannotator-inbox": ours } });
    // Its own entry cannot go: the key is there twice, which Plannotator never cuts around (on every platform,
    // unlike a read-only folder, which Windows ignores). The other one can.
    const twice = `{\n  "mcpServers": {\n    "plannotator-inbox": ${JSON.stringify(ours)},\n    "plannotator-inbox": ${JSON.stringify(ours)}\n  }\n}\n`;
    writeText(cursorFile(fixture), twice);
    const record = {
      state: "added",
      reach: "mcp",
      path: cursorFile(fixture),
      command: ["/old/bin/plannotator", "inbox", "mcp"],
      strays: [{ path: stray, command: ["/old/bin/plannotator", "inbox", "mcp"] }],
      at: "2026-10-12T00:00:00.000Z",
    };
    writeJson(join(fixture.dataDir, "inbox", "agents.json"), { v: 1, agents: { cursor: record } });
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(readJson(stray).mcpServers).toEqual({});
    expect(readFileSync(cursorFile(fixture), "utf8")).toBe(twice);
    expect(result.warnings.some((warning) => warning.startsWith("Could not remove MCP server plannotator-inbox from Cursor"))).toBe(true);
    expect((readJson(join(fixture.dataDir, "inbox", "agents.json")).agents as Record<string, unknown>).cursor).toEqual(record);
  });

  test("the notes: only the marked section, from a file the record no longer names too", async () => {
    const fixture = createFixture();
    const note = [
      "<!-- plannotator-inbox:start v1 · added by Plannotator. Remove it in the Inbox's Settings or with `plannotator uninstall` -->",
      "## Plannotator Inbox",
      "<!-- plannotator-inbox:end -->",
    ].join("\n");
    writeText(join(fixture.homeDir, ".codex", "AGENTS.md"), `Mine.\n\n${note}\n`);
    const dry = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    expect(dry.planned).toContain(`Note for Codex (${join("~", ".codex", "AGENTS.md")}, marked section only; you edited it)`);
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.removed).toContain(`Note for Codex (${join("~", ".codex", "AGENTS.md")}, marked section only; you edited it)`);
    expect(readFileSync(join(fixture.homeDir, ".codex", "AGENTS.md"), "utf8")).toBe("Mine.\n");
  });

  test("with no record (agents.json lost), an entry that runs this binary is named once and left, never removed, and the binary still goes", async () => {
    const fixture = createFixture();
    const installed = join(fixture.homeDir, ".local", "bin", "asis");
    writeOwnedBinary(fixture, installed);
    const entry = { command: installed, args: ["inbox", "mcp"] };
    writeJson(cursorFile(fixture), { mcpServers: { "plannotator-inbox": entry } });
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, { ...fixture.environment, execPath: installed });
    expect(result.ok).toBe(true);
    expect(result.warnings.filter((warning) => warning.includes("plannotator-inbox"))).toEqual([
      `Skipped: Cursor's "plannotator-inbox" in ${join("~", ".cursor", "mcp.json")} runs this Plannotator, but no record says Plannotator added it, so it may be yours (to remove it, delete that entry by hand).`,
    ]);
    expect(readJson(cursorFile(fixture)).mcpServers).toEqual({ "plannotator-inbox": entry });
    expect(existsSync(installed)).toBe(false);
  });

  test("an entry that runs something else now is named and left", async () => {
    const fixture = createFixture();
    seed(fixture);
    writeJson(cursorFile(fixture), { mcpServers: { "plannotator-inbox": { command: "theirs" } } });
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.warnings).toContain(`Skipped: Cursor's "plannotator-inbox" now runs something else (changed by hand), so it is yours.`);
    expect(readJson(cursorFile(fixture)).mcpServers).toEqual({ "plannotator-inbox": { command: "theirs" } });
  });
});

describe("hooks that still run Asis keep the CLI", () => {
  test.each([
    "asis\nimprove-context",
    "asis\rimprove-context",
    "ASIS_BROWSER=Safari asis",
    "ASIS_BROWSER=\"Google Chrome\" asis",
    "echo preflight && asis --browser Safari",
    "echo preflight;asis",
  ])("preserves composite hook and blocks removal: %s", async (command) => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const file = join(fixture.homeDir, ".claude", "settings.json");
    writeOwnedBinary(fixture, binary);
    const config = { hooks: { PreToolUse: [{ matcher: "EnterPlanMode", hooks: [{ type: "command", command }] }] } };
    writeJson(file, config);
    for (const dryRun of [true, false]) {
      const result = await runPlannotatorUninstall({ purge: false, dryRun }, fixture.environment);
      expect(result.ok).toBe(false);
      expect(existsSync(binary)).toBe(true);
      expect(readJson(file)).toEqual(config);
      expect(result.errors.join("\n")).toContain(file);
      expect(result.errors.join("\n")).toContain("hooks.PreToolUse[0].hooks[0].command");
      expect(result.planned).not.toContain(binary);
    }
  });

  test.each([
    "echo asis",
    "echo 'preflight && asis'",
    'echo "preflight; asis"',
    "echo preflight # asis; asis",
  ])("does not claim a command that only mentions Asis: %s", async (command) => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const file = join(fixture.homeDir, ".claude", "settings.json");
    writeOwnedBinary(fixture, binary);
    const config = { hooks: { PermissionRequest: [{ matcher: "ExitPlanMode", hooks: [{ type: "command", command }] }] } };
    writeJson(file, config);
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
    expect(readJson(file)).toEqual(config);
  });

  test.each(["asis review", "asis --custom-option"])("dry-run reports preserved hook blocker: %s", async (command) => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const file = join(fixture.homeDir, ".gemini", "settings.json");
    writeOwnedBinary(fixture, binary);
    writeJson(file, { hooks: { BeforeTool: [{ matcher: "exit_plan_mode", hooks: [
      { type: "command", command: "asis --browser Safari" },
      { type: "command", command },
    ] }] } });
    const before = snapshotTree(fixture.homeDir);
    const result = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain(file);
    expect(result.errors.join("\n")).toContain("hooks.BeforeTool[0].hooks[0].command");
    expect(result.planned).not.toContain(binary);
    expect(snapshotTree(fixture.homeDir)).toEqual(before);
  });

  test("dry-run reports original entry indices after other matcher entries are removed", async () => {
    const fixture = createFixture();
    const file = join(fixture.homeDir, ".claude", "settings.json");
    const config = { hooks: { PreToolUse: [
      { matcher: "EnterPlanMode", hooks: [{ type: "command", command: "asis improve-context" }] },
      { matcher: "Bash", hooks: [{ type: "command", command: "asis review" }] },
    ] } };
    writeJson(file, config);
    const result = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("hooks.PreToolUse[1].hooks[0].command");
    expect(readJson(file)).toEqual(config);
  });

  test("Vibe dry-run reports the surviving hook's index after removal", async () => {
    const fixture = createFixture();
    const file = join(fixture.homeDir, ".vibe", "hooks.toml");
    const content = '# >>> asis-managed-vibe-hooks\n[[hooks]]\ncommand = "asis"\n# <<< asis-managed-vibe-hooks\n[[hooks]]\ncommand = "asis review"\n';
    writeText(file, content);
    const result = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("hooks[0].command");
    expect(readFileSync(file, "utf8")).toBe(content);
  });

  test("two surviving hooks in one file are one error naming both", async () => {
    const fixture = createFixture();
    const file = join(fixture.homeDir, ".claude", "settings.json");
    writeJson(file, { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [
      { type: "command", command: "asis review" },
      { type: "command", command: "asis annotate" },
    ] }] } });
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    const about = result.errors.filter((error) => error.includes(file));
    expect(about).toHaveLength(1);
    expect(about[0]).toContain("hooks.PreToolUse[0].hooks[0].command, hooks.PreToolUse[0].hooks[1].command");
  });

  test("an unquoted install path with spaces is still Asis's own hook", async () => {
    const fixture = createFixture();
    const homeDir = join(fixture.root, "my home");
    const binary = join(homeDir, ".local", "bin", "asis");
    const file = join(homeDir, ".codex", "hooks.json");
    writeOwnedBinary(fixture, binary, "#!/bin/sh\necho asis\n", { homeDir });
    writeJson(file, { hooks: { Stop: [{ hooks: [{ type: "command", command: binary }] }] } });
    recordAsisEntry(fixture, file, "hook-file", `codex-hooks:${file}`, {
      origin: "created",
      command: binary,
      overrides: { homeDir },
    });
    const environment = { ...fixture.environment, homeDir };

    const dry = await runPlannotatorUninstall({ purge: false, dryRun: true }, environment);
    expect(dry.ok).toBe(true);
    expect(dry.planned).toContain(file);

    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, environment);
    expect(result.ok).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(binary)).toBe(false);
  });

  test("a real run names a surviving hook beside another blocker, in the same run", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const cursor = join(fixture.homeDir, ".cursor", "mcp.json");
    const settings = join(fixture.homeDir, ".claude", "settings.json");
    writeOwnedBinary(fixture, binary);
    writeText(cursor, "{broken");
    writeJson(settings, { hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "asis annotate-last" }] }] } });
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.ok).toBe(false);
    expect(existsSync(binary)).toBe(true);
    expect(result.errors).toEqual([
      `Could not read Cursor's ${cursor}: it is not plain JSON. Asis did not change it. To continue, fix that (or put back a working copy of the file), then run \`asis uninstall\` again.`,
      `Claude Code's ${settings} still runs asis at hooks.PreToolUse[0].hooks[0].command. Asis removes only the hooks it installs exactly as it wrote them, so it did not change this one. To continue, remove only that hook (keep the rest of the file), then run \`asis uninstall\` again.`,
    ]);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a settings.json uninstall could not rewrite is one error, not also a surviving-hook one", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const settings = join(fixture.homeDir, ".claude", "settings.json");
    writeOwnedBinary(fixture, binary);
    writeJson(settings, { hooks: { PermissionRequest: [{ matcher: "ExitPlanMode", hooks: [{ type: "command", command: "asis" }] }] } });
    chmodSync(settings, 0o444);
    try {
      const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
      expect(result.ok).toBe(false);
      expect(existsSync(binary)).toBe(true);
      const about = result.errors.filter((error) => error.includes(settings));
      expect(about).toHaveLength(1);
      expect(about[0]).toStartWith(`Could not update ${settings}:`);
    } finally { chmodSync(settings, 0o644); }
  });
});

describe("plannotator-inbox entries no record says Asis added", () => {
  test.each([true, false])("one that runs the installed CLI is named with how to remove it, and never keeps the CLI, dryRun=%s", async (dryRun) => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const file = join(fixture.homeDir, ".cursor", "mcp.json");
    const entry = { command: binary, args: ["inbox", "mcp"] };
    const config = { mcpServers: { "plannotator-inbox": entry, mine: { command: "user-server" } } };
    writeOwnedBinary(fixture, binary);
    writeJson(file, config);
    const result = await runPlannotatorUninstall({ purge: false, dryRun }, fixture.environment);
    expect(result.ok).toBe(true);
    expect(result.warnings.filter((warning) => warning.includes("plannotator-inbox"))).toEqual([
      `Skipped: Cursor's "plannotator-inbox" in ${join("~", ".cursor", "mcp.json")} runs asis and will fail to start once it is gone, but uninstall could not tell that asis added it, so it is left (to remove it, delete that entry by hand).`,
    ]);
    expect(existsSync(binary)).toBe(dryRun);
    expect(readJson(file)).toEqual(config);
  });

  test.each([false, true])("Claude Code's in ~/.claude.json points to `claude mcp remove`, config override=%s", async (override) => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const directory = override ? join(fixture.root, "claude-custom") : fixture.homeDir;
    const file = join(directory, ".claude.json");
    const config = { mcpServers: { "plannotator-inbox": { command: binary, args: ["inbox", "mcp"] } }, projects: { mine: {} } };
    writeOwnedBinary(fixture, binary); writeJson(file, config);
    const environment = { ...fixture.environment, env: override ? { CLAUDE_CONFIG_DIR: directory } : {} };
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, environment);
    expect(result.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
    const named = result.warnings.filter((warning) => warning.includes("plannotator-inbox"));
    expect(named).toHaveLength(1);
    expect(named[0]).toContain("Claude Code's");
    expect(named[0]).toContain("run `claude mcp remove plannotator-inbox -s user`");
    expect(readJson(file)).toEqual(config);
  });

  test("source-run uninstall does not claim a user-owned Bun MCP entry", async () => {
    const fixture = createFixture({ execPath: process.execPath });
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const file = join(fixture.homeDir, ".cursor", "mcp.json");
    const config = { mcpServers: { "plannotator-inbox": { command: process.execPath, args: ["unrelated-server.ts"] } } };
    writeOwnedBinary(fixture, binary); writeJson(file, config);
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.ok).toBe(true); expect(existsSync(binary)).toBe(false);
    expect(result.warnings.filter((warning) => warning.includes("plannotator-inbox"))).toEqual([]);
    expect(readJson(file)).toEqual(config);
  });

  test.each([false, true])("a Cursor mcp.json with a comment and a trailing comma never keeps the CLI, with the entry=%s", async (withEntry) => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const file = join(fixture.homeDir, ".cursor", "mcp.json");
    const entry = withEntry ? `\n    "plannotator-inbox": { "command": ${JSON.stringify(binary)}, "args": ["inbox", "mcp"] },` : "";
    const content = `{\n  // mine\n  "mcpServers": {${entry}\n    "mine": { "command": "user-server" },\n  },\n}\n`;
    writeOwnedBinary(fixture, binary);
    writeText(file, content);
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
    expect(result.warnings.filter((warning) => warning.includes("plannotator-inbox"))).toEqual(withEntry ? [
      `Skipped: Cursor's "plannotator-inbox" in ${join("~", ".cursor", "mcp.json")} runs asis and will fail to start once it is gone, but uninstall could not tell that asis added it, so it is left (to remove it, delete that entry by hand).`,
    ] : []);
    expect(readFileSync(file, "utf8")).toBe(content);
  });
});

describe("configs uninstall cannot read keep the CLI", () => {
  test("a malformed Claude Code settings.json is reported once, with what to do", async () => {
    const fixture = createFixture({ which: () => "/fake/claude" });
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const file = join(fixture.homeDir, ".claude", "settings.json");
    writeOwnedBinary(fixture, binary);
    writeText(file, '{ "enabledPlugins": ');
    for (const dryRun of [true, false]) {
      const result = await runPlannotatorUninstall({ purge: false, dryRun }, fixture.environment);
      expect(result.ok).toBe(false);
      expect(result.errors.filter((error) => error.includes(file))).toEqual([
        `Preserved ${file}: it is not strict JSON, so managed Claude Code hooks cannot be classified safely. Manual cleanup: Make ${file} a readable, writable strict JSON object. Remove only Asis command hooks from hooks.PermissionRequest entries whose matcher is "ExitPlanMode", hooks.PreToolUse entries whose matcher is "EnterPlanMode", and Asis t3-hook commands in Bash entries, then save the file. Then rerun \`asis uninstall\`.`,
      ]);
      expect(fixture.commandCalls).toEqual([]);
      expect(existsSync(binary)).toBe(true);
      expect(readFileSync(file, "utf8")).toBe('{ "enabledPlugins": ');
    }
  });

  test("an agent's MCP config that cannot be read is named with its tool, and a fixed one lets the CLI go", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const file = join(fixture.homeDir, ".cursor", "mcp.json");
    writeOwnedBinary(fixture, binary);
    writeText(file, "{ mcpServers: {} }");
    const blocked = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(blocked.ok).toBe(false);
    expect(existsSync(binary)).toBe(true);
    expect(blocked.errors).toEqual([
      `Could not read Cursor's ${file}: it is not plain JSON. Asis did not change it. To continue, fix that (or put back a working copy of the file), then run \`asis uninstall\` again.`,
    ]);
    writeJson(file, { mcpServers: {} });
    const retry = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(retry.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
  });

  test("~/.claude.json over the Inbox's size cap is still checked, and never keeps the CLI for its size", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const file = join(fixture.homeDir, ".claude.json");
    writeOwnedBinary(fixture, binary);
    const history = "x".repeat(33 * 1024 * 1024);
    writeText(file, JSON.stringify({ projects: { "/work": { history } } }));
    const none = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    expect(none.ok).toBe(true);
    expect(none.errors).toEqual([]);

    writeText(file, JSON.stringify({ mcpServers: { "plannotator-inbox": { command: binary, args: ["inbox", "mcp"] } }, projects: { "/work": { history } } }));
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
    expect(result.warnings.filter((warning) => warning.includes("plannotator-inbox"))).toHaveLength(1);
    expect(result.warnings.join("\n")).toContain("run `claude mcp remove plannotator-inbox -s user`");
  });

  test("another agent's file over the Inbox's 1 MiB cap is read and checked like any other", async () => {
    const fixture = createFixture();
    const file = join(fixture.homeDir, ".cursor", "mcp.json");
    writeText(file, JSON.stringify({ mcpServers: { "plannotator-inbox": { command: "asis", args: ["inbox", "mcp"] } }, pad: "x".repeat(1024 * 1024) }));
    const result = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    expect(result.ok).toBe(true);
    expect(result.warnings.filter((warning) => warning.includes("plannotator-inbox"))).toEqual([
      `Skipped: Cursor's "plannotator-inbox" in ${join("~", ".cursor", "mcp.json")} runs asis and will fail to start once it is gone, but uninstall could not tell that asis added it, so it is left (to remove it, delete that entry by hand).`,
    ]);
  });

  test("a big agent file without \"plannotator-inbox\" is not parsed, so it never keeps the CLI", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    writeOwnedBinary(fixture, binary);
    const claude = join(fixture.homeDir, ".claude.json");
    const cursor = join(fixture.homeDir, ".cursor", "mcp.json");
    mkdirSync(dirname(cursor), { recursive: true });
    writeFileSync(claude, Buffer.alloc(2 * 1024 * 1024, 0xff));
    writeFileSync(cursor, `{ "pad": "${"x".repeat(2 * 1024 * 1024)}", broken`);
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
  });

  test("a big file whose entry straddles the search's 1 MiB chunks is still named", async () => {
    const fixture = createFixture();
    const file = join(fixture.homeDir, ".cursor", "mcp.json");
    const head = '{"pad":"';
    const middle = '","mcpServers":{"';
    const pad = "x".repeat(1024 * 1024 + 8 - head.length - middle.length);
    writeText(file, `${head}${pad}${middle}plannotator-inbox":{"command":"asis","args":["inbox","mcp"]}}}`);
    expect(readFileSync(file, "utf8").indexOf("plannotator-inbox")).toBe(1024 * 1024 + 8);
    const result = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    expect(result.ok).toBe(true);
    expect(result.warnings.filter((warning) => warning.includes("plannotator-inbox"))).toHaveLength(1);
  });

  test("an agent file over 64 MiB that has \"plannotator-inbox\" is not read, is named, and never keeps the CLI", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const file = join(fixture.homeDir, ".claude.json");
    writeOwnedBinary(fixture, binary);
    writeText(file, '{"mcpServers":{"plannotator-inbox":{"command":"asis","args":["inbox","mcp"]}}}');
    truncateSync(file, 65 * 1024 * 1024);
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(existsSync(binary)).toBe(false);
    expect(result.warnings.filter((warning) => warning.includes("plannotator-inbox"))).toEqual([
      `Skipped: Claude Code's ${join("~", ".claude.json")} has the text "plannotator-inbox" but is larger than 64 MiB, so uninstall did not read it. If it has a "plannotator-inbox" entry that runs asis, that entry will fail to start once asis is gone (to remove it, run \`claude mcp remove plannotator-inbox -s user\`).`,
    ]);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0).each([
    ["Codex", [".codex", "config.toml"], "[features]\nhooks = true\n"],
    ["Codex", [".codex", "hooks.json"], "{}"],
    ["Gemini CLI", [".gemini", "settings.json"], "{}"],
  ] as const)("%s's %j it cannot read names the file, the tool and what to do", async (owner, parts, content) => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const file = join(fixture.homeDir, ...parts);
    writeOwnedBinary(fixture, binary);
    writeText(file, content);
    chmodSync(file, 0o000);
    try {
      for (const dryRun of [true, false]) {
        const result = await runPlannotatorUninstall({ purge: false, dryRun }, fixture.environment);
        expect(result.ok).toBe(false);
        expect(existsSync(binary)).toBe(true);
        expect(result.errors).toEqual([
          `Could not read ${owner}'s ${file}: permission denied. Asis did not change it. To continue, fix that (or put back a working copy of the file), then run \`asis uninstall\` again.`,
        ]);
      }
    } finally { chmodSync(file, 0o644); }
  });

  test("a real run leaves a Vibe hooks.toml it cannot parse exactly as it was, managed block included", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const file = join(fixture.homeDir, ".vibe", "hooks.toml");
    const content = '[[hooks]]\nname = "mine"\ncommand = "unterminated\n# >>> asis-managed-vibe-hooks\n[[hooks]]\ncommand = "asis"\n# <<< asis-managed-vibe-hooks\n';
    writeOwnedBinary(fixture, binary);
    writeText(file, content);
    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.ok).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(content);
    expect(result.removed.some((item) => item.includes(file))).toBe(false);
    expect(result.errors.filter((error) => error.includes(file))).toHaveLength(1);
    expect(existsSync(binary)).toBe(true);
  });

  test("a Vibe hooks.toml that is not valid TOML says what is wrong", async () => {
    const fixture = createFixture();
    const file = join(fixture.homeDir, ".vibe", "hooks.toml");
    const content = '[[hooks]]\nname = "mine"\ncommand = "unterminated\n';
    writeText(file, content);
    const result = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toStartWith(`Could not read Mistral Vibe's ${file}: it is not valid TOML (Unterminated string`);
    expect(result.errors[0]).toContain("Asis did not change it. To continue, fix that");
    expect(readFileSync(file, "utf8")).toBe(content);
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("inaccessible hook target blocks removal instead of appearing missing", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const targetDirectory = join(fixture.root, "inaccessible");
    const target = join(targetDirectory, "hooks.toml");
    const file = join(fixture.homeDir, ".vibe", "hooks.toml");
    writeOwnedBinary(fixture, binary); writeText(target, '[[hooks]]\ncommand = "asis"\n');
    mkdirSync(dirname(file), { recursive: true }); symlinkSync(target, file);
    chmodSync(targetDirectory, 0o000);
    try {
      expect(existsSync(file)).toBe(false);
      for (const dryRun of [true, false]) {
        const result = await runPlannotatorUninstall({ purge: false, dryRun }, fixture.environment);
        expect(result.ok).toBe(false);
        expect(existsSync(binary)).toBe(true);
        expect(result.errors).toEqual([
          `Could not read Mistral Vibe's ${file}: permission denied. Asis did not change it. To continue, fix that (or put back a working copy of the file), then run \`asis uninstall\` again.`,
        ]);
        expect(result.planned).not.toContain(binary);
      }
    } finally { chmodSync(targetDirectory, 0o755); }
  });
});

describe("Qwen Code", () => {
  function writeQwenInstall(fixture: Fixture, qwenDir: string, overrides?: Partial<UninstallEnvironment>): void {
    writeJson(join(qwenDir, "extensions", "plannotator", "qwen-extension.json"), { name: "plannotator", version: "1.0.0" });
    for (const skill of ["asis-review", "asis-annotate", "asis-last"]) {
      writeOwnedSkill(fixture, join(qwenDir, "skills", skill), "# Asis Qwen skill\n", overrides);
    }
    writeText(join(qwenDir, "skills", "plannotator-review", "SKILL.md"), "upstream");
    writeText(join(qwenDir, "skills", "my-own-skill", "SKILL.md"));
  }

  test("removes Asis skills while preserving upstream Plannotator extension and user skills without running qwen", async () => {
    const fixture = createFixture();
    const qwenDir = join(fixture.homeDir, ".qwen");
    writeQwenInstall(fixture, qwenDir);

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      { ...fixture.environment, which: (command) => (command === "qwen" ? "/fake/qwen" : null) },
    );

    expect(result.ok).toBe(true);
    expect(fixture.commandCalls).toEqual([]);
    for (const skill of ["asis-review", "asis-annotate", "asis-last"]) {
      expect(existsSync(join(qwenDir, "skills", skill))).toBe(false);
    }
    expect(existsSync(join(qwenDir, "extensions", "plannotator", "qwen-extension.json"))).toBe(true);
    expect(existsSync(join(qwenDir, "skills", "plannotator-review", "SKILL.md"))).toBe(true);
    expect(existsSync(join(qwenDir, "skills", "my-own-skill", "SKILL.md"))).toBe(true);
  });

  test("QWEN_HOME with a leading ~ resolves Qwen skills directory", async () => {
    const fixture = createFixture();
    const qwenDir = join(fixture.homeDir, "qwen-home");
    writeQwenInstall(fixture, qwenDir, { env: { QWEN_HOME: "~/qwen-home" } });

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      { ...fixture.environment, env: { QWEN_HOME: "~/qwen-home" } },
    );

    expect(result.ok).toBe(true);
    expect(existsSync(join(qwenDir, "skills", "asis-last"))).toBe(false);
    expect(existsSync(join(qwenDir, "extensions", "plannotator", "qwen-extension.json"))).toBe(true);
  });

  test("removes the leftover qwen-code staging folder in a dedicated Asis data directory while keeping config.json", async () => {
    const fixture = createFixture();
    const asisDataDir = join(fixture.homeDir, ".asis");
    const qwenDir = join(fixture.homeDir, ".qwen");
    writeQwenInstall(fixture, qwenDir);
    writeJson(join(asisDataDir, "qwen-code", "extension", "qwen-extension.json"), { name: "asis", version: "1.0.0" });
    writeText(join(asisDataDir, "config.json"), '{"theme":"dark"}\n');

    const result = await runPlannotatorUninstall(
      { purge: false, dryRun: false },
      { ...fixture.environment, dataDir: asisDataDir },
    );

    expect(result.ok).toBe(true);
    expect(existsSync(join(asisDataDir, "qwen-code"))).toBe(false);
    expect(existsSync(join(asisDataDir, "config.json"))).toBe(true);
  });
});

describe("R1 re-review regressions (B1, B2, B3-c, Codex empty Stop)", () => {
  test.skipIf(process.platform === "win32" || process.getuid?.() === 0).each(["Gemini", "Vibe"])(
    "B1: %s shared config has dry-run parity when read-only and after removing a hook",
    async (owner) => {
      const fixture = createFixture();
      const binary = join(fixture.homeDir, ".local", "bin", "asis");
      writeOwnedBinary(fixture, binary);
      const gemini = owner === "Gemini";
      const file = gemini
        ? join(fixture.homeDir, ".gemini", "settings.json")
        : join(fixture.homeDir, ".vibe", "hooks.toml");
      for (const readOnly of [true, false]) {
        const mode = readOnly ? 0o444 : 0o600;
        if (existsSync(file)) chmodSync(file, 0o644);
        if (gemini) {
          const hooks = [{ type: "command", command: binary }];
          if (!readOnly) hooks.push({ type: "command", command: "asis review" });
          writeJson(file, { description: "keep", hooks: { BeforeTool: [{ matcher: "exit_plan_mode", hooks }] } });
        } else {
          const userConfig = readOnly ? '[[hooks]]\ncommand = "other"\n' : '[[hooks]]\ncommand = "asis review"\n';
          writeText(file, `# >>> asis-managed-vibe-hooks\n[[hooks]]\ncommand = "${binary}"\n# <<< asis-managed-vibe-hooks\n${userConfig}`);
        }
        recordAsisEntry(fixture, file, "shared-config", gemini ? `gemini-settings:${file}` : `vibe-hooks:${file}`, {
          origin: "shared",
          command: binary,
        });
        const original = readFileSync(file, "utf8");
        chmodSync(file, mode);
        const dry = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
        expect(readFileSync(file, "utf8")).toBe(original);
        const real = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
        expect(dry.ok).toBe(false);
        expect(dry.ok).toBe(real.ok);
        expect(dry.errors).toEqual(real.errors);
        expect(dry.planned).not.toContain(binary);
        expect(existsSync(binary)).toBe(true);
        expect(statSync(file).mode & 0o777).toBe(mode);
        if (readOnly) {
          expect(dry.errors.join("\n")).toContain(`Could not update ${file}`);
          expect(dry.planned.join("\n")).not.toContain(file);
          expect(readFileSync(file, "utf8")).toBe(original);
        } else {
          expect(dry.errors.join("\n")).toContain(gemini ? "hooks.BeforeTool[0].hooks[0].command" : "hooks[0].command");
          expect(readFileSync(file, "utf8")).not.toContain(binary);
        }
      }
    },
  );

  test("B1: isolated Gemini settings chmod 0o600 drift keeps exact dry-run parity and omits binary from dry.planned", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const geminiSettings = join(fixture.homeDir, ".gemini", "settings.json");
    writeOwnedBinary(fixture, binary);
    writeJson(geminiSettings, {
      hooks: {
        BeforeTool: [{ matcher: "exit_plan_mode", hooks: [{ type: "command", command: binary, timeout: 345600 }] }],
      },
      experimental: { plan: true },
    });
    recordAsisEntry(fixture, geminiSettings, "hook-file", `gemini-settings:${geminiSettings}`, {
      origin: "created",
      command: binary,
    });
    chmodSync(geminiSettings, 0o600);

    const dry = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    const real = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);

    expect(dry.ok).toBe(false);
    expect(real.ok).toBe(false);
    expect(dry.ok).toBe(real.ok);
    expect(dry.errors).toEqual(real.errors);
    expect(dry.planned).not.toContain(binary);
    expect(existsSync(binary)).toBe(true);
    expect(existsSync(geminiSettings)).toBe(true);
  });

  test("B1: isolated Vibe hooks.toml chmod 0o600 drift keeps exact dry-run parity and omits binary from dry.planned", async () => {
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    const vibeHooks = join(fixture.homeDir, ".vibe", "hooks.toml");
    writeOwnedBinary(fixture, binary);
    writeText(
      vibeHooks,
      `# >>> asis-managed-vibe-hooks\n[[hooks]]\ncommand = "${binary}"\n# <<< asis-managed-vibe-hooks\n`,
    );
    recordAsisEntry(fixture, vibeHooks, "hook-file", `vibe-hooks:${vibeHooks}`, {
      origin: "created",
      command: binary,
    });
    chmodSync(vibeHooks, 0o600);

    const dry = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    const real = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);

    expect(dry.ok).toBe(false);
    expect(real.ok).toBe(false);
    expect(dry.ok).toBe(real.ok);
    expect(dry.errors).toEqual(real.errors);
    expect(dry.planned).not.toContain(binary);
    expect(existsSync(binary)).toBe(true);
    expect(existsSync(vibeHooks)).toBe(true);
  });

  test("B2: RecordedHookRef from Codex Stop never authorizes removal in Claude or Gemini, and unquoted spaces never truncate to prefix", async () => {
    const codexHooks = "/tmp/home/.codex/hooks.json";
    const claudeSettings = "/tmp/home/.claude/settings.json";
    const geminiSettings = "/tmp/home/.gemini/settings.json";
    const customSpaceBin = "/opt/custom dir/asis";
    const context = {
      recordedHooks: [
        { path: codexHooks, command: customSpaceBin, event: "Stop" },
        { path: "/tmp/home/.codex/other.json", command: "/Users/Jane Doe/.local/bin/asis", event: "Stop" },
      ],
      recordedBinaries: [],
    };
    const stopSpec = { event: "Stop", suffix: "" } as const;
    const hook = { type: "command", command: customSpaceBin };
    expect(isManagedHook(hook, [], stopSpec, "linux", false, context)).toBe(false);
    expect(isManagedHook(hook, [], { ...stopSpec, matcher: "exit_plan_mode" }, "linux", false, {
      ...context,
      filePath: codexHooks,
    })).toBe(false);
    expect(isManagedHook(hook, [], stopSpec, "linux", false, {
      filePath: codexHooks,
      recordedHooks: [{ path: codexHooks, command: customSpaceBin, event: "Stop", matcher: "exit_plan_mode" }],
    })).toBe(false);

    expect(
      isManagedHook(
        { type: "command", command: customSpaceBin },
        ["/tmp/home/.local/bin/asis"],
        { event: "Stop", suffix: "" },
        "linux",
        false,
        { ...context, filePath: codexHooks },
      ),
    ).toBe(true);
    expect(
      isManagedHook(
        { type: "command", command: customSpaceBin },
        ["/tmp/home/.local/bin/asis"],
        { event: "PermissionRequest", matcher: "ExitPlanMode", suffix: "" },
        "linux",
        false,
        { ...context, filePath: claudeSettings },
      ),
    ).toBe(false);
    expect(
      isManagedHook(
        { type: "command", command: `${customSpaceBin} improve-context` },
        ["/tmp/home/.local/bin/asis"],
        { event: "PreToolUse", matcher: "EnterPlanMode", suffix: "improve-context" },
        "linux",
        false,
        { ...context, filePath: claudeSettings },
      ),
    ).toBe(false);
    expect(
      isManagedHook(
        { type: "command", command: customSpaceBin },
        ["/tmp/home/.local/bin/asis"],
        { event: "BeforeTool", matcher: "exit_plan_mode", suffix: "" },
        "linux",
        false,
        { ...context, filePath: geminiSettings },
      ),
    ).toBe(false);

    // Truncated unquoted prefix "/Users/Jane" must never treat an unrelated binary in "/Users/Jane/..." as asis.
    expect(
      remainingHookReferences(
        { hooks: { Stop: [{ hooks: [{ type: "command", command: "/Users/Jane/tool" }] }] } },
        ["/tmp/home/.local/bin/asis"],
        "linux",
        false,
        [],
        new Set(),
        context,
      ),
    ).toEqual([]);

    // End-to-end: Codex Stop recorded for customSpaceBin removes it from Codex Stop but preserves Claude & Gemini hooks.
    const fixture = createFixture();
    const binary = join(fixture.homeDir, ".local", "bin", "asis");
    writeOwnedBinary(fixture, binary);
    const realCodex = join(fixture.homeDir, ".codex", "hooks.json");
    const realClaude = join(fixture.homeDir, ".claude", "settings.json");
    const realGemini = join(fixture.homeDir, ".gemini", "settings.json");
    const unrelatedStop = { matcher: "custom", hooks: [hook] };
    writeJson(realCodex, { hooks: { Stop: [{ hooks: [{ ...hook, timeout: 345600 }] }, unrelatedStop] } });
    recordAsisEntry(fixture, realCodex, "shared-config", `codex-hooks:${realCodex}`, {
      origin: "shared",
      command: customSpaceBin,
    });
    writeJson(realClaude, {
      hooks: {
        PermissionRequest: [{ matcher: "ExitPlanMode", hooks: [{ type: "command", command: customSpaceBin }] }],
        PreToolUse: [{ matcher: "EnterPlanMode", hooks: [{ type: "command", command: `${customSpaceBin} improve-context` }] }],
      },
    });
    writeJson(realGemini, {
      hooks: {
        BeforeTool: [{ matcher: "exit_plan_mode", hooks: [{ type: "command", command: customSpaceBin }] }],
      },
    });

    const res = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(res.ok).toBe(false);
    expect(readJson(realCodex)).toEqual({ hooks: { Stop: [unrelatedStop] } });
    expect(readFileSync(realClaude, "utf8")).toContain(customSpaceBin);
    expect(readFileSync(realGemini, "utf8")).toContain(customSpaceBin);
  });

  test("B3-c: partial rewrite of initially created config journals origin 'shared' and clears stale manifest entry", async () => {
    const fixture = createFixture();
    const ownershipDir = resolveAsisOwnershipDir({
      platform: fixture.environment.platform,
      homeDir: fixture.homeDir,
      env: fixture.environment.env,
    });
    const geminiSettings = join(fixture.homeDir, ".gemini", "settings.json");
    const original = `${JSON.stringify({
      hooks: { BeforeTool: [{ matcher: "exit_plan_mode", hooks: [{ type: "command", command: "asis", timeout: 345600 }] }] },
      theme: "user-added",
    }, null, 2)}\n`;
    writeText(geminiSettings, original);
    recordAsisEntry(fixture, geminiSettings, "hook-file", `gemini-settings:${geminiSettings}`, {
      origin: "created",
      command: "asis",
    });

    const result = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(result.ok).toBe(true);
    expect(existsSync(geminiSettings)).toBe(true);
    expect(JSON.parse(readFileSync(geminiSettings, "utf8"))).toEqual({ theme: "user-added" });
    expect(readManifest(ownershipDir).status).toBe("missing");

    // Verify if uninstall crashed right after partial rewrite under origin "shared" journal, recovery cleans manifest cleanly.
    writeText(geminiSettings, original);
    recordAsisEntry(fixture, geminiSettings, "hook-file", `gemini-settings:${geminiSettings}`, {
      origin: "created",
      command: "asis",
    });
    const preEntry = readManifest(ownershipDir);
    expect(preEntry.status).toBe("valid");
    if (preEntry.status !== "valid") return;
    const entry = preEntry.manifest.entries[`gemini-settings:${geminiSettings}`]!;
    writeJson(geminiSettings, { theme: "user-added" });
    writeJson(getJournalPath(ownershipDir), {
      version: 1,
      id: "partial-crash",
      op: "remove",
      entryKey: entry.key,
      targetPath: geminiSettings,
      canonicalPath: entry.canonicalPath,
      kind: entry.kind,
      origin: "shared",
      preState: { existed: true, isSymlink: false, sha256: entry.sha256, mode: entry.mode },
      plannedEntry: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const postCrash = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);
    expect(postCrash.ok).toBe(true);
    expect(existsSync(getJournalPath(ownershipDir))).toBe(false);
    expect(readManifest(ownershipDir).status).toBe("missing");
  });

  test("Codex empty Stop entry [{ hooks: [] }] without Asis hooks preserves config.toml identically in dry-run and real run", async () => {
    const fixture = createFixture();
    const codexHooks = join(fixture.homeDir, ".codex", "hooks.json");
    const codexConfig = join(fixture.homeDir, ".codex", "config.toml");
    writeJson(codexHooks, { hooks: { Stop: [{ hooks: [] }] } });
    writeText(codexConfig, "[features]\nhooks = true\n");
    recordAsisEntry(fixture, codexConfig, "hook-file", `codex-config:${codexConfig}`, {
      origin: "created",
    });

    const dry = await runPlannotatorUninstall({ purge: false, dryRun: true }, fixture.environment);
    const real = await runPlannotatorUninstall({ purge: false, dryRun: false }, fixture.environment);

    expect(dry.ok).toBe(true);
    expect(real.ok).toBe(true);
    expect(dry.planned).not.toContain(codexConfig);
    expect(real.removed).not.toContain(codexConfig);
    expect(dry.preserved).toEqual(real.preserved);
    expect(existsSync(codexConfig)).toBe(true);
  });
});
