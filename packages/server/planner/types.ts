export type PlanStatus = "waiting" | "active" | "approved" | "settled";
export type PlanIdentitySource =
  | "explicit"
  | "frontmatter"
  | "dedicated-path"
  | "thread-binding"
  | "path-fallback";

export interface PlannerAgentMeta {
  provider?: string;
  threadId?: string;
  branch?: string;
  worktreePath?: string;
}

export interface PlannerProject {
  id: string;
  name: string;
  canonicalRoot: string;
  updatedAt: string;
  planCount: number;
  waitingCount: number;
}

export interface PlanRecord {
  id: string;
  projectId: string;
  projectName: string;
  canonicalRoot: string;
  allowedRoot: string;
  title: string;
  pinned: boolean;
  status: PlanStatus;
  version: number;
  contentSha256: string;
  identitySource: PlanIdentitySource;
  relativePath: string | null;
  threadBindings: string[];
  latestThreadBinding?: string | null;
  activeGateId: string | null;
  agentMeta: PlannerAgentMeta | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlanRoundRecord {
  version: number;
  content: string;
  contentSha256: string;
  createdAt: string;
  appliedFeedbackRef?: string | null;
  feedbackRound?: number | null;
  agentMeta?: PlannerAgentMeta | null;
}

export type PlannerRoundSnapshot = {
  version: number;
  plan: string;
  round: number | null;
  appliedFeedbackRef?: string | null;
};

export type GateStatus = "waiting" | "approved" | "feedback" | "orphaned" | "cancelled" | "superseded";

export type PlanFeedbackTarget =
  | { kind: "gate"; gateId: string; version: number }
  | { kind: "t3_thread"; threadId: string; label: string; reachable: boolean }
  | { kind: "inbox"; inboxThreadId: string; label: string; session: string | null; host: string | null; wakes: boolean }
  | { kind: "stored" };

export type PlanFeedbackDelivery = "gate" | "t3_thread" | "inbox" | "stored";
export type PlanFeedbackDeliveryNote = "t3_unreachable" | "t3_thread_gone";

export interface PlanFeedbackRecord {
  id: string;
  planId: string;
  version: number;
  idempotencyKey: string;
  feedback: string;
  annotations?: unknown[];
  delivery: PlanFeedbackDelivery;
  deliveryNote?: PlanFeedbackDeliveryNote;
  gateId?: string;
  threadId?: string;
  inboxThreadId?: string;
  messageId?: string;
  label?: string;
  wakes?: boolean;
  createdAt: string;
}

export interface GateRecord {
  gateId: string;
  planId: string;
  version: number;
  status: GateStatus;
  createdAt: string;
  resolvedAt?: string;
  agentMeta?: PlannerAgentMeta | null;
}

export type PlannerEvent =
  | { type: "plan.upserted"; plan: PlanRecord; isNewVersion: boolean; timestamp: string }
  | { type: "plan.updated"; plan: PlanRecord; timestamp: string }
  | { type: "plan.deleted"; planId: string; plan: PlanRecord; timestamp: string }
  | { type: "gate.opened"; gate: GateRecord; plan: PlanRecord; timestamp: string }
  | { type: "gate.resolved"; gate: GateRecord; plan: PlanRecord; timestamp: string }
  | { type: "gate.orphaned"; gate: GateRecord; plan: PlanRecord; timestamp: string }
  | { type: "concept_notes.updated"; projectId: string; planId: string; revision: number; timestamp: string }
  | { type: "heartbeat"; timestamp: string };

export interface UpsertPlanRoundInput {
  markdown: string;
  filePath?: string;
  cwd: string;
  explicitPlanId?: string;
  title?: string;
  threadId?: string;
  threadProvider?: string;
  provider?: string;
  branch?: string;
  appliedFeedbackRef?: string | null;
  baseVersion?: number;
}

export type PublishPlanRoundFailure =
  | {
      ok: false;
      status: 400;
      error: "invalid_feedback_ref" | "invalid_base_version";
    }
  | {
      ok: false;
      status: 404;
      error: "feedback_not_found";
      appliedFeedbackRef: string;
      planId: string;
    }
  | {
      ok: false;
      status: 409;
      error:
        | "version_conflict"
        | "feedback_version_mismatch"
        | "stale_feedback"
        | "feedback_already_applied"
        | "feedback_ref_mismatch"
        | "unchanged_revision"
        | "active_gate_open";
      expectedVersion?: number;
      feedbackVersion?: number;
      appliedVersion?: number;
      currentVersion: number;
      gateId?: string;
      plan: PlanRecord;
      currentRound?: PlanRoundRecord;
    }
  | {
      ok: false;
      status: 409;
      error: "version_conflict";
      expectedVersion: number;
      currentVersion: 0;
    };

export type PublishPlanRoundResult =
  | {
      ok: true;
      plan: PlanRecord;
      round: PlanRoundRecord;
      isNewVersion: boolean;
      replayed: boolean;
    }
  | PublishPlanRoundFailure;

export type ConceptNoteAuthor = "human" | "ai" | "paste";
export type ConceptNoteMark = "yellow" | "blue" | "green" | "rose";

export interface ConceptNoteRun {
  text: string;
  by: ConceptNoteAuthor;
  mark?: ConceptNoteMark;
}

export interface ConceptNoteRecord {
  id: string;
  title: string;
  runs: ConceptNoteRun[];
  updatedAt: string;
}

export interface RepositoryConceptNotes {
  projectId: string;
  revision: number;
  notes: ConceptNoteRecord[];
  updatedAt: string;
}

export type SaveRepositoryConceptNotesResult =
  | { ok: true; record: RepositoryConceptNotes }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "conflict"; current: RepositoryConceptNotes };

export interface PlannerStoreLike {
  deletePlan(planId: string): Promise<PlanRecord | null>;
  upsertPlanRound(
    input: UpsertPlanRoundInput,
  ): Promise<{ plan: PlanRecord; round: PlanRoundRecord; isNewVersion: boolean }>;
  publishPlanRound(
    input: UpsertPlanRoundInput,
    options?: { isGateOpen?: (gateId: string) => boolean },
  ): Promise<PublishPlanRoundResult>;
  listProjects(): Promise<PlannerProject[]>;
  listPlans(filter?: { projectId?: string; status?: PlanStatus }): Promise<PlanRecord[]>;
  getPlan(planId: string): Promise<{
    plan: PlanRecord;
    currentRound: PlanRoundRecord;
    rounds: Array<Omit<PlanRoundRecord, "content">>;
    roundSnapshots: PlannerRoundSnapshot[];
  } | null>;
  getRound(planId: string, version: number): Promise<PlanRoundRecord | null>;
  updatePlan(
    planId: string,
    patch: { title?: string; pinned?: boolean; status?: PlanStatus; bindThread?: string },
  ): Promise<PlanRecord | null>;
  setActiveGate(
    planId: string,
    gateId: string | null,
    nextStatus?: PlanStatus,
  ): Promise<PlanRecord | null>;
  applyDecision(input: {
    planId: string;
    expectedVersion: number;
    approved: boolean;
    gateId: string | null;
  }): Promise<
    | { ok: true; plan: PlanRecord }
    | { ok: false; reason: "not_found" }
    | {
        ok: false;
        reason: "version_conflict" | "gate_superseded" | "plan_settled";
        currentVersion: number;
        plan: PlanRecord;
        currentRound: PlanRoundRecord;
      }
  >;
  readPlanDoc(
    planId: string,
    requestedPath: string,
  ): Promise<
    | { ok: true; resolvedPath: string; content: string }
    | { ok: false; status: 400 | 403 | 404; error: string }
  >;
  listPlanFeedback(planId: string): Promise<PlanFeedbackRecord[]>;
  recordPlanFeedback(
    planId: string,
    record: PlanFeedbackRecord,
    options?: { finalize: true },
  ): Promise<{ record: PlanFeedbackRecord; replayed: boolean }>;
  getRepositoryConceptNotes(planId: string): Promise<RepositoryConceptNotes | null>;
  saveRepositoryConceptNotes(
    planId: string,
    notes: ConceptNoteRecord[],
    expectedRevision?: number,
  ): Promise<SaveRepositoryConceptNotesResult>;
}
