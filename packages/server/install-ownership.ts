/**
 * Asis install ownership manifest and crash-safe intent journal.
 *
 * Lives in Asis's own state directory (never inside ~/.plannotator /
 * PURGE_OWNED_TOP_LEVEL) so upstream Plannotator's uninstall --purge cannot
 * delete Asis's ownership ledger.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, posix, resolve, win32 } from "node:path";

export const ASIS_MANIFEST_VERSION = 1 as const;
export const ASIS_MANIFEST_FILENAME = "install-manifest.json";
export const ASIS_JOURNAL_FILENAME = "install-journal.json";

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

/** Snapshot all regular files in a skill directory; detects unexpected symlinks. */
export function snapshotSkillDirectory(dirPath: string): DirectorySnapshot {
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
        continue;
      }
      if (stat.isDirectory()) {
        visit(fullPath, relPath);
      } else if (stat.isFile()) {
        dirEntries[relPath] = sha256File(fullPath);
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

function isValidEntry(value: unknown): value is OwnershipEntry {
  const rec = asRecord(value);
  if (!rec) return false;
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
  try {
    writeFileSync(tempPath, content, { flag: "wx", mode });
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

function targetMatchesState(
  targetPath: string,
  kind: OwnershipKind,
  expectedSha256: string | undefined,
  expectedExisted: boolean,
  expectedCommand?: string,
): boolean {
  let stat: ReturnType<typeof lstatSync> | null = null;
  try {
    stat = lstatSync(targetPath);
  } catch {
    stat = null;
  }

  if (!expectedExisted) {
    return stat === null;
  }
  if (!stat || stat.isSymbolicLink()) return false;

  if (kind === "skill") {
    if (!stat.isDirectory()) return false;
    if (!expectedSha256) return true;
    const snap = snapshotSkillDirectory(targetPath);
    return !snap.hasSymlink && snap.sha256 === expectedSha256;
  }

  if (!stat.isFile()) return false;
  if (kind === "shared-config" && expectedCommand) {
    try {
      const content = readFileSync(targetPath, "utf8");
      if (content.includes(expectedCommand)) return true;
    } catch {
      return false;
    }
  }
  if (!expectedSha256) return true;
  try {
    return sha256File(targetPath) === expectedSha256;
  } catch {
    return false;
  }
}

/**
 * Compute journal recovery without mutating disk (so --dry-run and real
 * execution observe the exact same ownership projection).
 */
export function inspectJournalRecovery(ownershipDir: string): JournalRecoveryPlan {
  const journalPath = getJournalPath(ownershipDir);
  const manifestState = readManifest(ownershipDir);

  if (!existsSync(journalPath)) {
    return { status: "none", manifestState, journalPath };
  }

  let rawJournal: string;
  try {
    const stat = lstatSync(journalPath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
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
    const targetGone =
      journal.origin === "created"
        ? !existsSync(journal.targetPath)
        : !targetMatchesState(
            journal.targetPath,
            journal.kind,
            journal.preState.sha256,
            journal.preState.existed,
            journal.plannedEntry?.command,
          );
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

  // install / update / revert
  const planned = journal.plannedEntry;
  if (!planned) {
    return { status: "discard-unwritten", journalPath, manifestState };
  }

  const completed = targetMatchesState(
    journal.targetPath,
    journal.kind,
    planned.sha256,
    true,
    planned.command,
  );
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
            [journal.entryKey]: planned,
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

/** Apply journal recovery on disk and return the resulting manifest state. */
export function recoverOwnershipJournal(ownershipDir: string): JournalRecoveryPlan {
  const plan = inspectJournalRecovery(ownershipDir);
  if (plan.status === "none") return plan;

  if (plan.status === "commit-planned" && plan.manifestState.status === "valid") {
    writeManifestAtomic(ownershipDir, plan.manifestState.manifest);
    rmSync(plan.journalPath, { force: true });
  } else if (plan.status === "discard-unwritten") {
    rmSync(plan.journalPath, { force: true });
  }
  return plan;
}

export function capturePreviousFileState(targetPath: string, kind: OwnershipKind): PreviousFileState {
  try {
    const stat = lstatSync(targetPath);
    if (stat.isSymbolicLink()) {
      return { existed: true, isSymlink: true, mode: stat.mode & 0o777 };
    }
    if (stat.isDirectory() && kind === "skill") {
      const snap = snapshotSkillDirectory(targetPath);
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
 * Execute a filesystem mutation bracketed by an intent journal and atomic manifest commit.
 * If interrupted after `applyMutation` but before manifest commit, the next call to
 * `recoverOwnershipJournal` commits the manifest entry automatically.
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
    readonly computePlannedEntry: (preState: PreviousFileState, now: string) => OwnershipEntry | null;
  },
  applyMutation: () => void,
): JournalRecoveryPlan {
  const recovered = recoverOwnershipJournal(ownershipDir);
  if (recovered.manifestState.status === "corrupt") {
    throw new Error(`Refusing to mutate ownership state while manifest is corrupt: ${recovered.manifestState.reason}`);
  }

  const now = new Date().toISOString();
  const preState = capturePreviousFileState(params.targetPath, params.kind);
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
): InstallTargetCheck {
  if (manifestState.status === "corrupt") {
    return { allowed: false, reason: `Asis install manifest is corrupt (${manifestState.reason})` };
  }

  let stat: ReturnType<typeof lstatSync> | null = null;
  try {
    stat = lstatSync(targetPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      stat = null;
    } else {
      return { allowed: false, reason: `could not inspect ${targetPath}` };
    }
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
      previousState: capturePreviousFileState(targetPath, kind),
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

  if (kind === "skill") {
    if (!stat.isDirectory()) {
      return { allowed: false, reason: `${targetPath} is not a directory` };
    }
    const snap = snapshotSkillDirectory(targetPath);
    if (snap.hasSymlink) {
      return { allowed: false, reason: `${targetPath} contains an unexpected symlink` };
    }
    if (entry.sha256 && snap.sha256 !== entry.sha256) {
      return { allowed: false, reason: `${targetPath} was modified after install` };
    }
    return {
      allowed: true,
      origin: entry.origin,
      previousState: capturePreviousFileState(targetPath, kind),
    };
  }

  if (!stat.isFile()) {
    return { allowed: false, reason: `${targetPath} is not a regular file` };
  }
  const currentHash = sha256File(targetPath);
  if (entry.sha256 && currentHash !== entry.sha256) {
    return { allowed: false, reason: `${targetPath} was modified after install` };
  }
  return {
    allowed: true,
    origin: entry.origin,
    previousState: capturePreviousFileState(targetPath, kind),
  };
}

/**
 * Verify whether an existing path can be removed during `asis uninstall`.
 * Shared between `--dry-run` and real execution so both compute the same plan.
 */
export function verifyTargetForUninstall(
  targetPath: string,
  entryKey: string | undefined,
  expectedKind: OwnershipKind,
  manifestState: ManifestReadResult,
  options: { readonly allowUnrecordedRegular?: boolean } = {},
): OwnershipVerification {
  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(targetPath);
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return { decision: "missing" };
    }
    return { decision: "preserve", reason: `could not inspect ${targetPath}` };
  }

  // Asis never installs symlinks; any symlink at an owned path is unexpected and preserved.
  if (stat.isSymbolicLink()) {
    return { decision: "preserve", reason: "unexpected symlink" };
  }

  const findEntry = (): OwnershipEntry | undefined => {
    if (manifestState.status !== "valid") return undefined;
    if (entryKey && manifestState.manifest.entries[entryKey]) {
      return manifestState.manifest.entries[entryKey];
    }
    const resolved = resolve(targetPath);
    const canonical = canonicalizePath(targetPath);
    return Object.values(manifestState.manifest.entries).find(
      (entry) => resolve(entry.path) === resolved || entry.canonicalPath === canonical,
    );
  };

  if (manifestState.status === "valid") {
    const entry = findEntry();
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
    if (canonicalizePath(targetPath) !== entry.canonicalPath) {
      return {
        decision: "preserve",
        reason: "canonical path mismatch",
        entry,
      };
    }
    if (entry.kind === "skill") {
      if (!stat.isDirectory()) {
        return { decision: "preserve", reason: "expected directory", entry };
      }
      const snap = snapshotSkillDirectory(targetPath);
      if (snap.hasSymlink) {
        return { decision: "preserve", reason: "contains unexpected symlink", entry };
      }
      if (entry.sha256 && snap.sha256 !== entry.sha256) {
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
    if (entry.sha256 && sha256File(targetPath) !== entry.sha256) {
      return { decision: "preserve", reason: "modified by user after install", entry };
    }
    return { decision: "remove", reason: "verified in Asis install manifest", entry };
  }

  // Manifest missing or corrupt: only unambiguously Asis-branded regular artifacts
  // explicitly opted in by the caller may be removed; all ambiguous files stay intact.
  if (options.allowUnrecordedRegular) {
    if (expectedKind === "skill" && stat.isDirectory()) {
      const snap = snapshotSkillDirectory(targetPath);
      if (snap.hasSymlink) {
        return { decision: "preserve", reason: "contains unexpected symlink" };
      }
      return { decision: "remove", reason: "unambiguous Asis skill directory" };
    }
    if (expectedKind !== "skill" && stat.isFile()) {
      return { decision: "remove", reason: "unambiguous Asis artifact" };
    }
  }

  return {
    decision: "preserve",
    reason: manifestState.status === "corrupt" ? "corrupt Asis install manifest" : "no Asis install manifest",
  };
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
}): OwnershipEntry {
  const now = params.now ?? new Date().toISOString();
  const resolved = resolve(params.path);
  const canonicalPath = canonicalizePath(resolved);

  if (params.kind === "skill" && existsSync(resolved) && lstatSync(resolved).isDirectory()) {
    const snap = snapshotSkillDirectory(resolved);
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
    sha256: isRegularFile ? sha256File(resolved) : params.command ? sha256Buffer(params.command) : undefined,
    mode: stat ? stat.mode & 0o777 : undefined,
    matcher: params.matcher,
    command: params.command,
    previousState: params.previousState,
    installedAt: now,
    updatedAt: now,
  };
}

export function removeManifestEntries(ownershipDir: string, keys: readonly string[]): void {
  if (keys.length === 0) return;
  const recovered = recoverOwnershipJournal(ownershipDir);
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

export function unlinkManifestFileIfEmpty(ownershipDir: string): void {
  const recovered = recoverOwnershipJournal(ownershipDir);
  if (recovered.manifestState.status !== "valid") return;
  if (Object.keys(recovered.manifestState.manifest.entries).length === 0) {
    try {
      unlinkSync(getManifestPath(ownershipDir));
    } catch {
      // Ignore if already gone.
    }
  }
}
