import React, { useCallback, useEffect, useState } from 'react';
import type { PlanToolMode } from '@plannotator/ui/components/Viewer';
import { copyTextToClipboard } from '@plannotator/ui/utils/clipboard';
import { textOffsetIn, textPointAt } from '@plannotator/ui/utils/selectionTextOffsets';
import { AsisV2Icon } from './types';

const LEGACY_TOOL_MODE_KEY = 'asis-planner-tool-mode';

export function useAsisPlanToolMode() {
  const [mode, setModeState] = useState<PlanToolMode>(() => {
    // Always open plans ready to annotate; remove any persisted non-feedback mode.
    try { localStorage.removeItem(LEGACY_TOOL_MODE_KEY); } catch { /* Storage can be unavailable. */ }
    return 'feedback';
  });

  const setMode = useCallback((next: PlanToolMode) => {
    setModeState((prev) => {
      if (prev !== next) {
        try { window.getSelection()?.removeAllRanges(); } catch { /* Selection can be unavailable. */ }
      }
      return next;
    });
  }, []);

  return [mode, setMode] as const;
}

const COLORS = {
  yellow: 'Amarillo',
  blue: 'Azul',
  green: 'Verde',
  rose: 'Rosa',
} as const;
type StudyColor = keyof typeof COLORS;
const studyColors = Object.keys(COLORS) as StudyColor[];

interface StudySpan {
  blockId: string;
  start: number;
  end: number;
  text: string;
}
interface StudyMark extends StudySpan {
  color: StudyColor;
}

function readMarks(key: string): StudyMark[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(saved) ? saved.filter((mark): mark is StudyMark =>
      mark && typeof mark.blockId === 'string' && typeof mark.text === 'string'
      && Number.isSafeInteger(mark.start) && mark.start >= 0
      && Number.isSafeInteger(mark.end) && mark.end > mark.start
      && studyColors.includes(mark.color),
    ) : [];
  } catch {
    return [];
  }
}

function selectedSpans(root: HTMLElement, range: Range): StudySpan[] {
  const spans: StudySpan[] = [];
  for (const block of root.querySelectorAll<HTMLElement>('[data-block-id]')) {
    if (!range.intersectsNode(block) || block.parentElement?.closest('[data-block-id]')) continue;
    const text = block.textContent ?? '';
    const start = textOffsetIn(block, range.startContainer, range.startOffset) ?? 0;
    const end = textOffsetIn(block, range.endContainer, range.endOffset) ?? text.length;
    const quote = text.slice(start, end);
    if (quote.trim()) spans.push({ blockId: block.dataset.blockId!, start, end, text: quote });
  }
  return spans;
}

function replaceMarks(marks: StudyMark[], spans: StudySpan[], color?: StudyColor): StudyMark[] {
  const selected = new Map(spans.map((span) => [span.blockId, span]));
  const remaining = marks.flatMap((mark) => {
    const span = selected.get(mark.blockId);
    if (!span || mark.end <= span.start || mark.start >= span.end) return [mark];
    const pieces: StudyMark[] = [];
    if (mark.start < span.start) {
      pieces.push({ ...mark, end: span.start, text: mark.text.slice(0, span.start - mark.start) });
    }
    if (mark.end > span.end) {
      pieces.push({ ...mark, start: span.end, text: mark.text.slice(span.end - mark.start) });
    }
    return pieces;
  });
  return color ? [...remaining, ...spans.map((span) => ({ ...span, color }))] : remaining;
}

interface AsisStudyMarksProps {
  planId: string;
  active: boolean;
  documentRef: React.RefObject<HTMLElement | null>;
}

export function AsisStudyMarks({ planId, active, documentRef }: AsisStudyMarksProps) {
  const storageKey = `asis-plan-study-marks:${planId}`;
  const [marks, setMarks] = useState(() => readMarks(storageKey));
  const [selection, setSelection] = useState<{ range: Range; text: string; rect: DOMRect } | null>(null);

  // CSS highlights leave the document DOM and feedback range anchors intact.
  useEffect(() => {
    const root = documentRef.current;
    const registry = globalThis.CSS?.highlights;
    if (!root || !registry || typeof Highlight === 'undefined' || !marks.length) return;

    let painted: Array<{ highlight: Highlight; range: Range }> = [];
    const clear = () => {
      for (const { highlight, range } of painted) highlight.delete(range);
      painted = [];
    };
    const paint = () => {
      clear();
      const blocks = new Map(Array.from(root.querySelectorAll<HTMLElement>('[data-block-id]'),
        (block) => [block.dataset.blockId, block]));
      for (const mark of marks) {
        const block = blocks.get(mark.blockId);
        if (!block || block.textContent?.slice(mark.start, mark.end) !== mark.text) continue;
        const start = textPointAt(block, mark.start, 'forward');
        const end = textPointAt(block, mark.end, 'backward');
        if (!start || !end) continue;
        const range = document.createRange();
        range.setStart(...start);
        range.setEnd(...end);
        const name = `asis-study-${mark.color}`;
        const highlight = registry.get(name) ?? new Highlight();
        registry.set(name, highlight);
        highlight.add(range);
        painted.push({ highlight, range });
      }
    };

    paint();
    const observer = new MutationObserver(paint);
    observer.observe(root, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      clear();
    };
  }, [documentRef, marks]);

  useEffect(() => {
    if (!active) {
      setSelection(null);
      return;
    }
    const update = () => {
      const root = documentRef.current;
      const native = window.getSelection();
      if (!native || native.isCollapsed || !native.rangeCount) {
        setSelection(null);
        return;
      }
      const range = native.getRangeAt(0);
      const text = native.toString();
      if (!root?.contains(range.commonAncestorContainer) || !text.trim()) {
        setSelection(null);
        return;
      }
      setSelection({ range: range.cloneRange(), text, rect: range.getBoundingClientRect() });
    };
    document.addEventListener('selectionchange', update);
    document.addEventListener('mouseup', update);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      document.removeEventListener('selectionchange', update);
      document.removeEventListener('mouseup', update);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [active, documentRef]);

  if (!active || !selection) return null;
  const { rect } = selection;
  const edge = Math.min(100, window.innerWidth / 2);

  const markSelection = (color?: StudyColor) => {
    const root = documentRef.current;
    if (!root) return;
    const spans = selectedSpans(root, selection.range);
    if (!spans.length) return;
    const next = replaceMarks(marks, spans, color);
    setMarks(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Keep marks in memory. */ }
    window.getSelection()?.removeAllRanges();
    setSelection(null);
  };

  return (
    <div
      className="asis-v2-study-tools"
      data-asis-study-tools="true"
      data-print-hide
      role="group"
      aria-label="Resaltador de estudio"
      style={{
        top: Math.max(8, Math.min(window.innerHeight - 44, rect.top >= 52 ? rect.top - 44 : rect.bottom + 8)),
        left: Math.max(edge, Math.min(window.innerWidth - edge, (rect.left + rect.right) / 2)),
      }}
      onMouseDown={(event) => event.preventDefault()}
    >
      {studyColors.map((color) => (
        <button key={color} type="button" className="asis-v2-icon-btn" data-asis-study-color={color}
          title={`Resaltar en ${COLORS[color].toLowerCase()}`}
          aria-label={`Resaltar en ${COLORS[color].toLowerCase()}`}
          onClick={() => markSelection(color)}
        >
          <span className="asis-v2-study-swatch" aria-hidden="true" />
        </button>
      ))}
      <button type="button" className="asis-v2-icon-btn" title="Quitar marca" aria-label="Quitar marca"
        onClick={() => markSelection()}
      >
        <AsisV2Icon id="iconoir-xmark" size={14} />
      </button>
      <button type="button" className="asis-v2-icon-btn" title="Copiar selección" aria-label="Copiar selección"
        onClick={() => void copyTextToClipboard(selection.text)}
      >
        <AsisV2Icon id="iconoir-copy" size={14} />
      </button>
    </div>
  );
}
