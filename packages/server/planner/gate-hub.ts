import { randomBytes } from "node:crypto";
import type { GateRecord, GateStatus, PlannerStoreLike, PlanRecord, PlanRoundRecord } from "./types.ts";

export const DEFAULT_GATE_WAIT_CHUNK_MS = 25_000;
export const MAX_GATE_WAIT_CHUNK_MS = 60_000;

export interface GateWaitPending {
  pending: true;
  gateId: string;
  planId: string;
  version: number;
}

export interface GateDecisionPayload {
  approved: boolean;
  feedback?: string;
  annotations?: unknown[];
  expectedVersion: number;
  feedbackRef?: string;
  formattedFeedback?: string;
}

export interface GateDecisionResult {
  gateId: string;
  planId: string;
  version: number;
  approved: boolean;
  feedback?: string;
  annotations?: unknown[];
  feedbackRef?: string;
  formattedFeedback?: string;
}

type GateNotFound = { ok: false; status: 404; error: "gate_not_found" };
type GateClosed = { ok: false; status: 409; error: "gate_closed"; gateStatus: GateStatus };
type GateSupersededWait = { ok: false; status: 409; error: "gate_superseded"; gateStatus: "superseded" };
type WaitResult =
  | { ok: true; result: GateDecisionResult }
  | { ok: true; pending: true; gateId: string; planId: string; version: number }
  | GateNotFound
  | GateClosed
  | GateSupersededWait
  | { ok: false; status: 409; error: "gate_waiter_active"; gateStatus: GateStatus }
  | { ok: false; status: 499; error: "gate_orphaned"; gateStatus: "orphaned" };
type ResolveResult =
  | { ok: true; gate: GateRecord; plan: PlanRecord; result: GateDecisionResult }
  | GateNotFound
  | GateClosed
  | { ok: false; status: 409; error: "decision_in_progress"; gateStatus: "waiting" }
  | { ok: false; status: 404; error: "plan_not_found" }
  | { ok: false; status: 409; error: "version_conflict"; expectedVersion: number; currentVersion: number; plan: PlanRecord; currentRound: PlanRoundRecord }
  | { ok: false; status: 409; error: "gate_superseded"; gateStatus: "superseded"; expectedVersion: number; currentVersion?: number; plan?: PlanRecord; currentRound?: PlanRoundRecord };

type OrphanHandler = (gate: GateRecord) => void | Promise<void>;

interface Entry {
  record: GateRecord;
  resolving: boolean;
  abortPending: boolean;
  onOrphaned?: OrphanHandler;
  unattachedTimer?: ReturnType<typeof setTimeout>;
  result?: GateDecisionResult;
  waiter: ((result: WaitResult) => void) | null;
  timer?: ReturnType<typeof setTimeout>;
}

const snapshot = (record: GateRecord): GateRecord => Object.freeze({
  ...record,
  ...(record.agentMeta ? { agentMeta: Object.freeze({ ...record.agentMeta }) } : {}),
});
const notFound = (): GateNotFound => ({ ok: false, status: 404, error: "gate_not_found" });
const closed = (entry: Entry): GateClosed => ({ ok: false, status: 409, error: "gate_closed", gateStatus: entry.record.status });
const superseded = (): GateSupersededWait => ({ ok: false, status: 409, error: "gate_superseded", gateStatus: "superseded" });

export function createGateHub({
  resolvedRetentionMs = 5 * 60_000,
  unattachedTimeoutMs = 60_000,
  reconnectTimeoutMs = 15_000,
} = {}) {
  const gates = new Map<string, Entry>();
  let stopped = false;

  function clearUnattachedTimer(entry: Entry) {
    clearTimeout(entry.unattachedTimer);
    entry.unattachedTimer = undefined;
  }

  function armUnattachedTimer(entry: Entry, delayMs: number) {
    clearUnattachedTimer(entry);
    entry.unattachedTimer = setTimeout(() => {
      entry.unattachedTimer = undefined;
      orphan(entry);
    }, delayMs);
    entry.unattachedTimer.unref?.();
  }

  function orphan(entry: Entry) {
    if (entry.record.status !== "waiting") return;
    if (entry.resolving) {
      entry.abortPending = true;
      return;
    }
    close(entry, "orphaned");
    const record = snapshot(entry.record);
    void (async () => entry.onOrphaned?.(record))().catch(() => {});
    entry.waiter?.({ ok: false, status: 499, error: "gate_orphaned", gateStatus: "orphaned" });
  }

  function close(entry: Entry, status: Exclude<GateStatus, "waiting">) {
    clearUnattachedTimer(entry);
    entry.record.status = status;
    entry.record.resolvedAt = new Date().toISOString();
    if (stopped) return;
    entry.timer = setTimeout(() => gates.delete(entry.record.gateId), resolvedRetentionMs);
    entry.timer.unref?.();
  }

  function supersedeGatesForPlan(planId: string): GateRecord[] {
    const supersededList: GateRecord[] = [];
    for (const entry of gates.values()) {
      if (entry.record.planId !== planId || entry.record.status !== "waiting") continue;
      close(entry, "superseded");
      entry.waiter?.(superseded());
      supersededList.push(snapshot(entry.record));
    }
    return supersededList;
  }

  return {
    supersedeGatesForPlan,

    openGate(
      input: Pick<GateRecord, "planId" | "version" | "agentMeta">,
      onOrphaned?: OrphanHandler,
      gateId = randomBytes(16).toString("hex"),
    ): GateRecord {
      if (stopped) throw new Error("Planner gate hub is stopped");
      supersedeGatesForPlan(input.planId);
      const record: GateRecord = {
        ...input,
        ...(input.agentMeta ? { agentMeta: { ...input.agentMeta } } : {}),
        gateId,
        status: "waiting",
        createdAt: new Date().toISOString(),
      };
      const entry: Entry = { record, resolving: false, abortPending: false, waiter: null, onOrphaned };
      armUnattachedTimer(entry, unattachedTimeoutMs);
      gates.set(gateId, entry);
      return snapshot(record);
    },

    isOpen(gateId: string): boolean {
      return gates.get(gateId)?.record.status === "waiting";
    },

    cancelGatesForPlan(planId: string): GateRecord[] {
      const cancelled: GateRecord[] = [];
      for (const entry of gates.values()) {
        if (entry.record.planId !== planId || entry.record.status !== "waiting") continue;
        close(entry, "cancelled");
        entry.waiter?.(closed(entry));
        cancelled.push(snapshot(entry.record));
      }
      return cancelled;
    },

    async resolveGate(
      gateId: string,
      payload: GateDecisionPayload,
      store: Pick<PlannerStoreLike, "applyDecision"> & Partial<Pick<PlannerStoreLike, "getPlan">>,
      write: (action: () => Promise<ResolveResult>) => Promise<ResolveResult> = (action) => action(),
      onResolved?: (gate: GateRecord, plan: PlanRecord) => void,
    ): Promise<ResolveResult> {
      const buildSuperseded = async (planId: string, expectedVersion: number): Promise<ResolveResult> => {
        const current = store.getPlan ? await store.getPlan(planId) : null;
        return current
          ? {
              ok: false,
              status: 409,
              error: "gate_superseded",
              gateStatus: "superseded",
              expectedVersion,
              currentVersion: current.plan.version,
              plan: current.plan,
              currentRound: current.currentRound,
            }
          : {
              ok: false,
              status: 409,
              error: "gate_superseded",
              gateStatus: "superseded",
              expectedVersion,
            };
      };

      const entry = gates.get(gateId);
      if (!entry) return notFound();
      if (entry.record.status === "superseded") return buildSuperseded(entry.record.planId, payload.expectedVersion);
      if (entry.record.status !== "waiting") return closed(entry);
      if (entry.resolving) return { ok: false, status: 409, error: "decision_in_progress", gateStatus: "waiting" };

      entry.resolving = true;
      const { planId } = entry.record;
      const { expectedVersion, approved, feedback, annotations, feedbackRef, formattedFeedback } = payload;
      try {
        return await write(async () => {
          if (entry.record.status === "superseded") return buildSuperseded(planId, expectedVersion);
          if (entry.record.status !== "waiting") return closed(entry);
          if (entry.record.version !== expectedVersion) {
            const current = store.getPlan ? await store.getPlan(planId) : null;
            if (!current) return { ok: false, status: 404, error: "plan_not_found" };
            if (current.plan.activeGateId !== gateId) {
              return {
                ok: false,
                status: 409,
                error: "gate_superseded",
                gateStatus: "superseded",
                expectedVersion,
                currentVersion: current.plan.version,
                plan: current.plan,
                currentRound: current.currentRound,
              };
            }
            return {
              ok: false,
              status: 409,
              error: "version_conflict",
              expectedVersion,
              currentVersion: current.plan.version,
              plan: current.plan,
              currentRound: current.currentRound,
            };
          }
          const applied = await store.applyDecision({ planId, expectedVersion, approved, gateId });
          if (!applied.ok) {
            if (applied.reason === "not_found") return { ok: false, status: 404, error: "plan_not_found" };
            if (applied.reason === "gate_superseded") {
              return {
                ok: false,
                status: 409,
                error: "gate_superseded",
                gateStatus: "superseded",
                expectedVersion,
                currentVersion: applied.currentVersion,
                plan: applied.plan,
                currentRound: applied.currentRound,
              };
            }
            return { ok: false, status: 409, error: "version_conflict", expectedVersion, currentVersion: applied.currentVersion, plan: applied.plan, currentRound: applied.currentRound };
          }
          close(entry, approved ? "approved" : "feedback");
          const result: GateDecisionResult = {
            gateId,
            planId,
            version: entry.record.version,
            approved,
            ...(feedback === undefined ? {} : { feedback }),
            ...(annotations === undefined ? {} : { annotations }),
            ...(feedbackRef === undefined ? {} : { feedbackRef }),
            ...(formattedFeedback === undefined ? {} : { formattedFeedback }),
          };
          const gate = snapshot(entry.record);
          entry.result = result;
          entry.waiter?.({ ok: true, result });
          onResolved?.(gate, applied.plan);
          return { ok: true, gate, plan: applied.plan, result };
        });
      } finally {
        entry.resolving = false;
        if (entry.abortPending) orphan(entry);
      }
    },

    async waitForGate(
      gateId: string,
      signal: AbortSignal,
      onOrphaned: (gate: GateRecord) => void | Promise<void>,
      options?: { waitMs?: number },
    ): Promise<WaitResult> {
      const entry = gates.get(gateId);
      if (!entry) return notFound();
      if (entry.result) return { ok: true, result: entry.result };
      if (entry.record.status === "superseded") return superseded();
      if (entry.record.status !== "waiting") return closed(entry);
      if (entry.waiter) return { ok: false, status: 409, error: "gate_waiter_active", gateStatus: entry.record.status };

      clearUnattachedTimer(entry);
      entry.abortPending = false;
      entry.onOrphaned = onOrphaned;
      return new Promise((resolve) => {
        let chunkTimer: ReturnType<typeof setTimeout> | undefined;
        const finish = (result: WaitResult) => {
          if (entry.waiter !== finish) return;
          clearTimeout(chunkTimer);
          chunkTimer = undefined;
          entry.waiter = null;
          signal.removeEventListener("abort", onAbort);
          resolve(result);
        };
        const onAbort = () => {
          clearTimeout(chunkTimer);
          chunkTimer = undefined;
          orphan(entry);
        };
        entry.waiter = finish;
        if (signal.aborted) {
          onAbort();
        } else {
          signal.addEventListener("abort", onAbort, { once: true });
          if (options?.waitMs !== undefined && options.waitMs > 0) {
            chunkTimer = setTimeout(() => {
              if (entry.waiter !== finish) return;
              finish({
                ok: true,
                pending: true,
                gateId: entry.record.gateId,
                planId: entry.record.planId,
                version: entry.record.version,
              });
              if (entry.record.status === "waiting" && !stopped) {
                armUnattachedTimer(entry, reconnectTimeoutMs);
              }
            }, options.waitMs);
            chunkTimer.unref?.();
          }
        }
      });
    },

    openCount(): number {
      let count = 0;
      for (const { record } of gates.values()) if (record.status === "waiting") count++;
      return count;
    },

    stop(): void {
      stopped = true;
      for (const entry of gates.values()) {
        if (entry.timer) clearTimeout(entry.timer);
        if (entry.record.status === "waiting") {
          close(entry, "cancelled");
          entry.waiter?.(closed(entry));
        }
      }
      gates.clear();
    },
  };
}
