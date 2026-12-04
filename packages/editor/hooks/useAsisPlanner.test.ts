import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createRequire } from 'node:module';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  derivePlanBranches,
  detectUnifiedPlannerMode,
  useAsisPlanner,
  type PlannerDecisionResult,
  type PlannerPlanDto,
  type PlannerProjectDto,
  type PlannerRoundDto,
  type PlannerRoundSummaryDto,
  type PlanFeedbackTarget,
  type UseAsisPlannerResult,
} from './useAsisPlanner';

interface HappyDomWindowLike {
  document: Document;
  location: Location;
  history: History;
  HTMLElement: typeof HTMLElement;
  close(): void;
}

type HappyDomWindowCtor = new (options?: { url?: string }) => HappyDomWindowLike;

function loadHappyDomWindow(): HappyDomWindowCtor {
  const localReq = createRequire(import.meta.url);
  try {
    return (localReq('happy-dom') as { Window: HappyDomWindowCtor }).Window;
  } catch {
    // Under Bun's isolated linker, happy-dom lives beneath @plannotator/ui's @happy-dom/global-registrator.
    const uiReq = createRequire(new URL('../../ui/package.json', import.meta.url));
    const regReq = createRequire(uiReq.resolve('@happy-dom/global-registrator'));
    return (regReq('happy-dom') as { Window: HappyDomWindowCtor }).Window;
  }
}

const HappyDomWindow = loadHappyDomWindow();

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: FakeEventSource[] = [];

  readonly url: string;
  readyState = FakeEventSource.CONNECTING;
  closed = false;
  onopen: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  private listeners = new Map<string, Set<(ev: Event) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (ev: Event) => void): void {
    let bucket = this.listeners.get(type);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(type, bucket);
    }
    bucket.add(listener);
  }

  removeEventListener(type: string, listener: (ev: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  emitNamed(type: string, payload: unknown): void {
    if (this.closed) return;
    if (type === 'ready') this.readyState = FakeEventSource.OPEN;
    const event = { type, data: JSON.stringify(payload) } as MessageEvent;
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  emitError(nextReadyState: number = FakeEventSource.CLOSED): void {
    this.readyState = nextReadyState;
    this.onerror?.({ type: 'error' } as Event);
  }

  close(): void {
    this.closed = true;
    this.readyState = FakeEventSource.CLOSED;
  }
}

const SAVED_GLOBAL_KEYS = [
  'window',
  'document',
  'location',
  'history',
  'HTMLElement',
  'EventSource',
  'BroadcastChannel',
  'navigator',
  'fetch',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

type SavedGlobalKey = (typeof SAVED_GLOBAL_KEYS)[number];
type SavedDescriptors = Record<SavedGlobalKey, PropertyDescriptor | undefined>;

const g = globalThis as Record<string, unknown>;
let savedDescriptors: SavedDescriptors | null = null;
let happyWindow: HappyDomWindowLike | null = null;
let activeRoots: Array<{ root: Root; container: HTMLElement }> = [];

function defineGlobalValue(key: SavedGlobalKey, value: unknown): void {
  Object.defineProperty(globalThis, key, {
    value,
    writable: true,
    configurable: true,
    enumerable: true,
  });
}

function installDomEnv(url = 'http://localhost:43123/planner?plan=plan-1') {
  const captured = {} as SavedDescriptors;
  for (const key of SAVED_GLOBAL_KEYS) {
    captured[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  }
  savedDescriptors = captured;
  const currentFetch = g.fetch;
  happyWindow = new HappyDomWindow({ url });
  defineGlobalValue('window', happyWindow);
  defineGlobalValue('document', happyWindow.document);
  defineGlobalValue('location', happyWindow.location);
  defineGlobalValue('history', happyWindow.history);
  defineGlobalValue('HTMLElement', happyWindow.HTMLElement);
  defineGlobalValue('EventSource', FakeEventSource);
  defineGlobalValue('fetch', currentFetch);
  defineGlobalValue('IS_REACT_ACT_ENVIRONMENT', true);
  FakeEventSource.instances = [];
}

function restoreDomEnv() {
  try {
    for (const item of activeRoots.splice(0)) {
      act(() => {
        item.root.unmount();
      });
      item.container.remove();
    }
  } finally {
    try {
      happyWindow?.close();
    } catch {
      // Ignore close errors.
    }
    happyWindow = null;
    if (savedDescriptors) {
      for (const key of SAVED_GLOBAL_KEYS) {
        const desc = savedDescriptors[key];
        if (desc) {
          Object.defineProperty(globalThis, key, desc);
        } else {
          delete (globalThis as Record<string, unknown>)[key];
        }
      }
      savedDescriptors = null;
    }
    FakeEventSource.instances = [];
  }
}

function makePlan(overrides: Partial<PlannerPlanDto> = {}): PlannerPlanDto {
  const id = overrides.id ?? 'plan-1';
  const version = overrides.version ?? 2;
  return {
    id,
    projectId: 'prj_0000000000000001',
    projectName: 'asis',
    canonicalRoot: '/tmp/asis',
    allowedRoot: '/tmp/asis',
    title: `Plan ${id}`,
    pinned: false,
    status: 'waiting',
    version,
    contentSha256: 'a'.repeat(64),
    identitySource: 'explicit',
    relativePath: `.harness/${id}.md`,
    threadBindings: [],
    activeGateId: `gate-${id}`,
    agentMeta: {
      provider: 'codex',
      branch: 'feat/block-2',
      worktreePath: '/tmp/asis-wt',
    },
    createdAt: '2026-11-27T10:00:00.000Z',
    updatedAt: '2026-11-27T11:00:00.000Z',
    ...overrides,
  };
}

function makeRound(version: number, content: string): PlannerRoundDto {
  return {
    version,
    content,
    contentSha256: String(version).repeat(64).slice(0, 64),
    createdAt: `2026-11-27T1${version}:00:00.000Z`,
    appliedFeedbackRef: version > 1 ? `fb-${version - 1}` : null,
  };
}

function makeRoundSummary(round: PlannerRoundDto): PlannerRoundSummaryDto {
  const { content: _content, ...rest } = round;
  return rest;
}

function makeProject(overrides: Partial<PlannerProjectDto> = {}): PlannerProjectDto {
  return {
    id: 'prj_0000000000000001',
    name: 'asis',
    canonicalRoot: '/tmp/asis',
    updatedAt: '2026-11-27T11:00:00.000Z',
    planCount: 2,
    waitingCount: 1,
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function mountPlannerHook(enabled: boolean) {
  let latest: UseAsisPlannerResult | null = null;
  const Consumer: React.FC<{ isEnabled: boolean }> = ({ isEnabled }) => {
    latest = useAsisPlanner({ enabled: isEnabled });
    return null;
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  activeRoots.push({ root, container });

  act(() => {
    root.render(React.createElement(Consumer, { isEnabled: enabled }));
  });

  return {
    get state(): UseAsisPlannerResult {
      if (!latest) throw new Error('Hook did not render');
      return latest;
    },
    rerender(nextEnabled: boolean) {
      act(() => {
        root.render(React.createElement(Consumer, { isEnabled: nextEnabled }));
      });
    },
    unmount() {
      const idx = activeRoots.findIndex((entry) => entry.root === root);
      if (idx !== -1) activeRoots.splice(idx, 1);
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

beforeEach(() => {
  installDomEnv('http://localhost:43123/planner?plan=plan-1');
});

afterEach(() => {
  restoreDomEnv();
});

describe('detectUnifiedPlannerMode', () => {
  test('matches the Asis origin, legacy routes, and ?plan=', () => {
    expect(detectUnifiedPlannerMode({ hostname: 'ASIS.LOCALHOST', pathname: '/', search: '' })).toBe(true);
    expect(detectUnifiedPlannerMode({ pathname: '/planner', search: '' })).toBe(true);
    expect(detectUnifiedPlannerMode({ pathname: '/planner/sub', search: '' })).toBe(true);
    expect(detectUnifiedPlannerMode({ pathname: '/', search: '?plan=abc' })).toBe(true);
    expect(detectUnifiedPlannerMode({ pathname: '/', search: '' })).toBe(false);
    expect(detectUnifiedPlannerMode({ pathname: '/', search: '?foo=bar' })).toBe(false);
  });

  test('recognizes a server-marked Planner page on a custom hostname', () => {
    installDomEnv('http://custom.localhost:43123/');
    expect(detectUnifiedPlannerMode()).toBe(false);
    const marker = document.createElement('meta');
    marker.name = 'asis-planner';
    marker.content = 'unified';
    document.head.appendChild(marker);
    expect(detectUnifiedPlannerMode()).toBe(true);
  });
});

describe('derivePlanBranches', () => {
  test('normalizes active plan branch with deduplicated project siblings and returns [] when branch is absent', () => {
    const planA = makePlan({
      id: 'plan-a',
      agentMeta: { branch: 'feat/f1', provider: 'gemini', worktreePath: '/wt/f1' },
    });
    const siblingMain = makePlan({
      id: 'plan-b',
      agentMeta: { branch: 'main', provider: 'codex', worktreePath: '/wt/main' },
    });
    const duplicateBranch = makePlan({
      id: 'plan-c',
      agentMeta: { branch: 'feat/f1', provider: 'claude' },
    });
    const otherProject = makePlan({
      id: 'plan-d',
      projectId: 'prj_0000000000000002',
      agentMeta: { branch: 'feat/other-project' },
    });
    const noBranch = makePlan({ id: 'plan-e', agentMeta: { provider: 'codex' } });

    expect(derivePlanBranches(planA, [planA, siblingMain, duplicateBranch, otherProject, noBranch])).toEqual([
      {
        id: 'prj_0000000000000001:feat/f1',
        name: 'feat/f1',
        isActive: true,
        isDefault: false,
        planId: 'plan-a',
        worktreePath: '/wt/f1',
        provider: 'gemini',
      },
      {
        id: 'prj_0000000000000001:main',
        name: 'main',
        isActive: false,
        isDefault: true,
        planId: 'plan-b',
        worktreePath: '/wt/main',
        provider: 'codex',
      },
    ]);

    expect(derivePlanBranches(noBranch, [planA, noBranch])).toEqual([]);
    expect(derivePlanBranches(null, [planA])).toEqual([]);
  });
});

describe('useAsisPlanner', () => {
  test('a follower catches up after initial URL selection and applies relayed mutations without opening SSE', async () => {
    let broadcast!: (data: unknown) => void;
    class LeaderChannel {
      onmessage: ((event: MessageEvent) => void) | null = null;
      constructor() {
        broadcast = data => this.onmessage?.({ data } as MessageEvent);
      }
      postMessage(message: { type: string }) {
        if (message.type === 'join') {
          queueMicrotask(() => broadcast({ type: 'leader', term: 'leader', connected: true }));
        }
      }
      close() { this.onmessage = null; }
    }
    defineGlobalValue('BroadcastChannel', LeaderChannel);
    defineGlobalValue('navigator', {
      locks: {
        request: (_name: string, options: LockOptions) => new Promise((_resolve, reject) => {
          options.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
      },
    });

    const requested = makePlan();
    const other = makePlan({ id: 'other', updatedAt: '2026-11-27T15:00:00.000Z' });
    const round = makeRound(requested.version, '# Requested plan');
    let finishInitial!: (response: Response) => void;
    const initial = new Promise<Response>(resolve => { finishInitial = resolve; });
    let plansReads = 0;
    g.fetch = async (input: RequestInfo | URL) => {
      switch (String(input)) {
        case '/api/planner/projects': return jsonResponse({ projects: [makeProject()] });
        case '/api/planner/plans': return ++plansReads === 1 ? initial : jsonResponse({ plans: [requested, other] });
        case '/api/planner/plans/plan-1':
          return jsonResponse({ plan: requested, currentRound: round, rounds: [makeRoundSummary(round)] });
        default: return jsonResponse({ error: 'not_found' }, 404);
      }
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks(4);
    expect(mounted.state.isConnectedSse).toBe(true);
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(plansReads).toBe(1);
    await act(async () => finishInitial(jsonResponse({ plans: [requested] })));
    await flushMicrotasks(6);
    expect(plansReads).toBe(2);
    expect(mounted.state.selectedPlanId).toBe(requested.id);
    expect(mounted.state.plans.map(plan => plan.id)).toContain(other.id);

    act(() => broadcast({
      type: 'frame', term: 'leader', name: 'plan.deleted', data: JSON.stringify({ planId: other.id }),
    }));
    expect(mounted.state.plans.map(plan => plan.id)).toEqual([requested.id]);
  });

  for (const [duringInitial, event] of [[false, 'plan.upserted'], [false, 'gate.opened'], [true, 'plan.upserted']] as const) {
    test(`loads a requested plan arriving via ${event} ${duringInitial ? 'during' : 'after'} the initial snapshot`, async () => {
      window.history.replaceState(null, '', '/planner?plan=plan-live');
      const plan = makePlan({ id: 'plan-live' });
      let release!: () => void;
      const initial = new Promise<void>(resolve => { release = resolve; });
      g.fetch = async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/projects')) return jsonResponse({ projects: [] });
        if (url.endsWith('/plans')) { if (duringInitial) await initial; return jsonResponse({ plans: [] }); }
        return jsonResponse({ plan, currentRound: makeRound(1, '# Arrived') });
      };
      const mounted = mountPlannerHook(true);
      await flushMicrotasks();
      if (!duringInitial) expect(mounted.state.missingPlanId).toBe('plan-live');
      await act(async () => FakeEventSource.instances[0]!.emitNamed(event, { plan }));
      if (duringInitial) release();
      await flushMicrotasks(8);
      expect(mounted.state.selectedPlanDetail?.plan.id).toBe('plan-live');
      expect(mounted.state.missingPlanId).toBeNull();
      expect(window.location.search).toBe('?plan=plan-live');
    });
  }

  test('keeps a missing URL plan when the workspace is empty and a gate arrives', async () => {
    window.history.replaceState(null, '', '/planner?plan=missing-id');
    g.fetch = async (input: RequestInfo | URL) => String(input).endsWith('/projects')
      ? jsonResponse({ projects: [] }) : jsonResponse({ plans: [] });
    const mounted = mountPlannerHook(true);
    await flushMicrotasks();
    const plan = makePlan();
    await act(async () => FakeEventSource.instances[0]!.emitNamed('plan.upserted', { plan }));
    expect(mounted.state.selectedPlanId).toBe('missing-id');
    expect(mounted.state.missingPlanId).toBe('missing-id');
    expect(window.location.search).toBe('?plan=missing-id');
  });

  test('keeps an unknown URL plan selected until the user chooses a plan', async () => {
    window.history.replaceState(null, '', '/planner?plan=missing-id');
    const plan = makePlan();
    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/projects')) return jsonResponse({ projects: [makeProject()] });
      if (url.endsWith('/plans')) return jsonResponse({ plans: [plan] });
      return jsonResponse({ plan, currentRound: makeRound(1, '# Chosen') });
    };
    const mounted = mountPlannerHook(true);
    await flushMicrotasks();
    expect(mounted.state.missingPlanId).toBe('missing-id');
    expect(mounted.state.selectedPlanDetail).toBeNull();
    expect(window.location.search).toBe('?plan=missing-id');
    await act(async () => mounted.state.selectPlan(plan.id));
    expect(mounted.state.missingPlanId).toBeNull();
    expect(window.location.search).toBe(`?plan=${plan.id}`);
  });

  test('adopting a superseded gate loads the destination of the newly reviewed round', async () => {
    const v1 = makePlan({ version: 1, activeGateId: 'gate-v1' });
    const v2 = { ...v1, version: 2, activeGateId: 'gate-v2' };
    const round1 = makeRound(1, '# Original');
    const round2 = makeRound(2, '# Revised');
    let superseded = false;
    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/projects')) return jsonResponse({ projects: [makeProject()] });
      if (url.endsWith('/plans')) return jsonResponse({ plans: [v1] });
      if (url.endsWith('/gate-v1/decision')) {
        superseded = true;
        return jsonResponse({ error: 'gate_superseded', plan: v2, currentRound: round2 }, 409);
      }
      if (url.endsWith('/rounds/1')) return jsonResponse({ round: round1 });
      const plan = superseded ? v2 : v1;
      return jsonResponse({
        plan,
        currentRound: superseded ? round2 : round1,
        feedbackTarget: { kind: 'gate', gateId: plan.activeGateId, version: plan.version },
      });
    };
    const mounted = mountPlannerHook(true);
    await flushMicrotasks();
    await act(async () => {
      expect(await mounted.state.submitDecision({ approved: true })).toMatchObject({
        ok: false, conflict409: true, error: 'gate_superseded',
      });
    });
    expect(mounted.state.selectedPlanDetail?.feedbackTarget).toEqual({ kind: 'gate', gateId: 'gate-v1', version: 1 });
    await act(async () => mounted.state.adoptLatestAfterConflict());
    expect(mounted.state.conflict409).toBeNull();
    expect(mounted.state.selectedPlanDetail).toMatchObject({
      currentRound: round2,
      feedbackTarget: { kind: 'gate', gateId: 'gate-v2', version: 2 },
    });
  });

  test('gate and binding events update only the destination of the round being reviewed', async () => {
    let plan = makePlan({ version: 1, activeGateId: 'gate-v1' });
    let feedbackTarget: PlanFeedbackTarget = { kind: 'gate', gateId: 'gate-v1', version: 1 };
    let detailReads = 0;
    const round1 = makeRound(1, '# Original');
    const round2 = makeRound(2, '# Revised');
    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/projects')) return jsonResponse({ projects: [makeProject()] });
      if (url.endsWith('/plans')) return jsonResponse({ plans: [plan] });
      detailReads++;
      return jsonResponse({ plan, currentRound: plan.version === 1 ? round1 : round2, feedbackTarget });
    };
    const mounted = mountPlannerHook(true);
    await flushMicrotasks();
    const es = FakeEventSource.instances[0]!;

    plan = { ...plan, status: 'active', activeGateId: null };
    feedbackTarget = { kind: 'stored' };
    await act(async () => es.emitNamed('gate.orphaned', { plan, gate: { gateId: 'gate-v1' } }));
    expect(mounted.state.selectedPlanDetail?.feedbackTarget).toEqual(feedbackTarget);

    plan = { ...plan, latestThreadBinding: 't3:thread-1' };
    feedbackTarget = { kind: 't3_thread', threadId: 'thread-1', label: 'Thread 1', reachable: true };
    await act(async () => es.emitNamed('plan.updated', { plan }));
    expect(mounted.state.selectedPlanDetail?.feedbackTarget).toEqual(feedbackTarget);

    const reviewingTarget = feedbackTarget;
    const readsThroughV1 = detailReads;
    plan = { ...plan, version: 2, activeGateId: 'gate-v2', status: 'waiting' };
    feedbackTarget = { kind: 'gate', gateId: 'gate-v2', version: 2 };
    await act(async () => es.emitNamed('gate.opened', { plan, gate: { gateId: 'gate-v2' } }));
    expect(detailReads).toBe(readsThroughV1);
    expect(mounted.state.incomingUpdate).toMatchObject({ viewingVersion: 1, latestVersion: 2 });
    expect(mounted.state.selectedPlanDetail).toMatchObject({ currentRound: round1, feedbackTarget: reviewingTarget });
  });

  test('refresh removes deleted plans and preserves an SSE insertion that raced the list fetch', async () => {
    const selected = makePlan({ version: 1 });
    const deleted = makePlan({ id: 'deleted' });
    const inserted = makePlan({ id: 'inserted' });
    const refreshResponse = Promise.withResolvers<Response>();
    let listReads = 0;
    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/projects')) return jsonResponse({ projects: [makeProject()] });
      if (url.endsWith('/plans')) {
        listReads++;
        if (listReads === 1) return jsonResponse({ plans: [selected, deleted] });
        if (listReads === 2) return refreshResponse.promise;
        return jsonResponse({ plans: [selected] });
      }
      return jsonResponse({ plan: selected, currentRound: makeRound(1, '# Current') });
    };
    const mounted = mountPlannerHook(true);
    await flushMicrotasks();
    expect(mounted.state.plans.map(({ id }) => id)).toContain(deleted.id);
    await act(async () => {
      const refresh = mounted.state.refresh();
      expect(listReads).toBe(2);
      FakeEventSource.instances[0]!.emitNamed('plan.upserted', { plan: inserted });
      refreshResponse.resolve(jsonResponse({ plans: [selected] }));
      await refresh;
    });
    expect(new Set(mounted.state.plans.map(({ id }) => id))).toEqual(new Set([selected.id, inserted.id]));

    await act(async () => mounted.state.refresh());
    expect(mounted.state.plans.map(({ id }) => id)).toEqual([selected.id]);
  });

  test('deleting the selected plan loads the next plan and clears the URL after deleting the last', async () => {
    const first = makePlan({ version: 1 });
    const second = makePlan({ id: 'next plan', version: 1 });
    const plans = new Map([first, second].map((plan) => [plan.id, plan]));
    const deletions: string[] = [];
    g.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/projects')) return jsonResponse({ projects: [makeProject()] });
      if (url.endsWith('/plans')) return jsonResponse({ plans: [...plans.values()] });
      const id = decodeURIComponent(url.split('/').at(-1)!);
      const plan = plans.get(id);
      if (init?.method === 'DELETE') {
        deletions.push(url);
        if (!plan) return jsonResponse({ error: 'plan_not_found' }, 404);
        if (id === second.id) return jsonResponse({ error: 'storage unavailable' }, 500);
        plans.delete(id);
        return jsonResponse({ ok: true, planId: id, plan });
      }
      return jsonResponse({ plan, currentRound: makeRound(1, '# Current') });
    };
    const mounted = mountPlannerHook(true);
    await flushMicrotasks();
    await act(async () => expect(await mounted.state.deletePlan(first.id)).toBe(true));
    await flushMicrotasks();
    expect(mounted.state.plans).toEqual([second]);
    expect(mounted.state.selectedPlanId).toBe(second.id);
    expect(mounted.state.selectedPlanDetail?.plan.id).toBe(second.id);
    expect(window.location.search).toBe('?plan=next+plan');
    await act(async () => expect(await mounted.state.deletePlan(second.id)).toBe(false));
    expect(mounted.state.error).toBe('storage unavailable');
    expect(mounted.state.selectedPlanId).toBe(second.id);
    // Another client already removed this plan.
    plans.delete(second.id);
    await act(async () => expect(await mounted.state.deletePlan(second.id)).toBe(true));
    expect(mounted.state.error).toBeNull();
    expect(mounted.state.selectedPlanId).toBeNull();
    expect(mounted.state.selectedPlanDetail).toBeNull();
    expect(mounted.state.plans).toEqual([]);
    expect(window.location.search).toBe('');
    expect(deletions).toEqual([
      '/api/planner/plans/plan-1',
      '/api/planner/plans/next%20plan',
      '/api/planner/plans/next%20plan',
    ]);
  });

  test('live deletion drops notifications and banners without reviving a stale workspace response', async () => {
    const selected = makePlan({ version: 1 });
    const notified = makePlan({ id: 'notified', version: 1, activeGateId: null, status: 'active' });
    const fallback = makePlan({ id: 'fallback', version: 1, activeGateId: null, status: 'approved' });
    const newest = { ...selected, version: 2, activeGateId: 'next-gate' };
    const staleList = Promise.withResolvers<Response>();
    const stalePatch = Promise.withResolvers<Response>();
    let listReads = 0;
    g.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/projects')) return jsonResponse({ projects: [makeProject()] });
      if (url.endsWith('/plans')) {
        return ++listReads === 1 ? jsonResponse({ plans: [selected, notified, fallback] }) : staleList.promise;
      }
      if (init?.method === 'PATCH') return stalePatch.promise;
      const plan = url.endsWith(fallback.id) ? fallback : selected;
      return jsonResponse({ plan, currentRound: makeRound(1, '# Current') });
    };
    const mounted = mountPlannerHook(true);
    await flushMicrotasks();
    const es = FakeEventSource.instances[0]!;
    await act(async () => {
      es.emitNamed('plan.upserted', { plan: newest });
      es.emitNamed('gate.opened', {
        plan: { ...notified, activeGateId: 'new-notification', status: 'waiting' },
        gate: { gateId: 'new-notification' },
      });
    });
    expect(mounted.state.incomingUpdate?.latestVersion).toBe(2);
    expect(mounted.state.incomingNotifications.map((item) => item.planId)).toEqual([notified.id]);

    await act(async () => {
      const refresh = mounted.state.refresh();
      const patch = mounted.state.updatePlan(selected.id, { title: 'Pending rename' });
      es.emitNamed('plan.deleted', { planId: notified.id, plan: notified });
      es.emitNamed('plan.deleted', { planId: selected.id, plan: newest });
      staleList.resolve(jsonResponse({ plans: [selected, notified, fallback] }));
      stalePatch.resolve(jsonResponse({ plan: { ...newest, title: 'Pending rename' } }));
      await Promise.all([refresh, patch]);
    });
    expect(mounted.state.plans.map((plan) => plan.id)).toEqual([fallback.id]);
    expect(mounted.state.selectedPlanDetail?.plan.id).toBe(fallback.id);
    expect(mounted.state.incomingNotifications).toEqual([]);
    expect(mounted.state.incomingUpdate).toBeNull();
    await act(async () => es.emitNamed('plan.deleted', { planId: fallback.id, plan: fallback }));
    expect(mounted.state.selectedPlanId).toBeNull();
    expect(mounted.state.selectedPlanDetail).toBeNull();
  });

  test('feedback posts an idempotent intention and retains the reviewed round on superseded gate', async () => {
    const plan = makePlan({ id: 'plan-1', version: 1 });
    const newer = makePlan({ id: 'plan-1', version: 2, updatedAt: '2026-11-27T12:00:00.000Z' });
    const round = makeRound(1, '# v1');
    let body: Record<string, unknown> | undefined;
    g.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [plan] });
      if (url === '/api/planner/plans/plan-1') return jsonResponse({ plan, currentRound: round, rounds: [makeRoundSummary(round)], roundSnapshots: [{ version: 1, plan: '# v1', round: null }], feedbackHistory: [{ id: 'f1', version: 1, feedback: 'note', delivery: 'stored', createdAt: 'now' }] });
      if (url.endsWith('/feedback')) {
        body = JSON.parse(String(init?.body));
        return jsonResponse({ error: 'gate_superseded', plan: newer, currentRound: makeRound(2, '# v2'), currentVersion: 2 }, 409);
      }
      return jsonResponse({}, 404);
    };
    const mounted = mountPlannerHook(true);
    await flushMicrotasks();
    let result: Awaited<ReturnType<UseAsisPlannerResult['submitFeedback']>> | undefined;
    await act(async () => { result = await mounted.state.submitFeedback({ feedback: 'notes', annotations: [], idempotencyKey: 'key-1' }); });
    expect(body).toEqual({ expectedVersion: 1, feedback: 'notes', annotations: [], idempotencyKey: 'key-1' });
    expect(result?.ok).toBe(false);
    expect(mounted.state.conflict409?.currentVersion).toBe(2);
    expect(mounted.state.selectedPlanDetail?.currentRound.version).toBe(1);
    expect(mounted.state.selectedPlanDetail?.roundSnapshots).toEqual([{ version: 1, plan: '# v1', round: null }]);
    expect(mounted.state.selectedPlanDetail?.feedbackHistory[0]?.feedback).toBe('note');
  });

  test('enabled: false performs no fetch and opens no EventSource', async () => {
    const calls: string[] = [];
    g.fetch = async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return jsonResponse({});
    };

    const mounted = mountPlannerHook(false);
    await flushMicrotasks();

    expect(mounted.state.isUnifiedMode).toBe(false);
    expect(mounted.state.isConnectedSse).toBe(false);
    expect(mounted.state.isLoading).toBe(false);
    expect(calls).toEqual([]);
    expect(FakeEventSource.instances).toHaveLength(0);
  });

  test('loads projects, plans, initial ?plan= detail with previousRound, and switches via selectPlan', async () => {
    const project = makeProject();
    const plan1 = makePlan({ id: 'plan-1', version: 2, updatedAt: '2026-11-27T11:00:00.000Z' });
    const plan2 = makePlan({
      id: 'plan-2',
      version: 3,
      title: 'Second Plan',
      updatedAt: '2026-11-27T12:00:00.000Z',
    });
    const p1r1 = makeRound(1, '# Plan 1 v1');
    const p1r2 = makeRound(2, '# Plan 1 v2');
    const p2r2 = makeRound(2, '# Plan 2 v2');
    const p2r3 = makeRound(3, '# Plan 2 v3');

    const requestedUrls: string[] = [];
    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [project] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [plan1, plan2] });
      if (url === '/api/planner/plans/plan-1') {
        return jsonResponse({
          plan: plan1,
          currentRound: p1r2,
          rounds: [makeRoundSummary(p1r1), makeRoundSummary(p1r2)],
        });
      }
      if (url === '/api/planner/plans/plan-1/rounds/1') return jsonResponse({ round: p1r1 });
      if (url === '/api/planner/plans/plan-2') {
        return jsonResponse({
          plan: plan2,
          currentRound: p2r3,
          rounds: [makeRoundSummary(makeRound(1, '# Plan 2 v1')), makeRoundSummary(p2r2), makeRoundSummary(p2r3)],
        });
      }
      if (url === '/api/planner/plans/plan-2/rounds/2') return jsonResponse({ round: p2r2 });
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks();

    expect(mounted.state.isUnifiedMode).toBe(true);
    expect(mounted.state.isLoading).toBe(false);
    expect(mounted.state.projects).toEqual([project]);
    expect(mounted.state.plans.map((p) => p.id)).toEqual(['plan-2', 'plan-1']);
    expect(mounted.state.selectedPlanId).toBe('plan-1');
    expect(window.location.pathname).toBe('/');
    expect(mounted.state.selectedPlanDetail?.currentRound.content).toBe('# Plan 1 v2');
    expect(mounted.state.selectedPlanDetail?.previousRound?.version).toBe(1);
    expect(mounted.state.selectedPlanDetail?.previousRound?.content).toBe('# Plan 1 v1');
    expect(requestedUrls).toContain('/api/planner/plans/plan-1/rounds/1');

    await act(async () => {
      await mounted.state.selectPlan('plan-2');
    });

    expect(mounted.state.selectedPlanId).toBe('plan-2');
    expect(mounted.state.selectedPlanDetail?.currentRound.version).toBe(3);
    expect(mounted.state.selectedPlanDetail?.previousRound?.version).toBe(2);
    expect(mounted.state.selectedPlanDetail?.previousRound?.content).toBe('# Plan 2 v2');
    expect(window.location.search).toBe('?plan=plan-2');

    const requestsBeforeSwitch = requestedUrls.length;
    act(() => { void mounted.state.selectPlan('plan-1'); });
    expect(mounted.state.selectedPlanDetail?.currentRound.content).toBe('# Plan 1 v2');
    expect(mounted.state.selectedPlanDetail?.previousRound?.content).toBe('# Plan 1 v1');
    expect(window.location.pathname + window.location.search).toBe('/?plan=plan-1');
    await flushMicrotasks();
    expect(requestedUrls).toHaveLength(requestsBeforeSwitch);
  });

  test('invalidates background plan details on SSE and reuses the previous round for an unchanged version', async () => {
    window.history.replaceState(null, '', '/planner/?plan=plan-1');
    let plan1 = makePlan({ id: 'plan-1', version: 2 });
    const plan2 = makePlan({ id: 'plan-2', version: 1 });
    const plan1Reads: string[] = [];
    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [plan1, plan2] });
      if (url === '/api/planner/plans/plan-2') return jsonResponse({ plan: plan2, currentRound: makeRound(1, '# Plan 2') });
      if (url.startsWith('/api/planner/plans/plan-1')) plan1Reads.push(url);
      if (url === '/api/planner/plans/plan-1') return jsonResponse({ plan: plan1, currentRound: makeRound(plan1.version, `# v${plan1.version}`) });
      if (url === '/api/planner/plans/plan-1/rounds/1') return jsonResponse({ round: makeRound(1, '# v1') });
      if (url === '/api/planner/plans/plan-1/rounds/2') return jsonResponse({ round: makeRound(2, '# v2') });
      return jsonResponse({ error: 'not_found' }, 404);
    };
    const mounted = mountPlannerHook(true);
    await flushMicrotasks();
    expect(window.location.pathname).toBe('/');
    const select = (id: string) => act(async () => { await mounted.state.selectPlan(id); });
    const es = FakeEventSource.instances[0]!;

    await select('plan-2');
    plan1 = { ...plan1, version: 3, updatedAt: '2026-11-27T16:00:00.000Z' };
    act(() => { es.emitNamed('plan.upserted', { plan: plan1 }); });
    plan1Reads.length = 0;
    await select('plan-1');
    expect(mounted.state.selectedPlanDetail?.currentRound.content).toBe('# v3');
    expect(mounted.state.selectedPlanDetail?.previousRound?.content).toBe('# v2');
    expect(plan1Reads).toEqual(['/api/planner/plans/plan-1', '/api/planner/plans/plan-1/rounds/2']);

    await select('plan-2');
    // An event can change metadata without changing the version or timestamp.
    plan1 = { ...plan1, title: 'Renamed plan' };
    act(() => { es.emitNamed('plan.updated', { plan: plan1 }); });
    plan1Reads.length = 0;
    await select('plan-1');
    expect(mounted.state.selectedPlanDetail?.plan.title).toBe('Renamed plan');
    expect(mounted.state.selectedPlanDetail?.previousRound?.content).toBe('# v2');
    expect(plan1Reads).toEqual(['/api/planner/plans/plan-1']);
  });

  test('a gate resolved during selection cannot be restored by a delayed response for the same round', async () => {
    const plan1 = makePlan({ id: 'plan-1', version: 1 });
    const plan2 = makePlan({ id: 'plan-2', version: 1 });
    const approved = { ...plan2, status: 'approved' as const, activeGateId: null };
    const round2 = makeRound(1, '# Plan 2');
    const oldResponse = Promise.withResolvers<Response>();
    let detailReads = 0;
    g.fetch = async (input: RequestInfo | URL) => {
      switch (String(input)) {
        case '/api/planner/projects': return jsonResponse({ projects: [] });
        case '/api/planner/plans': return jsonResponse({ plans: [plan1, plan2] });
        case '/api/planner/plans/plan-1': return jsonResponse({ plan: plan1, currentRound: makeRound(1, '# Plan 1') });
        case '/api/planner/plans/plan-2':
          return ++detailReads === 1 ? oldResponse.promise : jsonResponse({ plan: approved, currentRound: round2 });
        default: return jsonResponse({ error: 'not_found' }, 404);
      }
    };
    const mounted = mountPlannerHook(true);
    await flushMicrotasks();
    await act(async () => {
      const selection = mounted.state.selectPlan('plan-2');
      FakeEventSource.instances[0]!.emitNamed('gate.resolved', { plan: approved, gate: { gateId: plan2.activeGateId } });
      oldResponse.resolve(jsonResponse({ plan: plan2, currentRound: round2 }));
      await selection;
    });
    expect(mounted.state.selectedPlanDetail?.plan).toMatchObject({ id: plan2.id, status: 'approved', activeGateId: null });
    expect(detailReads).toBe(2);
  });

  test('updatePlan sends PATCH /api/planner/plans/:id and syncs plans, detail, and projects', async () => {
    const plan1 = makePlan({ id: 'plan-1', version: 1, title: 'Old Title', pinned: false });
    const patchedPlan = { ...plan1, title: 'Renamed Plan', pinned: true, updatedAt: '2026-11-27T12:30:00.000Z' };
    const r1 = makeRound(1, '# V1');
    let projectsCalls = 0;
    const patchPayloads: Array<{ url: string; method?: string; body?: string }> = [];

    g.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/planner/projects') {
        projectsCalls += 1;
        return jsonResponse({ projects: [makeProject({ planCount: 1 })] });
      }
      if (url === '/api/planner/plans') return jsonResponse({ plans: [plan1] });
      if (url === '/api/planner/plans/plan-1' && init?.method === 'PATCH') {
        patchPayloads.push({ url, method: init.method, body: String(init.body) });
        return jsonResponse({ plan: patchedPlan });
      }
      if (url === '/api/planner/plans/plan-1') {
        return jsonResponse({ plan: plan1, currentRound: r1, rounds: [makeRoundSummary(r1)] });
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks();

    let updated: PlannerPlanDto | null = null;
    await act(async () => {
      updated = await mounted.state.updatePlan('plan-1', { pinned: true, title: 'Renamed Plan' });
    });

    expect(patchPayloads).toEqual([
      {
        url: '/api/planner/plans/plan-1',
        method: 'PATCH',
        body: JSON.stringify({ pinned: true, title: 'Renamed Plan' }),
      },
    ]);
    expect((updated as PlannerPlanDto | null)?.title).toBe('Renamed Plan');
    expect(mounted.state.plans[0]?.pinned).toBe(true);
    expect(mounted.state.selectedPlanDetail?.plan.title).toBe('Renamed Plan');
    expect(projectsCalls).toBeGreaterThanOrEqual(2);
  });

  test('submitDecision handles 409 version_conflict without overwriting currentRound, then adoptLatestAfterConflict adopts new version and previousRound', async () => {
    const planV1 = makePlan({ id: 'plan-1', version: 1, activeGateId: 'gate-v1' });
    const roundV1 = makeRound(1, '# Original v1');
    const planV2 = makePlan({
      id: 'plan-1',
      version: 2,
      activeGateId: 'gate-v2',
      updatedAt: '2026-11-27T12:00:00.000Z',
    });
    const roundV2 = makeRound(2, '# Updated v2');
    const approvedPlanV2 = { ...planV2, status: 'approved' as const, activeGateId: null };

    let planDetailReturnsV2 = false;
    const decisionCalls: Array<{ url: string; body: Record<string, unknown> }> = [];

    g.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [planV1] });
      if (url === '/api/planner/plans/plan-1') {
        if (planDetailReturnsV2) {
          return jsonResponse({
            plan: planV2,
            currentRound: roundV2,
            rounds: [makeRoundSummary(roundV1), makeRoundSummary(roundV2)],
          });
        }
        return jsonResponse({ plan: planV1, currentRound: roundV1, rounds: [makeRoundSummary(roundV1)] });
      }
      if (url === '/api/planner/plans/plan-1/rounds/1') return jsonResponse({ round: roundV1 });
      if (url === '/api/planner/gates/gate-v1/decision' && init?.method === 'POST') {
        decisionCalls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
        planDetailReturnsV2 = true;
        return jsonResponse(
          {
            error: 'version_conflict',
            expectedVersion: 1,
            currentVersion: 2,
            plan: planV2,
            currentRound: roundV2,
          },
          409,
        );
      }
      if (url === '/api/planner/gates/gate-v2/decision' && init?.method === 'POST') {
        decisionCalls.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
        return jsonResponse({
          ok: true,
          gateId: 'gate-v2',
          planId: 'plan-1',
          version: 2,
          approved: true,
          plan: approvedPlanV2,
        });
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks();

    let conflictRes: PlannerDecisionResult | undefined;
    await act(async () => {
      conflictRes = await mounted.state.submitDecision({ approved: true, feedback: 'LGTM' });
    });

    expect(conflictRes as PlannerDecisionResult | undefined).toEqual({
      ok: false,
      conflict409: true,
      error: 'version_conflict',
    });
    expect(decisionCalls[0]).toEqual({
      url: '/api/planner/gates/gate-v1/decision',
      body: { approved: true, expectedVersion: 1, feedback: 'LGTM' },
    });
    expect(mounted.state.conflict409).toEqual({
      expectedVersion: 1,
      currentVersion: 2,
      plan: planV2,
      currentRound: roundV2,
    });
    // Viewing round must stay on v1 until user adopts latest.
    expect(mounted.state.selectedPlanDetail?.currentRound.version).toBe(1);
    expect(mounted.state.selectedPlanDetail?.currentRound.content).toBe('# Original v1');

    await act(async () => {
      await mounted.state.adoptLatestAfterConflict();
    });

    expect(mounted.state.conflict409).toBeNull();
    expect(mounted.state.selectedPlanDetail?.currentRound.version).toBe(2);
    expect(mounted.state.selectedPlanDetail?.currentRound.content).toBe('# Updated v2');
    expect(mounted.state.selectedPlanDetail?.previousRound?.version).toBe(1);
    expect(mounted.state.selectedPlanDetail?.previousRound?.content).toBe('# Original v1');
    expect(mounted.state.selectedPlanDetail?.rounds.map((r) => r.version)).toEqual([1, 2]);

    let okRes: PlannerDecisionResult | undefined;
    await act(async () => {
      okRes = await mounted.state.submitDecision({ approved: true });
    });
    expect(okRes as PlannerDecisionResult | undefined).toEqual({ ok: true, plan: approvedPlanV2 });
    expect(mounted.state.selectedPlanDetail?.plan.status).toBe('approved');
    expect(mounted.state.selectedPlanDetail?.plan.activeGateId).toBeNull();
  });

  test('guarded adoption keeps the visible round when a draft starts during the GET', async () => {
    window.history.replaceState(null, '', '/planner?plan=plan-1');
    const planV1 = makePlan({ id: 'plan-1', version: 1 });
    const planV2 = makePlan({ id: 'plan-1', version: 2 });
    const roundV1 = makeRound(1, '# v1');
    const roundV2 = makeRound(2, '# v2');
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let loadingV2 = false;
    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [planV1] });
      if (url === '/api/planner/plans/plan-1/rounds/1') return jsonResponse({ round: roundV1 });
      if (url === '/api/planner/plans/plan-1') {
        if (loadingV2) { await gate; return jsonResponse({ plan: planV2, currentRound: roundV2 }); }
        return jsonResponse({ plan: planV1, currentRound: roundV1 });
      }
      return jsonResponse({}, 404);
    };
    const mounted = mountPlannerHook(true);
    await flushMicrotasks();
    loadingV2 = true;
    act(() => FakeEventSource.instances[0]!.emitNamed('plan.upserted', { type: 'plan.upserted', plan: planV2, isNewVersion: true, timestamp: 'now' }));
    let allowed = true;
    let promise!: Promise<boolean>;
    act(() => { promise = mounted.state.adoptLatestAfterConflict({ shouldApply: () => allowed }); });
    await flushMicrotasks();
    allowed = false;
    release();
    await act(async () => { expect(await promise).toBe(false); });
    expect(mounted.state.selectedPlanDetail?.currentRound.version).toBe(1);
    expect(mounted.state.incomingUpdate?.latestVersion).toBe(2);
  });

  test('SSE listens to named events, preserves viewing round on newer plan.upserted, and tears down cleanly on unmount', async () => {
    const planV1 = makePlan({ id: 'plan-1', version: 1, title: 'Initial' });
    const roundV1 = makeRound(1, '# Viewing V1');

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [planV1] });
      if (url === '/api/planner/plans/plan-1') {
        return jsonResponse({ plan: planV1, currentRound: roundV1, rounds: [makeRoundSummary(roundV1)] });
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks();

    expect(FakeEventSource.instances).toHaveLength(1);
    const es = FakeEventSource.instances[0]!;
    expect(es.url).toMatch(/^\/api\/planner\/events\?tabId=[A-Za-z0-9_-]+&docId=[A-Za-z0-9_-]+&gen=\d+$/);
    expect(es.onmessage).toBeNull();

    act(() => {
      es.emitNamed('ready', { ok: true, plannerVersion: 1, timestamp: '2026-11-27T11:01:00.000Z' });
    });
    expect(mounted.state.isConnectedSse).toBe(true);

    // Same-version plan.updated updates metadata in place without triggering incomingUpdate.
    const renamedV1 = { ...planV1, title: 'Updated Via SSE', pinned: true };
    act(() => {
      es.emitNamed('plan.updated', {
        type: 'plan.updated',
        plan: renamedV1,
        timestamp: '2026-11-27T11:02:00.000Z',
      });
    });
    expect(mounted.state.plans[0]?.title).toBe('Updated Via SSE');
    expect(mounted.state.selectedPlanDetail?.plan.title).toBe('Updated Via SSE');
    expect(mounted.state.incomingUpdate).toBeNull();

    // Newer-version plan.upserted populates incomingUpdate without clobbering currentRound.
    const planV2 = { ...renamedV1, version: 2, updatedAt: '2026-11-27T11:05:00.000Z' };
    act(() => {
      es.emitNamed('plan.upserted', {
        type: 'plan.upserted',
        plan: planV2,
        isNewVersion: true,
        timestamp: '2026-11-27T11:05:00.000Z',
      });
    });
    expect(mounted.state.incomingUpdate).toEqual({
      viewingVersion: 1,
      latestVersion: 2,
      plan: planV2,
    });
    expect(mounted.state.selectedPlanDetail?.currentRound.version).toBe(1);
    expect(mounted.state.selectedPlanDetail?.currentRound.content).toBe('# Viewing V1');

    // Error transitioning to CLOSED sets isConnectedSse = false and schedules reconnect,
    // which must be cancelled cleanly on unmount.
    act(() => {
      es.emitError(FakeEventSource.CLOSED);
    });
    expect(mounted.state.isConnectedSse).toBe(false);
    expect(es.closed).toBe(true);

    const instanceCountBeforeUnmount = FakeEventSource.instances.length;
    mounted.unmount();

    // Wait briefly to confirm coalesced project timer was cancelled and no extra EventSource opened.
    await Bun.sleep(80);
    expect(FakeEventSource.instances.length).toBe(instanceCountBeforeUnmount);
  });

  test('guards against selectPlan race conditions, auto-selects on first plan.upserted, and clears incomingUpdate on refresh', async () => {
    window.history.replaceState(null, '', '/planner');
    const planA = makePlan({ id: 'plan-a', version: 1, title: 'Plan A' });
    const planB = makePlan({ id: 'plan-b', version: 1, title: 'Plan B' });
    const roundA1 = makeRound(1, '# Plan A v1');
    const roundA2 = makeRound(2, '# Plan A v2');
    const roundB1 = makeRound(1, '# Plan B v1');

    let plansList: PlannerPlanDto[] = [];
    let planAVersion = 1;
    let resolveSlowA: (() => void) | null = null;
    const slowAGate = new Promise<void>((resolve) => {
      resolveSlowA = resolve;
    });
    let delayNextPlanA = false;

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: plansList });
      if (url === '/api/planner/plans/plan-a') {
        if (delayNextPlanA) {
          delayNextPlanA = false;
          await slowAGate;
        }
        const plan = planAVersion === 1 ? planA : { ...planA, version: 2 };
        const round = planAVersion === 1 ? roundA1 : roundA2;
        return jsonResponse({
          plan,
          currentRound: round,
          rounds: planAVersion === 1 ? [makeRoundSummary(roundA1)] : [makeRoundSummary(roundA1), makeRoundSummary(roundA2)],
        });
      }
      if (url === '/api/planner/plans/plan-a/rounds/1') return jsonResponse({ round: roundA1 });
      if (url === '/api/planner/plans/plan-b') {
        return jsonResponse({
          plan: planB,
          currentRound: roundB1,
          rounds: [makeRoundSummary(roundB1)],
        });
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks();
    expect(mounted.state.selectedPlanId).toBeNull();

    // When no plan is selected yet, plan.upserted auto-selects it.
    plansList = [planA, planB];
    const es = FakeEventSource.instances[0]!;
    act(() => {
      es.emitNamed('plan.upserted', { type: 'plan.upserted', plan: planA, isNewVersion: true, timestamp: '2026-11-27T11:10:00.000Z' });
    });
    await flushMicrotasks();
    expect(mounted.state.selectedPlanId).toBe('plan-a');
    expect(mounted.state.selectedPlanDetail?.currentRound.content).toBe('# Plan A v1');

    // A refresh preserves the reviewed round until the user explicitly adopts v2.
    planAVersion = 2;
    const planAv2 = { ...planA, version: 2, updatedAt: '2026-11-27T11:20:00.000Z' };
    plansList = [planAv2, planB];
    act(() => {
      es.emitNamed('plan.upserted', { type: 'plan.upserted', plan: planAv2, isNewVersion: true, timestamp: '2026-11-27T11:20:00.000Z' });
    });
    expect(mounted.state.incomingUpdate?.latestVersion).toBe(2);
    await act(async () => {
      await mounted.state.refresh();
    });
    expect(mounted.state.incomingUpdate?.latestVersion).toBe(2);
    expect(mounted.state.selectedPlanDetail?.currentRound.version).toBe(1);
    await act(async () => { await mounted.state.adoptLatestAfterConflict(); });
    expect(mounted.state.selectedPlanDetail?.currentRound.version).toBe(2);
    expect(mounted.state.selectedPlanDetail?.previousRound?.version).toBe(1);

    // Out-of-order selectPlan race: slow plan-a followed by fast plan-b keeps plan-b.
    act(() => { es.emitNamed('plan.upserted', { plan: planAv2 }); });
    delayNextPlanA = true;
    let pSlow!: Promise<void>;
    let pFast!: Promise<void>;
    await act(async () => {
      pSlow = mounted.state.selectPlan('plan-a');
      pFast = mounted.state.selectPlan('plan-b');
      await pFast;
      resolveSlowA?.();
      await pSlow;
    });

    expect(mounted.state.selectedPlanId).toBe('plan-b');
    expect(mounted.state.selectedPlanDetail?.plan.id).toBe('plan-b');
    expect(window.location.search).toBe('?plan=plan-b');
  });

  test('enqueues incomingNotifications on gate.opened for non-selected plan, deduplicates plan.upserted + gate.opened, and ignores selected plan', async () => {
    window.history.replaceState(null, '', '/planner?plan=plan-a');
    const planA = makePlan({
      id: 'plan-a',
      version: 1,
      title: 'Plan A',
      activeGateId: 'gate-a-1',
    });
    const planB = makePlan({
      id: 'plan-b',
      projectName: 'acme-app',
      version: 2,
      title: 'Plan B Review',
      status: 'waiting',
      activeGateId: 'gate-b-2',
      agentMeta: { provider: 'claude', branch: 'feat/notify' },
      updatedAt: '2026-11-27T12:00:00.000Z',
    });
    const roundA1 = makeRound(1, '# Plan A v1');

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [planA] });
      if (url === '/api/planner/plans/plan-a') {
        return jsonResponse({ plan: planA, currentRound: roundA1, rounds: [makeRoundSummary(roundA1)] });
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks();
    expect(mounted.state.selectedPlanId).toBe('plan-a');
    expect(mounted.state.incomingNotifications).toEqual([]);

    const es = FakeEventSource.instances[0]!;

    // gate.opened for the currently selected Plan A must NOT enqueue a notification.
    act(() => {
      es.emitNamed('gate.opened', {
        type: 'gate.opened',
        gate: {
          gateId: 'gate-a-2',
          planId: 'plan-a',
          version: 2,
          status: 'waiting',
          createdAt: '2026-11-27T12:01:00.000Z',
          agentMeta: { provider: 'codex' },
        },
        plan: { ...planA, version: 2, activeGateId: 'gate-a-2' },
        timestamp: '2026-11-27T12:01:00.000Z',
      });
    });
    expect(mounted.state.incomingNotifications).toEqual([]);

    // Consecutive plan.upserted + gate.opened for Plan B with same gateId -> exactly 1 entry, enriched with gate metadata.
    act(() => {
      es.emitNamed('plan.upserted', {
        type: 'plan.upserted',
        plan: planB,
        isNewVersion: true,
        timestamp: '2026-11-27T12:02:00.000Z',
      });
      es.emitNamed('gate.opened', {
        type: 'gate.opened',
        gate: {
          gateId: 'gate-b-2',
          planId: 'plan-b',
          version: 2,
          status: 'waiting',
          createdAt: '2026-11-27T12:02:00.500Z',
          agentMeta: { provider: 'gemini' },
        },
        plan: planB,
        timestamp: '2026-11-27T12:02:00.600Z',
      });
    });

    expect(mounted.state.incomingNotifications).toEqual([
      {
        id: 'gate-b-2',
        gateId: 'gate-b-2',
        planId: 'plan-b',
        projectName: 'acme-app',
        planTitle: 'Plan B Review',
        version: 2,
        provider: 'gemini',
        createdAt: '2026-11-27T12:02:00.500Z',
      },
    ]);

    // Standalone gate.opened for Plan C (without prior plan.upserted) also enqueues cleanly.
    const planC = makePlan({
      id: 'plan-c',
      projectName: 'asis',
      version: 3,
      title: 'Plan C',
      status: 'waiting',
      activeGateId: 'gate-c-3',
      agentMeta: { provider: 'codex' },
    });
    act(() => {
      es.emitNamed('gate.opened', {
        type: 'gate.opened',
        gate: {
          gateId: 'gate-c-3',
          planId: 'plan-c',
          version: 3,
          status: 'waiting',
          createdAt: '2026-11-27T12:03:00.000Z',
        },
        plan: planC,
        timestamp: '2026-11-27T12:03:00.100Z',
      });
    });

    expect(mounted.state.incomingNotifications).toHaveLength(2);
    expect(mounted.state.incomingNotifications[1]).toEqual({
      id: 'gate-c-3',
      gateId: 'gate-c-3',
      planId: 'plan-c',
      projectName: 'asis',
      planTitle: 'Plan C',
      version: 3,
      provider: 'codex',
      createdAt: '2026-11-27T12:03:00.000Z',
    });
  });

  test('removes notifications on gate.resolved, gate.orphaned, dismissNotification, and openNotificationPlan', async () => {
    window.history.replaceState(null, '', '/planner?plan=plan-a');
    const planA = makePlan({ id: 'plan-a', version: 1, title: 'Plan A', activeGateId: 'gate-a-1' });
    const planB = makePlan({ id: 'plan-b', version: 1, title: 'Plan B', activeGateId: 'gate-b-1' });
    const planC = makePlan({ id: 'plan-c', version: 1, title: 'Plan C', activeGateId: 'gate-c-1' });
    const planD = makePlan({ id: 'plan-d', version: 1, title: 'Plan D', activeGateId: 'gate-d-1' });
    const planE = makePlan({ id: 'plan-e', version: 1, title: 'Plan E', activeGateId: 'gate-e-1' });
    const roundA1 = makeRound(1, '# Plan A v1');
    const roundB1 = makeRound(1, '# Plan B v1');

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [planA] });
      if (url === '/api/planner/plans/plan-a') {
        return jsonResponse({ plan: planA, currentRound: roundA1, rounds: [makeRoundSummary(roundA1)] });
      }
      if (url === '/api/planner/plans/plan-b') {
        return jsonResponse({ plan: planB, currentRound: roundB1, rounds: [makeRoundSummary(roundB1)] });
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks();
    const es = FakeEventSource.instances[0]!;

    // Enqueue notifications for B, C, D, E.
    act(() => {
      for (const plan of [planB, planC, planD, planE]) {
        es.emitNamed('gate.opened', {
          type: 'gate.opened',
          gate: {
            gateId: plan.activeGateId!,
            planId: plan.id,
            version: plan.version,
            status: 'waiting',
            createdAt: '2026-11-27T12:10:00.000Z',
          },
          plan,
          timestamp: '2026-11-27T12:10:00.000Z',
        });
      }
    });
    expect(mounted.state.incomingNotifications.map((n) => n.gateId)).toEqual([
      'gate-b-1',
      'gate-c-1',
      'gate-d-1',
      'gate-e-1',
    ]);

    // gate.resolved removes Plan C notification.
    act(() => {
      es.emitNamed('gate.resolved', {
        type: 'gate.resolved',
        gate: { gateId: 'gate-c-1', planId: 'plan-c', version: 1, status: 'approved', createdAt: '2026-11-27T12:10:00.000Z' },
        plan: { ...planC, status: 'approved', activeGateId: null },
        timestamp: '2026-11-27T12:11:00.000Z',
      });
    });
    expect(mounted.state.incomingNotifications.map((n) => n.gateId)).toEqual([
      'gate-b-1',
      'gate-d-1',
      'gate-e-1',
    ]);

    // gate.orphaned removes Plan D notification.
    act(() => {
      es.emitNamed('gate.orphaned', {
        type: 'gate.orphaned',
        gate: { gateId: 'gate-d-1', planId: 'plan-d', version: 1, status: 'orphaned', createdAt: '2026-11-27T12:10:00.000Z' },
        plan: { ...planD, status: 'active', activeGateId: null },
        timestamp: '2026-11-27T12:12:00.000Z',
      });
    });
    expect(mounted.state.incomingNotifications.map((n) => n.gateId)).toEqual([
      'gate-b-1',
      'gate-e-1',
    ]);

    // dismissNotification discards Plan E without changing selectedPlanId.
    act(() => {
      mounted.state.dismissNotification('gate-e-1');
    });
    expect(mounted.state.incomingNotifications.map((n) => n.gateId)).toEqual(['gate-b-1']);
    expect(mounted.state.selectedPlanId).toBe('plan-a');
    expect(window.location.search).toBe('?plan=plan-a');

    // openNotificationPlan selects Plan B, updates ?plan=, and discards its notification.
    await act(async () => {
      await mounted.state.openNotificationPlan('gate-b-1');
    });
    expect(mounted.state.selectedPlanId).toBe('plan-b');
    expect(mounted.state.selectedPlanDetail?.plan.id).toBe('plan-b');
    expect(window.location.search).toBe('?plan=plan-b');
    expect(mounted.state.incomingNotifications).toEqual([]);
  });

  test('syncs document.title with waiting plans count and restores previous title on unmount', async () => {
    document.title = 'Original Tab Title';
    window.history.replaceState(null, '', '/planner?plan=plan-a');

    const planA = makePlan({ id: 'plan-a', status: 'waiting', activeGateId: 'gate-a-1' });
    const planB = makePlan({ id: 'plan-b', status: 'waiting', activeGateId: 'gate-b-1' });
    const roundA1 = makeRound(1, '# Plan A v1');

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject({ waitingCount: 2 })] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [planA, planB] });
      if (url === '/api/planner/plans/plan-a') {
        return jsonResponse({ plan: planA, currentRound: roundA1, rounds: [makeRoundSummary(roundA1)] });
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks();

    expect(document.title).toBe('(2) Asis');

    const es = FakeEventSource.instances[0]!;

    // One waiting plan resolves -> (1) Asis.
    act(() => {
      es.emitNamed('gate.resolved', {
        type: 'gate.resolved',
        gate: { gateId: 'gate-b-1', planId: 'plan-b', version: 1, status: 'approved', createdAt: '2026-11-27T12:10:00.000Z' },
        plan: { ...planB, status: 'approved', activeGateId: null },
        timestamp: '2026-11-27T12:11:00.000Z',
      });
    });
    expect(document.title).toBe('(1) Asis');

    // Last waiting plan resolves -> Asis.
    act(() => {
      es.emitNamed('gate.resolved', {
        type: 'gate.resolved',
        gate: { gateId: 'gate-a-1', planId: 'plan-a', version: 1, status: 'approved', createdAt: '2026-11-27T12:10:00.000Z' },
        plan: { ...planA, status: 'approved', activeGateId: null },
        timestamp: '2026-11-27T12:12:00.000Z',
      });
    });
    expect(document.title).toBe('Asis');

    // Unmount restores original title.
    mounted.unmount();
    expect(document.title).toBe('Original Tab Title');
  });

  test('H2 regression: SSE plan.upserted before initial GET /api/planner/plans resolves does not hijack ?plan=plan-a', async () => {
    window.history.replaceState(null, '', '/planner?plan=plan-a');
    const planA = makePlan({ id: 'plan-a', version: 1, title: 'Plan A', updatedAt: '2026-11-27T11:00:00.000Z' });
    const planB = makePlan({ id: 'plan-b', version: 1, title: 'Plan B', updatedAt: '2026-11-27T12:00:00.000Z' });
    const roundA1 = makeRound(1, '# Plan A v1');
    const roundB1 = makeRound(1, '# Plan B v1');

    let resolvePlans!: () => void;
    const plansGate = new Promise<void>((resolve) => {
      resolvePlans = resolve;
    });

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') {
        await plansGate;
        return jsonResponse({ plans: [planA, planB] });
      }
      if (url === '/api/planner/plans/plan-a') {
        return jsonResponse({ plan: planA, currentRound: roundA1, rounds: [makeRoundSummary(roundA1)] });
      }
      if (url === '/api/planner/plans/plan-b') {
        return jsonResponse({ plan: planB, currentRound: roundB1, rounds: [makeRoundSummary(roundB1)] });
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks(2);

    // Initial load is still in flight; SSE delivers plan-b before GET /api/planner/plans resolves.
    const es = FakeEventSource.instances[0]!;
    act(() => {
      es.emitNamed('plan.upserted', {
        type: 'plan.upserted',
        plan: planB,
        isNewVersion: true,
        timestamp: '2026-11-27T12:01:00.000Z',
      });
    });
    await flushMicrotasks(2);

    expect(mounted.state.selectedPlanId).toBeNull();
    expect(window.location.search).toBe('?plan=plan-a');

    // Once initial load resolves, it honors the initially captured ?plan=plan-a.
    resolvePlans();
    await flushMicrotasks(6);

    expect(mounted.state.selectedPlanId).toBe('plan-a');
    expect(mounted.state.selectedPlanDetail?.plan.id).toBe('plan-a');
    expect(window.location.search).toBe('?plan=plan-a');
  });

  test('H3 regression: SSE for plan-b while selectPlan(plan-b) is in flight does not create false incomingUpdate against plan-a version', async () => {
    window.history.replaceState(null, '', '/planner?plan=plan-a');
    const planA = makePlan({ id: 'plan-a', version: 3, title: 'Plan A' });
    const planB = makePlan({ id: 'plan-b', version: 5, title: 'Plan B' });
    const roundA2 = makeRound(2, '# Plan A v2');
    const roundA3 = makeRound(3, '# Plan A v3');
    const roundB4 = makeRound(4, '# Plan B v4');
    const roundB5 = makeRound(5, '# Plan B v5');

    let resolvePlanB!: () => void;
    const planBGate = new Promise<void>((resolve) => {
      resolvePlanB = resolve;
    });

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [planA, planB] });
      if (url === '/api/planner/plans/plan-a') {
        return jsonResponse({
          plan: planA,
          currentRound: roundA3,
          rounds: [makeRoundSummary(roundA2), makeRoundSummary(roundA3)],
        });
      }
      if (url === '/api/planner/plans/plan-a/rounds/2') return jsonResponse({ round: roundA2 });
      if (url === '/api/planner/plans/plan-b') {
        await planBGate;
        return jsonResponse({
          plan: planB,
          currentRound: roundB5,
          rounds: [makeRoundSummary(roundB4), makeRoundSummary(roundB5)],
        });
      }
      if (url === '/api/planner/plans/plan-b/rounds/4') return jsonResponse({ round: roundB4 });
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks(6);
    expect(mounted.state.selectedPlanId).toBe('plan-a');
    expect(mounted.state.selectedPlanDetail?.currentRound.version).toBe(3);

    let selectPromise!: Promise<void>;
    act(() => {
      selectPromise = mounted.state.selectPlan('plan-b');
    });
    expect(mounted.state.selectedPlanId).toBe('plan-b');
    // Detail still shows plan-a (v3) while plan-b fetch is pending.
    expect(mounted.state.selectedPlanDetail?.plan.id).toBe('plan-a');

    const es = FakeEventSource.instances[0]!;
    act(() => {
      es.emitNamed('plan.upserted', {
        type: 'plan.upserted',
        plan: planB,
        isNewVersion: true,
        timestamp: '2026-11-27T12:15:00.000Z',
      });
    });

    // Must NOT emit a bogus incomingUpdate with viewingVersion: 3 from plan-a.
    expect(mounted.state.incomingUpdate).toBeNull();

    resolvePlanB();
    await act(async () => {
      await selectPromise;
    });

    expect(mounted.state.selectedPlanId).toBe('plan-b');
    expect(mounted.state.selectedPlanDetail?.plan.id).toBe('plan-b');
    expect(mounted.state.selectedPlanDetail?.currentRound.version).toBe(5);
    expect(mounted.state.incomingUpdate).toBeNull();
  });

  test('M1 regression: stale 409 from plan-a after switching to plan-b does not overlay conflict409 onto plan-b', async () => {
    window.history.replaceState(null, '', '/planner?plan=plan-a');
    const planA = makePlan({ id: 'plan-a', version: 1, activeGateId: 'gate-a-1' });
    const planAv2 = makePlan({ id: 'plan-a', version: 2, activeGateId: 'gate-a-2' });
    const planB = makePlan({ id: 'plan-b', version: 1, activeGateId: 'gate-b-1' });
    const roundA1 = makeRound(1, '# Plan A v1');
    const roundA2 = makeRound(2, '# Plan A v2');
    const roundB1 = makeRound(1, '# Plan B v1');

    let resolveDecisionA!: () => void;
    const decisionAGate = new Promise<void>((resolve) => {
      resolveDecisionA = resolve;
    });

    g.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [planA, planB] });
      if (url === '/api/planner/plans/plan-a') {
        return jsonResponse({ plan: planA, currentRound: roundA1, rounds: [makeRoundSummary(roundA1)] });
      }
      if (url === '/api/planner/plans/plan-b') {
        return jsonResponse({ plan: planB, currentRound: roundB1, rounds: [makeRoundSummary(roundB1)] });
      }
      if (url === '/api/planner/gates/gate-a-1/decision' && init?.method === 'POST') {
        await decisionAGate;
        return jsonResponse(
          {
            error: 'version_conflict',
            expectedVersion: 1,
            currentVersion: 2,
            plan: planAv2,
            currentRound: roundA2,
          },
          409,
        );
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks(6);
    expect(mounted.state.selectedPlanId).toBe('plan-a');

    let decisionPromise!: Promise<PlannerDecisionResult>;
    act(() => {
      decisionPromise = mounted.state.submitDecision({ approved: true });
    });

    // User switches to plan-b while plan-a's decision request is still in flight.
    await act(async () => {
      await mounted.state.selectPlan('plan-b');
    });
    expect(mounted.state.selectedPlanId).toBe('plan-b');

    // Now plan-a's decision responds 409 version_conflict.
    resolveDecisionA();
    let result!: PlannerDecisionResult;
    await act(async () => {
      result = await decisionPromise;
    });

    expect(result).toEqual({ ok: false, conflict409: true, error: 'version_conflict' });
    expect(mounted.state.selectedPlanId).toBe('plan-b');
    expect(mounted.state.conflict409).toBeNull();
  });

  test('M2 regression: adoptLatestAfterConflict preserves newer incomingUpdate arriving during previousRound fetch', async () => {
    window.history.replaceState(null, '', '/planner?plan=plan-1');
    const planV1 = makePlan({ id: 'plan-1', version: 1, activeGateId: 'gate-v1' });
    const planV2 = makePlan({ id: 'plan-1', version: 2, activeGateId: 'gate-v2', updatedAt: '2026-11-27T12:00:00.000Z' });
    const planV3 = makePlan({ id: 'plan-1', version: 3, activeGateId: 'gate-v3', updatedAt: '2026-11-27T12:05:00.000Z' });
    const roundV1 = makeRound(1, '# Plan v1');
    const roundV2 = makeRound(2, '# Plan v2');

    let resolvePrevRound!: () => void;
    const prevRoundGate = new Promise<void>((resolve) => {
      resolvePrevRound = resolve;
    });
    let planDetailV2 = false;

    g.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [planV1] });
      if (url === '/api/planner/plans/plan-1') {
        if (planDetailV2) {
          return jsonResponse({
            plan: planV2,
            currentRound: roundV2,
            rounds: [makeRoundSummary(roundV1), makeRoundSummary(roundV2)],
          });
        }
        return jsonResponse({ plan: planV1, currentRound: roundV1, rounds: [makeRoundSummary(roundV1)] });
      }
      if (url === '/api/planner/plans/plan-1/rounds/1') {
        await prevRoundGate;
        return jsonResponse({ round: roundV1 });
      }
      if (url === '/api/planner/gates/gate-v1/decision' && init?.method === 'POST') {
        planDetailV2 = true;
        return jsonResponse(
          {
            error: 'version_conflict',
            expectedVersion: 1,
            currentVersion: 2,
            plan: planV2,
            currentRound: roundV2,
          },
          409,
        );
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks(6);

    await act(async () => {
      await mounted.state.submitDecision({ approved: true });
    });
    expect(mounted.state.conflict409?.currentVersion).toBe(2);

    let adoptPromise!: Promise<void>;
    act(() => {
      adoptPromise = mounted.state.adoptLatestAfterConflict();
    });
    // Allow GET /api/planner/plans/plan-1 to finish so previousRound fetch is awaiting prevRoundGate.
    await flushMicrotasks(4);

    // While previousRound is in flight, SSE announces v3 of plan-1.
    const es = FakeEventSource.instances[0]!;
    act(() => {
      es.emitNamed('plan.upserted', {
        type: 'plan.upserted',
        plan: planV3,
        isNewVersion: true,
        timestamp: '2026-11-27T12:05:00.000Z',
      });
    });

    resolvePrevRound();
    await act(async () => {
      await adoptPromise;
    });

    expect(mounted.state.conflict409).toBeNull();
    expect(mounted.state.selectedPlanDetail?.currentRound.version).toBe(2);
    expect(mounted.state.selectedPlanDetail?.previousRound?.version).toBe(1);
    expect(mounted.state.incomingUpdate).toEqual({
      viewingVersion: 2,
      latestVersion: 3,
      plan: planV3,
    });
    expect(mounted.state.plans.find((item) => item.id === 'plan-1')?.version).toBe(3);
  });

  test('L2 regression: gate.opened replaces prior notification for same planId and SSE reconnect triggers resync refresh', async () => {
    window.history.replaceState(null, '', '/planner?plan=plan-a');
    const planA = makePlan({ id: 'plan-a', version: 1, title: 'Plan A', activeGateId: 'gate-a-1' });
    const planAv2 = makePlan({
      id: 'plan-a',
      version: 2,
      title: 'Plan A Resynced',
      activeGateId: 'gate-a-2',
      updatedAt: '2026-11-27T12:30:00.000Z',
    });
    const planB1 = makePlan({ id: 'plan-b', version: 1, title: 'Plan B', activeGateId: 'gate-b-1' });
    const planB2 = makePlan({
      id: 'plan-b',
      version: 2,
      title: 'Plan B v2',
      activeGateId: 'gate-b-2',
      updatedAt: '2026-11-27T12:20:00.000Z',
    });
    const roundA1 = makeRound(1, '# Plan A v1');
    const roundA2 = makeRound(2, '# Plan A v2');

    let plansFetchCount = 0;
    let serveResynced = false;

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') {
        plansFetchCount += 1;
        return jsonResponse({ plans: serveResynced ? [planAv2, planB2] : [planA, planB1] });
      }
      if (url === '/api/planner/plans/plan-a') {
        if (serveResynced) {
          return jsonResponse({
            plan: planAv2,
            currentRound: roundA2,
            rounds: [makeRoundSummary(roundA1), makeRoundSummary(roundA2)],
          });
        }
        return jsonResponse({ plan: planA, currentRound: roundA1, rounds: [makeRoundSummary(roundA1)] });
      }
      if (url === '/api/planner/plans/plan-a/rounds/1') return jsonResponse({ round: roundA1 });
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const capturedReconnectCallbacks: Array<() => void> = [];
    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      if (typeof delay === 'number' && delay >= 1_000) {
        capturedReconnectCallbacks.push(() => fn(...args));
        return 999_001 as unknown as ReturnType<typeof setTimeout>;
      }
      return origSetTimeout(fn, delay, ...args);
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((id?: ReturnType<typeof setTimeout>) => {
      if ((id as unknown as number) === 999_001) return;
      origClearTimeout(id);
    }) as typeof clearTimeout;

    try {
      const mounted = mountPlannerHook(true);
      await flushMicrotasks(6);
      expect(plansFetchCount).toBe(1);

      const es1 = FakeEventSource.instances[0]!;
      act(() => {
        es1.emitNamed('ready', { ok: true, plannerVersion: 1, timestamp: '2026-11-27T12:00:00.000Z' });
      });
      expect(mounted.state.isConnectedSse).toBe(true);
      // Initial ready does not trigger an extra resync refresh.
      expect(plansFetchCount).toBe(1);

      // Two gate.opened events for the same planId replace instead of accumulating duplicates.
      act(() => {
        es1.emitNamed('gate.opened', {
          type: 'gate.opened',
          gate: { gateId: 'gate-b-1', planId: 'plan-b', version: 1, status: 'waiting', createdAt: '2026-11-27T12:05:00.000Z' },
          plan: planB1,
          timestamp: '2026-11-27T12:05:00.000Z',
        });
        es1.emitNamed('gate.opened', {
          type: 'gate.opened',
          gate: { gateId: 'gate-b-2', planId: 'plan-b', version: 2, status: 'waiting', createdAt: '2026-11-27T12:10:00.000Z' },
          plan: planB2,
          timestamp: '2026-11-27T12:10:00.000Z',
        });
      });
      expect(mounted.state.incomingNotifications).toHaveLength(1);
      expect(mounted.state.incomingNotifications[0]?.gateId).toBe('gate-b-2');
      expect(mounted.state.incomingNotifications[0]?.version).toBe(2);

      // Simulate disconnect (onerror with CLOSED) followed by reconnect + ready.
      act(() => {
        es1.emitError(FakeEventSource.CLOSED);
      });
      expect(mounted.state.isConnectedSse).toBe(false);
      expect(capturedReconnectCallbacks).toHaveLength(1);

      serveResynced = true;
      act(() => {
        capturedReconnectCallbacks.shift()!();
      });
      expect(FakeEventSource.instances).toHaveLength(2);

      const es2 = FakeEventSource.instances[1]!;
      act(() => {
        es2.emitNamed('ready', { ok: true, plannerVersion: 1, timestamp: '2026-11-27T12:30:00.000Z' });
      });
      await flushMicrotasks(6);

      expect(mounted.state.isConnectedSse).toBe(true);
      expect(plansFetchCount).toBe(2);
      expect(mounted.state.selectedPlanDetail?.currentRound.version).toBe(1);
      expect(mounted.state.incomingUpdate?.latestVersion).toBe(2);
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
    }
  });

  test('prioritizes the first waiting plan with an active gate when opening /planner without ?plan= (even if an approved plan is newer)', async () => {
    window.history.replaceState(null, '', '/planner');

    const approvedNewer = makePlan({
      id: 'plan-approved-beta',
      title: 'Arquitectura Beta',
      status: 'approved',
      activeGateId: null,
      version: 2,
      updatedAt: '2026-11-27T15:00:00.000Z',
    });
    const waitingOlder = makePlan({
      id: 'plan-waiting-alpha',
      title: '🐙 Bloque 1',
      status: 'waiting',
      activeGateId: 'gate-alpha-1',
      version: 1,
      updatedAt: '2026-11-27T11:00:00.000Z',
    });
    const rApproved = makeRound(2, '# Arquitectura Beta v2');
    const rWaiting = makeRound(1, '# 🐙 Bloque 1 v1');

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [approvedNewer, waitingOlder] });
      if (url === '/api/planner/plans/plan-waiting-alpha') {
        return jsonResponse({
          plan: waitingOlder,
          currentRound: rWaiting,
          rounds: [makeRoundSummary(rWaiting)],
        });
      }
      if (url === '/api/planner/plans/plan-approved-beta') {
        return jsonResponse({
          plan: approvedNewer,
          currentRound: rApproved,
          rounds: [makeRoundSummary(rApproved)],
        });
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks();

    // plans[0] is still the newer approved plan, but default selection picks the waiting plan with active gate
    expect(mounted.state.plans.map((p) => p.id)).toEqual(['plan-approved-beta', 'plan-waiting-alpha']);
    expect(mounted.state.selectedPlanId).toBe('plan-waiting-alpha');
    expect(mounted.state.selectedPlanDetail?.plan.id).toBe('plan-waiting-alpha');
    expect(mounted.state.selectedPlanDetail?.plan.activeGateId).toBe('gate-alpha-1');
    expect(window.location.search).toBe('?plan=plan-waiting-alpha');
  });

  test('adoptLatestAfterConflict retries when a gate resolves during previousRound fetch without changing version', async () => {
    window.history.replaceState(null, '', '/?plan=plan-1');
    const planV1 = makePlan({ id: 'plan-1', version: 1, activeGateId: 'gate-v1', status: 'waiting' });
    const planV2Open = makePlan({
      id: 'plan-1',
      version: 2,
      activeGateId: 'gate-v2',
      status: 'waiting',
      updatedAt: '2026-11-27T12:00:00.000Z',
    });
    const planV2Resolved = makePlan({
      id: 'plan-1',
      version: 2,
      activeGateId: null,
      status: 'approved',
      updatedAt: '2026-11-27T12:01:00.000Z',
    });
    const roundV1 = makeRound(1, '# Plan v1');
    const roundV2 = makeRound(2, '# Plan v2');

    let resolvePrevRound!: () => void;
    const prevRoundGate = new Promise<void>((resolve) => {
      resolvePrevRound = resolve;
    });
    let phase: 'v1' | 'v2-open' | 'v2-resolved' = 'v1';
    let detailFetchesDuringAdoption = 0;

    g.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [planV1] });
      if (url === '/api/planner/plans/plan-1') {
        if (phase === 'v1') {
          return jsonResponse({
            plan: planV1,
            currentRound: roundV1,
            rounds: [makeRoundSummary(roundV1)],
            feedbackTarget: { kind: 'gate', gateId: 'gate-v1', version: 1 },
          });
        }
        detailFetchesDuringAdoption += 1;
        const plan = phase === 'v2-resolved' ? planV2Resolved : planV2Open;
        return jsonResponse({
          plan,
          currentRound: roundV2,
          rounds: [makeRoundSummary(roundV1), makeRoundSummary(roundV2)],
          feedbackTarget:
            phase === 'v2-resolved'
              ? { kind: 'stored' }
              : { kind: 'gate', gateId: 'gate-v2', version: 2 },
        });
      }
      if (url === '/api/planner/plans/plan-1/rounds/1') {
        await prevRoundGate;
        return jsonResponse({ round: roundV1 });
      }
      if (url === '/api/planner/gates/gate-v1/decision' && init?.method === 'POST') {
        phase = 'v2-open';
        return jsonResponse(
          {
            error: 'version_conflict',
            expectedVersion: 1,
            currentVersion: 2,
            plan: planV2Open,
            currentRound: roundV2,
          },
          409,
        );
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks(6);

    await act(async () => {
      await mounted.state.submitDecision({ approved: true });
    });
    expect(mounted.state.conflict409?.currentVersion).toBe(2);

    let adoptPromise!: Promise<void>;
    act(() => {
      adoptPromise = mounted.state.adoptLatestAfterConflict();
    });
    await flushMicrotasks(4);

    // While previousRound is still in flight, gate-v2 resolves without bumping the round version.
    phase = 'v2-resolved';
    const es = FakeEventSource.instances[0]!;
    act(() => {
      es.emitNamed('gate.resolved', {
        type: 'gate.resolved',
        gate: { gateId: 'gate-v2', planId: 'plan-1', version: 2, status: 'approved', createdAt: '2026-11-27T12:00:00.000Z' },
        plan: planV2Resolved,
        timestamp: '2026-11-27T12:01:00.000Z',
      });
    });

    resolvePrevRound();
    await act(async () => {
      await adoptPromise;
    });

    expect(detailFetchesDuringAdoption).toBe(2);
    expect(mounted.state.conflict409).toBeNull();
    expect(mounted.state.incomingUpdate).toBeNull();
    expect(mounted.state.selectedPlanDetail?.currentRound.version).toBe(2);
    expect(mounted.state.selectedPlanDetail?.plan.activeGateId).toBeNull();
    expect(mounted.state.selectedPlanDetail?.plan.status).toBe('approved');
    expect(mounted.state.selectedPlanDetail?.feedbackTarget).toEqual({ kind: 'stored' });
  });

  test('expired cached T3 plan renders immediately and refreshes reachability in the background', async () => {
    window.history.replaceState(null, '', '/?plan=plan-a');
    const planA = makePlan({
      id: 'plan-a',
      version: 1,
      status: 'approved',
      activeGateId: null,
      latestThreadBinding: 't3:thread-a',
    });
    const planB = makePlan({ id: 'plan-b', version: 1, status: 'approved', activeGateId: null });
    const roundA1 = makeRound(1, '# Plan A v1');
    const roundB1 = makeRound(1, '# Plan B v1');

    let now = 1_000;
    const origNow = Date.now;
    Date.now = () => now;
    let planAFetches = 0;
    const bgRefresh = Promise.withResolvers<Response>();

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [planA, planB] });
      if (url === '/api/planner/plans/plan-a') {
        planAFetches += 1;
        if (planAFetches === 1) {
          return jsonResponse({
            plan: planA,
            currentRound: roundA1,
            rounds: [makeRoundSummary(roundA1)],
            feedbackTarget: { kind: 't3_thread', threadId: 'thread-a', label: 'T3 · thread-a', reachable: true },
          });
        }
        return bgRefresh.promise;
      }
      if (url === '/api/planner/plans/plan-b') {
        return jsonResponse({
          plan: planB,
          currentRound: roundB1,
          rounds: [makeRoundSummary(roundB1)],
          feedbackTarget: { kind: 'stored' },
        });
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    try {
      const mounted = mountPlannerHook(true);
      await flushMicrotasks(6);
      expect(mounted.state.selectedPlanDetail?.feedbackTarget).toMatchObject({ kind: 't3_thread', reachable: true });
      expect(planAFetches).toBe(1);

      await act(async () => {
        await mounted.state.selectPlan('plan-b');
      });

      // Fresh switch back to A within TTL performs zero additional reads.
      now += 5_000;
      await act(async () => {
        await mounted.state.selectPlan('plan-a');
      });
      expect(planAFetches).toBe(1);

      await act(async () => {
        await mounted.state.selectPlan('plan-b');
      });

      // Past 30s TTL: switching back to A renders synchronously and refreshes reachability quietly.
      now += 31_000;
      await act(async () => {
        await mounted.state.selectPlan('plan-a');
      });
      expect(mounted.state.selectedPlanDetail?.plan.id).toBe('plan-a');
      expect(mounted.state.selectedPlanDetail?.currentRound.content).toBe('# Plan A v1');
      expect(mounted.state.selectedPlanDetail?.feedbackTarget).toMatchObject({ kind: 't3_thread', reachable: true });
      expect(planAFetches).toBe(2);

      bgRefresh.resolve(
        jsonResponse({
          plan: planA,
          currentRound: roundA1,
          rounds: [makeRoundSummary(roundA1)],
          feedbackTarget: { kind: 't3_thread', threadId: 'thread-a', label: 'T3 · thread-a', reachable: false },
        }),
      );
      await flushMicrotasks(6);
      expect(mounted.state.selectedPlanDetail?.feedbackTarget).toMatchObject({ kind: 't3_thread', reachable: false });

      // Subsequent fresh hit reuses the refreshed reachability with zero requests.
      await act(async () => {
        await mounted.state.selectPlan('plan-b');
      });
      await act(async () => {
        await mounted.state.selectPlan('plan-a');
      });
      expect(planAFetches).toBe(2);
      expect(mounted.state.selectedPlanDetail?.feedbackTarget).toMatchObject({ kind: 't3_thread', reachable: false });
    } finally {
      Date.now = origNow;
    }
  });

  test('client detail and previousRound caches evict oldest visited plans past capacity', async () => {
    window.history.replaceState(null, '', '/?plan=plan-0');
    const plansList = Array.from({ length: 26 }, (_, i) =>
      makePlan({
        id: `plan-${i}`,
        version: 2,
        title: `Plan ${i}`,
        status: 'approved',
        activeGateId: null,
      }),
    );
    const detailFetches = new Map<string, number>();
    const prevRoundFetches = new Map<string, number>();

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: plansList });
      const roundMatch = url.match(/^\/api\/planner\/plans\/(plan-\d+)\/rounds\/1$/);
      if (roundMatch) {
        const id = roundMatch[1]!;
        prevRoundFetches.set(id, (prevRoundFetches.get(id) ?? 0) + 1);
        return jsonResponse({ round: makeRound(1, `# ${id} v1`) });
      }
      const planMatch = url.match(/^\/api\/planner\/plans\/(plan-\d+)$/);
      if (planMatch) {
        const id = planMatch[1]!;
        detailFetches.set(id, (detailFetches.get(id) ?? 0) + 1);
        const plan = plansList.find((p) => p.id === id)!;
        const r1 = makeRound(1, `# ${id} v1`);
        const r2 = makeRound(2, `# ${id} v2`);
        return jsonResponse({
          plan,
          currentRound: r2,
          rounds: [makeRoundSummary(r1), makeRoundSummary(r2)],
        });
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks(6);
    expect(detailFetches.get('plan-0')).toBe(1);
    expect(prevRoundFetches.get('plan-0')).toBe(1);

    // Visit plans 1..25 so plan-0 and plan-1 are evicted from the 24-entry LRU caches.
    for (let i = 1; i <= 25; i++) {
      await act(async () => {
        await mounted.state.selectPlan(`plan-${i}`);
      });
    }

    // Recently visited plan-24 stays cached (0 extra requests).
    await act(async () => {
      await mounted.state.selectPlan('plan-24');
    });
    expect(detailFetches.get('plan-24')).toBe(1);
    expect(prevRoundFetches.get('plan-24')).toBe(1);

    // Evicted plan-0 fetches both detail and previousRound again.
    await act(async () => {
      await mounted.state.selectPlan('plan-0');
    });
    expect(detailFetches.get('plan-0')).toBe(2);
    expect(prevRoundFetches.get('plan-0')).toBe(2);
  });

  test('normalizes malformed feedbackHistory entries and refetches if gate.resolved arrives during guarded auto-adoption', async () => {
    const planV1 = makePlan({ id: 'plan-race', version: 1, status: 'active', activeGateId: null });
    const planV2Waiting = makePlan({ id: 'plan-race', version: 2, status: 'waiting', activeGateId: 'gate-v2', updatedAt: '2026-11-28T00:05:00.000Z' });
    const planV2Approved = makePlan({ id: 'plan-race', version: 2, status: 'approved', activeGateId: null, updatedAt: '2026-11-28T00:06:00.000Z' });
    const r1 = makeRound(1, '# v1');
    const r2 = makeRound(2, '# v2');
    const staleDetail = Promise.withResolvers<Response>();
    let planFetches = 0;

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [planV1] });
      if (url === '/api/planner/plans/plan-race/rounds/1') return jsonResponse({ round: r1 });
      if (url === '/api/planner/plans/plan-race') {
        planFetches += 1;
        if (planFetches === 1) {
          return jsonResponse({
            plan: planV1,
            currentRound: r1,
            rounds: [makeRoundSummary(r1)],
            feedbackHistory: [null, { id: 'f1', version: 1, feedback: 'ok', annotations: [null, { type: 'COMMENT', text: 'note' }] }],
          });
        }
        if (planFetches === 2) return staleDetail.promise;
        return jsonResponse({
          plan: planV2Approved,
          currentRound: r2,
          rounds: [makeRoundSummary(r1), makeRoundSummary(r2)],
          roundSnapshots: [{ version: 1, plan: '# v1', round: null }, { version: 2, plan: '# v2', round: 1 }],
          feedbackHistory: [],
        });
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks(6);
    await act(async () => {
      await mounted.state.selectPlan('plan-race');
    });
    expect(mounted.state.selectedPlanDetail?.feedbackHistory).toEqual([
      { id: 'f1', version: 1, feedback: 'ok', annotations: [{ type: 'COMMENT', text: 'note' }], createdAt: '', delivery: 'stored' },
    ]);

    const es = FakeEventSource.instances[0]!;
    await act(async () => {
      es.emitNamed('plan.upserted', { type: 'plan.upserted', plan: planV2Waiting, isNewVersion: true, timestamp: planV2Waiting.updatedAt });
    });
    expect(mounted.state.incomingUpdate?.latestVersion).toBe(2);

    let adoptPromise!: Promise<boolean>;
    await act(async () => {
      adoptPromise = mounted.state.adoptLatestAfterConflict({ shouldApply: () => true });
    });
    await flushMicrotasks(2);

    // Gate resolves on v2 while the stale waiting detail GET is still in flight.
    await act(async () => {
      es.emitNamed('gate.resolved', { type: 'gate.resolved', plan: planV2Approved, gate: { gateId: 'gate-v2', planId: 'plan-race', version: 2, status: 'approved', createdAt: planV2Waiting.updatedAt }, timestamp: planV2Approved.updatedAt });
    });

    staleDetail.resolve(jsonResponse({
      plan: planV2Waiting,
      currentRound: r2,
      rounds: [makeRoundSummary(r1), makeRoundSummary(r2)],
      roundSnapshots: [{ version: 1, plan: '# v1', round: null }, { version: 2, plan: '# v2', round: 1 }],
      feedbackHistory: [],
    }));

    const adopted = await adoptPromise;
    await flushMicrotasks(6);
    expect(adopted).toBe(true);
    expect(planFetches).toBe(3);
    expect(mounted.state.selectedPlanDetail?.plan.status).toBe('approved');
    expect(mounted.state.selectedPlanDetail?.plan.activeGateId).toBeNull();
    expect(mounted.state.incomingUpdate).toBeNull();
  });

  test('adopts a non-blocking feedback-linked plan.upserted revision and exposes appliedFeedbackRef, feedbackRound, and snapshots', async () => {
    window.history.replaceState(null, '', '/?plan=plan-nb');
    const planV1 = makePlan({
      id: 'plan-nb',
      version: 1,
      status: 'active',
      activeGateId: null,
      latestThreadBinding: 't3:thread-1',
    });
    const planV2 = {
      ...planV1,
      version: 2,
      contentSha256: 'sha-v2',
      updatedAt: '2026-12-01T10:05:00.000Z',
    };
    const r1 = makeRound(1, '# v1');
    const r2 = {
      ...makeRound(2, '# v2'),
      appliedFeedbackRef: 'pfb_00112233445566778899',
      feedbackRound: 1,
    };
    let latestVersion = 1;

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [latestVersion === 1 ? planV1 : planV2] });
      if (url === '/api/planner/plans/plan-nb') {
        return jsonResponse(
          latestVersion === 1
            ? {
                plan: planV1,
                currentRound: r1,
                rounds: [makeRoundSummary(r1)],
                roundSnapshots: [{ version: 1, plan: '# v1', round: null }],
                feedbackHistory: [{ id: 'pfb_00112233445566778899', version: 1, feedback: 'Clarify', delivery: 't3_thread', createdAt: 'now' }],
                feedbackTarget: { kind: 't3_thread', threadId: 'thread-1', label: 'T3 · thread-1', reachable: true },
              }
            : {
                plan: planV2,
                currentRound: r2,
                rounds: [makeRoundSummary(r1), makeRoundSummary(r2)],
                roundSnapshots: [{ version: 1, plan: '# v1', round: null }, { version: 2, plan: '# v2', round: 1 }],
                feedbackHistory: [{ id: 'pfb_00112233445566778899', version: 1, feedback: 'Clarify', delivery: 't3_thread', createdAt: 'now' }],
                feedbackTarget: { kind: 't3_thread', threadId: 'thread-1', label: 'T3 · thread-1', reachable: true },
              },
        );
      }
      if (url === '/api/planner/plans/plan-nb/rounds/1') return jsonResponse({ round: r1 });
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks(6);
    expect(mounted.state.selectedPlanDetail?.currentRound.version).toBe(1);

    latestVersion = 2;
    const es = FakeEventSource.instances[0]!;
    await act(async () => {
      es.emitNamed('plan.upserted', { type: 'plan.upserted', plan: planV2, isNewVersion: true, timestamp: planV2.updatedAt });
    });
    expect(mounted.state.incomingUpdate).toEqual({ viewingVersion: 1, latestVersion: 2, plan: planV2 });
    expect(mounted.state.incomingNotifications).toEqual([]);

    let adopted = false;
    await act(async () => {
      adopted = await mounted.state.adoptLatestAfterConflict({ shouldApply: () => true });
    });
    expect(adopted).toBe(true);
    expect(mounted.state.selectedPlanDetail?.plan).toMatchObject({ id: 'plan-nb', version: 2, status: 'active', activeGateId: null });
    expect(mounted.state.selectedPlanDetail?.currentRound).toMatchObject({
      version: 2,
      appliedFeedbackRef: 'pfb_00112233445566778899',
      feedbackRound: 1,
    });
    expect(mounted.state.selectedPlanDetail?.rounds[1]).toMatchObject({
      version: 2,
      appliedFeedbackRef: 'pfb_00112233445566778899',
      feedbackRound: 1,
    });
    expect(mounted.state.selectedPlanDetail?.roundSnapshots).toEqual([
      { version: 1, plan: '# v1', round: null },
      { version: 2, plan: '# v2', round: 1 },
    ]);
    expect(mounted.state.selectedPlanDetail?.feedbackHistory[0]?.id).toBe('pfb_00112233445566778899');
  });

  test('submitDecision approves via POST /api/planner/plans/:id/approve when activeGateId is null and handles 409 conflict', async () => {
    window.history.replaceState(null, '', '/?plan=plan-no-gate');
    const planV1 = makePlan({ id: 'plan-no-gate', version: 1, status: 'active', activeGateId: null });
    const planV2 = makePlan({ id: 'plan-no-gate', version: 2, status: 'active', activeGateId: null });
    const planV2Approved = makePlan({ id: 'plan-no-gate', version: 2, status: 'approved', activeGateId: null });
    const round1 = makeRound(1, '# v1');
    const round2 = makeRound(2, '# v2');
    let latestPlan = planV1;
    let latestRound = round1;
    let approveCalls = 0;

    g.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [latestPlan] });
      if (url === '/api/planner/plans/plan-no-gate') {
        return jsonResponse({
          plan: latestPlan,
          currentRound: latestRound,
          rounds: latestRound.version === 2 ? [makeRoundSummary(round1), makeRoundSummary(round2)] : [makeRoundSummary(round1)],
          feedbackTarget: { kind: 't3_thread', threadId: 'thread-1', label: 'T3 · thread-1', reachable: true },
        });
      }
      if (url === '/api/planner/plans/plan-no-gate/rounds/1') return jsonResponse({ round: round1 });
      if (url === '/api/planner/plans/plan-no-gate/approve') {
        approveCalls += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as { expectedVersion?: number };
        if (body.expectedVersion !== latestPlan.version) {
          return jsonResponse({
            error: 'version_conflict',
            expectedVersion: body.expectedVersion,
            currentVersion: latestPlan.version,
            plan: latestPlan,
            currentRound: latestRound,
          }, 409);
        }
        latestPlan = planV2Approved;
        return jsonResponse({
          ok: true,
          planId: planV2Approved.id,
          version: 2,
          approved: true,
          delivery: 't3_thread',
          plan: planV2Approved,
          feedbackTarget: { kind: 't3_thread', threadId: 'thread-1', label: 'T3 · thread-1', reachable: true },
        });
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks(6);
    expect(mounted.state.selectedPlanDetail?.plan.activeGateId).toBeNull();

    // Server advances to v2 before user clicks Approve -> 409 conflict.
    latestPlan = planV2;
    latestRound = round2;
    let conflictRes: Awaited<ReturnType<typeof mounted.state.submitDecision>> | undefined;
    await act(async () => {
      conflictRes = await mounted.state.submitDecision({ approved: true });
    });
    expect(conflictRes).toMatchObject({ ok: false, conflict409: true, error: 'version_conflict' });
    expect(mounted.state.conflict409?.currentVersion).toBe(2);

    // Adopt v2, then approve without an active gate.
    await act(async () => {
      await mounted.state.adoptLatestAfterConflict();
    });
    let approveRes: Awaited<ReturnType<typeof mounted.state.submitDecision>> | undefined;
    await act(async () => {
      approveRes = await mounted.state.submitDecision({ approved: true });
    });
    expect(approveRes).toMatchObject({
      ok: true,
      delivery: 't3_thread',
      plan: { id: 'plan-no-gate', version: 2, status: 'approved', activeGateId: null },
    });
    expect(approveCalls).toBe(2);
    expect(mounted.state.selectedPlanDetail?.plan.status).toBe('approved');
    expect(mounted.state.conflict409).toBeNull();
  });

  test('submitDecision handles no_active_gate for reject, propagates deliveryNote, and syncs 409 plan_settled', async () => {
    window.history.replaceState(null, '', '/?plan=plan-edge');
    const planActive = makePlan({ id: 'plan-edge', version: 1, status: 'active', activeGateId: null });
    const planApproved = makePlan({ id: 'plan-edge', version: 1, status: 'approved', activeGateId: null });
    const planSettled = makePlan({ id: 'plan-edge', version: 1, status: 'settled', activeGateId: null });
    const round1 = makeRound(1, '# v1');
    let mode: 'unreachable' | 'settled' = 'unreachable';

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [makeProject()] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [planActive] });
      if (url === '/api/planner/plans/plan-edge') {
        return jsonResponse({
          plan: planActive,
          currentRound: round1,
          rounds: [makeRoundSummary(round1)],
          feedbackTarget: { kind: 't3_thread', threadId: 'thread-1', label: 'T3 · thread-1', reachable: false },
        });
      }
      if (url === '/api/planner/plans/plan-edge/rounds/1') return jsonResponse({ round: round1 });
      if (url === '/api/planner/plans/plan-edge/approve') {
        if (mode === 'unreachable') {
          return jsonResponse({
            ok: true,
            planId: planApproved.id,
            version: 1,
            approved: true,
            delivery: 'stored',
            deliveryNote: 't3_unreachable',
            plan: planApproved,
          });
        }
        return jsonResponse({
          error: 'plan_settled',
          expectedVersion: 1,
          currentVersion: 1,
          plan: planSettled,
          currentRound: round1,
        }, 409);
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks(6);

    // Reject without an active gate still returns no_active_gate.
    let rejectRes: Awaited<ReturnType<typeof mounted.state.submitDecision>> | undefined;
    await act(async () => {
      rejectRes = await mounted.state.submitDecision({ approved: false, feedback: 'Needs changes' });
    });
    expect(rejectRes).toMatchObject({ ok: false, error: 'no_active_gate' });

    // Approve propagates deliveryNote when T3 is unreachable.
    let approveRes: Awaited<ReturnType<typeof mounted.state.submitDecision>> | undefined;
    await act(async () => {
      approveRes = await mounted.state.submitDecision({ approved: true });
    });
    expect(approveRes).toMatchObject({
      ok: true,
      delivery: 'stored',
      deliveryNote: 't3_unreachable',
      plan: { id: 'plan-edge', status: 'approved' },
    });

    // 409 plan_settled synchronizes the settled plan locally.
    mode = 'settled';
    let settledRes: Awaited<ReturnType<typeof mounted.state.submitDecision>> | undefined;
    await act(async () => {
      settledRes = await mounted.state.submitDecision({ approved: true });
    });
    expect(settledRes).toMatchObject({ ok: false, error: 'plan_settled' });
    expect(mounted.state.selectedPlanDetail?.plan.status).toBe('settled');
    expect(mounted.state.plans.find((p) => p.id === 'plan-edge')?.status).toBe('settled');
  });

  test('rolls back selectedPlanId and URL to the visible plan when switching to another plan fails', async () => {
    window.history.replaceState(null, '', '/?plan=plan-a');
    const planA = makePlan({ id: 'plan-a', version: 1, title: 'Plan A' });
    const planB = makePlan({ id: 'plan-b', version: 1, title: 'Plan B' });
    const roundA = makeRound(1, '# Plan A');

    g.fetch = async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === '/api/planner/projects') return jsonResponse({ projects: [] });
      if (url === '/api/planner/plans') return jsonResponse({ plans: [planA, planB] });
      if (url === '/api/planner/plans/plan-a') {
        return jsonResponse({
          plan: planA,
          currentRound: roundA,
          rounds: [makeRoundSummary(roundA)],
          roundSnapshots: [{ version: 1, plan: '# Plan A', round: null }],
          feedbackHistory: [],
        });
      }
      if (url === '/api/planner/plans/plan-b') {
        return jsonResponse({ error: 'daemon_unavailable' }, 500);
      }
      return jsonResponse({ error: 'not_found' }, 404);
    };

    const mounted = mountPlannerHook(true);
    await flushMicrotasks(6);

    expect(mounted.state.selectedPlanId).toBe('plan-a');
    expect(mounted.state.selectedPlanDetail?.plan.id).toBe('plan-a');
    expect(window.location.search).toBe('?plan=plan-a');

    await act(async () => {
      await mounted.state.selectPlan('plan-b');
    });
    await flushMicrotasks(4);

    expect(mounted.state.selectedPlanId).toBe('plan-a');
    expect(mounted.state.selectedPlanDetail?.plan.id).toBe('plan-a');
    expect(window.location.search).toBe('?plan=plan-a');
    expect(mounted.state.error).toBeTruthy();
  });
});
