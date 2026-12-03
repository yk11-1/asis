import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RepoWorkspace } from './repoWorkspaces';
import { AsisV2Icon, isPlanInConflict, planStatusDotClass, type AsisV2PlanSummary } from './types';

export interface AsisActivePlansCardProps {
  id: string;
  open: boolean;
  onOpenChange: (next: boolean) => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  workspaces: RepoWorkspace[];
  activePlanId: string | null;
  preferLast?: boolean;
  onSelectPlan: (planId: string) => void;
  onDeletePlan?: (planId: string) => void;
  onToggleSettle?: (planId: string, nextSettled: boolean) => void;
}

export function AsisDeletePlanButton({
  plan,
  onDeletePlan,
  tabIndex,
}: {
  plan: AsisV2PlanSummary;
  onDeletePlan: (planId: string) => void;
  tabIndex?: number;
}) {
  return (
    <button
      type="button"
      className="asis-v2-row-icon-btn asis-v2-delete-plan"
      data-asis-delete-plan={plan.id}
      aria-label={`Eliminar ${plan.title}`}
      title="Eliminar plan"
      tabIndex={tabIndex}
      onClick={(event) => {
        event.stopPropagation();
        onDeletePlan(plan.id);
      }}
    >
      <AsisV2Icon id="iconoir-trash" size={12} />
    </button>
  );
}

export function RepoWaitingPill({ count }: { count: number }) {
  return <span className={`asis-v2-pill${count > 0 ? ' is-wait' : ''}`}>{count} waiting</span>;
}

export function RepoWorkspaceLabel({ repo, id }: { repo: RepoWorkspace; id?: string }) {
  const hasDiscriminator = repo.displayLabel !== repo.projectName;
  return (
    <span id={id} className={hasDiscriminator ? 'asis-v2-workspace-disambiguated' : 'asis-v2-truncate'}>
      {repo.displayLabel}
    </span>
  );
}

export function AsisActivePlansCard({
  id,
  open,
  onOpenChange,
  triggerRef,
  workspaces,
  activePlanId,
  preferLast = false,
  onSelectPlan,
  onDeletePlan,
  onToggleSettle,
}: AsisActivePlansCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef(new Map<string, HTMLButtonElement>());
  const [repoKey, setRepoKey] = useState<string | null>();
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const defaultRepo = workspaces.length === 1 ? workspaces[0] : workspaces.find((repo) =>
    repo.activePlans.some((plan) => plan.id === activePlanId) ||
    repo.chronology.some((plan) => plan.id === activePlanId),
  );
  const repo = repoKey === undefined ? defaultRepo : workspaces.find((item) => item.key === repoKey);
  const canGoBack = Boolean(repo && workspaces.length > 1);
  const optionIds = repo
    ? [...repo.activePlans, ...repo.chronology].map((plan) => `plan:${plan.id}`)
    : workspaces.map((item) => item.key);

  useLayoutEffect(() => {
    const card = cardRef.current;
    const trigger = triggerRef.current;
    if (!open || !card || !trigger) return;

    const position = () => {
      const rect = trigger.getBoundingClientRect();
      const left = Math.min(rect.right + 10, Math.max(8, window.innerWidth - card.offsetWidth - 8));
      const top = Math.max(8, Math.min(rect.top, window.innerHeight - card.offsetHeight - 8));
      card.style.left = `${left}px`;
      card.style.top = `${top}px`;
    };
    position();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(position);
    observer?.observe(card);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open, repo, workspaces, triggerRef]);

  function focusOption(optionId: string | null) {
    const option = optionId === null ? null : optionRefs.current.get(optionId);
    (option ?? cardRef.current)?.focus();
    setFocusedId(optionId);
    setHoveredId(null);
  }

  useLayoutEffect(() => {
    if (!open) {
      setRepoKey(undefined);
      setFocusedId(null);
      setHoveredId(null);
      return;
    }
    if (repoKey === undefined || (repoKey !== null && !repo)) {
      setRepoKey(repo?.key ?? null);
    }
    if (focusedId !== null && optionRefs.current.get(focusedId) === document.activeElement) return;
    const selected = activePlanId === null ? null : `plan:${activePlanId}`;
    const preferred = [focusedId, selected].find((key) => key !== null && optionRefs.current.has(key));
    focusOption(preferred ?? optionIds.at(preferLast ? -1 : 0) ?? null);
  });

  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (cardRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      onOpenChange(false);
    };
    document.addEventListener('pointerdown', dismissOutside);
    return () => document.removeEventListener('pointerdown', dismissOutside);
  }, [open, onOpenChange, triggerRef]);

  function closeAndRestoreFocus() {
    triggerRef.current?.focus();
    onOpenChange(false);
  }

  function returnToRepos() {
    setFocusedId(repo?.key ?? null);
    setHoveredId(null);
    setRepoKey(null);
  }

  function handleKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
      }
      closeAndRestoreFocus();
      return;
    }
    if (canGoBack && (event.key === 'Backspace' || event.key === 'ArrowLeft')) {
      event.preventDefault();
      returnToRepos();
      return;
    }
    if (optionIds.length === 0) return;
    const index = optionIds.indexOf(focusedId ?? '');
    const last = optionIds.length - 1;
    let next: number;
    switch (event.key) {
      case 'ArrowDown': next = index < last ? index + 1 : 0; break;
      case 'ArrowUp': next = index > 0 ? index - 1 : last; break;
      case 'Home': next = 0; break;
      case 'End': next = last; break;
      default: return;
    }
    event.preventDefault();
    focusOption(optionIds[next]);
  }

  function rowProps(key: string) {
    return {
      className: `asis-v2-active-plans-row${key === (hoveredId ?? focusedId) ? ' hi' : ''}`,
      onPointerMove: () => setHoveredId(key),
    };
  }

  function optionProps(key: string, activate: () => void, remove?: () => void) {
    return {
      ref: (node: HTMLButtonElement | null) => {
        if (node) optionRefs.current.set(key, node);
        else optionRefs.current.delete(key);
      },
      className: 'asis-v2-active-plans-option',
      type: 'button' as const,
      tabIndex: -1,
      onFocus: () => setFocusedId(key),
      onClick: activate,
      onKeyDown: (event: React.KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activate();
        } else if (event.key === 'Delete' && remove) {
          event.preventDefault();
          if (!event.repeat) remove();
        }
      },
    };
  }

  function renderPlan(plan: AsisV2PlanSummary, step?: number) {
    const key = `plan:${plan.id}`;
    const selected = plan.id === activePlanId;
    const conflict = isPlanInConflict(plan);
    const isSettled = step !== undefined;
    const owner = plan.sessionOwnerLabel !== plan.projectName ? plan.sessionOwnerLabel : undefined;
    const remove = onDeletePlan && (() => {
      focusOption(key);
      onDeletePlan(plan.id);
    });
    return (
      <div key={plan.id} role="presentation" {...rowProps(key)}>
        <button
          {...optionProps(key, () => {
            closeAndRestoreFocus();
            onSelectPlan(plan.id);
          }, remove)}
          role="option"
          aria-selected={selected}
          aria-keyshortcuts={remove ? 'Delete' : undefined}
        >
          {step === undefined ? (
            <span className={`asis-v2-dot ${planStatusDotClass(plan)}`} aria-hidden="true" />
          ) : (
            <span className="asis-v2-mono">{step}.</span>
          )}
          <span className="asis-v2-active-plans-copy">
            <span className="asis-v2-truncate" data-asis-user-title="true">{plan.title}</span>
            {owner && <span className="asis-v2-truncate asis-v2-active-plans-meta">{owner}</span>}
          </span>
          <span className={`asis-v2-pill${conflict ? ' is-err' : ''}`}>{conflict ? '409' : `v${plan.version}`}</span>
          {selected && <AsisV2Icon id="iconoir-check" size={14} />}
        </button>
        {onToggleSettle && (
          <button
            type="button"
            className="asis-v2-row-icon-btn"
            data-asis-settle-plan={plan.id}
            aria-label={isSettled ? `Reactivar ${plan.title}` : `Archivar ${plan.title}`}
            title={isSettled ? 'Mover a activos' : 'Marcar como settled'}
            tabIndex={-1}
            onClick={(event) => {
              event.stopPropagation();
              onToggleSettle(plan.id, !isSettled);
            }}
          >
            <AsisV2Icon id="iconoir-archive" size={12} />
          </button>
        )}
        {remove && <AsisDeletePlanButton plan={plan} onDeletePlan={remove} tabIndex={-1} />}
      </div>
    );
  }

  // A closed card stays mounted for its transition. Only the open dialog owns keyboard shortcuts.
  return (
    <div
      id={id}
      role={open ? 'dialog' : undefined}
      aria-labelledby={`${id}-heading`}
      ref={cardRef}
      className="asis-v2-active-plans-card"
      data-asis-active-plans-card="true"
      data-state={open ? 'open' : 'closed'}
      aria-hidden={!open}
      inert={!open}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      onPointerLeave={() => setHoveredId(null)}
    >
      <div className="sec">
        {canGoBack && (
          <button type="button" className="asis-v2-workspace-back" aria-keyshortcuts="Backspace ArrowLeft" onClick={returnToRepos}>
            <AsisV2Icon id="iconoir-arrow-right" size={12} />
            Repos
          </button>
        )}
        <span className="asis-v2-workspace-name">
          {repo ? <RepoWorkspaceLabel repo={repo} id={`${id}-heading`} /> : <span id={`${id}-heading`}>Repos</span>}
        </span>
        {repo && <RepoWaitingPill count={repo.waitingCount} />}
      </div>
      <div className="rows" onPointerLeave={() => setHoveredId(null)}>
        {repo ? (
          <>
            <div id={`${id}-active`} className="asis-v2-workspace-label">Activos ahora</div>
            {repo.activeCount > 0 ? (
              <div className="asis-v2-workspace-list" role="listbox" aria-labelledby={`${id}-active`}>
                {repo.activePlans.map((plan) => renderPlan(plan))}
              </div>
            ) : <div className="asis-v2-empty-hint">Sin planes activos.</div>}
            <div id={`${id}-history`} className="asis-v2-workspace-label">Cronología del repo</div>
            {repo.chronologyCount > 0 ? (
              <div className="asis-v2-workspace-list" role="listbox" aria-labelledby={`${id}-history`}>
                {repo.chronology.map((plan, index) => renderPlan(plan, index + 1))}
              </div>
            ) : <div className="asis-v2-empty-hint">Sin planes archivados.</div>}
          </>
        ) : (
          workspaces.map((item) => (
            <div key={item.key} {...rowProps(item.key)}>
              <button {...optionProps(item.key, () => {
                setRepoKey(item.key);
                setFocusedId(null);
                setHoveredId(null);
              })}>
                <span className="asis-v2-active-plans-copy">
                  <RepoWorkspaceLabel repo={item} />
                  <span className="asis-v2-active-plans-meta">
                    {item.activeCount} activo{item.activeCount === 1 ? '' : 's'}
                    {' · '}{item.chronologyCount} paso{item.chronologyCount === 1 ? '' : 's'}
                  </span>
                </span>
                {item.hasConflict && <span className="asis-v2-pill is-err">409</span>}
                {item.waitingCount > 0 && <RepoWaitingPill count={item.waitingCount} />}
                <AsisV2Icon id="iconoir-nav-arrow-right" size={14} />
              </button>
            </div>
          ))
        )}
        {workspaces.length === 0 && <div className="asis-v2-empty-hint">Sin planes activos.</div>}
      </div>
    </div>
  );
}
