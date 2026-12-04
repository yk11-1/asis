import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import {
  PLANNER_EVENT_NAMES, PLANNER_EVENTS_KEY, resolvePlannerDocumentSession, resolvePlannerTabId, subscribePlannerEvents,
  type PlannerStreamHandlers, type PlannerTabPresenceState,
} from './plannerSharedEvents';

interface Request {
  start(): void;
  reject(reason: unknown): void;
}

function world({ delayRevocation = false } = {}) {
  const tabs = new Map<number, { receive: (data: MessageEvent) => void; muted: boolean; ignorePings: boolean }>();
  const revocations: Array<() => void> = [];
  const streams = new Map<number, PlannerStreamHandlers>();
  const opens: number[] = [];
  let held: Request | undefined;
  let waiting: Request[] = [];
  let steals = 0;
  let recovering = false;
  const pump = () => {
    if (held) return;
    held = waiting.shift();
    held?.start();
  };
  const request = async (name: string, options: LockOptions, run: (lock: Lock | null) => unknown) => {
    if (name === `${PLANNER_EVENTS_KEY}:recovery`) {
      if (recovering) return run(null);
      recovering = true;
      try { return await run({ name, mode: 'exclusive' }); }
      finally { recovering = false; }
    }
    return new Promise((resolve, reject) => {
      expect(name).toBe(PLANNER_EVENTS_KEY);
      const job: Request = {
        reject,
        start() {
          Promise.resolve(run({ name, mode: 'exclusive' })).then(resolve, reject).finally(() => {
            if (held === job) held = undefined;
            pump();
          });
        },
      };
      options.signal?.addEventListener('abort', () => {
        waiting = waiting.filter(item => item !== job);
        reject(new DOMException('abort', 'AbortError'));
      });
      if (options.steal) {
        steals++;
        const predecessor = held;
        if (predecessor) {
          const revoke = () => predecessor.reject(new DOMException('steal', 'AbortError'));
          if (delayRevocation) revocations.push(revoke);
          else revoke();
        }
        held = undefined;
        waiting.unshift(job);
      } else {
        waiting.push(job);
      }
      queueMicrotask(pump);
    });
  };

  const add = (id: number, visible = true, initialTabId = `tab-${id}`) => {
    const lifecycle = { document: new EventTarget(), window: new EventTarget() };
    const frames: Array<[string, string]> = [];
    const status: boolean[] = [];
    const presence: PlannerTabPresenceState[] = [];
    let currentTabId = initialTabId;
    let collisions = 0;
    let refreshes = 0;
    const channel = {
      onmessage: null as null | ((event: MessageEvent) => void),
      postMessage(data: { type: string }) {
        for (const [otherId, receiver] of tabs) {
          if (otherId === id || receiver.muted || (receiver.ignorePings && data.type === 'ping')) continue;
          queueMicrotask(() => receiver.receive({ data } as MessageEvent));
        }
      },
      close() { tabs.delete(id); },
    };
    const receiver = { receive: (event: MessageEvent) => channel.onmessage?.(event), muted: false, ignorePings: false };
    tabs.set(id, receiver);
    const stop = subscribePlannerEvents({
      onFrame: (name, data) => frames.push([name, data]),
      onStatus: connected => status.push(connected),
      onCatchUp: () => { refreshes++; },
    }, {
      locks: { request } as Pick<LockManager, 'request'>,
      channel: name => {
        expect(name).toBe(PLANNER_EVENTS_KEY);
        return channel;
      },
      lifecycle,
      isVisible: () => visible,
      open: handlers => {
        streams.set(id, handlers);
        opens.push(id);
        return () => { streams.delete(id); };
      },
      getTabId: () => currentTabId,
      onTabIdCollision: () => {
        collisions++;
        currentTabId = `${initialTabId}-rotated-${collisions}`;
      },
      reportPresence: state => presence.push(state),
      timing: { staleMs: 1000, followerExtraMs: 500, pingMs: 100, hiddenPingMs: 300, pongMs: 40 },
    });
    cleanups.push(stop);
    return {
      lifecycle, frames, status, presence, stop,
      tabId: () => currentTabId,
      collisions: () => collisions,
      mute: () => { receiver.muted = true; },
      ignorePings: () => { receiver.ignorePings = true; },
      refreshes: () => refreshes,
    };
  };

  return {
    add, streams, opens, steals: () => steals,
    deliverRevocations: () => { for (const revoke of revocations.splice(0)) revoke(); },
  };
}

const cleanups: Array<() => void> = [];
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => {
  for (const stop of cleanups.splice(0)) stop();
  jest.useRealTimers();
});
async function settle() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}
async function advance(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 20) {
    jest.advanceTimersByTime(20);
    await settle();
  }
}

test('seven tabs elect one owner and every named frame reaches every tab', async () => {
  const w = world();
  const tabs = Array.from({ length: 7 }, (_, id) => w.add(id));
  await settle();
  const stream = w.streams.get(0)!;
  stream.onStatus(true);
  for (const name of PLANNER_EVENT_NAMES) stream.onFrame(name, name);
  await settle();
  for (const tab of tabs) {
    expect(tab.frames).toEqual(PLANNER_EVENT_NAMES.map(name => [name, name]));
    expect(tab.status).toEqual([true]);
  }
  await advance(400);
  expect(w.opens).toEqual([0]);
  expect(w.steals()).toBe(0);
});

test.each([
  ['document', 'freeze', 'resume'],
  ['window', 'pagehide', 'pageshow'],
] as const)('releases the stream on %s %s and catches up on %s', async (target, sleep, wake) => {
  const w = world();
  const first = w.add(0);
  const second = w.add(1);
  await settle();
  w.streams.get(0)!.onStatus(true);
  await settle();
  const before = first.refreshes();
  first.lifecycle[target].dispatchEvent(new Event(sleep));
  await settle();
  expect([...w.streams.keys()]).toEqual([1]);
  w.streams.get(1)!.onStatus(true);
  await settle();
  expect(second.refreshes()).toBe(2);
  first.lifecycle[target].dispatchEvent(new Event(wake));
  await settle();
  expect(first.status).toEqual([true, false, true]);
  expect(first.refreshes()).toBe(before + 1);
  second.stop();
  await settle();
  expect(w.opens).toEqual([0, 1, 0]);
  expect([...w.streams.keys()]).toEqual([0]);
});

test('the leader replaces a silent source and followers refresh when it returns', async () => {
  const w = world();
  const first = w.add(0);
  const second = w.add(1);
  await settle();
  w.streams.get(0)!.onStatus(true);
  await settle();
  await advance(1100);
  expect(w.opens).toEqual([0, 0]);
  expect(w.steals()).toBe(0);
  w.streams.get(0)!.onStatus(true);
  await settle();
  expect(first.refreshes()).toBe(2);
  expect(second.refreshes()).toBe(2);
});

test.each([true, false])('an unresponsive leader is replaced by a follower with visible=%s', async visible => {
  const w = world();
  const former = w.add(0);
  const next = w.add(1, visible);
  await settle();
  w.streams.get(0)!.onStatus(true);
  await settle();
  former.mute();
  await advance(400);
  expect(w.steals()).toBe(1);
  expect([...w.streams.keys()]).toEqual([1]);
  w.streams.get(1)!.onStatus(true);
  w.streams.get(1)!.onFrame('plan.deleted', '{}');
  await settle();
  expect(next.frames).toEqual([['plan.deleted', '{}']]);
  expect(next.refreshes()).toBe(2);
});

test('concurrent missed pongs produce just one replacement', async () => {
  const w = world();
  const former = w.add(0);
  for (let id = 1; id < 7; id++) w.add(id);
  await settle();
  former.mute();
  await advance(400);
  expect(w.steals()).toBe(1);
  expect(w.opens).toEqual([0, 1]);
});

test('a permanently silent leader cannot reset the follower deadline at every reopen', async () => {
  const w = world();
  w.add(0);
  const follower = w.add(1);
  await settle();
  // No frames or status from the incumbent. It still answers pings during both retries.
  await advance(2400);
  expect(w.opens).toEqual([0, 0, 0]);
  expect(w.steals()).toBe(0);
  await advance(200);
  expect(w.opens).toEqual([0, 0, 0, 1]);
  expect([...w.streams.keys()]).toEqual([1]);
  w.streams.get(1)!.onStatus(true);
  w.streams.get(1)!.onFrame('ready', '{}');
  expect(follower.status.at(-1)).toBe(true);
  expect(follower.frames).toEqual([['ready', '{}']]);
});

test('a replacement announcement closes the old source before lock rejection and fences late pings', async () => {
  const w = world({ delayRevocation: true });
  const former = w.add(0);
  w.add(1);
  await settle();
  former.ignorePings();
  await advance(20);
  const secondFollower = w.add(2);
  await settle();
  // The followers' ping deadlines are at 140ms and 160ms respectively.
  const timers = spyOn(globalThis, 'setTimeout');
  let lateTimeout: () => void;
  try {
    await advance(120);
    const pings = timers.mock.calls.filter(([, delay]) => delay === 40);
    expect(pings).toHaveLength(2);
    lateTimeout = pings[1]![0] as () => void;
  } finally {
    timers.mockRestore();
  }
  expect(w.steals()).toBe(1);
  expect([...w.streams.keys()]).toEqual([1]);
  w.streams.get(1)!.onStatus(true);
  await settle();
  // Exercise a timeout whose callback was already queued when the term changed.
  lateTimeout();
  await advance(40);
  w.deliverRevocations();
  await settle();
  expect(w.steals()).toBe(1);
  expect(w.opens).toEqual([0, 1]);
  expect(secondFollower.status).toEqual([true]);
});

test('reports alive on subscribe, suspended on freeze/bfcache pagehide, closing on non-persisted pagehide, and alive on wake', async () => {
  const w = world();
  const tab = w.add(0);
  await settle();
  expect(tab.presence).toEqual(['alive']);

  tab.lifecycle.document.dispatchEvent(new Event('freeze'));
  expect(tab.presence).toEqual(['alive', 'suspended']);
  tab.lifecycle.document.dispatchEvent(new Event('resume'));
  expect(tab.presence).toEqual(['alive', 'suspended', 'alive']);

  const bfcacheHide = new Event('pagehide');
  Object.defineProperty(bfcacheHide, 'persisted', { value: true });
  tab.lifecycle.window.dispatchEvent(bfcacheHide);
  expect(tab.presence).toEqual(['alive', 'suspended', 'alive', 'suspended']);

  tab.lifecycle.window.dispatchEvent(new Event('pageshow'));
  expect(tab.presence).toEqual(['alive', 'suspended', 'alive', 'suspended', 'alive']);
  // Redundant pageshow while already active does not emit duplicate presence.
  tab.lifecycle.window.dispatchEvent(new Event('pageshow'));
  expect(tab.presence).toEqual(['alive', 'suspended', 'alive', 'suspended', 'alive']);

  const closeHide = new Event('pagehide');
  Object.defineProperty(closeHide, 'persisted', { value: false });
  tab.lifecycle.window.dispatchEvent(closeHide);
  expect(tab.presence).toEqual(['alive', 'suspended', 'alive', 'suspended', 'alive', 'closing']);
});

test('duplicated tab rotates colliding tabId via BroadcastChannel and increments generation across reloads', async () => {
  const w = world();
  const original = w.add(0, true, 'cloned-tab');
  await settle();
  const duplicate = w.add(1, true, 'cloned-tab');
  await settle();
  expect(original.tabId()).toBe('cloned-tab');
  expect(original.collisions()).toBe(0);
  expect(duplicate.collisions()).toBe(1);
  expect(duplicate.tabId()).not.toBe('cloned-tab');
  expect(duplicate.presence).toEqual(['alive', 'alive']);

  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  };
  const s1 = resolvePlannerDocumentSession(storage);
  const s2 = resolvePlannerDocumentSession(storage);
  expect(s1.tabId).toBe(s2.tabId);
  expect(s1.docId).not.toBe(s2.docId);
  expect(s1.gen).toBe(1);
  expect(s2.gen).toBe(2);
  expect(resolvePlannerTabId(storage)).toBe(s1.tabId);
});

test('multiple intra-document subscribers multiplex onto one EventSource without tabId collisions', () => {
  const originalEventSource = globalThis.EventSource;
  const instances: FakeEventSource[] = [];

  class FakeEventSource {
    static readonly CLOSED = 2;
    readyState = 0;
    onopen: (() => void) | null = null;
    onerror: (() => void) | null = null;
    closed = false;
    listeners = new Map<string, Array<(event: MessageEvent) => void>>();
    constructor(public readonly url: string) {
      instances.push(this);
    }
    addEventListener(name: string, fn: (event: MessageEvent) => void) {
      const list = this.listeners.get(name) ?? [];
      list.push(fn);
      this.listeners.set(name, list);
    }
    emit(name: string, data: string) {
      for (const fn of this.listeners.get(name) ?? []) {
        fn({ data } as MessageEvent);
      }
    }
    close() {
      this.closed = true;
      this.readyState = FakeEventSource.CLOSED;
    }
  }

  Object.defineProperty(globalThis, 'EventSource', {
    configurable: true,
    writable: true,
    value: FakeEventSource,
  });

  try {
    const framesA: Array<[string, string]> = [];
    const framesB: Array<[string, string]> = [];
    const statusesA: boolean[] = [];
    const statusesB: boolean[] = [];
    let catchUpsA = 0;
    let catchUpsB = 0;

    const stopA = subscribePlannerEvents({
      onFrame: (name, data) => framesA.push([name, data]),
      onStatus: (connected) => statusesA.push(connected),
      onCatchUp: () => { catchUpsA++; },
    });
    const stopB = subscribePlannerEvents({
      onFrame: (name, data) => framesB.push([name, data]),
      onStatus: (connected) => statusesB.push(connected),
      onCatchUp: () => { catchUpsB++; },
    });

    expect(instances).toHaveLength(1);
    const stream = instances[0]!;
    stream.emit('ready', '{}');
    stream.emit('concept_notes.updated', '{"projectId":"prj_1","revision":2}');

    expect(statusesA).toEqual([true]);
    expect(statusesB).toEqual([true]);
    expect(framesA).toContainEqual(['concept_notes.updated', '{"projectId":"prj_1","revision":2}']);
    expect(framesB).toContainEqual(['concept_notes.updated', '{"projectId":"prj_1","revision":2}']);

    // Disconnect and reconnect triggers catchUp for both subscribers.
    stream.onerror?.();
    stream.emit('ready', '{}');
    expect(catchUpsA).toBe(1);
    expect(catchUpsB).toBe(1);

    // Unsubscribing one subscriber keeps the shared stream alive for the other.
    stopB();
    expect(stream.closed).toBe(false);
    stream.emit('concept_notes.updated', '{"projectId":"prj_1","revision":3}');
    expect(framesA).toContainEqual(['concept_notes.updated', '{"projectId":"prj_1","revision":3}']);
    expect(framesB).not.toContainEqual(['concept_notes.updated', '{"projectId":"prj_1","revision":3}']);

    // Unsubscribing the last subscriber tears down the shared stream.
    stopA();
    expect(stream.closed).toBe(true);
  } finally {
    Object.defineProperty(globalThis, 'EventSource', {
      configurable: true,
      writable: true,
      value: originalEventSource,
    });
  }
});
