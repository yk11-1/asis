import React from 'react';

/** Plain, muted credit beside the guide controls. */
export function BrandLink() {
  return (
    <a
      href="https://github.com/yk11-1/asis"
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center rounded-md px-1.5 py-1.5 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground pointer-coarse:px-2.5 pointer-coarse:py-2.5"
      title="Guided Reviews are made with Asis"
      data-testid="guide-brand-link"
    >
      Made with Asis
    </a>
  );
}
