/**
 * Annotate per-file version history.
 *
 * Runtime-agnostic core of the pipeline that powers annotate mode's inline
 * round-over-round diff: derive a stable slug for a file, snapshot its
 * content into history, and look up the previous version to diff against.
 * Used by both the single-file annotate flow (one file per session) and the
 * folder annotate flow (many files served lazily via /api/doc).
 *
 * History is keyed by file PATH, not content, and slug derivation depends
 * only on the resolved path — so the same file annotated once as a
 * single-file session and once inside a folder session shares one version
 * history and the same slug.
 *
 * Storage is an enhancement, never a gate: `computeAnnotateHistory` never
 * throws. Any failure (read-only data dir, full disk, etc.) is logged and
 * `null` is returned so the caller can degrade to a plain render with no
 * version diff instead of failing the request.
 *
 * Uses only node:fs / node:path / node:crypto (via ./storage and ./draft) so
 * non-Bun runtimes can vendor it unmodified.
 */

import { createHash, randomBytes } from "crypto";
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import {
  getHistoryDir,
  getPlanVersion,
  getVersionCount,
  listVersions,
  saveAnnotateSubmission,
  saveToHistory,
} from "./storage";
import { getPlannotatorDataDir } from "./data-dir";
import { contentHash } from "./draft";
import { isSecretEnvPath } from "./annotatable";

export interface AnnotateVersionInfo {
  version: number;
  totalVersions: number;
  project: string;
}

export interface AnnotateHistoryResult {
  slug: string;
  diffCurrent: string;
  previousPlan: string | null;
  versionInfo: AnnotateVersionInfo;
  /** False when `content` equalled the latest version and nothing was written. */
  isNew: boolean;
}

/**
 * Derive the stable history slug for a file from its resolved absolute path.
 *
 * Takes an already-resolved path — it does no filesystem resolution of its
 * own — so callers are responsible for resolving first (e.g.
 * `path.resolve(filePath)` at single-file session start, or the resolved
 * `filepath` a folder session's /api/doc handler already computed for the
 * request). Same input always produces the same slug, which is what lets a
 * version saved under one annotate mode surface as the baseline when the
 * other mode opens the same path.
 */
export function deriveAnnotateHistorySlug(resolvedFilePath: string): string {
  const base =
    (resolvedFilePath.split(/[\\/]/).pop() || "document")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "document";
  return `annotate-${base}-${contentHash(resolvedFilePath).slice(0, 8)}`;
}

/**
 * Run the save-to-history → previous-version lookup pipeline for one file.
 *
 * Saves `content` as the next version (storage dedupes identical content
 * against the latest stored version), then looks up the previous version (if
 * any) to diff against. Never throws — any storage error is logged and
 * results in `null`, which callers should treat as "no version diff for this
 * request", not a failure of the request itself.
 */
export function computeAnnotateHistory(
  project: string,
  resolvedFilePath: string,
  content: string,
): AnnotateHistoryResult | null {
  // A `.env` file is never copied into the data dir (core annotatable).
  if (isSecretEnvPath(resolvedFilePath)) return null;
  const slug = deriveAnnotateHistorySlug(resolvedFilePath);
  try {
    const saved = saveToHistory(project, slug, content);
    const previousPlan =
      saved.version > 1 ? getPlanVersion(project, slug, saved.version - 1) : null;
    return {
      slug,
      diffCurrent: content,
      previousPlan,
      versionInfo: {
        version: saved.version,
        totalVersions: getVersionCount(project, slug),
        project,
      },
      isNew: saved.isNew,
    };
  } catch (error) {
    console.error(
      `[plannotator] warning: annotate history unavailable (${error instanceof Error ? error.message : String(error)}); continuing without version diff`,
    );
    return null;
  }
}

// --- Durable submit records (#678) ---

export interface AnnotateSubmissionInput {
  /** Project namespace, same one used for the session's version history. */
  project: string;
  /**
   * Stable identity of what was annotated: the resolved file path for
   * single-file sessions, the resolved folder path for folder sessions, the
   * URL for URL sessions, or the session's filePath label for message
   * sessions. Runs through deriveAnnotateHistorySlug, so single-file records
   * land in the SAME history slug directory as the file's version snapshots.
   */
  sessionPath: string;
  /** Exported human-readable feedback text (what the agent would receive). */
  feedback: string;
  /** Raw annotations payload from the submit body. */
  annotations: unknown[];
  /** True for approve-with-notes, false/absent for plain feedback. */
  approved?: boolean;
}

/**
 * Persist a durable record of a submitted annotate decision BEFORE the
 * reviewer's draft is deleted (#678).
 *
 * The annotate decision promise's consumer is the invoking CLI/agent, which
 * may have timed out by the time the reviewer clicks submit. Without this
 * record, a successful submit settles the promise (nobody listening), deletes
 * the draft, and the feedback then exists nowhere. The record is written to
 * `{DATA_DIR}/history/{project}/{slug}/submissions/{timestamp}.md`, alongside
 * the file's annotate version history.
 *
 * Never throws: any storage failure is logged and `null` is returned so the
 * caller can react (the servers keep the draft as the recovery copy when this
 * returns null).
 */
export function persistAnnotateSubmission(input: AnnotateSubmissionInput): string | null {
  try {
    const slug = deriveAnnotateHistorySlug(input.sessionPath);
    // The exported feedback text already embeds every annotation in
    // human-readable form; the raw annotations JSON is only recorded when
    // there is no text to fall back on (defensive — the UI always exports).
    const body = input.feedback.trim()
      ? input.feedback
      : "```json\n" + JSON.stringify(input.annotations, null, 2) + "\n```";
    const content = [
      "# Annotate feedback",
      "",
      `- Source: ${input.sessionPath}`,
      `- Decision: ${input.approved ? "approved (with notes)" : "feedback"}`,
      `- Submitted: ${new Date().toISOString()}`,
      "",
      "---",
      "",
      body,
      "",
    ].join("\n");
    return saveAnnotateSubmission(input.project, slug, content);
  } catch (error) {
    console.error(
      `[plannotator] warning: could not persist submitted annotate feedback (${error instanceof Error ? error.message : String(error)}); keeping the annotation draft as the recovery copy`,
    );
    return null;
  }
}

// --- Feedback-linked rounds (Asis Fase 2 · R7) ---

export const FEEDBACK_ROUNDS_FILENAME = "feedback-rounds.json";
export const MAX_ANNOTATE_ROUND_SNAPSHOT_VERSIONS = 12;
export const MAX_ANNOTATE_ROUND_SNAPSHOTS_TOTAL_BYTES = 2 * 1024 * 1024;

export interface AnnotateRoundSnapshot {
  version: number;
  plan: string;
  round: number | null;
}

export interface FeedbackRoundRefRecord {
  ref: string;
  baseVersion: number;
  baseHash: string;
  createdAt: string;
  appliedVersion?: number;
  round?: number;
  appliedAt?: string;
}

export interface FeedbackRoundsState {
  version: 1;
  nextRound: number;
  versionRounds: Record<string, number>;
  refs: Record<string, FeedbackRoundRefRecord>;
}

export interface RegisterAnnotateFeedbackRefInput {
  project: string;
  slug: string;
  baseVersion: number;
  basePlan: string;
}

export interface ApplyAnnotateFeedbackRefInput {
  project: string;
  slug: string;
  feedbackRef: string;
  targetVersion: number;
  targetPlan: string;
}

export interface ApplyAnnotateFeedbackRefResult {
  applied: boolean;
  round: number | null;
  reason?:
    | "invalid_input"
    | "unknown_ref"
    | "already_applied"
    | "version_not_newer"
    | "unchanged_content"
    | "version_already_assigned"
    | "persist_failed";
}

function fullSha256(content: string): string {
  return createHash("sha256").update(content, "utf-8").digest("hex");
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function emptyFeedbackRoundsState(): FeedbackRoundsState {
  return {
    version: 1,
    nextRound: 1,
    versionRounds: {},
    refs: {},
  };
}

function feedbackRoundsPath(project: string, slug: string): string {
  return join(getPlannotatorDataDir(), "history", project, slug, FEEDBACK_ROUNDS_FILENAME);
}

function sanitizeFeedbackRoundsState(raw: unknown): FeedbackRoundsState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return emptyFeedbackRoundsState();
  }
  const obj = raw as Record<string, unknown>;
  const versionRounds: Record<string, number> = {};
  let maxRound = 0;

  if (obj.versionRounds && typeof obj.versionRounds === "object" && !Array.isArray(obj.versionRounds)) {
    for (const [verKey, roundVal] of Object.entries(obj.versionRounds as Record<string, unknown>)) {
      const parsedVer = Number(verKey);
      if (/^\d+$/.test(verKey) && isPositiveInt(parsedVer) && isPositiveInt(roundVal)) {
        versionRounds[String(parsedVer)] = roundVal;
        if (roundVal > maxRound) maxRound = roundVal;
      }
    }
  }

  const refs: Record<string, FeedbackRoundRefRecord> = {};
  if (obj.refs && typeof obj.refs === "object" && !Array.isArray(obj.refs)) {
    for (const [refKey, value] of Object.entries(obj.refs as Record<string, unknown>)) {
      if (!refKey || !value || typeof value !== "object" || Array.isArray(value)) continue;
      const rec = value as Record<string, unknown>;
      if (
        typeof rec.ref !== "string" ||
        rec.ref !== refKey ||
        !isPositiveInt(rec.baseVersion) ||
        typeof rec.baseHash !== "string" ||
        rec.baseHash.length === 0
      ) {
        continue;
      }
      const clean: FeedbackRoundRefRecord = {
        ref: rec.ref,
        baseVersion: rec.baseVersion,
        baseHash: rec.baseHash,
        createdAt: typeof rec.createdAt === "string" ? rec.createdAt : "",
      };
      if (isPositiveInt(rec.appliedVersion)) {
        clean.appliedVersion = rec.appliedVersion;
      }
      if (isPositiveInt(rec.round)) {
        clean.round = rec.round;
        if (rec.round > maxRound) maxRound = rec.round;
      }
      if (typeof rec.appliedAt === "string" && rec.appliedAt.length > 0) {
        clean.appliedAt = rec.appliedAt;
      }
      refs[refKey] = clean;
    }
  }

  const storedNextRound = isPositiveInt(obj.nextRound) ? obj.nextRound : 1;
  return {
    version: 1,
    nextRound: Math.max(1, storedNextRound, maxRound + 1),
    versionRounds,
    refs,
  };
}

/**
 * Read the per-file feedback-rounds metadata from
 * `{DATA_DIR}/history/{project}/{slug}/feedback-rounds.json`.
 * Never throws; missing or corrupt files safely degrade to empty state.
 */
export function readAnnotateFeedbackRounds(project: string, slug: string): FeedbackRoundsState {
  if (!project || !slug) return emptyFeedbackRoundsState();
  const filePath = feedbackRoundsPath(project, slug);
  try {
    if (!existsSync(filePath)) return emptyFeedbackRoundsState();
    const raw = JSON.parse(readFileSync(filePath, "utf-8")) as unknown;
    return sanitizeFeedbackRoundsState(raw);
  } catch {
    return emptyFeedbackRoundsState();
  }
}

function writeAnnotateFeedbackRounds(
  project: string,
  slug: string,
  state: FeedbackRoundsState,
): boolean {
  let tmpPath: string | null = null;
  try {
    const dir = getHistoryDir(project, slug);
    const targetPath = join(dir, FEEDBACK_ROUNDS_FILENAME);
    tmpPath = join(
      dir,
      `.${FEEDBACK_ROUNDS_FILENAME}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
    );
    const payload = `${JSON.stringify(state, null, 2)}\n`;
    writeFileSync(tmpPath, payload, { encoding: "utf-8", mode: 0o600 });
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // Best-effort on filesystems/platforms where chmod is unsupported
    }
    renameSync(tmpPath, targetPath);
    tmpPath = null;
    return true;
  } catch (error) {
    if (tmpPath) {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // Ignore cleanup failure
      }
    }
    console.error(
      `[plannotator] warning: could not persist feedback rounds metadata (${error instanceof Error ? error.message : String(error)}); continuing without round metadata`,
    );
    return false;
  }
}

/**
 * Register a verifiable feedback reference (`fb-<baseVersion>-<8hex>`) bound to
 * the exact reviewed version and SHA-256 content hash. Never throws and never
 * mutates the annotated Markdown file.
 */
export function registerAnnotateFeedbackRef(
  input: RegisterAnnotateFeedbackRefInput,
): string | null {
  if (!input.project || !input.slug || !isPositiveInt(input.baseVersion)) {
    return null;
  }
  try {
    const state = readAnnotateFeedbackRounds(input.project, input.slug);
    const baseHash = fullSha256(input.basePlan);
    let ref = `fb-${input.baseVersion}-${randomBytes(4).toString("hex")}`;
    while (state.refs[ref]) {
      ref = `fb-${input.baseVersion}-${randomBytes(4).toString("hex")}`;
    }
    state.refs[ref] = {
      ref,
      baseVersion: input.baseVersion,
      baseHash,
      createdAt: new Date().toISOString(),
    };
    if (!writeAnnotateFeedbackRounds(input.project, input.slug, state)) {
      return null;
    }
    return ref;
  } catch (error) {
    console.error(
      `[plannotator] warning: could not register feedback reference (${error instanceof Error ? error.message : String(error)})`,
    );
    return null;
  }
}

/**
 * Validate and apply a declared `feedbackRef` to a newly presented revision.
 *
 * Assigns the next round (`1, 2, 3...`) ONLY when:
 *   - `feedbackRef` belongs to this `slug`
 *   - `feedbackRef` has not already been applied
 *   - `targetVersion > baseVersion`
 *   - `sha256(targetPlan) !== baseHash`
 *   - `targetVersion` does not already have a round assigned
 *
 * Idempotent: repeating the same `feedbackRef`, reopening identical bytes, or
 * passing a foreign/invalid reference leaves existing rounds and `nextRound`
 * untouched. Never throws and never mutates the Markdown file.
 */
export function applyAnnotateFeedbackRef(
  input: ApplyAnnotateFeedbackRefInput,
): ApplyAnnotateFeedbackRefResult {
  const ref = typeof input.feedbackRef === "string" ? input.feedbackRef.trim() : "";
  if (!ref || !input.project || !input.slug || !isPositiveInt(input.targetVersion) || input.targetVersion < 2) {
    return { applied: false, round: null, reason: "invalid_input" };
  }
  try {
    const state = readAnnotateFeedbackRounds(input.project, input.slug);
    const record = state.refs[ref];
    if (!record) {
      return { applied: false, round: null, reason: "unknown_ref" };
    }
    if (record.appliedVersion !== undefined || record.round !== undefined) {
      return {
        applied: false,
        round: record.appliedVersion === input.targetVersion ? (record.round ?? null) : null,
        reason: "already_applied",
      };
    }
    if (!(input.targetVersion > record.baseVersion)) {
      return { applied: false, round: null, reason: "version_not_newer" };
    }
    const targetHash = fullSha256(input.targetPlan);
    if (targetHash === record.baseHash) {
      return { applied: false, round: null, reason: "unchanged_content" };
    }
    const existingRound = state.versionRounds[String(input.targetVersion)];
    if (isPositiveInt(existingRound)) {
      return { applied: false, round: existingRound, reason: "version_already_assigned" };
    }

    const assignedRound = state.nextRound;
    state.nextRound = assignedRound + 1;
    state.versionRounds[String(input.targetVersion)] = assignedRound;
    record.appliedVersion = input.targetVersion;
    record.round = assignedRound;
    record.appliedAt = new Date().toISOString();

    if (!writeAnnotateFeedbackRounds(input.project, input.slug, state)) {
      return { applied: false, round: null, reason: "persist_failed" };
    }
    return { applied: true, round: assignedRound };
  } catch {
    return { applied: false, round: null, reason: "persist_failed" };
  }
}

/**
 * Load the latest `MAX_ANNOTATE_ROUND_SNAPSHOT_VERSIONS` (12) history versions
 * within the `2 MiB` total byte cap, annotated with each version's confirmed
 * feedback round (`round: number | null`).
 *
 * Shared by both the Bun annotate server and the Pi extension mirror so
 * `/api/plan` and `POST /api/plan/versions` serve identical snapshot payloads.
 */
export function loadAnnotateRoundSnapshots(
  project: string,
  history: Pick<AnnotateHistoryResult, "slug" | "versionInfo"> | null,
): AnnotateRoundSnapshot[] | undefined {
  if (!history || history.versionInfo.totalVersions < 2) return undefined;
  try {
    const listed = listVersions(project, history.slug);
    if (listed.length < 2) return undefined;
    const recent = listed.slice(-MAX_ANNOTATE_ROUND_SNAPSHOT_VERSIONS);
    const roundState = readAnnotateFeedbackRounds(project, history.slug);
    const collected: AnnotateRoundSnapshot[] = [];
    let totalBytes = 0;
    for (let i = recent.length - 1; i >= 0; i -= 1) {
      const version = recent[i].version;
      const content = getPlanVersion(project, history.slug, version);
      if (content === null) continue;
      const bytes = Buffer.byteLength(content, "utf8");
      if (totalBytes + bytes > MAX_ANNOTATE_ROUND_SNAPSHOTS_TOTAL_BYTES) {
        if (collected.length >= 2) break;
        return undefined;
      }
      totalBytes += bytes;
      const assigned = roundState.versionRounds[String(version)];
      collected.push({
        version,
        plan: content,
        round: isPositiveInt(assigned) ? assigned : null,
      });
    }
    if (collected.length < 2) return undefined;
    collected.reverse();
    return collected;
  } catch {
    return undefined;
  }
}
