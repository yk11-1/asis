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
  agentMeta?: PlannerAgentMeta | null;
}

export type GateStatus = "waiting" | "approved" | "feedback" | "orphaned" | "cancelled";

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
  | { type: "gate.opened"; gate: GateRecord; plan: PlanRecord; timestamp: string }
  | { type: "gate.resolved"; gate: GateRecord; plan: PlanRecord; timestamp: string }
  | { type: "gate.orphaned"; gate: GateRecord; plan: PlanRecord; timestamp: string }
  | { type: "heartbeat"; timestamp: string };

export interface UpsertPlanRoundInput {
  markdown: string;
  filePath?: string;
  cwd: string;
  explicitPlanId?: string;
  title?: string;
  threadId?: string;
  provider?: string;
  branch?: string;
  appliedFeedbackRef?: string | null;
}

export interface PlannerStoreLike {
  upsertPlanRound(
    input: UpsertPlanRoundInput,
  ): Promise<{ plan: PlanRecord; round: PlanRoundRecord; isNewVersion: boolean }>;
  listProjects(): Promise<PlannerProject[]>;
  listPlans(filter?: { projectId?: string; status?: PlanStatus }): Promise<PlanRecord[]>;
  getPlan(planId: string): Promise<{
    plan: PlanRecord;
    currentRound: PlanRoundRecord;
    rounds: Array<Omit<PlanRoundRecord, "content">>;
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
    gateId: string;
  }): Promise<
    | { ok: true; plan: PlanRecord }
    | { ok: false; reason: "not_found" }
    | {
        ok: false;
        reason: "version_conflict";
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
}
