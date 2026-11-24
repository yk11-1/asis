/**
 * Persistent R3 continuity ledger for HTML annotation application rounds.
 *
 * Persists state transitions (`recibida -> aplicada` or
 * `conflict_pending_reconcile`) to an append-only JSONL journal on disk so
 * interruptions between editing the target file and recording the ack can
 * reconstruct exact state on restart without double-applying or silently
 * closing an incomplete round.
 */

import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";

export type ContinuityStatus = "recibida" | "aplicada" | "conflict_pending_reconcile";

export interface StrictAnnotateDecision {
  decision: "approved" | "annotated" | "dismissed";
  feedback?: string;
}

export interface ContinuityRoundRecord {
  canonicalPath: string;
  round: number;
  suggestionId: string;
  baseHash: string;
  expectedAfterHash?: string;
  afterHash?: string;
  observedHash?: string;
  feedback: string;
  targetOriginal: string;
  replacement: string;
  status: ContinuityStatus;
}

type LedgerEvent =
  | {
      ts: number;
      type: "recibida";
      canonicalPath: string;
      round: number;
      suggestionId: string;
      baseHash: string;
      expectedAfterHash?: string;
      feedback: string;
      targetOriginal: string;
      replacement: string;
    }
  | {
      ts: number;
      type: "aplicada";
      canonicalPath: string;
      round: number;
      suggestionId: string;
      afterHash: string;
    }
  | {
      ts: number;
      type: "conflict_pending_reconcile";
      canonicalPath: string;
      round: number;
      suggestionId: string;
      observedHash: string;
    };

export interface ApplyRoundInput {
  filePath: string;
  round: number;
  suggestionId: string;
  baseHash: string;
  feedback: string;
  targetOriginal: string;
  replacement: string;
  /** Test hook: simulate process termination after disk edit and before `aplicada` ack. */
  simulateCrashBeforeAck?: boolean;
}

export interface ApplyRoundResult {
  outcome: "applied" | "noop_already_applied" | "conflict" | "interrupted_before_ack";
  canonicalPath: string;
  currentHash: string;
  recoveredFromPendingAck?: boolean;
  record: ContinuityRoundRecord;
}

export interface CanCloseRoundInput {
  decision?: StrictAnnotateDecision | null;
  resultFilePath?: string;
  receiptRound?: number;
  expectedRound: number;
  httpAckOnly?: boolean;
  nothingToSend?: boolean;
}

export function sha256Hex(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

function recordKey(canonicalPath: string, round: number, suggestionId: string): string {
  return `${canonicalPath}::r${round}::${suggestionId}`;
}

function atomicWriteFile(filePath: string, content: string, mode: number): void {
  const tempPath = join(
    dirname(filePath),
    `.${randomBytes(6).toString("hex")}.tmp`,
  );
  writeFileSync(tempPath, content, { encoding: "utf8", mode, flag: "wx" });
  renameSync(tempPath, filePath);
}

/**
 * Append-only disk-backed ledger binding `(canonicalPath, round, suggestionId, baseHash)`.
 */
export class AnnotateContinuityLedger {
  private readonly records = new Map<string, ContinuityRoundRecord>();

  constructor(readonly ledgerPath: string) {
    mkdirSync(dirname(ledgerPath), { recursive: true, mode: 0o700 });
    this.reload();
  }

  /** Reconstruct all round states from the JSONL file on disk. */
  reload(): void {
    this.records.clear();
    if (!existsSync(this.ledgerPath)) return;
    const raw = readFileSync(this.ledgerPath, "utf8");
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let event: LedgerEvent;
      try {
        event = JSON.parse(trimmed) as LedgerEvent;
      } catch {
        // Ignore a partial trailing line written right before a crash.
        continue;
      }
      const key = recordKey(event.canonicalPath, event.round, event.suggestionId);
      if (event.type === "recibida") {
        this.records.set(key, {
          canonicalPath: event.canonicalPath,
          round: event.round,
          suggestionId: event.suggestionId,
          baseHash: event.baseHash,
          expectedAfterHash: event.expectedAfterHash,
          feedback: event.feedback,
          targetOriginal: event.targetOriginal,
          replacement: event.replacement,
          status: "recibida",
        });
        continue;
      }
      const existing = this.records.get(key);
      if (!existing) continue;
      if (event.type === "aplicada") {
        existing.afterHash = event.afterHash;
        existing.status = "aplicada";
      } else if (event.type === "conflict_pending_reconcile") {
        existing.observedHash = event.observedHash;
        existing.status = "conflict_pending_reconcile";
      }
    }
  }

  private appendEvent(event: LedgerEvent): void {
    const fd = openSync(this.ledgerPath, "a", 0o600);
    try {
      writeSync(fd, `${JSON.stringify(event)}\n`, null, "utf8");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  get(filePath: string, round: number, suggestionId: string): ContinuityRoundRecord | undefined {
    const canonicalPath = existsSync(filePath) ? realpathSync(filePath) : filePath;
    return this.records.get(recordKey(canonicalPath, round, suggestionId));
  }

  /**
   * Verify whether a round has a valid, published, non-empty closing decision.
   */
  canCloseRound(input: CanCloseRoundInput): boolean {
    if (input.httpAckOnly) return false;
    if (input.nothingToSend) return false;
    if (input.receiptRound !== input.expectedRound) return false;

    let decision = input.decision ?? null;
    if (input.resultFilePath !== undefined) {
      if (!existsSync(input.resultFilePath)) return false;
      try {
        decision = JSON.parse(readFileSync(input.resultFilePath, "utf8")) as StrictAnnotateDecision;
      } catch {
        return false;
      }
    }

    if (!decision) return false;
    if (decision.decision === "dismissed") return false;
    if (decision.decision === "annotated" && !(decision.feedback ?? "").trim()) {
      return false;
    }
    return decision.decision === "approved" || decision.decision === "annotated";
  }

  /**
   * Apply a round suggestion idempotently with disk persistence (`recibida -> aplicada`)
   * and external-edit conflict detection.
   */
  applyIdempotent(input: ApplyRoundInput): ApplyRoundResult {
    const canonicalPath = realpathSync(input.filePath);
    const stat = statSync(canonicalPath);
    if (!stat.isFile()) {
      throw new Error(`Target is not a regular file: ${canonicalPath}`);
    }

    const key = recordKey(canonicalPath, input.round, input.suggestionId);
    const existing = this.records.get(key);
    const diskText = readFileSync(canonicalPath, "utf8");
    const diskHash = sha256Hex(diskText);

    if (existing?.status === "aplicada") {
      return {
        outcome: "noop_already_applied",
        canonicalPath,
        currentHash: diskHash,
        record: { ...existing },
      };
    }

    // Reconstruct state if a previous run crashed between writing the edit and acking `aplicada`.
    const pendingEditAlreadyLanded =
      existing?.status === "recibida" &&
      (existing.expectedAfterHash !== undefined
        ? diskHash === existing.expectedAfterHash
        : !diskText.includes(existing.targetOriginal) && diskText.includes(existing.replacement));

    if (existing && pendingEditAlreadyLanded) {
      this.appendEvent({
        ts: Date.now(),
        type: "aplicada",
        canonicalPath,
        round: input.round,
        suggestionId: input.suggestionId,
        afterHash: diskHash,
      });
      existing.afterHash = diskHash;
      existing.status = "aplicada";
      return {
        outcome: "applied",
        canonicalPath,
        currentHash: diskHash,
        recoveredFromPendingAck: true,
        record: { ...existing },
      };
    }

    const canEdit = diskHash === input.baseHash && diskText.includes(input.targetOriginal);
    const updated = canEdit ? diskText.replace(input.targetOriginal, input.replacement) : null;
    const expectedAfterHash = updated !== null ? sha256Hex(updated) : undefined;

    let record = existing;
    if (!record) {
      record = {
        canonicalPath,
        round: input.round,
        suggestionId: input.suggestionId,
        baseHash: input.baseHash,
        ...(expectedAfterHash ? { expectedAfterHash } : {}),
        feedback: input.feedback,
        targetOriginal: input.targetOriginal,
        replacement: input.replacement,
        status: "recibida",
      };
      this.records.set(key, record);
      this.appendEvent({
        ts: Date.now(),
        type: "recibida",
        canonicalPath,
        round: input.round,
        suggestionId: input.suggestionId,
        baseHash: input.baseHash,
        ...(expectedAfterHash ? { expectedAfterHash } : {}),
        feedback: input.feedback,
        targetOriginal: input.targetOriginal,
        replacement: input.replacement,
      });
    }

    if (updated === null || expectedAfterHash === undefined) {
      this.appendEvent({
        ts: Date.now(),
        type: "conflict_pending_reconcile",
        canonicalPath,
        round: input.round,
        suggestionId: input.suggestionId,
        observedHash: diskHash,
      });
      record.observedHash = diskHash;
      record.status = "conflict_pending_reconcile";
      return {
        outcome: "conflict",
        canonicalPath,
        currentHash: diskHash,
        record: { ...record },
      };
    }

    atomicWriteFile(canonicalPath, updated, stat.mode & 0o777);

    if (input.simulateCrashBeforeAck) {
      return {
        outcome: "interrupted_before_ack",
        canonicalPath,
        currentHash: expectedAfterHash,
        record: { ...record },
      };
    }

    this.appendEvent({
      ts: Date.now(),
      type: "aplicada",
      canonicalPath,
      round: input.round,
      suggestionId: input.suggestionId,
      afterHash: expectedAfterHash,
    });
    record.afterHash = expectedAfterHash;
    record.status = "aplicada";
    return {
      outcome: "applied",
      canonicalPath,
      currentHash: expectedAfterHash,
      record: { ...record },
    };
  }
}
