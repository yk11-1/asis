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
  readSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseLedgerEvent(raw: unknown): LedgerEvent | null {
  if (!isPlainRecord(raw)) return null;
  if (
    typeof raw.canonicalPath !== "string" ||
    !Number.isInteger(raw.round) ||
    typeof raw.suggestionId !== "string"
  ) {
    return null;
  }
  const ts = typeof raw.ts === "number" ? raw.ts : 0;
  if (raw.type === "recibida") {
    if (
      typeof raw.baseHash !== "string" ||
      typeof raw.feedback !== "string" ||
      typeof raw.targetOriginal !== "string" ||
      typeof raw.replacement !== "string" ||
      (raw.expectedAfterHash !== undefined && typeof raw.expectedAfterHash !== "string")
    ) {
      return null;
    }
    return {
      ts,
      type: "recibida",
      canonicalPath: raw.canonicalPath,
      round: raw.round as number,
      suggestionId: raw.suggestionId,
      baseHash: raw.baseHash,
      ...(raw.expectedAfterHash !== undefined ? { expectedAfterHash: raw.expectedAfterHash } : {}),
      feedback: raw.feedback,
      targetOriginal: raw.targetOriginal,
      replacement: raw.replacement,
    };
  }
  if (raw.type === "aplicada") {
    if (typeof raw.afterHash !== "string") return null;
    return {
      ts,
      type: "aplicada",
      canonicalPath: raw.canonicalPath,
      round: raw.round as number,
      suggestionId: raw.suggestionId,
      afterHash: raw.afterHash,
    };
  }
  if (raw.type === "conflict_pending_reconcile") {
    if (typeof raw.observedHash !== "string") return null;
    return {
      ts,
      type: "conflict_pending_reconcile",
      canonicalPath: raw.canonicalPath,
      round: raw.round as number,
      suggestionId: raw.suggestionId,
      observedHash: raw.observedHash,
    };
  }
  return null;
}

function atomicWriteFile(filePath: string, content: string, mode: number): void {
  const tempPath = join(
    dirname(filePath),
    `.${randomBytes(6).toString("hex")}.tmp`,
  );
  let fd: number | null = null;
  try {
    fd = openSync(tempPath, "wx", mode);
    writeSync(fd, content, null, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tempPath, filePath);
  } catch (error) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close cleanup failure.
      }
    }
    try {
      unlinkSync(tempPath);
    } catch {
      // Ignore temp cleanup failure.
    }
    throw error;
  }
}

const SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4));

function sleepSyncMs(ms: number): void {
  Atomics.wait(SLEEP_ARRAY, 0, 0, ms);
}

function withFileLock<T>(lockPath: string, timeoutMs: number, fn: () => T): T {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const fd = openSync(lockPath, "wx", 0o600);
      closeSync(fd);
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" || Date.now() >= deadline) {
        throw error;
      }
      sleepSyncMs(5);
    }
  }
  try {
    return fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      // Ignore lock cleanup failure.
    }
  }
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
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        // Ignore a partial trailing line written right before a crash.
        continue;
      }
      const event = parseLedgerEvent(parsed);
      if (!event) continue;

      const key = recordKey(event.canonicalPath, event.round, event.suggestionId);
      const existing = this.records.get(key);
      if (event.type === "recibida") {
        // Monotonicity: once a round is `aplicada`, later events never downgrade it.
        if (existing?.status === "aplicada") continue;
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
      if (!existing || existing.status === "aplicada") continue;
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
    let prefix = "";
    if (existsSync(this.ledgerPath)) {
      const size = statSync(this.ledgerPath).size;
      if (size > 0) {
        const readFd = openSync(this.ledgerPath, "r");
        try {
          const tail = Buffer.alloc(1);
          const bytesRead = readSync(readFd, tail, 0, 1, size - 1);
          if (bytesRead === 1 && tail[0] !== 0x0a) {
            prefix = "\n";
          }
        } finally {
          closeSync(readFd);
        }
      }
    }

    const fd = openSync(this.ledgerPath, "a", 0o600);
    try {
      writeSync(fd, `${prefix}${JSON.stringify(event)}\n`, null, "utf8");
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

    let rawDecision: unknown = input.decision ?? null;
    if (input.resultFilePath !== undefined) {
      if (!existsSync(input.resultFilePath)) return false;
      try {
        rawDecision = JSON.parse(readFileSync(input.resultFilePath, "utf8"));
      } catch {
        return false;
      }
    }

    if (!isPlainRecord(rawDecision)) return false;
    const decisionType = rawDecision.decision;
    if (decisionType === "dismissed") return false;
    if (decisionType === "annotated") {
      return typeof rawDecision.feedback === "string" && rawDecision.feedback.trim().length > 0;
    }
    if (decisionType === "approved") {
      return rawDecision.feedback === undefined || typeof rawDecision.feedback === "string";
    }
    return false;
  }

  /**
   * Apply a round suggestion idempotently with disk persistence (`recibida -> aplicada`)
   * and external-edit conflict detection.
   */
  applyIdempotent(input: ApplyRoundInput): ApplyRoundResult {
    return withFileLock(`${this.ledgerPath}.lock`, 5_000, () => {
      this.reload();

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

      // Reconstruct state only when the exact cryptographic post-edit hash is confirmed.
      if (
        existing?.status === "recibida" &&
        existing.expectedAfterHash !== undefined &&
        diskHash === existing.expectedAfterHash
      ) {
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

      const canEdit =
        input.targetOriginal.length > 0 &&
        diskHash === input.baseHash &&
        diskText.includes(input.targetOriginal);
      const updated = canEdit
        ? diskText.replace(input.targetOriginal, () => input.replacement)
        : null;
      const expectedAfterHash = updated !== null ? sha256Hex(updated) : undefined;

      let record = existing;
      if (!record) {
        const nextRecord: ContinuityRoundRecord = {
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
        this.records.set(key, nextRecord);
        record = nextRecord;
      }

      if (updated === null || expectedAfterHash === undefined) {
        if (!(record.status === "conflict_pending_reconcile" && record.observedHash === diskHash)) {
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
        }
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
    });
  }
}
