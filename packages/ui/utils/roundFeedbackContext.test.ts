import { expect, test } from 'bun:test';
import { parseMarkdownToBlocks } from './parser';
import { computeRoundHighlights } from './roundHighlightEngine';
import { computeRoundFeedbackContext } from './roundFeedbackContext';

test('attributes a replacement and anchors a removed point', () => {
  const snapshots = [{ version: 1, plan: 'Keep this.\n\nOld sentence.\n\nRemove this.' }, { version: 2, plan: 'Keep this.\n\nNew sentence.', round: 1 }];
  const currentBlocks = parseMarkdownToBlocks(snapshots[1].plan);
  const context = computeRoundFeedbackContext({ snapshots, currentBlocks, roundHighlights: computeRoundHighlights(snapshots, snapshots[1].plan, currentBlocks), feedbackHistory: [{ id: 'f', version: 1, feedback: '', annotations: [{ id: 'a', type: 'COMMENT', originalText: 'Old sentence.', text: 'Improve this' }, { id: 'b', type: 'DELETION', originalText: 'Remove this.' }] }] });
  expect(context.removedItems).toMatchObject([{ why: 'Marcado para retirar en esta ronda', previousText: 'Remove this.', anchorBlockId: currentBlocks[1].id }]);
});

test('does not attach global or feedback-only notes to blocks', () => {
  const snapshots = [{ version: 1, plan: 'Old sentence.' }, { version: 2, plan: 'New sentence.', round: 1 }];
  const currentBlocks = parseMarkdownToBlocks(snapshots[1].plan);
  const context = computeRoundFeedbackContext({
    snapshots,
    currentBlocks,
    roundHighlights: computeRoundHighlights(snapshots, snapshots[1].plan, currentBlocks),
    feedbackHistory: [{ id: 'f', version: 1, feedback: 'Rewrite it', annotations: [{ id: 'g', type: 'GLOBAL_COMMENT', text: 'Global guidance' }] }],
  });
  expect(context.byBlockId.size).toBe(0);
  expect(context.removedItems).toEqual([]);
});

function contextFor(
  snapshots: Parameters<typeof computeRoundFeedbackContext>[0]['snapshots'],
  feedbackHistory: Parameters<typeof computeRoundFeedbackContext>[0]['feedbackHistory'],
) {
  const plan = snapshots[snapshots.length - 1].plan;
  const currentBlocks = parseMarkdownToBlocks(plan);
  const roundHighlights = computeRoundHighlights(snapshots, plan, currentBlocks);
  return { currentBlocks, roundHighlights, ...computeRoundFeedbackContext({ snapshots, currentBlocks, roundHighlights, feedbackHistory }) };
}

const revisions = [
  { version: 1, plan: 'Keep a local catalog in memory and check it manually after restarting.' },
  { version: 2, plan: 'Keep a local catalog in JSON files and check it manually after restarting.', round: 1 },
  { version: 3, plan: 'Keep a local catalog in JSON files and check it automatically after restarting.', round: 2 },
];
const notes = [
  { id: 'f1', version: 1, feedback: '', annotations: [{ type: 'COMMENT', originalText: 'in memory', text: 'Survive restarts' }] },
  { id: 'f2', version: 2, feedback: '', annotations: [{ type: 'COMMENT', originalText: 'manually', text: 'Catch failures early' }] },
];

for (const withCleanRevision of [false, true]) {
  test(withCleanRevision ? 'preserves exact reasons through a revision without feedback' : 'preserves both exact reasons in a paragraph edited across rounds', () => {
    const snapshots = withCleanRevision
      ? [...revisions, { version: 4, plan: revisions[2].plan + '\n\nVerify file permissions.', round: null }]
      : revisions;
    const result = contextFor(snapshots, notes);
    const paragraph = result.currentBlocks[0];
    expect(result.roundHighlights.rounds).toEqual([1, 2]);
    expect(result.roundHighlights.byBlockId.get(paragraph.id)?.segments).toEqual(expect.arrayContaining([
      { text: 'JSON files', round: 1 },
      { text: 'automatically', round: 2 },
    ]));
    expect(result.byBlockId.get(paragraph.id)).toMatchObject([
      { round: 1, fromVersion: 1, toVersion: 2, matchKind: 'exact', previousText: 'in memory', why: 'Survive restarts' },
      { round: 2, fromVersion: 2, toVersion: 3, matchKind: 'exact', previousText: 'manually', why: 'Catch failures early' },
    ]);
  });
}

test('anchors a leading deletion before the first block', () => {
  const result = contextFor([
    { version: 1, plan: 'Drop the temporary cache.\n\nKeep the catalog.' },
    { version: 2, plan: 'Keep the catalog.', round: 1 },
  ], [{ id: 'f', version: 1, feedback: '', annotations: [
    { type: 'DELETION', originalText: 'Drop the temporary cache.', text: 'It duplicates the catalog' },
  ] }]);
  expect(result.removedByAnchorBlockId.get(null)).toMatchObject([
    { anchorBlockId: null, previousText: 'Drop the temporary cache.', why: 'It duplicates the catalog' },
  ]);
  expect(result.removedItems).toHaveLength(1);
});

test('only pure deletions produce a removed item', () => {
  const result = contextFor([
    { version: 1, plan: 'Keep a local catalog in memory.\n\nVerify permissions.\n\nProvision Redis.' },
    { version: 2, plan: 'Keep a local catalog in JSON.\n\nVerify permissions.', round: 1 },
  ], [{ id: 'f', version: 1, feedback: '', annotations: [
    { type: 'DELETION', originalText: 'in memory', text: 'Use durable storage' },
    { type: 'DELETION', originalText: 'Provision Redis.', text: 'Extra infrastructure' },
  ] }]);
  expect(result.byBlockId.get(result.currentBlocks[0].id)).toMatchObject([
    { matchKind: 'exact', previousText: 'in memory', why: 'Use durable storage' },
  ]);
  expect(result.removedItems).toMatchObject([
    { previousText: 'Provision Redis.', why: 'Extra infrastructure', anchorBlockId: result.currentBlocks[1].id },
  ]);
});

test('matches independent adjacent changes without attributing an unrelated note', () => {
  const result = contextFor([
    { version: 1, plan: 'Store the catalog in memory.\n\nCheck the catalog manually.' },
    { version: 2, plan: 'Store the catalog in JSON.\n\nCheck the catalog automatically.', round: 1 },
  ], notes.slice(0, 1));
  expect(result.byBlockId.get(result.currentBlocks[0].id)).toMatchObject([{ matchKind: 'exact', previousText: 'in memory' }]);
  expect(result.byBlockId.get(result.currentBlocks[1].id)).toBeUndefined();
});

test('ignores malformed and global annotations without propagating globals to blocks', () => {
  const result = contextFor([{ version: 1, plan: 'Store in memory.' }, { version: 2, plan: 'Store in JSON.', round: 1 }], [{ id: 'f', version: 1, feedback: '', annotations: [null, 42, { type: 'GLOBAL_COMMENT', text: 'Global' }, { type: 'COMMENT', originalText: 'memory', text: 'Inline' }] as never }]);
  expect(result.byBlockId.get(result.currentBlocks[0].id)).toMatchObject([{ why: 'Inline', matchKind: 'exact' }]);
  expect(result.byBlockId.get(result.currentBlocks[0].id)).toHaveLength(1);
});

test('does not attribute feedback from before a truncated window', () => {
  const result = contextFor(
    [{ version: 13, plan: 'Store in memory.', round: 4 }, { version: 14, plan: 'Store in JSON.', round: 5 }],
    [
      { id: 'old', version: 12, feedback: '', annotations: [{ type: 'COMMENT', originalText: 'memory', text: 'Old' }] },
      { id: 'new', version: 13, feedback: '', annotations: [{ type: 'COMMENT', originalText: 'memory', text: 'New' }] },
    ],
  );
  expect(result.byBlockId.get(result.currentBlocks[0].id)).toMatchObject([{ why: 'New', matchKind: 'exact' }]);
});

test('does not attribute ignored deletion to a later clean revision', () => {
  const result = contextFor([{ version: 1, plan: 'Keep this.\n\nRemove this.' }, { version: 2, plan: 'Keep this.\n\nRemove this.', round: 1 }, { version: 3, plan: 'Keep this.', round: null }], [{ id: 'f', version: 1, feedback: '', annotations: [{ type: 'DELETION', originalText: 'Remove this.' }] }]);
  expect(result.removedItems).toEqual([]);
});

test('a note on unchanged text is not an exact reason for another edit', () => {
  const result = contextFor([{ version: 1, plan: 'Store in memory and check manually.' }, { version: 2, plan: 'Store in memory and check automatically.', round: 1 }], [{ id: 'f', version: 1, feedback: '', annotations: [{ type: 'COMMENT', originalText: 'in memory', text: 'Persist' }] }]);
  expect(result.byBlockId.get(result.currentBlocks[0].id)).toBeUndefined();
});

test('a removed point remains anchored to an edited neighbor', () => {
  const result = contextFor([{ version: 1, plan: 'Keep the catalog in memory.\n\nDrop the cache.' }, { version: 2, plan: 'Keep the catalog in memory.', round: 1 }, { version: 3, plan: 'Keep the catalog in JSON.', round: 2 }], [{ id: 'f', version: 1, feedback: '', annotations: [{ type: 'DELETION', originalText: 'Drop the cache.' }] }]);
  expect(result.removedItems[0]?.anchorBlockId).toBe(result.currentBlocks[0].id);
});

test('pure inline deletion inside a surviving paragraph emits a removed item anchored to that paragraph', () => {
  const result = contextFor([
    { version: 1, plan: 'Keep the catalog locally and use Redis cache.' },
    { version: 2, plan: 'Keep the catalog locally.', round: 1 },
  ], [{ id: 'f', version: 1, feedback: '', annotations: [{ type: 'DELETION', originalText: 'and use Redis cache', text: 'Drop Redis' }] }]);
  expect(result.byBlockId.size).toBe(0);
  expect(result.removedItems).toMatchObject([
    { round: 1, previousText: 'and use Redis cache', why: 'Drop Redis', anchorBlockId: result.currentBlocks[0].id },
  ]);
});

test('disambiguates duplicate blocks by blockId and by actual removed duplicate', () => {
  const v1 = 'Check permissions.\n\nMiddle step.\n\nCheck permissions.';
  const v1Blocks = parseMarkdownToBlocks(v1);
  const v2 = 'Check permissions.\n\nMiddle step.';
  const withBlockId = contextFor(
    [{ version: 1, plan: v1 }, { version: 2, plan: v2, round: 1 }],
    [{ id: 'f1', version: 1, feedback: '', annotations: [{ type: 'DELETION', blockId: v1Blocks[2].id, originalText: 'Check permissions.', text: 'Duplicate tail' }] }],
  );
  expect(withBlockId.removedItems).toMatchObject([
    { previousText: 'Check permissions.', why: 'Duplicate tail', anchorBlockId: withBlockId.currentBlocks[1].id },
  ]);

  const withoutBlockId = contextFor(
    [{ version: 1, plan: v1 }, { version: 2, plan: v2, round: 1 }],
    [{ id: 'f2', version: 1, feedback: '', annotations: [{ type: 'DELETION', originalText: 'Check permissions.', text: 'Drop duplicate' }] }],
  );
  expect(withoutBlockId.removedItems).toMatchObject([
    { previousText: 'Check permissions.', why: 'Drop duplicate', anchorBlockId: withoutBlockId.currentBlocks[1].id },
  ]);
});

test('uses baseVersion to bound truncated window without leaking earlier feedback', () => {
  const result = contextFor([
    { version: 13, plan: 'Store in memory.', round: null },
    { version: 14, plan: 'Store in JSON.', round: 5 },
  ], [
    { id: 'old', version: 12, feedback: '', annotations: [{ type: 'COMMENT', originalText: 'memory', text: 'Old R4 feedback' }] },
    { id: 'new', version: 13, feedback: '', annotations: [{ type: 'COMMENT', originalText: 'memory', text: 'New R5 feedback' }] },
  ]);
  expect(result.byBlockId.get(result.currentBlocks[0].id)).toMatchObject([{ why: 'New R5 feedback', round: 5, matchKind: 'exact' }]);
});

test('does not misattribute first unchanged duplicate phrase when only second changes', () => {
  const v1 = 'Keep cache in memory now, and avoid memory leaks later.';
  const v2 = 'Keep cache in memory now, and avoid disk leaks later.';
  const result = contextFor(
    [{ version: 1, plan: v1 }, { version: 2, plan: v2, round: 1 }],
    [{ id: 'f', version: 1, feedback: '', annotations: [{ type: 'COMMENT', originalText: 'memory', startOffset: v1.indexOf('memory'), text: 'First memory note' }] }],
  );
  expect(result.byBlockId.get(result.currentBlocks[0].id)).toBeUndefined();
});

test('keeps chip when first of two identical adjacent blocks is deleted with blockId', () => {
  const v1 = 'Intro.\n\nRepeat line.\n\nRepeat line.';
  const v1Blocks = parseMarkdownToBlocks(v1);
  const v2 = 'Intro.\n\nRepeat line.';
  const result = contextFor(
    [{ version: 1, plan: v1 }, { version: 2, plan: v2, round: 1 }],
    [{ id: 'f', version: 1, feedback: '', annotations: [{ type: 'DELETION', blockId: v1Blocks[1].id, originalText: 'Repeat line.', text: 'Drop first copy' }] }],
  );
  expect(result.removedItems).toMatchObject([{ previousText: 'Repeat line.', why: 'Drop first copy', anchorBlockId: result.currentBlocks[0].id }]);
});

test('deleting one clause while editing another in the same paragraph preserves the deletion chip', () => {
  const v1 = 'Keep the catalog in memory and drop optional Redis cache.';
  const v2 = 'Keep the catalog in JSON.';
  const result = contextFor(
    [{ version: 1, plan: v1 }, { version: 2, plan: v2, round: 1 }],
    [{ id: 'f', version: 1, feedback: '', annotations: [
      { id: 'c', type: 'COMMENT', originalText: 'in memory', text: 'Persist on disk' },
      { id: 'd', type: 'DELETION', originalText: 'and drop optional Redis cache', text: 'No Redis needed' },
    ] }],
  );
  expect(result.byBlockId.get(result.currentBlocks[0].id)).toMatchObject([{ why: 'Persist on disk', matchKind: 'exact', previousText: 'in memory' }]);
  expect(result.removedItems).toMatchObject([{ why: 'No Redis needed', previousText: 'and drop optional Redis cache', anchorBlockId: result.currentBlocks[0].id }]);
});

test('suppresses removed chip if deleted text is reintroduced in a later version', () => {
  const result = contextFor([
    { version: 1, plan: 'Keep catalog.\n\nProvision Redis.' },
    { version: 2, plan: 'Keep catalog.', round: 1 },
    { version: 3, plan: 'Keep catalog.\n\nProvision Redis.', round: null },
  ], [{ id: 'f', version: 1, feedback: '', annotations: [{ type: 'DELETION', originalText: 'Provision Redis.', text: 'Drop Redis' }] }]);
  expect(result.removedItems).toEqual([]);
});

test('handles null entries inside feedbackHistory without throwing', () => {
  const result = contextFor(
    [{ version: 1, plan: 'Old text.' }, { version: 2, plan: 'New text.', round: 1 }],
    [null as never, { id: 'f', version: 1, feedback: '', annotations: [{ type: 'COMMENT', originalText: 'Old text.', text: 'Updated' }] }],
  );
  expect(result.byBlockId.get(result.currentBlocks[0].id)).toMatchObject([{ why: 'Updated', matchKind: 'exact' }]);
});

test('emits both removed items when two separate inline clauses are deleted in the same paragraph', () => {
  const v1 = 'Keep catalog local, remove Redis, keep tests fast, remove cron.';
  const v2 = 'Keep catalog local, keep tests fast.';
  const result = contextFor(
    [{ version: 1, plan: v1 }, { version: 2, plan: v2, round: 1 }],
    [{ id: 'f', version: 1, feedback: '', annotations: [
      { id: 'd1', type: 'DELETION', originalText: ', remove Redis', text: 'No Redis' },
      { id: 'd2', type: 'DELETION', originalText: ', remove cron', text: 'No cron' },
    ] }],
  );
  expect(result.removedItems).toMatchObject([
    { why: 'No Redis', previousText: ', remove Redis', anchorBlockId: result.currentBlocks[0].id },
    { why: 'No cron', previousText: ', remove cron', anchorBlockId: result.currentBlocks[0].id },
  ]);
});

test('keeps independent replaced DELETION attached to block when a COMMENT edits another span in the same paragraph', () => {
  const v1 = 'Store catalog in memory and sync via Redis.';
  const v2 = 'Store catalog in JSON and sync via SQLite.';
  const result = contextFor(
    [{ version: 1, plan: v1 }, { version: 2, plan: v2, round: 1 }],
    [{ id: 'f', version: 1, feedback: '', annotations: [
      { id: 'c1', type: 'COMMENT', originalText: 'memory', text: 'Use JSON files' },
      { id: 'd1', type: 'DELETION', originalText: 'Redis', text: 'Use SQLite instead' },
    ] }],
  );
  expect(result.byBlockId.get(result.currentBlocks[0].id)).toMatchObject([
    { why: 'Use JSON files', matchKind: 'exact', previousText: 'memory' },
    { why: 'Use SQLite instead', matchKind: 'exact', previousText: 'Redis' },
  ]);
  expect(result.removedItems).toEqual([]);
});

test('does not fall back to dumping round notes on added or unmatched edited blocks alongside exact and global notes', () => {
  const v1 = 'Store catalog in memory.\n\nCheck permissions manually.';
  const v2 = 'Store catalog in JSON.\n\nCheck permissions automatically.\n\nBrand new section added in R1.';
  const result = contextFor(
    [{ version: 1, plan: v1 }, { version: 2, plan: v2, round: 1 }],
    [{
      id: 'f1',
      version: 1,
      feedback: 'Summary of all 15 notes',
      annotations: [
        { id: 'c1', type: 'COMMENT', originalText: 'in memory', text: 'Persist in JSON' },
        { id: 'g1', type: 'GLOBAL_COMMENT', text: 'Global round guidance' },
        { id: 'empty', type: 'COMMENT', originalText: 'manually', text: '' },
        { id: 'blank', type: 'COMMENT', originalText: 'manually', text: '  ' },
        { id: 'missing', type: 'COMMENT', originalText: 'manually' },
      ],
    }],
  );
  expect(result.byBlockId.get(result.currentBlocks[0].id)).toEqual([
    { id: 'f1:c1', round: 1, fromVersion: 1, toVersion: 2, why: 'Persist in JSON', previousText: 'in memory', matchKind: 'exact' },
  ]);
  expect(result.byBlockId.get(result.currentBlocks[1].id)).toBeUndefined();
  expect(result.byBlockId.get(result.currentBlocks[2].id)).toBeUndefined();
});

test('keeps a deletion when an empty comment covers the same replacement', () => {
  const result = contextFor(
    [
      { version: 1, plan: 'Store catalog in memory.' },
      { version: 2, plan: 'Store catalog in JSON.', round: 1 },
    ],
    [{ id: 'f', version: 1, feedback: 'Summary of all notes', annotations: [
      { id: 'comment', type: 'COMMENT', originalText: 'memory', text: ' ' },
      { id: 'delete', type: 'DELETION', originalText: 'memory' },
    ] }],
  );
  expect(result.byBlockId.get(result.currentBlocks[0].id)).toMatchObject([
    { id: 'f:delete', why: 'Marcado para retirar en esta ronda', previousText: 'memory' },
  ]);
});

test('attributes a revision only to its applied feedback marker', () => {
  const result = contextFor([
    { version: 1, plan: 'Use memory.' },
    { version: 2, plan: 'Use disk.', round: 1, appliedFeedbackRef: 'applied' },
  ], [
    { id: 'other', version: 1, feedback: 'Wrong reason', annotations: [{ id: 'a0', type: 'COMMENT', originalText: 'memory', text: 'Wrong reason' }] },
    { id: 'applied', version: 1, feedback: 'Correct reason', annotations: [{ id: 'a1', type: 'COMMENT', originalText: 'memory', text: 'Correct reason' }] },
  ]);
  expect(result.byBlockId.get(result.currentBlocks[0].id)).toMatchObject([{ why: 'Correct reason' }]);
  expect(JSON.stringify([...result.byBlockId.values()])).not.toContain('Wrong reason');
});
