import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AsisV2Icon, isPlanInConflict, planStatusDotClass, type AsisV2PlanSummary } from './types';

export interface AsisActivePlansCardProps {
  id: string;
  open: boolean;
  onOpenChange: (next: boolean) => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  activePlans: AsisV2PlanSummary[];
  activePlanId: string | null;
  waitingCount: number;
  preferLast?: boolean;
  onSelectPlan: (planId: string) => void;
  onDeletePlan?: (planId: string) => void;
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

export function AsisActivePlansCard({
  id,
  open,
  onOpenChange,
  triggerRef,
  activePlans,
  activePlanId,
  waitingCount,
  preferLast = false,
  onSelectPlan,
  onDeletePlan,
}: AsisActivePlansCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef(new Map<string, HTMLButtonElement>());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);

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
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [open, activePlans.length, triggerRef]);

  function focusOption(planId: string | null) {
    const option = planId === null ? null : optionRefs.current.get(planId);
    (option ?? cardRef.current)?.focus();
    setFocusedId(planId);
    setHoveredId(null);
  }

  useLayoutEffect(() => {
    if (!open) {
      if (focusedId !== null) setFocusedId(null);
      if (hoveredId !== null) setHoveredId(null);
      return;
    }
    if (focusedId !== null && optionRefs.current.has(focusedId)) return;
    const selected = activePlanId !== null && optionRefs.current.has(activePlanId) ? activePlanId : null;
    focusOption(selected ?? activePlans.at(preferLast ? -1 : 0)?.id ?? null);
  }, [open, activePlans, activePlanId, focusedId, hoveredId, preferLast]);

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

  function selectPlan(planId: string) {
    closeAndRestoreFocus();
    onSelectPlan(planId);
  }

  function deletePlan(planId: string) {
    focusOption(planId);
    onDeletePlan?.(planId);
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
    if (activePlans.length === 0) return;
    const index = activePlans.findIndex((plan) => plan.id === focusedId);
    const last = activePlans.length - 1;
    let next: number;
    switch (event.key) {
      case 'ArrowDown': next = index >= 0 && index < last ? index + 1 : 0; break;
      case 'ArrowUp': next = index > 0 ? index - 1 : last; break;
      case 'Home': next = 0; break;
      case 'End': next = last; break;
      default: return;
    }
    event.preventDefault();
    focusOption(activePlans[next].id);
  }

  const highlightedId = hoveredId ?? focusedId;

  return (
    <div
      ref={cardRef}
      className="asis-v2-active-plans-card"
      data-asis-active-plans-card="true"
      data-state={open ? 'open' : 'closed'}
      aria-hidden={!open}
      inert={!open}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <div className="sec">
        <span id={`${id}-heading`}>Planes activos</span>
        <span className={`asis-v2-pill${waitingCount > 0 ? ' is-wait' : ''}`}>
          {waitingCount} waiting
        </span>
      </div>
      <div
        id={id}
        className="rows"
        role="listbox"
        aria-labelledby={`${id}-heading`}
        onPointerLeave={() => setHoveredId(null)}
      >
        {activePlans.map((plan) => {
          const selected = plan.id === activePlanId;
          const conflict = isPlanInConflict(plan);
          const owner = plan.sessionOwnerLabel !== plan.projectName ? plan.sessionOwnerLabel : undefined;
          return (
            <div
              key={plan.id}
              role="presentation"
              className={`asis-v2-active-plans-row${plan.id === highlightedId ? ' hi' : ''}`}
              onPointerMove={() => {
                if (hoveredId !== plan.id) setHoveredId(plan.id);
              }}
            >
              <button
                ref={(node) => {
                  if (node) optionRefs.current.set(plan.id, node);
                  else optionRefs.current.delete(plan.id);
                }}
                className="asis-v2-active-plans-option"
                type="button"
                role="option"
                aria-selected={selected}
                aria-keyshortcuts={onDeletePlan ? 'Delete' : undefined}
                tabIndex={-1}
                onFocus={() => setFocusedId(plan.id)}
                onClick={() => selectPlan(plan.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    selectPlan(plan.id);
                  } else if (event.key === 'Delete' && onDeletePlan) {
                    event.preventDefault();
                    if (!event.repeat) deletePlan(plan.id);
                  }
                }}
              >
                <span className={`asis-v2-dot ${planStatusDotClass(plan)}`} aria-hidden="true" />
                <span className="asis-v2-active-plans-copy">
                  <span className="asis-v2-truncate" data-asis-user-title="true">{plan.title}</span>
                  <span className="asis-v2-truncate asis-v2-active-plans-meta">
                    {plan.projectName}{owner && ` · ${owner}`}
                  </span>
                </span>
                <span className={`asis-v2-pill${conflict ? ' is-err' : ''}`}>
                  {conflict ? '409' : `v${plan.version}`}
                </span>
                {selected && <AsisV2Icon id="iconoir-check" size={14} />}
              </button>
              {onDeletePlan && <AsisDeletePlanButton plan={plan} onDeletePlan={deletePlan} tabIndex={-1} />}
            </div>
          );
        })}
      </div>
      {activePlans.length === 0 && <div className="asis-v2-empty-hint">Sin planes activos.</div>}
    </div>
  );
}
