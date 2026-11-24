/**
 * Asis install ownership manifest and crash-safe intent journal.
 *
 * Lives in Asis's own state directory (never inside ~/.plannotator /
 * PURGE_OWNED_TOP_LEVEL) so upstream Plannotator's uninstall --purge cannot
 * delete Asis's ownership ledger.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, posix, resolve, win32 } from "node:path";
import { parseT3HookCommand, t3HookProduct } from "@plannotator/shared/t3-hook-command";

export const ASIS_MANIFEST_VERSION = 1 as const;
export const ASIS_MANIFEST_FILENAME = "install-manifest.json";
export const ASIS_JOURNAL_FILENAME = "install-journal.json";
export const ASIS_LOCK_FILENAME = "install.lock";

export type OwnershipKind =
  | "binary"
  | "skill"
  | "command"
  | "agent"
  | "plugin"
  | "backup"
  | "hook-file"
  | "shared-config";

export type OwnershipOrigin = "created" | "shared";

export interface PreviousFileState {
  readonly existed: boolean;
  readonly isSymlink?: boolean;
  readonly sha256?: string;
  readonly mode?: number;
  readonly content?: string;
}

export interface OwnershipEntry {
  readonly key: string;
  readonly product: "asis";
  readonly kind: OwnershipKind;
  readonly path: string;
  readonly canonicalPath: string;
  readonly origin: OwnershipOrigin;
  readonly sha256?: string;
  readonly mode?: number;
  readonly matcher?: string;
  readonly command?: string;
  readonly dirEntries?: Readonly<Record<string, string>>;
  readonly previousState?: PreviousFileState;
  readonly installedAt: string;
  readonly updatedAt: string;
}

export interface AsisInstallManifest {
  readonly version: 1;
  readonly product: "asis";
  readonly updatedAt: string;
  readonly entries: Record<string, OwnershipEntry>;
}

export interface OwnershipJournalRecord {
  readonly version: 1;
  readonly id: string;
  readonly op: "install" | "update" | "remove" | "revert";
  readonly entryKey: string;
  readonly targetPath: string;
  readonly canonicalPath: string;
  readonly kind: OwnershipKind;
  readonly origin: OwnershipOrigin;
  readonly preState: PreviousFileState;
  readonly plannedEntry: OwnershipEntry | null;
  readonly createdAt: string;
}

export type ManifestReadResult =
  | { readonly status: "valid"; readonly manifest: AsisInstallManifest }
  | { readonly status: "missing" }
  | { readonly status: "corrupt"; readonly reason: string };

export type JournalRecoveryStatus =
  | "none"
  | "commit-planned"
  | "already-committed"
  | "discard-unwritten"
  | "preserve-ambiguous"
  | "corrupt-journal";

export interface JournalRecoveryPlan {
  readonly status: JournalRecoveryStatus;
  readonly manifestState: ManifestReadResult;
  readonly warning?: string;
  readonly journalPath: string;
}

export type OwnershipVerification =
  | { readonly decision: "remove"; readonly reason: string; readonly entry?: OwnershipEntry }
  | { readonly decision: "preserve"; readonly reason: string; readonly entry?: OwnershipEntry }
  | { readonly decision: "missing"; readonly entry?: OwnershipEntry };

export type InstallTargetCheck =
  | { readonly allowed: true; readonly origin: OwnershipOrigin; readonly previousState: PreviousFileState }
  | { readonly allowed: false; readonly reason: string };

export interface OwnershipEnvironment {
  readonly platform: NodeJS.Platform;
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

function expandLeadingTilde(value: string, homeDir: string): string {
  if (value === "~") return homeDir;
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return join(homeDir, value.slice(2));
  }
  return resolve(value);
}

/**
 * Resolve Asis's own state directory outside ~/.plannotator so upstream
 * Plannotator purge never touches Asis's ownership manifest or journal.
 */
export function resolveAsisOwnershipDir(environment: OwnershipEnvironment): string {
  const explicit = environment.env.ASIS_STATE_DIR?.trim();
  if (explicit) {
    return normalize(expandLeadingTilde(explicit, environment.homeDir));
  }
  if (environment.platform === "win32") {
    const rawLocalAppData = environment.env.LOCALAPPDATA?.trim();
    const isWindowsStylePath =
      process.platform === "win32" || /^[a-zA-Z]:[\\/]|^\\\\/.test(rawLocalAppData || environment.homeDir);
    if (isWindowsStylePath) {
      const localAppData = rawLocalAppData || win32.join(environment.homeDir, "AppData", "Local");
      return win32.normalize(win32.resolve(localAppData, "asis"));
    }
    const localAppData = rawLocalAppData || resolve(environment.homeDir, "AppData", "Local");
    return normalize(resolve(localAppData, "asis"));
  }
  const xdgState = environment.env.XDG_STATE_HOME?.trim();
  if (xdgState && isAbsolute(xdgState)) {
    return normalize(resolve(xdgState, "asis"));
  }
  return normalize(resolve(environment.homeDir, ".local", "state", "asis"));
}

export function getManifestPath(ownershipDir: string): string {
  return join(ownershipDir, ASIS_MANIFEST_FILENAME);
}

export function getJournalPath(ownershipDir: string): string {
  return join(ownershipDir, ASIS_JOURNAL_FILENAME);
}

export function getLockPath(ownershipDir: string): string {
  return join(ownershipDir, ASIS_LOCK_FILENAME);
}

const LOCK_WAIT_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleepSyncMs(ms: number): void {
  Atomics.wait(LOCK_WAIT_BUFFER, 0, 0, ms);
}

/**
 * Acquire an exclusive advisory lockfile (`O_EXCL`) for ownership mutations so
 * concurrent installers/uninstallers serialize safely around journal + write +
 * manifest commits.
 */
export function withOwnershipLock<T>(
  ownershipDir: string,
  fn: () => T,
  timeoutMs = 5000,
): T {
  mkdirSync(ownershipDir, { recursive: true, mode: 0o700 });
  const lockPath = getLockPath(ownershipDir);
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      const fd = openSync(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      try {
        const payload = `${JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })}\n`;
        writeSync(fd, payload);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      break;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {
        throw error;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for Asis ownership lock at ${lockPath}`);
      }
      sleepSyncMs(15);
    }
  }
  try {
    return fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      // Ignore if already unlinked.
    }
  }
}

export function canonicalizePath(targetPath: string): string {
  const resolved = resolve(targetPath);
  try {
    return normalize(realpathSync(resolved));
  } catch {
    const segments: string[] = [];
    let current = resolved;
    while (true) {
      try {
        const realBase = realpathSync(current);
        return normalize(join(realBase, ...segments.reverse()));
      } catch {
        const parent = dirname(current);
        if (parent === current) return normalize(resolved);
        segments.push(basename(current));
        current = parent;
      }
    }
  }
}

export function sha256Buffer(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

export function sha256File(filePath: string): string {
  return sha256Buffer(readFileSync(filePath));
}

export interface DirectorySnapshot {
  readonly sha256: string;
  readonly dirEntries: Record<string, string>;
  readonly hasSymlink: boolean;
}

/** Snapshot all entries (dirs, regular files, permissions, symlinks) in a skill directory. */
export function snapshotSkillDirectory(
  dirPath: string,
  platform: NodeJS.Platform = process.platform,
): DirectorySnapshot {
  const dirEntries: Record<string, string> = {};
  let hasSymlink = false;

  const visit = (currentDir: string, relPrefix: string): void => {
    const names = readdirSync(currentDir).sort();
    for (const name of names) {
      const fullPath = join(currentDir, name);
      const relPath = relPrefix ? posix.join(relPrefix, name) : name;
      const stat = lstatSync(fullPath);
      if (stat.isSymbolicLink()) {
        hasSymlink = true;
        let linkTarget = "";
        try {
          linkTarget = readlinkSync(fullPath);
        } catch {
          // Ignore unreadable symlink target.
        }
        dirEntries[relPath] = `symlink:${sha256Buffer(linkTarget)}`;
        continue;
      }
      if (stat.isDirectory()) {
        const modePart = platform !== "win32" ? `:mode=${(stat.mode & 0o777).toString(8)}` : "";
        dirEntries[`${relPath}/`] = `dir${modePart}`;
        visit(fullPath, relPath);
      } else if (stat.isFile()) {
        const modePart = platform !== "win32" ? `:mode=${(stat.mode & 0o777).toString(8)}` : "";
        dirEntries[relPath] = `file:${sha256File(fullPath)}${modePart}`;
      } else {
        dirEntries[relPath] = `special:${stat.mode}`;
      }
    }
  };

  visit(dirPath, "");
  const hash = createHash("sha256");
  for (const relPath of Object.keys(dirEntries).sort()) {
    hash.update(`${relPath}:${dirEntries[relPath]}\n`);
  }
  return { sha256: hash.digest("hex"), dirEntries, hasSymlink };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function isValidSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
}

function isValidEntry(value: unknown): value is OwnershipEntry {
  const rec = asRecord(value);
  if (!rec) return false;
  if (!isValidSha256(rec.sha256)) return false;
  return (
    typeof rec.key === "string" &&
    rec.product === "asis" &&
    typeof rec.kind === "string" &&
    typeof rec.path === "string" &&
    typeof rec.canonicalPath === "string" &&
    (rec.origin === "created" || rec.origin === "shared")
  );
}

export function createEmptyManifest(now = new Date().toISOString()): AsisInstallManifest {
  return {
    version: ASIS_MANIFEST_VERSION,
    product: "asis",
    updatedAt: now,
    entries: {},
  };
}

export function readManifest(ownershipDir: string): ManifestReadResult {
  const filePath = getManifestPath(ownershipDir);
  let raw: string;
  try {
    const stat = lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return { status: "corrupt", reason: "install manifest is not a regular file" };
    }
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return { status: "missing" };
    }
    return { status: "corrupt", reason: error instanceof Error ? error.message : String(error) };
  }

  try {
    const parsed = asRecord(JSON.parse(raw) as unknown);
    if (!parsed || parsed.version !== ASIS_MANIFEST_VERSION || parsed.product !== "asis") {
      return { status: "corrupt", reason: "unsupported or invalid install manifest version/product" };
    }
    const entriesRec = asRecord(parsed.entries);
    if (!entriesRec) {
      return { status: "corrupt", reason: "install manifest entries must be an object" };
    }
    const entries: Record<string, OwnershipEntry> = {};
    for (const [key, entry] of Object.entries(entriesRec)) {
      if (!isValidEntry(entry)) {
        return { status: "corrupt", reason: `invalid manifest entry for ${key}` };
      }
      entries[key] = entry;
    }
    return {
      status: "valid",
      manifest: {
        version: ASIS_MANIFEST_VERSION,
        product: "asis",
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date(0).toISOString(),
        entries,
      },
    };
  } catch {
    return { status: "corrupt", reason: "install manifest is not valid JSON" };
  }
}

export function writeAtomicFile(filePath: string, content: string | Buffer, mode = 0o600): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  const data = typeof content === "string" ? Buffer.from(content, "utf8") : content;
  try {
    const fd = openSync(tempPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, mode);
    try {
      let offset = 0;
      while (offset < data.length) {
        offset += writeSync(fd, data, offset, data.length - offset);
      }
      if (process.platform !== "win32") {
        fchmodSync(fd, mode);
      }
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tempPath, filePath);
  } finally {
    rmSync(tempPath, { force: true });
  }
}

export function writeManifestAtomic(ownershipDir: string, manifest: AsisInstallManifest): void {
  const next: AsisInstallManifest = {
    ...manifest,
    version: ASIS_MANIFEST_VERSION,
    product: "asis",
    updatedAt: new Date().toISOString(),
  };
  writeAtomicFile(getManifestPath(ownershipDir), `${JSON.stringify(next, null, 2)}\n`, 0o600);
}

function isValidJournal(value: unknown): value is OwnershipJournalRecord {
  const rec = asRecord(value);
  if (!rec) return false;
  return (
    rec.version === 1 &&
    typeof rec.id === "string" &&
    (rec.op === "install" || rec.op === "update" || rec.op === "remove" || rec.op === "revert") &&
    typeof rec.entryKey === "string" &&
    typeof rec.targetPath === "string" &&
    typeof rec.canonicalPath === "string" &&
    typeof rec.kind === "string" &&
    (rec.origin === "created" || rec.origin === "shared") &&
    asRecord(rec.preState) !== null
  );
}

function lstatOrNull(targetPath: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(targetPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return null;
    }
    throw error;
  }
}

function hasModeDrift(
  stat: { readonly mode: number | bigint } | null | undefined,
  expectedMode: number | undefined,
  platform: NodeJS.Platform,
): boolean {
  if (platform === "win32" || expectedMode === undefined) return false;
  if (!stat) return true;
  return (Number(stat.mode) & 0o777) !== (expectedMode & 0o777);
}

function targetMatchesState(
  targetPath: string,
  kind: OwnershipKind,
  expectedSha256: string | undefined,
  expectedExisted: boolean,
  expectedMode?: number,
  expectedCommand?: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  let stat: ReturnType<typeof lstatSync> | null = null;
  try {
    stat = lstatOrNull(targetPath);
  } catch {
    return false;
  }

  if (!expectedExisted) {
    return stat === null;
  }
  if (!stat || stat.isSymbolicLink()) return false;
  if (hasModeDrift(stat, expectedMode, platform)) return false;

  if (kind === "skill") {
    if (!stat.isDirectory()) return false;
    if (!isValidSha256(expectedSha256)) return false;
    const snap = snapshotSkillDirectory(targetPath, platform);
    return !snap.hasSymlink && snap.sha256 === expectedSha256;
  }

  if (!stat.isFile()) return false;
  if (!isValidSha256(expectedSha256)) return false;
  try {
    return sha256File(targetPath) === expectedSha256;
  } catch {
    return false;
  }
}

function hasPlannedT3Hook(content: string, planned: OwnershipEntry): boolean {
  const { command, matcher } = planned;
  if (matcher !== "Bash" || !command) return false;
  const parsed = parseT3HookCommand(command);
  if (!parsed || t3HookProduct(parsed.executable) !== "asis") return false;

  try {
    const settings = asRecord(JSON.parse(content));
    const entries = asRecord(settings?.hooks)?.PreToolUse;
    return Array.isArray(entries) && entries.some((value) => {
      const entry = asRecord(value);
      return entry?.matcher === matcher && Array.isArray(entry.hooks) && entry.hooks.some((value) => {
        const hook = asRecord(value);
        return hook?.type === "command" && hook.command === command;
      });
    });
  } catch {
    return false;
  }
}

/**
 * Compute journal recovery without mutating disk (so --dry-run and real
 * execution observe the exact same ownership projection).
 */
export function inspectJournalRecovery(
  ownershipDir: string,
  platform: NodeJS.Platform = process.platform,
): JournalRecoveryPlan {
  const journalPath = getJournalPath(ownershipDir);
  const manifestState = readManifest(ownershipDir);

  let journalStat: ReturnType<typeof lstatSync> | null = null;
  try {
    journalStat = lstatOrNull(journalPath);
  } catch (error) {
    return {
      status: "corrupt-journal",
      manifestState,
      journalPath,
      warning: `Could not read Asis install journal at ${journalPath}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!journalStat) {
    return { status: "none", manifestState, journalPath };
  }

  let rawJournal: string;
  try {
    if (journalStat.isSymbolicLink() || !journalStat.isFile()) {
      return {
        status: "corrupt-journal",
        manifestState,
        journalPath,
        warning: `Asis install journal at ${journalPath} is not a regular file; preserving ambiguous entries.`,
      };
    }
    rawJournal = readFileSync(journalPath, "utf8");
  } catch (error) {
    return {
      status: "corrupt-journal",
      manifestState,
      journalPath,
      warning: `Could not read Asis install journal at ${journalPath}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  let journal: unknown;
  try {
    journal = JSON.parse(rawJournal);
  } catch {
    return {
      status: "corrupt-journal",
      manifestState,
      journalPath,
      warning: `Asis install journal at ${journalPath} is corrupt; preserving ambiguous entries.`,
    };
  }

  if (!isValidJournal(journal)) {
    return {
      status: "corrupt-journal",
      manifestState,
      journalPath,
      warning: `Asis install journal at ${journalPath} has an unsupported schema; preserving ambiguous entries.`,
    };
  }

  if (manifestState.status === "corrupt") {
    return {
      status: "preserve-ambiguous",
      manifestState,
      journalPath,
      warning: `Asis install manifest is corrupt while recovering journal ${journal.id}; preserving ambiguous entries.`,
    };
  }

  const baseManifest = manifestState.status === "valid" ? manifestState.manifest : createEmptyManifest();

  if (journal.op === "remove") {
    let targetGone = false;
    if (journal.origin === "created") {
      try {
        // lstatSync (never existsSync) ensures a dangling symlink still counts as present.
        targetGone = lstatOrNull(journal.targetPath) === null;
      } catch {
        targetGone = false;
      }
    } else if (journal.preState.existed && isValidSha256(journal.preState.sha256)) {
      targetGone = !targetMatchesState(
        journal.targetPath,
        journal.kind,
        journal.preState.sha256,
        journal.preState.existed,
        journal.preState.mode,
        undefined,
        platform,
      );
    } else if (!journal.preState.existed) {
      targetGone = lstatOrNull(journal.targetPath) === null;
    } else {
      return {
        status: "preserve-ambiguous",
        journalPath,
        manifestState,
        warning: `Interrupted Asis removal for ${journal.targetPath} lacked a verifiable preState checksum; preserving it.`,
      };
    }
    if (targetGone) {
      const nextEntries = { ...baseManifest.entries };
      delete nextEntries[journal.entryKey];
      return {
        status: "commit-planned",
        journalPath,
        manifestState: {
          status: "valid",
          manifest: { ...baseManifest, entries: nextEntries },
        },
      };
    }
    return { status: "discard-unwritten", journalPath, manifestState };
  }

  if (journal.op === "revert") {
    // The manifest is committed before unlinking the journal. Once the entry
    // is gone, recovery has no remaining work on the target or manifest.
    if (manifestState.status === "valid" && !Object.hasOwn(baseManifest.entries, journal.entryKey)) {
      return { status: "already-committed", journalPath, manifestState };
    }
    const previousEntry = baseManifest.entries[journal.entryKey];
    const targetPrev = previousEntry?.previousState;
    let reverted = false;
    if (previousEntry && (!targetPrev || !targetPrev.existed)) {
      try {
        reverted = lstatOrNull(journal.targetPath) === null;
      } catch {
        reverted = false;
      }
    } else if (targetPrev && !targetPrev.isSymlink && isValidSha256(targetPrev.sha256)) {
      reverted = targetMatchesState(
        journal.targetPath,
        journal.kind,
        targetPrev.sha256,
        true,
        targetPrev.mode,
        undefined,
        platform,
      );
    }
    if (reverted) {
      const nextEntries = { ...baseManifest.entries };
      delete nextEntries[journal.entryKey];
      return {
        status: "commit-planned",
        journalPath,
        manifestState: {
          status: "valid",
          manifest: { ...baseManifest, entries: nextEntries },
        },
      };
    }
    const revertUntouched = targetMatchesState(
      journal.targetPath,
      journal.kind,
      journal.preState.sha256,
      journal.preState.existed,
      journal.preState.mode,
      undefined,
      platform,
    );
    if (revertUntouched) {
      return { status: "discard-unwritten", journalPath, manifestState };
    }
    return {
      status: "preserve-ambiguous",
      journalPath,
      manifestState,
      warning: `Interrupted Asis revert for ${journal.targetPath} left unexpected file state; preserving it.`,
    };
  }

  // install / update
  const planned = journal.plannedEntry;
  if (!planned) {
    return { status: "discard-unwritten", journalPath, manifestState };
  }

  let completed = false;
  let entryToCommit: OwnershipEntry = planned;
  if (isValidSha256(planned.sha256)) {
    completed = targetMatchesState(
      journal.targetPath,
      journal.kind,
      planned.sha256,
      true,
      planned.mode,
      planned.command,
      platform,
    );
  } else if (journal.kind === "shared-config" && journal.entryKey.startsWith("claude-settings:")) {
    try {
      const stat = lstatOrNull(journal.targetPath);
      if (stat?.isFile() && !hasModeDrift(stat, planned.mode, platform)) {
        const bytes = readFileSync(journal.targetPath);
        const diskSha = sha256Buffer(bytes);
        const changedFromPre =
          !journal.preState.existed ||
          (isValidSha256(journal.preState.sha256) && diskSha !== journal.preState.sha256);
        if (changedFromPre && hasPlannedT3Hook(bytes.toString("utf8"), planned)) {
          const rebuilt = buildEntryFromDisk({
            key: journal.entryKey,
            kind: journal.kind,
            path: journal.targetPath,
            origin: journal.origin,
            matcher: planned.matcher,
            command: planned.command,
            previousState: planned.previousState ?? journal.preState,
            now: planned.updatedAt,
            platform,
          });
          completed = rebuilt.sha256 === diskSha && rebuilt.canonicalPath === journal.canonicalPath;
          entryToCommit = { ...rebuilt, installedAt: planned.installedAt };
        }
      }
    } catch {
      // Recovery cannot claim a settings file it could not verify.
    }
  }
  if (completed) {
    return {
      status: "commit-planned",
      journalPath,
      manifestState: {
        status: "valid",
        manifest: {
          ...baseManifest,
          entries: {
            ...baseManifest.entries,
            [journal.entryKey]: entryToCommit,
          },
        },
      },
    };
  }

  const untouched = targetMatchesState(
    journal.targetPath,
    journal.kind,
    journal.preState.sha256,
    journal.preState.existed,
    journal.preState.mode,
    undefined,
    platform,
  );
  if (untouched) {
    return { status: "discard-unwritten", journalPath, manifestState };
  }

  return {
    status: "preserve-ambiguous",
    journalPath,
    manifestState,
    warning: `Interrupted Asis operation for ${journal.targetPath} left unexpected file state; preserving it.`,
  };
}

function recoverOwnershipJournalUnlocked(
  ownershipDir: string,
  platform: NodeJS.Platform = process.platform,
): JournalRecoveryPlan {
  const plan = inspectJournalRecovery(ownershipDir, platform);
  if (plan.status === "none") return plan;

  if (plan.status === "commit-planned" && plan.manifestState.status === "valid") {
    writeManifestAtomic(ownershipDir, plan.manifestState.manifest);
    rmSync(plan.journalPath, { force: true });
  } else if (plan.status === "discard-unwritten" || plan.status === "already-committed") {
    rmSync(plan.journalPath, { force: true });
  }
  return plan;
}

/** Apply journal recovery on disk under exclusive lock and return resulting state. */
export function recoverOwnershipJournal(
  ownershipDir: string,
  platform: NodeJS.Platform = process.platform,
): JournalRecoveryPlan {
  return withOwnershipLock(ownershipDir, () => recoverOwnershipJournalUnlocked(ownershipDir, platform));
}

export function capturePreviousFileState(
  targetPath: string,
  kind: OwnershipKind,
  platform: NodeJS.Platform = process.platform,
): PreviousFileState {
  try {
    const stat = lstatSync(targetPath);
    if (stat.isSymbolicLink()) {
      return { existed: true, isSymlink: true, mode: stat.mode & 0o777 };
    }
    if (stat.isDirectory() && kind === "skill") {
      const snap = snapshotSkillDirectory(targetPath, platform);
      return { existed: true, isSymlink: false, sha256: snap.sha256, mode: stat.mode & 0o777 };
    }
    if (stat.isFile()) {
      return {
        existed: true,
        isSymlink: false,
        sha256: sha256File(targetPath),
        mode: stat.mode & 0o777,
      };
    }
    return { existed: true, isSymlink: false, mode: stat.mode & 0o777 };
  } catch {
    return { existed: false };
  }
}

/**
 * Execute a filesystem mutation bracketed by an exclusive lock, intent journal,
 * and atomic manifest commit.
 */
export function executeWithJournal(
  ownershipDir: string,
  params: {
    readonly op: "install" | "update" | "remove" | "revert";
    readonly entryKey: string;
    readonly kind: OwnershipKind;
    readonly origin: OwnershipOrigin;
    readonly targetPath: string;
    readonly matcher?: string;
    readonly command?: string;
    readonly platform?: NodeJS.Platform;
    readonly computePlannedEntry: (preState: PreviousFileState, now: string) => OwnershipEntry | null;
  },
  applyMutation: () => void,
): JournalRecoveryPlan {
  const platform = params.platform ?? process.platform;
  return withOwnershipLock(ownershipDir, () => {
    const recovered = recoverOwnershipJournalUnlocked(ownershipDir, platform);
    if (recovered.manifestState.status === "corrupt") {
      throw new Error(`Refusing to mutate ownership state while manifest is corrupt: ${recovered.manifestState.reason}`);
    }

    const now = new Date().toISOString();
    const preState = capturePreviousFileState(params.targetPath, params.kind, platform);
    const canonicalPath = canonicalizePath(params.targetPath);
    const plannedEntry = params.computePlannedEntry(preState, now);

    const journalRecord: OwnershipJournalRecord = {
      version: 1,
      id: randomUUID(),
      op: params.op,
      entryKey: params.entryKey,
      targetPath: resolve(params.targetPath),
      canonicalPath,
      kind: params.kind,
      origin: params.origin,
      preState,
      plannedEntry,
      createdAt: now,
    };

    writeAtomicFile(getJournalPath(ownershipDir), `${JSON.stringify(journalRecord, null, 2)}\n`, 0o600);
    applyMutation();

    const baseManifest =
      recovered.manifestState.status === "valid" ? recovered.manifestState.manifest : createEmptyManifest(now);
    const nextEntries = { ...baseManifest.entries };
    if (params.op === "remove" || !plannedEntry) {
      delete nextEntries[params.entryKey];
    } else {
      nextEntries[params.entryKey] = plannedEntry;
    }
    writeManifestAtomic(ownershipDir, { ...baseManifest, entries: nextEntries });
    rmSync(getJournalPath(ownershipDir), { force: true });

    return {
      status: "none",
      journalPath: getJournalPath(ownershipDir),
      manifestState: {
        status: "valid",
        manifest: { ...baseManifest, entries: nextEntries, updatedAt: new Date().toISOString() },
      },
    };
  });
}

/**
 * Verify whether an existing path is safe for Asis to install or update.
 * Never overwrites unexpected symlinks, user-modified files, or files that
 * reappeared outside the current manifest.
 */
export function verifyTargetForInstall(
  targetPath: string,
  entryKey: string,
  kind: OwnershipKind,
  manifestState: ManifestReadResult,
  platform: NodeJS.Platform = process.platform,
): InstallTargetCheck {
  if (manifestState.status === "corrupt") {
    return { allowed: false, reason: `Asis install manifest is corrupt (${manifestState.reason})` };
  }

  let stat: ReturnType<typeof lstatSync> | null = null;
  try {
    stat = lstatOrNull(targetPath);
  } catch {
    return { allowed: false, reason: `could not inspect ${targetPath}` };
  }

  if (!stat) {
    return { allowed: true, origin: "created", previousState: { existed: false } };
  }

  if (stat.isSymbolicLink()) {
    return { allowed: false, reason: `${targetPath} is a symlink` };
  }

  if (kind === "shared-config") {
    if (!stat.isFile()) {
      return { allowed: false, reason: `${targetPath} is not a regular file` };
    }
    const existingEntry = manifestState.status === "valid" ? manifestState.manifest.entries[entryKey] : undefined;
    return {
      allowed: true,
      origin: existingEntry?.origin ?? "shared",
      previousState: capturePreviousFileState(targetPath, kind, platform),
    };
  }

  if (manifestState.status === "missing") {
    return {
      allowed: false,
      reason: `${targetPath} already exists without an Asis install manifest`,
    };
  }

  const entry = manifestState.manifest.entries[entryKey];
  if (!entry) {
    return {
      allowed: false,
      reason: `${targetPath} exists on disk but is not owned by the Asis install manifest (refusing to overwrite reappeared or foreign file)`,
    };
  }

  const currentCanonical = canonicalizePath(targetPath);
  if (currentCanonical !== entry.canonicalPath) {
    return {
      allowed: false,
      reason: `${targetPath} canonical path (${currentCanonical}) does not match manifest (${entry.canonicalPath})`,
    };
  }

  if (hasModeDrift(stat, entry.mode, platform)) {
    return {
      allowed: false,
      reason: `${targetPath} permissions were modified after install`,
    };
  }

  if (kind === "skill") {
    if (!stat.isDirectory()) {
      return { allowed: false, reason: `${targetPath} is not a directory` };
    }
    const snap = snapshotSkillDirectory(targetPath, platform);
    if (snap.hasSymlink) {
      return { allowed: false, reason: `${targetPath} contains an unexpected symlink` };
    }
    if (snap.sha256 !== entry.sha256) {
      return { allowed: false, reason: `${targetPath} was modified after install` };
    }
    return {
      allowed: true,
      origin: entry.origin,
      previousState: capturePreviousFileState(targetPath, kind, platform),
    };
  }

  if (!stat.isFile()) {
    return { allowed: false, reason: `${targetPath} is not a regular file` };
  }
  const currentHash = sha256File(targetPath);
  if (currentHash !== entry.sha256) {
    return { allowed: false, reason: `${targetPath} was modified after install` };
  }
  return {
    allowed: true,
    origin: entry.origin,
    previousState: capturePreviousFileState(targetPath, kind, platform),
  };
}

/**
 * Verify whether an existing path can be removed during `asis uninstall`.
 * Never deletes unrecorded files or proceeds with missing/corrupt manifests.
 */
export function verifyTargetForUninstall(
  targetPath: string,
  entryKey: string | undefined,
  expectedKind: OwnershipKind,
  manifestState: ManifestReadResult,
  platform: NodeJS.Platform = process.platform,
): OwnershipVerification {
  let stat: ReturnType<typeof lstatSync> | null;
  try {
    stat = lstatOrNull(targetPath);
  } catch {
    return { decision: "preserve", reason: `could not inspect ${targetPath}` };
  }
  if (!stat) {
    return { decision: "missing" };
  }

  // Asis never installs symlinks; any symlink at an owned path is unexpected and preserved.
  if (stat.isSymbolicLink()) {
    return { decision: "preserve", reason: "unexpected symlink" };
  }

  if (manifestState.status !== "valid") {
    return {
      decision: "preserve",
      reason: manifestState.status === "corrupt" ? "corrupt Asis install manifest" : "no Asis install manifest",
    };
  }

  const resolved = resolve(targetPath);
  const canonical = canonicalizePath(targetPath);
  const entry =
    (entryKey ? manifestState.manifest.entries[entryKey] : undefined) ??
    Object.values(manifestState.manifest.entries).find(
      (candidate) => resolve(candidate.path) === resolved || candidate.canonicalPath === canonical,
    );

  if (!entry) {
    return {
      decision: "preserve",
      reason: "not recorded in Asis install manifest",
    };
  }
  if (entry.origin === "shared" && expectedKind !== "shared-config") {
    return {
      decision: "preserve",
      reason: "shared file not created solely by Asis",
      entry,
    };
  }
  if (canonical !== entry.canonicalPath) {
    return {
      decision: "preserve",
      reason: "canonical path mismatch",
      entry,
    };
  }
  if (hasModeDrift(stat, entry.mode, platform)) {
    return {
      decision: "preserve",
      reason: "permissions modified after install",
      entry,
    };
  }

  if (entry.kind === "skill") {
    if (!stat.isDirectory()) {
      return { decision: "preserve", reason: "expected directory", entry };
    }
    const snap = snapshotSkillDirectory(targetPath, platform);
    if (snap.hasSymlink) {
      return { decision: "preserve", reason: "contains unexpected symlink", entry };
    }
    if (snap.sha256 !== entry.sha256) {
      return { decision: "preserve", reason: "modified by user after install", entry };
    }
    return { decision: "remove", reason: "verified in Asis install manifest", entry };
  }

  if (entry.origin === "shared") {
    return {
      decision: "preserve",
      reason: "shared configuration file",
      entry,
    };
  }

  if (!stat.isFile()) {
    return { decision: "preserve", reason: "expected regular file", entry };
  }
  if (sha256File(targetPath) !== entry.sha256) {
    return { decision: "preserve", reason: "modified by user after install", entry };
  }
  return { decision: "remove", reason: "verified in Asis install manifest", entry };
}

export interface RevertTargetResult {
  readonly reverted: boolean;
  readonly reason: string;
}

/**
 * Safely revert an owned target back to its pre-Asis state (removing created
 * artifacts or restoring verified previous content). Refuses when the target is
 * unrecorded, tampered with, permissions drifted, symlinked, or when an expected
 * absent target reappeared with foreign bytes.
 */
export function revertOwnedTarget(
  ownershipDir: string,
  entryKey: string,
  options: {
    readonly expectedCurrentState?: "matches-entry" | "absent";
    readonly backupPath?: string;
    readonly platform?: NodeJS.Platform;
  } = {},
): RevertTargetResult {
  const platform = options.platform ?? process.platform;
  const expectedCurrentState = options.expectedCurrentState ?? "matches-entry";
  return withOwnershipLock(ownershipDir, () => {
    const recovered = recoverOwnershipJournalUnlocked(ownershipDir, platform);
    if (recovered.manifestState.status !== "valid") {
      return {
        reverted: false,
        reason:
          recovered.manifestState.status === "corrupt"
            ? `corrupt Asis install manifest (${recovered.manifestState.reason})`
            : "no Asis install manifest",
      };
    }

    const entry = recovered.manifestState.manifest.entries[entryKey];
    if (!entry) {
      return { reverted: false, reason: "entry not recorded in Asis install manifest" };
    }

    let currentStat: ReturnType<typeof lstatSync> | null;
    try {
      currentStat = lstatOrNull(entry.path);
    } catch {
      return { reverted: false, reason: `could not inspect ${entry.path}` };
    }

    if (currentStat?.isSymbolicLink()) {
      return { reverted: false, reason: "unexpected symlink" };
    }
    if (canonicalizePath(entry.path) !== entry.canonicalPath) {
      return { reverted: false, reason: "canonical path mismatch" };
    }

    if (expectedCurrentState === "absent") {
      // Never overwrite a file that reappeared after deletion with foreign identity/content.
      if (currentStat !== null) {
        return {
          reverted: false,
          reason: "target reappeared on disk with foreign content; refusing to overwrite",
        };
      }
    } else {
      if (!currentStat) {
        return { reverted: false, reason: "owned target is missing from disk" };
      }
      if (hasModeDrift(currentStat, entry.mode, platform)) {
        return { reverted: false, reason: "permissions modified after install" };
      }
      if (entry.kind === "skill") {
        if (!currentStat.isDirectory()) return { reverted: false, reason: "expected directory" };
        const snap = snapshotSkillDirectory(entry.path, platform);
        if (snap.hasSymlink) return { reverted: false, reason: "contains unexpected symlink" };
        if (snap.sha256 !== entry.sha256) return { reverted: false, reason: "modified by user after install" };
      } else {
        if (!currentStat.isFile()) return { reverted: false, reason: "expected regular file" };
        if (sha256File(entry.path) !== entry.sha256) {
          return { reverted: false, reason: "modified by user after install" };
        }
      }
    }

    const prev = entry.previousState;
    if (!prev || !prev.existed) {
      if (currentStat !== null) {
        executeWithJournalUnlocked(
          ownershipDir,
          recovered.manifestState.manifest,
          {
            op: "revert",
            entryKey,
            kind: entry.kind,
            origin: entry.origin,
            targetPath: entry.path,
            platform,
            plannedEntry: null,
          },
          () => rmSync(entry.path, { recursive: entry.kind === "skill", force: false }),
        );
      } else {
        removeManifestEntriesUnlocked(ownershipDir, [entryKey], platform);
      }
      return { reverted: true, reason: "removed Asis-created artifact" };
    }

    if (prev.isSymlink) {
      return { reverted: false, reason: "previous state was a symlink; refusing automatic restore" };
    }

    let restoreBytes: Buffer | null = null;
    if (prev.content !== undefined) {
      restoreBytes = Buffer.from(prev.content, "utf8");
    } else if (options.backupPath) {
      const backupStat = lstatOrNull(options.backupPath);
      if (backupStat && !backupStat.isSymbolicLink() && backupStat.isFile()) {
        restoreBytes = readFileSync(options.backupPath);
      }
    }

    if (!restoreBytes || !isValidSha256(prev.sha256) || sha256Buffer(restoreBytes) !== prev.sha256) {
      return {
        reverted: false,
        reason: "cannot verify original content against recorded sha256",
      };
    }

    const restoreMode = prev.mode ?? 0o644;
    executeWithJournalUnlocked(
      ownershipDir,
      recovered.manifestState.manifest,
      {
        op: "revert",
        entryKey,
        kind: entry.kind,
        origin: entry.origin,
        targetPath: entry.path,
        platform,
        plannedEntry: null,
      },
      () => writeAtomicFile(entry.path, restoreBytes, restoreMode),
    );
    return { reverted: true, reason: "restored verified pre-Asis content" };
  });
}

function executeWithJournalUnlocked(
  ownershipDir: string,
  baseManifest: AsisInstallManifest,
  params: {
    readonly op: "install" | "update" | "remove" | "revert";
    readonly entryKey: string;
    readonly kind: OwnershipKind;
    readonly origin: OwnershipOrigin;
    readonly targetPath: string;
    readonly platform: NodeJS.Platform;
    readonly plannedEntry: OwnershipEntry | null;
  },
  applyMutation: () => void,
): void {
  const now = new Date().toISOString();
  const preState = capturePreviousFileState(params.targetPath, params.kind, params.platform);
  const journalRecord: OwnershipJournalRecord = {
    version: 1,
    id: randomUUID(),
    op: params.op,
    entryKey: params.entryKey,
    targetPath: resolve(params.targetPath),
    canonicalPath: canonicalizePath(params.targetPath),
    kind: params.kind,
    origin: params.origin,
    preState,
    plannedEntry: params.plannedEntry,
    createdAt: now,
  };
  writeAtomicFile(getJournalPath(ownershipDir), `${JSON.stringify(journalRecord, null, 2)}\n`, 0o600);
  applyMutation();
  const nextEntries = { ...baseManifest.entries };
  if (params.op === "remove" || params.op === "revert" || !params.plannedEntry) {
    delete nextEntries[params.entryKey];
  } else {
    nextEntries[params.entryKey] = params.plannedEntry;
  }
  writeManifestAtomic(ownershipDir, { ...baseManifest, entries: nextEntries });
  rmSync(getJournalPath(ownershipDir), { force: true });
}

/** Build an OwnershipEntry for a file or skill directory currently on disk. */
export function buildEntryFromDisk(params: {
  readonly key: string;
  readonly kind: OwnershipKind;
  readonly path: string;
  readonly origin: OwnershipOrigin;
  readonly matcher?: string;
  readonly command?: string;
  readonly previousState?: PreviousFileState;
  readonly now?: string;
  readonly platform?: NodeJS.Platform;
}): OwnershipEntry {
  const now = params.now ?? new Date().toISOString();
  const platform = params.platform ?? process.platform;
  const resolved = resolve(params.path);
  const canonicalPath = canonicalizePath(resolved);

  if (params.kind === "skill" && existsSync(resolved) && lstatSync(resolved).isDirectory()) {
    const snap = snapshotSkillDirectory(resolved, platform);
    return {
      key: params.key,
      product: "asis",
      kind: params.kind,
      path: resolved,
      canonicalPath,
      origin: params.origin,
      sha256: snap.sha256,
      dirEntries: snap.dirEntries,
      mode: statSync(resolved).mode & 0o777,
      previousState: params.previousState,
      installedAt: now,
      updatedAt: now,
    };
  }

  const stat = existsSync(resolved) ? lstatSync(resolved) : null;
  const isRegularFile = stat?.isFile() ?? false;
  return {
    key: params.key,
    product: "asis",
    kind: params.kind,
    path: resolved,
    canonicalPath,
    origin: params.origin,
    sha256: isRegularFile ? sha256File(resolved) : sha256Buffer(params.command ?? ""),
    mode: stat ? stat.mode & 0o777 : undefined,
    matcher: params.matcher,
    command: params.command,
    previousState: params.previousState,
    installedAt: now,
    updatedAt: now,
  };
}

function removeManifestEntriesUnlocked(
  ownershipDir: string,
  keys: readonly string[],
  platform: NodeJS.Platform = process.platform,
): void {
  if (keys.length === 0) return;
  const recovered = recoverOwnershipJournalUnlocked(ownershipDir, platform);
  if (recovered.manifestState.status !== "valid") return;
  const nextEntries = { ...recovered.manifestState.manifest.entries };
  let changed = false;
  for (const key of keys) {
    if (key in nextEntries) {
      delete nextEntries[key];
      changed = true;
    }
  }
  if (changed) {
    writeManifestAtomic(ownershipDir, {
      ...recovered.manifestState.manifest,
      entries: nextEntries,
    });
  }
}

export function removeManifestEntries(
  ownershipDir: string,
  keys: readonly string[],
  platform: NodeJS.Platform = process.platform,
): void {
  if (keys.length === 0) return;
  withOwnershipLock(ownershipDir, () => removeManifestEntriesUnlocked(ownershipDir, keys, platform));
}

export function unlinkManifestFileIfEmpty(
  ownershipDir: string,
  platform: NodeJS.Platform = process.platform,
): void {
  withOwnershipLock(ownershipDir, () => {
    const recovered = recoverOwnershipJournalUnlocked(ownershipDir, platform);
    if (recovered.manifestState.status !== "valid") return;
    if (Object.keys(recovered.manifestState.manifest.entries).length === 0) {
      try {
        unlinkSync(getManifestPath(ownershipDir));
      } catch {
        // Ignore if already gone.
      }
    }
  });
}
