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
import type {
  ConceptNoteAuthor,
  ConceptNoteMark,
  ConceptNoteRecord,
  ConceptNoteRun,
  PlanFeedbackRecord,
  PlannerAgentMeta,
  PlannerProject,
  PlannerRoundSnapshot,
  PlannerStoreLike,
  PlanRecord,
  PlanRoundRecord,
  PublishPlanRoundResult,
  RepositoryConceptNotes,
  SaveRepositoryConceptNotesResult,
  UpsertPlanRoundInput,
} from "./types.ts";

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

function writeJson(
  path: string,
  record: PlanRecord | PlanRoundRecord | PlanFeedbackRecord[] | RepositoryConceptNotes,
): void {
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

function isConceptNoteAuthor(value: unknown): value is ConceptNoteAuthor {
  return value === "human" || value === "ai" || value === "paste";
}

function isConceptNoteMark(value: unknown): value is ConceptNoteMark {
  return value === "yellow" || value === "blue" || value === "green" || value === "rose";
}

function isConceptNoteRun(value: unknown): value is ConceptNoteRun {
  return isObject(value)
    && typeof value.text === "string"
    && isConceptNoteAuthor(value.by)
    && (value.mark === undefined || isConceptNoteMark(value.mark));
}

function isConceptNoteRecord(value: unknown): value is ConceptNoteRecord {
  return isObject(value)
    && typeof value.id === "string" && value.id.trim().length > 0
    && typeof value.title === "string"
    && Array.isArray(value.runs) && value.runs.every(isConceptNoteRun)
    && typeof value.updatedAt === "string";
}

function isRepositoryConceptNotes(value: unknown, projectId: string): value is RepositoryConceptNotes {
  return isObject(value)
    && value.projectId === projectId
    && typeof value.revision === "number" && Number.isSafeInteger(value.revision) && value.revision >= 0
    && Array.isArray(value.notes) && value.notes.every(isConceptNoteRecord)
    && typeof value.updatedAt === "string";
}

export function createPlannerStore(options?: { dataDir?: string; resetActiveGates?: boolean }): PlannerStoreLike {
  const dataDir = options?.dataDir ? resolve(options.dataDir) : getPlannotatorDataDir();
  const plannerDir = join(dataDir, "planner");
  const plansDir = join(plannerDir, "plans");
  const conceptNotesDir = join(plannerDir, "concept-notes");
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
        ? (round.version >= 2 && (Boolean(round.appliedFeedbackRef?.trim()) || (round.appliedFeedbackRef !== null && feedback.some((entry) =>
          entry.version < round.version && entry.version >= Math.max(1, lastRoundVersion)))) ? maxRound + 1 : null)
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

  async function prepareRoundInput(input: UpsertPlanRoundInput) {
    if (input.filePath !== undefined) assertNotSecretFilePath(input.filePath, input.cwd);
    const thread = resolveSessionThread(input);
    // Start Git in parallel, then enqueue upserts in call order even if a
    // later thread lookup finishes preparing before an earlier bind.
    const preparation = Promise.allSettled([resolveProjectIdentity(input.cwd), upsertPreparationTail]);
    upsertPreparationTail = preparation.then(() => {});
    const [projectResult] = await preparation;
    if (projectResult.status === "rejected") throw projectResult.reason;
    const project = projectResult.value;
    if (input.filePath !== undefined) assertNotSecretFilePath(input.filePath, project.folder);
    const filePath = input.filePath;
    const relativePath = filePath ? resolveRelativePathInsideRoot(filePath, project.folder, project.allowedRoot) : null;
    const resolvedExternalPath = filePath && relativePath === null ? resolveExternalPlanPath(filePath, project.folder) : undefined;
    if (resolvedExternalPath && isSecretPlanPath(resolvedExternalPath)) throw new Error("Plan path names a secret file");
    const contentSha256 = computeSha256(input.markdown);
    return { project, thread, relativePath, resolvedExternalPath, contentSha256 };
  }

  function resolvePlanRecordIdentity(
    projectId: string,
    input: UpsertPlanRoundInput,
    prepared: Awaited<ReturnType<typeof prepareRoundInput>>,
  ) {
    return resolvePlanIdentity({
      projectId,
      markdown: input.markdown,
      explicitPlanId: input.explicitPlanId,
      relativePath: prepared.relativePath,
      resolvedExternalPath: prepared.resolvedExternalPath,
      thread: prepared.thread,
      findThreadPlanId: (bindings) => {
        const plans = listPlansOnDisk().filter((plan) => plan.projectId === projectId).sort(compareRecent);
        for (const binding of bindings) {
          const match = plans.find((plan) => effectiveLatestThreadBinding(plan) === binding) ??
            plans.find((plan) => plan.threadBindings.includes(binding));
          if (match) return match.id;
        }
      },
      contentSha256: prepared.contentSha256,
    });
  }

  function buildAgentMeta(
    input: UpsertPlanRoundInput,
    thread: ReturnType<typeof resolveSessionThread>,
    worktreePath: string,
  ): PlannerAgentMeta {
    const explicitVisualProvider = input.provider?.trim().toLowerCase() || undefined;
    const provider = explicitVisualProvider
      ?? (thread?.provider === "t3" && input.threadId === undefined ? resolveVisualProvider(process.env) : undefined)
      ?? thread?.provider;
    return {
      worktreePath,
      ...(provider && { provider }),
      ...(thread && { threadId: thread.threadId }),
      ...(input.branch !== undefined && { branch: input.branch }),
    };
  }

  return {
    async upsertPlanRound(input) {
      const prepared = await prepareRoundInput(input);
      const { project, thread, relativePath, contentSha256 } = prepared;
      const { projectId, projectName, canonicalRoot, allowedRoot, worktreePath } = project;

      return withMutationLock(() => {
        const { id, identitySource } = resolvePlanRecordIdentity(projectId, input, prepared);
        const existing = readPlan(id);
        if (existing && existing.projectId !== projectId) throw new Error("project_mismatch");
        const updatedAt = nowIso();
        const binding = thread ? formatThreadBinding(thread.threadId, thread.provider) : null;
        const threadBindings = addBinding(existing?.threadBindings ?? [], binding);
        const latestThreadBinding = binding ?? (existing ? effectiveLatestThreadBinding(existing) : null);
        const agentMeta = buildAgentMeta(input, thread, worktreePath);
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
        const appliedFeedbackRef = typeof input.appliedFeedbackRef === "string"
          ? (input.appliedFeedbackRef.trim() || null)
          : input.appliedFeedbackRef;
        const round: PlanRoundRecord = {
          version,
          content: input.markdown,
          contentSha256,
          createdAt: updatedAt,
          agentMeta,
          ...(appliedFeedbackRef !== undefined && { appliedFeedbackRef }),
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

    async publishPlanRound(input, publishOptions): Promise<PublishPlanRoundResult> {
      const baseVersion = input.baseVersion;
      if (baseVersion !== undefined && (!Number.isSafeInteger(baseVersion) || baseVersion < 1)) {
        return { ok: false, status: 400, error: "invalid_base_version" };
      }
      let requestedFeedbackRef: string | null | undefined;
      if (typeof input.appliedFeedbackRef === "string") {
        const trimmed = input.appliedFeedbackRef.trim();
        if (!trimmed) return { ok: false, status: 400, error: "invalid_feedback_ref" };
        requestedFeedbackRef = trimmed;
      } else {
        requestedFeedbackRef = input.appliedFeedbackRef;
      }

      const prepared = await prepareRoundInput(input);
      const { project, thread, relativePath, contentSha256 } = prepared;
      const { projectId, projectName, canonicalRoot, allowedRoot, worktreePath } = project;

      return withMutationLock<PublishPlanRoundResult>(() => {
        const { id, identitySource } = resolvePlanRecordIdentity(projectId, input, prepared);
        const existing = readPlan(id);
        if (existing && existing.projectId !== projectId) throw new Error("project_mismatch");
        const updatedAt = nowIso();
        const publisherAgentMeta = buildAgentMeta(input, thread, worktreePath);

        if (!existing) {
          if (baseVersion !== undefined) {
            return { ok: false, status: 409, error: "version_conflict", expectedVersion: baseVersion, currentVersion: 0 };
          }
          if (typeof requestedFeedbackRef === "string") {
            return { ok: false, status: 404, error: "feedback_not_found", appliedFeedbackRef: requestedFeedbackRef, planId: id };
          }
          const binding = thread ? formatThreadBinding(thread.threadId, thread.provider) : null;
          const threadBindings = addBinding([], binding);
          const plan: PlanRecord = {
            id,
            projectId,
            projectName,
            canonicalRoot,
            allowedRoot,
            title: input.title?.trim() || extractPlanTitle(input.markdown),
            pinned: false,
            status: "active",
            version: 1,
            contentSha256,
            identitySource,
            relativePath,
            threadBindings,
            latestThreadBinding: binding,
            activeGateId: null,
            agentMeta: publisherAgentMeta,
            createdAt: updatedAt,
            updatedAt,
          };
          const round: PlanRoundRecord = {
            version: 1,
            content: input.markdown,
            contentSha256,
            createdAt: updatedAt,
            agentMeta: publisherAgentMeta,
            ...(requestedFeedbackRef === null ? { appliedFeedbackRef: null } : {}),
            feedbackRound: null,
          };
          privateDir(plannerDir);
          privateDir(plansDir);
          privateDir(join(plansDir, id));
          privateDir(dirname(roundPath(id, 1)));
          writeJson(roundPath(id, 1), round);
          releaseBindingFromOtherPlans(projectId, id, binding);
          writeJson(planPath(id), plan);
          return { ok: true, plan, round, isNewVersion: true, replayed: false };
        }

        const rawRounds = Array.from({ length: existing.version }, (_, i) => readRound(id, i + 1));
        const feedback = typeof requestedFeedbackRef === "string"
          ? readFeedbackRecords(id)
          : readFeedbackRecordsForRounds(id);
        const derivedRounds = deriveRounds(rawRounds, feedback);
        const currentDerivedRound = derivedRounds[derivedRounds.length - 1]!;

        if (typeof requestedFeedbackRef === "string") {
          const priorMatch = derivedRounds.find((round) => round.appliedFeedbackRef === requestedFeedbackRef);
          if (priorMatch) {
            if (priorMatch.contentSha256 === contentSha256 && (baseVersion === undefined || baseVersion === priorMatch.version - 1)) {
              return { ok: true, plan: existing, round: priorMatch, isNewVersion: false, replayed: true };
            }
            return {
              ok: false,
              status: 409,
              error: "feedback_already_applied",
              appliedVersion: priorMatch.version,
              currentVersion: existing.version,
              plan: existing,
              currentRound: currentDerivedRound,
            };
          }
          const feedbackEntry = feedback.find((entry) => entry.id === requestedFeedbackRef);
          if (!feedbackEntry) {
            return { ok: false, status: 404, error: "feedback_not_found", appliedFeedbackRef: requestedFeedbackRef, planId: id };
          }
          if (baseVersion !== undefined && baseVersion !== feedbackEntry.version) {
            return {
              ok: false,
              status: 409,
              error: "feedback_version_mismatch",
              feedbackVersion: feedbackEntry.version,
              expectedVersion: baseVersion,
              currentVersion: existing.version,
              plan: existing,
              currentRound: currentDerivedRound,
            };
          }
          if (feedbackEntry.version !== existing.version) {
            return {
              ok: false,
              status: 409,
              error: "stale_feedback",
              feedbackVersion: feedbackEntry.version,
              currentVersion: existing.version,
              plan: existing,
              currentRound: currentDerivedRound,
            };
          }
          if (baseVersion !== undefined && baseVersion !== existing.version) {
            return {
              ok: false,
              status: 409,
              error: "version_conflict",
              expectedVersion: baseVersion,
              currentVersion: existing.version,
              plan: existing,
              currentRound: currentDerivedRound,
            };
          }
          if (contentSha256 === existing.contentSha256) {
            return {
              ok: false,
              status: 409,
              error: "unchanged_revision",
              currentVersion: existing.version,
              plan: existing,
              currentRound: currentDerivedRound,
            };
          }
        } else {
          if (baseVersion !== undefined && baseVersion < existing.version) {
            const target = derivedRounds[baseVersion];
            if (
              target &&
              target.version === baseVersion + 1 &&
              target.contentSha256 === contentSha256 &&
              (target.appliedFeedbackRef ?? null) === (requestedFeedbackRef ?? null)
            ) {
              return { ok: true, plan: existing, round: target, isNewVersion: false, replayed: true };
            }
          }
          if (contentSha256 === existing.contentSha256) {
            if (requestedFeedbackRef === null && typeof currentDerivedRound.appliedFeedbackRef === "string") {
              return {
                ok: false,
                status: 409,
                error: "feedback_ref_mismatch",
                currentVersion: existing.version,
                plan: existing,
                currentRound: currentDerivedRound,
              };
            }
            if (baseVersion !== undefined && baseVersion !== existing.version) {
              return {
                ok: false,
                status: 409,
                error: "version_conflict",
                expectedVersion: baseVersion,
                currentVersion: existing.version,
                plan: existing,
                currentRound: currentDerivedRound,
              };
            }
            return { ok: true, plan: existing, round: currentDerivedRound, isNewVersion: false, replayed: true };
          }
          if (baseVersion !== undefined && baseVersion !== existing.version) {
            return {
              ok: false,
              status: 409,
              error: "version_conflict",
              expectedVersion: baseVersion,
              currentVersion: existing.version,
              plan: existing,
              currentRound: currentDerivedRound,
            };
          }
        }

        if (existing.activeGateId !== null && (publishOptions?.isGateOpen ? publishOptions.isGateOpen(existing.activeGateId) : true)) {
          return {
            ok: false,
            status: 409,
            error: "active_gate_open",
            gateId: existing.activeGateId,
            currentVersion: existing.version,
            plan: existing,
            currentRound: currentDerivedRound,
          };
        }

        const version = existing.version + 1;
        // Preserve the existing plan's origin path, identity source, agent metadata, and thread ownership.
        const plan: PlanRecord = {
          ...existing,
          title: input.title?.trim() || existing.title,
          status: "active",
          version,
          contentSha256,
          activeGateId: null,
          updatedAt,
        };
        const hasPublisherIdentity = Boolean(publisherAgentMeta.provider || publisherAgentMeta.threadId || publisherAgentMeta.branch);
        const round: PlanRoundRecord = {
          version,
          content: input.markdown,
          contentSha256,
          createdAt: updatedAt,
          agentMeta: hasPublisherIdentity ? publisherAgentMeta : existing.agentMeta,
          ...(requestedFeedbackRef !== undefined && { appliedFeedbackRef: requestedFeedbackRef }),
        };
        round.feedbackRound = deriveRounds([...rawRounds, round], feedback).at(-1)!.feedbackRound;

        privateDir(plannerDir);
        privateDir(plansDir);
        privateDir(join(plansDir, id));
        privateDir(dirname(roundPath(id, version)));
        writeJson(roundPath(id, version), round);
        writeJson(planPath(id), plan);
        return { ok: true, plan, round, isNewVersion: true, replayed: false };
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
      const roundSnapshots: PlannerRoundSnapshot[] = [];
      let bytes = 0;
      for (const round of allRounds.slice(-12).reverse()) {
        const size = Buffer.byteLength(round.content, "utf8");
        if (roundSnapshots.length && bytes + size > 2 * 1024 * 1024) break;
        roundSnapshots.unshift({
          version: round.version,
          plan: round.content,
          round: round.feedbackRound ?? null,
          ...(round.appliedFeedbackRef !== undefined ? { appliedFeedbackRef: round.appliedFeedbackRef } : {}),
        });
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
        if (gateId === null && plan.status === "settled") {
          return { ok: false, reason: "plan_settled", currentVersion: plan.version, plan, currentRound };
        }
        if (gateId === null && approved && plan.status === "approved") {
          return { ok: true, plan };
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

    async getRepositoryConceptNotes(planId) {
      if (!isValidCanonicalPlanId(planId)) return null;
      const plan = readPlan(planId);
      if (!plan) return null;
      const path = join(conceptNotesDir, `${plan.projectId}.json`);
      const stored = readJson(path);
      if (stored === undefined) {
        return { projectId: plan.projectId, revision: 0, notes: [], updatedAt: "" };
      }
      if (!isRepositoryConceptNotes(stored, plan.projectId)) {
        throw new InvalidPlannerRecord("Invalid repository concept notes");
      }
      return stored;
    },

    saveRepositoryConceptNotes(planId, notes, expectedRevision) {
      if (!isValidCanonicalPlanId(planId)) return Promise.resolve({ ok: false, reason: "not_found" });
      return withMutationLock<SaveRepositoryConceptNotesResult>(() => {
        const plan = readPlan(planId);
        if (!plan) return { ok: false, reason: "not_found" };
        const path = join(conceptNotesDir, `${plan.projectId}.json`);
        const stored = readJson(path);
        const current: RepositoryConceptNotes = stored === undefined
          ? { projectId: plan.projectId, revision: 0, notes: [], updatedAt: "" }
          : isRepositoryConceptNotes(stored, plan.projectId)
            ? stored
            : (() => { throw new InvalidPlannerRecord("Invalid repository concept notes"); })();

        if (expectedRevision !== undefined && expectedRevision !== current.revision) {
          return { ok: false, reason: "conflict", current };
        }

        const updatedAt = nowIso();
        const sanitized: ConceptNoteRecord[] = [];
        for (const note of notes) {
          if (!note.title.trim() && !note.runs.some((run) => run.text.trim().length > 0)) continue;
          sanitized.push({
            id: note.id.trim(),
            title: note.title,
            runs: note.runs.map((run) => ({
              text: run.text,
              by: run.by,
              ...(run.mark ? { mark: run.mark } : {}),
            })),
            updatedAt: note.updatedAt || updatedAt,
          });
        }

        const nextRecord: RepositoryConceptNotes = {
          projectId: plan.projectId,
          revision: current.revision + 1,
          notes: sanitized,
          updatedAt,
        };
        privateDir(plannerDir);
        privateDir(conceptNotesDir);
        writeJson(path, nextRecord);
        return { ok: true, record: nextRecord };
      });
    },
  };
}
