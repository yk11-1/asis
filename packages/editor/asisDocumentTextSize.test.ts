import { afterEach, expect, test } from 'bun:test';
import { configStore } from '@plannotator/ui/config';
import { resetStorageBackend, setStorageBackend } from '@plannotator/ui/utils/storage';
import { initializeAsisDocumentTextSize } from './asisDocumentTextSize';

const key = 'plannotator-document-text-size';
afterEach(() => resetStorageBackend());
test('Planner defaults to 17 and preserves valid saved sizes', () => {
  const values = new Map<string, string>();
  setStorageBackend({ getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: key => { values.delete(key); } });
  initializeAsisDocumentTextSize();
  expect(configStore.get('documentTextSize')).toBe(17);
  expect(values.get(key)).toBe('17');
  values.set(key, '21');
  configStore.loadFromBackend();
  initializeAsisDocumentTextSize();
  expect(configStore.get('documentTextSize')).toBe(21);
  expect(values.get(key)).toBe('21');
  values.set(key, 'invalid');
  initializeAsisDocumentTextSize();
  expect(configStore.get('documentTextSize')).toBe(17);
});
