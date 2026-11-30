import React from 'react';
import { AsisIcon, type AsisIconId } from '../AsisIconSprite';

export type AsisV2IconId = AsisIconId;

export interface AsisV2IconProps {
  id: AsisV2IconId;
  size?: number;
  className?: string;
}

/**
 * Thin Iconoir wrapper for Bloque 2 UI chrome.
 * Renders exclusively via `<AsisIcon>` so zero Unicode emojis or symbol glyphs appear in chrome.
 */
export const AsisV2Icon: React.FC<AsisV2IconProps> = ({
  id,
  size = 14,
  className,
}) => {
  const sizeClass = `asis-v2-icon asis-v2-icon-${size}`;
  const mergedClassName = className ? `${sizeClass} ${className}` : sizeClass;
  return React.createElement(AsisIcon, {
    id,
    className: mergedClassName,
  });
};

export type AsisV2ViewId = 'plan' | 'tree' | 'skills' | 'git';

export interface AsisV2BranchItem {
  name: string;
  base?: string | null;
  agent?: string;
  status?: string;
  sha?: string;
  worktreePath?: string;
}

export interface AsisV2PlanSummary {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  version: number;
  viewingVersion?: number;
  status: 'waiting' | 'active' | 'approved' | 'settled';
  pinned?: boolean;
  hasConflict?: boolean;
  branches: AsisV2BranchItem[];
  agentLabel?: string;
  sessionOwnerLabel?: string;
  skillNames?: string[];
  updatedAt?: string;
}

export interface AsisV2ConflictState {
  expectedVersion: number;
  currentVersion: number;
  planTitle?: string;
}

export interface AsisV2GateNotification {
  id: string;
  planId: string;
  projectName: string;
  planTitle: string;
  version: number;
  createdAt?: string;
}

export interface AsisV2SettingsState {
  autoGroupWorktrees: boolean;
  blockBlind409: boolean;
  inAppGateNotifications: boolean;
  desktopPushNotifications: boolean;
  showSkillChipsInPlan: boolean;
  conventionalCommits: boolean;
  requireNeonReviewBeforePush: boolean;
}

export interface AsisV2ApprovalOption {
  id: string;
  label: string;
  description?: string;
  disabled?: boolean;
  onSelect: () => void;
}

export interface AsisV2SidebarLegacyItem {
  id: string;
  label: string;
  subtitle?: string;
  isSelected?: boolean;
  onSelect: () => void;
}

export const ASIS_V2_SETTINGS_STORAGE_KEY = 'asis-v2-settings';

export const DEFAULT_ASIS_V2_SETTINGS: AsisV2SettingsState = {
  autoGroupWorktrees: true,
  blockBlind409: true,
  inAppGateNotifications: true,
  desktopPushNotifications: false,
  showSkillChipsInPlan: true,
  conventionalCommits: true,
  requireNeonReviewBeforePush: true,
};

export function loadAsisV2Settings(): AsisV2SettingsState {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_ASIS_V2_SETTINGS };
  }
  try {
    const raw = window.localStorage.getItem(ASIS_V2_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ASIS_V2_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<Record<keyof AsisV2SettingsState, unknown>>;
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_ASIS_V2_SETTINGS };
    }
    return {
      autoGroupWorktrees:
        typeof parsed.autoGroupWorktrees === 'boolean'
          ? parsed.autoGroupWorktrees
          : DEFAULT_ASIS_V2_SETTINGS.autoGroupWorktrees,
      blockBlind409:
        typeof parsed.blockBlind409 === 'boolean'
          ? parsed.blockBlind409
          : DEFAULT_ASIS_V2_SETTINGS.blockBlind409,
      inAppGateNotifications:
        typeof parsed.inAppGateNotifications === 'boolean'
          ? parsed.inAppGateNotifications
          : DEFAULT_ASIS_V2_SETTINGS.inAppGateNotifications,
      desktopPushNotifications:
        typeof parsed.desktopPushNotifications === 'boolean'
          ? parsed.desktopPushNotifications
          : DEFAULT_ASIS_V2_SETTINGS.desktopPushNotifications,
      showSkillChipsInPlan:
        typeof parsed.showSkillChipsInPlan === 'boolean'
          ? parsed.showSkillChipsInPlan
          : DEFAULT_ASIS_V2_SETTINGS.showSkillChipsInPlan,
      conventionalCommits:
        typeof parsed.conventionalCommits === 'boolean'
          ? parsed.conventionalCommits
          : DEFAULT_ASIS_V2_SETTINGS.conventionalCommits,
      requireNeonReviewBeforePush:
        typeof parsed.requireNeonReviewBeforePush === 'boolean'
          ? parsed.requireNeonReviewBeforePush
          : DEFAULT_ASIS_V2_SETTINGS.requireNeonReviewBeforePush,
    };
  } catch {
    return { ...DEFAULT_ASIS_V2_SETTINGS };
  }
}

export function saveAsisV2Settings(settings: AsisV2SettingsState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ASIS_V2_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function isPlanInConflict(plan: Pick<AsisV2PlanSummary, 'hasConflict' | 'version' | 'viewingVersion'>): boolean {
  if (plan.hasConflict) return true;
  return plan.viewingVersion !== undefined && plan.viewingVersion !== plan.version;
}

export function planStatusDotClass(plan: AsisV2PlanSummary): string {
  if (isPlanInConflict(plan)) return 'is-err';
  if (plan.status === 'waiting') return 'is-wait';
  if (plan.status === 'approved') return 'is-ok';
  return 'is-info';
}

export function formatBranchPillLabel(branches: AsisV2BranchItem[]): {
  label: string;
  hasMultiple: boolean;
} {
  if (branches.length === 0) {
    return { label: 'main', hasMultiple: false };
  }
  if (branches.length === 1) {
    return { label: branches[0].name, hasMultiple: false };
  }
  const stackRoot = branches.find((branch) =>
    branches.every((other) => other === branch || other.base === branch.name),
  );
  if (stackRoot) {
    return {
      label: `${stackRoot.name} (+${branches.length - 1})`,
      hasMultiple: true,
    };
  }
  return {
    label: `${branches.length} branches`,
    hasMultiple: true,
  };
}
