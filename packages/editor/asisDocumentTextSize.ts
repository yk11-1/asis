import { configStore } from '@plannotator/ui/config';
import { storage } from '@plannotator/ui/utils/storage';
import { isDocumentTextSize } from '@plannotator/ui/utils/documentTextSize';

/** Seed Planner's default only when no valid choice exists. */
export function initializeAsisDocumentTextSize(): void {
  const raw = storage.getItem('plannotator-document-text-size');
  if (raw === null || raw.trim() === '' || !isDocumentTextSize(Number(raw))) {
    configStore.seed('documentTextSize', 17);
  }
}
