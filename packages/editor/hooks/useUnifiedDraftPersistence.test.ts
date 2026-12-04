import { describe, expect, test } from 'bun:test';
import { AnnotationType, type Annotation } from '@plannotator/ui/types';
import {
  clearUnifiedDraft,
  formatUnifiedRoundKey,
  getUnifiedDraftStorageKey,
  readUnifiedDraft,
  saveUnifiedDraft,
  type StorageLike,
} from './useUnifiedDraftPersistence';

function createMemoryStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

function makeAnnotation(id: string, text: string): Annotation {
  return {
    id,
    blockId: 'block-1',
    startOffset: 0,
    endOffset: 10,
    type: AnnotationType.COMMENT,
    text,
    originalText: 'Sample text',
    createdA: 1_700_000_000_000,
  };
}

describe('useUnifiedDraftPersistence', () => {
  test('saves and restores annotations and commentDraft for matching roundKey', () => {
    const storage = createMemoryStorage();
    const roundKey = formatUnifiedRoundKey(2, 'sha-abc');
    const annotations = [makeAnnotation('ann-1', 'Keep this step')];

    const saved = saveUnifiedDraft(
      'plan-1',
      roundKey,
      { annotations, commentDraft: 'General note' },
      { storage, now: 12345 },
    );

    expect(saved).toBe(true);
    expect(storage.getItem(getUnifiedDraftStorageKey('plan-1'))).not.toBeNull();
    expect(readUnifiedDraft('plan-1', roundKey, storage)).toEqual({
      annotations,
      commentDraft: 'General note',
    });
  });

  test('ignores drafts from a different round version or content hash', () => {
    const storage = createMemoryStorage();
    saveUnifiedDraft(
      'plan-1',
      formatUnifiedRoundKey(1, 'sha-v1'),
      { annotations: [makeAnnotation('ann-1', 'Old round')], commentDraft: 'Old draft' },
      { storage },
    );

    expect(readUnifiedDraft('plan-1', formatUnifiedRoundKey(2, 'sha-v1'), storage)).toBeNull();
    expect(readUnifiedDraft('plan-1', formatUnifiedRoundKey(1, 'sha-v2'), storage)).toBeNull();
  });

  test('ignores corrupt JSON or invalid snapshot payloads', () => {
    const storage = createMemoryStorage();
    const key = getUnifiedDraftStorageKey('plan-1');
    const roundKey = formatUnifiedRoundKey(1, 'sha-1');

    storage.setItem(key, '{broken-json');
    expect(readUnifiedDraft('plan-1', roundKey, storage)).toBeNull();

    storage.setItem(key, JSON.stringify({ version: 99, roundKey, annotations: [], commentDraft: 'hi' }));
    expect(readUnifiedDraft('plan-1', roundKey, storage)).toBeNull();

    storage.setItem(key, JSON.stringify({ version: 1, roundKey, annotations: 'bad', commentDraft: 'hi' }));
    expect(readUnifiedDraft('plan-1', roundKey, storage)).toBeNull();
  });

  test('clears storage when cleared explicitly or when saving empty draft', () => {
    const storage = createMemoryStorage();
    const roundKey = formatUnifiedRoundKey(1, 'sha-1');

    saveUnifiedDraft(
      'plan-1',
      roundKey,
      { annotations: [makeAnnotation('ann-1', 'Note')], commentDraft: 'Draft' },
      { storage },
    );
    expect(readUnifiedDraft('plan-1', roundKey, storage)).not.toBeNull();

    clearUnifiedDraft('plan-1', storage);
    expect(storage.getItem(getUnifiedDraftStorageKey('plan-1'))).toBeNull();
    expect(readUnifiedDraft('plan-1', roundKey, storage)).toBeNull();

    saveUnifiedDraft(
      'plan-1',
      roundKey,
      { annotations: [], commentDraft: 'Only comment' },
      { storage },
    );
    expect(storage.getItem(getUnifiedDraftStorageKey('plan-1'))).not.toBeNull();

    const savedEmpty = saveUnifiedDraft(
      'plan-1',
      roundKey,
      { annotations: [], commentDraft: '' },
      { storage },
    );
    expect(savedEmpty).toBe(false);
    expect(storage.getItem(getUnifiedDraftStorageKey('plan-1'))).toBeNull();
  });

  test('enforces size limit and catches storage errors safely', () => {
    const storage = createMemoryStorage();
    const roundKey = formatUnifiedRoundKey(1, 'sha-1');

    const tooLarge = saveUnifiedDraft(
      'plan-1',
      roundKey,
      { annotations: [], commentDraft: 'x'.repeat(200) },
      { storage, maxBytes: 128 },
    );
    expect(tooLarge).toBe(false);
    expect(storage.getItem(getUnifiedDraftStorageKey('plan-1'))).toBeNull();

    const throwingStorage: StorageLike = {
      getItem() {
        throw new Error('denied');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
      removeItem() {
        throw new Error('denied');
      },
    };
    expect(
      saveUnifiedDraft('plan-1', roundKey, { annotations: [], commentDraft: 'hi' }, { storage: throwingStorage }),
    ).toBe(false);
    expect(readUnifiedDraft('plan-1', roundKey, throwingStorage)).toBeNull();
    expect(() => clearUnifiedDraft('plan-1', throwingStorage)).not.toThrow();
  });
});
