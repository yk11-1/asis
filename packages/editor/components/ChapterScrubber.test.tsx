import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChapterScrubber } from './ChapterScrubber';

const chapters = [
  { id: 'survey', title: 'Inventory', description: 'Find the active branches.', meta: '01 · Section' },
  { id: 'pilot', title: 'Pilot', description: 'Compare the first reconciliation.', meta: '02 · Section' },
  { id: 'handoff', title: 'Handoff', description: 'Confirm the weekend rota.', meta: '03 · Section' },
];

let host: HTMLDivElement | undefined;
let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  host?.remove();
  host = undefined;
  root = undefined;
});

test.skipIf(typeof document === 'undefined')('reduced motion previews without a scale or slide', async () => {
  const media = window.matchMedia('(prefers-reduced-motion)');
  const matchMedia = window.matchMedia.bind(window);
  const original = window.matchMedia;
  let reduced = true;
  let notify: (() => void) | undefined;
  try {
    Object.defineProperty(media, 'matches', { get: () => reduced });
    media.addListener = listener => { notify = () => listener?.call(media, new Event('change') as MediaQueryListEvent); };
    window.matchMedia = query => query === media.media ? media : matchMedia(query);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root?.render(<ChapterScrubber chapters={chapters} />));
    await act(async () => host!.querySelector('button')!.focus());
    const preview = host.querySelector<HTMLElement>('.asis-chapter-preview')!;
    expect(preview.style.transform).toBe('none');
  } finally {
    reduced = false;
    notify?.();
    window.matchMedia = original;
  }
});

test.skipIf(typeof document === 'undefined')('pointer previews the actual row and returns to the focused chapter on exit', async () => {
  const changes: (string | null)[] = [];
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root?.render(
    <ChapterScrubber chapters={chapters} currentIndex={0} onActiveChange={chapter => changes.push(chapter?.id ?? null)} />,
  ));
  const list = host.querySelector('[role="listbox"]')!;
  const options = Array.from(host.querySelectorAll<HTMLButtonElement>('button'));
  const preview = () => host!.querySelector('.asis-chapter-preview');

  expect(preview()).toBeNull();
  await act(async () => options[0].focus());
  await act(async () => list.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientY: 30, pointerType: 'mouse' })));
  expect(preview()?.textContent).toContain(chapters[2].title);
  expect(preview()?.textContent).toContain(chapters[2].description);
  expect(preview()?.textContent).toContain(chapters[2].meta);
  expect(options.map(option => option.tabIndex)).toEqual([0, -1, -1]);

  await act(async () => list.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' })));
  expect(preview()?.textContent).toContain(chapters[0].title);
  await act(async () => options[0].blur());
  expect(preview()).toBeNull();
  expect(changes).toEqual([null, 'survey', 'handoff', 'survey', null]);
});

test.skipIf(typeof document === 'undefined')('keyboard focus previews without changing the current chapter and selection sends the chosen target', async () => {
  const navigated: string[] = [];
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const render = (currentIndex: number) => root?.render(
    <ChapterScrubber chapters={chapters} currentIndex={currentIndex} onSelect={chapter => navigated.push(chapter.id)} />,
  );
  await act(async () => render(1));
  const options = Array.from(host.querySelectorAll<HTMLButtonElement>('button'));
  const press = (key: string) => act(async () => document.activeElement?.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
  ));

  expect(options.map(option => option.tabIndex)).toEqual([-1, 0, -1]);
  await act(async () => options[1].focus());
  for (const [key, index] of [['ArrowDown', 2], ['ArrowUp', 1], ['Home', 0], ['End', 2]] as const) {
    await press(key);
    expect(document.activeElement).toBe(options[index]);
  }
  expect(options[1].getAttribute('aria-current')).toBe('location');
  expect(options[2].getAttribute('aria-selected')).toBe('false');
  await act(async () => options[2].click());
  expect(navigated).toEqual(['handoff']);
  await act(async () => render(2));
  expect(options[1].hasAttribute('aria-current')).toBe(false);
  expect(options[2].getAttribute('aria-selected')).toBe('true');
});

test.skipIf(typeof document === 'undefined')('omits .asis-chapter-meta and keeps clean aria-label when meta is missing or empty', async () => {
  const sparseChapters = [
    { id: 'intro', title: 'Introducción', description: 'Resumen inicial.' },
    { id: 'empty-meta', title: 'Detalles', description: 'Paso siguiente.', meta: '   ' },
    { id: 'annotated', title: 'Cierre', description: 'Último tramo.', meta: '1 anotación' },
  ];
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root?.render(<ChapterScrubber chapters={sparseChapters} />));
  const options = Array.from(host.querySelectorAll<HTMLButtonElement>('button'));

  expect(options[0].getAttribute('aria-label')).toBe('Introducción. Resumen inicial.');
  expect(options[1].getAttribute('aria-label')).toBe('Detalles. Paso siguiente.');
  expect(options[2].getAttribute('aria-label')).toBe('Cierre. 1 anotación. Último tramo.');
  for (const option of options) {
    expect(option.getAttribute('aria-label')).not.toContain('Línea');
  }

  await act(async () => options[0].focus());
  expect(host.querySelector('.asis-chapter-preview .asis-chapter-meta')).toBeNull();

  await act(async () => options[1].focus());
  expect(host.querySelector('.asis-chapter-preview .asis-chapter-meta')).toBeNull();

  await act(async () => options[2].focus());
  expect(host.querySelector('.asis-chapter-preview .asis-chapter-meta')?.textContent).toBe('1 anotación');
});
