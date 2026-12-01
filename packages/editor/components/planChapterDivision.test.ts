import { describe, expect, test } from 'bun:test';
import { AnnotationType, type Annotation } from '@plannotator/ui/types';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { derivePlanChapters } from './planChapterDivision';

function note(id: string, blockId: string, patch: Partial<Annotation> = {}): Annotation {
  return {
    id, blockId, startOffset: 0, endOffset: 5, type: AnnotationType.COMMENT,
    originalText: 'texto', createdA: 1, ...patch,
  };
}

describe('derivePlanChapters', () => {
  test('returns no active chapter for an empty document', () => {
    const { chapters, currentIndex, chapterIndexByBlockId } = derivePlanChapters([], [], 'old-block');
    expect(chapters).toHaveLength(0);
    expect(currentIndex).toBe(-1);
    expect(chapterIndexByBlockId.size).toBe(0);
  });

  test('keeps an opening paragraph navigable and keys repeated headings by their block IDs', () => {
    const blocks = parseMarkdownToBlocks('Objetivo del catálogo.\n\n# Plan\n\n## Piloto\n\n### Control\n\nPapel.\n\n## Lanzamiento\n\n### Control\n\nTurnos.');
    const { chapters, currentIndex, chapterIndexByBlockId } = derivePlanChapters(blocks, [], blocks[7].id);
    const anchors = [blocks[0], ...blocks.filter(block => block.type === 'heading')];
    expect(chapters.map(chapter => chapter.blockId)).toEqual(anchors.map(block => block.id));
    expect(new Set(chapters.map(chapter => chapter.id)).size).toBe(anchors.length);
    expect(chapters.filter(chapter => chapter.title === 'Control').map(chapter => chapter.level)).toEqual([3, 3]);
    expect(chapters[1].description).toBeUndefined();
    expect(chapters[currentIndex].blockId).toBe(anchors.at(-1)!.id);
    expect(chapterIndexByBlockId.size).toBe(blocks.length);
  });

  test('keeps short prose without headings in one chapter', () => {
    const blocks = parseMarkdownToBlocks('Plan de préstamos.\n\n- Revisar el catálogo.\n- Abrir la mesa.');
    const { chapters, currentIndex } = derivePlanChapters(blocks, [], 'stale-block');
    expect(chapters).toHaveLength(1);
    expect(chapters[0].blockId).toBe(blocks[0].id);
    expect(chapters[0].title).toBe('Plan de préstamos.');
    expect(chapters[0].description).toBe('Revisar el catálogo.');
    expect(currentIndex).toBe(0);
  });

  test('skips a divider before a heading and handles a document containing only a fence', () => {
    const blocks = parseMarkdownToBlocks('***\n\n## Inventario');
    const { chapters, currentIndex } = derivePlanChapters(blocks, [], blocks[0].id);
    expect(chapters.map(chapter => chapter.blockId)).toEqual([blocks[1].id]);
    expect(currentIndex).toBe(0);

    const fence = parseMarkdownToBlocks('```sh\ninventario\n```');
    const codeChapter = derivePlanChapters(fence, [], null).chapters[0];
    expect(codeChapter.blockId).toBe(fence[0].id);
    expect(codeChapter.description).toBeUndefined();
  });

  test('puts navigable prose breaks throughout a long document without headings', () => {
    const blocks = parseMarkdownToBlocks(Array.from({ length: 24 }, (_, i) => (
      `Registro ${i + 1}. ${'Revisar los comprobantes de circulación por sede, mesa y turno. '.repeat(6)}`
    )).join('\n\n'));
    const { chapters, currentIndex } = derivePlanChapters(blocks, [], blocks.at(-1)!.id);
    expect(chapters.length).toBeGreaterThan(3);
    expect(chapters[0].blockId).toBe(blocks[0].id);
    expect(chapters.at(-1)!.blockId).not.toBe(blocks[0].id);
    expect(currentIndex).toBe(chapters.length - 1);
    for (const chapter of chapters) {
      expect(blocks.find(block => block.id === chapter.blockId)?.type).toBe('paragraph');
      expect(chapter.title).toContain('Registro');
    }
  });

  test('uses heading levels before sampling overflow throughout the document', () => {
    const sections = Array.from({ length: 70 }, (_, i) => (
      `## Fase ${i + 1}\n\n### Tarea ${i + 1}\n\nTexto sobre aperturas.`
    )).join('\n\n');
    const blocks = parseMarkdownToBlocks(`# Catálogo\n\n${sections}`);
    const { chapters, chapterIndexByBlockId } = derivePlanChapters(blocks, [], null);
    expect(chapters).toHaveLength(24);
    expect(chapters[0].title).toBe('Catálogo');
    expect(chapters.at(-1)!.title).toBe('Fase 70');
    expect(chapters.some(chapter => /^Fase 3[0-9]$/.test(chapter.title))).toBe(true);
    expect(chapters.every(chapter => chapter.level <= 2)).toBe(true);
    const indexes = blocks.map(block => chapterIndexByBlockId.get(block.id)!);
    expect(indexes.every((index, i) => i === 0 || index >= indexes[i - 1])).toBe(true);
  });

  test('folds omitted headings into parent ranges and counts each anchored thread once', () => {
    const sections = Array.from({ length: 23 }, (_, i) => (
      `## Sede ${i + 1}\n\n### Equipo ${i + 1}\n\nPréstamos de prueba.`
    )).join('\n\n');
    const blocks = parseMarkdownToBlocks(`# Catálogo\n\n${sections}`);
    const parent = blocks.find(block => block.content === 'Sede 15')!;
    const childIndex = blocks.findIndex(block => block.content === 'Equipo 15');
    const child = blocks[childIndex];
    const next = blocks.find(block => block.content === 'Sede 16')!;
    const annotations = [
      note('root', child.id, { originalText: 'Equipo 15\nPréstamos de prueba.\nSede 16' }),
      note('reply', next.id, { inReplyTo: 'root' }),
      note('redline', blocks[childIndex + 1].id, { type: AnnotationType.DELETION }),
      note('stale', 'missing-block'),
      note('global', '', { type: AnnotationType.GLOBAL_COMMENT }),
    ];
    const { chapters, currentIndex, chapterIndexByBlockId } = derivePlanChapters(blocks, annotations, child.id);
    expect(chapters).toHaveLength(24);
    expect(chapters[currentIndex].blockId).toBe(parent.id);
    expect(chapters[currentIndex].meta).toBe('2 anotaciones');
    expect(chapters[chapterIndexByBlockId.get(next.id)!].meta).toBeUndefined();
    expect(chapters[0].meta).toBe('1 anotación');
    expect(chapters.every(chapter => !chapter.meta?.includes('Línea'))).toBe(true);
  });

  test('plain previews use readable paragraphs, list items and table rows', () => {
    const blocks = parseMarkdownToBlocks([
      '# **Plan** de `catálogo_local` &amp; socios',
      '```sh\norden de carga\n```',
      '**Revisar** el [inventario](https://example.org/fondo_(2026)) <em>antes del martes</em>.',
      '## Envíos',
      '- [ ] Llevar `caja_1` a **Caleta Azul**.',
      '## Frecuencia',
      '| Sede | Hora |\n| :--- | ---: |\n| **Los Boldos** | 07:00 |',
    ].join('\n\n'));
    const { chapters } = derivePlanChapters(blocks, [], null);
    expect(chapters[0].title).toBe('Plan de catálogo_local & socios');
    expect(chapters[0].description).toBe('Revisar el inventario antes del martes.');
    expect(chapters[1].description).toBe('Llevar caja_1 a Caleta Azul.');
    expect(chapters[2].description).toContain('Los Boldos');
    expect(chapters[2].description).toContain('07:00');
    expect(chapters[2].description).not.toMatch(/[|*]/);
  });

  test('derives real jump targets from the Spanish rollout fixture', async () => {
    const source = await Bun.file(new URL('../../../tests/test-fixtures/chapter-scrubber.md', import.meta.url)).text();
    const blocks = parseMarkdownToBlocks(source);
    const anchor = blocks.find(block => block.content === 'Matriz de sedes piloto')!;
    const { chapters, currentIndex } = derivePlanChapters(blocks, [], anchor.id);
    expect(chapters[currentIndex].blockId).toBe(anchor.id);
    expect(chapters[currentIndex].description).toContain('Caleta Azul');
    expect(chapters.every(chapter => chapter.meta === undefined)).toBe(true);
    expect(chapters.at(-1)?.title).toBe('Cierre — Informe del Concejo');

    const continuity = chapters.findIndex(chapter => chapter.title === 'Ensayo de continuidad sin cortes');
    const proseStart = blocks.find(block => block.id === chapters[continuity + 1]?.blockId);
    expect(proseStart?.type).toBe('paragraph');
    expect(proseStart?.content).toContain('El registro de préstamos diferidos');
  });
});
