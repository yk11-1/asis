import { useCallback, useEffect, useRef } from 'react';
import type { Annotation } from '@plannotator/ui/types';

export const UNIFIED_DRAFT_STORAGE_PREFIX = 'asis-unified-draft:';
export const UNIFIED_DRAFT_VERSION = 1;
export const UNIFIED_DRAFT_MAX_BYTES = 256 * 1024;
const UNIFIED_DRAFT_DEBOUNCE_MS = 150;

export interface UnifiedDraftData {
  annotations: Annotation[];
  commentDraft: string;
}

export interface UnifiedDraftSnapshot extends UnifiedDraftData {
  version: typeof UNIFIED_DRAFT_VERSION;
  roundKey: string;
  updatedAt: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function getUnifiedDraftStorageKey(planId: string): string {
  return `${UNIFIED_DRAFT_STORAGE_PREFIX}${planId}`;
}

export function formatUnifiedRoundKey(version: number, contentSha256: string): string {
  return `v${version}:${contentSha256}`;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore restricted storage access.
  }
  return null;
}

function measureUtf8Bytes(value: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(value).length;
  }
  return value.length;
}

function isValidAnnotationRecord(value: unknown): value is Annotation {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.type === 'string' &&
    typeof candidate.originalText === 'string'
  );
}

export function readUnifiedDraft(
  planId: string,
  expectedRoundKey: string,
  storage: StorageLike | null = getDefaultStorage(),
): UnifiedDraftData | null {
  if (!storage || !planId || !expectedRoundKey) return null;
  try {
    const raw = storage.getItem(getUnifiedDraftStorageKey(planId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as Record<string, unknown>;
    if (record.version !== UNIFIED_DRAFT_VERSION) return null;
    if (typeof record.roundKey !== 'string' || record.roundKey !== expectedRoundKey) return null;
    if (!Array.isArray(record.annotations) || typeof record.commentDraft !== 'string') return null;

    const annotations = record.annotations.filter(isValidAnnotationRecord);
    const commentDraft = record.commentDraft;
    if (annotations.length === 0 && commentDraft === '') return null;

    return { annotations, commentDraft };
  } catch {
    return null;
  }
}

export function saveUnifiedDraft(
  planId: string,
  roundKey: string,
  data: UnifiedDraftData,
  options?: {
    storage?: StorageLike | null;
    maxBytes?: number;
    now?: number;
  },
): boolean {
  const storage = options?.storage === undefined ? getDefaultStorage() : options.storage;
  if (!storage || !planId || !roundKey) return false;

  const key = getUnifiedDraftStorageKey(planId);
  if (data.annotations.length === 0 && data.commentDraft === '') {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore storage errors.
    }
    return false;
  }

  const snapshot: UnifiedDraftSnapshot = {
    version: UNIFIED_DRAFT_VERSION,
    roundKey,
    annotations: data.annotations,
    commentDraft: data.commentDraft,
    updatedAt: options?.now ?? Date.now(),
  };

  try {
    const serialized = JSON.stringify(snapshot);
    const maxBytes = options?.maxBytes ?? UNIFIED_DRAFT_MAX_BYTES;
    if (measureUtf8Bytes(serialized) > maxBytes) {
      return false;
    }
    storage.setItem(key, serialized);
    return true;
  } catch {
    return false;
  }
}

export function clearUnifiedDraft(
  planId: string,
  storage: StorageLike | null = getDefaultStorage(),
): void {
  if (!storage || !planId) return;
  try {
    storage.removeItem(getUnifiedDraftStorageKey(planId));
  } catch {
    // Ignore storage errors.
  }
}

export interface UseUnifiedDraftPersistenceOptions {
  enabled: boolean;
  planId: string | null;
  roundKey: string | null;
  annotations: Annotation[];
  commentDraft: string;
  debounceMs?: number;
}

export function useUnifiedDraftPersistence({
  enabled,
  planId,
  roundKey,
  annotations,
  commentDraft,
  debounceMs = UNIFIED_DRAFT_DEBOUNCE_MS,
}: UseUnifiedDraftPersistenceOptions) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = useRef<{
    planId: string;
    roundKey: string;
    annotations: Annotation[];
    commentDraft: string;
  } | null>(null);
  const suppressedPlanIdRef = useRef<string | null>(null);
  const previousValuesRef = useRef<{
    planId: string | null;
    roundKey: string | null;
    annotations: Annotation[];
    commentDraft: string;
  } | null>(null);

  const cancelPending = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    pendingRef.current = null;
  }, []);

  const flushPending = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    pendingRef.current = null;
    if (!pending) return;
    saveUnifiedDraft(pending.planId, pending.roundKey, {
      annotations: pending.annotations,
      commentDraft: pending.commentDraft,
    });
  }, []);

  const clearDraft = useCallback((targetPlanId?: string | null) => {
    const resolvedPlanId = targetPlanId ?? planId;
    if (!resolvedPlanId) {
      cancelPending();
      return;
    }
    if (!pendingRef.current || pendingRef.current.planId === resolvedPlanId) {
      cancelPending();
    }
    suppressedPlanIdRef.current = resolvedPlanId;
    clearUnifiedDraft(resolvedPlanId);
  }, [cancelPending, planId]);

  useEffect(() => {
    const prev = previousValuesRef.current;
    previousValuesRef.current = { planId, roundKey, annotations, commentDraft };

    if (
      pendingRef.current &&
      (!enabled || pendingRef.current.planId !== planId || pendingRef.current.roundKey !== roundKey)
    ) {
      flushPending();
    }

    if (!enabled || !planId || !roundKey) {
      cancelPending();
      return;
    }

    const roundOrPlanChanged = !prev || prev.planId !== planId || prev.roundKey !== roundKey;
    const draftEdited =
      prev !== null &&
      prev.planId === planId &&
      prev.roundKey === roundKey &&
      (prev.annotations !== annotations || prev.commentDraft !== commentDraft);

    if (suppressedPlanIdRef.current === planId) {
      if (!draftEdited && !roundOrPlanChanged) {
        return;
      }
      if (draftEdited) {
        suppressedPlanIdRef.current = null;
      } else if (roundOrPlanChanged) {
        suppressedPlanIdRef.current = null;
      }
    }

    pendingRef.current = { planId, roundKey, annotations, commentDraft };
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
    }
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (!pending) return;
      saveUnifiedDraft(pending.planId, pending.roundKey, {
        annotations: pending.annotations,
        commentDraft: pending.commentDraft,
      });
    }, debounceMs);

    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [enabled, planId, roundKey, annotations, commentDraft, debounceMs, cancelPending, flushPending]);

  useEffect(() => {
    const handlePageHide = () => {
      flushPending();
    };
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      flushPending();
    };
  }, [flushPending]);

  return { clearDraft, flushPending };
}
