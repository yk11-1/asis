import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { subscribePlannerEvents } from '../../hooks/plannerSharedEvents';
import { AsisV2Icon } from './types';

export type ConceptNoteAuthor = 'human' | 'ai' | 'paste';
export type ConceptNoteMark = 'yellow' | 'blue' | 'green' | 'rose';
export type ConceptNoteRun = { text: string; by: ConceptNoteAuthor; mark?: ConceptNoteMark };
export type ConceptNoteItem = {
  id: string;
  title: string;
  runs: ConceptNoteRun[];
  updatedAt: string;
  history?: ConceptNoteRun[][];
  historyIndex?: number;
};

export interface AsisNotesPopoverProps {
  planId: string;
  projectId: string;
}

const AUTHORS: ConceptNoteAuthor[] = ['human', 'ai', 'paste'];
const MARKS: ConceptNoteMark[] = ['yellow', 'blue', 'green', 'rose'];

const MARK_OPTIONS: ReadonlyArray<{ mark: ConceptNoteMark; label: string }> = [
  { mark: 'yellow', label: 'Remarcar amarillo' },
  { mark: 'blue', label: 'Remarcar azul' },
  { mark: 'green', label: 'Remarcar verde' },
  { mark: 'rose', label: 'Remarcar rosa' },
];

function normalizeTitle(title: string): string {
  return title.trim().toLocaleLowerCase('es').normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

function isNoteEmpty(note: Pick<ConceptNoteItem, 'title' | 'runs'>): boolean {
  return !note.title.trim() && !note.runs.some((run) => run.text.trim().length > 0);
}

function createDraftNote(): ConceptNoteItem {
  const initialRuns: ConceptNoteRun[] = [];
  return {
    id: typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `note-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    title: '',
    runs: initialRuns,
    updatedAt: new Date().toISOString(),
    history: [initialRuns],
    historyIndex: 0,
  };
}

function coalesceRuns(
  chars: Array<{ char: string; by: ConceptNoteAuthor; mark?: ConceptNoteMark }>,
): ConceptNoteRun[] {
  const out: ConceptNoteRun[] = [];
  for (const item of chars) {
    const last = out[out.length - 1];
    if (last && last.by === item.by && last.mark === item.mark) {
      last.text += item.char;
    } else {
      out.push(item.mark ? { text: item.char, by: item.by, mark: item.mark } : { text: item.char, by: item.by });
    }
  }
  return out;
}

function sanitizeServerNotes(raw: unknown): ConceptNoteItem[] {
  if (!Array.isArray(raw)) return [];
  const out: ConceptNoteItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    if (typeof item.id !== 'string' || !item.id.trim() || typeof item.title !== 'string' || !Array.isArray(item.runs)) {
      continue;
    }
    const runs: ConceptNoteRun[] = [];
    for (const run of item.runs) {
      if (!run || typeof run !== 'object') continue;
      const r = run as Record<string, unknown>;
      if (typeof r.text === 'string' && AUTHORS.includes(r.by as ConceptNoteAuthor)) {
        const mark = MARKS.includes(r.mark as ConceptNoteMark) ? (r.mark as ConceptNoteMark) : undefined;
        runs.push(mark ? { text: r.text, by: r.by as ConceptNoteAuthor, mark } : { text: r.text, by: r.by as ConceptNoteAuthor });
      }
    }
    out.push({
      id: item.id,
      title: item.title,
      runs,
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
      history: [runs],
      historyIndex: 0,
    });
  }
  return out;
}

function noteContentKey(note: Pick<ConceptNoteItem, 'title' | 'runs'>): string {
  return JSON.stringify([
    note.title,
    note.runs.map(({ text, by, mark }) => (mark ? [text, by, mark] : [text, by])),
  ]);
}

function toPayloadNotes(notes: readonly ConceptNoteItem[]) {
  return notes
    .filter((note) => !isNoteEmpty(note))
    .map(({ id, title, runs, updatedAt }) => ({
      id,
      title,
      runs: runs.map(({ text, by, mark }) => (mark ? { text, by, mark } : { text, by })),
      updatedAt,
    }));
}

function mergeNoteRunsOnConflict(
  local: ConceptNoteItem,
  server: ConceptNoteItem,
  base: ConceptNoteItem | undefined,
): ConceptNoteRun[] {
  const baseRuns = base?.runs ?? [];
  const serverExtendsBase =
    baseRuns.length <= server.runs.length &&
    baseRuns.every(
      (run, idx) =>
        server.runs[idx]?.text === run.text &&
        server.runs[idx]?.by === run.by &&
        server.runs[idx]?.mark === run.mark,
    );
  const appendedRemoteRuns = serverExtendsBase
    ? server.runs.slice(baseRuns.length)
    : server.runs.filter(
        (run) =>
          run.by === 'ai' &&
          !local.runs.some((localRun) => localRun.by === 'ai' && localRun.text === run.text),
      );
  if (appendedRemoteRuns.length === 0) return local.runs;
  const lastLocalText = local.runs[local.runs.length - 1]?.text ?? '';
  const firstRemote = appendedRemoteRuns[0]!;
  const needsNewline =
    lastLocalText.length > 0 &&
    !lastLocalText.endsWith('\n') &&
    !firstRemote.text.startsWith('\n');
  const adjustedRemote = needsNewline
    ? [{ ...firstRemote, text: `\n${firstRemote.text}` }, ...appendedRemoteRuns.slice(1)]
    : appendedRemoteRuns;
  return [...local.runs, ...adjustedRemote];
}

export function mergeConceptNotesOnConflict(
  localNotes: readonly ConceptNoteItem[],
  serverNotes: readonly ConceptNoteItem[],
  baseById: ReadonlyMap<string, ConceptNoteItem>,
): ConceptNoteItem[] {
  const localById = new Map(localNotes.map((note) => [note.id, note]));
  const serverById = new Map(serverNotes.map((note) => [note.id, note]));
  const deletedLocally = new Set<string>();
  for (const id of baseById.keys()) {
    if (!localById.has(id)) deletedLocally.add(id);
  }

  const merged: ConceptNoteItem[] = [];
  for (const local of localNotes) {
    const server = serverById.get(local.id);
    if (!server) {
      merged.push(local);
      continue;
    }
    const base = baseById.get(local.id);
    const baseKey = base ? noteContentKey(base) : null;
    const localChanged = baseKey === null || noteContentKey(local) !== baseKey;
    const serverChanged = baseKey === null || noteContentKey(server) !== baseKey;
    if (!localChanged && serverChanged) {
      merged.push(server);
    } else if (!serverChanged) {
      merged.push(local);
    } else {
      const mergedRuns = mergeNoteRunsOnConflict(local, server, base);
      merged.push({
        ...local,
        title: local.title.trim() ? local.title : server.title,
        runs: mergedRuns,
        updatedAt: local.updatedAt >= server.updatedAt ? local.updatedAt : server.updatedAt,
        history: [mergedRuns],
        historyIndex: 0,
      });
    }
  }

  for (const server of serverNotes) {
    if (localById.has(server.id)) continue;
    const base = baseById.get(server.id);
    const serverChanged = !base || noteContentKey(server) !== noteContentKey(base);
    if (deletedLocally.has(server.id) && !serverChanged) continue;
    merged.push(server);
  }

  return merged;
}

export const AsisNotesPopover: React.FC<AsisNotesPopoverProps> = ({ planId, projectId }) => {
  const popoverId = useId();
  const dropdownId = useId();
  const [open, setOpen] = useState(false);
  const [loadedProject, setLoadedProject] = useState<string | null>(null);
  const [notes, setNotes] = useState<ConceptNoteItem[]>(() => [createDraftNote()]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [revision, setRevision] = useState<number>(0);
  const [saveError, setSaveError] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const selectorBarRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const dropdownTriggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const focusTitleRef = useRef(false);
  const focusSearchRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const savingRef = useRef(false);
  const pendingReloadRevisionRef = useRef<number | null>(null);
  const reloadConceptNotesRef = useRef<(() => void) | null>(null);
  const lastSyncedNotesRef = useRef<Map<string, ConceptNoteItem>>(new Map());
  const revisionRef = useRef(0);
  const notesRef = useRef(notes);
  const selectedIdRef = useRef(selectedId);
  notesRef.current = notes;
  revisionRef.current = revision;
  selectedIdRef.current = selectedId;

  const rememberSyncedNotes = useCallback((list: readonly ConceptNoteItem[]) => {
    const next = new Map<string, ConceptNoteItem>();
    for (const note of list) {
      if (!isNoteEmpty(note)) next.set(note.id, note);
    }
    lastSyncedNotesRef.current = next;
  }, []);

  const activeIndex = Math.max(0, notes.findIndex((note) => note.id === selectedId));
  const active = notes[activeIndex] ?? notes[0];
  const visibleNotes = query.trim()
    ? notes.filter((note) => normalizeTitle(note.title).includes(normalizeTitle(query)))
    : notes;

  const persistNotes = useCallback(async (nextNotes: ConceptNoteItem[], targetPlanId = planId) => {
    const payloadNotes = toPayloadNotes(nextNotes);

    savingRef.current = true;
    try {
      const res = await fetch(`/api/planner/plans/${encodeURIComponent(targetPlanId)}/concept-notes`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedRevision: revisionRef.current,
          notes: payloadNotes,
        }),
      });
      if (res.status === 409) {
        const data = await res.json().catch(() => null) as {
          current?: { revision?: number; notes?: unknown };
        } | null;
        if (typeof data?.current?.revision === 'number') {
          const serverNotes = sanitizeServerNotes(data.current.notes);
          const mergedNotes = mergeConceptNotesOnConflict(
            nextNotes,
            serverNotes,
            lastSyncedNotesRef.current,
          );
          const mergedPayload = toPayloadNotes(mergedNotes);
          revisionRef.current = data.current.revision;
          setRevision(data.current.revision);
          const retry = await fetch(`/api/planner/plans/${encodeURIComponent(targetPlanId)}/concept-notes`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              expectedRevision: revisionRef.current,
              notes: mergedPayload,
            }),
          });
          if (retry.ok) {
            const saved = await retry.json() as { revision: number; notes?: unknown };
            const savedNotes = Array.isArray(saved.notes)
              ? sanitizeServerNotes(saved.notes)
              : mergedNotes;
            revisionRef.current = saved.revision;
            setRevision(saved.revision);
            rememberSyncedNotes(savedNotes);
            const nextStateNotes =
              notesRef.current === nextNotes
                ? (savedNotes.length > 0 ? savedNotes : [createDraftNote()])
                : mergeConceptNotesOnConflict(notesRef.current, savedNotes, lastSyncedNotesRef.current);
            setNotes(nextStateNotes);
            const currentSelected = selectedIdRef.current;
            setSelectedId(
              nextStateNotes.some((note) => note.id === currentSelected)
                ? currentSelected
                : nextStateNotes[0].id,
            );
            setSaveError(false);
            return true;
          }
        }
        setSaveError(true);
        return false;
      }
      if (!res.ok) {
        setSaveError(true);
        return false;
      }
      const saved = await res.json() as { revision: number };
      revisionRef.current = saved.revision;
      setRevision(saved.revision);
      rememberSyncedNotes(nextNotes);
      setSaveError(false);
      return true;
    } catch {
      setSaveError(true);
      return false;
    } finally {
      savingRef.current = false;
      if (pendingReloadRevisionRef.current !== null && saveTimerRef.current === null) {
        const neededRevision = pendingReloadRevisionRef.current;
        pendingReloadRevisionRef.current = null;
        if (neededRevision > revisionRef.current) {
          reloadConceptNotesRef.current?.();
        }
      }
    }
  }, [planId, rememberSyncedNotes]);

  const scheduleSave = useCallback((nextNotes: ConceptNoteItem[]) => {
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void persistNotes(nextNotes);
    }, 350);
  }, [persistNotes]);

  const flushSave = useCallback((nextNotes = notesRef.current) => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    void persistNotes(nextNotes);
  }, [persistNotes]);

  useEffect(() => {
    let cancelled = false;
    setLoadedProject(null);
    setSaveError(false);
    setConfirmDelete(false);
    setDropdownOpen(false);
    setQuery('');
    setSelection(null);
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    void fetch(`/api/planner/plans/${encodeURIComponent(planId)}/concept-notes`)
      .then(async (res) => {
        if (!res.ok) throw new Error('load_failed');
        return await res.json() as { projectId: string; revision: number; notes: unknown };
      })
      .then((data) => {
        if (cancelled) return;
        const parsed = sanitizeServerNotes(data.notes);
        const nextNotes = parsed.length > 0 ? parsed : [createDraftNote()];
        revisionRef.current = data.revision ?? 0;
        setRevision(revisionRef.current);
        rememberSyncedNotes(parsed);
        setNotes(nextNotes);
        setSelectedId(nextNotes[0].id);
        setLoadedProject(projectId);
      })
      .catch(() => {
        if (cancelled) return;
        const fallback = [createDraftNote()];
        revisionRef.current = 0;
        setRevision(0);
        rememberSyncedNotes([]);
        setNotes(fallback);
        setSelectedId(fallback[0].id);
        setLoadedProject(projectId);
      });

    return () => {
      cancelled = true;
      pendingReloadRevisionRef.current = null;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [planId, projectId, rememberSyncedNotes]);

  useEffect(() => {
    let cancelled = false;
    let reloadInFlight = false;

    const markPendingReload = (minRevision: number) => {
      pendingReloadRevisionRef.current = Math.max(pendingReloadRevisionRef.current ?? 0, minRevision);
    };

    const reloadConceptNotes = (minRevision = revisionRef.current + 1) => {
      if (cancelled || reloadInFlight) return;
      if (saveTimerRef.current !== null || savingRef.current) {
        markPendingReload(minRevision);
        return;
      }
      reloadInFlight = true;
      void fetch(`/api/planner/plans/${encodeURIComponent(planId)}/concept-notes`)
        .then(async (res) => {
          if (!res.ok) return null;
          return await res.json() as { projectId?: string; revision?: number; notes?: unknown };
        })
        .then((data) => {
          if (cancelled || !data) return;
          const nextRevision = typeof data.revision === 'number' ? data.revision : 0;
          if (saveTimerRef.current !== null || savingRef.current) {
            if (nextRevision > revisionRef.current) markPendingReload(nextRevision);
            return;
          }
          if (nextRevision <= revisionRef.current) return;
          const parsed = sanitizeServerNotes(data.notes);
          const nextNotes = parsed.length > 0 ? parsed : [createDraftNote()];
          revisionRef.current = nextRevision;
          setRevision(nextRevision);
          rememberSyncedNotes(parsed);
          setNotes(nextNotes);
          const currentSelected = selectedIdRef.current;
          setSelectedId(
            nextNotes.some((note) => note.id === currentSelected)
              ? currentSelected
              : nextNotes[0].id,
          );
          setSaveError(false);
        })
        .catch(() => {})
        .finally(() => {
          reloadInFlight = false;
        });
    };

    reloadConceptNotesRef.current = reloadConceptNotes;

    const unsubscribe = subscribePlannerEvents({
      onFrame(name, data) {
        if (name !== 'concept_notes.updated') return;
        let parsed: { projectId?: unknown; revision?: unknown } | null = null;
        try {
          parsed = JSON.parse(data) as { projectId?: unknown; revision?: unknown };
        } catch {
          return;
        }
        if (parsed?.projectId !== projectId) return;
        if (typeof parsed.revision !== 'number' || parsed.revision <= revisionRef.current) return;
        if (saveTimerRef.current !== null || savingRef.current) {
          markPendingReload(parsed.revision);
          return;
        }
        reloadConceptNotes(parsed.revision);
      },
      onStatus() {},
      onCatchUp() {
        reloadConceptNotes(revisionRef.current + 1);
      },
    });

    return () => {
      cancelled = true;
      if (reloadConceptNotesRef.current === reloadConceptNotes) {
        reloadConceptNotesRef.current = null;
      }
      unsubscribe();
    };
  }, [planId, projectId, rememberSyncedNotes]);

  useEffect(() => {
    if (!open || loadedProject !== projectId) return;
    if (pendingReloadRevisionRef.current === null) return;
    if (saveTimerRef.current !== null || savingRef.current) return;
    const neededRevision = pendingReloadRevisionRef.current;
    pendingReloadRevisionRef.current = null;
    if (neededRevision > revisionRef.current) {
      reloadConceptNotesRef.current?.();
    }
  }, [open, loadedProject, projectId]);

  const closeDropdown = useCallback((restoreFocus = false) => {
    const returnToSearch = focusSearchRef.current;
    focusSearchRef.current = false;
    setQuery('');
    setDropdownOpen(false);
    if (restoreFocus) {
      (returnToSearch ? searchButtonRef.current : dropdownTriggerRef.current)?.focus();
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (!popoverRef.current?.contains(target)) {
        setOpen(false);
        return;
      }
      if (
        dropdownOpen &&
        !dropdownRef.current?.contains(target) &&
        !selectorBarRef.current?.contains(target)
      ) {
        closeDropdown(false);
      }
    };
    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (dropdownOpen) {
        closeDropdown(true);
        return;
      }
      if (selection !== null) {
        setSelection(null);
        return;
      }
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleDocumentKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleDocumentKeyDown);
    };
  }, [open, dropdownOpen, selection, closeDropdown]);

  useEffect(() => {
    if (!open) {
      setNotes((current) => {
        if (current.length <= 1) return current;
        const filtered = current.filter((note) => !isNoteEmpty(note));
        if (filtered.length === current.length) return current;
        const next = filtered.length > 0 ? filtered : [createDraftNote()];
        if (!next.some((note) => note.id === selectedId)) setSelectedId(next[0].id);
        return next;
      });
      setDropdownOpen(false);
      setQuery('');
      setConfirmDelete(false);
      setSelection(null);
    }
  }, [open, selectedId]);

  useEffect(() => {
    if (focusTitleRef.current && open) {
      titleInputRef.current?.focus();
      focusTitleRef.current = false;
    }
  }, [active.id, open]);

  useEffect(() => {
    if (dropdownOpen && focusSearchRef.current) {
      searchInputRef.current?.focus();
    }
  }, [dropdownOpen]);

  const openNote = (id: string) => {
    setNotes((current) => {
      const curActive = current.find((note) => note.id === active.id);
      if (curActive && id !== curActive.id && isNoteEmpty(curActive) && current.length > 1) {
        return current.filter((note) => note.id !== curActive.id);
      }
      return current;
    });
    setSelectedId(id);
    setConfirmDelete(false);
    setSelection(null);
    setQuery('');
    setDropdownOpen(false);
  };

  const stepNote = (delta: -1 | 1) => {
    if (notes.length <= 1) return;
    const nextIndex = (activeIndex + delta + notes.length) % notes.length;
    openNote(notes[nextIndex].id);
  };

  const createNote = () => {
    if (isNoteEmpty(active)) {
      titleInputRef.current?.focus();
      return;
    }
    const draft = createDraftNote();
    setNotes((current) => [draft, ...current]);
    setQuery('');
    setDropdownOpen(false);
    setConfirmDelete(false);
    setSelection(null);
    focusTitleRef.current = true;
    setSelectedId(draft.id);
  };

  const deleteActiveNote = () => {
    const remaining = notes.filter((note) => note.id !== active.id);
    const nextNotes = remaining.length > 0 ? remaining : [createDraftNote()];
    setNotes(nextNotes);
    setSelectedId(nextNotes[0].id);
    setConfirmDelete(false);
    setSelection(null);
    flushSave(nextNotes);
  };

  const applyRevision = (nextRuns: ConceptNoteRun[]) => {
    const now = new Date().toISOString();
    setNotes((current) => {
      const updated = current.map((note) => {
        if (note.id !== active.id) return note;
        const baseHistory = note.history ?? [note.runs];
        const baseIndex = note.historyIndex ?? 0;
        const history = [...baseHistory.slice(0, baseIndex + 1), nextRuns].slice(-30);
        return {
          ...note,
          runs: nextRuns,
          updatedAt: now,
          history,
          historyIndex: history.length - 1,
        };
      });
      scheduleSave(updated);
      return updated;
    });
  };

  const stepHistory = (delta: -1 | 1) => {
    const baseHistory = active.history ?? [active.runs];
    const baseIndex = active.historyIndex ?? 0;
    const nextIndex = baseIndex + delta;
    if (nextIndex < 0 || nextIndex >= baseHistory.length) return;
    const restoredRuns = baseHistory[nextIndex] ?? [];
    setSelection(null);
    setNotes((current) => {
      const updated = current.map((note) =>
        note.id === active.id
          ? { ...note, runs: restoredRuns, historyIndex: nextIndex, updatedAt: new Date().toISOString() }
          : note,
      );
      scheduleSave(updated);
      return updated;
    });
  };

  const handleTextareaChange = (event: React.ChangeEvent<HTMLTextAreaElement>) => {
    const currentText = active.runs.map((run) => run.text).join('');
    const chars = active.runs.flatMap((run) =>
      Array.from({ length: run.text.length }, (_, idx) => ({
        char: run.text[idx] ?? '',
        by: run.by,
        mark: run.mark,
      })),
    );
    const nextText = event.target.value;
    let pre = 0;
    while (pre < Math.min(currentText.length, nextText.length) && currentText[pre] === nextText[pre]) pre++;
    let suf = 0;
    while (
      suf < Math.min(currentText.length, nextText.length) - pre &&
      currentText[currentText.length - 1 - suf] === nextText[nextText.length - 1 - suf]
    ) {
      suf++;
    }
    const inserted = nextText.slice(pre, nextText.length - suf);
    const leftMark = pre > 0 ? chars[pre - 1]?.mark : undefined;
    const rightMark = suf > 0 ? chars[currentText.length - suf]?.mark : undefined;
    const inheritedMark = leftMark && leftMark === rightMark ? leftMark : undefined;
    const nextChars = [
      ...chars.slice(0, pre),
      ...Array.from({ length: inserted.length }, (_, idx) => ({
        char: inserted[idx] ?? '',
        by: 'human' as const,
        mark: inheritedMark,
      })),
      ...chars.slice(currentText.length - suf),
    ];
    setSelection(null);
    applyRevision(coalesceRuns(nextChars));
  };

  const syncSelection = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    if (start !== end) {
      setSelection({ start: Math.min(start, end), end: Math.max(start, end) });
    } else {
      setSelection(null);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleSelectionChange = () => {
      if (document.activeElement === textareaRef.current) {
        syncSelection();
      }
    };
    document.addEventListener('selectionchange', handleSelectionChange);
    return () => document.removeEventListener('selectionchange', handleSelectionChange);
  }, [open, syncSelection]);

  const applyHighlight = (mark: ConceptNoteMark | undefined) => {
    if (!selection) return;
    const endPos = selection.end;
    const chars = active.runs.flatMap((run) =>
      Array.from({ length: run.text.length }, (_, idx) => ({
        char: run.text[idx] ?? '',
        by: run.by,
        mark: run.mark,
      })),
    );
    const nextChars = chars.map((item, idx) =>
      idx >= selection.start && idx < selection.end ? { ...item, mark } : item,
    );
    applyRevision(coalesceRuns(nextChars));
    setSelection(null);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(endPos, endPos);
    });
  };

  const handlePopoverKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (dropdownOpen) {
        closeDropdown(true);
        return;
      }
      if (selection !== null) {
        setSelection(null);
        return;
      }
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    const target = event.target as HTMLElement | null;
    const editing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA';
    if (!editing && !dropdownOpen && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      stepNote(event.key === 'ArrowLeft' ? -1 : 1);
    }
  };

  const text = active.runs.map((run) => run.text).join('');
  const hasDuplicateTitle = Boolean(
    active.title.trim() &&
    notes.some((note) => note.id !== active.id && normalizeTitle(note.title) === normalizeTitle(active.title)),
  );
  const selectionHasMark = Boolean(
    selection &&
    active.runs
      .flatMap((run) => Array.from({ length: run.text.length }, () => run.mark))
      .slice(selection.start, selection.end)
      .some(Boolean),
  );

  return (
    <div className="asis-notes-slot">
      <button
        ref={triggerRef}
        type="button"
        className="asis-v2-btn asis-notes-trigger"
        aria-expanded={open}
        aria-controls={popoverId}
        data-asis-notes-trigger="true"
        onClick={() => setOpen((prev) => !prev)}
      >
        <AsisV2Icon id="iconoir-page" size={13} />
        <span>Notes</span>
        <AsisV2Icon id="iconoir-nav-arrow-down" size={11} className={open ? 'is-open' : undefined} />
      </button>

      {open && (
        <section
          ref={popoverRef}
          id={popoverId}
          aria-label="Notes"
          data-asis-notes-popover="true"
          data-project-id={loadedProject ?? projectId}
          className="asis-notes-popover"
          onKeyDown={handlePopoverKeyDown}
        >
          <div className="asis-notes-sheet">
            <header className="asis-notes-head">
              <form
                className="asis-notes-title-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  flushSave();
                  textareaRef.current?.focus();
                }}
              >
                <input
                  ref={titleInputRef}
                  aria-label="Título de la nota"
                  placeholder="Título de la nota…"
                  value={active.title}
                  onKeyDown={(event) => {
                    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                      event.preventDefault();
                      flushSave();
                    }
                  }}
                  onChange={(event) => {
                    const title = event.target.value;
                    const now = new Date().toISOString();
                    setNotes((current) => {
                      const updated = current.map((note) =>
                        note.id === active.id ? { ...note, title, updatedAt: now } : note,
                      );
                      scheduleSave(updated);
                      return updated;
                    });
                  }}
                />
              </form>

              {hasDuplicateTitle && (
                <span className="asis-notes-dup-badge" role="status">
                  Título repetido
                </span>
              )}

              <div className="asis-notes-nav-controls">
                {confirmDelete ? (
                  <div className="asis-notes-confirm-delete">
                    <button type="button" className="asis-notes-del-confirm" onClick={deleteActiveNote}>
                      Borrar
                    </button>
                    <button type="button" className="asis-notes-del-cancel" onClick={() => setConfirmDelete(false)}>
                      Cancelar
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="asis-notes-trash-btn"
                    aria-label="Eliminar nota"
                    title="Eliminar nota"
                    onClick={() => setConfirmDelete(true)}
                  >
                    <AsisV2Icon id="iconoir-trash" size={14} />
                  </button>
                )}

                <div className="asis-notes-stepper" role="group" aria-label="Navegar entre notas">
                  <button
                    type="button"
                    className="asis-notes-circle-btn"
                    aria-label="Nota anterior"
                    title="Nota anterior"
                    disabled={notes.length <= 1}
                    onClick={() => stepNote(-1)}
                  >
                    <AsisV2Icon id="iconoir-nav-arrow-right" size={13} className="asis-notes-arrow-left" />
                  </button>
                  <span className="asis-notes-counter" aria-live="polite">
                    {activeIndex + 1}/{notes.length}
                  </span>
                  <button
                    type="button"
                    className="asis-notes-circle-btn"
                    aria-label="Nota siguiente"
                    title="Nota siguiente"
                    disabled={notes.length <= 1}
                    onClick={() => stepNote(1)}
                  >
                    <AsisV2Icon id="iconoir-nav-arrow-right" size={13} />
                  </button>
                </div>

                <button
                  type="button"
                  className="asis-notes-new-btn"
                  aria-label="Nueva nota"
                  title="Nueva nota"
                  onClick={createNote}
                >
                  +
                </button>
              </div>
            </header>

            <div ref={selectorBarRef} className="asis-notes-selector-bar">
              <button
                ref={dropdownTriggerRef}
                type="button"
                className="asis-notes-dropdown-trigger"
                aria-expanded={dropdownOpen}
                aria-haspopup="listbox"
                aria-controls={dropdownId}
                data-asis-notes-dropdown-trigger="true"
                onClick={() => {
                  focusSearchRef.current = false;
                  setSelection(null);
                  setDropdownOpen((prev) => !prev);
                }}
              >
                <span>{active.title.trim() || 'Sin título'}</span>
                <AsisV2Icon id="iconoir-nav-arrow-down" size={12} className={dropdownOpen ? 'is-open' : undefined} />
              </button>

              <button
                ref={searchButtonRef}
                type="button"
                className="asis-notes-search-trigger"
                aria-label="Buscar nota"
                title="Buscar nota"
                data-asis-notes-search-trigger="true"
                onClick={() => {
                  focusSearchRef.current = true;
                  setSelection(null);
                  if (dropdownOpen) {
                    searchInputRef.current?.focus();
                  } else {
                    setDropdownOpen(true);
                  }
                }}
              >
                <AsisV2Icon id="iconoir-search" size={13} />
              </button>
            </div>

            <div className="asis-notes-body-wrap">
              {saveError && (
                <div className="asis-notes-error-bar" role="status">
                  <span>Error al guardar</span>
                  <button type="button" onClick={() => flushSave()}>
                    Reintentar
                  </button>
                </div>
              )}

              {dropdownOpen && (
                <div
                  ref={dropdownRef}
                  id={dropdownId}
                  className="asis-notes-dropdown"
                  data-asis-notes-dropdown="true"
                >
                  <label className="asis-notes-dropdown-search">
                    <AsisV2Icon id="iconoir-search" size={13} />
                    <input
                      ref={searchInputRef}
                      type="search"
                      value={query}
                      placeholder="Buscar nota…"
                      aria-label="Buscar por título"
                      onChange={(event) => setQuery(event.target.value)}
                    />
                    {query && (
                      <button
                        type="button"
                        className="asis-notes-search-close"
                        aria-label="Limpiar búsqueda"
                        onClick={() => {
                          setQuery('');
                          searchInputRef.current?.focus();
                        }}
                      >
                        <AsisV2Icon id="iconoir-xmark" size={11} />
                      </button>
                    )}
                  </label>

                  {visibleNotes.length > 0 ? (
                    <div className="asis-notes-dropdown-list" role="listbox" aria-label="Notas del repositorio">
                      {visibleNotes.map((note) => {
                        const isSelected = note.id === active.id;
                        return (
                          <button
                            key={note.id}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            className="asis-notes-dropdown-item"
                            onClick={() => openNote(note.id)}
                          >
                            <span>{note.title.trim() || 'Sin título'}</span>
                            {isSelected && <AsisV2Icon id="iconoir-check" size={12} />}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="asis-notes-empty" role="status">Sin coincidencias</div>
                  )}
                </div>
              )}

              {selection !== null && !dropdownOpen && (
                <div
                  className="asis-notes-selection-bar"
                  role="toolbar"
                  aria-label="Opciones de remarcación"
                  data-asis-notes-selection-bar="true"
                >
                  {MARK_OPTIONS.map(({ mark, label }) => (
                    <button
                      key={mark}
                      type="button"
                      className={`asis-notes-swatch is-${mark}`}
                      aria-label={label}
                      title={label}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applyHighlight(mark)}
                    />
                  ))}
                  {selectionHasMark && (
                    <button
                      type="button"
                      className="asis-notes-sel-action"
                      aria-label="Quitar remarcación"
                      title="Quitar remarcación"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applyHighlight(undefined)}
                    >
                      <AsisV2Icon id="iconoir-xmark" size={12} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="asis-notes-sel-action"
                    aria-label="Copiar selección"
                    title="Copiar selección"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      const slice = text.slice(selection.start, selection.end);
                      void navigator.clipboard?.writeText(slice);
                      setSelection(null);
                    }}
                  >
                    <AsisV2Icon id="iconoir-copy" size={12} />
                  </button>
                </div>
              )}

              <div className="asis-notes-paper-scroll">
                <div className="asis-notes-paper">
                  <div className="asis-notes-text" aria-hidden="true">
                    {active.runs.map((run, idx) => (
                      <span key={idx} className={run.mark ? `asis-notes-mark is-${run.mark}` : undefined}>
                        {run.text}
                      </span>
                    ))}
                    {'\n'}
                  </div>
                  <textarea
                    ref={textareaRef}
                    className="asis-notes-ta"
                    value={text}
                    spellCheck={false}
                    placeholder="Empieza con lo que sabes del título."
                    aria-label="Editor de nota"
                    onChange={handleTextareaChange}
                    onSelect={syncSelection}
                    onMouseUp={syncSelection}
                    onKeyUp={syncSelection}
                    onKeyDown={(event) => {
                      if (!(event.ctrlKey || event.metaKey)) return;
                      const key = event.key.toLowerCase();
                      if (key === 'z' || key === 'y') {
                        event.preventDefault();
                        stepHistory(key === 'y' || event.shiftKey ? 1 : -1);
                      } else if (key === 'enter') {
                        event.preventDefault();
                        flushSave();
                      }
                    }}
                  />
                </div>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
