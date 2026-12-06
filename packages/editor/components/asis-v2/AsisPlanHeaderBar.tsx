import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AsisV2Icon,
  formatBranchPillLabel,
  type AsisV2BranchItem,
} from './types';

export interface AsisBranchTreeProps {
  branches: AsisV2BranchItem[];
  showWorktreePath?: boolean;
}

export const AsisBranchTree: React.FC<AsisBranchTreeProps> = ({
  branches,
  showWorktreePath = true,
}) => {
  const roots = useMemo(() => {
    if (branches.length === 0) return [] as Array<{ name: string; branch?: AsisV2BranchItem }>;
    const byName = new Map(branches.map((b) => [b.name, b]));
    const rootNames: string[] = [];
    const seenRoots = new Set<string>();

    const addRoot = (name: string) => {
      if (!seenRoots.has(name)) {
        seenRoots.add(name);
        rootNames.push(name);
      }
    };

    const hasMain =
      byName.has('main') || branches.some((b) => b.base === 'main');
    if (hasMain) {
      addRoot('main');
    }

    for (const branch of branches) {
      if (!branch.base) {
        addRoot(branch.name);
      } else if (!byName.has(branch.base) && branch.base !== 'main') {
        addRoot(branch.base);
      }
    }

    if (rootNames.length === 0 && branches[0]) {
      addRoot(branches[0].name);
    }

    return rootNames.map((name) => ({ name, branch: byName.get(name) }));
  }, [branches]);

  if (branches.length === 0) {
    return (
      <p className="asis-v2-muted-note">
        Sin ramas registradas para este plan todavía.
      </p>
    );
  }

  const renderNode = (
    name: string,
    branch: AsisV2BranchItem | undefined,
    visited: Set<string>,
  ): React.ReactNode => {
    if (visited.has(name)) return null;
    const nextVisited = new Set(visited);
    nextVisited.add(name);

    const children = branches.filter(
      (candidate) => candidate.base === name && candidate.name !== name && !nextVisited.has(candidate.name),
    );

    const metaParts: string[] = [];
    if (branch?.agent) metaParts.push(branch.agent);
    if (branch?.status) metaParts.push(branch.status);

    return (
      <li key={name}>
        <div className="asis-v2-branch-node-line">
          <AsisV2Icon id="iconoir-git-branch" size={11} />
          <code className="asis-v2-mono">{name}</code>
          {branch?.base && (
            <span className="asis-v2-branch-base">
              <AsisV2Icon id="iconoir-arrow-right" size={10} />
              <code className="asis-v2-mono">{branch.base}</code>
            </span>
          )}
        </div>
        {(metaParts.length > 0 || branch?.sha) && (
          <small className="asis-v2-branch-meta">
            {metaParts.join(' · ')}
            {branch?.sha && (
              <>
                {metaParts.length > 0 ? ' · ' : ''}
                <code className="asis-v2-mono">{branch.sha}</code>
              </>
            )}
          </small>
        )}
        {showWorktreePath && branch?.worktreePath && (
          <small className="asis-v2-branch-meta asis-v2-mono asis-v2-truncate" title={branch.worktreePath}>
            {branch.worktreePath}
          </small>
        )}
        {children.length > 0 && (
          <ul>
            {children.map((child) => renderNode(child.name, child, nextVisited))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <ul className="asis-v2-branch-tree">
      {roots.map(({ name, branch }) => renderNode(name, branch, new Set()))}
    </ul>
  );
};

export interface AsisPlanHeaderBarProps {
  headerRef?: React.RefObject<HTMLDivElement | null>;
  title: string;
  projectName: string;
  planId?: string;
  onCopyPlanId?: () => void;
  version: number;
  viewingVersion?: number;
  status: 'waiting' | 'active' | 'approved' | 'settled';
  statusLabel?: string;
  hasConflict?: boolean;
  branches: AsisV2BranchItem[];
  capsuleSlot?: React.ReactNode;
  rightSlot?: React.ReactNode;
  canRename?: boolean;
  onRenameTitle?: (nextTitle: string) => void;
  onToggleSettle?: () => void;
  isSettled?: boolean;
  callbackReturnLink?: { href: string; label: string } | null;
  showBranchControl?: boolean;
  onOpenGitView?: () => void;
}

export const AsisPlanHeaderBar: React.FC<AsisPlanHeaderBarProps> = ({
  headerRef,
  title,
  projectName,
  planId,
  onCopyPlanId,
  version,
  viewingVersion,
  status,
  statusLabel,
  hasConflict = false,
  branches,
  capsuleSlot,
  rightSlot,
  canRename = false,
  onRenameTitle,
  onToggleSettle,
  isSettled = status === 'settled',
  callbackReturnLink,
  onOpenGitView,
  showBranchControl = true,
}) => {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{ planId: string | undefined } | null>(null);
  const isRenaming = canRename && renameTarget !== null && renameTarget.planId === planId;
  const [renameDraft, setRenameDraft] = useState(title);

  const popoverId = useId();
  const branchButtonRef = useRef<HTMLButtonElement>(null);
  const branchPopoverRef = useRef<HTMLDivElement>(null);
  const titleButtonRef = useRef<HTMLButtonElement>(null);
  const restoreTitleFocus = useRef(false);
  const renameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setRenameTarget(null);
  }, [planId]);

  useEffect(() => {
    if (isRenaming) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    } else if (restoreTitleFocus.current) {
      restoreTitleFocus.current = false;
      titleButtonRef.current?.focus();
    }
  }, [isRenaming]);

  // Cancel inline rename on pointerdown outside the input (keeps rename open on OS overlays like Super+. emoji picker)
  useEffect(() => {
    if (!isRenaming) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && renameInputRef.current?.contains(target)) return;
      setRenameTarget(null);
      setRenameDraft(title);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [isRenaming, title]);

  // Close branch popover on outside click or Escape (with focus restore)
  useEffect(() => {
    if (!popoverOpen) return;

    const handleDocumentClick = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (branchButtonRef.current?.contains(target)) return;
      if (branchPopoverRef.current?.contains(target)) return;
      setPopoverOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setPopoverOpen(false);
      branchButtonRef.current?.focus();
    };

    document.addEventListener('click', handleDocumentClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('click', handleDocumentClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [popoverOpen]);

  const effectiveViewingVersion = viewingVersion ?? version;
  const isConflict = hasConflict || effectiveViewingVersion !== version;
  const { label: branchLabel, hasMultiple } = useMemo(
    () => formatBranchPillLabel(branches),
    [branches],
  );

  const startRename = () => {
    if (!canRename || !onRenameTitle) return;
    setRenameDraft(title);
    setRenameTarget({ planId });
  };

  const commitRename = () => {
    const trimmed = renameDraft.trim();
    setRenameTarget(null);
    if (!trimmed || trimmed === title) {
      setRenameDraft(title);
      return;
    }
    onRenameTitle?.(trimmed);
  };

  const cancelRename = () => {
    setRenameTarget(null);
    setRenameDraft(title);
  };

  const handleRenameBlur = (event: React.FocusEvent<HTMLInputElement>) => {
    // Only cancel on blur when focus explicitly moves to another in-page element (e.g. Tab).
    // Window-level blurs (Super+. emoji picker, IME popups, window switch) have relatedTarget === null
    // and must keep the input open; outside clicks are handled by the document pointerdown listener.
    if (!event.relatedTarget) {
      return;
    }
    cancelRename();
  };

  const branchPillTitle = isConflict
    ? `v${version} disponible`
    : (statusLabel ?? status);

  return (
    <div
      ref={headerRef}
      className="asis-v2-plan-header"
      data-asis-v2-header="true"
    >
      {/* Zone 1 (Left): Single-line Plan Identity */}
      <div className="asis-v2-plan-identity">
        {isRenaming ? (
          <input
            ref={renameInputRef}
            type="text"
            className="asis-v2-title-input"
            value={renameDraft}
            aria-label="Editar título del plan"
            onChange={(event) => setRenameDraft(event.target.value)}
            onBlur={handleRenameBlur}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                restoreTitleFocus.current = true;
                commitRename();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                restoreTitleFocus.current = true;
                cancelRename();
              }
            }}
          />
        ) : (
          <div className="asis-v2-title-row">
            <h2 className="asis-v2-doc-title" title={projectName ? `${title} · ${projectName}` : title}>
              {canRename && onRenameTitle ? (
                <button ref={titleButtonRef} type="button" className="asis-v2-title-button" data-asis-user-title="true" onClick={startRename}>
                  {title}
                </button>
              ) : <span data-asis-user-title="true">{title}</span>}
            </h2>
            {planId && onCopyPlanId && <button type="button" className="asis-v2-inline-edit-btn" title={`Copiar ${planId}`} aria-label="Copiar ID del plan" onClick={onCopyPlanId}><AsisV2Icon id="iconoir-copy" size={12} /></button>}
            {onToggleSettle && (
              <button
                type="button"
                className={`asis-v2-settle-chip${isSettled ? ' is-settled' : ''}`}
                aria-pressed={isSettled}
                onClick={onToggleSettle}
              >
                <AsisV2Icon id="iconoir-archive" size={11} />
                <span>{isSettled ? 'Settled' : 'Archivar'}</span>
              </button>
            )}
            {callbackReturnLink && (
              <a
                href={callbackReturnLink.href}
                className="asis-v2-return-link"
                data-completion-link="true"
              >
                {callbackReturnLink.label}
              </a>
            )}
          </div>
        )}
      </div>

      {/* Zone 2 (Center-Top): Decision Capsule Slot */}
      {capsuleSlot}

      {/* Zone 3 (Right): Single-line Branch Pill + Optional Notes Slot */}
      {(showBranchControl || rightSlot) && <div className="asis-v2-header-right">
        {rightSlot}
        {showBranchControl && <div className="asis-v2-branch-slot">
        <button
          ref={branchButtonRef}
          type="button"
          className={`asis-v2-btn asis-v2-mono asis-v2-branch-pill${isConflict ? ' is-conflict' : ''}`}
          aria-expanded={popoverOpen}
          aria-controls={popoverId}
          title={branchPillTitle}
          data-asis-branch-pill="true"
          data-asis-branch-conflict={isConflict ? 'true' : undefined}
          onClick={() => setPopoverOpen((prev) => !prev)}
        >
          <AsisV2Icon id="iconoir-git-branch" size={12} />
          <span className="asis-v2-branch-pill-text">
            {`${branchLabel} · v${effectiveViewingVersion}`}
          </span>
          {hasMultiple && <AsisV2Icon id="iconoir-nav-arrow-down" size={11} />}
        </button>

        {popoverOpen && (
          <div
            ref={branchPopoverRef}
            id={popoverId}
            className="asis-v2-branch-popover"
            role="region"
            aria-label="Ramas del plan"
            data-asis-branch-popover="true"
          >
            <strong className="asis-v2-branch-popover-title" data-asis-user-title="true">
              {title}
            </strong>
            <AsisBranchTree branches={branches} showWorktreePath />
            <button
              type="button"
              className="asis-v2-btn asis-v2-branch-open-git"
              data-asis-open-git-from-popover="true"
              onClick={() => {
                setPopoverOpen(false);
                onOpenGitView?.();
                branchButtonRef.current?.focus();
              }}
            >
              <span>Abrir Git · Push &amp; Merge</span>
              <AsisV2Icon id="iconoir-arrow-right" size={12} />
            </button>
          </div>
        )}
      </div>}
      </div>}
    </div>
  );
};
