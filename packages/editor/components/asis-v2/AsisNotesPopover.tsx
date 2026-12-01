import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AsisV2Icon } from './types';

export type ConceptNoteAuthor = 'human' | 'ai' | 'paste';
export type ConceptNoteRun = { text: string; by: ConceptNoteAuthor };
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

function normalizeTitle(title: string): string {
  return title.trim().toLocaleLowerCase('es').normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

function isNoteEmpty(note: Pick<ConceptNoteItem, 'title' | 'runs'>): boolean {
  return !note.title.trim() && !note.runs.some((run) => run.text.trim().length > 0);
}

function dominantAuthor(note: Pick<ConceptNoteItem, 'runs'>): ConceptNoteAuthor {
  const tally = { human: 0, ai: 0, paste: 0 };
  for (const run of note.runs) {
    tally[run.by] += run.text.replace(/\s/g, '').length;
  }
  if (tally.ai > tally.human && tally.ai >= tally.paste) return 'ai';
  if (tally.paste > tally.human && tally.paste > tally.ai) return 'paste';
  return 'human';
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
        runs.push({ text: r.text, by: r.by as ConceptNoteAuthor });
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

export const AsisNotesPopover: React.FC<AsisNotesPopoverProps> = ({ planId, projectId }) => {
  const popoverId = useId();
  const [open, setOpen] = useState(false);
  const [loadedProject, setLoadedProject] = useState<string | null>(null);
  const [notes, setNotes] = useState<ConceptNoteItem[]>(() => [createDraftNote()]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [revision, setRevision] = useState<number>(0);
  const [saveError, setSaveError] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');

  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const stripRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const focusTitleRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const revisionRef = useRef(0);
  const notesRef = useRef(notes);
  notesRef.current = notes;
  revisionRef.current = revision;

  const activeIndex = Math.max(0, notes.findIndex((note) => note.id === selectedId));
  const active = notes[activeIndex] ?? notes[0];
  const visibleNotes = searchOpen && query.trim()
    ? notes.filter((note) => normalizeTitle(note.title).includes(normalizeTitle(query)))
    : notes;

  const persistNotes = useCallback(async (nextNotes: ConceptNoteItem[], targetPlanId = planId) => {
    const payloadNotes = nextNotes
      .filter((note) => !isNoteEmpty(note))
      .map(({ id, title, runs, updatedAt }) => ({ id, title, runs, updatedAt }));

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
        const data = await res.json().catch(() => null) as { current?: { revision?: number } } | null;
        if (typeof data?.current?.revision === 'number') {
          revisionRef.current = data.current.revision;
          setRevision(data.current.revision);
          const retry = await fetch(`/api/planner/plans/${encodeURIComponent(targetPlanId)}/concept-notes`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              expectedRevision: revisionRef.current,
              notes: payloadNotes,
            }),
          });
          if (retry.ok) {
            const saved = await retry.json() as { revision: number };
            revisionRef.current = saved.revision;
            setRevision(saved.revision);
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
      setSaveError(false);
      return true;
    } catch {
      setSaveError(true);
      return false;
    }
  }, [planId]);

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
    setSearchOpen(false);
    setQuery('');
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
        setNotes(nextNotes);
        setSelectedId(nextNotes[0].id);
        setLoadedProject(projectId);
      })
      .catch(() => {
        if (cancelled) return;
        const fallback = [createDraftNote()];
        revisionRef.current = 0;
        setRevision(0);
        setNotes(fallback);
        setSelectedId(fallback[0].id);
        setLoadedProject(projectId);
      });

    return () => {
      cancelled = true;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [planId, projectId]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (searchOpen) {
        setQuery('');
        setSearchOpen(false);
        searchButtonRef.current?.focus();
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
  }, [open, searchOpen]);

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
      setSearchOpen(false);
      setQuery('');
      setConfirmDelete(false);
    }
  }, [open, selectedId]);

  useEffect(() => {
    const container = stripRef.current;
    const pill = container?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!pill || !container) return;
    const left = pill.offsetLeft - container.offsetLeft;
    if (left < container.scrollLeft) container.scrollLeft = left;
    else if (left + pill.offsetWidth > container.scrollLeft + container.clientWidth) {
      container.scrollLeft = left + pill.offsetWidth - container.clientWidth;
    }
  }, [active.id, open, visibleNotes.length]);

  useEffect(() => {
    if (focusTitleRef.current && open) {
      titleInputRef.current?.focus();
      focusTitleRef.current = false;
    }
  }, [active.id, open]);

  useEffect(() => {
    if (searchOpen) {
      searchInputRef.current?.focus();
    }
  }, [searchOpen]);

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
    setQuery('');
    setSearchOpen(false);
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
    setSearchOpen(false);
    setConfirmDelete(false);
    focusTitleRef.current = true;
    setSelectedId(draft.id);
  };

  const deleteActiveNote = () => {
    const remaining = notes.filter((note) => note.id !== active.id);
    const nextNotes = remaining.length > 0 ? remaining : [createDraftNote()];
    setNotes(nextNotes);
    setSelectedId(nextNotes[0].id);
    setConfirmDelete(false);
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
    const chars = active.runs.flatMap((run) => Array.from({ length: run.text.length }, () => run.by));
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
    const inputType = (event.nativeEvent as InputEvent).inputType || '';
    const by: ConceptNoteAuthor = inputType === 'insertFromPaste' || inputType === 'insertFromDrop' ? 'paste' : 'human';
    const inserted = nextText.slice(pre, nextText.length - suf);
    const nextAuthors = [
      ...chars.slice(0, pre),
      ...Array.from({ length: inserted.length }, () => by),
      ...chars.slice(currentText.length - suf),
    ];
    const nextRuns: ConceptNoteRun[] = [];
    for (let i = 0; i < nextText.length; i++) {
      const last = nextRuns[nextRuns.length - 1];
      const author = nextAuthors[i] ?? 'human';
      if (last && last.by === author) last.text += nextText[i];
      else nextRuns.push({ text: nextText[i], by: author });
    }
    applyRevision(nextRuns);
  };

  const handlePopoverKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (searchOpen) {
        setQuery('');
        setSearchOpen(false);
        searchButtonRef.current?.focus();
        return;
      }
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    const target = event.target as HTMLElement | null;
    const editing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA';
    if (!editing && !searchOpen && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      stepNote(event.key === 'ArrowLeft' ? -1 : 1);
    }
  };

  const text = active.runs.map((run) => run.text).join('');
  const hasDuplicateTitle = Boolean(
    active.title.trim() &&
    notes.some((note) => note.id !== active.id && normalizeTitle(note.title) === normalizeTitle(active.title)),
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

            <div className="asis-notes-strip-bar">
              {searchOpen && (
                <label className="asis-notes-inline-search">
                  <AsisV2Icon id="iconoir-search" size={13} />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={query}
                    placeholder="Buscar…"
                    aria-label="Buscar por título"
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  <button
                    type="button"
                    className="asis-notes-search-close"
                    aria-label="Cerrar búsqueda"
                    onClick={() => {
                      setQuery('');
                      setSearchOpen(false);
                      searchButtonRef.current?.focus();
                    }}
                  >
                    ×
                  </button>
                </label>
              )}

              <nav ref={stripRef} className="asis-notes-title-strip" aria-label="Notas">
                {visibleNotes.length > 0 ? visibleNotes.map((note) => (
                  <button
                    key={note.id}
                    type="button"
                    className="asis-notes-pill"
                    aria-pressed={note.id === active.id}
                    onClick={() => openNote(note.id)}
                  >
                    <i className="asis-notes-dot" data-author={dominantAuthor(note)} aria-hidden="true" />
                    <span>{note.title.trim() || 'Sin título'}</span>
                  </button>
                )) : (
                  <span className="asis-notes-empty" role="status">Sin coincidencias</span>
                )}
              </nav>

              {!searchOpen && (
                <button
                  ref={searchButtonRef}
                  type="button"
                  className="asis-notes-search-trigger"
                  aria-label="Buscar por título"
                  title="Buscar por título"
                  onClick={() => setSearchOpen(true)}
                >
                  <AsisV2Icon id="iconoir-search" size={13} />
                </button>
              )}
            </div>

            {saveError && (
              <div className="asis-notes-error-bar" role="status">
                <span>Error al guardar</span>
                <button type="button" onClick={() => flushSave()}>
                  Reintentar
                </button>
              </div>
            )}

            <div className="asis-notes-paper-scroll">
              <div className="asis-notes-paper">
                <div className="asis-notes-text" aria-hidden="true">
                  {active.runs.map((run, idx) => (
                    <span key={idx} className={`c-${run.by === 'human' ? 'h' : run.by === 'ai' ? 'a' : 'p'}`}>
                      {run.text}
                    </span>
                  ))}
                  {'\n'}
                </div>
                <textarea
                  ref={textareaRef}
                  className="asis-notes-ta"
                  value={text}
                  placeholder="Empieza con lo que sabes del título."
                  aria-label="Editor de nota"
                  onChange={handleTextareaChange}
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
        </section>
      )}
    </div>
  );
};
