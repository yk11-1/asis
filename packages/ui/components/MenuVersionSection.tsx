import React from 'react';
import type { UpdateInfo } from '../hooks/useUpdateCheck';
import type { Origin } from '@plannotator/core/agents';

interface MenuVersionSectionProps {
  appVersion: string;
  updateInfo?: UpdateInfo | null;
  origin?: Origin | null;
  isWSL: boolean;
  closeMenu: () => void;
}

/**
 * The Options menu's version section for local `asis` builds.
 * Upstream release checks, GitHub links, and install commands are disabled.
 */
export const MenuVersionSection: React.FC<MenuVersionSectionProps> = ({
  appVersion,
}) => {
  return (
    <div className="px-3 py-2 space-y-1" data-menu-version="">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[10px] font-semibold tracking-wide text-muted-foreground">
          asis
        </span>
        <span className="text-[10px] font-mono text-muted-foreground/70">
          v{appVersion}
        </span>
      </div>
      <div className="text-[11px] text-muted-foreground">
        Local build · Updates disabled
      </div>
    </div>
  );
};
