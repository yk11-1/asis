import { watchLiveStream } from '../../inbox/liveStream';

export const PLANNER_EVENTS_KEY = 'asis-planner-events';
export const PLANNER_TAB_ID_STORAGE_KEY = 'asis-planner-tab-id';
export const PLANNER_TAB_GEN_STORAGE_KEY = 'asis-planner-tab-gen';
export const PLANNER_MUTATION_EVENTS = [
  'plan.upserted', 'plan.updated', 'plan.deleted', 'gate.opened', 'gate.resolved', 'gate.orphaned', 'concept_notes.updated',
] as const;
export const PLANNER_EVENT_NAMES = ['ready', 'heartbeat', ...PLANNER_MUTATION_EVENTS] as const;
type EventName = (typeof PLANNER_EVENT_NAMES)[number];
export type PlannerTabPresenceState = 'alive' | 'suspended' | 'closing';

const TAB_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

interface DocumentPresenceSession {
  tabId: string;
  docId: string;
  gen: number;
  seq: number;
}

let cachedDocumentSession: DocumentPresenceSession | undefined;

export function resolvePlannerTabId(storage?: Pick<Storage, 'getItem' | 'setItem'> | null): string {
  const target = storage === undefined
    ? (typeof window !== 'undefined' ? window.sessionStorage : null)
    : storage;
  try {
    const existing = target?.getItem(PLANNER_TAB_ID_STORAGE_KEY)?.trim();
    if (existing && TAB_ID_PATTERN.test(existing)) return existing;
  } catch {
    // Restricted storage context.
  }
  const fresh = crypto.randomUUID();
  try {
    target?.setItem(PLANNER_TAB_ID_STORAGE_KEY, fresh);
  } catch {
    // Best-effort persistence across same-tab reloads.
  }
  return fresh;
}

export function resolvePlannerDocumentSession(
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
): DocumentPresenceSession {
  if (storage === undefined && cachedDocumentSession) return cachedDocumentSession;
  const target = storage === undefined
    ? (typeof window !== 'undefined' ? window.sessionStorage : null)
    : storage;
  const tabId = resolvePlannerTabId(target);
  let gen = 1;
  try {
    const raw = target?.getItem(PLANNER_TAB_GEN_STORAGE_KEY)?.trim();
    const prev = raw && /^\d+$/.test(raw) ? Number(raw) : 0;
    gen = Number.isSafeInteger(prev) && prev >= 0 ? prev + 1 : 1;
    target?.setItem(PLANNER_TAB_GEN_STORAGE_KEY, String(gen));
  } catch {
    // Restricted storage context.
  }
  const session: DocumentPresenceSession = {
    tabId,
    docId: crypto.randomUUID(),
    gen,
    seq: 0,
  };
  if (storage === undefined) cachedDocumentSession = session;
  return session;
}

function rotateTabIdAfterCollision(
  session: DocumentPresenceSession,
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null,
): void {
  const target = storage === undefined
    ? (typeof window !== 'undefined' ? window.sessionStorage : null)
    : storage;
  session.tabId = crypto.randomUUID();
  session.gen = 1;
  try {
    target?.setItem(PLANNER_TAB_ID_STORAGE_KEY, session.tabId);
    target?.setItem(PLANNER_TAB_GEN_STORAGE_KEY, '1');
  } catch {
    // Best-effort persistence.
  }
}

function sendBrowserPresence(session: DocumentPresenceSession, state: PlannerTabPresenceState): void {
  session.seq += 1;
  const body = JSON.stringify({
    tabId: session.tabId,
    docId: session.docId,
    gen: session.gen,
    seq: session.seq,
    state,
  });
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const blob = new Blob([body], { type: 'application/json' });
      if (navigator.sendBeacon('/api/planner/presence', blob)) return;
    }
  } catch {
    // Fall through to keepalive fetch.
  }
  try {
    if (typeof fetch === 'function') {
      void fetch('/api/planner/presence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
      }).catch(() => {});
    }
  } catch {
    // Best-effort presence signal.
  }
}

export interface PlannerStreamHandlers {
  onFrame: (name: EventName, data: string) => void;
  onStatus: (connected: boolean) => void;
}

interface PlannerEventHandlers extends PlannerStreamHandlers {
  onCatchUp: () => void;
}

/** The direct connection also serves browsers without cross-tab coordination. */
export function openPlannerStream(
  handlers: PlannerStreamHandlers,
  waitForFrame = false,
  identity?: Pick<DocumentPresenceSession, 'tabId' | 'docId' | 'gen'>,
): () => void {
  let source: EventSource | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;

  const close = () => {
    if (!source) return;
    source.onopen = null;
    source.onerror = null;
    source.close();
    source = undefined;
  };
  const connect = () => {
    const params = new URLSearchParams();
    if (identity?.tabId) params.set('tabId', identity.tabId);
    if (identity?.docId) params.set('docId', identity.docId);
    if (identity?.gen) params.set('gen', String(identity.gen));
    const query = params.toString();
    const streamUrl = query ? `/api/planner/events?${query}` : '/api/planner/events';
    const current = new EventSource(streamUrl);
    source = current;
    const connected = () => {
      attempt = 0;
      handlers.onStatus(true);
    };
    // Shared liveness needs a server event. An HTTP response alone can reopen silently.
    if (!waitForFrame) current.onopen = connected;
    for (const name of PLANNER_EVENT_NAMES) {
      current.addEventListener(name, (event: MessageEvent) => {
        if (source !== current || typeof event.data !== 'string') return;
        if (name === 'ready' || name === 'heartbeat') connected();
        handlers.onFrame(name, event.data);
      });
    }
    current.onerror = () => {
      handlers.onStatus(false);
      // EventSource retries CONNECTING on its own.
      if (current.readyState !== (EventSource.CLOSED ?? 2)) return;
      close();
      retry = setTimeout(connect, Math.min(1000 * 2 ** attempt++, 10_000));
    };
  };
  if (typeof EventSource !== 'undefined') connect();
  return () => {
    clearTimeout(retry);
    close();
  };
}

type Wire =
  | { type: 'join'; tab: string; tabId?: string }
  | { type: 'tab-id-in-use'; to: string; tabId: string }
  | { type: 'ping'; tab: string; nonce: number; term: string }
  | { type: 'pong'; to: string; nonce: number; term: string }
  | { type: 'leader'; term: string; connected: boolean; to?: string; reopen?: true }
  | { type: 'status'; term: string; connected: boolean }
  | { type: 'frame'; term: string; name: EventName; data: string };

interface SharedPlannerEventsEnv {
  locks: Pick<LockManager, 'request'>;
  channel: (name: string) => Pick<BroadcastChannel, 'postMessage' | 'onmessage' | 'close'>;
  lifecycle: { document: EventTarget; window: EventTarget };
  isVisible: () => boolean;
  open: (handlers: PlannerStreamHandlers) => () => void;
  getTabId?: () => string;
  onTabIdCollision?: () => void;
  reportPresence?: (state: PlannerTabPresenceState) => void;
  timing?: { staleMs?: number; followerExtraMs?: number; pingMs?: number; hiddenPingMs?: number; pongMs?: number };
}

interface DocumentSharedBus {
  subscribers: Set<PlannerEventHandlers>;
  connected: boolean;
  stop: () => void;
}

let documentBus: DocumentSharedBus | null = null;

export function subscribePlannerEvents(
  handlers: PlannerEventHandlers,
  env?: SharedPlannerEventsEnv,
): () => void {
  if (env !== undefined) {
    return subscribePlannerEventsWithEnv(handlers, env);
  }
  if (!documentBus) {
    const subscribers = new Set<PlannerEventHandlers>();
    const bus: DocumentSharedBus = {
      subscribers,
      connected: false,
      stop: () => {},
    };
    documentBus = bus;
    bus.stop = subscribePlannerEventsWithEnv({
      onFrame(name, data) {
        for (const sub of [...bus.subscribers]) sub.onFrame(name, data);
      },
      onStatus(next) {
        bus.connected = next;
        for (const sub of [...bus.subscribers]) sub.onStatus(next);
      },
      onCatchUp() {
        for (const sub of [...bus.subscribers]) sub.onCatchUp();
      },
    }, browserEnv());
  }
  const activeBus = documentBus;
  activeBus.subscribers.add(handlers);
  if (activeBus.connected) {
    handlers.onStatus(true);
  }
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    activeBus.subscribers.delete(handlers);
    if (activeBus.subscribers.size === 0) {
      if (documentBus === activeBus) documentBus = null;
      activeBus.stop();
    }
  };
}

function subscribePlannerEventsWithEnv(
  handlers: PlannerEventHandlers,
  env: SharedPlannerEventsEnv | undefined,
): () => void {
  let connected = false;
  let catchUp = false;
  const report = (next: boolean) => {
    if (connected !== next) {
      connected = next;
      handlers.onStatus(next);
    }
    if (next && catchUp) {
      catchUp = false;
      handlers.onCatchUp();
    }
  };
  if (!env) {
    const session = resolvePlannerDocumentSession();
    const stopStream = openPlannerStream({
      onFrame: handlers.onFrame,
      onStatus(next) {
        if (!next) catchUp = true;
        report(next);
      },
    }, false, session);
    if (typeof window === 'undefined' || typeof document === 'undefined') return stopStream;
    let suspended = false;
    const onFreeze = () => {
      suspended = true;
      sendBrowserPresence(session, 'suspended');
    };
    const onPageHide = (event: Event) => {
      suspended = true;
      const persisted = 'persisted' in event && Boolean((event as PageTransitionEvent).persisted);
      sendBrowserPresence(session, persisted ? 'suspended' : 'closing');
    };
    const onWake = () => {
      if (!suspended) return;
      suspended = false;
      sendBrowserPresence(session, 'alive');
    };
    document.addEventListener('freeze', onFreeze);
    document.addEventListener('resume', onWake);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onWake);
    return () => {
      document.removeEventListener('freeze', onFreeze);
      document.removeEventListener('resume', onWake);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onWake);
      stopStream();
    };
  }

  const { locks, lifecycle, isVisible, open, getTabId, onTabIdCollision, reportPresence, timing } = env;
  const channel = env.channel(PLANNER_EVENTS_KEY);
  const tab = crypto.randomUUID();
  const staleMs = timing?.staleMs ?? 37_500; // 2.5 times the Planner's 15-second heartbeat.
  const followerExtraMs = timing?.followerExtraMs ?? 5000 + Math.random() * 5000;
  const pingMs = timing?.pingMs ?? 3000;
  const hiddenPingMs = timing?.hiddenPingMs ?? 15_000;
  const pongMs = timing?.pongMs ?? 2000;
  let active = true;
  let stopped = false;
  let leader: string | undefined;
  let grant: { term: string; release: () => void } | undefined;
  let queued: AbortController | undefined;
  let stealing = false;
  let endStream: (() => void) | undefined;
  let streamConnected = false;
  let usedReopenGrace = false;
  let check: { nonce: number; term: string; timer: ReturnType<typeof setTimeout> } | undefined;
  let lastCheckAt = Date.now();
  let nonce = 0;
  const post = (message: Wire) => channel.postMessage(message);
  const join = () => post({ type: 'join', tab, ...(getTabId ? { tabId: getTabId() } : {}) });
  const cancelCheck = () => {
    clearTimeout(check?.timer);
    check = undefined;
  };

  const announce = (to?: string) => {
    if (grant) post({ type: 'leader', term: grant.term, connected: streamConnected, to });
  };
  const openLeaderStream = (reopen = false) => {
    const term = grant!.term;
    endStream?.();
    streamConnected = false;
    if (reopen) post({ type: 'leader', term, connected: false, reopen: true });
    else announce();
    endStream = open({
      onFrame(name, data) {
        if (grant?.term !== term) return;
        watch.heard();
        post({ type: 'frame', term, name, data });
        handlers.onFrame(name, data);
      },
      onStatus(next) {
        if (grant?.term !== term) return;
        if (next) watch.heard();
        if (streamConnected !== next) post({ type: 'status', term, connected: next });
        streamConnected = next;
        if (!next) catchUp = true;
        report(next);
      },
    });
  };
  const stepDown = () => {
    const former = grant;
    grant = undefined;
    endStream?.();
    endStream = undefined;
    former?.release();
  };

  function acquire(steal = false, granted?: () => void) {
    if (!active || grant || stealing || (!steal && queued)) {
      granted?.();
      return;
    }
    if (steal) {
      stealing = true;
      queued?.abort();
    }
    const pending = steal ? undefined : new AbortController();
    queued = pending;
    let term: string | undefined;
    void locks.request(PLANNER_EVENTS_KEY, pending ? { signal: pending.signal } : { steal: true }, async () => {
      if (queued === pending) queued = undefined;
      if (steal) stealing = false;
      if (!active || pending?.signal.aborted) {
        granted?.();
        return;
      }
      cancelCheck();
      term = crypto.randomUUID();
      leader = term;
      catchUp = true;
      const hold = new Promise<void>(release => { grant = { term: term!, release }; });
      watch.restart();
      openLeaderStream();
      granted?.();
      await hold;
    }).catch(() => {
      granted?.();
      if (queued === pending) queued = undefined;
      if (steal && !term) stealing = false;
      if (!term || grant?.term !== term) return;
      // A stolen lock rejects in the old leader. Close its stream before rejoining.
      stepDown();
      if (!active) return;
      leader = undefined;
      catchUp = true;
      watch.restart();
      join();
      acquire();
    });
  }

  const recover = (incumbent = leader) => {
    if (leader !== incumbent) return;
    // Several followers may observe the same timeout. Only one gets to steal.
    void locks.request(`${PLANNER_EVENTS_KEY}:recovery`, { ifAvailable: true }, async lock => {
      if (!lock || leader !== incumbent) return;
      await new Promise<void>(resolve => acquire(true, resolve));
    }).catch(() => {});
  };

  const checkLeader = (force = false) => {
    const term = leader;
    if (!active || grant || stealing || check || !term) return;
    if (!force && !isVisible() && Date.now() - lastCheckAt < hiddenPingMs) return;
    lastCheckAt = Date.now();
    const current = ++nonce;
    check = { nonce: current, term, timer: setTimeout(() => {
      if (check?.nonce !== current || check.term !== term || leader !== term) return;
      check = undefined;
      recover(term);
    }, pongMs) };
    post({ type: 'ping', tab, nonce: current, term });
  };
  const watch = watchLiveStream({
    reconnect() {
      if (!active) return;
      catchUp = true;
      if (grant) openLeaderStream(true);
      else recover();
    },
    catchUp: () => {}, // Refresh once a live stream can cover changes after the snapshot.
    onLive(live) { if (active && !live) report(false); },
  }, {
    lifecycle,
    isVisible,
    staleMs: () => grant ? staleMs : staleMs + followerExtraMs,
    graceLate: () => !grant,
  });

  channel.onmessage = ({ data }: MessageEvent<Wire>) => {
    if (!active || !data) return;
    if (data.type === 'join') {
      if (data.tabId && getTabId && data.tabId === getTabId()) {
        post({ type: 'tab-id-in-use', to: data.tab, tabId: data.tabId });
      }
      announce(data.tab);
    } else if (data.type === 'tab-id-in-use') {
      if (data.to === tab && getTabId && data.tabId === getTabId()) {
        onTabIdCollision?.();
        reportPresence?.('alive');
      }
    } else if (data.type === 'ping') {
      if (grant && grant.term === data.term) post({ type: 'pong', to: data.tab, nonce: data.nonce, term: data.term });
    } else if (!grant && data.type === 'pong') {
      if (data.to === tab && data.nonce === check?.nonce && data.term === check?.term) cancelCheck();
    } else if (data.type === 'leader') {
      if (data.to !== undefined && data.to !== tab) return;
      if (data.reopen) {
        if (grant || leader !== data.term) return;
        catchUp = true;
        // Give one retry time to produce server events. More attempts without data cannot extend the deadline.
        if (!usedReopenGrace) {
          usedReopenGrace = true;
          watch.restart();
        }
        return;
      }
      if (grant) {
        if (data.term === grant.term || data.to !== undefined) return;
        // Web Locks can deliver the old grant's rejection after the new leader's announcement.
        stepDown();
        acquire();
      }
      if (leader !== data.term) {
        cancelCheck();
        catchUp = true;
        leader = data.term;
        usedReopenGrace = false;
        watch.restart();
      }
      if (data.connected) report(true);
    } else if (!grant && data.type === 'status' && data.term === leader) {
      if (data.connected) {
        cancelCheck();
        usedReopenGrace = false;
        watch.heard();
      } else catchUp = true;
      report(data.connected);
    } else if (!grant && data.type === 'frame' && data.term === leader) {
      cancelCheck();
      usedReopenGrace = false;
      watch.heard();
      if (data.name === 'ready' || data.name === 'heartbeat') report(true);
      handlers.onFrame(data.name, data.data);
    }
  };

  const suspend = () => {
    active = false;
    cancelCheck();
    queued?.abort();
    queued = undefined;
    stepDown();
    report(false);
  };
  const wake = () => {
    if (active || stopped) return;
    active = true;
    leader = undefined;
    catchUp = true;
    watch.restart();
    join();
    acquire();
    checkLeader(true);
  };
  const onFreeze = () => {
    reportPresence?.('suspended');
    suspend();
  };
  const onPageHide = (event: Event) => {
    const persisted = 'persisted' in event && Boolean((event as PageTransitionEvent).persisted);
    reportPresence?.(persisted ? 'suspended' : 'closing');
    suspend();
  };
  const wakeWithPresence = () => {
    if (active || stopped) return;
    reportPresence?.('alive');
    wake();
  };
  const onVisible = () => { if (isVisible()) checkLeader(true); };
  lifecycle.document.addEventListener('freeze', onFreeze);
  lifecycle.document.addEventListener('resume', wakeWithPresence);
  lifecycle.document.addEventListener('visibilitychange', onVisible);
  lifecycle.window.addEventListener('pagehide', onPageHide);
  lifecycle.window.addEventListener('pageshow', wakeWithPresence);
  lifecycle.window.addEventListener('focus', onVisible);
  const ping = setInterval(checkLeader, pingMs);
  // Register document presence immediately so followers are tracked before any leader SSE handoff.
  reportPresence?.('alive');
  join();
  acquire();
  return () => {
    if (stopped) return;
    stopped = true;
    suspend();
    watch.stop();
    clearInterval(ping);
    lifecycle.document.removeEventListener('freeze', onFreeze);
    lifecycle.document.removeEventListener('resume', wakeWithPresence);
    lifecycle.document.removeEventListener('visibilitychange', onVisible);
    lifecycle.window.removeEventListener('pagehide', onPageHide);
    lifecycle.window.removeEventListener('pageshow', wakeWithPresence);
    lifecycle.window.removeEventListener('focus', onVisible);
    channel.close();
  };
}

function browserEnv(): SharedPlannerEventsEnv | undefined {
  const locks = globalThis.navigator?.locks;
  if (!locks || typeof BroadcastChannel === 'undefined' || typeof window === 'undefined') return;
  const session = resolvePlannerDocumentSession();
  return {
    locks,
    channel: name => new BroadcastChannel(name),
    lifecycle: { document, window },
    isVisible: () => document.visibilityState === 'visible',
    open: handlers => openPlannerStream(handlers, true, session),
    getTabId: () => session.tabId,
    onTabIdCollision: () => rotateTabIdAfterCollision(session),
    reportPresence: state => sendBrowserPresence(session, state),
  };
}
