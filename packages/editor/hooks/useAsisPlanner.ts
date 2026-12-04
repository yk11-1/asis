import type { RoundSnapshot } from '@plannotator/ui/utils/roundHighlightEngine';
import type { RoundFeedbackAnnotationInput } from '@plannotator/ui/utils/roundFeedbackContext';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PLANNER_MUTATION_EVENTS, subscribePlannerEvents } from './plannerSharedEvents';

export type PlannerPlanStatus = 'waiting' | 'active' | 'approved' | 'settled';

export type PlannerPlanIdentitySource =
  | 'explicit'
  | 'frontmatter'
  | 'dedicated-path'
  | 'thread-binding'
  | 'path-fallback';

export interface PlannerAgentMetaDto {
  provider?: string;
  threadId?: string;
  branch?: string;
  worktreePath?: string;
}

export interface PlannerProjectDto {
  id: string;
  name: string;
  canonicalRoot: string;
  updatedAt: string;
  planCount: number;
  waitingCount: number;
}

export interface PlannerPlanDto {
  id: string;
  projectId: string;
  projectName: string;
  canonicalRoot: string;
  allowedRoot: string;
  title: string;
  pinned: boolean;
  status: PlannerPlanStatus;
  version: number;
  contentSha256: string;
  identitySource: PlannerPlanIdentitySource;
  relativePath: string | null;
  threadBindings: string[];
  latestThreadBinding?: string | null;
  activeGateId: string | null;
  agentMeta: PlannerAgentMetaDto | null;
  createdAt: string;
  updatedAt: string;
}

export interface PlannerRoundDto {
  version: number;
  content: string;
  contentSha256: string;
  createdAt: string;
  appliedFeedbackRef?: string | null;
  feedbackRound?: number | null;
  agentMeta?: PlannerAgentMetaDto | null;
}

export type PlannerRoundSummaryDto = Omit<PlannerRoundDto, 'content'>;

export type PlanFeedbackTarget =
  | { kind: 'gate'; gateId: string; version: number }
  | { kind: 't3_thread'; threadId: string; label: string; reachable: boolean }
  | { kind: 'inbox'; inboxThreadId: string; label: string; session: string | null; host: string | null; wakes: boolean }
  | { kind: 'stored' };

export interface PlannerFeedbackDto {
  id: string;
  version: number;
  feedback: string;
  annotations?: RoundFeedbackAnnotationInput[];
  createdAt: string;
  delivery: string;
}

export interface PlannerPlanDetailDto {
  roundSnapshots: RoundSnapshot[];
  feedbackHistory: PlannerFeedbackDto[];
  feedbackTarget?: PlanFeedbackTarget;
  plan: PlannerPlanDto;
  currentRound: PlannerRoundDto;
  previousRound: PlannerRoundDto | null;
  rounds: PlannerRoundSummaryDto[];
}

export interface PlanBranchItem {
  id: string;
  name: string;
  isActive: boolean;
  isDefault: boolean;
  planId: string;
  worktreePath?: string;
  provider?: string;
}

export interface PlannerConflict409 {
  expectedVersion: number;
  currentVersion: number;
  plan: PlannerPlanDto;
  currentRound: PlannerRoundDto;
}

export interface PlannerIncomingUpdate {
  viewingVersion: number;
  latestVersion: number;
  plan: PlannerPlanDto;
}

export interface PlannerGateNotification {
  id: string;
  gateId: string;
  planId: string;
  projectName: string;
  planTitle: string;
  version: number;
  provider?: string;
  createdAt: string;
}

interface PlannerGatePayloadDto {
  gateId?: string;
  planId?: string;
  version?: number;
  status?: string;
  createdAt?: string;
  resolvedAt?: string;
  agentMeta?: PlannerAgentMetaDto | null;
}

interface PlannerSseMutationPayload {
  planId?: string;
  type?: string;
  plan?: PlannerPlanDto;
  gate?: PlannerGatePayloadDto;
  isNewVersion?: boolean;
  timestamp?: string;
}

export interface PlannerDecisionInput {
  approved: boolean;
  feedback?: string;
  annotations?: unknown[];
}

export type PlannerDecisionResult =
  | {
      ok: true;
      plan: PlannerPlanDto;
      delivery?: 'gate' | 't3_thread' | 'inbox' | 'stored';
      deliveryNote?: string;
    }
  | { ok: false; conflict409?: boolean; error: string };

export type PlannerFeedbackResult =
  | { ok: true; plan: PlannerPlanDto; delivery: 'gate' | 't3_thread' | 'inbox' | 'stored'; deliveryNote?: string; wakes?: boolean; feedbackTarget?: PlanFeedbackTarget }
  | { ok: false; conflict409?: boolean; error: string };

export interface PlannerPlanPatch {
  title?: string;
  pinned?: boolean;
  status?: PlannerPlanStatus;
}

export interface UseAsisPlannerOptions {
  enabled: boolean;
}

export interface UseAsisPlannerResult {
  isUnifiedMode: boolean;
  isConnectedSse: boolean;
  isLoading: boolean;
  error: string | null;
  projects: PlannerProjectDto[];
  plans: PlannerPlanDto[];
  selectedPlanId: string | null;
  missingPlanId: string | null;
  selectedPlanDetail: PlannerPlanDetailDto | null;
  conflict409: PlannerConflict409 | null;
  incomingUpdate: PlannerIncomingUpdate | null;
  incomingNotifications: PlannerGateNotification[];
  orphanedNotice: number;
  selectPlan: (planId: string) => Promise<void>;
  refresh: () => Promise<void>;
  updatePlan: (planId: string, patch: PlannerPlanPatch) => Promise<PlannerPlanDto | null>;
  deletePlan: (planId: string) => Promise<boolean>;
  submitFeedback: (input: { feedback?: string; annotations?: unknown[]; idempotencyKey: string }) => Promise<PlannerFeedbackResult>;
  submitDecision: (input: PlannerDecisionInput) => Promise<PlannerDecisionResult>;
  adoptLatestAfterConflict: (options?: { shouldApply?: () => boolean }) => Promise<boolean>;
  dismissNotification: (id: string) => void;
  openNotificationPlan: (notificationId: string) => Promise<void>;
}

const DEFAULT_BRANCH_NAMES = new Set(['main', 'master']);
const PROJECTS_REFRESH_COALESCE_MS = 50;
const PLAN_DELETED = Symbol('plan deleted');

export function detectUnifiedPlannerMode(loc?: Pick<Location, 'pathname' | 'search'> & Partial<Pick<Location, 'hostname'>>): boolean {
  const target = loc ?? (typeof window !== 'undefined' ? window.location : undefined);
  if (!target) return false;
  if (target.hostname?.toLowerCase() === 'asis.localhost' ||
      target.pathname === '/planner' || target.pathname.startsWith('/planner/')) {
    return true;
  }
  return new URLSearchParams(target.search).has('plan') ||
    (loc === undefined && typeof document !== 'undefined' &&
      document.querySelector('meta[name="asis-planner"][content="unified"]') !== null);
}

function isDefaultBranchName(branch: string): boolean {
  return DEFAULT_BRANCH_NAMES.has(branch);
}

export function derivePlanBranches(
  plan: PlannerPlanDto | null | undefined,
  allPlans?: PlannerPlanDto[],
): PlanBranchItem[] {
  const activeBranch = plan?.agentMeta?.branch?.trim();
  if (!plan || !activeBranch) return [];

  const byName = new Map<string, PlanBranchItem>();
  byName.set(activeBranch, {
    id: `${plan.projectId}:${activeBranch}`,
    name: activeBranch,
    isActive: true,
    isDefault: isDefaultBranchName(activeBranch),
    planId: plan.id,
    ...(plan.agentMeta?.worktreePath ? { worktreePath: plan.agentMeta.worktreePath } : {}),
    ...(plan.agentMeta?.provider ? { provider: plan.agentMeta.provider } : {}),
  });

  if (allPlans) {
    for (const candidate of allPlans) {
      if (candidate.projectId !== plan.projectId || candidate.id === plan.id) continue;
      const siblingBranch = candidate.agentMeta?.branch?.trim();
      if (!siblingBranch || byName.has(siblingBranch)) continue;
      byName.set(siblingBranch, {
        id: `${candidate.projectId}:${siblingBranch}`,
        name: siblingBranch,
        isActive: false,
        isDefault: isDefaultBranchName(siblingBranch),
        planId: candidate.id,
        ...(candidate.agentMeta?.worktreePath ? { worktreePath: candidate.agentMeta.worktreePath } : {}),
        ...(candidate.agentMeta?.provider ? { provider: candidate.agentMeta.provider } : {}),
      });
    }
  }

  return Array.from(byName.values());
}

function sortPlans(plans: readonly PlannerPlanDto[]): PlannerPlanDto[] {
  return [...plans].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const updatedCmp = b.updatedAt.localeCompare(a.updatedAt);
    if (updatedCmp !== 0) return updatedCmp;
    return a.id.localeCompare(b.id);
  });
}

function pickDefaultPlanId(plans: readonly PlannerPlanDto[]): string | null {
  const withActiveGate = plans.find((item) => item.activeGateId !== null);
  if (withActiveGate) return withActiveGate.id;
  const waitingPlan = plans.find((item) => item.status === 'waiting');
  if (waitingPlan) return waitingPlan.id;
  return plans[0]?.id ?? null;
}

function upsertPlanInList(plans: readonly PlannerPlanDto[], incoming: PlannerPlanDto): PlannerPlanDto[] {
  const idx = plans.findIndex((item) => item.id === incoming.id);
  if (idx === -1) return sortPlans([...plans, incoming]);
  const existing = plans[idx]!;
  if (incoming.version < existing.version || incoming.updatedAt < existing.updatedAt) return plans as PlannerPlanDto[];
  const next = [...plans];
  next[idx] = incoming;
  return sortPlans(next);
}

function upsertNotification(
  prev: readonly PlannerGateNotification[],
  incoming: PlannerGateNotification,
): PlannerGateNotification[] {
  const matchIdx = prev.findIndex(
    (item) => item.gateId === incoming.gateId || item.planId === incoming.planId,
  );
  if (matchIdx === -1) {
    return [...prev, incoming];
  }
  const hasExtraDuplicate = prev.some(
    (item, idx) =>
      idx !== matchIdx && (item.gateId === incoming.gateId || item.planId === incoming.planId),
  );
  const existing = prev[matchIdx]!;
  if (
    !hasExtraDuplicate &&
    existing.id === incoming.id &&
    existing.gateId === incoming.gateId &&
    existing.planId === incoming.planId &&
    existing.projectName === incoming.projectName &&
    existing.planTitle === incoming.planTitle &&
    existing.version === incoming.version &&
    existing.provider === incoming.provider &&
    existing.createdAt === incoming.createdAt
  ) {
    return prev as PlannerGateNotification[];
  }
  const next: PlannerGateNotification[] = [];
  for (let i = 0; i < prev.length; i++) {
    const item = prev[i]!;
    if (i === matchIdx) {
      next.push(incoming);
    } else if (item.gateId !== incoming.gateId && item.planId !== incoming.planId) {
      next.push(item);
    }
  }
  return next;
}

function removeNotificationsByPredicate(
  prev: readonly PlannerGateNotification[],
  shouldRemove: (item: PlannerGateNotification) => boolean,
): PlannerGateNotification[] {
  let changed = false;
  const next: PlannerGateNotification[] = [];
  for (const item of prev) {
    if (shouldRemove(item)) {
      changed = true;
    } else {
      next.push(item);
    }
  }
  return changed ? next : (prev as PlannerGateNotification[]);
}

function readPlanIdFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  const raw = new URLSearchParams(window.location.search).get('plan')?.trim();
  return raw ? raw : null;
}

function syncPlanIdToLocation(planId: string | null): void {
  if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') return;
  try {
    const url = new URL(window.location.href);
    const legacyPath = url.pathname === '/planner' || url.pathname.startsWith('/planner/');
    if (!legacyPath && url.searchParams.get('plan') === planId) return;
    if (legacyPath) url.pathname = '/';
    if (planId === null) url.searchParams.delete('plan');
    else url.searchParams.set('plan', planId);
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(window.history.state, '', nextUrl);
  } catch {
    // Ignore history errors in restricted browser contexts.
  }
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  return error instanceof Error && error.name === 'AbortError';
}

function roundToSummary(round: PlannerRoundDto): PlannerRoundSummaryDto {
  const { content: _content, ...summary } = round;
  return summary;
}

async function readJsonSafe<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

const DETAIL_CACHE_MAX_ENTRIES = 24;
const PREVIOUS_ROUND_CACHE_MAX_ENTRIES = 24;
const T3_CLIENT_REACHABILITY_TTL_MS = 30_000;

interface CachedPlanDetailEntry {
  detail: PlannerPlanDetailDto;
  cachedAt: number;
}

function setBoundedCacheEntry<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function useAsisPlanner({ enabled }: UseAsisPlannerOptions): UseAsisPlannerResult {
  const isUnifiedMode = enabled;
  const [isConnectedSse, setIsConnectedSse] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projects, setProjects] = useState<PlannerProjectDto[]>([]);
  const [plans, setPlans] = useState<PlannerPlanDto[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [selectedPlanDetail, setSelectedPlanDetail] = useState<PlannerPlanDetailDto | null>(null);
  const [conflict409, setConflict409] = useState<PlannerConflict409 | null>(null);
  const [incomingUpdate, setIncomingUpdate] = useState<PlannerIncomingUpdate | null>(null);
  const [incomingNotifications, setIncomingNotifications] = useState<PlannerGateNotification[]>([]);
  const [orphanedNotice, setOrphanedNotice] = useState(0);

  const mountedRef = useRef(true);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const selectedPlanIdRef = useRef<string | null>(null);
  const plansRef = useRef<PlannerPlanDto[]>([]);
  const selectedPlanDetailRef = useRef<PlannerPlanDetailDto | null>(null);
  const detailCacheRef = useRef(new Map<string, CachedPlanDetailEntry>());
  const detailRevisionRef = useRef(new Map<string, number>());
  const previousRoundsRef = useRef(new Map<string, PlannerRoundDto>());
  const conflict409Ref = useRef<PlannerConflict409 | null>(null);
  const incomingUpdateRef = useRef<PlannerIncomingUpdate | null>(null);
  const notificationsRef = useRef<PlannerGateNotification[]>([]);
  const knownActiveGateByPlanRef = useRef<Map<string, string | null>>(new Map());
  const previousTitleRef = useRef<string | null>(null);

  const workspaceSeqRef = useRef(0);
  const sseSequenceRef = useRef(0);
  const planChangesRef = useRef(new Map<string, { sequence: number; plan: PlannerPlanDto | null }>());
  const workspaceAbortRef = useRef<AbortController | null>(null);
  const initialLoadDoneRef = useRef(false);
  const detailSeqRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);
  const trackedControllersRef = useRef(new Map<AbortController, string | undefined>());
  const projectsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const projectsInFlightRef = useRef<Promise<void> | null>(null);
  const projectsDirtyRef = useRef(false);

  const setPlansSync = useCallback((update: (prev: PlannerPlanDto[]) => PlannerPlanDto[]) => {
    const next = update(plansRef.current);
    plansRef.current = next;
    setPlans(next);
  }, []);

  const invalidatePlanDetail = useCallback((planId: string) => {
    detailCacheRef.current.delete(planId);
    detailRevisionRef.current.set(planId, (detailRevisionRef.current.get(planId) ?? 0) + 1);
  }, []);

  const setSelectedPlanIdSync = useCallback((id: string | null) => {
    selectedPlanIdRef.current = id;
    setSelectedPlanId(id);
  }, []);

  const setSelectedPlanDetailSync = useCallback(
    (
      updater:
        | PlannerPlanDetailDto
        | null
        | ((prev: PlannerPlanDetailDto | null) => PlannerPlanDetailDto | null),
    ) => {
      const next = typeof updater === 'function' ? updater(selectedPlanDetailRef.current) : updater;
      selectedPlanDetailRef.current = next;
      setSelectedPlanDetail(next);
    },
    [],
  );

  const setConflict409Sync = useCallback((next: PlannerConflict409 | null) => {
    conflict409Ref.current = next;
    setConflict409(next);
  }, []);

  const setIncomingUpdateSync = useCallback((next: PlannerIncomingUpdate | null) => {
    incomingUpdateRef.current = next;
    setIncomingUpdate(next);
  }, []);

  const setIncomingNotificationsSync = useCallback(
    (
      updater:
        | PlannerGateNotification[]
        | ((prev: PlannerGateNotification[]) => PlannerGateNotification[]),
    ) => {
      const next = typeof updater === 'function' ? updater(notificationsRef.current) : updater;
      if (next === notificationsRef.current) return;
      notificationsRef.current = next;
      setIncomingNotifications(next);
    },
    [],
  );

  const trackController = useCallback((planId?: string): AbortController => {
    const controller = new AbortController();
    trackedControllersRef.current.set(controller, planId);
    return controller;
  }, []);

  const releaseController = useCallback((controller: AbortController) => {
    trackedControllersRef.current.delete(controller);
  }, []);

  const abortAllTracked = useCallback(() => {
    if (workspaceAbortRef.current) {
      workspaceAbortRef.current.abort();
      workspaceAbortRef.current = null;
    }
    if (detailAbortRef.current) {
      detailAbortRef.current.abort();
      detailAbortRef.current = null;
    }
    for (const controller of trackedControllersRef.current.keys()) {
      controller.abort();
    }
    trackedControllersRef.current.clear();
  }, []);

  const fetchPreviousRound = useCallback(
    async (planId: string, version: number, signal: AbortSignal): Promise<PlannerRoundDto | null> => {
      if (version <= 1) return null;
      const cached = previousRoundsRef.current.get(planId);
      if (cached?.version === version - 1) {
        setBoundedCacheEntry(previousRoundsRef.current, planId, cached, PREVIOUS_ROUND_CACHE_MAX_ENTRIES);
        return cached;
      }
      const res = await fetch(
        `/api/planner/plans/${encodeURIComponent(planId)}/rounds/${version - 1}`,
        { signal },
      );
      if (!res.ok) return null;
      const payload = await readJsonSafe<{ round?: PlannerRoundDto }>(res);
      if (!signal.aborted && payload?.round?.version === version - 1) {
        setBoundedCacheEntry(previousRoundsRef.current, planId, payload.round, PREVIOUS_ROUND_CACHE_MAX_ENTRIES);
      }
      return payload?.round ?? null;
    },
    [],
  );

function normalizeFeedbackHistory(raw: unknown): PlannerFeedbackDto[] {
  if (!Array.isArray(raw)) return [];
  const normalized: PlannerFeedbackDto[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== 'string' || typeof record.version !== 'number') continue;
    const annotations = Array.isArray(record.annotations)
      ? record.annotations.filter((ann) => Boolean(ann) && typeof ann === 'object' && !Array.isArray(ann))
      : undefined;
    normalized.push({
      id: record.id,
      version: record.version,
      feedback: typeof record.feedback === 'string' ? record.feedback : '',
      ...(annotations !== undefined ? { annotations } : {}),
      createdAt: typeof record.createdAt === 'string' ? record.createdAt : '',
      delivery: typeof record.delivery === 'string' ? record.delivery : 'stored',
    });
  }
  return normalized;
}

const fetchPlanDetailPayload = useCallback(
    async (planId: string, signal: AbortSignal): Promise<PlannerPlanDetailDto> => {
      const res = await fetch(`/api/planner/plans/${encodeURIComponent(planId)}`, { signal });
      const payload = await readJsonSafe<{
        plan?: PlannerPlanDto;
        currentRound?: PlannerRoundDto;
        rounds?: PlannerRoundSummaryDto[];
        roundSnapshots?: RoundSnapshot[];
        feedbackHistory?: PlannerFeedbackDto[];
        feedbackTarget?: PlanFeedbackTarget;
        error?: string;
      }>(res);
      if (!res.ok || !payload?.plan || !payload.currentRound) {
        throw new Error(payload?.error ?? `Failed to load plan (${res.status})`);
      }
      const previousRound = await fetchPreviousRound(planId, payload.currentRound.version, signal);
      return {
        plan: payload.plan,
        feedbackTarget: payload.feedbackTarget,
        currentRound: payload.currentRound,
        previousRound,
        rounds: Array.isArray(payload.rounds) ? payload.rounds : [],
        roundSnapshots: Array.isArray(payload.roundSnapshots) ? payload.roundSnapshots : [],
        feedbackHistory: normalizeFeedbackHistory(payload.feedbackHistory),
      };
    },
    [fetchPreviousRound],
  );

  const fetchProjectsNow = useCallback(async (): Promise<void> => {
    if (!enabledRef.current || !mountedRef.current) return;
    if (projectsInFlightRef.current) {
      projectsDirtyRef.current = true;
      return projectsInFlightRef.current;
    }

    const controller = trackController();
    const pending = (async () => {
      try {
        const res = await fetch('/api/planner/projects', { signal: controller.signal });
        if (!res.ok) return;
        const payload = await readJsonSafe<{ projects?: PlannerProjectDto[] }>(res);
        if (!mountedRef.current || !enabledRef.current || controller.signal.aborted) return;
        if (Array.isArray(payload?.projects)) {
          setProjects(payload.projects);
        }
      } catch (err) {
        if (!isAbortError(err, controller.signal)) {
          // Non-fatal background projects refresh.
        }
      } finally {
        releaseController(controller);
        projectsInFlightRef.current = null;
        if (projectsDirtyRef.current) {
          projectsDirtyRef.current = false;
          void fetchProjectsNow();
        }
      }
    })();

    projectsInFlightRef.current = pending;
    return pending;
  }, [releaseController, trackController]);

  const scheduleProjectsRefresh = useCallback(() => {
    if (!enabledRef.current || !mountedRef.current) return;
    if (projectsTimerRef.current !== null) return;
    projectsTimerRef.current = setTimeout(() => {
      projectsTimerRef.current = null;
      void fetchProjectsNow();
    }, PROJECTS_REFRESH_COALESCE_MS);
  }, [fetchProjectsNow]);

  const loadPlanDetail = useCallback(
    async (
      planId: string,
      options: { syncUrl?: boolean; clearBanners?: boolean; useCache?: boolean } = {},
    ): Promise<void> => {
      if (!enabledRef.current || !mountedRef.current) return;
      const visibleDetailId = selectedPlanDetailRef.current?.plan.id ?? null;
      const seq = ++detailSeqRef.current;
      if (detailAbortRef.current) {
        detailAbortRef.current.abort();
      }
      detailAbortRef.current = null;

      setSelectedPlanIdSync(planId);
      setIncomingNotificationsSync((prev) =>
        removeNotificationsByPredicate(prev, (item) => item.planId === planId),
      );
      if (options.syncUrl !== false) {
        syncPlanIdToLocation(planId);
      }

      if (options.useCache) {
        const cachedEntry = detailCacheRef.current.get(planId);
        const cached = cachedEntry?.detail;
        const summary = plansRef.current.find((plan) => plan.id === planId);
        if (cachedEntry && cached && summary && cached.plan.version === summary.version &&
            cached.plan.updatedAt === summary.updatedAt && cached.plan.activeGateId === summary.activeGateId) {
          setBoundedCacheEntry(detailCacheRef.current, planId, cachedEntry, DETAIL_CACHE_MAX_ENTRIES);
          setSelectedPlanDetailSync(cached);
          setConflict409Sync(null);
          setIncomingUpdateSync(null);
          setError(null);
          if (
            cached.feedbackTarget?.kind === 't3_thread' &&
            Date.now() - cachedEntry.cachedAt >= T3_CLIENT_REACHABILITY_TTL_MS
          ) {
            const revision = detailRevisionRef.current.get(planId);
            const expectedVersion = cached.currentRound.version;
            const bgController = trackController(planId);
            detailAbortRef.current = bgController;
            void (async () => {
              try {
                const res = await fetch(`/api/planner/plans/${encodeURIComponent(planId)}`, {
                  signal: bgController.signal,
                });
                if (!res.ok) return;
                const payload = await readJsonSafe<Pick<PlannerPlanDetailDto, 'currentRound' | 'feedbackTarget'>>(res);
                if (
                  !mountedRef.current ||
                  !enabledRef.current ||
                  bgController.signal.aborted ||
                  detailSeqRef.current !== seq ||
                  selectedPlanIdRef.current !== planId ||
                  revision !== detailRevisionRef.current.get(planId) ||
                  payload?.currentRound?.version !== expectedVersion ||
                  !payload.feedbackTarget
                ) return;
                const refreshed: PlannerPlanDetailDto = {
                  ...cached,
                  feedbackTarget: payload.feedbackTarget,
                };
                setBoundedCacheEntry(
                  detailCacheRef.current,
                  planId,
                  { detail: refreshed, cachedAt: Date.now() },
                  DETAIL_CACHE_MAX_ENTRIES,
                );
                setSelectedPlanDetailSync((prev) =>
                  prev && prev.plan.id === planId && prev.currentRound.version === expectedVersion
                    ? { ...prev, feedbackTarget: payload.feedbackTarget }
                    : prev,
                );
              } catch {
                // Non-fatal background reachability refresh.
              } finally {
                if (detailAbortRef.current === bgController) {
                  detailAbortRef.current = null;
                }
                releaseController(bgController);
              }
            })();
          }
          return;
        }
      }

      const controller = trackController(planId);
      detailAbortRef.current = controller;
      try {
        let revision: number | undefined;
        let detail: PlannerPlanDetailDto;
        // A plan or its gate can change while we read the detail and previous round.
        do {
          revision = detailRevisionRef.current.get(planId);
          detail = await fetchPlanDetailPayload(planId, controller.signal);
          if (!mountedRef.current || !enabledRef.current || controller.signal.aborted || detailSeqRef.current !== seq) return;
        } while (revision !== detailRevisionRef.current.get(planId));
        const visible = selectedPlanDetailRef.current;
        const incoming = incomingUpdateRef.current;
        if (options.clearBanners === false && visible?.plan.id === planId && incoming?.plan.id === planId && incoming.latestVersion > visible.currentRound.version && incoming.latestVersion >= detail.currentRound.version) return;
        if (options.clearBanners === false && visible?.plan.id === planId && detail.currentRound.version > visible.currentRound.version) {
          setPlansSync((prev) => upsertPlanInList(prev, detail.plan));
          setIncomingUpdateSync({ viewingVersion: visible.currentRound.version, latestVersion: detail.currentRound.version, plan: detail.plan });
          return;
        }
        knownActiveGateByPlanRef.current.set(detail.plan.id, detail.plan.activeGateId);
        setBoundedCacheEntry(
          detailCacheRef.current,
          planId,
          { detail, cachedAt: Date.now() },
          DETAIL_CACHE_MAX_ENTRIES,
        );
        setSelectedPlanDetailSync(detail);
        setPlansSync((prev) => upsertPlanInList(prev, detail.plan));
        setError(null);

        if (options.clearBanners !== false) {
          setConflict409Sync(null);
          setIncomingUpdateSync(null);
        } else {
          const currentConflict = conflict409Ref.current;
          if (
            currentConflict &&
            (currentConflict.plan.id !== detail.plan.id ||
              detail.currentRound.version >= currentConflict.currentVersion)
          ) {
            setConflict409Sync(null);
          }
          const currentIncoming = incomingUpdateRef.current;
          if (
            currentIncoming &&
            (currentIncoming.plan.id !== detail.plan.id ||
              detail.currentRound.version >= currentIncoming.latestVersion)
          ) {
            setIncomingUpdateSync(null);
          }
        }
      } catch (err) {
        if (isAbortError(err, controller.signal)) return;
        if (!mountedRef.current || !enabledRef.current || detailSeqRef.current !== seq) return;
        if (
          visibleDetailId !== null &&
          visibleDetailId !== planId &&
          selectedPlanDetailRef.current?.plan.id === visibleDetailId
        ) {
          setSelectedPlanIdSync(visibleDetailId);
          if (options.syncUrl !== false) syncPlanIdToLocation(visibleDetailId);
        }
        setError(err instanceof Error ? err.message : 'Failed to load plan detail');
      } finally {
        if (detailAbortRef.current === controller) {
          detailAbortRef.current = null;
        }
        releaseController(controller);
      }
    },
    [
      fetchPlanDetailPayload,
      releaseController,
      setConflict409Sync,
      setIncomingNotificationsSync,
      setIncomingUpdateSync,
      setPlansSync,
      setSelectedPlanDetailSync,
      setSelectedPlanIdSync,
      trackController,
    ],
  );

  const selectPlan = useCallback(
    async (planId: string): Promise<void> => {
      if (!enabledRef.current || !mountedRef.current) return;
      await loadPlanDetail(planId, { useCache: true });
    },
    [loadPlanDetail],
  );

  const removePlan = useCallback((planId: string) => {
    planChangesRef.current.set(planId, { sequence: ++sseSequenceRef.current, plan: null });
    for (const [controller, trackedPlanId] of trackedControllersRef.current) {
      if (trackedPlanId === planId) controller.abort(PLAN_DELETED);
    }
    detailCacheRef.current.delete(planId);
    detailRevisionRef.current.delete(planId);
    previousRoundsRef.current.delete(planId);
    knownActiveGateByPlanRef.current.delete(planId);
    setIncomingNotificationsSync((prev) =>
      removeNotificationsByPredicate(prev, (item) => item.planId === planId),
    );
    if (conflict409Ref.current?.plan.id === planId) setConflict409Sync(null);
    if (incomingUpdateRef.current?.plan.id === planId) setIncomingUpdateSync(null);
    if (selectedPlanDetailRef.current?.plan.id === planId) setSelectedPlanDetailSync(null);
    setPlansSync((prev) => prev.filter((plan) => plan.id !== planId));
    if (selectedPlanIdRef.current === planId) {
      const fallbackId = pickDefaultPlanId(plansRef.current);
      if (fallbackId) {
        void loadPlanDetail(fallbackId, { useCache: true });
      } else {
        setSelectedPlanIdSync(null);
        setSelectedPlanDetailSync(null);
        syncPlanIdToLocation(null);
      }
    }
    scheduleProjectsRefresh();
  }, [
    loadPlanDetail,
    scheduleProjectsRefresh,
    setConflict409Sync,
    setIncomingNotificationsSync,
    setIncomingUpdateSync,
    setPlansSync,
    setSelectedPlanDetailSync,
    setSelectedPlanIdSync,
  ]);

  const deletePlan = useCallback(async (planId: string): Promise<boolean> => {
    if (!enabledRef.current || !mountedRef.current) return false;
    const controller = trackController(planId);
    try {
      const res = await fetch(`/api/planner/plans/${encodeURIComponent(planId)}`, {
        method: 'DELETE',
        signal: controller.signal,
      });
      if (controller.signal.aborted) return controller.signal.reason === PLAN_DELETED;
      if (!res.ok && res.status !== 404) {
        const payload = await readJsonSafe<{ error?: string }>(res);
        throw new Error(payload?.error ?? `Failed to delete plan (${res.status})`);
      }
      if (!mountedRef.current || !enabledRef.current) return false;
      releaseController(controller);
      removePlan(planId);
      setError(null);
      return true;
    } catch (err) {
      if (controller.signal.aborted) return controller.signal.reason === PLAN_DELETED;
      if (mountedRef.current && enabledRef.current) {
        setError(err instanceof Error ? err.message : 'Failed to delete plan');
      }
      return false;
    } finally {
      releaseController(controller);
    }
  }, [releaseController, removePlan, trackController]);

  const dismissNotification = useCallback(
    (id: string) => {
      setIncomingNotificationsSync((prev) =>
        removeNotificationsByPredicate(prev, (item) => item.id === id || item.gateId === id),
      );
    },
    [setIncomingNotificationsSync],
  );

  const openNotificationPlan = useCallback(
    async (notificationId: string): Promise<void> => {
      const found = notificationsRef.current.find(
        (item) => item.id === notificationId || item.gateId === notificationId,
      );
      if (!found) return;
      dismissNotification(notificationId);
      await selectPlan(found.planId);
    },
    [dismissNotification, selectPlan],
  );

  const loadWorkspace = useCallback(
    async (mode: 'initial' | 'refresh'): Promise<void> => {
      if (!enabledRef.current || !mountedRef.current) return;
      const seq = ++workspaceSeqRef.current;
      const sseAtStart = sseSequenceRef.current;
      if (workspaceAbortRef.current) {
        workspaceAbortRef.current.abort();
      }
      const controller = trackController();
      workspaceAbortRef.current = controller;
      const initialUrlPlanId = mode === 'initial' ? readPlanIdFromLocation() : null;
      setIsLoading(true);

      try {
        const [projectsRes, plansRes] = await Promise.all([
          fetch('/api/planner/projects', { signal: controller.signal }),
          fetch('/api/planner/plans', { signal: controller.signal }),
        ]);

        const [projectsPayload, plansPayload] = await Promise.all([
          readJsonSafe<{ projects?: PlannerProjectDto[]; error?: string }>(projectsRes),
          readJsonSafe<{ plans?: PlannerPlanDto[]; error?: string }>(plansRes),
        ]);

        if (!projectsRes.ok) {
          throw new Error(projectsPayload?.error ?? `Failed to load projects (${projectsRes.status})`);
        }
        if (!plansRes.ok) {
          throw new Error(plansPayload?.error ?? `Failed to load plans (${plansRes.status})`);
        }
        if (
          !mountedRef.current ||
          !enabledRef.current ||
          controller.signal.aborted ||
          workspaceSeqRef.current !== seq
        ) {
          return;
        }

        const nextProjects = Array.isArray(projectsPayload?.projects) ? projectsPayload.projects : [];
        const snapshotPlans = Array.isArray(plansPayload?.plans) ? plansPayload.plans : [];
        const mergedPlans = new Map(snapshotPlans.map(plan => [plan.id, plan]));
        for (const [id, change] of planChangesRef.current) {
          if (change.sequence <= sseAtStart) continue;
          if (change.plan) mergedPlans.set(id, change.plan);
          else mergedPlans.delete(id);
        }
        const nextPlans = sortPlans([...mergedPlans.values()]);
        const prevGateMap = knownActiveGateByPlanRef.current;
        const nextGateMap = new Map<string, string | null>();
        for (const plan of nextPlans) {
          nextGateMap.set(plan.id, plan.activeGateId);
        }
        knownActiveGateByPlanRef.current = nextGateMap;
        if (mode === 'refresh') {
          const byPlanId = new Map(nextPlans.map((plan) => [plan.id, plan]));
          const activeId = selectedPlanIdRef.current;
          setIncomingNotificationsSync((prev) => {
            let next = removeNotificationsByPredicate(prev, (item) => {
              const latest = byPlanId.get(item.planId);
              return !latest || latest.status !== 'waiting' || latest.activeGateId !== item.gateId;
            });
            for (const plan of nextPlans) {
              if (
                plan.id !== activeId &&
                plan.status === 'waiting' &&
                plan.activeGateId &&
                prevGateMap.get(plan.id) !== plan.activeGateId
              ) {
                next = upsertNotification(next, {
                  id: plan.activeGateId,
                  gateId: plan.activeGateId,
                  planId: plan.id,
                  projectName: plan.projectName,
                  planTitle: plan.title,
                  version: plan.version,
                  ...(plan.agentMeta?.provider !== undefined ? { provider: plan.agentMeta.provider } : {}),
                  createdAt: plan.updatedAt,
                });
              }
            }
            return next;
          });
        }
        setProjects(nextProjects);
        setPlansSync((prev) => {
          const merged = new Map(nextPlans.map((plan) => [plan.id, plan]));
          for (const plan of prev) {
            const fetched = merged.get(plan.id);
            const change = planChangesRef.current.get(plan.id);
            const receivedDuringFetch = Boolean(change?.plan && change.sequence > sseAtStart);
            if (fetched ? plan.version > fetched.version || plan.updatedAt > fetched.updatedAt : receivedDuringFetch) {
              merged.set(plan.id, plan);
            }
          }
          return sortPlans([...merged.values()]);
        });
        if (mode === 'initial') initialLoadDoneRef.current = true;
        setError(null);

        let targetPlanId: string | null = null;
        if (mode === 'initial') {
          const urlChange = initialUrlPlanId ? planChangesRef.current.get(initialUrlPlanId) : undefined;
          const deletedDuringLoad = urlChange && !urlChange.plan && urlChange.sequence > sseAtStart;
          targetPlanId = (!deletedDuringLoad && initialUrlPlanId) || pickDefaultPlanId(nextPlans);
          if (deletedDuringLoad && !targetPlanId) syncPlanIdToLocation(null);
          if (targetPlanId && targetPlanId === initialUrlPlanId && !nextPlans.some((item) => item.id === targetPlanId)) {
            setSelectedPlanIdSync(targetPlanId);
            setSelectedPlanDetailSync(null);
            return;
          }
        } else {
          const currentId = selectedPlanIdRef.current;
          if (currentId && nextPlans.some((item) => item.id === currentId)) {
            targetPlanId = currentId;
          } else if (currentId && !selectedPlanDetailRef.current) {
            return;
          } else {
            targetPlanId = pickDefaultPlanId(nextPlans);
          }
        }

        const visible = selectedPlanDetailRef.current;
        const serverPlan = nextPlans.find((plan) => plan.id === targetPlanId);
        const incoming = incomingUpdateRef.current;
        const preserveExisting = mode === 'refresh' && visible?.plan.id === targetPlanId && incoming?.plan.id === targetPlanId && incoming.latestVersion > visible.currentRound.version;
        const preserveVisible = mode === 'refresh' && visible?.plan.id === targetPlanId &&
          serverPlan && serverPlan.version > visible.currentRound.version && (!incoming || serverPlan.version >= incoming.latestVersion);
        if (preserveVisible && serverPlan && visible) {
          setIncomingUpdateSync({ viewingVersion: visible.currentRound.version, latestVersion: serverPlan.version, plan: serverPlan });
        } else if (preserveExisting) {
          // Keep the newer SSE update and the currently reviewed round.
        } else if (targetPlanId) {
          await loadPlanDetail(targetPlanId, {
            syncUrl: mode === 'initial' || targetPlanId !== selectedPlanIdRef.current,
            clearBanners: mode === 'initial' ? true : false,
          });
        } else if (
          mountedRef.current &&
          enabledRef.current &&
          workspaceSeqRef.current === seq
        ) {
          setSelectedPlanIdSync(null);
          setSelectedPlanDetailSync(null);
          setConflict409Sync(null);
          setIncomingUpdateSync(null);
        }
      } catch (err) {
        if (isAbortError(err, controller.signal)) return;
        if (!mountedRef.current || !enabledRef.current || workspaceSeqRef.current !== seq) return;
        setError(err instanceof Error ? err.message : 'Failed to load planner state');
      } finally {
        if (workspaceAbortRef.current === controller) {
          workspaceAbortRef.current = null;
        }
        releaseController(controller);
        if (mountedRef.current && workspaceSeqRef.current === seq) {
          setIsLoading(false);
        }
      }
    },
    [
      loadPlanDetail,
      releaseController,
      setConflict409Sync,
      setIncomingNotificationsSync,
      setIncomingUpdateSync,
      setPlansSync,
      setSelectedPlanDetailSync,
      setSelectedPlanIdSync,
      trackController,
    ],
  );

  const refresh = useCallback(async (): Promise<void> => {
    await loadWorkspace('refresh');
  }, [loadWorkspace]);

  const updatePlan = useCallback(
    async (planId: string, patch: PlannerPlanPatch): Promise<PlannerPlanDto | null> => {
      if (!enabledRef.current || !mountedRef.current) return null;
      const controller = trackController(planId);
      try {
        const res = await fetch(`/api/planner/plans/${encodeURIComponent(planId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
          signal: controller.signal,
        });
        const payload = await readJsonSafe<{ plan?: PlannerPlanDto; error?: string }>(res);
        if (!res.ok || !payload?.plan) {
          if (mountedRef.current && !controller.signal.aborted) {
            setError(payload?.error ?? `Failed to update plan (${res.status})`);
          }
          return null;
        }
        const updatedPlan = payload.plan;
        if (!mountedRef.current || !enabledRef.current || controller.signal.aborted) {
          return updatedPlan;
        }
        invalidatePlanDetail(updatedPlan.id);
        knownActiveGateByPlanRef.current.set(updatedPlan.id, updatedPlan.activeGateId);
        if (updatedPlan.status !== 'waiting' || updatedPlan.activeGateId === null) {
          setIncomingNotificationsSync((prev) =>
            removeNotificationsByPredicate(prev, (item) => item.planId === updatedPlan.id),
          );
        }
        setPlansSync((prev) => upsertPlanInList(prev, updatedPlan));
        if (selectedPlanIdRef.current === updatedPlan.id) {
          setSelectedPlanDetailSync((prev) =>
            prev && prev.plan.id === updatedPlan.id ? { ...prev, plan: updatedPlan } : prev,
          );
        }
        setError(null);
        void fetchProjectsNow();
        return updatedPlan;
      } catch (err) {
        if (!isAbortError(err, controller.signal) && mountedRef.current) {
          setError(err instanceof Error ? err.message : 'Failed to update plan');
        }
        return null;
      } finally {
        releaseController(controller);
      }
    },
    [
      fetchProjectsNow,
      invalidatePlanDetail,
      releaseController,
      setIncomingNotificationsSync,
      setPlansSync,
      setSelectedPlanDetailSync,
      trackController,
    ],
  );

  const submitDecision = useCallback(
    async (input: PlannerDecisionInput): Promise<PlannerDecisionResult> => {
      if (!enabledRef.current || !mountedRef.current) {
        return { ok: false, error: 'planner_disabled' };
      }
      const detail = selectedPlanDetailRef.current;
      const gateId = detail?.plan.activeGateId ?? null;
      if (!detail) {
        return { ok: false, error: 'no_selected_plan' };
      }
      if (!gateId && !input.approved) {
        return { ok: false, error: 'no_active_gate' };
      }

      const expectedVersion = detail.currentRound.version;
      const controller = trackController(detail.plan.id);
      try {
        const endpoint = gateId
          ? `/api/planner/gates/${encodeURIComponent(gateId)}/decision`
          : `/api/planner/plans/${encodeURIComponent(detail.plan.id)}/approve`;
        const requestBody = gateId
          ? {
              approved: input.approved,
              expectedVersion,
              ...(input.feedback !== undefined ? { feedback: input.feedback } : {}),
              ...(input.annotations !== undefined ? { annotations: input.annotations } : {}),
            }
          : { expectedVersion };
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });
        const payload = await readJsonSafe<{
          ok?: boolean;
          error?: string;
          expectedVersion?: number;
          currentVersion?: number;
          plan?: PlannerPlanDto;
          currentRound?: PlannerRoundDto;
          feedbackTarget?: PlanFeedbackTarget;
          delivery?: 'gate' | 't3_thread' | 'inbox' | 'stored';
          deliveryNote?: string;
        }>(res);

        if (controller.signal.aborted) return { ok: false, error: 'decision_aborted' };
        if (
          res.status === 409 &&
          (payload?.error === 'version_conflict' || payload?.error === 'gate_superseded') &&
          payload.plan &&
          payload.currentRound
        ) {
          const conflict: PlannerConflict409 = {
            expectedVersion: payload.expectedVersion ?? expectedVersion,
            currentVersion: payload.currentVersion ?? payload.currentRound.version,
            plan: payload.plan,
            currentRound: payload.currentRound,
          };
          if (mountedRef.current && enabledRef.current) {
            invalidatePlanDetail(conflict.plan.id);
            knownActiveGateByPlanRef.current.set(conflict.plan.id, conflict.plan.activeGateId);
            if (selectedPlanIdRef.current === conflict.plan.id) {
              setConflict409Sync(conflict);
            }
            setPlansSync((prev) => upsertPlanInList(prev, conflict.plan));
          }
          return { ok: false, conflict409: true, error: payload.error };
        }

        if (!res.ok || !payload?.plan) {
          const errMessage = payload?.error ?? `Failed to submit decision (${res.status})`;
          if (res.status === 409 && payload?.error === 'plan_settled' && payload.plan && mountedRef.current && enabledRef.current) {
            const settledPlan = payload.plan;
            invalidatePlanDetail(settledPlan.id);
            knownActiveGateByPlanRef.current.set(settledPlan.id, settledPlan.activeGateId);
            setPlansSync((prev) => upsertPlanInList(prev, settledPlan));
            if (selectedPlanIdRef.current === settledPlan.id) {
              setSelectedPlanDetailSync((prev) =>
                prev?.plan.id === settledPlan.id ? { ...prev, plan: settledPlan } : prev,
              );
            }
          }
          if (mountedRef.current && !controller.signal.aborted) {
            setError(errMessage);
          }
          return { ok: false, error: errMessage };
        }

        const updatedPlan = payload.plan;
        if (mountedRef.current && enabledRef.current) {
          invalidatePlanDetail(updatedPlan.id);
          knownActiveGateByPlanRef.current.set(updatedPlan.id, updatedPlan.activeGateId);
          if (updatedPlan.status !== 'waiting' || updatedPlan.activeGateId === null) {
            setIncomingNotificationsSync((prev) =>
              removeNotificationsByPredicate(prev, (item) => item.planId === updatedPlan.id),
            );
          }
          setPlansSync((prev) => upsertPlanInList(prev, updatedPlan));
          if (selectedPlanIdRef.current === updatedPlan.id) {
            setSelectedPlanDetailSync((prev) =>
              prev?.plan.id === updatedPlan.id
                ? { ...prev, plan: updatedPlan, feedbackTarget: payload.feedbackTarget ?? prev.feedbackTarget }
                : prev,
            );
          }
          if (conflict409Ref.current?.plan.id === updatedPlan.id) {
            setConflict409Sync(null);
          }
          setError(null);
          void fetchProjectsNow();
        }
        return {
          ok: true,
          plan: updatedPlan,
          ...(payload.delivery ? { delivery: payload.delivery } : {}),
          ...(payload.deliveryNote ? { deliveryNote: payload.deliveryNote } : {}),
        };
      } catch (err) {
        const errMessage = err instanceof Error ? err.message : 'Failed to submit decision';
        if (!isAbortError(err, controller.signal) && mountedRef.current) {
          setError(errMessage);
        }
        return { ok: false, error: errMessage };
      } finally {
        releaseController(controller);
      }
    },
    [
      fetchProjectsNow,
      invalidatePlanDetail,
      releaseController,
      setConflict409Sync,
      setIncomingNotificationsSync,
      setPlansSync,
      setSelectedPlanDetailSync,
      trackController,
    ],
  );

  const submitFeedback = useCallback(async (input: { feedback?: string; annotations?: unknown[]; idempotencyKey: string }): Promise<PlannerFeedbackResult> => {
    const detail = selectedPlanDetailRef.current;
    if (!detail || !enabledRef.current) return { ok: false, error: 'no_selected_plan' };
    const expectedVersion = detail.currentRound.version;
    const controller = trackController(detail.plan.id);
    try {
      const res = await fetch(`/api/planner/plans/${encodeURIComponent(detail.plan.id)}/feedback`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, expectedVersion }), signal: controller.signal,
      });
      const payload = await readJsonSafe<{ ok?: boolean; error?: string; expectedVersion?: number; currentVersion?: number; plan?: PlannerPlanDto; currentRound?: PlannerRoundDto; delivery?: 'gate' | 't3_thread' | 'inbox' | 'stored'; deliveryNote?: string; wakes?: boolean; feedbackTarget?: PlanFeedbackTarget }>(res);
      if (controller.signal.aborted) return { ok: false, error: 'feedback_aborted' };
      if (res.status === 409 && (payload?.error === 'version_conflict' || payload?.error === 'gate_superseded') && payload.plan && payload.currentRound) {
        if (mountedRef.current && enabledRef.current && !controller.signal.aborted) {
          invalidatePlanDetail(detail.plan.id);
          if (selectedPlanIdRef.current === detail.plan.id) setConflict409Sync({ expectedVersion: payload.expectedVersion ?? expectedVersion, currentVersion: payload.currentVersion ?? payload.currentRound.version, plan: payload.plan, currentRound: payload.currentRound });
          setPlansSync((prev) => upsertPlanInList(prev, payload.plan!));
        }
        return { ok: false, conflict409: true, error: payload.error };
      }
      if (!res.ok || !payload?.plan || !payload.delivery) return { ok: false, error: payload?.error ?? 'feedback_failed' };
      const updatedPlan = payload.plan;
      if (mountedRef.current && enabledRef.current && !controller.signal.aborted) {
        invalidatePlanDetail(updatedPlan.id);
        knownActiveGateByPlanRef.current.set(updatedPlan.id, updatedPlan.activeGateId);
        setIncomingNotificationsSync((prev) => removeNotificationsByPredicate(prev, (item) => item.planId === detail.plan.id));
        setPlansSync((prev) => upsertPlanInList(prev, updatedPlan));
        if (selectedPlanIdRef.current === detail.plan.id) {
          setSelectedPlanDetailSync((prev) => prev?.plan.id === detail.plan.id
            ? { ...prev, plan: updatedPlan, feedbackTarget: payload.feedbackTarget ?? prev.feedbackTarget }
            : prev);
        }
        if (conflict409Ref.current?.plan.id === detail.plan.id) setConflict409Sync(null);
        setError(null);
        void fetchProjectsNow();
      }
      return { ok: true, plan: payload.plan, delivery: payload.delivery, deliveryNote: payload.deliveryNote, wakes: payload.wakes, feedbackTarget: payload.feedbackTarget };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'feedback_failed' };
    } finally { releaseController(controller); }
  }, [fetchProjectsNow, invalidatePlanDetail, releaseController, setConflict409Sync, setIncomingNotificationsSync, setPlansSync, setSelectedPlanDetailSync, trackController]);

  const adoptLatestAfterConflict = useCallback(async (options?: { shouldApply?: () => boolean }): Promise<boolean> => {
    if (!enabledRef.current || !mountedRef.current) return false;
    const conflict = conflict409Ref.current;

    if (!conflict && options?.shouldApply) {
      const targetId = incomingUpdateRef.current?.plan.id ?? selectedPlanIdRef.current;
      if (!targetId || selectedPlanIdRef.current !== targetId) return false;
      const controller = trackController(targetId);
      const seq = ++detailSeqRef.current;
      detailAbortRef.current?.abort();
      detailAbortRef.current = controller;
      try {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const revision = detailRevisionRef.current.get(targetId);
          const detail = await fetchPlanDetailPayload(targetId, controller.signal);
          if (!mountedRef.current || controller.signal.aborted || detailSeqRef.current !== seq || selectedPlanIdRef.current !== targetId || conflict409Ref.current || !options.shouldApply()) return false;
          if (detailRevisionRef.current.get(targetId) !== revision) {
            if (attempt === 0) continue;
            return false;
          }
          const incoming = incomingUpdateRef.current;
          if (incoming?.plan.id === targetId && incoming.latestVersion > detail.currentRound.version) return false;
          setBoundedCacheEntry(detailCacheRef.current, targetId, { detail, cachedAt: Date.now() }, DETAIL_CACHE_MAX_ENTRIES);
          setSelectedPlanDetailSync(detail);
          setPlansSync(prev => upsertPlanInList(prev, detail.plan));
          setIncomingUpdateSync(null);
          setError(null);
          return true;
        }
        return false;
      } catch (err) {
        if (!isAbortError(err, controller.signal)) setError(err instanceof Error ? err.message : 'Failed to load plan detail');
        return false;
      } finally {
        if (detailAbortRef.current === controller) detailAbortRef.current = null;
        releaseController(controller);
      }
    }
    if (!conflict) {
      const targetId = incomingUpdateRef.current?.plan.id ?? selectedPlanIdRef.current;
      if (!targetId) return false;
      await loadPlanDetail(targetId, { syncUrl: false, clearBanners: true });
      return selectedPlanDetailRef.current?.plan.id === targetId && !incomingUpdateRef.current;
    }

    const seq = ++detailSeqRef.current;
    if (detailAbortRef.current) {
      detailAbortRef.current.abort();
    }
    const controller = trackController(conflict.plan.id);
    detailAbortRef.current = controller;

    try {
      let attempt = 0;
      let revision: number | undefined;
      let targetFeedbackTarget: PlanFeedbackTarget | undefined;
      let targetPlan = conflict.plan;
      let targetRound = conflict.currentRound;
      let targetRounds: PlannerRoundSummaryDto[] = [];
      let targetSnapshots: RoundSnapshot[] = [];
      let targetFeedback: PlannerFeedbackDto[] = [];
      let previousRound: PlannerRoundDto | null = null;
      let latestIncoming: PlannerIncomingUpdate | null = null;
      let hasNewerIncoming = false;
      let completeDetail = false;

      // Retry if the plan or its gate changed concurrently while adopting.
      do {
        revision = detailRevisionRef.current.get(conflict.plan.id);
        targetFeedbackTarget = selectedPlanDetailRef.current?.feedbackTarget;
        targetPlan = conflict.plan;
        targetRound = conflict.currentRound;
        targetRounds = (() => {
          const existing =
            selectedPlanDetailRef.current?.plan.id === conflict.plan.id
              ? selectedPlanDetailRef.current.rounds
              : [];
          const hasVersion = existing.some((item) => item.version === conflict.currentRound.version);
          return hasVersion
            ? existing
            : [...existing, roundToSummary(conflict.currentRound)].sort((a, b) => a.version - b.version);
        })();
        let fetchedFresh = false;

        try {
          const res = await fetch(`/api/planner/plans/${encodeURIComponent(conflict.plan.id)}`, {
            signal: controller.signal,
          });
          if (res.ok) {
            const payload = await readJsonSafe<{
              plan?: PlannerPlanDto;
              currentRound?: PlannerRoundDto;
              rounds?: PlannerRoundSummaryDto[];
              roundSnapshots?: RoundSnapshot[];
              feedbackHistory?: PlannerFeedbackDto[];
              feedbackTarget?: PlanFeedbackTarget;
            }>(res);
            if (payload?.plan && payload.currentRound) {
              if (payload.currentRound.version >= conflict.currentVersion) {
                targetSnapshots = Array.isArray(payload.roundSnapshots) ? payload.roundSnapshots : [];
                targetFeedback = normalizeFeedbackHistory(payload.feedbackHistory);
                targetPlan = payload.plan;
                targetRound = payload.currentRound;
                targetFeedbackTarget = payload.feedbackTarget ?? targetFeedbackTarget;
                fetchedFresh = true;
                completeDetail = true;
              }
              if (Array.isArray(payload.rounds)) {
                targetRounds = payload.rounds;
              }
            }
          } else if (attempt > 0) {
            throw new Error(`Failed to adopt latest plan version (${res.status})`);
          }
        } catch (err) {
          if (isAbortError(err, controller.signal) || attempt > 0) throw err;
          // Fallback to the conflict payload if initial plan metadata fetch fails.
        }
        if (attempt > 0 && !fetchedFresh) {
          throw new Error('Failed to adopt latest plan version');
        }

        previousRound = await fetchPreviousRound(
          targetPlan.id,
          targetRound.version,
          controller.signal,
        );

        if (!mountedRef.current || !enabledRef.current || controller.signal.aborted || detailSeqRef.current !== seq) return false;

        latestIncoming = incomingUpdateRef.current;
        hasNewerIncoming =
          latestIncoming !== null &&
          latestIncoming.plan.id === targetPlan.id &&
          latestIncoming.latestVersion > targetRound.version;
        attempt += 1;
      } while (!hasNewerIncoming && revision !== detailRevisionRef.current.get(targetPlan.id));

      const latestKnownPlan = hasNewerIncoming ? latestIncoming!.plan : targetPlan;

      if (selectedPlanIdRef.current !== targetPlan.id || (options?.shouldApply && !options.shouldApply())) return false;
      knownActiveGateByPlanRef.current.set(latestKnownPlan.id, latestKnownPlan.activeGateId);
      setSelectedPlanIdSync(targetPlan.id);
      const detail: PlannerPlanDetailDto = {
        plan: targetPlan,
        feedbackTarget: targetFeedbackTarget,
        currentRound: targetRound,
        previousRound,
        rounds: targetRounds,
        roundSnapshots: targetSnapshots,
        feedbackHistory: targetFeedback,
      };
      if (!hasNewerIncoming && completeDetail) {
        setBoundedCacheEntry(
          detailCacheRef.current,
          targetPlan.id,
          { detail, cachedAt: Date.now() },
          DETAIL_CACHE_MAX_ENTRIES,
        );
      }
      setSelectedPlanDetailSync(detail);
      setPlansSync((prev) => upsertPlanInList(prev, latestKnownPlan));
      setConflict409Sync(null);
      if (hasNewerIncoming && latestIncoming) {
        setIncomingUpdateSync({
          ...latestIncoming,
          viewingVersion: targetRound.version,
        });
      } else {
        setIncomingUpdateSync(null);
      }
      setError(null);
      scheduleProjectsRefresh();
      return true;
    } catch (err) {
      if (isAbortError(err, controller.signal)) return false;
      if (!mountedRef.current || !enabledRef.current || detailSeqRef.current !== seq) return false;
      setError(err instanceof Error ? err.message : 'Failed to adopt latest plan version');
      return false;
    } finally {
      if (detailAbortRef.current === controller) {
        detailAbortRef.current = null;
      }
      releaseController(controller);
    }
  }, [
    fetchPreviousRound,
    fetchPlanDetailPayload,
    loadPlanDetail,
    releaseController,
    scheduleProjectsRefresh,
    setConflict409Sync,
    setIncomingUpdateSync,
    setPlansSync,
    setSelectedPlanDetailSync,
    setSelectedPlanIdSync,
    trackController,
  ]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (projectsTimerRef.current !== null) {
        clearTimeout(projectsTimerRef.current);
        projectsTimerRef.current = null;
      }
      abortAllTracked();
      detailCacheRef.current.clear();
      detailRevisionRef.current.clear();
      previousRoundsRef.current.clear();
    };
  }, [abortAllTracked]);

  useEffect(() => {
    if (!enabled) {
      if (projectsTimerRef.current !== null) {
        clearTimeout(projectsTimerRef.current);
        projectsTimerRef.current = null;
      }
      initialLoadDoneRef.current = false;
      abortAllTracked();
      knownActiveGateByPlanRef.current.clear();
      planChangesRef.current.clear();
      detailCacheRef.current.clear();
      detailRevisionRef.current.clear();
      previousRoundsRef.current.clear();
      setIncomingNotificationsSync([]);
      setIsConnectedSse(false);
      setIsLoading(false);
      return;
    }

    let disposed = false;
    let initialWorkspacePending = true;
    let catchUpPending = false;

    const refreshAfterGap = () => {
      if (disposed || !mountedRef.current) return;
      // A follower can hear from its leader before the initial URL selection is loaded.
      // Let the initial snapshot finish so refresh cannot cancel that selection.
      if (initialWorkspacePending) {
        catchUpPending = true;
        return;
      }
      for (const planId of [...detailCacheRef.current.keys()]) invalidatePlanDetail(planId);
      if (selectedPlanIdRef.current) invalidatePlanDetail(selectedPlanIdRef.current);
      void loadWorkspace('refresh');
    };

    initialLoadDoneRef.current = false;
    void loadWorkspace('initial').then(() => {
      initialWorkspacePending = false;
      if (catchUpPending) refreshAfterGap();
    });

    const handleMutationEvent = (eventType: (typeof PLANNER_MUTATION_EVENTS)[number], rawData: string) => {
      if (disposed || !mountedRef.current) return;
      if (eventType === 'concept_notes.updated') return;
      let parsed: PlannerSseMutationPayload | null = null;
      try {
        parsed = JSON.parse(rawData) as PlannerSseMutationPayload;
      } catch {
        return;
      }
      if (eventType === 'plan.deleted') {
        if (typeof parsed?.planId === 'string') removePlan(parsed.planId);
        return;
      }
      const eventPlan = parsed?.plan;
      if (!eventPlan || typeof eventPlan.id !== 'string') return;

      invalidatePlanDetail(eventPlan.id);
      planChangesRef.current.set(eventPlan.id, { sequence: ++sseSequenceRef.current, plan: eventPlan });
      const prevGateId = knownActiveGateByPlanRef.current.get(eventPlan.id) ?? null;
      const nextGateId =
        eventType === 'gate.opened'
          ? (parsed?.gate?.gateId ?? eventPlan.activeGateId ?? null)
          : (eventPlan.activeGateId ?? null);
      knownActiveGateByPlanRef.current.set(eventPlan.id, nextGateId);

      setPlansSync((prev) => upsertPlanInList(prev, eventPlan));
      scheduleProjectsRefresh();

      const activeId = selectedPlanIdRef.current;
      if (activeId === eventPlan.id) {
        if (!selectedPlanDetailRef.current && !detailAbortRef.current && (eventType === 'plan.upserted' || eventType === 'gate.opened')) {
          void loadPlanDetail(eventPlan.id, { syncUrl: false, clearBanners: true });
        }
        const currentDetail =
          selectedPlanDetailRef.current?.plan.id === eventPlan.id
            ? selectedPlanDetailRef.current
            : null;
        const viewingVersion =
          currentDetail?.currentRound.version ?? currentDetail?.plan.version ?? 0;
        if (viewingVersion > 0 && eventPlan.version > viewingVersion) {
          if (incomingUpdateRef.current?.plan.id !== eventPlan.id || incomingUpdateRef.current.latestVersion <= eventPlan.version) {
            setIncomingUpdateSync({ viewingVersion, latestVersion: eventPlan.version, plan: eventPlan });
          }
        } else if (currentDetail !== null && eventPlan.version >= currentDetail.plan.version && eventPlan.updatedAt >= currentDetail.plan.updatedAt) {
          if (eventType !== 'plan.upserted' ||
              currentDetail.plan.activeGateId !== eventPlan.activeGateId ||
              currentDetail.plan.latestThreadBinding !== eventPlan.latestThreadBinding) {
            const eventSequence = sseSequenceRef.current;
            const detailSequence = detailSeqRef.current;
            const controller = trackController(eventPlan.id);
            void (async () => {
              try {
                const res = await fetch(`/api/planner/plans/${encodeURIComponent(eventPlan.id)}`, {
                  signal: controller.signal,
                });
                if (!res.ok) return;
                const payload = await readJsonSafe<Pick<PlannerPlanDetailDto, 'currentRound' | 'feedbackTarget'>>(res);
                if (disposed || controller.signal.aborted || detailSeqRef.current !== detailSequence ||
                    selectedPlanIdRef.current !== eventPlan.id ||
                    planChangesRef.current.get(eventPlan.id)?.sequence !== eventSequence ||
                    payload?.currentRound?.version !== viewingVersion ||
                    !payload.feedbackTarget) return;
                // A destination refresh must leave the reviewed round and banners intact.
                setSelectedPlanDetailSync((prev) => prev?.plan.id === eventPlan.id
                  ? { ...prev, feedbackTarget: payload.feedbackTarget }
                  : prev);
              } catch {
                // The next planner mutation or workspace refresh can retry.
              } finally {
                releaseController(controller);
              }
            })();
          }
          setSelectedPlanDetailSync((prev) =>
            prev && prev.plan.id === eventPlan.id ? { ...prev, plan: eventPlan } : prev,
          );
        }
      } else if (activeId === null && initialLoadDoneRef.current && eventType === 'plan.upserted') {
        void loadPlanDetail(eventPlan.id, { syncUrl: true, clearBanners: true });
      }

      if (eventType === 'gate.orphaned' && eventPlan.id === selectedPlanIdRef.current) setOrphanedNotice((n) => n + 1);
      if (eventType === 'gate.resolved' || eventType === 'gate.orphaned') {
        const resolvedGateId = parsed?.gate?.gateId ?? prevGateId;
        setIncomingNotificationsSync((prev) =>
          removeNotificationsByPredicate(
            prev,
            (item) =>
              (resolvedGateId !== null && item.gateId === resolvedGateId) ||
              (eventPlan.activeGateId === null && item.planId === eventPlan.id),
          ),
        );
      } else if (eventType === 'gate.opened') {
        if (eventPlan.id !== selectedPlanIdRef.current) {
          const gateId = parsed?.gate?.gateId ?? eventPlan.activeGateId;
          if (gateId) {
            const provider = parsed?.gate?.agentMeta?.provider ?? eventPlan.agentMeta?.provider;
            const notification: PlannerGateNotification = {
              id: gateId,
              gateId,
              planId: eventPlan.id,
              projectName: eventPlan.projectName,
              planTitle: eventPlan.title,
              version: parsed?.gate?.version ?? eventPlan.version,
              ...(provider !== undefined ? { provider } : {}),
              createdAt: parsed?.gate?.createdAt ?? parsed?.timestamp ?? eventPlan.updatedAt,
            };
            setIncomingNotificationsSync((prev) => upsertNotification(prev, notification));
          }
        }
      } else if (eventType === 'plan.upserted' || eventType === 'plan.updated') {
        if (eventPlan.status !== 'waiting' || eventPlan.activeGateId === null) {
          setIncomingNotificationsSync((prev) =>
            removeNotificationsByPredicate(
              prev,
              (item) =>
                item.planId === eventPlan.id ||
                (prevGateId !== null && item.gateId === prevGateId),
            ),
          );
        } else if (
          eventPlan.id !== selectedPlanIdRef.current &&
          eventPlan.status === 'waiting' &&
          eventPlan.activeGateId &&
          prevGateId !== eventPlan.activeGateId
        ) {
          const provider = eventPlan.agentMeta?.provider;
          const notification: PlannerGateNotification = {
            id: eventPlan.activeGateId,
            gateId: eventPlan.activeGateId,
            planId: eventPlan.id,
            projectName: eventPlan.projectName,
            planTitle: eventPlan.title,
            version: eventPlan.version,
            ...(provider !== undefined ? { provider } : {}),
            createdAt: parsed?.timestamp ?? eventPlan.updatedAt,
          };
          setIncomingNotificationsSync((prev) => upsertNotification(prev, notification));
        }
      }
    };

    const unsubscribe = subscribePlannerEvents({
      onFrame(name, data) {
        if (name !== 'ready' && name !== 'heartbeat') handleMutationEvent(name, data);
      },
      onStatus(connected) {
        if (!disposed && mountedRef.current) setIsConnectedSse(connected);
      },
      onCatchUp: refreshAfterGap,
    });

    return () => {
      disposed = true;
      if (projectsTimerRef.current !== null) {
        clearTimeout(projectsTimerRef.current);
        projectsTimerRef.current = null;
      }
      unsubscribe();
      abortAllTracked();
    };
  }, [
    abortAllTracked,
    enabled,
    invalidatePlanDetail,
    loadPlanDetail,
    loadWorkspace,
    releaseController,
    removePlan,
    scheduleProjectsRefresh,
    setIncomingNotificationsSync,
    setIncomingUpdateSync,
    setPlansSync,
    setSelectedPlanDetailSync,
    trackController,
  ]);

  useEffect(() => {
    if (!enabled || !isUnifiedMode || typeof document === 'undefined') {
      return;
    }
    if (previousTitleRef.current === null) {
      previousTitleRef.current = document.title;
    }
    return () => {
      if (previousTitleRef.current !== null && typeof document !== 'undefined') {
        document.title = previousTitleRef.current;
        previousTitleRef.current = null;
      }
    };
  }, [enabled, isUnifiedMode]);

  useEffect(() => {
    if (!enabled || !isUnifiedMode || typeof document === 'undefined') {
      return;
    }
    if (previousTitleRef.current === null) {
      previousTitleRef.current = document.title;
    }
    const waitingCount = plans.filter((plan) => plan.status === 'waiting').length;
    document.title = waitingCount > 0 ? `(${waitingCount}) Asis` : 'Asis';
  }, [enabled, isUnifiedMode, plans]);

  return {
    isUnifiedMode,
    isConnectedSse,
    isLoading,
    error,
    projects,
    plans,
    selectedPlanId,
    missingPlanId: !isLoading && selectedPlanId && !selectedPlanDetail && !plans.some(plan => plan.id === selectedPlanId) ? selectedPlanId : null,
    selectedPlanDetail,
    conflict409,
    incomingUpdate,
    incomingNotifications,
    orphanedNotice,
    selectPlan,
    refresh,
    updatePlan,
    deletePlan,
    submitDecision,
    submitFeedback,
    adoptLatestAfterConflict,
    dismissNotification,
    openNotificationPlan,
  };
}
