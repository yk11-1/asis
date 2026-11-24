/**
 * Plannotator uninstall lifecycle.
 *
 * The uninstaller removes only product-owned paths and recognizable managed
 * entries from shared host configuration. The default mode keeps local review
 * data. Purge removes the known Plannotator data inventory while preserving
 * unknown top-level entries rather than guessing that custom files are ours.
 */
import { childPath } from "@plannotator/shared/child-env";
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  normalize,
  parse,
  relative,
  resolve,
} from "node:path";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { ASIS_T3_SETTINGS_BACKUP_SUFFIX } from "@plannotator/shared/t3-hook-command";
import {
  executeWithJournal,
  inspectJournalRecovery,
  recoverOwnershipJournal,
  removeManifestEntries,
  resolveAsisOwnershipDir,
  unlinkManifestFileIfEmpty,
  verifyTargetForUninstall,
  writeAtomicFile,
  type ManifestReadResult,
  type OwnershipEntry,
  type OwnershipKind,
} from "./install-ownership";
import {
  isManagedHook,
  remainingHookReferences,
  type HookMatchContext,
  type ManagedHookSpec,
  type RecordedHookRef,
} from "./uninstall-hooks";
import { remainingInboxReferences } from "./uninstall-inbox-references";
import {
  type Unreadable,
} from "./uninstall-host-references";
import { describeFsError } from "./agent-files";
import { runningT3Workers, stopT3Workers } from "@plannotator/shared/t3-workers";
import { inboxStatus, readInboxRegistry, stopInbox } from "@plannotator/shared/inbox/registry";
import { takeDownInboxTailnet } from "./inbox-devices";
import { hasTailnetDoorRecord, readTailnetDoorRecord } from "./inbox-tailnet-door";
import { takeDownInboxTailscale } from "./inbox-tailscale";
import { inboxLoginItem } from "./inbox-scheduled-login";
import { agentHomeAllowed, forgetInboxAgents, planInboxAgentRemoval, type AgentEnvironment } from "./inbox-agents";
import { qwenTrustRemoval, type QwenRevokeResult } from "./inbox-qwen-trust";
import { hermesPluginInstalled } from "./inbox-hermes";
import { HERMES_PLUGIN_REMOVE } from "@plannotator/core/inbox-hermes";
import { planInboxNoteRemoval } from "./inbox-agent-notes";
import { INBOX_AGENT_LABELS, type InboxAgentId } from "@plannotator/core/inbox-types";
import {
  applyEdits,
  createScanner,
  findNodeAtLocation,
  parse as parseJsonc,
  parseTree,
  type ParseError,
} from "jsonc-parser";

const CORE_SKILLS = [
  "asis-review",
  "asis-annotate",
  "asis-last",
] as const;

const KNOWLEDGE_SKILLS = [
  "asis",
] as const;

const INBOX_SKILL = "asis-inbox";

const EXTRA_SKILLS = [
  "asis-compound",
  "asis-setup-goal",
  "asis-visual-explainer",
] as const;

const KIRO_SKILLS = [
  "asis-review",
  "asis-annotate",
  INBOX_SKILL,
  "asis",
  "asis-setup-goal",
  "asis-visual-explainer",
] as const;

const VIBE_SKILLS = [
  "asis-review",
  "asis-annotate",
  "asis-last",
  INBOX_SKILL,
  "asis",
] as const;

const QWEN_SKILLS = [
  "asis-review",
  "asis-annotate",
  "asis-last",
] as const;

const LEGACY_OPENCODE_COMMANDS = [
  "asis-review",
  "asis-annotate",
  "asis-last",
  INBOX_SKILL,
] as const;

export const PURGE_OWNED_TOP_LEVEL = [
  "plans",
  "history",
  "feedback",
  "inbox",
  "t3-code",
  "drafts",
  "review-progress",
  "active",
  "hooks",
  "compound",
  "sessions",
  "guides",
  "failed-comments",
  "semantic-diff",
  "migrations",
  "config.json",
  "state.json",
  "install-prefs",
  "review-skills.json",
  "vscode-ipc.json",
  "codex-review-debug.log",
  "codex-review-schema.json",
  "tour-schema.json",
  "guide-schema.json",
  "update-state.json",
  "update-result.json",
  "update.lock",
  "update.log",
  "update.log.1",
  "update-notes",
  "install-flags.json",
  "ping.json",
  "ping.lock",
] as const;

/**
 * Best-effort WM_SETTINGCHANGE broadcast that runs AFTER the registry write.
 *
 * `[Environment]::SetEnvironmentVariable(..., 'User')` performs this broadcast
 * itself, synchronously, per top-level window and without SMTO_ABORTIFHUNG, so
 * one orphaned or hung GUI process can stall it past the uninstaller's 15 s
 * command timeout and turn a completed PATH edit into a killed PowerShell and
 * exit 124. Here the broadcast is decoupled from the edit: SMTO_ABORTIFHUNG
 * (0x2) skips windows Windows already considers hung, the per-window timeout
 * is short, the whole thing is wrapped in try/catch, and the script exits 0
 * explicitly so nothing about the broadcast can reach the exit code.
 *
 * The DllImport attribute needs double quotes, which the `-Command` one-liners
 * avoid on purpose (the script travels as a single argv element on Windows),
 * so they are assembled from `[char]34` at runtime.
 */
const WINDOWS_PATH_BROADCAST_STATEMENTS = [
  "$q=[char]34",
  "$sig='[DllImport('+$q+'user32.dll'+$q+',CharSet=CharSet.Unicode)] public static extern IntPtr SendMessageTimeout(IntPtr hWnd,uint msg,UIntPtr wParam,string lParam,uint flags,uint timeout,out UIntPtr result);'",
  "try{Add-Type -Namespace Plannotator -Name PathBroadcast -MemberDefinition $sig; $r=[UIntPtr]::Zero; [void][Plannotator.PathBroadcast]::SendMessageTimeout([IntPtr]0xffff,0x1A,[UIntPtr]::Zero,'Environment',0x2,1000,[ref]$r)}catch{}",
  "exit 0",
] as const;

/**
 * Removes exactly one entry from the HKCU user PATH through the registry API.
 *
 * The value is read unexpanded (`DoNotExpandEnvironmentNames`) and written back
 * with its original kind (REG_EXPAND_SZ on most systems), so `%VARS%` in other
 * entries survive byte for byte. Exit 3 means "not present or unchanged"; on
 * success the ORIGINAL value is echoed as one JSON string on stdout so the
 * caller can roll back. The echo is written before the broadcast, so stdout
 * carrying that JSON proves the registry write completed.
 *
 * @internal Exported only so the PowerShell syntax can be regression-tested.
 */
export const WINDOWS_PATH_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true)",
  "if($null -eq $k){exit 3}",
  "$p=$k.GetValue('Path',$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)",
  "if($null -eq $p){exit 3}",
  "$p=[string]$p",
  "$kind=$k.GetValueKind('Path')",
  "$t=$env:PLANNOTATOR_UNINSTALL_PATH.Trim().TrimEnd('\\')",
  "$kept=@($p -split ';' | Where-Object { $_.Trim().TrimEnd('\\') -ine $t })",
  "$n=$kept -join ';'",
  "if($n -eq $p){exit 3}",
  "$k.SetValue('Path',$n,$kind)",
  "$k.Close()",
  "Write-Output (ConvertTo-Json -Compress -InputObject $p)",
  ...WINDOWS_PATH_BROADCAST_STATEMENTS,
].join("; ");

/**
 * Line the restore script prints right after its registry write and before the
 * broadcast, so the caller can tell a completed restore from one that never
 * reached the write even when the process was killed or died afterwards.
 */
const WINDOWS_PATH_RESTORED_SENTINEL = "PLANNOTATOR_PATH_RESTORED";

/**
 * Writes the echoed original PATH back with the kind the value currently has
 * (the kind the removal preserved), falling back to REG_EXPAND_SZ when the
 * value is gone entirely. Same decoupled broadcast as the removal.
 *
 * @internal Exported only so the PowerShell syntax can be regression-tested.
 */
export const WINDOWS_PATH_RESTORE_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "$original=$env:PLANNOTATOR_UNINSTALL_ORIGINAL_PATH",
  "$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment',$true)",
  "if($null -eq $k){$k=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')}",
  "$kind=[Microsoft.Win32.RegistryValueKind]::ExpandString",
  "try{$kind=$k.GetValueKind('Path')}catch{}",
  "$k.SetValue('Path',$original,$kind)",
  "$k.Close()",
  `Write-Output '${WINDOWS_PATH_RESTORED_SENTINEL}'`,
  ...WINDOWS_PATH_BROADCAST_STATEMENTS,
].join("; ");

/** @internal Exported only so the Windows worker syntax can be regression-tested. */
export const WINDOWS_SELF_DELETE_SCRIPT = [
  "$target=$env:PLANNOTATOR_UNINSTALL_TARGET",
  "for($i=0;$i -lt 40;$i++){",
  "  Start-Sleep -Milliseconds 250",
  "  Remove-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue",
  "  if(-not (Test-Path -LiteralPath $target)){break}",
  "}",
  "$parent=$env:PLANNOTATOR_UNINSTALL_PARENT",
  "if($parent){Remove-Item -LiteralPath $parent -Force -ErrorAction SilentlyContinue}",
].join("\n");

const WINDOWS_SELF_DELETE_BOOTSTRAP_SCRIPT = [
  "$ErrorActionPreference='Stop'",
  "$self=(Get-Process -Id $PID).Path",
  "Start-Process -FilePath $self -ArgumentList @('-NoProfile','-NonInteractive','-EncodedCommand',$env:PLANNOTATOR_UNINSTALL_DELETE_SCRIPT) -WindowStyle Hidden",
].join("; ");

type JsonRecord = Record<string, unknown>;

/** Result returned by a host CLI command invoked during uninstall. */
export interface UninstallCommandResult {
  readonly exitCode: number;
  readonly timedOut: boolean;
  readonly stdout?: string;
}

/**
 * Platform and process capabilities used by the uninstall application service.
 *
 * Tests provide this boundary explicitly so no test can discover or mutate the
 * developer's real home directory, PATH, plugins, or agent installations.
 */
export interface UninstallEnvironment {
  readonly platform: NodeJS.Platform;
  readonly homeDir: string;
  readonly tempDir: string;
  readonly dataDir: string;
  readonly execPath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly which: (command: string) => string | null;
  readonly runCommand: (
    command: string,
    args: readonly string[],
    env?: Readonly<Record<string, string>>,
  ) => Promise<UninstallCommandResult>;
  readonly scheduleWindowsSelfDelete: (
    target: string,
    parent: string | null,
  ) => Promise<boolean>;
}

/** Requested uninstall behavior after CLI confirmation has completed. */
export interface UninstallRequest {
  readonly purge: boolean;
  readonly dryRun: boolean;
}

/** Caller-visible record of completed, planned, preserved, and failed work. */
export interface UninstallResult {
  readonly ok: boolean;
  readonly dataDir: string;
  readonly removed: readonly string[];
  readonly planned: readonly string[];
  readonly preserved: readonly string[];
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
}

type MutableUninstallResult = {
  dataDir: string;
  platform: NodeJS.Platform;
  ownershipDir: string;
  manifestState: ManifestReadResult;
  removedManifestKeys: Set<string>;
  recordedHookRefs: readonly RecordedHookRef[];
  recordedBinaries: readonly string[];
  removed: string[];
  planned: string[];
  preserved: string[];
  warnings: string[];
  errors: string[];
  /** Files already named in an error (unreadable, or not rewritten), so each is said once. */
  reported: Set<string>;
};

type HookCleanupSpec = ManagedHookSpec;

type HookCleanupPolicy = {
  readonly allowRelocatedBinary: boolean;
  readonly removeFileWhenEmpty: boolean;
  /** The host the file belongs to, as the person knows it. */
  readonly owner: string;
};

type HostCleanupRecovery = {
  readonly manualCleanup: string;
};

type PathIdentity = {
  readonly device: bigint;
  readonly inode: bigint;
};

type PathIdentityResult =
  | { readonly kind: "found"; readonly identity: PathIdentity }
  | { readonly kind: "missing" }
  | { readonly kind: "error" };

type PathRelation = "same" | "different" | "unknown";

/**
 * Build the real process boundary used by `asis uninstall`.
 *
 * No filesystem mutation occurs until `runPlannotatorUninstall` is called.
 */
export function createDefaultUninstallEnvironment(): UninstallEnvironment {
  const homeDir = homedir();
  const env = process.env;

  return {
    platform: process.platform,
    homeDir,
    tempDir: tmpdir(),
    dataDir: getPlannotatorDataDir(),
    execPath: process.execPath,
    env,
    which: (command) => Bun.which(command, { PATH: childPath() }),
    runCommand: defaultRunCommand,
    scheduleWindowsSelfDelete: defaultScheduleWindowsSelfDelete,
  };
}

/**
 * Explain the irreversible purge boundary in user-facing language.
 */
export function formatPurgeWarning(dataDir: string): string {
  return [
    `Purge will permanently delete Asis local data in ${dataDir}.`,
    "This data is local-only. It is not stored on a remote server and cannot be recovered after purge.",
  ].join("\n");
}

function collectRecordedHookRefs(manifestState: ManifestReadResult): {
  refs: RecordedHookRef[];
  binaries: string[];
} {
  const refs: RecordedHookRef[] = [];
  const binaries: string[] = [];
  if (manifestState.status !== "valid") return { refs, binaries };
  for (const entry of Object.values(manifestState.manifest.entries)) {
    if (entry.kind === "binary" && isAsisBinaryName(entry.path)) {
      binaries.push(entry.path);
    }
    if ((entry.kind === "shared-config" || entry.kind === "hook-file") && entry.command) {
      const eventFromKey = entry.key.startsWith("codex-hooks:")
        ? "Stop"
        : entry.key.startsWith("gemini-settings:")
          ? "BeforeTool"
          : entry.key.startsWith("claude-settings:")
            ? "PreToolUse"
            : undefined;
      const matcherFromKey =
        entry.matcher ??
        (entry.key.startsWith("gemini-settings:")
          ? "exit_plan_mode"
          : entry.key.startsWith("claude-settings:")
            ? "Bash"
            : undefined);
      refs.push({
        path: entry.path,
        command: entry.command.trim(),
        event: eventFromKey,
        matcher: matcherFromKey,
      });
    }
  }
  return { refs, binaries };
}

function hookContextFor(filePath: string, state: MutableUninstallResult): HookMatchContext {
  return {
    filePath,
    recordedHooks: state.recordedHookRefs,
    recordedBinaries: state.recordedBinaries,
  };
}

function hasUpstreamBinary(environment: UninstallEnvironment): boolean {
  const localAppData = environment.env.LOCALAPPDATA || join(environment.homeDir, "AppData", "Local");
  if (
    [
      join(environment.homeDir, ".local", "bin", "plannotator"),
      join(environment.homeDir, ".local", "bin", "plannotator.exe"),
      join(localAppData, "plannotator", "plannotator"),
      join(localAppData, "plannotator", "plannotator.exe"),
    ].some(pathExists)
  ) {
    return true;
  }
  return environment.which("plannotator") !== null || environment.which("plannotator.exe") !== null;
}

function expandHomePrefix(rawPath: string, homeDir: string): string {
  if (rawPath === "~") return resolve(homeDir);
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return resolve(homeDir, rawPath.slice(2));
  }
  return resolve(rawPath);
}

function isSharedOrForeignDataDir(
  dataDir: string,
  environment: UninstallEnvironment,
  manifestState: ManifestReadResult,
): boolean {
  const upstreamPresent = hasUpstreamBinary(environment);
  const resolvedDataDir = resolve(dataDir);
  const base = basename(dataDir).toLowerCase();
  const ownedDir =
    manifestState.status === "valid" &&
    Object.values(manifestState.manifest.entries).some(
      (entry) => resolve(entry.path) === resolvedDataDir && entry.origin === "created",
    );

  if (base === ".plannotator" || base === "plannotator") {
    if (upstreamPresent || !ownedDir) return true;
  }

  const rawAsisDir = environment.env.ASIS_DATA_DIR?.trim();
  const rawPlannotatorDir = environment.env.PLANNOTATOR_DATA_DIR?.trim();
  if (rawPlannotatorDir) {
    const resolvedPlannotatorDir = expandHomePrefix(rawPlannotatorDir, environment.homeDir);
    if (pathsReferToSameEntry(resolvedDataDir, resolvedPlannotatorDir, environment.platform)) {
      const asisSharesSameDir =
        !rawAsisDir ||
        pathsReferToSameEntry(
          expandHomePrefix(rawAsisDir, environment.homeDir),
          resolvedPlannotatorDir,
          environment.platform,
        );
      if ((upstreamPresent && asisSharesSameDir) || (!ownedDir && rawAsisDir && asisSharesSameDir)) {
        return true;
      }
    }
  }

  if (
    manifestState.status !== "valid" &&
    (existsSync(join(dataDir, "claude-code-mod")) || existsSync(join(dataDir, "install-flags.json")))
  ) {
    return true;
  }

  return false;
}

/**
 * Remove Asis's own installation and recognizable Asis host integrations
 * without touching upstream Plannotator binaries, hooks, skills, or shared data.
 */
export async function runAsisUninstall(
  request: UninstallRequest,
  environment = createDefaultUninstallEnvironment(),
): Promise<UninstallResult> {
  return runPlannotatorUninstall(request, environment);
}

/**
 * Remove Asis's installation and recognizable Asis host integrations.
 * Expected filesystem and host-CLI failures are collected in the returned value
 * so one stale integration cannot prevent other cleanup.
 */
export async function runPlannotatorUninstall(
  request: UninstallRequest,
  environment = createDefaultUninstallEnvironment(),
): Promise<UninstallResult> {
  const ownershipDir = resolveAsisOwnershipDir(environment);
  const recoveryPlan = request.dryRun
    ? inspectJournalRecovery(ownershipDir, environment.platform)
    : recoverOwnershipJournal(ownershipDir, environment.platform);

  const recorded = collectRecordedHookRefs(recoveryPlan.manifestState);
  const state: MutableUninstallResult = {
    dataDir: resolve(environment.dataDir),
    platform: environment.platform,
    ownershipDir,
    manifestState: recoveryPlan.manifestState,
    removedManifestKeys: new Set(),
    recordedHookRefs: recorded.refs,
    recordedBinaries: recorded.binaries,
    removed: [],
    planned: [],
    preserved: [],
    warnings: [],
    errors: [],
    reported: new Set(),
  };

  if (recoveryPlan.warning) {
    state.warnings.push(recoveryPlan.warning);
  }
  if (state.manifestState.status === "corrupt") {
    state.warnings.push(
      `Asis install manifest at ${join(ownershipDir, "install-manifest.json")} is unreadable or corrupt (${state.manifestState.reason}); preserving ambiguous entries.`,
    );
  }

  const initialDataDirIdentity = readPathIdentity(state.dataDir);
  const dataDirSafetyIssue =
    getDataDirSafetyIssue(
      state.dataDir,
      resolve(environment.homeDir),
      resolve(environment.tempDir),
      environment.platform,
    ) ?? inspectDataDir(state.dataDir);

  if (request.purge && dataDirSafetyIssue) {
    const {
      reported: _reported,
      platform: _platform,
      ownershipDir: _ownershipDir,
      manifestState: _manifestState,
      removedManifestKeys: _removedManifestKeys,
      recordedHookRefs: _recordedHookRefs,
      recordedBinaries: _recordedBinaries,
      ...result
    } = state;
    return {
      ...result,
      ok: false,
      errors: [
        `Refusing to purge ${state.dataDir}: ${dataDirSafetyIssue}.`,
      ],
    };
  }

  const sharedDataDir = isSharedOrForeignDataDir(state.dataDir, environment, state.manifestState);

  // A running Inbox writes into inbox/ until it exits: purge stops it first,
  // only when operating on a dedicated Asis data directory (never in a shared
  // ~/.plannotator directory where the running Inbox may belong to Plannotator).
  let inboxBlocksPurge = false;
  let othersInbox = false;
  if (request.purge && !dataDirSafetyIssue && !sharedDataDir) {
    if (request.dryRun) {
      const status = await inboxStatus(state.dataDir);
      if (status.state === "running") {
        state.planned.push(`Stop the running Asis Inbox (pid ${status.entry.pid})`);
      }
    } else {
      const stopped = await stopInbox(state.dataDir);
      if (stopped.state === "stopped") {
        state.removed.push(`Stopped the running Asis Inbox (pid ${stopped.pid})`);
      } else if (stopped.state === "not_running" && stopped.stale?.reason === "not_ours") {
        othersInbox = true;
        state.warnings.push(`This data dir's record named the Inbox of another data dir (pid ${stopped.stale.pid}); it was left running.`);
      } else if (stopped.state === "still_running") {
        inboxBlocksPurge = true;
        state.errors.push(
          `The Asis Inbox (pid ${stopped.pid}) is still running; quit it and run uninstall --purge again.`,
        );
      }
    }
    const record = inboxBlocksPurge || othersInbox ? null : readTailnetDoorRecord(state.dataDir);
    const legacy = inboxBlocksPurge || othersInbox || hasTailnetDoorRecord(state.dataDir) ? undefined : readInboxRegistry(state.dataDir)?.tailnet;
    const door = record?.published ? record : legacy?.door_port ? { https_port: legacy.https_port } : null;
    if (door) {
      if (request.dryRun) {
        state.planned.push(`Take down the Inbox's tailnet address (tailscale serve --https=${door.https_port})`);
      } else {
        const tailnet = takeDownInboxTailnet(state.dataDir);
        if (tailnet === "removed") state.removed.push(`Took down the Inbox's tailnet address (tailscale serve --https=${door.https_port})`);
        if (tailnet === "failed" || tailnet === "later") state.warnings.push(`Could not check or remove the Inbox's tailnet address; run: tailscale serve --https=${door.https_port} off`);
      }
    }
    const kept = inboxBlocksPurge || othersInbox ? undefined : readInboxRegistry(state.dataDir)?.tailscale;
    if (kept?.https_port && kept.proxy_port) {
      if (request.dryRun) {
        state.planned.push(`Take down the Inbox's tailnet address (tailscale serve --https=${kept.https_port})`);
      } else {
        const result = takeDownInboxTailscale(state.dataDir);
        if (result === "removed") state.removed.push(`Took down the Inbox's tailnet address (tailscale serve --https=${kept.https_port})`);
        if (result === "failed") state.warnings.push(`Could not check or remove the Inbox's tailnet address; run: tailscale serve --https=${kept.https_port} off`);
      }
    }
  }

  // Stop T3 Code workers only in dedicated Asis data dirs (or when not shared with Plannotator).
  if (!sharedDataDir) {
    if (request.dryRun) {
      for (const worker of await runningT3Workers(state.dataDir)) {
        state.planned.push(`Stop the T3 Code companion for thread ${worker.thread} (pid ${worker.pid})`);
      }
    } else {
      for (const worker of await stopT3Workers(state.dataDir)) {
        if (worker.state === "stopped") state.removed.push(`Stopped the T3 Code companion for thread ${worker.entry.thread} (pid ${worker.entry.pid})`);
        if (worker.state === "still_running") state.warnings.push(`The T3 Code companion for thread ${worker.entry.thread} (pid ${worker.entry.pid}) did not stop; quit it before deleting ${join(state.dataDir, "t3-code")}.`);
      }
    }

    const login = inboxLoginItem({ platform: environment.platform, home: environment.homeDir, argv: [], dataDir: state.dataDir, run: async ([command, ...args]) => ({ code: (await environment.runCommand(command!, args)).exitCode }) });
    if (login.path && existsSync(login.path)) {
      if (request.dryRun) state.planned.push(`Remove the Inbox's start at login (${login.path})`);
      else {
        await login.remove();
        state.removed.push(`Removed the Inbox's start at login (${login.path})`);
      }
    }
  }

  const paths = resolveOwnedPaths(environment, state.manifestState);

  await removeHostPlugins(request, environment, paths, state);
  removeHostConfigEntries(request, environment, paths, state);
  if (!sharedDataDir) {
    await removeInboxAgentConnections(request, environment, paths.binaryPaths, state);
  }
  removeInstalledFiles(request, environment, paths, state);
  if (dataDirSafetyIssue) {
    state.warnings.push(
      `Preserved managed runtime paths under ${state.dataDir}: ${dataDirSafetyIssue}.`,
    );
  } else if (sharedDataDir) {
    if (request.purge && pathExists(state.dataDir)) {
      state.preserved.push(`${state.dataDir} (shared or Plannotator data directory)`);
    }
  } else {
    const destructiveBoundaryIssue = getDataDirDestructiveBoundaryIssue(
      state.dataDir,
      resolve(environment.homeDir),
      resolve(environment.tempDir),
      environment.platform,
      initialDataDirIdentity,
    );
    if (destructiveBoundaryIssue) {
      state.errors.push(
        `Refusing to remove managed paths under ${state.dataDir}: ${destructiveBoundaryIssue}.`,
      );
    } else {
      // Keep this block synchronous: no host command or other awaited work may
      // reopen a path-swap window after the destructive-boundary revalidation.
      removeInstallerData(request, state);
      if (request.purge && !inboxBlocksPurge) purgeLocalData(request, state);
    }
  }

  // A dry run checked each file as it planned it; a real run checks what the cleanup left.
  // It only reads, and runs even after another error, so one run names every blocker.
  if (!request.dryRun) {
    for (const [owner, filePath, allowRelocatedBinary] of [
      ["Claude Code", join(paths.claudeDir, "settings.json"), false],
      ["Codex", join(paths.codexDir, "hooks.json"), false],
      ["Gemini CLI", join(environment.homeDir, ".gemini", "settings.json"), false],
      ["Mistral Vibe", join(paths.vibeDir, "hooks.toml"), false],
    ] as const) {
      const config = filePath.endsWith(".toml")
        ? readVibeHooks(filePath, request, state)
        : readJsonRecord(
          owner, filePath, "remaining host hooks",
          { manualCleanup: `Make ${filePath} a readable, writable strict JSON object and remove only hooks that invoke asis; preserve unrelated settings.` },
          request, state,
        );
      reportRemainingHookReferences(owner, config, filePath, paths.binaryPaths, environment.platform, allowRelocatedBinary, request, state, [], new Set());
    }
  }

  if (state.errors.length === 0) {
    await removeBinaries(request, environment, paths, state);
  }
  if (!request.dryRun && (state.removedManifestKeys.size > 0 || recoveryPlan.status === "commit-planned")) {
    removeManifestEntries(state.ownershipDir, [...state.removedManifestKeys], environment.platform);
    if (state.errors.length === 0) {
      unlinkManifestFileIfEmpty(state.ownershipDir, environment.platform);
    }
  }
  if (state.errors.length > 0) {
    const hasSpecificRetryWarning = state.warnings.some((warning) =>
      warning.startsWith("The Asis CLI remains at "),
    );
    if (!hasSpecificRetryWarning) {
      state.warnings.push(
        "Preserved the Asis CLI and its Windows PATH entry so you can resolve the errors and retry uninstall.",
      );
    }
  }

  const {
    reported: _reported,
    platform: _platform,
    ownershipDir: _ownershipDir,
    manifestState: _manifestState,
    removedManifestKeys: _removedManifestKeys,
    recordedHookRefs: _recordedHookRefs,
    recordedBinaries: _recordedBinaries,
    ...result
  } = state;
  return {
    ...result,
    ok: state.errors.length === 0,
  };
}

/**
 * Format an uninstall result for terminal output without exposing host command
 * stdout/stderr or unrelated configuration contents.
 */
export function formatUninstallResult(result: UninstallResult): string {
  const lines: string[] = [];

  if (result.removed.length > 0) {
    lines.push("Removed:");
    for (const item of result.removed) lines.push(`  - ${item}`);
  }
  if (result.planned.length > 0) {
    lines.push("Would remove:");
    for (const item of result.planned) lines.push(`  - ${item}`);
  }
  if (result.preserved.length > 0) {
    lines.push("Preserved:");
    for (const item of result.preserved) lines.push(`  - ${item}`);
  }
  if (result.warnings.length > 0) {
    lines.push("Warnings:");
    for (const item of result.warnings) lines.push(`  - ${item}`);
  }
  if (result.errors.length > 0) {
    lines.push("Errors:");
    for (const item of result.errors) lines.push(`  - ${item}`);
  }

  return lines.join("\n");
}

/** The agents' boundary (inbox-agents.ts) over uninstall's own. */
function agentEnvironmentOf(environment: UninstallEnvironment): AgentEnvironment {
  return {
    platform: environment.platform,
    homeDir: environment.homeDir,
    env: environment.env,
    which: (command) => environment.which(command),
    run: async (argv) => {
      const result = await environment.runCommand(argv[0]!, argv.slice(1));
      return { exitCode: result.exitCode, timedOut: result.timedOut, stdout: result.stdout ?? "", stderr: "" };
    },
  };
}

/**
 * The `plannotator-inbox` MCP entries `plannotator inbox` added to the
 * agents on this computer (inbox-agents.ts): only the recorded ones that still
 * run Plannotator. An entry the person changed to run something else is theirs
 * and is named; so is one that runs this binary but has no record (agents.json
 * lost), which the person may have added by hand, and any other entry that
 * still runs Plannotator. A failure is a warning, never a reason to keep the
 * CLI. Only an agent's config that cannot be read keeps it: it is not known
 * what that file runs.
 */
async function removeInboxAgentConnections(
  request: UninstallRequest,
  environment: UninstallEnvironment,
  binaryPaths: readonly string[],
  state: MutableUninstallResult,
): Promise<void> {
  const agents = agentEnvironmentOf(environment);
  // With no record (agents.json lost), an entry that runs exactly this binary is named, never removed.
  const plan = planInboxAgentRemoval(state.dataDir, agents, [environment.execPath, "inbox", "mcp"]);
  // The notes (inbox-agent-notes.ts): only the marked section, as the person left it.
  const notes = planInboxNoteRemoval(state.dataDir, agents, INBOX_AGENT_LABELS);
  // Plannotator's trusted-sender token in Qwen Code (inbox-qwen-trust.ts): revoked in Qwen, whoever added the MCP entry.
  const trust = agentHomeAllowed(agents) ? qwenTrustRemoval(state.dataDir, agents) : null;
  for (const skipped of [...plan.skipped, ...notes.skipped]) state.warnings.push(`Skipped: ${skipped}.`);
  if (agentHomeAllowed(agents) && hermesPluginInstalled(agents)) {
    state.warnings.push(`Skipped: Hermes Agent's Plannotator plugin and its permission to start turns, which Hermes keeps; run \`${HERMES_PLUGIN_REMOVE}\` to remove both.`);
  }
  // Every other entry that still runs Plannotator, whoever added it: named, so the person can remove it.
  const reportOthers = () => {
    const handled = new Set([...plan.items.filter((item) => !item.stray).map((item) => item.agent), ...plan.named]);
    const scan = remainingInboxReferences(agents, binaryPaths, handled);
    state.warnings.push(...scan.warnings);
    for (const unreadable of scan.unreadable) reportUnreadableConfig(unreadable.owner, unreadable, request, state);
  };
  if (request.dryRun) {
    for (const item of plan.items) state.planned.push(item.describe);
    for (const note of notes.items) state.planned.push(note.describe);
    if (trust?.runnable) state.planned.push(trust.describe);
    else if (trust) state.warnings.push(`Skipped: ${trust.describe}: qwen is not on PATH; run \`${trust.manual}\`.`);
    reportOthers();
    return;
  }
  if (trust) {
    // Never stops the uninstall: the entries and the binary go whatever happens to the grant.
    const result = await trust.apply().catch((error: unknown): QwenRevokeResult => ({ kind: "failed", reason: error instanceof Error ? error.message : String(error), manual: trust.manual, held: true }));
    if (result.kind === "revoked") state.removed.push(trust.describe);
    else if (result.kind === "forgotten") state.warnings.push(`Plannotator forgot ${trust.describe}, but qwen is not on PATH, so the grant may still be in Qwen Code; run \`${result.manual}\`.`);
    else state.warnings.push(`Could not remove ${trust.describe}: ${result.reason}.${result.held ? " Run" : " Plannotator no longer uses it; run"} \`${result.manual}\` to remove it.`);
  }
  for (const note of notes.items) {
    const result = note.apply();
    if (result.ok) state.removed.push(note.describe);
    else state.warnings.push(`Could not remove the note in ${note.path}: ${result.reason}.`);
  }
  const removed: InboxAgentId[] = [];
  const kept = new Set<InboxAgentId>();
  for (const item of plan.items) {
    const problem = await item.apply();
    if (problem) {
      state.warnings.push(`Could not remove ${item.describe}: ${problem}.`);
      kept.add(item.agent);
      continue;
    }
    state.removed.push(item.describe);
    removed.push(item.agent);
  }
  reportOthers();
  // A plain uninstall keeps the data: forget these records so a reinstall connects them again. An agent with an
  // entry left (one of two a move left could not go) keeps its whole record, so the next uninstall tries again.
  if (!request.purge) forgetInboxAgents(state.dataDir, removed.filter((id) => !kept.has(id)));
}

function formatUninstallRetryCommand(request: UninstallRequest): string {
  return request.purge
    ? "asis uninstall --purge"
    : "asis uninstall";
}

function reportHostCleanupFailure(
  summary: string,
  problem: string,
  recovery: HostCleanupRecovery,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  state.errors.push(
    `${summary}: ${problem}. Manual cleanup: ${recovery.manualCleanup} Then rerun \`${formatUninstallRetryCommand(request)}\`.`,
  );
}

/**
 * A config uninstall must read to finish, but cannot: it keeps the CLI, since
 * the file may run Asis. Said once per file, with what to do.
 */
function reportUnreadableConfig(
  owner: string,
  { file, reason }: Unreadable,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  if (state.reported.has(file)) return;
  state.reported.add(file);
  state.errors.push(
    `Could not read ${owner}'s ${file}: ${reason}. Asis did not change it. To continue, fix that (or put back a working copy of the file), then run \`${formatUninstallRetryCommand(request)}\` again.`,
  );
}

/** Hooks that still run Asis but are not ones uninstall removes itself: one error per file, naming each. */
function reportRemainingHookReferences(
  owner: string,
  config: unknown,
  filePath: string,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
  allowRelocatedBinary: boolean,
  request: UninstallRequest,
  state: MutableUninstallResult,
  projectedRemovals: readonly ManagedHookSpec[] = [],
  removedVibeIndices: ReadonlySet<number> = new Set(),
): void {
  const fields = remainingHookReferences(
    config,
    binaryPaths,
    platform,
    allowRelocatedBinary,
    projectedRemovals,
    removedVibeIndices,
    hookContextFor(filePath, state),
  );
  if (fields.length === 0) return;
  state.errors.push(
    `${owner}'s ${filePath} still runs asis at ${fields.join(", ")}. Asis removes only the hooks it installs exactly as it wrote them, so it did not change ${fields.length === 1 ? "this one" : "these"}. To continue, remove only ${fields.length === 1 ? "that hook" : "those hooks"} (keep the rest of the file), then run \`${formatUninstallRetryCommand(request)}\` again.`,
  );
}

/** Vibe's hooks.toml, parsed; null when missing or unreadable (said). */
function readVibeHooks(filePath: string, request: UninstallRequest, state: MutableUninstallResult): unknown {
  if (state.reported.has(filePath)) return null;
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    if (!isMissingPathError(error)) reportUnreadableConfig("Mistral Vibe", { file: filePath, reason: describeFsError(error) }, request, state);
    return null;
  }
  return parseVibeHooks(filePath, content, request, state);
}

function parseVibeHooks(filePath: string, content: string, request: UninstallRequest, state: MutableUninstallResult): unknown {
  try {
    return Bun.TOML.parse(content);
  } catch (error) {
    const detail = formatError(error).replace(/^TOML Parse error:\s*/, "");
    reportUnreadableConfig("Mistral Vibe", { file: filePath, reason: `it is not valid TOML (${detail})` }, request, state);
    return null;
  }
}

function isAsisBinaryName(filePath: string): boolean {
  const name = basename(filePath).toLowerCase();
  return name === "asis" || name === "asis.exe";
}

function resolveOwnedPaths(environment: UninstallEnvironment, manifestState: ManifestReadResult) {
  const { homeDir, env } = environment;
  const claudeDir = env.CLAUDE_CONFIG_DIR || join(homeDir, ".claude");
  const codexDir = env.CODEX_HOME || join(homeDir, ".codex");
  const factoryDir = env.FACTORY_CONFIG_DIR || join(homeDir, ".factory");
  const copilotDir = env.COPILOT_HOME || join(homeDir, ".copilot");
  const vibeDir = env.VIBE_HOME || join(homeDir, ".vibe");
  const qwenDir = resolveQwenDir(env.QWEN_HOME, homeDir);
  const xdgConfigDir = env.XDG_CONFIG_HOME || join(homeDir, ".config");
  const xdgCacheDir = env.XDG_CACHE_HOME || join(homeDir, ".cache");
  const configDirs = uniquePaths([
    xdgConfigDir,
    join(homeDir, ".config"),
  ]);
  const localAppData = env.LOCALAPPDATA || join(homeDir, "AppData", "Local");
  const unixInstallDir = join(homeDir, ".local", "bin");
  const windowsInstallDir = join(localAppData, "asis");

  const manifestBinaries = manifestState.status === "valid"
    ? Object.values(manifestState.manifest.entries)
        .filter((entry) => entry.kind === "binary" && isAsisBinaryName(entry.path))
        .map((entry) => entry.path)
    : [];

  const binaryPaths = uniquePaths([
    join(unixInstallDir, "asis"),
    join(unixInstallDir, "asis.exe"),
    join(windowsInstallDir, "asis"),
    join(windowsInstallDir, "asis.exe"),
    ...manifestBinaries,
  ]);

  return {
    claudeDir,
    codexDir,
    factoryDir,
    copilotDir,
    vibeDir,
    qwenDir,
    configDirs,
    xdgCacheDir,
    windowsInstallDir,
    binaryPaths,
  };
}

/**
 * Upstream plugins (`plannotator@plannotator`, `plannotator-copilot@plannotator`,
 * `npm:@plannotator/pi-extension`, Qwen `plannotator`, VS Code `backnotprop.plannotator-webview`)
 * belong to upstream Plannotator and are never removed by `asis uninstall`.
 */
async function removeHostPlugins(
  _request: UninstallRequest,
  _environment: UninstallEnvironment,
  _paths: ReturnType<typeof resolveOwnedPaths>,
  _state: MutableUninstallResult,
): Promise<void> {
  // No-op for upstream plugins; Asis does not install or own Plannotator's host plugins.
}

function removeOwnedPath(
  targetPath: string,
  expectedKind: OwnershipKind,
  request: UninstallRequest,
  state: MutableUninstallResult,
  recovery?: HostCleanupRecovery,
  entryKey?: string,
): boolean {
  const verification = verifyTargetForUninstall(
    targetPath,
    entryKey,
    expectedKind,
    state.manifestState,
    state.platform,
  );
  if (verification.decision === "missing") return false;
  if (verification.decision === "preserve") {
    state.preserved.push(`${targetPath} (${verification.reason})`);
    return false;
  }
  removePath(targetPath, request, state, recovery, verification.entry);
  if (!request.dryRun && verification.entry && !state.reported.has(targetPath)) {
    state.removedManifestKeys.add(verification.entry.key);
  }
  return true;
}

function manifestEntryForPath(manifestState: ManifestReadResult, targetPath: string) {
  if (manifestState.status !== "valid") return undefined;
  const resolved = resolve(targetPath);
  return Object.values(manifestState.manifest.entries).find((entry) => resolve(entry.path) === resolved);
}

function removeHostConfigEntries(
  request: UninstallRequest,
  environment: UninstallEnvironment,
  paths: ReturnType<typeof resolveOwnedPaths>,
  state: MutableUninstallResult,
): void {
  const claudeSettingsPath = join(paths.claudeDir, "settings.json");
  cleanupHooksJson(
    claudeSettingsPath,
    [
      { event: "PermissionRequest", matcher: "ExitPlanMode", suffix: "" },
      { event: "PreToolUse", matcher: "EnterPlanMode", suffix: "improve-context" },
      { event: "PreToolUse", matcher: "Bash", suffix: "t3-hook" },
    ],
    paths.binaryPaths,
    environment.platform,
    {
      allowRelocatedBinary: false,
      removeFileWhenEmpty: false,
      owner: "Claude Code",
    },
    "managed Claude Code hooks",
    `Make ${claudeSettingsPath} a readable, writable strict JSON object. Remove only Asis command hooks from hooks.PermissionRequest entries whose matcher is "ExitPlanMode", hooks.PreToolUse entries whose matcher is "EnterPlanMode", and Asis t3-hook commands in Bash entries, then save the file.`,
    request,
    state,
  );
  removeOwnedPath(
    join(paths.claudeDir, `settings.json${ASIS_T3_SETTINGS_BACKUP_SUFFIX}`),
    "backup",
    request,
    state,
  );

  const codexHooksPath = join(paths.codexDir, "hooks.json");
  const codexHooksEntry = manifestEntryForPath(state.manifestState, codexHooksPath);
  const canDeleteEmptyCodexHooks =
    codexHooksEntry?.origin === "created" &&
    verifyTargetForUninstall(
      codexHooksPath,
      codexHooksEntry.key,
      "hook-file",
      state.manifestState,
      environment.platform,
    ).decision === "remove";
  const codexHooksChanged = cleanupHooksJson(
    codexHooksPath,
    [{ event: "Stop", suffix: "" }],
    paths.binaryPaths,
    environment.platform,
    {
      allowRelocatedBinary: false,
      removeFileWhenEmpty: canDeleteEmptyCodexHooks,
      owner: "Codex",
    },
    "managed Codex Stop hook",
    `Make ${codexHooksPath} a readable, writable strict JSON object. Remove only Asis command hooks from hooks.Stop entries, then save the file; preserve Plannotator and third-party hooks.`,
    request,
    state,
  );
  if (!request.dryRun && codexHooksChanged && codexHooksEntry && !state.reported.has(codexHooksPath)) {
    state.removedManifestKeys.add(codexHooksEntry.key);
  }
  cleanupCodexConfig(
    join(paths.codexDir, "config.toml"),
    codexHooksPath,
    paths.binaryPaths,
    environment.platform,
    request,
    state,
  );

  cleanupGeminiSettings(
    join(environment.homeDir, ".gemini", "settings.json"),
    paths.binaryPaths,
    environment.platform,
    request,
    state,
  );

  cleanupVibeHooks(join(paths.vibeDir, "hooks.toml"), paths.binaryPaths, environment.platform, request, state);

  for (const configDir of paths.configDirs) {
    for (const name of ["opencode.json", "opencode.jsonc"]) {
      cleanupOpenCodeConfig(
        join(configDir, "opencode", name),
        request,
        state,
      );
    }
  }
}

function removeInstalledFiles(
  request: UninstallRequest,
  environment: UninstallEnvironment,
  paths: ReturnType<typeof resolveOwnedPaths>,
  state: MutableUninstallResult,
): void {
  const visited = new Set<string>();
  const removeKnown = (targetPath: string, kind: OwnershipKind, recovery?: HostCleanupRecovery) => {
    const resolved = resolve(targetPath);
    if (visited.has(resolved)) return;
    visited.add(resolved);
    removeOwnedPath(targetPath, kind, request, state, recovery);
  };

  for (const skill of [...CORE_SKILLS, INBOX_SKILL, ...KNOWLEDGE_SKILLS]) {
    removeKnown(join(paths.claudeDir, "skills", skill), "skill");
    removeKnown(join(environment.homeDir, ".agents", "skills", skill), "skill");
  }

  for (const skill of KIRO_SKILLS) {
    removeKnown(join(environment.homeDir, ".kiro", "skills", skill), "skill");
  }

  for (const skill of VIBE_SKILLS) {
    removeKnown(join(paths.vibeDir, "skills", skill), "skill");
  }

  for (const skill of QWEN_SKILLS) {
    removeKnown(join(paths.qwenDir, "skills", skill), "skill");
  }

  for (const command of LEGACY_OPENCODE_COMMANDS) {
    for (const configDir of paths.configDirs) {
      removeKnown(join(configDir, "opencode", "commands", `${command}.md`), "command");
    }
  }

  for (const skill of KNOWLEDGE_SKILLS) {
    for (const configDir of paths.configDirs) {
      removeKnown(join(configDir, "opencode", "skills", skill), "skill");
    }
  }

  for (const command of [
    "asis-review",
    "asis-annotate",
    "asis-last",
    INBOX_SKILL,
  ]) {
    removeKnown(join(environment.homeDir, ".gemini", "commands", `${command}.toml`), "command");
  }

  removeKnown(join(environment.homeDir, ".gemini", "policies", "asis.toml"), "hook-file");

  const kiroAgentPath = join(environment.homeDir, ".kiro", "agents", "asis.json");
  visited.add(resolve(kiroAgentPath));
  cleanupRecognizableKiroAgent(kiroAgentPath, request, state);

  for (const configDir of paths.configDirs) {
    const ampPluginPath = join(configDir, "amp", "plugins", "asis.ts");
    visited.add(resolve(ampPluginPath));
    cleanupRecognizableAmpPlugin(ampPluginPath, request, state);
  }

  // Also remove any extra Asis skills/commands/agents/backups recorded in the manifest
  // (e.g. extra skills like asis-setup-goal or relocated installs) that were not in the static list.
  if (state.manifestState.status === "valid") {
    for (const entry of Object.values(state.manifestState.manifest.entries)) {
      if (entry.kind === "binary" || entry.kind === "shared-config") continue;
      if (entry.origin === "shared") continue;
      if (visited.has(resolve(entry.path))) continue;
      if (resolve(entry.path) === resolve(join(paths.codexDir, "config.toml"))) continue;
      if (resolve(entry.path) === resolve(join(paths.codexDir, "hooks.json"))) continue;
      if (resolve(entry.path) === resolve(join(environment.homeDir, ".gemini", "settings.json"))) continue;
      if (resolve(entry.path) === resolve(join(paths.vibeDir, "hooks.toml"))) continue;
      visited.add(resolve(entry.path));
      removeOwnedPath(entry.path, entry.kind, request, state, undefined, entry.key);
    }
  }
}

function removeInstallerData(
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  // The sidecars are installed components. install-prefs and migrations are
  // retained as local state in the default mode: the migration ledger is what
  // prevents a later reinstall from mistaking separately installed extras for
  // obsolete installer copies. Purge removes those files through its inventory.
  const sidecarPaths = [
    join(state.dataDir, "vendor", "sem"),
    join(state.dataDir, "vendor", "agent-terminal"),
    join(state.dataDir, "vendor", "call-flow"),
  ];
  const hadManagedSidecar = sidecarPaths.some(pathExists);
  for (const path of sidecarPaths) {
    removePath(path, request, state);
  }
  if (hadManagedSidecar) {
    removeEmptyOwnedParent(
      join(state.dataDir, "vendor"),
      ["sem", "agent-terminal", "call-flow"],
      request,
      state,
    );
  }
  // `usage-counts/` is left over from the usage counts for experimental
  // features, removed before they counted anything (approval
  // "remove-usage-counts"); v0.28.33's hidden `plannotator telemetry` could
  // still make it. Every uninstall removes it, purge or not. config.json keys
  // that command wrote (`usageCounts`) stay with the config and are ignored.
  removePath(join(state.dataDir, "usage-counts"), request, state);
  // The installers keep the Qwen Code extension's source here (Qwen reads it
  // only to install or update); the extension itself goes with `qwen
  // extensions uninstall` above.
  removePath(join(state.dataDir, "qwen-code"), request, state);
}

function purgeLocalData(
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  if (!pathExists(state.dataDir)) return;

  for (const name of PURGE_OWNED_TOP_LEVEL) {
    removePath(join(state.dataDir, name), request, state);
  }

  let remaining: string[];
  try {
    remaining = readdirSync(state.dataDir);
  } catch (error) {
    if (existsSync(state.dataDir)) {
      state.errors.push(
        `Could not inspect ${state.dataDir} after purge: ${formatError(error)}`,
      );
    }
    return;
  }

  if (request.dryRun) {
    const recognized = new Set<string>(PURGE_OWNED_TOP_LEVEL);
    const customEntries = remaining.filter(
      (name) =>
        !recognized.has(name) &&
        !(
          name === "vendor" &&
          directoryContainsOnly(
            join(state.dataDir, "vendor"),
            ["sem", "agent-terminal", "call-flow"],
          )
        ),
    );
    if (customEntries.length === 0) {
      state.planned.push(state.dataDir);
      return;
    }
    for (const name of customEntries) {
      state.preserved.push(
        `${join(state.dataDir, name)} (unrecognized custom entry)`,
      );
    }
    return;
  }

  if (remaining.length === 0) {
    removePath(state.dataDir, request, state);
    return;
  }

  const recognized = new Set<string>(PURGE_OWNED_TOP_LEVEL);
  for (const name of remaining) {
    const remainingPath = join(state.dataDir, name);
    if (recognized.has(name)) {
      state.errors.push(
        `Known Plannotator data entry remains after purge: ${remainingPath}.`,
      );
    } else {
      state.preserved.push(
        `${remainingPath} (unrecognized custom entry)`,
      );
    }
  }
}

async function removeWindowsPathEntry(
  request: UninstallRequest,
  environment: UninstallEnvironment,
  paths: ReturnType<typeof resolveOwnedPaths>,
  state: MutableUninstallResult,
): Promise<string | null> {
  if (environment.platform !== "win32") return null;

  const label = `Windows user PATH entry ${paths.windowsInstallDir}`;
  if (request.dryRun) {
    state.planned.push(label);
    return null;
  }

  const powershell =
    environment.which("powershell.exe") ||
    environment.which("pwsh.exe");
  if (!powershell) {
    state.errors.push(
      `Could not inspect the Windows user PATH; remove ${paths.windowsInstallDir} from PATH manually if present.`,
    );
    return null;
  }

  const result = await environment.runCommand(
    powershell,
    ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_PATH_SCRIPT],
    { PLANNOTATOR_UNINSTALL_PATH: paths.windowsInstallDir },
  );
  // The script echoes the original PATH only after the registry write
  // succeeded, so a parseable echo proves the edit happened however the
  // process ended afterwards: killed by the timeout while broadcasting, or
  // taken down by a native fault inside Add-Type / SendMessageTimeout that no
  // try/catch can intercept and that exits with an NTSTATUS code.
  const echoedOriginalPath = parseEchoedWindowsPath(result.stdout);
  if (result.exitCode === 0 || echoedOriginalPath !== null) {
    state.removed.push(label);
    if (result.exitCode !== 0) {
      state.warnings.push(
        `Removed ${paths.windowsInstallDir} from the Windows user PATH, but notifying open windows of the change ${result.timedOut ? "timed out" : `failed (exit ${result.exitCode})`}; new terminals pick up the change after you sign in again.`,
      );
    }
    if (echoedOriginalPath !== null) return echoedOriginalPath;
    state.errors.push(
      `Removed ${paths.windowsInstallDir} from the Windows user PATH but could not capture the original PATH for safe rollback.`,
    );
    state.warnings.push(
      `The Asis CLI remains at ${environment.execPath}, but its Windows PATH entry was removed without a usable backup. Run that full path to retry, then restore PATH manually if needed.`,
    );
  } else if (result.exitCode !== 3) {
    state.errors.push(
      `Could not remove ${paths.windowsInstallDir} from the Windows user PATH (${result.timedOut ? "command timed out" : `exit ${result.exitCode}`}).`,
    );
  }
  return null;
}

function parseEchoedWindowsPath(stdout: string | undefined): string | null {
  try {
    const originalPath: unknown = JSON.parse(stdout?.trim() ?? "");
    return typeof originalPath === "string" ? originalPath : null;
  } catch {
    return null;
  }
}

async function removeBinaries(
  request: UninstallRequest,
  environment: UninstallEnvironment,
  paths: ReturnType<typeof resolveOwnedPaths>,
  state: MutableUninstallResult,
): Promise<void> {
  const verifiableBinaries: Array<{ path: string; entry?: OwnershipEntry }> = [];
  for (const binaryPath of paths.binaryPaths) {
    if (!pathExists(binaryPath)) continue;
    const verification = verifyTargetForUninstall(
      binaryPath,
      undefined,
      "binary",
      state.manifestState,
      environment.platform,
    );
    if (verification.decision === "preserve") {
      state.preserved.push(`${binaryPath} (${verification.reason})`);
      continue;
    }
    if (verification.decision === "remove") {
      verifiableBinaries.push({ path: binaryPath, entry: verification.entry });
    }
  }

  const currentBinary = verifiableBinaries.find((item) =>
    pathsReferToSameEntry(
      item.path,
      environment.execPath,
      environment.platform,
    ),
  );
  const inactiveBinaries = verifiableBinaries.filter(
    (item) => item !== currentBinary,
  );

  for (const item of inactiveBinaries) {
    if (request.dryRun) {
      state.planned.push(item.path);
      continue;
    }
    removePath(item.path, request, state, undefined, item.entry);
    if (state.errors.length > 0) return;
    if (item.entry && !state.reported.has(item.path)) state.removedManifestKeys.add(item.entry.key);
  }

  const originalWindowsPath = await removeWindowsPathEntry(
    request,
    environment,
    paths,
    state,
  );
  if (state.errors.length > 0 || !currentBinary) return;

  if (request.dryRun) {
    state.planned.push(currentBinary.path);
    return;
  }

  if (environment.platform === "win32") {
    const scheduled = await environment.scheduleWindowsSelfDelete(
      currentBinary.path,
      pathsReferToSameEntry(
        dirname(currentBinary.path),
        paths.windowsInstallDir,
        environment.platform,
      )
        ? paths.windowsInstallDir
        : null,
    );
    if (scheduled) {
      state.removed.push(`${currentBinary.path} (scheduled after exit)`);
      if (currentBinary.entry) state.removedManifestKeys.add(currentBinary.entry.key);
    } else {
      state.errors.push(
        `Could not schedule removal of the running executable ${currentBinary.path}.`,
      );
      if (originalWindowsPath !== null) {
        await restoreWindowsPathEntry(
          environment,
          paths,
          originalWindowsPath,
          state,
        );
      }
    }
    return;
  }

  removePath(currentBinary.path, request, state, undefined, currentBinary.entry);
  if (currentBinary.entry && !state.reported.has(currentBinary.path)) {
    state.removedManifestKeys.add(currentBinary.entry.key);
  }
}

async function restoreWindowsPathEntry(
  environment: UninstallEnvironment,
  paths: ReturnType<typeof resolveOwnedPaths>,
  originalPath: string,
  state: MutableUninstallResult,
): Promise<void> {
  const powershell =
    environment.which("powershell.exe") ||
    environment.which("pwsh.exe");
  if (!powershell) return;

  const result = await environment.runCommand(
    powershell,
    ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_PATH_RESTORE_SCRIPT],
    { PLANNOTATOR_UNINSTALL_ORIGINAL_PATH: originalPath },
  );
  // Same proof as the removal: the sentinel is printed only after the
  // registry write, so its presence means the restore completed even if the
  // broadcast then timed out or faulted.
  const restored = (result.stdout ?? "")
    .split(/\r?\n/)
    .some((line) => line.trim() === WINDOWS_PATH_RESTORED_SENTINEL);
  if (result.exitCode !== 0 && !restored) {
    state.errors.push(
      `Could not restore ${paths.windowsInstallDir} to the Windows user PATH after self-delete scheduling failed (${result.timedOut ? "command timed out" : `exit ${result.exitCode}`}).`,
    );
    state.warnings.push(
      `The Asis CLI remains at ${environment.execPath}, but its Windows PATH entry could not be restored. Run that full path to retry, then restore PATH manually if needed.`,
    );
    return;
  }
  if (result.exitCode !== 0) {
    state.warnings.push(
      `Restored ${paths.windowsInstallDir} to the Windows user PATH, but notifying open windows of the change ${result.timedOut ? "timed out" : `failed (exit ${result.exitCode})`}; new terminals pick up the change after you sign in again.`,
    );
  }

  const label = `Windows user PATH entry ${paths.windowsInstallDir}`;
  const removedIndex = state.removed.indexOf(label);
  if (removedIndex >= 0) state.removed.splice(removedIndex, 1);
  state.preserved.push(`${label} (restored for retry)`);
}

function cleanupHooksJson(
  filePath: string,
  specs: readonly HookCleanupSpec[],
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
  policy: HookCleanupPolicy,
  label: string,
  manualCleanup: string,
  request: UninstallRequest,
  state: MutableUninstallResult,
): boolean {
  const recovery = { manualCleanup };
  const parsed = readJsonRecord(
    policy.owner,
    filePath,
    label,
    recovery,
    request,
    state,
  );
  if (!parsed) return false;
  const hookCtx = hookContextFor(filePath, state);
  if (request.dryRun) {
    reportRemainingHookReferences(
      policy.owner,
      parsed,
      filePath,
      binaryPaths,
      platform,
      policy.allowRelocatedBinary,
      request,
      state,
      specs,
      new Set(),
    );
  }

  const hooks = asRecord(parsed.hooks);
  if (!hooks) return false;

  let changed = false;
  for (const spec of specs) {
    const entries = hooks[spec.event];
    if (!Array.isArray(entries)) continue;

    const nextEntries: unknown[] = [];
    let eventChanged = false;
    for (const value of entries) {
      const entry = asRecord(value);
      if (
        !entry ||
        (spec.matcher !== undefined && entry.matcher !== spec.matcher)
      ) {
        nextEntries.push(value);
        continue;
      }

      const hookEntries = entry.hooks;
      if (!Array.isArray(hookEntries)) {
        nextEntries.push(value);
        continue;
      }

      const nextHooks = hookEntries.filter(
        (hook) =>
          !isManagedHook(
            hook,
            binaryPaths,
            spec,
            platform,
            policy.allowRelocatedBinary,
            hookCtx,
          ),
      );
      if (nextHooks.length === hookEntries.length) {
        nextEntries.push(value);
        continue;
      }

      changed = true;
      eventChanged = true;
      if (nextHooks.length === 0 && hasOnlyKeys(entry, ["matcher", "hooks"])) {
        continue;
      }
      nextEntries.push({ ...entry, hooks: nextHooks });
    }

    if (!eventChanged) continue;
    if (nextEntries.length === 0) delete hooks[spec.event];
    else hooks[spec.event] = nextEntries;
  }

  if (!changed) {
    return false;
  }
  if (Object.keys(hooks).length === 0) delete parsed.hooks;
  else parsed.hooks = hooks;

  const shouldRemoveFile = policy.removeFileWhenEmpty && Object.keys(parsed).length === 0;
  if (shouldRemoveFile) {
    removePath(
      filePath,
      request,
      state,
      recovery,
      manifestEntryForPath(state.manifestState, filePath),
    );
    return true;
  }

  if (request.dryRun) {
    state.planned.push(`${label} in ${filePath}`);
    return true;
  }

  writeJson(filePath, parsed, label, recovery, request, state);
  return true;
}

function hasRemainingCodexHooks(
  filePath: string,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
  hookCtx: HookMatchContext,
  projectAsisRemoval: boolean,
): "none" | "remain" | "unverified" {
  if (!existsSync(filePath)) return "none";
  try {
    const parsed = asRecord(JSON.parse(readFileSync(filePath, "utf8")) as unknown);
    const hooks = parsed ? asRecord(parsed.hooks) : null;
    if (!hooks) return "none";
    for (const [event, entries] of Object.entries(hooks)) {
      if (!Array.isArray(entries) || entries.length === 0) continue;
      if (event !== "Stop") return "remain";
      if (!projectAsisRemoval) return "remain";
      const stopHasNonAsis = entries.some((entry) => {
        const rec = asRecord(entry);
        if (!rec || !Array.isArray(rec.hooks) || rec.hooks.length === 0) return true;
        if (
          rec.hooks.some(
            (hook) =>
              !isManagedHook(hook, binaryPaths, { event: "Stop", suffix: "" }, platform, false, hookCtx),
          )
        ) {
          return true;
        }
        // Custom non-hook fields on the entry survive Asis removal.
        return !hasOnlyKeys(rec, ["matcher", "hooks"]);
      });
      if (stopHasNonAsis) return "remain";
    }
    return "none";
  } catch {
    return "unverified";
  }
}

function cleanupCodexConfig(
  filePath: string,
  codexHooksPath: string,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  if (!existsSync(filePath)) return;
  const recovery = {
    manualCleanup: `Make ${filePath} readable and writable. If it was created solely by Asis and no Codex hooks remain, delete the file; otherwise leave its custom content in place.`,
  };

  const entry = manifestEntryForPath(state.manifestState, filePath);
  const remainingHooksStatus = hasRemainingCodexHooks(
    codexHooksPath,
    binaryPaths,
    platform,
    hookContextFor(codexHooksPath, state),
    request.dryRun,
  );
  if (remainingHooksStatus === "remain") {
    if (!request.dryRun && entry) state.removedManifestKeys.add(entry.key);
    state.preserved.push(`${filePath} (Codex hooks remain in ${codexHooksPath})`);
    return;
  }
  if (remainingHooksStatus === "unverified") {
    if (!request.dryRun && entry) state.removedManifestKeys.add(entry.key);
    state.preserved.push(`${filePath} (Codex hooks file could not be verified)`);
    return;
  }

  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    reportUnreadableConfig("Codex", { file: filePath, reason: describeFsError(error) }, request, state);
    return;
  }

  const meaningfulLines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
  const isInstallerTemplate =
    meaningfulLines.length === 2 &&
    meaningfulLines[0] === "[features]" &&
    /^hooks\s*=\s*true$/.test(meaningfulLines[1]);

  if (!isInstallerTemplate) {
    if (!request.dryRun && entry) state.removedManifestKeys.add(entry.key);
    return;
  }

  // Without a valid manifest proving Asis created config.toml from scratch with matching sha256 & mode,
  // config.toml is ambiguous (could belong to Plannotator or user) and MUST be preserved.
  if (!entry || entry.origin !== "created") {
    if (!request.dryRun && entry) state.removedManifestKeys.add(entry.key);
    state.preserved.push(`${filePath} (not exclusively created by Asis)`);
    return;
  }
  removeOwnedPath(filePath, "hook-file", request, state, recovery, entry.key);
}

const VIBE_MANAGED_START = "# >>> asis-managed-vibe-hooks";
const VIBE_MANAGED_END = "# <<< asis-managed-vibe-hooks";

/**
 * Strip Asis's managed hook block from $VIBE_HOME/hooks.toml.
 * Leaves Plannotator and user hooks untouched.
 */
function cleanupVibeHooks(
  filePath: string,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  const recovery = {
    manualCleanup: `Make ${filePath} readable and writable. Remove the lines between and including the "${VIBE_MANAGED_START}" and "${VIBE_MANAGED_END}" markers; keep every other hook.`,
  };
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    if (!isMissingPathError(error)) reportUnreadableConfig("Mistral Vibe", { file: filePath, reason: describeFsError(error) }, request, state);
    return;
  }

  const lines = content.split(/\r?\n/);
  const nextLines: string[] = [];
  let skipping = false;
  let sawStart = false;
  let hookIndex = -1;
  const removedHookIndices = new Set<number>();
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[\[\s*(?:hooks|"hooks"|'hooks')\s*\]\]/.test(trimmed)) {
      hookIndex++;
      if (skipping) removedHookIndices.add(hookIndex);
    }
    if (!skipping && trimmed.startsWith(VIBE_MANAGED_START)) {
      skipping = true;
      sawStart = true;
      continue;
    }
    if (skipping) {
      if (trimmed.startsWith(VIBE_MANAGED_END)) {
        skipping = false;
      }
      continue;
    }
    nextLines.push(line);
  }

  const original = parseVibeHooks(filePath, content, request, state);
  if (state.reported.has(filePath)) return;
  if (!sawStart) {
    if (request.dryRun) {
      reportRemainingHookReferences("Mistral Vibe", original, filePath, binaryPaths, platform, false, request, state, [], new Set());
    }
    return;
  }

  const entry = manifestEntryForPath(state.manifestState, filePath);
  const remaining = nextLines.filter((line) => line.trim().length > 0);
  if (remaining.length === 0 && entry?.origin === "created") {
    const verification = verifyTargetForUninstall(
      filePath,
      entry.key,
      "hook-file",
      state.manifestState,
      state.platform,
    );
    if (verification.decision === "missing") return;
    if (verification.decision === "preserve") {
      if (request.dryRun) {
        reportRemainingHookReferences("Mistral Vibe", original, filePath, binaryPaths, platform, false, request, state, [], new Set());
      }
      state.preserved.push(`${filePath} (${verification.reason})`);
      return;
    }
    if (request.dryRun) {
      reportRemainingHookReferences("Mistral Vibe", original, filePath, binaryPaths, platform, false, request, state, [], removedHookIndices);
    }
    removePath(filePath, request, state, recovery, verification.entry);
    if (!request.dryRun && verification.entry && !state.reported.has(filePath)) {
      state.removedManifestKeys.add(verification.entry.key);
    }
    return;
  }

  if (request.dryRun) {
    reportRemainingHookReferences("Mistral Vibe", original, filePath, binaryPaths, platform, false, request, state, [], removedHookIndices);
  }

  const label = "Asis Vibe plan-review hook";
  if (request.dryRun) {
    state.planned.push(`${label} in ${filePath}`);
    return;
  }

  const lineEnding = content.includes("\r\n") ? "\r\n" : "\n";
  const nextContent = nextLines.join(lineEnding).replace(/\s+$/, lineEnding);
  writeTextUpdate(filePath, nextContent, label, recovery, request, state);
  if (entry && !state.reported.has(filePath)) state.removedManifestKeys.add(entry.key);
}

function cleanupGeminiSettings(
  filePath: string,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  const recovery = {
    manualCleanup: `Make ${filePath} a readable, writable strict JSON object. Remove only Asis command hooks from hooks.BeforeTool entries whose matcher is "exit_plan_mode", then save the file.`,
  };
  const parsed = readJsonRecord(
    "Gemini CLI",
    filePath,
    "managed Gemini hooks",
    recovery,
    request,
    state,
  );
  if (!parsed) return;
  const hookCtx = hookContextFor(filePath, state);
  const originalSnapshot = request.dryRun ? structuredClone(parsed) : undefined;
  const wasInstallerTemplate = isGeminiInstallerTemplate(
    parsed,
    binaryPaths,
    platform,
    hookCtx,
  );

  const hooks = asRecord(parsed.hooks);
  const beforeTool = hooks?.BeforeTool;
  if (!hooks || !Array.isArray(beforeTool)) {
    if (request.dryRun) {
      reportRemainingHookReferences("Gemini CLI", parsed, filePath, binaryPaths, platform, false, request, state, [], new Set());
    }
    return;
  }

  let changed = false;
  const nextEntries: unknown[] = [];
  for (const value of beforeTool) {
    const entry = asRecord(value);
    if (
      !entry ||
      entry.matcher !== "exit_plan_mode" ||
      !Array.isArray(entry.hooks)
    ) {
      nextEntries.push(value);
      continue;
    }

    const nextHooks = entry.hooks.filter(
      (hook) => !isManagedHook(hook, binaryPaths, { event: "BeforeTool", matcher: "exit_plan_mode", suffix: "" }, platform, false, hookCtx),
    );
    if (nextHooks.length === entry.hooks.length) {
      nextEntries.push(value);
      continue;
    }

    changed = true;
    if (nextHooks.length === 0 && hasOnlyKeys(entry, ["matcher", "hooks"])) {
      continue;
    }
    nextEntries.push({ ...entry, hooks: nextHooks });
  }

  if (!changed) {
    if (request.dryRun) {
      reportRemainingHookReferences("Gemini CLI", originalSnapshot, filePath, binaryPaths, platform, false, request, state, [], new Set());
    }
    return;
  }
  if (nextEntries.length === 0) delete hooks.BeforeTool;
  else hooks.BeforeTool = nextEntries;
  if (Object.keys(hooks).length === 0) delete parsed.hooks;
  else parsed.hooks = hooks;

  const entry = manifestEntryForPath(state.manifestState, filePath);
  if (wasInstallerTemplate && entry?.origin === "created") {
    const verification = verifyTargetForUninstall(
      filePath,
      entry.key,
      "hook-file",
      state.manifestState,
      state.platform,
    );
    if (verification.decision === "missing") return;
    if (verification.decision === "preserve") {
      if (request.dryRun) {
        reportRemainingHookReferences("Gemini CLI", originalSnapshot, filePath, binaryPaths, platform, false, request, state, [], new Set());
      }
      state.preserved.push(`${filePath} (${verification.reason})`);
      return;
    }
    if (request.dryRun) {
      reportRemainingHookReferences("Gemini CLI", originalSnapshot, filePath, binaryPaths, platform, false, request, state,
        [{ event: "BeforeTool", matcher: "exit_plan_mode", suffix: "" }], new Set());
    }
    removePath(filePath, request, state, recovery, verification.entry);
    if (!request.dryRun && verification.entry && !state.reported.has(filePath)) {
      state.removedManifestKeys.add(verification.entry.key);
    }
    return;
  }

  if (request.dryRun) {
    reportRemainingHookReferences("Gemini CLI", originalSnapshot, filePath, binaryPaths, platform, false, request, state,
      [{ event: "BeforeTool", matcher: "exit_plan_mode", suffix: "" }], new Set());
    state.planned.push(`managed Gemini hook in ${filePath}`);
    return;
  }

  writeJson(
    filePath,
    parsed,
    "managed Gemini hook",
    recovery,
    request,
    state,
  );
  if (entry && !state.reported.has(filePath)) state.removedManifestKeys.add(entry.key);
}

function cleanupOpenCodeConfig(
  filePath: string,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  if (!existsSync(filePath)) return;
  const recovery = {
    manualCleanup: `Make ${filePath} readable, writable, and valid JSON or JSONC. Remove only @asis/opencode plugin array entries, then save the file.`,
  };

  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    reportUnreadableConfig("OpenCode", { file: filePath, reason: describeFsError(error) }, request, state);
    return;
  }

  const parseErrors: ParseError[] = [];
  const parsedValue: unknown = parseJsonc(content, parseErrors, {
    allowTrailingComma: true,
    disallowComments: false,
  });
  const parsed = asRecord(parsedValue);
  if (parseErrors.length > 0 || !parsed) {
    // Only fail if the file actually mentions @asis/opencode; never block on unrelated config when Asis isn't there.
    if (content.includes("@asis/opencode")) {
      reportMalformedSharedConfig(
        filePath,
        "it is not valid JSON or JSONC",
        "@asis/opencode plugin entries",
        recovery,
        request,
        state,
      );
    }
    return;
  }
  if (!Array.isArray(parsed.plugin)) return;

  const matchingIndexes = parsed.plugin
    .map((entry, index) =>
      isAsisOpenCodePlugin(entry) ? index : -1,
    )
    .filter((index) => index >= 0)
    .reverse();
  if (matchingIndexes.length === 0) return;

  if (request.dryRun) {
    state.planned.push(`@asis/opencode entry in ${filePath}`);
    return;
  }

  let updated = content;
  for (const index of matchingIndexes) {
    updated = removeJsoncArrayEntry(updated, ["plugin"], index);
  }
  writeTextUpdate(
    filePath,
    updated,
    "@asis/opencode entry",
    recovery,
    request,
    state,
  );
}

function removeJsoncArrayEntry(
  content: string,
  path: (string | number)[],
  index: number,
): string {
  const tree = parseTree(content, [], {
    allowTrailingComma: true,
    disallowComments: false,
  });
  const arrayNode = tree ? findNodeAtLocation(tree, path) : undefined;
  const children = arrayNode?.type === "array" ? arrayNode.children : undefined;
  const target = children?.[index];
  if (!arrayNode || !children || !target) return content;

  const targetEnd = target.offset + target.length;
  const next = children[index + 1];
  let commaOffset = findJsoncCommaOffset(
    content,
    targetEnd,
    next?.offset ?? arrayNode.offset + arrayNode.length,
  );
  if (commaOffset === null && index > 0) {
    const previous = children[index - 1];
    if (previous) {
      commaOffset = findJsoncCommaOffset(
        content,
        previous.offset + previous.length,
        target.offset,
      );
    }
  }

  const edits = [
    { offset: target.offset, length: target.length, content: "" },
  ];
  if (commaOffset !== null) {
    edits.push({ offset: commaOffset, length: 1, content: "" });
  }
  return applyEdits(content, edits);
}

function findJsoncCommaOffset(
  content: string,
  start: number,
  end: number,
): number | null {
  const segment = content.slice(start, end);
  const scanner = createScanner(segment, false);
  while (scanner.getPosition() < segment.length) {
    scanner.scan();
    if (
      scanner.getTokenLength() === 1 &&
      segment[scanner.getTokenOffset()] === ","
    ) {
      return start + scanner.getTokenOffset();
    }
  }
  return null;
}

function cleanupRecognizableKiroAgent(
  filePath: string,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  const recovery = {
    manualCleanup: `Make ${filePath} a readable, writable strict JSON object without changing its intent. If it is the installer-provided Asis Kiro agent, delete it; otherwise keep the repaired custom agent at that path.`,
  };
  const parsed = readJsonRecord(
    "Kiro",
    filePath,
    "the Asis Kiro agent",
    recovery,
    request,
    state,
  );
  if (!parsed) return;

  const prompt = typeof parsed.prompt === "string" ? parsed.prompt : "";
  const description =
    typeof parsed.description === "string" ? parsed.description : "";
  const recognizable =
    parsed.name === "asis" &&
    description.includes("Kiro custom agent wiring for Asis") &&
    (prompt.includes("an `asis` shell command") || prompt.includes("a `asis` shell command"));

  if (recognizable) {
    removeOwnedPath(filePath, "agent", request, state, recovery);
  } else {
    state.preserved.push(`${filePath} (custom or unrecognized Kiro agent)`);
  }
}

function cleanupRecognizableAmpPlugin(
  filePath: string,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  if (!existsSync(filePath)) return;
  const recovery = {
    manualCleanup: `Make ${filePath} readable and writable. If it contains the installer-provided Asis Amp plugin, delete it; otherwise keep the custom plugin at that path.`,
  };
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    reportUnreadableConfig("Amp", { file: filePath, reason: describeFsError(error) }, request, state);
    return;
  }

  const recognizable =
    content.includes('const CATEGORY = "Asis"') &&
    content.includes("export default function asisAmpPlugin") &&
    content.includes("ASIS_ORIGIN");

  if (recognizable) {
    removeOwnedPath(filePath, "plugin", request, state, recovery);
  } else {
    state.preserved.push(`${filePath} (custom or unrecognized Amp plugin)`);
  }
}

function readJsonRecord(
  owner: string,
  filePath: string,
  integration: string,
  recovery: HostCleanupRecovery,
  request: UninstallRequest,
  state: MutableUninstallResult,
): JsonRecord | null {
  // Already said this run (a host's plugin check reads the same settings.json): once is enough.
  if (state.reported.has(filePath)) return null;
  let content: string;
  try {
    content = readFileSync(filePath, "utf8");
  } catch (error) {
    if (isMissingPathError(error)) return null;
    reportUnreadableConfig(owner, { file: filePath, reason: describeFsError(error) }, request, state);
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(content);
    const record = asRecord(parsed);
    if (!record) {
      reportMalformedSharedConfig(
        filePath,
        "it is not a JSON object",
        integration,
        recovery,
        request,
        state,
      );
      return null;
    }
    return record;
  } catch {
    reportMalformedSharedConfig(
      filePath,
      "it is not strict JSON",
      integration,
      recovery,
      request,
      state,
    );
    return null;
  }
}

function reportMalformedSharedConfig(
  filePath: string,
  reason: string,
  integration: string,
  recovery: HostCleanupRecovery,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  state.reported.add(filePath);
  reportHostCleanupFailure(
    `Preserved ${filePath}`,
    `${reason}, so ${integration} cannot be classified safely`,
    recovery,
    request,
    state,
  );
}

function applyAtomicRewrite(
  filePath: string,
  nextContent: string,
  state: MutableUninstallResult,
): void {
  if (state.platform !== "win32" && existsSync(filePath)) {
    accessSync(filePath, fsConstants.W_OK);
  }
  let mode = 0o644;
  try {
    mode = lstatSync(filePath).mode & 0o777;
  } catch {
    mode = 0o644;
  }
  const entry = manifestEntryForPath(state.manifestState, filePath);
  if (entry && state.manifestState.status === "valid") {
    executeWithJournal(
      state.ownershipDir,
      {
        op: "remove",
        entryKey: entry.key,
        kind: entry.kind,
        origin: "shared",
        targetPath: filePath,
        platform: state.platform,
        computePlannedEntry: () => null,
      },
      () => writeAtomicFile(filePath, nextContent, mode),
    );
    state.removedManifestKeys.add(entry.key);
    return;
  }
  writeAtomicFile(filePath, nextContent, mode);
}

function writeJson(
  filePath: string,
  value: JsonRecord,
  label: string,
  recovery: HostCleanupRecovery,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  try {
    const original = readFileSync(filePath, "utf8");
    const lineEnding = original.includes("\r\n") ? "\r\n" : "\n";
    const indentation = original.match(/\r?\n([\t ]+)\S/)?.[1];
    const trailingNewline = /\r?\n$/.test(original);
    const serialized = JSON.stringify(value, null, indentation)
      .replace(/\n/g, lineEnding);
    applyAtomicRewrite(
      filePath,
      `${serialized}${trailingNewline ? lineEnding : ""}`,
      state,
    );
    state.removed.push(`${label} in ${filePath}`);
  } catch (error) {
    state.reported.add(filePath);
    reportHostCleanupFailure(
      `Could not update ${filePath}`,
      formatError(error),
      recovery,
      request,
      state,
    );
  }
}

function writeTextUpdate(
  filePath: string,
  content: string,
  label: string,
  recovery: HostCleanupRecovery,
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  try {
    applyAtomicRewrite(filePath, content, state);
    state.removed.push(`${label} in ${filePath}`);
  } catch (error) {
    state.reported.add(filePath);
    reportHostCleanupFailure(
      `Could not update ${filePath}`,
      formatError(error),
      recovery,
      request,
      state,
    );
  }
}

function directoryContainsOnly(
  directory: string,
  allowedEntries: readonly string[],
): boolean {
  try {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    const allowed = new Set(allowedEntries);
    const entries = readdirSync(directory);
    return (
      entries.length > 0 &&
      entries.every((entry) => allowed.has(entry))
    );
  } catch {
    return false;
  }
}

function removeEmptyOwnedParent(
  directory: string,
  plannedChildren: readonly string[],
  request: UninstallRequest,
  state: MutableUninstallResult,
): void {
  let entries: string[];
  try {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return;
    entries = readdirSync(directory);
  } catch (error) {
    if (isMissingPathError(error)) return;
    state.errors.push(`Could not inspect ${directory}: ${formatError(error)}`);
    return;
  }

  if (request.dryRun) {
    const planned = new Set(plannedChildren);
    if (!entries.every((entry) => planned.has(entry))) return;
  } else if (entries.length > 0) {
    return;
  }
  removePath(directory, request, state);
}

function removePath(
  path: string,
  request: UninstallRequest,
  state: MutableUninstallResult,
  recovery?: HostCleanupRecovery,
  journalEntry?: OwnershipEntry,
): void {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if (isMissingPathError(error)) return;
    state.reported.add(path);
    if (recovery) {
      reportHostCleanupFailure(
        `Could not inspect ${path}`,
        formatError(error),
        recovery,
        request,
        state,
      );
    } else {
      state.errors.push(`Could not inspect ${path}: ${formatError(error)}`);
    }
    return;
  }

  if (request.dryRun) {
    state.planned.push(path);
    return;
  }

  const performDelete = () => {
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      rmSync(path, { recursive: true, force: true });
    } else {
      // Never route a symlink through recursive removal. Unlinking the directory
      // entry also gives hardlinked files the intended target-preserving behavior.
      unlinkSync(path);
    }
  };

  try {
    if (journalEntry && state.manifestState.status === "valid") {
      executeWithJournal(
        state.ownershipDir,
        {
          op: "remove",
          entryKey: journalEntry.key,
          kind: journalEntry.kind,
          origin: journalEntry.origin,
          targetPath: path,
          platform: state.platform,
          computePlannedEntry: () => null,
        },
        performDelete,
      );
    } else {
      performDelete();
    }
    state.removed.push(path);
  } catch (error) {
    state.reported.add(path);
    if (recovery) {
      reportHostCleanupFailure(
        `Could not remove ${path}`,
        formatError(error),
        recovery,
        request,
        state,
      );
    } else {
      state.errors.push(`Could not remove ${path}: ${formatError(error)}`);
    }
  }
}

function isGeminiInstallerTemplate(
  value: JsonRecord,
  binaryPaths: readonly string[],
  platform: NodeJS.Platform,
  hookCtx?: HookMatchContext,
): boolean {
  const hooks = asRecord(value.hooks);
  const experimental = asRecord(value.experimental);
  if (!hooks || !experimental || experimental.plan !== true) return false;
  if (!hasOnlyKeys(value, ["hooks", "experimental"])) return false;
  if (!hasOnlyKeys(experimental, ["plan"])) return false;

  const beforeTool = hooks.BeforeTool;
  if (
    !hasOnlyKeys(hooks, ["BeforeTool"]) ||
    !Array.isArray(beforeTool) ||
    beforeTool.length !== 1
  ) {
    return false;
  }

  const entry = asRecord(beforeTool[0]);
  if (
    !entry ||
    entry.matcher !== "exit_plan_mode" ||
    !hasOnlyKeys(entry, ["matcher", "hooks"]) ||
    !Array.isArray(entry.hooks) ||
    entry.hooks.length !== 1
  ) {
    return false;
  }

  const hook = asRecord(entry.hooks[0]);
  return (
    hook !== null &&
    hasOnlyKeys(hook, ["type", "command", "timeout"]) &&
    isManagedHook(hook, binaryPaths, { event: "BeforeTool", matcher: "exit_plan_mode", suffix: "" }, platform, false, hookCtx)
  );
}

function isAsisOpenCodePlugin(value: unknown): boolean {
  const spec =
    typeof value === "string"
      ? value
      : Array.isArray(value) && typeof value[0] === "string"
        ? value[0]
        : null;
  return spec !== null && /^@asis\/opencode(?:@|$)/.test(spec);
}

/**
 * Qwen Code's user folder: $QWEN_HOME (the folder itself, a leading ~
 * expanded, a relative path taken from the current folder) or ~/.qwen, as in
 * Qwen's Storage.getGlobalQwenDir.
 */
function resolveQwenDir(qwenHome: string | undefined, homeDir: string): string {
  const value = qwenHome?.trim();
  if (!value) return join(homeDir, ".qwen");
  if (value === "~") return homeDir;
  if (value.startsWith("~/") || value.startsWith("~\\")) return join(homeDir, value.slice(2));
  return resolve(value);
}

function asRecord(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : null;
}

function hasOnlyKeys(
  value: JsonRecord,
  allowed: readonly string[],
): boolean {
  const allowedSet = new Set(allowed);
  return Object.keys(value).every((key) => allowedSet.has(key));
}

function sameLexicalPath(
  left: string,
  right: string,
  platform: NodeJS.Platform,
): boolean {
  const normalizedLeft = normalize(resolve(left));
  const normalizedRight = normalize(resolve(right));
  return platform === "win32"
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight;
}

function pathsReferToSameEntry(
  left: string,
  right: string,
  platform: NodeJS.Platform,
): boolean {
  return comparePathEntries(left, right, platform) === "same";
}

function comparePathEntries(
  left: string,
  right: string,
  platform: NodeJS.Platform,
): PathRelation {
  // The lexical check is the conservative fallback for missing paths and also
  // preserves Windows path semantics in cross-platform tests. Existing aliases
  // are compared by filesystem identity so case, links, and mounts cannot hide
  // that two spellings refer to the same entry.
  if (sameLexicalPath(left, right, platform)) return "same";

  const leftIdentity = readPathIdentity(left);
  const rightIdentity = readPathIdentity(right);
  if (leftIdentity.kind === "error" || rightIdentity.kind === "error") {
    return "unknown";
  }
  if (leftIdentity.kind !== "found" || rightIdentity.kind !== "found") {
    return "different";
  }
  return sameIdentity(leftIdentity.identity, rightIdentity.identity)
    ? "same"
    : "different";
}

function readPathIdentity(path: string): PathIdentityResult {
  try {
    const stat = statSync(path, { bigint: true });
    return {
      kind: "found",
      identity: { device: stat.dev, inode: stat.ino },
    };
  } catch (error) {
    if (isMissingPathError(error)) return { kind: "missing" };
    return { kind: "error" };
  }
}

function sameIdentity(left: PathIdentity, right: PathIdentity): boolean {
  return left.device === right.device && left.inode === right.inode;
}

function uniquePaths(paths: readonly string[]): string[] {
  return [...new Set(paths.map((path) => normalize(resolve(path))))];
}

function getDataDirSafetyIssue(
  dataDir: string,
  homeDir: string,
  tempDir: string,
  platform: NodeJS.Platform,
): string | null {
  if (!isAbsolute(dataDir)) {
    return "the data directory is not absolute";
  }
  const root = parse(dataDir).root;
  const rootRelation = comparePathEntries(dataDir, root, platform);
  if (rootRelation === "same") {
    return "the data directory is a filesystem root";
  }
  if (rootRelation === "unknown") {
    return "the data directory identity relative to the filesystem root could not be verified";
  }

  const homeRelation = comparePathEntries(dataDir, homeDir, platform);
  if (homeRelation === "same") {
    return "the data directory is the home directory; choose a dedicated PLANNOTATOR_DATA_DIR";
  }
  if (homeRelation === "unknown") {
    return "the data directory identity relative to the home directory could not be verified";
  }

  const ancestorRelation = compareAncestorRelation(
    dataDir,
    homeDir,
    platform,
  );
  if (ancestorRelation === "same") {
    return `the data directory contains the home directory ${homeDir}`;
  }
  if (ancestorRelation === "unknown") {
    return "whether the data directory contains the home directory could not be verified";
  }

  const tempRelation = comparePathEntries(dataDir, tempDir, platform);
  if (tempRelation === "same") {
    return "the data directory is the shared temporary directory";
  }
  if (tempRelation === "unknown") {
    return "the data directory identity relative to the shared temporary directory could not be verified";
  }
  return null;
}

function getDataDirDestructiveBoundaryIssue(
  dataDir: string,
  homeDir: string,
  tempDir: string,
  platform: NodeJS.Platform,
  initialIdentity: PathIdentityResult,
): string | null {
  const currentSafetyIssue =
    getDataDirSafetyIssue(dataDir, homeDir, tempDir, platform) ??
    inspectDataDir(dataDir);
  if (currentSafetyIssue) {
    return `the data directory changed after initial validation (${currentSafetyIssue})`;
  }

  const currentIdentity = readPathIdentity(dataDir);
  if (
    initialIdentity.kind === "error" ||
    currentIdentity.kind === "error"
  ) {
    return "the data directory identity could not be revalidated after host cleanup";
  }
  if (initialIdentity.kind !== currentIdentity.kind) {
    return "the data directory changed after initial validation";
  }
  if (
    initialIdentity.kind === "found" &&
    currentIdentity.kind === "found" &&
    !sameIdentity(initialIdentity.identity, currentIdentity.identity)
  ) {
    return "the data directory changed after initial validation";
  }
  return null;
}

function inspectDataDir(dataDir: string): string | null {
  try {
    const stat = lstatSync(dataDir);
    if (stat.isSymbolicLink()) {
      return "the data directory is a symlink; set PLANNOTATOR_DATA_DIR to its resolved target and retry";
    }
    if (!stat.isDirectory()) {
      return "the data path is not a directory";
    }
  } catch (error) {
    if (isMissingPathError(error)) return null;
    return `the data directory could not be inspected (${formatError(error)})`;
  }
  return null;
}

function compareAncestorRelation(
  parent: string,
  child: string,
  platform: NodeJS.Platform,
): PathRelation {
  const resolvedParent = resolve(parent);
  const resolvedChild = resolve(child);
  const rel = platform === "win32"
    ? relative(resolvedParent.toLowerCase(), resolvedChild.toLowerCase())
    : relative(resolvedParent, resolvedChild);
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
    return "same";
  }

  const parentIdentity = readPathIdentity(resolvedParent);
  if (parentIdentity.kind === "error") return "unknown";
  if (parentIdentity.kind === "missing") return "different";

  // A string-relative check cannot recognize a case alias, bind mount, or
  // symlinked parent. Walk the existing child's ancestors and compare their
  // device/inode pairs with the proposed purge root instead.
  let current = resolvedChild;
  while (true) {
    const currentIdentity = readPathIdentity(current);
    if (currentIdentity.kind === "error") return "unknown";
    if (
      currentIdentity.kind === "found" &&
      sameIdentity(parentIdentity.identity, currentIdentity.identity)
    ) {
      return "same";
    }

    const next = dirname(current);
    if (next === current) return "different";
    current = next;
  }
}

async function defaultRunCommand(
  command: string,
  args: readonly string[],
  env?: Readonly<Record<string, string>>,
): Promise<UninstallCommandResult> {
  let proc: Bun.Subprocess<"ignore", "pipe", "ignore">;
  try {
    proc = Bun.spawn([command, ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { ...process.env, ...env },
      windowsHide: true,
    });
  } catch {
    return { exitCode: 1, timedOut: false };
  }

  const stdoutPromise = new Response(proc.stdout).text().catch(() => "");

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<number>((resolveTimeout) => {
    timer = setTimeout(() => {
      timedOut = true;
      proc.kill();
      resolveTimeout(124);
    }, 15_000);
  });
  const exitCode = await Promise.race([proc.exited, timeout]);
  if (timer) clearTimeout(timer);
  return { exitCode, timedOut, stdout: await stdoutPromise };
}

async function defaultScheduleWindowsSelfDelete(
  target: string,
  parent: string | null,
): Promise<boolean> {
  const powershell = Bun.which("powershell.exe", { PATH: childPath() }) || Bun.which("pwsh.exe", { PATH: childPath() });
  if (!powershell) return false;

  try {
    const proc = Bun.spawn(
      [
        powershell,
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        WINDOWS_SELF_DELETE_BOOTSTRAP_SCRIPT,
      ],
      {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
        env: {
          ...process.env,
          PLANNOTATOR_UNINSTALL_TARGET: target,
          PLANNOTATOR_UNINSTALL_PARENT: parent ?? "",
          PLANNOTATOR_UNINSTALL_DELETE_SCRIPT: Buffer.from(
            WINDOWS_SELF_DELETE_SCRIPT,
            "utf16le",
          ).toString("base64"),
        },
      },
    );
    return await proc.exited === 0;
  } catch {
    return false;
  }
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pathExists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    return !isMissingPathError(error);
  }
}

function isMissingPathError(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}
