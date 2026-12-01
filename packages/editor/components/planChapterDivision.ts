import { cleanInline } from '../../core/inbox-folding';
import { parseTableContent } from '@plannotator/ui/components/blocks/TableBlock';
import type { Annotation, Block } from '@plannotator/ui/types';
import { groupContentsRailMarks, type ContentsRailMarkPlace } from '@plannotator/ui/utils/contentsRailMarks';
import { footnoteKeysOf, withoutFootnoteRefs } from '@plannotator/ui/utils/footnotes';
import { decodeHtmlEntities } from '@plannotator/ui/utils/inlineAutolinks';

export interface PlanChapter {
  id: string;
  blockId: string;
  title: string;
  description?: string;
  meta?: string;
  level: number;
}

interface ChapterStart {
  index: number;
  level: number;
  priority: number;
}

const MAX_CHAPTERS = 24;
const PROSE_LENGTH = 1600;
const MIN_REMAINING_PROSE = 400;
const PROSE_PRIORITY = 7;

function clip(text: string, limit: number): string {
  const characters = Array.from(text);
  if (characters.length <= limit) return text;
  const prefix = characters.slice(0, limit - 1).join('');
  const boundary = prefix.lastIndexOf(' ');
  return `${(boundary > prefix.length / 2 ? prefix.slice(0, boundary) : prefix).trimEnd()}…`;
}

function plainText(text: string, footnotes: ReadonlySet<string> | null): string {
  return decodeHtmlEntities(cleanInline(withoutFootnoteRefs(text, footnotes)))
    .replace(/\s+/g, ' ').trim();
}

function previewText(block: Block, footnotes: ReadonlySet<string> | null): string {
  if (block.type === 'table') {
    const { headers, rows } = parseTableContent(block.content);
    return [headers, rows[0] ?? []]
      .map(row => row.map(cell => plainText(cell, footnotes)).filter(Boolean).join(' · '))
      .filter(Boolean)
      .join(' — ');
  }
  if (!block.footnoteLabel && (block.type === 'paragraph' || block.type === 'list-item')) {
    return plainText(block.content, footnotes);
  }
  return '';
}

function findStarts(blocks: readonly Block[], previews: readonly string[]): ChapterStart[] {
  const headings = blocks.flatMap((block, index) => {
    if (block.type !== 'heading') return [];
    const level = block.level ?? 1;
    return [{ index, level, priority: level }];
  });
  const firstHeading = headings[0]?.index ?? blocks.length;
  const starts: ChapterStart[] = [...headings];
  if (headings.length === 0 || previews.slice(0, firstHeading).some(Boolean)) {
    starts.unshift({ index: 0, level: 1, priority: PROSE_PRIORITY });
  }

  // Look for prose breaks only between actual headings. A hidden heading
  // still breaks the prose run, and a code fence never becomes a prose start.
  for (const [section, heading] of [null, ...headings].entries()) {
    const first = heading ? heading.index + 1 : 0;
    const end = headings[section]?.index ?? blocks.length;
    let remaining = 0;
    for (let i = first; i < end; i++) remaining += previews[i].length;
    let read = 0;
    for (let i = first; i < end && remaining >= MIN_REMAINING_PROSE; i++) {
      const length = previews[i].length;
      if (length && read >= PROSE_LENGTH) {
        starts.push({ index: i, level: heading ? Math.min(heading.level + 1, 6) : 1, priority: PROSE_PRIORITY });
        read = 0;
      }
      read += length;
      remaining -= length;
    }
  }
  return starts;
}

function retainStarts(starts: readonly ChapterStart[]): ChapterStart[] {
  if (starts.length <= MAX_CHAPTERS) return [...starts].sort((a, b) => a.index - b.index);

  // Keep the opening anchor. Spend the remaining ticks on heading levels in
  // order, so dense subsections fold into their parent ranges before peers do.
  const [first, ...rest] = starts;
  const retained = [first];
  for (let priority = 1; priority <= PROSE_PRIORITY && retained.length < MAX_CHAPTERS; priority++) {
    const peers = rest.filter(start => start.priority === priority);
    if (peers.length <= MAX_CHAPTERS - retained.length) {
      retained.push(...peers);
      continue;
    }

    // Fill the largest uncovered gaps. Counting by block position keeps
    // late sections reachable even when most headings are near the opening.
    const distances = peers.map(peer => Math.min(...retained.map(start => Math.abs(start.index - peer.index))));
    while (retained.length < MAX_CHAPTERS) {
      let farthest = 0;
      for (let i = 1; i < peers.length; i++) {
        if (distances[i] > distances[farthest]) farthest = i;
      }
      const next = peers[farthest];
      retained.push(next);
      for (let i = 0; i < peers.length; i++) {
        distances[i] = Math.min(distances[i], Math.abs(next.index - peers[i].index));
      }
    }
  }
  return retained.sort((a, b) => a.index - b.index);
}

/** Blocks arrive in viewer order. Each tick owns the blocks up to the next
 * retained start, including any headings that have folded into its range. */
export function derivePlanChapters(blocks: Block[], annotations: Annotation[], activeSection: string | null): {
  chapters: PlanChapter[];
  currentIndex: number;
  chapterIndexByBlockId: ReadonlyMap<string, number>;
} {
  const chapterIndexByBlockId = new Map<string, number>();
  if (!blocks.length) return { chapters: [], currentIndex: -1, chapterIndexByBlockId };

  const footnotes = footnoteKeysOf(blocks);
  const previews = blocks.map(block => previewText(block, footnotes));
  const starts = retainStarts(findStarts(blocks, previews));
  const blockOrder = new Map<string, number>();
  let chapterIndex = 0;
  for (const [index, block] of blocks.entries()) {
    if (index === starts[chapterIndex + 1]?.index) chapterIndex++;
    chapterIndexByBlockId.set(block.id, chapterIndex);
    blockOrder.set(block.id, index);
  }

  const places = new Map<string, ContentsRailMarkPlace>();
  for (const { id, blockId } of annotations) {
    const itemIndex = chapterIndexByBlockId.get(blockId);
    const order = blockOrder.get(blockId);
    if (itemIndex !== undefined && order !== undefined) places.set(id, { itemIndex, order });
  }
  const { globals, byItem } = groupContentsRailMarks(annotations, places);
  const chapters = starts.map(({ index, level }, itemIndex): PlanChapter => {
    const block = blocks[index];
    const prose = previews.slice(index, starts[itemIndex + 1]?.index ?? blocks.length).filter(Boolean);
    const heading = block.type === 'heading'
      ? plainText(block.content, footnotes)
      : null;
    const lead = heading ?? prose[0] ?? '';
    const title = clip(lead, heading !== null ? 80 : 64) || (heading === null ? 'Inicio' : 'Sección sin título');
    const preview = heading !== null
      ? prose.find(text => text !== lead)
      : prose[1] ?? (lead !== title ? lead : undefined);
    const count = (byItem.get(itemIndex)?.length ?? 0) + (itemIndex === 0 ? globals.length : 0);
    const meta = count > 0 ? `${count} ${count === 1 ? 'anotación' : 'anotaciones'}` : undefined;
    return {
      id: block.id,
      blockId: block.id,
      title,
      ...(preview ? { description: clip(preview, 180) } : {}),
      ...(meta ? { meta } : {}),
      level,
    };
  });
  return {
    chapters,
    currentIndex: (activeSection === null ? undefined : chapterIndexByBlockId.get(activeSection)) ?? 0,
    chapterIndexByBlockId,
  };
}
