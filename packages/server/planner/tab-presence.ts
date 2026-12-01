import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type PlannerTabPresenceState = "alive" | "suspended" | "closing";

const VALID_STATES = new Set<string>(["alive", "suspended", "closing"]);
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_TRACKED_DOCS = 64;
const MAX_RETIRED_DOCS = 128;
const MAX_TAB_GENERATIONS = 64;

/**
 * Conservative browser launch policy:
 * - Neither slow cold bootstrap, dropped SSE, nor long background tab freeze
 *   re-enables browser launching purely on elapsed time (defaults: Infinity).
 * - Only positive signals re-enable bootstrap:
 *   1. Authentic document close (`closing` beacon past `reloadGraceMs`).
 *   2. Positive launcher failure (`releaseBrowserLaunch(launchId)`).
 * - Legacy anonymous SSE clients (no `docId`/`tabId`) cannot send `closing`
 *   beacons, so they protect while connected plus a bounded finite grace
 *   (`anonymousDisconnectGraceMs`) and never leave a permanent ghost marker.
 */
export const DEFAULT_BROWSER_OPEN_COOLDOWN_MS = Number.POSITIVE_INFINITY;
export const DEFAULT_RECONNECT_GRACE_MS = Number.POSITIVE_INFINITY;
export const DEFAULT_RELOAD_GRACE_MS = 2_500;
export const DEFAULT_SUSPENDED_GRACE_MS = Number.POSITIVE_INFINITY;
export const DEFAULT_ANONYMOUS_DISCONNECT_GRACE_MS = 3_000;

export function isPlannerTabPresenceState(value: unknown): value is PlannerTabPresenceState {
  return typeof value === "string" && VALID_STATES.has(value);
}

export function normalizePlannerTabId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return ID_PATTERN.test(trimmed) ? trimmed : undefined;
}

export function normalizePositiveInt(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 1 ? value : undefined;
  }
  if (typeof value === "string" && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
  }
  return undefined;
}

interface DocEntry {
  docId: string;
  tabId?: string;
  gen?: number;
  lastSeq: number;
  state: "connected" | "alive" | "suspended" | "reconnecting" | "closing";
  sseConnections: number;
  updatedAt: number;
}

interface PersistedDocEntry {
  docId: string;
  tabId?: string;
  gen?: number;
  lastSeq: number;
  state: "alive" | "suspended" | "reconnecting" | "closing";
  updatedAt: number;
}

interface PersistedPresenceV2 {
  version: 2;
  pendingLaunch: { launchId: string; grantedAt: number } | null;
  docs: PersistedDocEntry[];
  retiredDocs: Array<{ docId: string; retiredAt: number }>;
  tabLatestGen: Array<{ tabId: string; docId: string; gen: number }>;
}

export interface PlannerTabPresenceOptions {
  dataDir?: string;
  now?: () => number;
  browserOpenCooldownMs?: number;
  reconnectGraceMs?: number;
  reloadGraceMs?: number;
  suspendedGraceMs?: number;
  anonymousDisconnectGraceMs?: number;
}

export interface BrowserLaunchClaim {
  shouldOpenBrowser: boolean;
  launchId?: string;
}

function readPersistedState(filePath: string): PersistedPresenceV2 | null {
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as Partial<PersistedPresenceV2> | null;
    if (!raw || raw.version !== 2) return null;
    const pendingLaunch =
      raw.pendingLaunch &&
      typeof raw.pendingLaunch.launchId === "string" &&
      ID_PATTERN.test(raw.pendingLaunch.launchId) &&
      typeof raw.pendingLaunch.grantedAt === "number" &&
      Number.isFinite(raw.pendingLaunch.grantedAt)
        ? { launchId: raw.pendingLaunch.launchId, grantedAt: raw.pendingLaunch.grantedAt }
        : null;
    const docs: PersistedDocEntry[] = [];
    if (Array.isArray(raw.docs)) {
      for (const item of raw.docs) {
        if (!item || typeof item !== "object") continue;
        const docId = normalizePlannerTabId(item.docId);
        if (!docId) continue;
        const state = item.state;
        if (state !== "alive" && state !== "suspended" && state !== "reconnecting" && state !== "closing") continue;
        if (typeof item.updatedAt !== "number" || !Number.isFinite(item.updatedAt)) continue;
        const tabId = normalizePlannerTabId(item.tabId);
        const gen = normalizePositiveInt(item.gen);
        const lastSeq = typeof item.lastSeq === "number" && Number.isSafeInteger(item.lastSeq) && item.lastSeq >= 0
          ? item.lastSeq
          : 0;
        docs.push({
          docId,
          ...(tabId !== undefined ? { tabId } : {}),
          ...(gen !== undefined ? { gen } : {}),
          lastSeq,
          state,
          updatedAt: item.updatedAt,
        });
      }
    }
    const retiredDocs: Array<{ docId: string; retiredAt: number }> = [];
    if (Array.isArray(raw.retiredDocs)) {
      for (const item of raw.retiredDocs) {
        if (!item || typeof item !== "object") continue;
        const docId = normalizePlannerTabId(item.docId);
        if (!docId || typeof item.retiredAt !== "number" || !Number.isFinite(item.retiredAt)) continue;
        retiredDocs.push({ docId, retiredAt: item.retiredAt });
      }
    }
    const tabLatestGen: Array<{ tabId: string; docId: string; gen: number }> = [];
    if (Array.isArray(raw.tabLatestGen)) {
      for (const item of raw.tabLatestGen) {
        if (!item || typeof item !== "object") continue;
        const tabId = normalizePlannerTabId(item.tabId);
        const docId = normalizePlannerTabId(item.docId);
        const gen = normalizePositiveInt(item.gen);
        if (!tabId || !docId || gen === undefined) continue;
        tabLatestGen.push({ tabId, docId, gen });
      }
    }
    return { version: 2, pendingLaunch, docs, retiredDocs, tabLatestGen };
  } catch {
    return null;
  }
}

export function createPlannerTabPresence({
  dataDir,
  now = Date.now,
  browserOpenCooldownMs = DEFAULT_BROWSER_OPEN_COOLDOWN_MS,
  reconnectGraceMs = DEFAULT_RECONNECT_GRACE_MS,
  reloadGraceMs = DEFAULT_RELOAD_GRACE_MS,
  suspendedGraceMs = DEFAULT_SUSPENDED_GRACE_MS,
  anonymousDisconnectGraceMs = DEFAULT_ANONYMOUS_DISCONNECT_GRACE_MS,
}: PlannerTabPresenceOptions = {}) {
  const persistencePath = dataDir ? join(dataDir, "planner", "tab-presence.json") : undefined;

  const docs = new Map<string, DocEntry>();
  const retiredDocs = new Map<string, number>();
  const tabLatestGen = new Map<string, { docId: string; gen: number }>();
  let anonymousSseCount = 0;
  let lastAnonymousDisconnectAt: number | undefined;
  let pendingLaunch: { launchId: string; grantedAt: number } | undefined;

  if (persistencePath) {
    const restored = readPersistedState(persistencePath);
    if (restored) {
      pendingLaunch = restored.pendingLaunch ?? undefined;
      for (const item of restored.docs) {
        docs.set(item.docId, {
          ...item,
          sseConnections: 0,
        });
      }
      for (const item of restored.retiredDocs) {
        retiredDocs.set(item.docId, item.retiredAt);
      }
      for (const item of restored.tabLatestGen) {
        tabLatestGen.set(item.tabId, { docId: item.docId, gen: item.gen });
      }
    }
  }

  const saveState = (): void => {
    if (!persistencePath) return;
    const payload: PersistedPresenceV2 = {
      version: 2,
      pendingLaunch: pendingLaunch ? { ...pendingLaunch } : null,
      docs: [...docs.values()].map((entry) => ({
        docId: entry.docId,
        ...(entry.tabId !== undefined ? { tabId: entry.tabId } : {}),
        ...(entry.gen !== undefined ? { gen: entry.gen } : {}),
        lastSeq: entry.lastSeq,
        state: entry.state === "connected" ? "reconnecting" : entry.state,
        updatedAt: entry.updatedAt,
      })),
      retiredDocs: [...retiredDocs.entries()].map(([docId, retiredAt]) => ({ docId, retiredAt })),
      tabLatestGen: [...tabLatestGen.entries()].map(([tabId, value]) => ({
        tabId,
        docId: value.docId,
        gen: value.gen,
      })),
    };
    const tmpPath = `${persistencePath}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`;
    try {
      mkdirSync(dirname(persistencePath), { recursive: true, mode: 0o700 });
      writeFileSync(tmpPath, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
      renameSync(tmpPath, persistencePath);
    } catch {
      try { unlinkSync(tmpPath); } catch { /* Best-effort temp cleanup. */ }
    }
  };

  const recordRetired = (docId: string, time: number): void => {
    retiredDocs.delete(docId);
    retiredDocs.set(docId, time);
    while (retiredDocs.size > MAX_RETIRED_DOCS) {
      const oldest = retiredDocs.keys().next().value;
      if (oldest === undefined) break;
      retiredDocs.delete(oldest);
    }
  };

  const recordTabGen = (tabId: string, docId: string, gen: number): void => {
    const prev = tabLatestGen.get(tabId);
    if (!prev || gen >= prev.gen) {
      tabLatestGen.delete(tabId);
      tabLatestGen.set(tabId, { docId, gen });
      while (tabLatestGen.size > MAX_TAB_GENERATIONS) {
        const oldest = tabLatestGen.keys().next().value;
        if (oldest === undefined) break;
        tabLatestGen.delete(oldest);
      }
    }
  };

  const retireDoc = (docId: string, time: number): void => {
    docs.delete(docId);
    recordRetired(docId, time);
  };

  const supersedeOlderTabDocs = (tabId: string | undefined, newDocId: string, newGen: number | undefined, time: number): void => {
    if (!tabId || newGen === undefined) return;
    recordTabGen(tabId, newDocId, newGen);
    for (const [otherDocId, other] of [...docs.entries()]) {
      if (otherDocId === newDocId || other.tabId !== tabId) continue;
      // Never retire an actively connected sibling (protects distinct duplicated tabs).
      if (other.sseConnections > 0) continue;
      if (other.gen !== undefined && other.gen < newGen) {
        retireDoc(otherDocId, time);
      }
    }
  };

  const isExpired = (entry: DocEntry, time: number): boolean => {
    if (entry.sseConnections > 0) return false;
    const elapsed = time - entry.updatedAt;
    if (entry.state === "closing") return elapsed >= reloadGraceMs;
    if (entry.state === "suspended") return elapsed >= suspendedGraceMs;
    return elapsed >= reconnectGraceMs;
  };

  const prune = (time: number): boolean => {
    let changed = false;
    for (const [id, entry] of [...docs.entries()]) {
      if (isExpired(entry, time)) {
        retireDoc(id, time);
        changed = true;
      }
    }
    if (lastAnonymousDisconnectAt !== undefined && time - lastAnonymousDisconnectAt >= anonymousDisconnectGraceMs) {
      lastAnonymousDisconnectAt = undefined;
    }
    if (changed) saveState();
    return changed;
  };

  const enforceCap = (): void => {
    while (docs.size > MAX_TRACKED_DOCS) {
      let oldestKey: string | undefined;
      let oldestTime = Infinity;
      for (const [id, entry] of docs) {
        if (entry.sseConnections > 0) continue;
        if (entry.updatedAt < oldestTime) {
          oldestTime = entry.updatedAt;
          oldestKey = id;
        }
      }
      if (!oldestKey) break;
      docs.delete(oldestKey);
    }
  };

  return {
    onSseConnect(rawDocId?: string, rawTabId?: string, rawGen?: number): void {
      const time = now();
      prune(time);
      pendingLaunch = undefined;
      const tabId = normalizePlannerTabId(rawTabId);
      const docId = normalizePlannerTabId(rawDocId) ?? tabId;
      const gen = normalizePositiveInt(rawGen);
      if (!docId) {
        anonymousSseCount++;
        lastAnonymousDisconnectAt = undefined;
        saveState();
        return;
      }
      if (retiredDocs.has(docId)) return;
      supersedeOlderTabDocs(tabId, docId, gen, time);
      const existing = docs.get(docId);
      docs.set(docId, {
        docId,
        ...(tabId !== undefined ? { tabId } : existing?.tabId !== undefined ? { tabId: existing.tabId } : {}),
        ...(gen !== undefined ? { gen } : existing?.gen !== undefined ? { gen: existing.gen } : {}),
        lastSeq: existing?.lastSeq ?? 0,
        state: "connected",
        sseConnections: (existing?.sseConnections ?? 0) + 1,
        updatedAt: time,
      });
      enforceCap();
      saveState();
    },

    onSseDisconnect(rawDocId?: string, rawTabId?: string): void {
      const time = now();
      const tabId = normalizePlannerTabId(rawTabId);
      const docId = normalizePlannerTabId(rawDocId) ?? tabId;
      if (!docId) {
        anonymousSseCount = Math.max(0, anonymousSseCount - 1);
        if (anonymousSseCount === 0) {
          lastAnonymousDisconnectAt = time;
        }
        prune(time);
        return;
      }
      const existing = docs.get(docId);
      if (existing) {
        existing.sseConnections = Math.max(0, existing.sseConnections - 1);
        if (existing.sseConnections === 0) {
          const latestForTab = existing.tabId ? tabLatestGen.get(existing.tabId) : undefined;
          if (latestForTab && existing.gen !== undefined && existing.gen < latestForTab.gen) {
            retireDoc(docId, time);
          } else {
            if (existing.state === "connected" || existing.state === "alive") {
              existing.state = "reconnecting";
            }
            existing.updatedAt = time;
          }
        }
      }
      if (!prune(time)) saveState();
    },

    reportPresence(
      rawTabId: string,
      state: PlannerTabPresenceState,
      rawDocId?: string,
      rawGen?: number,
      rawSeq?: number,
    ): boolean {
      const tabId = normalizePlannerTabId(rawTabId);
      const docId = normalizePlannerTabId(rawDocId) ?? tabId;
      if (!docId) return false;
      const gen = normalizePositiveInt(rawGen);
      const seq = normalizePositiveInt(rawSeq);
      const time = now();
      prune(time);

      // Never allow a retired document to resurrect from late/reordered beacons.
      if (retiredDocs.has(docId)) return true;

      // Ignore events from an older generation of the same tab once a newer generation exists.
      if (tabId && gen !== undefined) {
        const latest = tabLatestGen.get(tabId);
        if (latest && gen < latest.gen && !docs.has(docId)) {
          recordRetired(docId, time);
          saveState();
          return true;
        }
      }

      const existing = docs.get(docId);
      // Drop out-of-order older events for the same document instance.
      if (existing && seq !== undefined && seq <= existing.lastSeq) return true;

      const lastSeq = seq !== undefined ? Math.max(existing?.lastSeq ?? 0, seq) : (existing?.lastSeq ?? 0);
      const sseConnections = existing?.sseConnections ?? 0;

      if (state === "closing") {
        if (!existing && docs.size > 0) {
          recordRetired(docId, time);
          saveState();
          return true;
        }
        docs.set(docId, {
          docId,
          ...(tabId !== undefined ? { tabId } : existing?.tabId !== undefined ? { tabId: existing.tabId } : {}),
          ...(gen !== undefined ? { gen } : existing?.gen !== undefined ? { gen: existing.gen } : {}),
          lastSeq,
          state: "closing",
          sseConnections,
          updatedAt: time,
        });
        enforceCap();
        saveState();
        return true;
      }

      pendingLaunch = undefined;
      supersedeOlderTabDocs(tabId, docId, gen, time);
      docs.set(docId, {
        docId,
        ...(tabId !== undefined ? { tabId } : existing?.tabId !== undefined ? { tabId: existing.tabId } : {}),
        ...(gen !== undefined ? { gen } : existing?.gen !== undefined ? { gen: existing.gen } : {}),
        lastSeq,
        state: state === "alive" && sseConnections > 0 ? "connected" : state,
        sseConnections,
        updatedAt: time,
      });
      enforceCap();
      saveState();
      return true;
    },

    hasReusableTab(time = now()): boolean {
      prune(time);
      return anonymousSseCount > 0 || docs.size > 0 || lastAnonymousDisconnectAt !== undefined;
    },

    claimBrowserLaunch(time = now()): BrowserLaunchClaim {
      if (this.hasReusableTab(time)) return { shouldOpenBrowser: false };
      if (pendingLaunch !== undefined && time - pendingLaunch.grantedAt < browserOpenCooldownMs) {
        return { shouldOpenBrowser: false };
      }
      const launchId = randomBytes(12).toString("hex");
      pendingLaunch = { launchId, grantedAt: time };
      saveState();
      return { shouldOpenBrowser: true, launchId };
    },

    releaseBrowserLaunch(launchId: string): boolean {
      if (!launchId || pendingLaunch?.launchId !== launchId) return false;
      pendingLaunch = undefined;
      saveState();
      return true;
    },

    trackedDocCount(time = now()): number {
      prune(time);
      return docs.size;
    },
  };
}
