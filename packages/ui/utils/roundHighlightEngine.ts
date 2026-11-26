/**
 * Cumulative Round Highlight Engine (Asis Fase 2 · Piso 1 · R4 / R7.1)
 *
 * Computes faithful multi-round provenance across chronological plan snapshots
 * (`v1 -> v2 -> v3 -> v4 -> v5...`) without any red strikethrough text:
 *   - Only snapshots with a positive integer `round` (`>= 1`) assign a round
 *     color to that step's delta (R1=blue, R2=green, R3=amber, R4=violet;
 *     R5+ cycles palette 1..4 via `roundPaletteIndex(round)`).
 *   - Snapshots with `round: null` (or omitted) represent ordinary revisions
 *     without verifiable feedback linkage: new/edited text enters clean
 *     (`round = null`), while surviving text from earlier confirmed rounds
 *     preserves its prior round color.
 *   - Deleted text disappears cleanly with zero strikethrough.
 */

import { diffArrays } from "diff";
import type { Block } from "../types";
import { parseMarkdownToBlocks } from "./parser";

export interface RoundSnapshot {
  version: number;
  plan: string;
  /**
   * Confirmed feedback round (`>= 1`) applied by this version, or `null` /
   * omitted for an ordinary revision without verifiable feedback linkage.
   */
  round?: number | null;
}

export type RoundFilter = "all" | "clean" | number;

export interface RoundInlineSegment {
  text: string;
  /** null = original v1 baseline text; 1 = R1, 2 = R2, ... */
  round: number | null;
}

export interface BlockRoundHighlight {
  /** Non-null when the entire block was added or fully replaced in one round. */
  wholeBlockRound: number | null;
  /** Non-null when a prose block has partial/mixed inline round highlights. */
  segments: RoundInlineSegment[] | null;
  /** Distinct round numbers (ascending) present in this block. */
  rounds: number[];
}

export interface RoundHighlightResult {
  /** Highlights keyed by Block.id in the current rendered document. */
  byBlockId: ReadonlyMap<string, BlockRoundHighlight>;
  /** Distinct round numbers (ascending) that have >= 1 visible highlight in vN. */
  rounds: number[];
}

interface TaggedToken {
  text: string;
  round: number | null;
}

interface TrackedBlock {
  block: Block;
  wholeBlockRound: number | null;
  tokens: TaggedToken[];
}

const INLINE_HIGHLIGHTABLE_TYPES = new Set<Block["type"]>([
  "paragraph",
  "heading",
  "list-item",
  "blockquote",
]);

const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const WORD_TOKEN_RE = /^[\p{L}\p{N}]+(?:[-'][\p{L}\p{N}]+)*%?/u;
const WHITESPACE_RE = /^\s+/;
const THIN_BRIDGE_RE = /^[\s,.;:–—-]+$/;
const SHORT_CONNECTOR_BRIDGE_RE = /^[\s,.;:–—-]*[\p{L}]{1,3}[\s,.;:–—-]*$/u;
const LINK_OR_IMAGE_RE = /^!?\[(?:[^\[\]`\n]|`[^`\n]*`)*\]\([^)\s\n]+(?:\s+"[^"\n]*")?\)/;
const INLINE_MATH_RE = /^\$(?!\s)(?:[^$\n\\]|\\.)+?(?<!\s)\$/;

const normalizeLineEndings = (text: string): string => text.replace(/\r\n?/g, "\n");

/** Cyclic 4-color palette index: 1=blue, 2=green, 3=amber, 4=violet. */
export function roundPaletteIndex(round: number): 1 | 2 | 3 | 4 {
  return (((((round - 1) % 4) + 4) % 4) + 1) as 1 | 2 | 3 | 4;
}

/** Whether a given round should appear highlighted under the active filter. */
export function isRoundHighlightVisible(round: number, filter: RoundFilter): boolean {
  if (filter === "clean") return false;
  if (filter === "all") return true;
  return round === filter;
}

function matchBacktickSpanAt(text: string, start: number): number {
  if (text[start] !== "`") return 0;
  let openLen = 0;
  while (start + openLen < text.length && text[start + openLen] === "`") {
    openLen += 1;
  }
  let i = start + openLen;
  while (i < text.length) {
    if (text[i] === "\n" && text[i + 1] === "\n") return 0;
    if (text[i] === "`") {
      let closeLen = 0;
      while (i + closeLen < text.length && text[i + closeLen] === "`") {
        closeLen += 1;
      }
      if (closeLen === openLen) {
        return i + closeLen - start;
      }
      i += closeLen;
      continue;
    }
    i += 1;
  }
  return 0;
}

const EMPHASIS_DELIMS = ["***", "___", "**", "__", "~~", "*", "_"] as const;

function matchEmphasisSpanAt(text: string, start: number): number {
  const prevChar = start > 0 ? text[start - 1] : "";
  for (const delim of EMPHASIS_DELIMS) {
    if (!text.startsWith(delim, start)) continue;
    const isUnderscore = delim[0] === "_";
    if (isUnderscore && prevChar && WORD_CHAR_RE.test(prevChar)) {
      continue;
    }
    const afterOpen = start + delim.length;
    if (afterOpen >= text.length) continue;
    const firstInner = text[afterOpen];
    if (/\s/.test(firstInner) || firstInner === delim[0]) continue;

    let i = afterOpen;
    while (i < text.length) {
      if (text[i] === "\n" && text[i + 1] === "\n") break;
      if (text[i] === "`") {
        const codeLen = matchBacktickSpanAt(text, i);
        if (codeLen > 0) {
          i += codeLen;
          continue;
        }
      }
      if (text.startsWith(delim, i)) {
        const beforeClose = text[i - 1];
        const afterClose = text[i + delim.length] ?? "";
        const validClose =
          !/\s/.test(beforeClose) &&
          (!isUnderscore || !afterClose || !WORD_CHAR_RE.test(afterClose));
        if (validClose && i > afterOpen) {
          return i + delim.length - start;
        }
      }
      i += 1;
    }
  }
  return 0;
}

/**
 * Single-pass Markdown-aware inline tokenizer.
 * Keeps code spans, links/images, balanced emphasis pairs, inline math, and
 * hyphenated words atomic so wrapping any contiguous run of tokens never splits
 * a Markdown construct. Always preserves `tokens.join("") === text`.
 */
export function tokenizeMarkdownInline(text: string): string[] {
  if (!text) return [];
  const tokens: string[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    // 1. Inline code span
    if (ch === "`") {
      const len = matchBacktickSpanAt(text, i);
      if (len > 0) {
        tokens.push(text.slice(i, i + len));
        i += len;
        continue;
      }
    }

    // 2. Markdown link or image
    if (ch === "[" || (ch === "!" && text[i + 1] === "[")) {
      const m = LINK_OR_IMAGE_RE.exec(text.slice(i));
      if (m) {
        tokens.push(m[0]);
        i += m[0].length;
        continue;
      }
    }

    // 3. Balanced emphasis pair (***, ___, **, __, ~~, *, _)
    if (ch === "*" || ch === "_" || ch === "~") {
      const len = matchEmphasisSpanAt(text, i);
      if (len > 0) {
        tokens.push(text.slice(i, i + len));
        i += len;
        continue;
      }
    }

    // 4. Inline math ($...$)
    if (ch === "$" && text[i + 1] !== "$") {
      const m = INLINE_MATH_RE.exec(text.slice(i));
      if (m) {
        tokens.push(m[0]);
        i += m[0].length;
        continue;
      }
    }

    // 5. Whitespace run
    const ws = WHITESPACE_RE.exec(text.slice(i));
    if (ws) {
      tokens.push(ws[0]);
      i += ws[0].length;
      continue;
    }

    // 6. Word token (Unicode letters/digits, internal hyphens/apostrophes, optional %)
    const word = WORD_TOKEN_RE.exec(text.slice(i));
    if (word) {
      tokens.push(word[0]);
      i += word[0].length;
      continue;
    }

    // 7. Single punctuation/symbol character
    tokens.push(ch);
    i += 1;
  }

  return tokens;
}

function mergeAdjacentSegments(segments: RoundInlineSegment[]): RoundInlineSegment[] {
  const merged: RoundInlineSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.round === seg.round) {
      prev.text += seg.text;
    } else {
      merged.push({ text: seg.text, round: seg.round });
    }
  }
  return merged;
}

/**
 * Coalesce token-level provenance into clean phrase segments:
 *   1. Merge adjacent tokens sharing the same round.
 *   2. Bridge thin whitespace/punctuation between two runs of the same round
 *      so a single added phrase renders with one smooth highlight and one R{n}.
 *   3. Trim leading/trailing pure whitespace off highlighted spans so colored
 *      backgrounds hug the highlighted words cleanly.
 */
function normalizeAndCoalesceSegments(tokens: readonly TaggedToken[]): RoundInlineSegment[] {
  let segs = mergeAdjacentSegments(tokens.map((t) => ({ text: t.text, round: t.round })));

  // Bridge thin unchanged separators between segments of the SAME round
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 1; i < segs.length - 1; i += 1) {
      const prev = segs[i - 1];
      const curr = segs[i];
      const next = segs[i + 1];
      if (
        prev.round !== null &&
        prev.round === next.round &&
        curr.round === null &&
        (THIN_BRIDGE_RE.test(curr.text) || SHORT_CONNECTOR_BRIDGE_RE.test(curr.text))
      ) {
        curr.round = prev.round;
        changed = true;
      }
    }
    if (changed) {
      segs = mergeAdjacentSegments(segs);
    }
  }

  // Trim pure leading/trailing whitespace off highlighted segments
  const trimmed: RoundInlineSegment[] = [];
  for (const seg of segs) {
    if (seg.round === null) {
      trimmed.push(seg);
      continue;
    }
    if (/^\s+$/.test(seg.text)) {
      trimmed.push({ text: seg.text, round: null });
      continue;
    }
    const leadMatch = /^(\s+)([\s\S]*)$/.exec(seg.text);
    let body = seg.text;
    if (leadMatch) {
      trimmed.push({ text: leadMatch[1], round: null });
      body = leadMatch[2];
    }
    const trailMatch = /^([\s\S]*?)(\s+)$/.exec(body);
    if (trailMatch) {
      if (trailMatch[1]) {
        trimmed.push({ text: trailMatch[1], round: seg.round });
      }
      trimmed.push({ text: trailMatch[2], round: null });
    } else if (body) {
      trimmed.push({ text: body, round: seg.round });
    }
  }

  return mergeAdjacentSegments(trimmed);
}

/**
 * Split inline round segments across `\n\n+` paragraph breaks while preserving
 * each segment's round tag (used for multi-paragraph list items and quotes).
 */
export function splitSegmentsByParagraphs(
  segments: readonly RoundInlineSegment[],
): RoundInlineSegment[][] {
  const paragraphs: RoundInlineSegment[][] = [[]];
  for (const seg of segments) {
    const parts = seg.text.split(/\n\n+/);
    for (let i = 0; i < parts.length; i += 1) {
      if (i > 0) {
        paragraphs.push([]);
      }
      if (parts[i]) {
        paragraphs[paragraphs.length - 1].push({ text: parts[i], round: seg.round });
      }
    }
  }
  return paragraphs;
}

function blockExactKey(block: Block): string {
  return `${block.type}|${block.level ?? ""}|${block.ordered ?? ""}|${block.checked ?? ""}|${block.language ?? ""}|${block.content.trim()}`;
}

function extractMatchWords(text: string): string[] {
  const words: string[] = [];
  for (const tok of tokenizeMarkdownInline(text)) {
    const cleaned = tok
      .toLowerCase()
      .replace(/[`*_~[\]()]/g, " ")
      .trim();
    if (!cleaned) continue;
    for (const part of cleaned.split(/\s+/)) {
      if (part) words.push(part);
    }
  }
  return words;
}

function blockSimilarity(a: Block, b: Block): number {
  if (a.type !== b.type) return 0;
  const wordsA = extractMatchWords(a.content);
  const wordsB = extractMatchWords(b.content);
  if (wordsA.length === 0 || wordsB.length === 0) {
    return a.content.trim() === b.content.trim() ? 1 : 0;
  }
  const countsA = new Map<string, number>();
  for (const w of wordsA) countsA.set(w, (countsA.get(w) ?? 0) + 1);
  let shared = 0;
  let sharedLong = 0;
  for (const w of wordsB) {
    const rem = countsA.get(w) ?? 0;
    if (rem > 0) {
      countsA.set(w, rem - 1);
      shared += 1;
      if (w.length >= 3) sharedLong += 1;
    }
  }
  if (shared === 0) return 0;
  const dice = (2 * shared) / (wordsA.length + wordsB.length);
  if (dice >= 0.25) return dice;
  if (Math.min(wordsA.length, wordsB.length) <= 4 && sharedLong >= 1 && dice >= 0.2) {
    return dice;
  }
  return 0;
}

/**
 * Order-preserving maximum-similarity matching between removed old blocks and
 * added new blocks inside one modified hunk.
 */
function matchModifiedHunk(
  oldHunk: readonly TrackedBlock[],
  newHunk: readonly Block[],
): Map<number, number> {
  const m = oldHunk.length;
  const n = newHunk.length;
  const scores: number[][] = Array.from({ length: m }, (_, i) =>
    Array.from({ length: n }, (_, j) => blockSimilarity(oldHunk[i].block, newHunk[j])),
  );

  // dp[i][j] = max total similarity using oldHunk[0..i-1] and newHunk[0..j-1]
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  const choice: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      let best = dp[i - 1][j];
      let c = 1; // skip old
      if (dp[i][j - 1] > best) {
        best = dp[i][j - 1];
        c = 2; // skip new
      }
      const sim = scores[i - 1][j - 1];
      if (sim > 0 && dp[i - 1][j - 1] + sim > best) {
        best = dp[i - 1][j - 1] + sim;
        c = 3; // pair (i-1, j-1)
      }
      dp[i][j] = best;
      choice[i][j] = c;
    }
  }

  // Map newIndex -> oldIndex
  const pairs = new Map<number, number>();
  let i = m;
  let j = n;
  while (i > 0 && j > 0) {
    const c = choice[i][j];
    if (c === 3) {
      pairs.set(j - 1, i - 1);
      i -= 1;
      j -= 1;
    } else if (c === 1) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  return pairs;
}

function uniformRoundOfTokens(tokens: readonly TaggedToken[]): number | null {
  let single: number | null = null;
  let sawContent = false;
  for (const tok of tokens) {
    if (!tok.text.trim()) continue;
    sawContent = true;
    if (tok.round === null) return null;
    if (single === null) {
      single = tok.round;
    } else if (single !== tok.round) {
      return null;
    }
  }
  return sawContent ? single : null;
}

function normalizeSnapshotRound(round: number | null | undefined): number | null {
  return typeof round === "number" && Number.isInteger(round) && round >= 1 ? round : null;
}

function diffBlockTokens(
  oldTokens: readonly TaggedToken[],
  newContent: string,
  round: number | null,
): TaggedToken[] {
  const oldTexts = oldTokens.map((t) => t.text);
  const newTexts = tokenizeMarkdownInline(newContent);
  const changes = diffArrays(oldTexts, newTexts);

  const nextTokens: TaggedToken[] = [];
  let oldIdx = 0;

  for (const change of changes) {
    const count = change.value.length;
    if (change.removed) {
      oldIdx += count;
    } else if (change.added) {
      for (const text of change.value) {
        nextTokens.push({ text, round });
      }
    } else {
      for (let k = 0; k < count; k += 1) {
        const prev = oldTokens[oldIdx + k];
        nextTokens.push({
          text: change.value[k],
          round: prev ? prev.round : null,
        });
      }
      oldIdx += count;
    }
  }

  return nextTokens;
}

function createFreshTrackedBlock(block: Block, round: number | null): TrackedBlock {
  const tokens = INLINE_HIGHLIGHTABLE_TYPES.has(block.type)
    ? tokenizeMarkdownInline(block.content).map((text) => ({ text, round }))
    : [];
  return {
    block,
    wholeBlockRound: round,
    tokens,
  };
}

function advanceTrackedBlocks(
  prevTracked: readonly TrackedBlock[],
  nextBlocks: readonly Block[],
  round: number | null,
): TrackedBlock[] {
  const prevKeys = prevTracked.map((tb) => blockExactKey(tb.block));
  const nextKeys = nextBlocks.map((b) => blockExactKey(b));
  const blockChanges = diffArrays(prevKeys, nextKeys);

  const nextTracked: TrackedBlock[] = [];
  let prevIdx = 0;
  let nextIdx = 0;

  for (let i = 0; i < blockChanges.length; i += 1) {
    const change = blockChanges[i];
    const nextChange = blockChanges[i + 1];

    if (change.removed && nextChange?.added) {
      const oldHunk = prevTracked.slice(prevIdx, prevIdx + change.value.length);
      const newHunk = nextBlocks.slice(nextIdx, nextIdx + nextChange.value.length);
      const pairs = matchModifiedHunk(oldHunk, newHunk);

      for (let nj = 0; nj < newHunk.length; nj += 1) {
        const nb = newHunk[nj];
        const pairedOldIdx = pairs.get(nj);
        if (pairedOldIdx === undefined) {
          nextTracked.push(createFreshTrackedBlock(nb, round));
          continue;
        }
        const ob = oldHunk[pairedOldIdx];
        if (INLINE_HIGHLIGHTABLE_TYPES.has(nb.type)) {
          const nextTokens = diffBlockTokens(ob.tokens, nb.content, round);
          const wholeBlockRound = uniformRoundOfTokens(nextTokens);
          nextTracked.push({
            block: nb,
            wholeBlockRound,
            tokens: nextTokens,
          });
        } else {
          const sameContent = ob.block.content === nb.content;
          nextTracked.push({
            block: nb,
            wholeBlockRound: sameContent ? ob.wholeBlockRound : round,
            tokens: [],
          });
        }
      }

      prevIdx += change.value.length;
      nextIdx += nextChange.value.length;
      i += 1;
    } else if (change.removed) {
      // Removed blocks vanish cleanly (zero red strikethrough).
      prevIdx += change.value.length;
    } else if (change.added) {
      for (let k = 0; k < change.value.length; k += 1) {
        nextTracked.push(createFreshTrackedBlock(nextBlocks[nextIdx + k], round));
      }
      nextIdx += change.value.length;
    } else {
      for (let k = 0; k < change.value.length; k += 1) {
        const prev = prevTracked[prevIdx + k];
        nextTracked.push({
          block: nextBlocks[nextIdx + k],
          wholeBlockRound: prev.wholeBlockRound,
          tokens: prev.tokens,
        });
      }
      prevIdx += change.value.length;
      nextIdx += change.value.length;
    }
  }

  return nextTracked;
}

function alignTrackedToTargetBlocks(
  tracked: readonly TrackedBlock[],
  targetBlocks: readonly Block[],
): Array<{ block: Block; tracked: TrackedBlock }> {
  if (
    tracked.length === targetBlocks.length &&
    tracked.every(
      (tb, idx) =>
        tb.block.type === targetBlocks[idx].type &&
        tb.block.content === targetBlocks[idx].content,
    )
  ) {
    return targetBlocks.map((block, idx) => ({ block, tracked: tracked[idx] }));
  }

  // Fallback alignment by exact block key when caller passes filtered blocks (e.g. footnote bodyBlocks)
  const pairs: Array<{ block: Block; tracked: TrackedBlock }> = [];
  const buckets = new Map<string, TrackedBlock[]>();
  for (const tb of tracked) {
    const key = blockExactKey(tb.block);
    const list = buckets.get(key);
    if (list) list.push(tb);
    else buckets.set(key, [tb]);
  }
  for (const block of targetBlocks) {
    const key = blockExactKey(block);
    const list = buckets.get(key);
    const matched = list?.shift();
    if (matched) {
      pairs.push({ block, tracked: matched });
    }
  }
  return pairs;
}

/**
 * Compute cumulative per-round highlights for the current document from its
 * saved chronological snapshots (`[v1, v2, ..., vN]`, `N >= 2`).
 */
export function computeRoundHighlights(
  snapshots: readonly RoundSnapshot[],
  currentMarkdown: string,
  currentBlocks?: readonly Block[],
): RoundHighlightResult {
  if (!snapshots || snapshots.length < 2) {
    return { byBlockId: new Map(), rounds: [] };
  }

  const ordered = [...snapshots].sort((a, b) => a.version - b.version);
  const hasConfirmedRound = ordered
    .slice(1)
    .some((snap) => normalizeSnapshotRound(snap.round) !== null);
  if (!hasConfirmedRound) {
    return { byBlockId: new Map(), rounds: [] };
  }

  const baseBlocks = parseMarkdownToBlocks(normalizeLineEndings(ordered[0].plan));
  let tracked: TrackedBlock[] = baseBlocks.map((block) => createFreshTrackedBlock(block, null));

  for (let step = 1; step < ordered.length; step += 1) {
    const stepRound = normalizeSnapshotRound(ordered[step].round);
    const nextPlan = normalizeLineEndings(ordered[step].plan);
    const nextBlocks = parseMarkdownToBlocks(nextPlan);
    tracked = advanceTrackedBlocks(tracked, nextBlocks, stepRound);
  }

  const targetBlocks =
    currentBlocks ?? parseMarkdownToBlocks(normalizeLineEndings(currentMarkdown));
  const aligned = alignTrackedToTargetBlocks(tracked, targetBlocks);

  const byBlockId = new Map<string, BlockRoundHighlight>();
  const allRounds = new Set<number>();

  for (const { block, tracked: tb } of aligned) {
    if (tb.wholeBlockRound !== null) {
      allRounds.add(tb.wholeBlockRound);
      byBlockId.set(block.id, {
        wholeBlockRound: tb.wholeBlockRound,
        segments: null,
        rounds: [tb.wholeBlockRound],
      });
      continue;
    }

    if (tb.tokens.length === 0) continue;
    const segments = normalizeAndCoalesceSegments(tb.tokens);
    const blockRoundsSet = new Set<number>();
    for (const seg of segments) {
      if (seg.round !== null) {
        blockRoundsSet.add(seg.round);
        allRounds.add(seg.round);
      }
    }
    if (blockRoundsSet.size === 0) continue;

    const blockRounds = [...blockRoundsSet].sort((a, b) => a - b);
    byBlockId.set(block.id, {
      wholeBlockRound: null,
      segments,
      rounds: blockRounds,
    });
  }

  return {
    byBlockId,
    rounds: [...allRounds].sort((a, b) => a - b),
  };
}
