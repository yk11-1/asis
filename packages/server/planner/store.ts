import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import {
  computeSha256,
  effectiveLatestThreadBinding,
  extractPlanTitle,
  formatThreadBinding,
  isValidCanonicalPlanId,
  normalizeThreadId,
  resolvePlanIdentity,
  resolveProjectIdentity,
  resolveSessionThread,
  resolveVisualProvider,
} from "./identity.ts";
import { assertNotSecretFilePath, isSecretPlanPath, readGuardedPlanDoc, resolveExternalPlanPath, resolveRelativePathInsideRoot } from "./path-guard.ts";
import type { PlanFeedbackRecord, PlannerAgentMeta, PlannerProject, PlannerStoreLike, PlanRecord, PlanRoundRecord } from "./types.ts";

function readJson(path: string): unknown {
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new InvalidPlannerRecord(`Invalid JSON in ${path}`, { cause: error });
  }
}

class InvalidPlannerRecord extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isAgentMeta(value: unknown): boolean {
  return value === null || (isObject(value) && isOptionalString(value.provider)
    && isOptionalString(value.threadId) && isOptionalString(value.branch) && isOptionalString(value.worktreePath));
}

function hasRoundMetadata(value: Record<string, unknown>): boolean {
  return typeof value.version === "number" && Number.isSafeInteger(value.version) && value.version > 0
    && typeof value.contentSha256 === "string" && /^[0-9a-f]{64}$/.test(value.contentSha256)
    && typeof value.createdAt === "string";
}

function isPlanRecord(value: unknown, planId: string): value is PlanRecord {
  return isObject(value) && value.id === planId && hasRoundMetadata(value)
    && typeof value.projectId === "string" && /^prj_[0-9a-f]{16}$/.test(value.projectId)
    && typeof value.projectName === "string"
    && typeof value.canonicalRoot === "string" && isAbsolute(value.canonicalRoot)
    && typeof value.allowedRoot === "string" && isAbsolute(value.allowedRoot)
    && typeof value.title === "string" && typeof value.pinned === "boolean"
    && (value.status === "waiting" || value.status === "active" || value.status === "approved" || value.status === "settled")
    && (value.identitySource === "explicit" || value.identitySource === "frontmatter" || value.identitySource === "dedicated-path"
      || value.identitySource === "thread-binding" || value.identitySource === "path-fallback")
    && (value.relativePath === null || typeof value.relativePath === "string")
    && Array.isArray(value.threadBindings) && value.threadBindings.every((binding) => typeof binding === "string")
    && (value.latestThreadBinding === undefined || value.latestThreadBinding === null || typeof value.latestThreadBinding === "string")
    && (value.activeGateId === null || typeof value.activeGateId === "string")
    && isAgentMeta(value.agentMeta) && typeof value.updatedAt === "string";
}

function isFeedbackRecord(value: unknown, planId: string): value is PlanFeedbackRecord {
  return isObject(value)
    && typeof value.id === "string" && value.id.length > 0
    && value.planId === planId
    && typeof value.version === "number" && Number.isSafeInteger(value.version) && value.version > 0
    && typeof value.idempotencyKey === "string" && value.idempotencyKey.length > 0
    && typeof value.feedback === "string"
    && (value.delivery === "gate" || value.delivery === "t3_thread" || value.delivery === "inbox" || value.delivery === "stored")
    && typeof value.createdAt === "string";
}

function isRoundRecord(value: unknown, version: number): value is PlanRoundRecord {
  return isObject(value) && value.version === version && hasRoundMetadata(value)
    && typeof value.content === "string"
    && (value.appliedFeedbackRef === null || isOptionalString(value.appliedFeedbackRef))
    && (value.agentMeta === undefined || isAgentMeta(value.agentMeta));
}

function privateDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
}

function writeJson(path: string, record: PlanRecord | PlanRoundRecord | PlanFeedbackRecord[]): void {
  const tmp = join(dirname(path), `.${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(record), { encoding: "utf8", mode: 0o600, flag: "wx" });
    chmodSync(tmp, 0o600);
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function compareRecent(a: PlanRecord, b: PlanRecord): number {
  return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
}

function addBinding(bindings: string[], binding: string | null): string[] {
  return binding && !bindings.includes(binding) ? [...bindings, binding] : bindings;
}

export function createPlannerStore(options?: { dataDir?: string; resetActiveGates?: boolean }): PlannerStoreLike {
  const dataDir = options?.dataDir ? resolve(options.dataDir) : getPlannotatorDataDir();
  const plannerDir = join(dataDir, "planner");
  const plansDir = join(plannerDir, "plans");
  let mutationTail = Promise.resolve();
  let upsertPreparationTail = Promise.resolve();

  // Thread bindings can change which plan an upsert targets, so resolve its
  // identity in the same queue as all writes.
  function withMutationLock<T>(run: () => T): Promise<T> {
    const next = mutationTail.then(run);
    mutationTail = next.then(() => {}, () => {});
    return next;
  }

  function planPath(planId: string): string {
    return join(plansDir, planId, "plan.json");
  }

  function roundPath(planId: string, version: number): string {
    return join(plansDir, planId, "rounds", `v${version}.json`);
  }

  function feedbackPath(planId: string): string {
    return join(plansDir, planId, "feedback.json");
  }

  function readFeedbackRecords(planId: string): PlanFeedbackRecord[] {
    if (!isValidCanonicalPlanId(planId)) return [];
    const raw = readJson(feedbackPath(planId));
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || !raw.every((item) => isFeedbackRecord(item, planId))) {
      throw new InvalidPlannerRecord(`Invalid feedback history for ${planId}`);
    }
    return raw;
  }

  function readFeedbackRecordsForRounds(planId: string): PlanFeedbackRecord[] {
    try {
      return readFeedbackRecords(planId);
    } catch (error) {
      if (error instanceof InvalidPlannerRecord) return [];
      throw error;
    }
  }

  function releaseBindingFromOtherPlans(projectId: string, keepPlanId: string, binding: string | null): void {
    if (!binding) return;
    for (const other of listPlansOnDisk()) {
      if (other.projectId !== projectId || other.id === keepPlanId) continue;
      const hasInList = other.threadBindings.includes(binding);
      const isLatest = effectiveLatestThreadBinding(other) === binding;
      if (!hasInList && !isLatest) continue;
      const nextBindings = hasInList ? other.threadBindings.filter((b) => b !== binding) : other.threadBindings;
      const nextLatest = isLatest ? null : other.latestThreadBinding;
      writeJson(planPath(other.id), {
        ...other,
        threadBindings: nextBindings,
        ...(nextLatest !== undefined ? { latestThreadBinding: nextLatest } : {}),
      });
    }
  }

  function readPlan(planId: string): PlanRecord | null {
    if (!isValidCanonicalPlanId(planId)) return null;
    const plan = readJson(planPath(planId));
    if (plan === undefined) return null;
    if (!isPlanRecord(plan, planId)) throw new InvalidPlannerRecord(`Invalid plan record ${planId}`);
    return plan;
  }

  function readRound(planId: string, version: number): PlanRoundRecord {
    const round = readJson(roundPath(planId, version));
    if (round === undefined) throw new Error(`Plan ${planId} is missing round ${version}`);
    if (!isRoundRecord(round, version)) throw new InvalidPlannerRecord(`Invalid round ${version} for plan ${planId}`);
    return round;
  }

  function deriveRounds(rounds: PlanRoundRecord[], feedback: PlanFeedbackRecord[]): PlanRoundRecord[] {
    let maxRound = 0;
    let lastRoundVersion = 0;
    return rounds.map((round) => {
      const assigned = round.feedbackRound === undefined
        ? (round.version >= 2 && (Boolean(round.appliedFeedbackRef?.trim()) || feedback.some((entry) =>
          entry.version < round.version && entry.version >= Math.max(1, lastRoundVersion))) ? maxRound + 1 : null)
        : round.feedbackRound;
      if (assigned !== null) {
        maxRound = Math.max(maxRound, assigned);
        lastRoundVersion = round.version;
      }
      return { ...round, feedbackRound: assigned };
    });
  }

  function listPlansOnDisk(): PlanRecord[] {
    try {
      return readdirSync(plansDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => {
          try {
            return readPlan(entry.name);
          } catch (error) {
            if (error instanceof InvalidPlannerRecord) return null;
            throw error;
          }
        })
        .filter((plan): plan is PlanRecord => plan !== null);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  function patchPlan(planId: string, patch: (plan: PlanRecord) => Partial<PlanRecord>) {
    if (!isValidCanonicalPlanId(planId)) return Promise.resolve(null);
    return withMutationLock(() => {
      const plan = readPlan(planId);
      if (!plan) return null;
      const updated = { ...plan, ...patch(plan), updatedAt: nowIso() };
      writeJson(planPath(planId), updated);
      return updated;
    });
  }

  if (options?.resetActiveGates) {
    // The gate hub is process-local. After a restart, persisted pointers cannot
    // refer to a live waiter, even when the old server exited without cleanup.
    try {
      for (const plan of listPlansOnDisk()) {
        if (plan.activeGateId === null) continue;
        const status = plan.status === "waiting" ? "active" : plan.status;
        writeJson(planPath(plan.id), { ...plan, activeGateId: null, status });
      }
    } catch (error) {
      console.error("Asis planner could not reconcile stale gates", error);
    }
  }

  return {
    async upsertPlanRound(input) {
      if (input.filePath !== undefined) assertNotSecretFilePath(input.filePath, input.cwd);
      const thread = resolveSessionThread(input);
      // Start Git in parallel, then enqueue upserts in call order even if a
      // later thread lookup finishes preparing before an earlier bind.
      const preparation = Promise.allSettled([resolveProjectIdentity(input.cwd), upsertPreparationTail]);
      upsertPreparationTail = preparation.then(() => {});
      const [projectResult] = await preparation;
      if (projectResult.status === "rejected") throw projectResult.reason;
      const project = projectResult.value;
      const { projectId, projectName, canonicalRoot, allowedRoot, worktreePath } = project;
      if (input.filePath !== undefined) assertNotSecretFilePath(input.filePath, project.folder);
      const filePath = input.filePath;
      const relativePath = filePath ? resolveRelativePathInsideRoot(filePath, project.folder, allowedRoot) : null;
      const resolvedExternalPath = filePath && relativePath === null ? resolveExternalPlanPath(filePath, project.folder) : undefined;
      if (resolvedExternalPath && isSecretPlanPath(resolvedExternalPath)) throw new Error("Plan path names a secret file");
      const contentSha256 = computeSha256(input.markdown);

      return withMutationLock(() => {
        const { id, identitySource } = resolvePlanIdentity({
          projectId,
          markdown: input.markdown,
          explicitPlanId: input.explicitPlanId,
          relativePath,
          resolvedExternalPath,
          thread,
          findThreadPlanId: (bindings) => {
            const plans = listPlansOnDisk().filter((plan) => plan.projectId === projectId).sort(compareRecent);
            for (const binding of bindings) {
              const match = plans.find((plan) => effectiveLatestThreadBinding(plan) === binding) ??
                plans.find((plan) => plan.threadBindings.includes(binding));
              if (match) return match.id;
            }
          },
          contentSha256,
        });
        const existing = readPlan(id);
        if (existing && existing.projectId !== projectId) throw new Error("project_mismatch");
        const updatedAt = nowIso();
        const binding = thread ? formatThreadBinding(thread.threadId, thread.provider) : null;
        const threadBindings = addBinding(existing?.threadBindings ?? [], binding);
        const latestThreadBinding = binding ?? (existing ? effectiveLatestThreadBinding(existing) : null);
        const explicitVisualProvider = input.provider?.trim().toLowerCase() || undefined;
        const provider = explicitVisualProvider
          ?? (thread?.provider === "t3" && input.threadId === undefined ? resolveVisualProvider(process.env) : undefined)
          ?? thread?.provider;
        const agentMeta: PlannerAgentMeta = {
          worktreePath,
          ...(provider && { provider }),
          ...(thread && { threadId: thread.threadId }),
          ...(input.branch !== undefined && { branch: input.branch }),
        };
        const title = input.title?.trim();
        if (existing?.contentSha256 === contentSha256) {
          const round = readRound(id, existing.version);
          const plan: PlanRecord = {
            ...existing,
            allowedRoot,
            relativePath: relativePath ?? existing.relativePath,
            title: title || existing.title,
            threadBindings,
            latestThreadBinding,
            agentMeta,
            updatedAt,
          };
          releaseBindingFromOtherPlans(projectId, id, binding);
          writeJson(planPath(id), plan);
          return { plan, round, isNewVersion: false };
        }

        const version = (existing?.version ?? 0) + 1;
        const activeGateId = existing?.activeGateId ?? null;
        const plan: PlanRecord = {
          id,
          projectId,
          projectName,
          canonicalRoot,
          allowedRoot,
          title: title || existing?.title || extractPlanTitle(input.markdown),
          pinned: existing?.pinned ?? false,
          status: existing?.status === "waiting" && activeGateId !== null ? "waiting" : "active",
          version,
          contentSha256,
          identitySource,
          relativePath: relativePath ?? existing?.relativePath ?? null,
          threadBindings,
          latestThreadBinding,
          activeGateId,
          agentMeta,
          createdAt: existing?.createdAt ?? updatedAt,
          updatedAt,
        };
        const priorRounds = Array.from({ length: version - 1 }, (_, i) => readRound(id, i + 1));
        const feedback = readFeedbackRecordsForRounds(id);
        const round: PlanRoundRecord = {
          version,
          content: input.markdown,
          contentSha256,
          createdAt: updatedAt,
          agentMeta,
          ...(input.appliedFeedbackRef !== undefined && { appliedFeedbackRef: input.appliedFeedbackRef }),
        };

        round.feedbackRound = deriveRounds([...priorRounds, round], feedback).at(-1)!.feedbackRound;

        privateDir(plannerDir);
        privateDir(plansDir);
        privateDir(join(plansDir, id));
        privateDir(dirname(roundPath(id, version)));
        writeJson(roundPath(id, version), round);
        releaseBindingFromOtherPlans(projectId, id, binding);
        writeJson(planPath(id), plan);
        return { plan, round, isNewVersion: true };
      });
    },

    async listPlans(filter) {
      return listPlansOnDisk()
        .filter((plan) => (filter?.projectId === undefined || plan.projectId === filter.projectId)
          && (filter?.status === undefined || plan.status === filter.status))
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || compareRecent(a, b));
    },

    async listProjects() {
      const projects = new Map<string, PlannerProject>();
      for (const plan of listPlansOnDisk().sort(compareRecent)) {
        let project = projects.get(plan.projectId);
        if (!project) {
          project = {
            id: plan.projectId,
            name: plan.projectName,
            canonicalRoot: plan.canonicalRoot,
            updatedAt: plan.updatedAt,
            planCount: 0,
            waitingCount: 0,
          };
          projects.set(project.id, project);
        }
        project.planCount += 1;
        if (plan.status === "waiting") project.waitingCount += 1;
      }
      return [...projects.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name));
    },

    async getPlan(planId) {
      const plan = readPlan(planId);
      if (!plan) return null;
      const allRounds = deriveRounds(Array.from({ length: plan.version }, (_, index) => readRound(planId, index + 1)), readFeedbackRecordsForRounds(planId));
      const currentRound = allRounds[allRounds.length - 1]!;
      const rounds = allRounds.map(({ content: _content, ...metadata }) => metadata);
      const roundSnapshots: { version: number; plan: string; round: number | null }[] = [];
      let bytes = 0;
      for (const round of allRounds.slice(-12).reverse()) {
        const size = Buffer.byteLength(round.content, "utf8");
        if (roundSnapshots.length && bytes + size > 2 * 1024 * 1024) break;
        roundSnapshots.unshift({ version: round.version, plan: round.content, round: round.feedbackRound ?? null });
        bytes += size;
      }
      return { plan, currentRound, rounds, roundSnapshots };
    },

    async getRound(planId, version) {
      if (!Number.isSafeInteger(version) || version < 1) return null;
      const plan = readPlan(planId);
      return plan && version <= plan.version ? readRound(planId, version) : null;
    },

    deletePlan(planId) {
      if (!isValidCanonicalPlanId(planId)) return Promise.resolve(null);
      return withMutationLock(() => {
        const plan = readPlan(planId);
        if (!plan) return null;
        rmSync(join(plansDir, planId), { recursive: true, force: true });
        return plan;
      });
    },

    updatePlan(planId, patch) {
      if (!isValidCanonicalPlanId(planId)) return Promise.resolve(null);
      return withMutationLock(() => {
        const plan = readPlan(planId);
        if (!plan) return null;
        const binding = normalizeThreadId(patch.bindThread);
        if (patch.bindThread !== undefined && binding === null) throw new Error("Invalid thread binding");
        const updated: PlanRecord = {
          ...plan,
          title: patch.title?.trim() || plan.title,
          pinned: patch.pinned ?? plan.pinned,
          status: patch.status ?? plan.status,
          threadBindings: addBinding(plan.threadBindings, binding),
          latestThreadBinding: binding ?? effectiveLatestThreadBinding(plan),
          updatedAt: nowIso(),
        };
        releaseBindingFromOtherPlans(plan.projectId, plan.id, binding);
        writeJson(planPath(planId), updated);
        return updated;
      });
    },

    setActiveGate(planId, gateId, nextStatus) {
      return patchPlan(planId, (plan) => ({ activeGateId: gateId, status: nextStatus ?? plan.status }));
    },

    async applyDecision({ planId, expectedVersion, approved, gateId }) {
      if (!isValidCanonicalPlanId(planId)) return { ok: false, reason: "not_found" };
      return withMutationLock<Awaited<ReturnType<PlannerStoreLike["applyDecision"]>>>(() => {
        const plan = readPlan(planId);
        if (!plan) return { ok: false, reason: "not_found" };
        const currentRound = readRound(planId, plan.version);
        if (plan.activeGateId !== gateId) {
          return { ok: false, reason: "gate_superseded", currentVersion: plan.version, plan, currentRound };
        }
        if (expectedVersion !== plan.version) {
          return { ok: false, reason: "version_conflict", currentVersion: plan.version, plan, currentRound };
        }

        const updated: PlanRecord = {
          ...plan,
          status: approved ? "approved" : "active",
          activeGateId: null,
          updatedAt: nowIso(),
        };
        writeJson(planPath(planId), updated);
        return { ok: true, plan: updated };
      });
    },

    async readPlanDoc(planId, requestedPath) {
      const plan = readPlan(planId);
      if (!plan) return { ok: false, status: 404, error: "Plan not found" };
      return readGuardedPlanDoc(plan.allowedRoot, requestedPath);
    },

    async listPlanFeedback(planId) {
      return readFeedbackRecords(planId);
    },

    async recordPlanFeedback(planId, record, options) {
      if (!isValidCanonicalPlanId(planId)) throw new Error("Invalid plan id");
      return withMutationLock(() => {
        const existing = readFeedbackRecords(planId);
        const index = existing.findIndex((entry) => entry.idempotencyKey === record.idempotencyKey);
        if (index !== -1) {
          const previous = existing[index]!;
          if (!options?.finalize || previous.delivery !== "stored") return { record: previous, replayed: true };
          existing[index] = record;
        } else {
          existing.push(record);
        }
        privateDir(plannerDir);
        privateDir(plansDir);
        privateDir(join(plansDir, planId));
        writeJson(feedbackPath(planId), existing);
        return { record, replayed: false };
      });
    },
  };
}
