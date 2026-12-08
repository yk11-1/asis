import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BrandLink } from './BrandLink';

const read = (path: string) => Bun.file(new URL(path, import.meta.url)).text();

describe('public branding', () => {
  test('renders the guide credit anchor pointing to Asis with its test id', async () => {
    const html = renderToStaticMarkup(<BrandLink />);
    expect(html).toContain('data-testid="guide-brand-link"');
    expect(html).toContain('href="https://github.com/yk11-1/asis"');
    expect(html).toContain('title="Guided Reviews are made with Asis"');
    expect(html).toContain('>Made with Asis</a>');
    expect(html).not.toContain('plannotator.ai');

    const viewerEntry = await read('./main.tsx');
    expect(viewerEntry).toMatch(/import\s*\{\s*BrandLink\s*\}\s*from\s*['"]\.\/BrandLink['"]/);
    expect(viewerEntry).toMatch(/\{!offline\s*&&\s*<BrandLink\s*\/>\}/);
  });

  test('settings and landing do not link to former branding', async () => {
    for (const path of [
      '../../../packages/ui/components/Landing.tsx',
      '../../../packages/ui/components/AISettingsTab.tsx',
      '../../../packages/ui/components/settings/HooksTab.tsx',
    ]) {
      const source = await read(path);
      expect(source).not.toMatch(/https?:\/\/(?:[^"\s]*\.)?(?:plannotator\.ai|backnotprop)|https?:\/\/[^"\s]*\/backnotprop/);
    }
    const hooksTab = await read('../../../packages/ui/components/settings/HooksTab.tsx');
    expect(hooksTab).not.toContain('/plannotator-compound');
    expect(hooksTab).toContain('/asis-compound');
  });
});
