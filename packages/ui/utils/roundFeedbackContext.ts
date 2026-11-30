import { diffWordsWithSpace } from 'diff';
import type { Block } from '../types';
import { parseMarkdownToBlocks } from './parser';
import { matchBlocksAcrossStep, type RoundHighlightResult, type RoundSnapshot } from './roundHighlightEngine';

export type RoundFeedbackAnnotationInput = {
  id?: string;
  blockId?: string;
  type?: string;
  text?: string;
  originalText?: string;
  startOffset?: number;
  endOffset?: number;
};
export type RoundFeedbackEntryInput = {
  id: string;
  version: number;
  feedback: string;
  annotations?: readonly RoundFeedbackAnnotationInput[];
  createdAt?: string;
};
export type RoundFeedbackItem = {
  id: string;
  round: number;
  fromVersion: number;
  toVersion: number;
  why: string;
  previousText: string | null;
  matchKind: 'exact' | 'round';
};
export type RoundRemovedItem = {
  id: string;
  round: number;
  fromVersion: number;
  toVersion: number;
  why: string;
  previousText: string;
  anchorBlockId: string | null;
};
export type RoundFeedbackContext = {
  byBlockId: ReadonlyMap<string, readonly RoundFeedbackItem[]>;
  removedByAnchorBlockId: ReadonlyMap<string | null, readonly RoundRemovedItem[]>;
  removedItems: readonly RoundRemovedItem[];
};

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const key = (b: Block) => `${b.type}|${norm(b.content)}`;
const append = <K, V>(map: Map<K, V[]>, k: K, v: V) => {
  const list = map.get(k) ?? [];
  list.push(v);
  map.set(k, list);
};
const countOccurrences = (haystack: string, needle: string): number => {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count += 1;
    pos += needle.length;
  }
  return count;
};
const allOccurrenceRanges = (haystack: string, needle: string): Array<{ start: number; end: number }> => {
  const ranges: Array<{ start: number; end: number }> = [];
  if (!needle) return ranges;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    ranges.push({ start: pos, end: pos + needle.length });
    pos += needle.length;
  }
  return ranges;
};

type SpanChange = 'unchanged' | 'replaced' | 'deleted' | 'ambiguous';
type InlineChangeInfo = { state: SpanChange; spanIndex: number | null };

function classifyInlineChange(
  oldRaw: string,
  nextRaw: string,
  originalText: string,
  startOffset?: number,
): InlineChangeInfo {
  const oldNorm = norm(oldRaw);
  const nextNorm = norm(nextRaw);
  const needle = norm(originalText);
  const occurrences = allOccurrenceRanges(oldNorm, needle);
  if (!occurrences.length) return { state: 'unchanged', spanIndex: null };

  const parts = diffWordsWithSpace(oldNorm, nextNorm);
  const removedSpans: Array<{ index: number; start: number; end: number; replaced: boolean }> = [];
  let cursor = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.removed) {
      const start = cursor;
      cursor += part.value.length;
      const replaced = Boolean(parts[i + 1]?.added) || Boolean(parts[i - 1]?.added);
      removedSpans.push({ index: removedSpans.length, start, end: cursor, replaced });
    } else if (!part.added) {
      cursor += part.value.length;
    }
  }

  const stateFor = (occ: { start: number; end: number }): InlineChangeInfo => {
    const overlapping = removedSpans.filter(span => span.start < occ.end && span.end > occ.start);
    if (!overlapping.length) return { state: 'unchanged', spanIndex: null };
    const replacedSpan = overlapping.find(span => span.replaced);
    if (replacedSpan) return { state: 'replaced', spanIndex: replacedSpan.index };
    return { state: 'deleted', spanIndex: overlapping[0].index };
  };

  if (occurrences.length === 1) return stateFor(occurrences[0]);

  if (typeof startOffset === 'number' && Number.isFinite(startOffset) && startOffset >= 0) {
    const prefixNormLen = norm(oldRaw.slice(0, startOffset)).length;
    let closest = occurrences[0];
    let bestDist = Math.abs(closest.start - prefixNormLen);
    for (const occ of occurrences.slice(1)) {
      const dist = Math.abs(occ.start - prefixNormLen);
      if (dist < bestDist) {
        closest = occ;
        bestDist = dist;
      }
    }
    return stateFor(closest);
  }

  const infos = occurrences.map(stateFor);
  const changed = infos.filter(info => info.state !== 'unchanged');
  if (!changed.length) return { state: 'unchanged', spanIndex: null };
  if (changed.length < infos.length) return { state: 'ambiguous', spanIndex: null };
  const replaced = changed.find(info => info.state === 'replaced');
  return replaced ?? changed[0];
}

type Note = { annotation: RoundFeedbackAnnotationInput; item: RoundFeedbackItem };
type Tracked = { block: Block; items: RoundFeedbackItem[]; identity: number };
type PendingRemoval = {
  item: RoundFeedbackItem;
  text: string;
  anchor: number | null;
  targetIdentity: number | null;
  countAfterStep: number;
};

export function computeRoundFeedbackContext({
  snapshots,
  feedbackHistory,
  currentBlocks,
  roundHighlights,
}: {
  snapshots: readonly RoundSnapshot[];
  feedbackHistory: readonly RoundFeedbackEntryInput[];
  currentBlocks: readonly Block[];
  roundHighlights: RoundHighlightResult;
}): RoundFeedbackContext {
  const byBlockId = new Map<string, RoundFeedbackItem[]>();
  const removedByAnchorBlockId = new Map<string | null, RoundRemovedItem[]>();
  const removedItems: RoundRemovedItem[] = [];
  const ordered = [...snapshots].sort((a, b) => a.version - b.version);
  if (!ordered.length) return { byBlockId, removedByAnchorBlockId, removedItems };

  const safeHistory = Array.isArray(feedbackHistory)
    ? feedbackHistory.filter(
        (entry): entry is RoundFeedbackEntryInput =>
          Boolean(entry) && typeof entry === 'object' && typeof entry.version === 'number',
      )
    : [];

  let previousConfirmed = Math.max(1, ordered[0].version);
  let identity = 0;
  let tracked: Tracked[] = parseMarkdownToBlocks(ordered[0].plan).map(block => ({
    block,
    items: [],
    identity: identity++,
  }));
  const removals: PendingRemoval[] = [];

  for (let i = 1; i < ordered.length; i++) {
    const next = ordered[i];
    const prior = ordered[i - 1];
    const blocks = parseMarkdownToBlocks(next.plan);
    const pairs = matchBlocksAcrossStep(tracked.map(t => t.block), blocks);
    const oldToNew = new Map<number, number>();
    for (const [newIdx, oldIdx] of pairs) oldToNew.set(oldIdx, newIdx);

    const round = next.round && next.round >= 1 ? next.round : null;
    const entries = round === null ? [] : safeHistory.filter(e => e.version >= previousConfirmed && e.version < next.version);
    if (round !== null) previousConfirmed = next.version;

    const notes: Note[] = entries.flatMap(e => {
      const entryId = typeof e.id === 'string' && e.id ? e.id : `v${e.version}`;
      const fallbackText = typeof e.feedback === 'string' ? e.feedback : '';
      const annotations = Array.isArray(e.annotations)
        ? e.annotations.filter(
            (a): a is RoundFeedbackAnnotationInput =>
              Boolean(a) &&
              typeof a === 'object' &&
              typeof a.type === 'string' &&
              ['COMMENT', 'DELETION', 'GLOBAL_COMMENT'].includes(a.type),
          )
        : [];
      const make = (a: RoundFeedbackAnnotationInput, id: string): Note => ({
        annotation: a,
        item: {
          id,
          round: round!,
          fromVersion: prior.version,
          toVersion: next.version,
          why:
            typeof a.text === 'string' && a.text.trim()
              ? a.text.trim()
              : a.type === 'DELETION'
                ? 'Marcado para retirar en esta ronda'
                : fallbackText,
          previousText: typeof a.originalText === 'string' ? a.originalText : null,
          matchKind: 'exact',
        },
      });
      return annotations.length
        ? annotations.map((a, index) => make(a, `${entryId}:${a.id ?? index}`))
        : fallbackText.trim()
          ? [make({}, entryId)]
          : [];
    });

    const nextTracked: Tracked[] = blocks.map((block, index) => {
      const old = tracked[pairs.get(index) ?? -1];
      if (old && key(old.block) === key(block)) return { ...old, block };
      const exactComments: Array<{ note: Note; spanIndex: number | null }> = [];
      if (old) {
        for (const note of notes) {
          const { annotation } = note;
          const text = typeof annotation.originalText === 'string' ? norm(annotation.originalText) : '';
          if (!text || annotation.type !== 'COMMENT') continue;
          if (annotation.blockId && annotation.blockId !== old.block.id) continue;
          const info = classifyInlineChange(old.block.content, block.content, text, annotation.startOffset);
          if (info.state === 'replaced' || info.state === 'deleted') {
            exactComments.push({ note, spanIndex: info.spanIndex });
          }
        }
      }
      const commentSpanIndices = new Set(exactComments.map(c => c.spanIndex).filter((s): s is number => s !== null));
      const exactDeletions = old
        ? notes.filter(({ annotation }) => {
            const text = typeof annotation.originalText === 'string' ? norm(annotation.originalText) : '';
            if (!text || annotation.type !== 'DELETION') return false;
            if (annotation.blockId && annotation.blockId !== old.block.id) return false;
            const info = classifyInlineChange(old.block.content, block.content, text, annotation.startOffset);
            return info.state === 'replaced' && (info.spanIndex === null || !commentSpanIndices.has(info.spanIndex));
          })
        : [];
      const exact = [...exactComments.map(c => c.note), ...exactDeletions];
      const fallback = notes.map(({ item }) => ({ ...item, previousText: null, matchKind: 'round' as const }));
      const globals = notes
        .filter(n => n.annotation.type === 'GLOBAL_COMMENT')
        .map(n => ({ ...n.item, previousText: null, matchKind: 'round' as const }));
      const attached = exact.length ? [...exact.map(n => n.item), ...globals] : fallback;
      return { block, identity: old?.identity ?? identity++, items: [...(old?.items ?? []), ...attached] };
    });

    const stepDocNorm = norm(blocks.map(b => b.content).join('\n'));
    const usedWholeBlockDeletionIndices = new Set<number>();
    for (const { annotation, item } of notes) {
      const text = typeof annotation.originalText === 'string' ? norm(annotation.originalText) : '';
      if (annotation.type !== 'DELETION' || !text) continue;

      const candidates = tracked
        .map((t, idx) => ({ t, idx }))
        .filter(({ t }) => (!annotation.blockId || annotation.blockId === t.block.id) && norm(t.block.content).includes(text));
      if (!candidates.length) continue;

      const isPureDeletionAt = (idx: number, t: Tracked): boolean => {
        const newIdx = oldToNew.get(idx);
        if (newIdx === undefined) return !usedWholeBlockDeletionIndices.has(idx);
        const info = classifyInlineChange(t.block.content, blocks[newIdx].content, text, annotation.startOffset);
        if (info.state === 'deleted') return true;
        if (info.state === 'replaced') {
          return !nextTracked[newIdx].items.some(it => it.id === item.id && it.matchKind === 'exact');
        }
        return false;
      };

      const chosen = candidates.find(({ idx, t }) => isPureDeletionAt(idx, t));

      let deletedIdx: number | null = null;
      let anchorBaseIdx: number | null = null;
      let targetIdentity: number | null = null;

      if (chosen) {
        const newIdx = oldToNew.get(chosen.idx);
        deletedIdx = chosen.idx;
        anchorBaseIdx = chosen.idx;
        if (newIdx !== undefined) {
          targetIdentity = nextTracked[newIdx].identity;
        }
      } else {
        const annotated = candidates[0];
        const annotatedKey = key(annotated.t.block);
        const siblingRemoved = tracked.findIndex(
          (t, idx) => !usedWholeBlockDeletionIndices.has(idx) && !oldToNew.has(idx) && key(t.block) === annotatedKey,
        );
        if (siblingRemoved !== -1) {
          deletedIdx = siblingRemoved;
          anchorBaseIdx = annotated.idx;
        }
      }

      if (deletedIdx === null) continue;
      if (targetIdentity === null) usedWholeBlockDeletionIndices.add(deletedIdx);

      let anchor: number | null = targetIdentity;
      if (anchor === null && anchorBaseIdx !== null) {
        for (let j = anchorBaseIdx - 1; j >= 0; j--) {
          if (nextTracked.some(t => t.identity === tracked[j].identity)) {
            anchor = tracked[j].identity;
            break;
          }
        }
      }

      removals.push({
        item,
        text: annotation.originalText!,
        anchor,
        targetIdentity,
        countAfterStep: countOccurrences(stepDocNorm, text),
      });
    }

    tracked = nextTracked;
  }

  const buckets = new Map<string, Tracked[]>();
  for (const t of tracked) append(buckets, key(t.block), t);
  const ids = new Map<number, string>();
  for (const block of currentBlocks) {
    const t = buckets.get(key(block))?.shift();
    if (!t) continue;
    ids.set(t.identity, block.id);
    const activeRounds = roundHighlights.byBlockId.get(block.id)?.rounds ?? [];
    for (const item of t.items) if (activeRounds.includes(item.round)) append(byBlockId, block.id, item);
  }

  const finalDocNorm = norm(currentBlocks.map(b => b.content).join('\n'));
  for (const removal of removals) {
    const needle = norm(removal.text);
    if (countOccurrences(finalDocNorm, needle) > removal.countAfterStep) {
      continue;
    }
    const anchorBlockId = removal.anchor === null ? null : ids.get(removal.anchor) ?? null;
    const item: RoundRemovedItem = {
      id: removal.item.id,
      round: removal.item.round,
      fromVersion: removal.item.fromVersion,
      toVersion: removal.item.toVersion,
      why: removal.item.why,
      previousText: removal.text,
      anchorBlockId,
    };
    removedItems.push(item);
    append(removedByAnchorBlockId, anchorBlockId, item);
  }
  return { byBlockId, removedByAnchorBlockId, removedItems };
}
