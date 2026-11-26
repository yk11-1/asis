import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { getAsisStateDir, getDefaultPlannotatorDataDir } from "../packages/shared/data-dir";
import { INBOX_START_LOCK, inboxStatus, isPidAlive, stopInbox } from "../packages/shared/inbox/registry";
import { executeWithJournal, getManifestPath, inspectJournalRecovery, sha256Buffer, writeAtomicFile, type OwnershipEntry } from "../packages/server/install-ownership";
import { copyAsisData, noLinks, publishNoReplace } from "./asis-data-migrate";

export const BRAVE_SINGLE_TAB = String.raw`#!/usr/bin/env python3
import json
import os
import re
import socket
import stat
import subprocess
import sys
import time

try:
    config = os.environ.get("XDG_CONFIG_HOME") or os.path.join(os.environ["HOME"], ".config")
    path = os.path.join(config, "BraveSoftware", "Brave-Browser", "SingletonSocket")
    info = os.stat(path)
    if not stat.S_ISSOCK(info.st_mode) or info.st_uid != os.getuid():
        raise ValueError("SingletonSocket must be a socket owned by this user")
    result = subprocess.run(["hyprctl", "clients", "-j"], check=True, capture_output=True, timeout=2)
    windows = [client for client in json.loads(result.stdout)
               if client.get("class") == "brave-browser" and client.get("address")]
    if not windows:
        raise ValueError("no Brave window")
    window = min(windows, key=lambda client: client.get("focusHistoryID", 0))["address"]
    if not re.fullmatch(r"0x[0-9a-fA-F]+", window):
        raise ValueError("invalid Brave window address")
    commands = [
        ["hyprctl", "dispatch", 'hl.dsp.focus({ window = "address:' + window + '" })'],
        ["hyprctl", "dispatch", "focuswindow", "address:" + window],
    ]
    for command in commands:
        focus = subprocess.run(command, capture_output=True, timeout=2)
        if focus.returncode == 0 and focus.stdout.strip() == b"ok":
            break
    else:
        raise ValueError("could not focus the Brave window")
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
        connection.settimeout(2)
        connection.connect(path)
        import struct
        _, uid, _ = struct.unpack("3i", connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
        if uid != os.getuid():
            raise ValueError("SingletonSocket peer belongs to another user")
        payload = ["START", os.getcwd(), "browser", *sys.argv[1:]]
        connection.sendall(b"\0".join(os.fsencode(arg) for arg in payload))
        connection.shutdown(socket.SHUT_WR)
        reply = b""
        deadline = time.monotonic() + 2
        while len(reply) < 4:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Brave acknowledgment timed out")
            connection.settimeout(remaining)
            chunk = connection.recv(4 - len(reply))
            if not chunk:
                break
            reply += chunk
        if reply != b"ACK":
            raise ValueError("Brave did not acknowledge the tab request")
except (OSError, ValueError, TypeError, subprocess.SubprocessError) as error:
    sys.exit("brave-single-tab: " + str(error))
`;

const PHASES = {
  "1": ["prepare", "browser", "binary", "hooks-and-mcp", "inbox-restart"],
  "2": ["quiesce", "migrate", "selector", "resume"],
} as const;
type Phase = keyof typeof PHASES;
type Snapshot = { sha: string; mode: number } | null;
type Change = { path: string; before: Snapshot; after: Snapshot; slot: string };
type Run = {
  version: 1;
  paths: Paths;
  prepared: Record<string, Change>;
  oldEntry: OwnershipEntry | null;
  complete: string[];
  pending?: string;
  migrationIdentity?: string;
  upstreamWasRunning?: boolean;
};
type Paths = {
  home: string; state: string; legacy: string; data: string; run: string;
  binary: string; upstream: string; browser: string; selector: string;
  hooks: string; codex: string; antigravity: string; claude?: string;
};

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

function privateFile(path: string): { bytes: Buffer; snapshot: NonNullable<Snapshot> } | null {
  let stat;
  try { stat = lstatSync(path); } catch (error) { if (isMissing(error)) return null; throw error; }
  if (!stat.isFile() || realpathSync(path) !== path) throw new Error("Unsafe cutover file: " + path);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) throw new Error("Cutover file replaced: " + path);
    const bytes = readFileSync(fd);
    const after = lstatSync(path);
    if (after.dev !== opened.dev || after.ino !== opened.ino || after.ctimeMs !== opened.ctimeMs) {
      throw new Error("Cutover file changed during inspection: " + path);
    }
    return { bytes, snapshot: { sha: sha256Buffer(bytes), mode: stat.mode & 0o777 } };
  } finally { closeSync(fd); }
}
const snapshot = (path: string) => privateFile(path)?.snapshot ?? null;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function assertWithin(root: string, path: string): void {
  if (!path.startsWith(root + sep)) throw new Error("Path must be inside " + root + ": " + path);
}

function syncParent(path: string): void {
  const fd = openSync(dirname(path), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function atomic(path: string, bytes: string | Buffer, mode = 0o600): void {
  writeAtomicFile(path, bytes, mode);
  syncParent(path);
}

function directoryIdentity(path: string): string | undefined {
  try {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || realpathSync(path) !== path) throw new Error("Unsafe data root: " + path);
    return stat.dev + ":" + stat.ino;
  } catch (error) { if (!isMissing(error)) throw error; }
}

function tomlCommand(source: string, binary: string): string {
  // Keep every byte outside the existing command value, including comments and CRLF.
  const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let inSection = false;
  let sections = 0;
  let commands = 0;
  const result = lines.map((line) => {
    if (/^[ \t]*\[/.test(line)) {
      inSection = /^[ \t]*\[mcp_servers\.plannotator-inbox\][ \t]*(?:#[^\r\n]*)?\r?\n?$/.test(line);
      if (inSection) sections++;
    }
    if (!inSection) return line;
    return line.replace(/^([ \t]*command[ \t]*=[ \t]*)("(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')/, (_, prefix: string) => {
      commands++;
      return prefix + JSON.stringify(binary);
    });
  });
  if (sections !== 1 || commands !== 1) throw new Error("Expected one Codex Inbox MCP command");
  return result.join("");
}

function hasCodexStopHookTrust(codexPath: string, hooksPath: string): boolean {
  const file = privateFile(codexPath);
  if (!file) return false;
  const escapedHooks = hooksPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const headerRe = new RegExp(`^[ \\t]*\\[hooks\\.state\\."${escapedHooks}:stop:[^"\\r\\n]*"\\][ \\t]*(?:#[^\\r\\n]*)?\\r?\\n?$`);
  let inTrustSection = false;
  for (const line of file.bytes.toString("utf8").match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (/^[ \t]*\[/.test(line)) {
      inTrustSection = headerRe.test(line);
      continue;
    }
    if (inTrustSection && /^[ \t]*trusted_hash[ \t]*=/.test(line)) return true;
  }
  return false;
}

// Resolve the JSON editor already used by the server's uninstaller.
const { applyEdits, findNodeAtLocation, modify, parseTree } =
  createRequire(new URL("../packages/server/package.json", import.meta.url))("jsonc-parser");

function jsonCommands(source: string, targets: { path: (string | number)[]; command: string }[]): string {
  const errors: unknown[] = [];
  const tree = parseTree(source, errors);
  if (errors.length || !tree) throw new Error("Invalid cutover JSON");
  const edits = targets.map(({ path, command }) => {
    const node = findNodeAtLocation(tree, path);
    if (node?.type !== "string") throw new Error("Missing command: " + path.join("."));
    return { offset: node.offset, length: node.length, content: JSON.stringify(command) };
  });
  return applyEdits(source, edits);
}

type FileSnapshot = ReturnType<typeof privateFile>;

function edits(paths: Paths, before: ReadonlyMap<string, FileSnapshot>): Record<string, string> {
  const read = (path: string) => {
    const file = before.get(path);
    if (!file) throw new Error("Missing configuration file: " + path);
    return file.bytes.toString("utf8");
  };
  const hookSource = read(paths.hooks);
  const hooks = JSON.parse(hookSource);
  const targets: { path: (string | number)[]; command: string }[] = [];
  for (const [groupIndex, group] of hooks.hooks.Stop.entries()) {
    for (const [hookIndex, hook] of group.hooks.entries()) {
      if (hook.type !== "command" || ![paths.upstream, "plannotator"].includes(hook.command)) continue;
      targets.push({
        path: ["hooks", "Stop", groupIndex, "hooks", hookIndex, "command"],
        command: shellWord(paths.binary) + " --browser " + shellWord(paths.browser),
      });
    }
  }
  if (targets.length !== 1) throw new Error("Expected one Plannotator Stop command");
  const inboxPath = ["mcpServers", "plannotator-inbox"];
  const mcpCommand = { path: [...inboxPath, "command"], command: paths.binary };
  const updated: Record<string, string> = {
    [paths.browser]: BRAVE_SINGLE_TAB,
    [paths.hooks]: jsonCommands(hookSource, targets),
    [paths.codex]: tomlCommand(read(paths.codex), paths.binary),
    [paths.antigravity]: jsonCommands(read(paths.antigravity), [mcpCommand]),
  };
  if (paths.claude) {
    const source = before.get(paths.claude)?.bytes.toString("utf8") ?? "{}\n";
    const claude = JSON.parse(source);
    updated[paths.claude] = claude.mcpServers?.["plannotator-inbox"]
      ? jsonCommands(source, [mcpCommand])
      : applyEdits(source, modify(source, inboxPath, { command: paths.binary, args: ["inbox", "mcp"] },
        { formattingOptions: { insertSpaces: true, tabSize: 2 } }));
  }
  return updated;
}

function shellWord(value: string): string {
  return /^[a-zA-Z0-9_./-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
}

function backup(run: string, path: string, before: FileSnapshot, after: Buffer | string, mode?: number): Change {
  if (!same(snapshot(path), before?.snapshot ?? null)) throw new Error("File changed during preparation: " + path);
  const slot = sha256Buffer(path);
  if (before) atomic(join(run, slot + ".before"), before.bytes);
  atomic(join(run, slot + ".after"), after);
  return { path, before: before?.snapshot ?? null, after: { sha: sha256Buffer(after), mode: mode ?? before?.snapshot.mode ?? 0o600 }, slot };
}

function applyFile(run: string, change: Change, reverse: boolean, mutate = true): void {
  const from = reverse ? change.after : change.before;
  const to = reverse ? change.before : change.after;
  const existing = snapshot(change.path);
  if (same(existing, to)) return;
  if (!same(existing, from)) throw new Error("File changed since preparation: " + change.path);
  if (!to) {
    if (mutate) {
      rmSync(change.path);
      syncParent(change.path);
    }
    return;
  }
  const stored = privateFile(join(run, change.slot + (reverse ? ".before" : ".after")));
  if (stored?.snapshot.sha !== to.sha) throw new Error("Cutover backup hash mismatch: " + change.path);
  if (mutate) atomic(change.path, stored.bytes, to.mode);
}

function binaryChange(run: Run, reverse: boolean): void {
  const { paths } = run;
  const change = run.prepared[paths.binary];
  applyFile(paths.run, change, reverse, false);
  const inspected = inspectJournalRecovery(paths.state);
  if (inspected.status !== "none" || inspected.manifestState.status === "corrupt") throw new Error("Ownership journal or manifest requires repair");
  const key = "binary:" + paths.binary;
  const recorded = inspected.manifestState.status === "valid" ? inspected.manifestState.manifest.entries[key] ?? null : null;
  const desired = reverse ? change.before : change.after;
  if (same(snapshot(paths.binary), desired) &&
      (reverse ? same(recorded, run.oldEntry) : recorded?.sha256 === desired?.sha && recorded?.mode === desired?.mode)) return;
  if (!reverse && !same(recorded, run.oldEntry)) throw new Error("Binary ownership changed since preparation");
  if (reverse && recorded?.sha256 !== change.after?.sha) throw new Error("Candidate binary ownership changed");
  executeWithJournal(paths.state, {
    op: reverse && !run.oldEntry ? "remove" : "install",
    entryKey: key, kind: "binary", origin: reverse && desired && !run.oldEntry ? "shared" : "created",
    targetPath: paths.binary,
    computePlannedEntry: (_previous, now) => reverse ? run.oldEntry : {
      key, product: "asis", kind: "binary", path: paths.binary, canonicalPath: paths.binary,
      origin: "created", sha256: desired!.sha, mode: desired!.mode,
      installedAt: run.oldEntry?.installedAt ?? now, updatedAt: now,
    },
  }, () => applyFile(paths.run, change, reverse));
}

function daemonExecutable(pid: number): string {
  return realpathSync("/proc/" + pid + "/exe");
}

async function stop(data: string, executables: string[]): Promise<void> {
  const status = await inboxStatus(data);
  if (status.state === "missing" || (status.state === "stopped" && !isPidAlive(status.entry.pid))) return;
  if (status.state !== "running" || !executables.includes(daemonExecutable(status.entry.pid))) {
    throw new Error("Cannot verify the Inbox daemon executable for " + data);
  }
  const result = await stopInbox(data, { escalate: false });
  if (result.state === "still_running") throw new Error("Inbox did not stop for " + data);
}

async function start(paths: Paths, root: string, executable: string): Promise<void> {
  const current = await inboxStatus(root);
  if (current.state === "running") {
    if (daemonExecutable(current.entry.pid) === executable) return;
    throw new Error("Another Inbox is running for " + root);
  }
  const protectedPaths = ["ping.json", "update-state.json"].map((file) => join(root, file));
  const before = protectedPaths.map(snapshot);
  const env = {
    ...process.env, HOME: paths.home, ASIS_DATA_DIR: undefined,
    PLANNOTATOR_DATA_DIR: executable === paths.upstream ? root : undefined, ASIS_STATE_DIR: paths.state,
    ASIS_BROWSER: "none", PLANNOTATOR_BROWSER: "none", PLANNOTATOR_INBOX_CONNECT: "0",
    NO_ANON_PING: "1", PLANNOTATOR_UPDATE_CHECK: "0",
  };
  if (executable === paths.binary) {
    const resolved = spawnSync(executable, ["data-dir"], { env, timeout: 5_000, encoding: "utf8" });
    if (resolved.status !== 0 || resolved.stdout.trim() !== root) throw new Error("Candidate resolved an unexpected data root");
  }
  const result = spawnSync(executable, ["inbox", "--background"], { env, timeout: 25_000, encoding: "utf8" });
  const status = await inboxStatus(root);
  if (result.status !== 0 || status.state !== "running" || daemonExecutable(status.entry.pid) !== executable) {
    throw new Error("Inbox did not start on " + root + ": " + (result.error?.message ?? result.stderr));
  }
  if (executable === paths.binary && !same(before, protectedPaths.map(snapshot))) {
    throw new Error("Candidate modified an update or telemetry file");
  }
}

function liveReviews(root: string): { pid: number; url: string; mode: string }[] {
  const sessions = join(root, "sessions");
  if (!directoryIdentity(sessions)) return [];
  const active = [];
  for (const entry of readdirSync(sessions)) {
    if (!entry.endsWith(".json")) continue;
    const file = privateFile(join(sessions, entry));
    if (!file) continue;
    const session = JSON.parse(file.bytes.toString("utf8"));
    if (Number.isInteger(session.pid) && session.pid > 0 && isPidAlive(session.pid)) active.push(session);
  }
  return active;
}

function assertNoReviews(root: string): void {
  const active = liveReviews(root);
  if (active.length) throw new Error("Active review sessions for " + root + ": " + active.map((session) => session.pid).join(", "));
}

async function closeReviews(root: string, executable: string): Promise<void> {
  for (const session of liveReviews(root)) {
    if (!["annotate", "review", "plan"].includes(session.mode) || daemonExecutable(session.pid) !== executable) {
      throw new Error("Cannot verify ownership of review session " + session.pid);
    }
    const url = new URL(session.url);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
      throw new Error("Cannot close a review without a local session URL");
    }
    const payload = await fetch(new URL(session.mode === "review" ? "/api/diff" : "/api/plan", url),
      { signal: AbortSignal.timeout(3_000), redirect: "error" });
    const { serverSession } = payload.ok ? await payload.json() : {};
    if (typeof serverSession !== "string" || !serverSession) throw new Error("Cannot verify review session nonce");
    const exit = new URL("/api/exit", url);
    exit.searchParams.set("serverSession", serverSession);
    const result = await fetch(exit, { method: "POST", signal: AbortSignal.timeout(3_000), redirect: "error", headers: { Origin: url.origin } });
    if (!result.ok) throw new Error("Could not close review session " + session.pid + ": HTTP " + result.status);
  }
  const deadline = Date.now() + 5_000;
  while (liveReviews(root).length && Date.now() < deadline) await Bun.sleep(50);
  assertNoReviews(root);
}

function save(run: Run): void {
  atomic(join(run.paths.run, "run.json"), JSON.stringify(run, null, 2) + "\n");
}

const daemon = { status: inboxStatus, start, stop };

async function assertLegacyIdle(root: string, inbox: typeof daemon): Promise<void> {
  const status = await inbox.status(root);
  let starting = false;
  try {
    lstatSync(join(root, "inbox", INBOX_START_LOCK));
    starting = true;
  } catch (error) { if (!isMissing(error)) throw error; }
  if (status.state === "running" || status.state === "busy" || starting) {
    throw new Error("Legacy Inbox is active or starting");
  }
}

async function transition(run: Run, step: string, reverse: boolean, inbox: typeof daemon): Promise<void> {
  const p = run.paths;
  const direction = (reverse ? "rollback:" : "apply:") + step;
  if (run.pending && run.pending !== direction && !(reverse && run.pending === "apply:" + step)) {
    throw new Error("Complete or roll back pending operation " + run.pending);
  }
  run.pending = direction;
  save(run);
  switch (step) {
    case "prepare":
      if (reverse && run.upstreamWasRunning) await inbox.start(p, p.legacy, p.upstream);
      break;
    case "browser":
      applyFile(p.run, run.prepared[p.browser], reverse);
      break;
    case "binary":
      binaryChange(run, reverse);
      break;
    case "hooks-and-mcp": {
      const paths = [p.hooks, p.codex, p.antigravity, ...(p.claude ? [p.claude] : [])];
      for (const path of paths) applyFile(p.run, run.prepared[path], reverse, false);
      for (const path of paths) applyFile(p.run, run.prepared[path], reverse);
      break;
    }
    case "inbox-restart":
      if (!reverse && run.upstreamWasRunning === undefined) {
        const current = await inbox.status(p.legacy);
        if (current.state === "running" && inbox === daemon &&
            daemonExecutable(current.entry.pid) !== p.upstream) throw new Error("Expected the upstream Inbox before phase 1");
        run.upstreamWasRunning = current.state === "running";
        save(run);
      }
      await inbox.stop(p.legacy, [p.upstream, p.binary]);
      if (!reverse) await inbox.start(p, p.legacy, p.binary);
      break;
    case "quiesce":
      if (reverse) await inbox.start(p, p.legacy, p.binary);
      else {
        await closeReviews(p.legacy, p.binary);
        await inbox.stop(p.legacy, [p.binary]);
      }
      break;
    case "migrate": {
      const hold = p.data + ".wave3-hold." + basename(p.run);
      if (reverse) {
        const current = directoryIdentity(p.data);
        if (!current && run.migrationIdentity && directoryIdentity(hold) === run.migrationIdentity) break;
        if (!current && !run.migrationIdentity) break;
        if (current && !run.migrationIdentity) {
          // The copy may have been published just before the controller exited.
          await copyAsisData(p.legacy, p.data);
          run.migrationIdentity = current;
          save(run);
        }
        if (!current || current !== run.migrationIdentity) throw new Error("Cannot verify migrated data root");
        publishNoReplace(p.data, hold);
        syncParent(hold);
      } else {
        assertNoReviews(p.legacy);
        await assertLegacyIdle(p.legacy, inbox);
        if (run.migrationIdentity && directoryIdentity(p.data) !== run.migrationIdentity) throw new Error("Migrated data root changed");
        mkdirSync(dirname(p.data), { recursive: true, mode: 0o700 });
        await copyAsisData(p.legacy, p.data);
        run.migrationIdentity = directoryIdentity(p.data);
      }
      break;
    }
    case "selector":
      if (!reverse) {
        if (!run.migrationIdentity || directoryIdentity(p.data) !== run.migrationIdentity) throw new Error("Migrated data root changed");
        assertNoReviews(p.legacy);
        await assertLegacyIdle(p.legacy, inbox);
      }
      applyFile(p.run, run.prepared[p.selector], reverse);
      break;
    case "resume":
      if (reverse) {
        await closeReviews(p.data, p.binary);
        await inbox.stop(p.data, [p.binary]);
      } else {
        if (!same(snapshot(p.selector), run.prepared[p.selector].after)) throw new Error("Active selector changed");
        await inbox.start(p, p.data, p.binary);
      }
      break;
  }
  run.complete = reverse ? run.complete.filter((done) => done !== step) : [...run.complete, step];
  delete run.pending;
  save(run);
}

export async function cutover(args: string[], inbox = daemon): Promise<unknown> {
  const { positionals, values } = parseArgs({
    args, allowPositionals: true, options: {
      phase: { type: "string" }, step: { type: "string" }, all: { type: "boolean" }, "run-dir": { type: "string" },
      candidate: { type: "string" }, "antigravity-config": { type: "string" }, "include-claude": { type: "boolean" },
      "legacy-root": { type: "string" }, "asis-root": { type: "string" }, "expected-binary-sha": { type: "string" },
    },
  });
  const [action, ...extra] = positionals;
  if (extra.length || !["inspect", "status", "apply", "rollback"].includes(action)) throw new Error("Expected inspect, status, apply or rollback");
  const home = realpathSync(homedir());
  const state = getAsisStateDir(home);
  const runDir = values["run-dir"];
  if (!runDir || !isAbsolute(runDir) || dirname(runDir) !== join(state, "wave3")) {
    throw new Error("--run-dir must be a direct child of " + join(state, "wave3"));
  }
  const path = join(runDir, "run.json");
  const existing = privateFile(path);
  if (existing && (lstatSync(runDir).mode & 0o777) !== 0o700) throw new Error("Cutover run directory must be private");
  const bin = join(home, ".local", "bin");
  const xdg = process.env.XDG_DATA_HOME?.trim() ?? "";
  const current: Run | undefined = existing ? JSON.parse(existing.bytes.toString("utf8")) : undefined;
  const antigravity = values["antigravity-config"];
  const paths: Paths = current?.paths ?? {
    home, state, run: runDir,
    legacy: resolve(values["legacy-root"] ?? getDefaultPlannotatorDataDir(home)),
    data: resolve(values["asis-root"] ?? join(isAbsolute(xdg) ? xdg : join(home, ".local", "share"), "asis")),
    binary: join(bin, "asis"), upstream: join(bin, "plannotator"), browser: join(bin, "brave-single-tab"),
    hooks: join(home, ".codex", "hooks.json"), codex: join(home, ".codex", "config.toml"),
    antigravity: antigravity ? resolve(antigravity) : "",
    claude: values["include-claude"] ? join(home, ".claude.json") : undefined,
    selector: join(state, "wave3", "active.json"),
  };
  if (paths.home !== home || paths.state !== state || paths.run !== runDir || (current && current.version !== 1)) throw new Error("Cutover run identity changed");
  const ownership = inspectJournalRecovery(state);
  const key = "binary:" + paths.binary;
  const oldEntry = ownership.manifestState.status === "valid" ? ownership.manifestState.manifest.entries[key] ?? null : null;
  const report = () => ({ paths, complete: current?.complete ?? [], pending: current?.pending,
    binary: snapshot(paths.binary), recordedBinary: oldEntry?.sha256 ?? null, manifest: snapshot(getManifestPath(state)),
    selector: snapshot(paths.selector), journal: ownership.status,
    codexStopHookReapprovalRequired: hasCodexStopHookTrust(paths.codex, paths.hooks) });
  if (action === "inspect" || action === "status") return report();
  const phase = values.phase as Phase;
  if (phase !== "1" && phase !== "2") throw new Error("Expected --phase 1 or 2");
  const steps = [...PHASES[phase]] as string[];
  const step = values.step;
  if (values.all ? action !== "rollback" || step : !step || !steps.includes(step)) throw new Error("Specify a valid --step or rollback --all");
  if (process.env.ASIS_DATA_DIR?.trim() || process.env.PLANNOTATOR_DATA_DIR?.trim()) {
    throw new Error("Unset data-directory overrides before applying or rolling back a cutover");
  }
  if (!current && !(action === "apply" && step === "prepare")) throw new Error("Prepare the run first");
  if (!paths.antigravity) throw new Error("Provide --antigravity-config for the T3 provider being migrated");
  assertWithin(home, paths.antigravity);
  // Also reject symlinked ancestors of paths that do not yet exist.
  for (const target of Object.values(paths)) {
    if (target && resolve(target) !== target) throw new Error("Non-canonical cutover path: " + target);
    let parent = target;
    while (parent) {
      try { await noLinks(parent); break; }
      catch (error) { if (!isMissing(error)) throw error; }
      parent = dirname(parent);
    }
  }
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  if ((lstatSync(runDir).mode & 0o777) !== 0o700) throw new Error("Cutover run directory must be private");
  const lock = join(runDir, "running.lock");
  mkdirSync(lock, { mode: 0o700 });
  try {
    if (!same(snapshot(path), existing?.snapshot ?? null)) throw new Error("Run changed while acquiring the lock");
    let run = current;
    if (!run) {
      if (ownership.status !== "none" || ownership.manifestState.status === "corrupt") throw new Error("Ownership state requires repair");
      if (paths.legacy !== getDefaultPlannotatorDataDir(home)) throw new Error("Legacy root differs from the Asis fallback");
      if (snapshot(paths.selector)) throw new Error("A data selector is already active");
      if (!directoryIdentity(paths.legacy) || directoryIdentity(paths.data)) throw new Error("Expected existing legacy data and an absent Asis destination");
      const candidate = values.candidate && privateFile(resolve(values.candidate));
      if (!candidate || !(candidate.snapshot.mode & 0o100)) throw new Error("Provide an executable --candidate");
      const binary = privateFile(paths.binary);
      if (binary && binary.snapshot.sha !== oldEntry?.sha256 && binary.snapshot.sha !== values["expected-binary-sha"]) {
        throw new Error("Asis binary drift; inspect and supply the verified --expected-binary-sha");
      }
      const manifest = privateFile(getManifestPath(state));
      if (manifest) atomic(join(runDir, "install-manifest.before.json"), manifest.bytes);
      const editPaths = [paths.browser, paths.hooks, paths.codex, paths.antigravity, ...(paths.claude ? [paths.claude] : [])];
      const originals = new Map(editPaths.map((file) => [file, privateFile(file)]));
      const prepared: Record<string, Change> = {};
      for (const [file, content] of Object.entries(edits(paths, originals))) {
        prepared[file] = backup(runDir, file, originals.get(file) ?? null, content, file === paths.browser ? 0o700 : undefined);
      }
      prepared[paths.binary] = backup(runDir, paths.binary, binary, candidate.bytes, 0o755);
      prepared[paths.selector] = backup(runDir, paths.selector, null, JSON.stringify({
        version: 1, mode: "asis-single-root", asisDataDir: paths.data, legacyDataDir: paths.legacy,
      }) + "\n");
      run = { version: 1, paths, prepared, oldEntry, complete: [] };
      save(run);
    }
    const order: string[] = [...PHASES["1"], ...PHASES["2"]];
    if (action === "apply" && step) {
      if (run.complete.includes(step)) return run.complete;
      if (order[run.complete.length] !== step) throw new Error("Apply " + order[run.complete.length] + " first");
      await transition(run, step, false, inbox);
    } else {
      const rollback = values.all ? steps.reverse() : [step!];
      for (const item of rollback) {
        const last = run.pending?.split(":")[1] ?? run.complete.at(-1);
        if (last !== item) {
          if (run.complete.includes(item)) throw new Error("Roll back " + last + " first");
          continue;
        }
        await transition(run, item, true, inbox);
      }
    }
    return run.complete;
  } finally { rmSync(lock, { recursive: true }); }
}

if (import.meta.main) {
  try { console.log(JSON.stringify(await cutover(process.argv.slice(2)), null, 2)); }
  catch (error) { console.error(String(error)); process.exitCode = 1; }
}
