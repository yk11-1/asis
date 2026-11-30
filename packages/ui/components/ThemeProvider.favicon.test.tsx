import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { configStore } from '../config/configStore';
import { resetStorageBackend, setStorageBackend } from '../utils/storage';
import { ThemeProvider } from './ThemeProvider';
import {
  faviconDataUrl,
  FACE_FAVICON_PNG_DATA_URL,
  FAVICON_ICO_DATA_URL,
  YELLOW_FAVICON_ICO_DATA_URL,
} from '@plannotator/core/favicon';

const hasDom = typeof document !== 'undefined';

let root: Root | null = null;
let host: HTMLElement | null = null;
const stored = new Map<string, string>();

function getFaviconLink(): HTMLLinkElement | null {
  if (!hasDom) return null;
  return document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
}

async function mount(manageFavicon = true, fixedFaviconStyle?: 'squid'): Promise<void> {
  if (!hasDom) return;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      <ThemeProvider manageFavicon={manageFavicon} fixedFaviconStyle={fixedFaviconStyle}>
        <div>App</div>
      </ThemeProvider>,
    );
  });
}

async function unmount(): Promise<void> {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
  }
  root = null;
  host?.remove();
  host = null;
}

describe('ThemeProvider favicon synchronization', () => {
  beforeEach(() => {
    stored.clear();
    setStorageBackend({
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => {
        stored.set(key, value);
      },
      removeItem: (key) => {
        stored.delete(key);
      },
    });
    if (hasDom) {
      const existing = getFaviconLink();
      if (existing) existing.remove();
    }
  });

  afterEach(async () => {
    if (hasDom) {
      await unmount();
      const existing = getFaviconLink();
      if (existing) existing.remove();
    }
    resetStorageBackend();
  });

  test.skipIf(!hasDom)('fixed favicon overrides a saved preference without changing it', async () => {
    stored.set('plannotator-favicon', 'glass');
    configStore.loadFromBackend();
    await mount(true, 'squid');
    expect(getFaviconLink()?.href).toBe(faviconDataUrl('squid'));
    expect(getFaviconLink()?.type).toBe('image/svg+xml');
    expect(getFaviconLink()?.getAttribute('sizes')).toBe('any');
    expect(stored.get('plannotator-favicon')).toBe('glass');
    configStore.set('faviconStyle', 'squid');
  });

  test.skipIf(!hasDom)('nothing stored upgrades the existing ICO link to the Asis SVG', async () => {
    configStore.loadFromBackend();
    const fallback = document.createElement('link');
    fallback.rel = 'icon';
    fallback.href = '/favicon.ico';
    document.head.append(fallback);

    await mount();

    expect(getFaviconLink()).toBe(fallback);
    expect(fallback.href).toBe(faviconDataUrl('squid'));
    expect(fallback.type).toBe('image/svg+xml');
    expect(fallback.getAttribute('sizes')).toBe('any');
    expect(document.head.querySelectorAll('link[rel="icon"]')).toHaveLength(1);
  });

  test.skipIf(!hasDom)('updates document link[rel="icon"] href, type, and sizes when faviconStyle changes', async () => {
    // 'totman', the id people stored when the Face icon was the default, still draws the Face icon.
    stored.set('plannotator-favicon', 'totman');
    configStore.loadFromBackend();

    await mount();

    const link = getFaviconLink();
    expect(link).not.toBeNull();
    expect(link?.href).toBe(FACE_FAVICON_PNG_DATA_URL);
    expect(link?.type).toBe('image/png');
    expect(link?.getAttribute('sizes')).toBe('64x64');

    await act(async () => {
      configStore.set('faviconStyle', 'yellow');
    });

    const updatedLink = getFaviconLink();
    expect(updatedLink?.href).toBe(YELLOW_FAVICON_ICO_DATA_URL);
    expect(updatedLink?.type).toBe('image/x-icon');
    expect(updatedLink?.getAttribute('sizes')).toBe('16x16 32x32 48x48');

    await act(async () => {
      configStore.set('faviconStyle', 'glass');
    });

    const glassLink = getFaviconLink();
    expect(glassLink?.href).toBe(FAVICON_ICO_DATA_URL);
    expect(glassLink?.type).toBe('image/x-icon');
    expect(glassLink?.getAttribute('sizes')).toBe('16x16 32x32 48x48');
  });

  test.skipIf(!hasDom)('classic, stored by anyone who chose P before it was removed, reads as unset: Asis', async () => {
    configStore.set('faviconStyle', 'squid');
    stored.set('plannotator-favicon', 'classic');
    configStore.loadFromBackend();

    await mount();

    const link = getFaviconLink();
    expect(link).not.toBeNull();
    expect(link?.href).toBe(faviconDataUrl('squid'));
    expect(link?.type).toBe('image/svg+xml');
  });
});

/**
 * The published package installs into host applications with their own
 * branding. Mounting the provider must not repaint a host's tab icon, so favicon
 * ownership is opt-in and these two cases are the contract: the default mount
 * leaves document.head exactly as it found it, the opt-in mount does not.
 */
describe('ThemeProvider favicon ownership is opt-in', () => {
  beforeEach(() => {
    stored.clear();
    setStorageBackend({
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => {
        stored.set(key, value);
      },
      removeItem: (key) => {
        stored.delete(key);
      },
    });
    if (hasDom) {
      for (const link of document.head.querySelectorAll('link[rel="icon"]')) link.remove();
    }
  });

  afterEach(async () => {
    if (hasDom) {
      await unmount();
      for (const link of document.head.querySelectorAll('link[rel="icon"]')) link.remove();
    }
    resetStorageBackend();
  });

  test.skipIf(!hasDom)('a default mount creates no favicon link', async () => {
    stored.set('plannotator-favicon', 'yellow');
    configStore.loadFromBackend();

    await mount(false);

    expect(getFaviconLink()).toBeNull();
  });

  test.skipIf(!hasDom)("a default mount leaves a host's own favicon link untouched", async () => {
    const hostLink = document.createElement('link');
    hostLink.rel = 'icon';
    hostLink.type = 'image/png';
    hostLink.href = 'https://host.example/brand.png';
    document.head.appendChild(hostLink);

    stored.set('plannotator-favicon', 'yellow');
    configStore.loadFromBackend();

    await mount(false);

    expect(getFaviconLink()?.href).toBe('https://host.example/brand.png');
    expect(getFaviconLink()?.type).toBe('image/png');

    // And a later preference change is still ignored while ownership is off.
    await act(async () => {
      configStore.set('faviconStyle', 'totman');
    });
    expect(getFaviconLink()?.href).toBe('https://host.example/brand.png');
  });

  test.skipIf(!hasDom)("an opt-in mount does take over the host's favicon link", async () => {
    const hostLink = document.createElement('link');
    hostLink.rel = 'icon';
    hostLink.type = 'image/png';
    hostLink.href = 'https://host.example/brand.png';
    document.head.appendChild(hostLink);

    stored.set('plannotator-favicon', 'yellow');
    configStore.loadFromBackend();

    await mount(true);

    expect(getFaviconLink()?.href).toBe(YELLOW_FAVICON_ICO_DATA_URL);
  });
});
