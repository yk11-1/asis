/**
 * The Options menu's version section: the host's command (remembered flags
 * included) for every host, and Update now only where the install script
 * manages the binary (never on Pi, whose command is `pi update --extensions`).
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { UpdateInfo } from '../hooks/useUpdateCheck';
import { MenuVersionSection } from './MenuVersionSection';

const hasDom = typeof document !== 'undefined';
let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

const info = (over: Partial<UpdateInfo>): UpdateInfo => ({
  currentVersion: '0.28.10',
  latestVersion: '0.28.12',
  updateAvailable: true,
  dismissed: false,
  releaseUrl: 'https://github.com/backnotprop/plannotator/releases/tag/v0.28.12',
  action: 'script',
  command: 'curl -fsSL https://plannotator.ai/install.sh | bash -s -- --skip-gemini',
  dismiss: () => {},
  ...over,
});

function render(updateInfo: UpdateInfo | null) {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<MenuVersionSection appVersion="0.28.10" updateInfo={updateInfo} isWSL={false} closeMenu={() => {}} />);
  });
  return host;
}

const buttonNamed = (el: HTMLElement, name: string) => [...el.querySelectorAll('button')].find((b) => b.textContent === name);

test.skipIf(!hasDom)('renders local asis build badge with updates disabled regardless of updateInfo', () => {
  const el = render(info({}));
  expect(el.textContent).toContain('asis');
  expect(el.textContent).toContain('v0.28.10');
  expect(el.textContent).toContain('Local build · Updates disabled');
  expect(el.textContent).not.toContain('0.28.12 is available');
  expect(el.textContent).not.toContain('plannotator.ai/install');
  expect(el.querySelector('a')).toBeNull();
  expect(el.querySelector('code')).toBeNull();
  expect(buttonNamed(el, 'Update now')).toBeUndefined();
});

test.skipIf(!hasDom)('renders clean local status when origin is Pi or updateInfo is null', () => {
  for (const state of [null, info({ action: 'pi', command: 'pi update --extensions' })]) {
    act(() => root?.unmount());
    host?.remove();
    const el = render(state);
    expect(el.textContent).toContain('asis');
    expect(el.textContent).toContain('v0.28.10');
    expect(el.textContent).toContain('Local build · Updates disabled');
    expect(el.querySelector('code')).toBeNull();
    expect(el.querySelector('a')).toBeNull();
    expect(buttonNamed(el, 'Update now')).toBeUndefined();
  }
});
