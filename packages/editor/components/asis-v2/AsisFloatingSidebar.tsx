import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AsisActivePlansCard, AsisDeletePlanButton, RepoWaitingPill, RepoWorkspaceLabel } from './AsisActivePlansCard';
import { groupRepoWorkspaces, type RepoWorkspace } from './repoWorkspaces';
import {
  AsisV2Icon,
  isPlanInConflict,
  planStatusDotClass,
  type AsisV2IconId,
  type AsisV2PlanSummary,
  type AsisV2SidebarLegacyItem,
  type AsisV2ViewId,
} from './types';

type RailHoverTargetId = AsisV2ViewId | 'plans' | 'settings';

export interface AsisFloatingSidebarProps {
  activeView: AsisV2ViewId;
  onSelectView: (view: AsisV2ViewId) => void;
  plans: AsisV2PlanSummary[];
  activePlanId: string | null;
  onSelectPlan: (planId: string) => void;
  onOpenSettings: () => void;
  activeSkillCount?: number;
  branchCount?: number;
  isUnifiedMode?: boolean;
  isConnectedSse?: boolean;
  portLabel?: string;
  collapsed?: boolean;
  initialCollapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  minimizedOnly?: boolean;
  activePlanTitle?: string | null;
  activePlanVersion?: number | null;
  activeSkillNames?: readonly string[];
  branchNames?: readonly string[];
  treeNodeCount?: number;
  activePlansIcon?: AsisV2IconId;
  onDeletePlan?: (planId: string) => void;
  onTogglePin?: (planId: string, nextPinned: boolean) => void;
  onToggleSettle?: (planId: string, nextSettled: boolean) => void;
  onOpenLegacyOptions?: () => void;
  legacyItems?: AsisV2SidebarLegacyItem[];
  legacySectionLabel?: string;
  disableShortcuts?: boolean;
}

const VIEW_NAV_ITEMS: ReadonlyArray<{
  id: AsisV2ViewId;
  label: string;
  icon: AsisV2IconId;
}> = [
  { id: 'plan', label: 'Plan', icon: 'iconoir-page' },
  { id: 'tree', label: 'Árbol de Contexto', icon: 'iconoir-pine-tree' },
  { id: 'skills', label: 'Skills del Plan', icon: 'iconoir-spark' },
  { id: 'git', label: 'Git · Push & Merge', icon: 'iconoir-git-merge' },
];

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as HTMLElement;
  const tag = typeof el.tagName === 'string' ? el.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
  if (el.isContentEditable) return true;
  if (typeof el.getAttribute === 'function' && el.getAttribute('contenteditable') === 'true') {
    return true;
  }
  return false;
}

function matchesSearch(plan: AsisV2PlanSummary, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  if (plan.title.toLowerCase().includes(q)) return true;
  if (plan.projectName.toLowerCase().includes(q)) return true;
  if (plan.skillNames?.some((name) => name.toLowerCase().includes(q))) return true;
  if (plan.branches.some((branch) => branch.name.toLowerCase().includes(q))) return true;
  return false;
}

export const AsisFloatingSidebar: React.FC<AsisFloatingSidebarProps> = ({
  activeView,
  onSelectView,
  plans,
  activePlanId,
  onSelectPlan,
  onOpenSettings,
  activeSkillCount = 0,
  branchCount = 0,
  isUnifiedMode = false,
  isConnectedSse = false,
  portLabel,
  collapsed: controlledCollapsed,
  initialCollapsed = false,
  onCollapsedChange,
  minimizedOnly = false,
  activePlanTitle,
  activePlanVersion,
  activeSkillNames,
  branchNames,
  treeNodeCount = 0,
  activePlansIcon = 'iconoir-menu',
  onDeletePlan,
  onTogglePin,
  onToggleSettle,
  onOpenLegacyOptions,
  legacyItems,
  legacySectionLabel = 'Sesión local',
  disableShortcuts = false,
}) => {
  const [internalCollapsed, setInternalCollapsed] = useState(initialCollapsed);
  const [searchQuery, setSearchQuery] = useState('');
  const [settledOpen, setSettledOpen] = useState(false);
  const [plansCardOpen, setPlansCardOpen] = useState(false);
  const [preferLastPlan, setPreferLastPlan] = useState(false);
  const [hoveredRailId, setHoveredRailId] = useState<RailHoverTargetId | null>(null);
  const plansTriggerRef = useRef<HTMLButtonElement>(null);
  const hoverCardRef = useRef<HTMLDivElement>(null);
  const railButtonAnchorsRef = useRef<Partial<Record<RailHoverTargetId, HTMLButtonElement | null>>>({});
  const plansCardId = useId();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const pendingSearchFocusRef = useRef(false);

  const isCollapsed = minimizedOnly ? true : (controlledCollapsed ?? internalCollapsed);

  useEffect(() => {
    if (!isCollapsed) setPlansCardOpen(false);
  }, [isCollapsed]);

  useEffect(() => {
    if (!isCollapsed || plansCardOpen) setHoveredRailId(null);
  }, [isCollapsed, plansCardOpen]);

  useEffect(() => {
    if (!hoveredRailId) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setHoveredRailId(null);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [hoveredRailId]);

  const setCollapsed = useCallback(
    (next: boolean) => {
      if (minimizedOnly) return;
      if (controlledCollapsed === undefined) {
        setInternalCollapsed(next);
      }
      onCollapsedChange?.(next);
    },
    [controlledCollapsed, minimizedOnly, onCollapsedChange],
  );

  // Focus search input once expanded via '/' shortcut
  useEffect(() => {
    if (!isCollapsed && pendingSearchFocusRef.current) {
      pendingSearchFocusRef.current = false;
      searchInputRef.current?.focus();
    }
  }, [isCollapsed]);

  // Global '/' shortcut to focus sidebar search (or open Active Plans in minimized-only rail)
  useEffect(() => {
    if (disableShortcuts) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      if (minimizedOnly) {
        setPreferLastPlan(false);
        setHoveredRailId(null);
        setPlansCardOpen(true);
      } else if (isCollapsed) {
        pendingSearchFocusRef.current = true;
        setCollapsed(false);
      } else {
        searchInputRef.current?.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [disableShortcuts, isCollapsed, minimizedOnly, setCollapsed]);

  const trimmedQuery = searchQuery.trim();

  const workspaces = useMemo(() => groupRepoWorkspaces(plans), [plans]);
  const waitingCount = workspaces.reduce((count, repo) => count + repo.waitingCount, 0);
  const totalActivePlans = workspaces.reduce((count, repo) => count + repo.activeCount, 0);
  const hasPlanConflict = workspaces.some((repo) => repo.hasConflict);

  const hoverCardContent = useMemo(() => {
    if (!isCollapsed || plansCardOpen || !hoveredRailId) return null;
    switch (hoveredRailId) {
      case 'plan': {
        const trimmedTitle = activePlanTitle?.trim();
        return {
          title: 'Plan',
          pill: activePlanVersion != null ? `v${activePlanVersion}` : undefined,
          waiting: 0,
          detail: trimmedTitle || 'Documento del plan activo',
          detailIsUserTitle: Boolean(trimmedTitle),
        };
      }
      case 'tree':
        return {
          title: 'Árbol de Contexto',
          pill: treeNodeCount > 0 ? `${treeNodeCount} ${treeNodeCount === 1 ? 'nodo' : 'nodos'}` : undefined,
          waiting: 0,
          detail: 'Mapa de secciones y dependencias',
          detailIsUserTitle: false,
        };
      case 'skills': {
        const names = (activeSkillNames ?? []).filter(Boolean);
        const detail =
          names.length > 0
            ? `${names.slice(0, 3).join(' · ')}${names.length > 3 ? ` +${names.length - 3}` : ''}`
            : 'Sin skills referenciadas';
        return {
          title: 'Skills del Plan',
          pill: `${activeSkillCount} activas`,
          waiting: 0,
          detail,
          detailIsUserTitle: false,
        };
      }
      case 'git': {
        const names = (branchNames ?? []).filter(Boolean);
        const detail =
          names.length > 0
            ? `${names.slice(0, 2).join(' · ')}${names.length > 2 ? ` +${names.length - 2}` : ''}`
            : 'Sin ramas vinculadas';
        return {
          title: 'Git · Push & Merge',
          pill: `${branchCount} ${branchCount === 1 ? 'rama' : 'ramas'}`,
          waiting: 0,
          detail,
          detailIsUserTitle: false,
        };
      }
      case 'plans': {
        const activeRepo =
          workspaces.find(
            (repo) =>
              repo.activePlans.some((p) => p.id === activePlanId) ||
              repo.chronology.some((p) => p.id === activePlanId),
          ) ?? (workspaces.length === 1 ? workspaces[0] : undefined);
        const detail = activeRepo
          ? activeRepo.displayLabel
          : workspaces.length > 0
            ? `${workspaces.length} ${workspaces.length === 1 ? 'repo' : 'repos'}`
            : 'Sin planes activos';
        return {
          title: 'Planes activos',
          pill: `${totalActivePlans} ${totalActivePlans === 1 ? 'activo' : 'activos'}`,
          waiting: waitingCount,
          detail,
          detailIsUserTitle: false,
        };
      }
      case 'settings':
        return {
          title: 'Configuración',
          pill: isUnifiedMode ? (isConnectedSse ? 'SSE' : 'Reconectando') : 'Local',
          waiting: 0,
          detail: 'Tema Papel Puro y preferencias',
          detailIsUserTitle: false,
        };
    }
  }, [
    activePlanId,
    activePlanTitle,
    activePlanVersion,
    activeSkillCount,
    activeSkillNames,
    branchCount,
    branchNames,
    hoveredRailId,
    isCollapsed,
    isConnectedSse,
    isUnifiedMode,
    plansCardOpen,
    totalActivePlans,
    treeNodeCount,
    waitingCount,
    workspaces,
  ]);

  useLayoutEffect(() => {
    const card = hoverCardRef.current;
    const anchor = hoveredRailId ? railButtonAnchorsRef.current[hoveredRailId] : null;
    if (!hoverCardContent || !card || !anchor) return;
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const cardWidth = card.offsetWidth || 220;
      const cardHeight = card.offsetHeight || 52;
      const left = Math.min(rect.right + 10, Math.max(8, window.innerWidth - cardWidth - 8));
      const centeredTop = rect.top + rect.height / 2 - cardHeight / 2;
      const top = Math.max(8, Math.min(centeredTop, window.innerHeight - cardHeight - 8));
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
  }, [hoverCardContent, hoveredRailId]);

  const railHoverProps = (id: RailHoverTargetId) => ({
    onPointerEnter: () => {
      if (isCollapsed && !plansCardOpen) setHoveredRailId(id);
    },
    onPointerLeave: () => {
      setHoveredRailId((prev) => (prev === id ? null : prev));
    },
    onFocus: () => {
      if (isCollapsed && !plansCardOpen) setHoveredRailId(id);
    },
    onBlur: () => {
      setHoveredRailId((prev) => (prev === id ? null : prev));
    },
  });

  const filteredWorkspaces = useMemo(() => {
    if (!trimmedQuery) return workspaces;
    return workspaces.map((repo) => {
      const activePlans = repo.activePlans.filter((plan) => matchesSearch(plan, trimmedQuery));
      const chronology = repo.chronology.filter((plan) => matchesSearch(plan, trimmedQuery));
      return { ...repo, activePlans, chronology, activeCount: activePlans.length, chronologyCount: chronology.length };
    });
  }, [workspaces, trimmedQuery]);
  const hasActivePlans = filteredWorkspaces.some((repo) => repo.activeCount > 0);
  const settledCount = filteredWorkspaces.reduce((count, repo) => count + repo.chronologyCount, 0);
  const isSettledExpanded = settledOpen || (trimmedQuery.length > 0 && settledCount > 0);

  const renderPlanRow = (plan: AsisV2PlanSummary, isSettledRow: boolean) => {
    const isActive = plan.id === activePlanId;
    const conflict = isPlanInConflict(plan);

    return (
      <div
        key={plan.id}
        className={`asis-v2-plan-row-wrap${isActive ? ' is-active' : ''}`}
        data-asis-plan-row={plan.id}
      >
        <button
          type="button"
          className={`asis-v2-plan-row${isActive ? ' is-active' : ''}`}
          aria-current={isActive ? 'page' : undefined}
          onClick={() => onSelectPlan(plan.id)}
        >
          <span className="asis-v2-plan-row-title">
            <span className={`asis-v2-dot ${planStatusDotClass(plan)}`} aria-hidden="true" />
            <span className="asis-v2-truncate" data-asis-user-title="true">
              {plan.title}
            </span>
            {conflict ? (
              <span className="asis-v2-pill is-err">409</span>
            ) : (
              <span className="asis-v2-mono">v{plan.version}</span>
            )}
          </span>
        </button>

        {(onTogglePin || onToggleSettle || onDeletePlan) && (
          <div className="asis-v2-plan-row-actions">
            {onTogglePin && !isSettledRow && (
              <button
                type="button"
                className={`asis-v2-row-icon-btn${plan.pinned ? ' is-pinned' : ''}`}
                aria-pressed={Boolean(plan.pinned)}
                aria-label={plan.pinned ? `Desfijar ${plan.title}` : `Fijar ${plan.title}`}
                title={plan.pinned ? 'Desfijar plan' : 'Fijar plan'}
                onClick={(event) => {
                  event.stopPropagation();
                  onTogglePin(plan.id, !plan.pinned);
                }}
              >
                <AsisV2Icon id="iconoir-pin" size={12} />
              </button>
            )}
            {onToggleSettle && (
              <button
                type="button"
                className="asis-v2-row-icon-btn"
                aria-label={isSettledRow ? `Reactivar ${plan.title}` : `Archivar ${plan.title}`}
                title={isSettledRow ? 'Mover a activos' : 'Marcar como settled'}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleSettle(plan.id, !isSettledRow);
                }}
              >
                <AsisV2Icon id="iconoir-archive" size={12} />
              </button>
            )}
            {onDeletePlan && <AsisDeletePlanButton plan={plan} onDeletePlan={onDeletePlan} />}
          </div>
        )}
      </div>
    );
  };

  const renderRepoPlans = (repo: RepoWorkspace, settled: boolean) => {
    const rows = settled ? repo.chronology : repo.activePlans;
    const count = settled ? repo.chronologyCount : repo.activeCount;
    if (count === 0) return null;
    return (
      <section key={repo.key} className="asis-v2-nav-list" aria-label={repo.displayLabel}>
        <div className="asis-v2-workspace-label asis-v2-sidebar-repo-label">
          <RepoWorkspaceLabel repo={repo} />
          <span className="asis-v2-pill">{count}</span>
          {!settled && repo.waitingCount > 0 && <RepoWaitingPill count={repo.waitingCount} />}
        </div>
        {rows.map((plan) => renderPlanRow(plan, settled))}
      </section>
    );
  };

  const sidebar = (
    <aside
      className={`asis-v2-sidebar${isCollapsed ? ' is-collapsed' : ''}`}
      aria-label="Navegación principal de Asis"
      data-asis-v2-sidebar="true"
      data-collapsed={String(isCollapsed)}
    >
      {/* Top Brand & Collapse Toggle */}
      {!minimizedOnly && (
        <div className="asis-v2-sb-top">
          <span className="asis-v2-brand asis-v2-hide-collapsed">
            <AsisV2Icon id="iconoir-spark" size={15} />
            <span>Asis</span>
          </span>
          <button
            type="button"
            className="asis-v2-icon-btn"
            aria-label={isCollapsed ? 'Expandir barra lateral' : 'Colapsar barra lateral'}
            aria-expanded={!isCollapsed}
            title={isCollapsed ? 'Expandir barra lateral' : 'Colapsar barra lateral'}
            data-asis-sidebar-toggle="true"
            onClick={() => setCollapsed(!isCollapsed)}
          >
            <AsisV2Icon
              id={isCollapsed ? 'iconoir-sidebar-expand' : 'iconoir-sidebar-collapse'}
              size={15}
            />
          </button>
        </div>
      )}

      {/* Live Search */}
      <div className="asis-v2-search-wrap asis-v2-hide-collapsed">
        <span className="asis-v2-search-icon" aria-hidden="true">
          <AsisV2Icon id="iconoir-search" size={13} />
        </span>
        <input
          ref={searchInputRef}
          type="search"
          className="asis-v2-search-input"
          value={searchQuery}
          placeholder="Buscar planes o skills..."
          aria-label="Buscar planes o skills"
          onChange={(event) => setSearchQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && searchQuery) {
              event.stopPropagation();
              setSearchQuery('');
            }
          }}
        />
        {searchQuery ? (
          <button
            type="button"
            className="asis-v2-search-clear"
            aria-label="Limpiar búsqueda"
            onClick={() => {
              setSearchQuery('');
              searchInputRef.current?.focus();
            }}
          >
            <AsisV2Icon id="iconoir-xmark" size={11} />
          </button>
        ) : (
          <kbd className="asis-v2-kbd" aria-hidden="true">
            /
          </kbd>
        )}
      </div>

      {/* 4 Native Views */}
      <div className="asis-v2-sb-label asis-v2-hide-collapsed">
        <span>Vistas</span>
        {portLabel && <span className="asis-v2-mono">{portLabel}</span>}
      </div>

      <nav className="asis-v2-nav-list" aria-label="Vistas de Asis">
        {VIEW_NAV_ITEMS.map((item) => {
          const isActive = activeView === item.id;
          const badge =
            item.id === 'skills'
              ? activeSkillCount
              : item.id === 'git'
                ? branchCount
                : null;

          return (
            <button
              key={item.id}
              ref={(node) => {
                railButtonAnchorsRef.current[item.id] = node;
              }}
              type="button"
              className={`asis-v2-nav-item${isActive ? ' is-active' : ''}`}
              aria-current={isActive ? 'page' : undefined}
              aria-label={item.label}
              title={isCollapsed ? undefined : item.label}
              data-asis-view={item.id}
              {...railHoverProps(item.id)}
              onClick={() => onSelectView(item.id)}
            >
              <span className="asis-v2-nav-left">
                <AsisV2Icon id={item.icon} size={14} />
                <span className="asis-v2-hide-collapsed asis-v2-truncate">{item.label}</span>
              </span>
              {badge !== null && (
                <span className="asis-v2-pill asis-v2-hide-collapsed">{badge}</span>
              )}
            </button>
          );
        })}
        {isCollapsed && (
          <>
            <div className="asis-v2-sb-sep" role="separator" />
            <button
              ref={(node) => {
                plansTriggerRef.current = node;
                railButtonAnchorsRef.current.plans = node;
              }}
              type="button"
              className={`asis-v2-nav-item asis-v2-active-plans-trigger${plansCardOpen ? ' is-active' : ''}`}
              data-asis-active-plans-trigger="true"
              aria-haspopup="dialog"
              aria-expanded={plansCardOpen}
              aria-controls={plansCardId}
              aria-label="Planes activos"
              title={isCollapsed ? undefined : 'Planes activos'}
              {...railHoverProps('plans')}
              onClick={() => {
                setPreferLastPlan(false);
                setHoveredRailId(null);
                setPlansCardOpen(!plansCardOpen);
              }}
              onKeyDown={(event) => {
                if (plansCardOpen || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
                event.preventDefault();
                setPreferLastPlan(event.key === 'ArrowUp');
                setHoveredRailId(null);
                setPlansCardOpen(true);
              }}
            >
              <AsisV2Icon id={activePlansIcon} size={14} />
              {(waitingCount > 0 || hasPlanConflict) && (
                <span className={`asis-v2-dot ${hasPlanConflict ? 'is-err' : 'is-wait'}`} aria-hidden="true" />
              )}
            </button>
          </>
        )}
      </nav>

      <div className="asis-v2-sb-sep asis-v2-hide-collapsed" role="separator" />

      {/* Scrollable Plans Area */}
      <div className="asis-v2-sb-scroll asis-v2-hide-collapsed">
        <div className="asis-v2-sb-label">
          <span>Planes activos</span>
          <RepoWaitingPill count={waitingCount} />
        </div>

        <div className="asis-v2-nav-list" data-asis-active-plans="true">
          {hasActivePlans ? (
            filteredWorkspaces.map((repo) => renderRepoPlans(repo, false))
          ) : (
            <div className="asis-v2-empty-hint">
              {trimmedQuery ? 'Sin coincidencias en planes activos.' : 'Sin planes activos.'}
            </div>
          )}
        </div>

        {/* Optional Legacy Archive / Bundle items */}
        {!isUnifiedMode && legacyItems && legacyItems.length > 0 && (
          <div className="asis-v2-legacy-section">
            <div className="asis-v2-sb-label">
              <span>{legacySectionLabel}</span>
              <span className="asis-v2-pill">{legacyItems.length}</span>
            </div>
            <div className="asis-v2-nav-list">
              {legacyItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`asis-v2-plan-row${item.isSelected ? ' is-active' : ''}`}
                  onClick={item.onSelect}
                >
                  <span className="asis-v2-plan-row-title">
                    <AsisV2Icon id="iconoir-folder" size={12} />
                    <span className="asis-v2-truncate">{item.label}</span>
                  </span>
                  {item.subtitle && (
                    <span className="asis-v2-plan-row-top">
                      <span className="asis-v2-truncate">{item.subtitle}</span>
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Collapsible Settled Section */}
        <div className="asis-v2-settled-section">
          <button
            type="button"
            className="asis-v2-settled-toggle"
            aria-expanded={isSettledExpanded}
            data-asis-settled-toggle="true"
            onClick={() => setSettledOpen((prev) => !prev)}
          >
            <span className="asis-v2-nav-left">
              <AsisV2Icon id="iconoir-archive" size={12} />
              <span>Settled</span>
            </span>
            <span className="asis-v2-settled-meta">
              <span className="asis-v2-pill">{settledCount}</span>
              <AsisV2Icon
                id={isSettledExpanded ? 'iconoir-nav-arrow-down' : 'iconoir-nav-arrow-right'}
                size={12}
              />
            </span>
          </button>

          {isSettledExpanded && (
            <div className="asis-v2-nav-list asis-v2-settled-list" data-asis-settled-list="true">
              {settledCount > 0 ? (
                filteredWorkspaces.map((repo) => renderRepoPlans(repo, true))
              ) : (
                <div className="asis-v2-empty-hint">Sin planes archivados.</div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Footer Bar */}
      <div className="asis-v2-sb-footer">
        <div className="asis-v2-sb-footer-actions">
          <button
            ref={(node) => {
              railButtonAnchorsRef.current.settings = node;
            }}
            type="button"
            className="asis-v2-icon-btn"
            aria-label="Configuración de Asis"
            title={isCollapsed ? undefined : 'Configuración'}
            data-asis-open-settings="true"
            {...railHoverProps('settings')}
            onClick={onOpenSettings}
          >
            <AsisV2Icon id="iconoir-settings" size={14} />
          </button>

          <button
            type="button"
            className={`asis-v2-icon-btn asis-v2-hide-collapsed${activeView === 'git' ? ' is-active' : ''}`}
            aria-label="Abrir Git · Push & Merge"
            title="Git · Push & Merge"
            data-asis-quick-git="true"
            onClick={() => onSelectView('git')}
          >
            <AsisV2Icon id="iconoir-git-branch" size={14} />
          </button>

          {onOpenLegacyOptions && (
            <button
              type="button"
              className="asis-v2-icon-btn asis-v2-hide-collapsed"
              aria-label="Opciones avanzadas"
              title="Opciones avanzadas"
              onClick={onOpenLegacyOptions}
            >
              <AsisV2Icon id="iconoir-crosshair" size={14} />
            </button>
          )}
        </div>

        <span
          className={`asis-v2-pill asis-v2-sse-pill asis-v2-hide-collapsed${
            isUnifiedMode ? (isConnectedSse ? ' is-ok' : ' is-wait') : ''
          }`}
          data-asis-sse-status={isUnifiedMode ? (isConnectedSse ? 'connected' : 'reconnecting') : 'local'}
          title={
            isUnifiedMode
              ? isConnectedSse
                ? 'Conectado en tiempo real por SSE'
                : 'Reconectando canal SSE'
              : 'Sesión local'
          }
        >
          {isUnifiedMode ? (
            <>
              {isConnectedSse ? (
                <span className="asis-v2-dot is-ok" aria-hidden="true" />
              ) : (
                <AsisV2Icon id="iconoir-refresh" size={10} />
              )}
              <span>SSE</span>
            </>
          ) : (
            <span>Local</span>
          )}
        </span>
      </div>
    </aside>
  );

  return (
    <>
      {sidebar}
      {hoverCardContent && hoveredRailId && (
        <div
          ref={hoverCardRef}
          role="tooltip"
          className="asis-v2-rail-hover-card"
          data-asis-rail-hover-card="true"
          data-asis-rail-hover-for={hoveredRailId}
        >
          <div className="asis-v2-rail-hover-head">
            <span className="asis-v2-rail-hover-title">{hoverCardContent.title}</span>
            {(hoverCardContent.pill || hoverCardContent.waiting > 0) && (
              <span className="asis-v2-rail-hover-pills">
                {hoverCardContent.pill && <span className="asis-v2-pill">{hoverCardContent.pill}</span>}
                {hoverCardContent.waiting > 0 && <RepoWaitingPill count={hoverCardContent.waiting} />}
              </span>
            )}
          </div>
          <div
            className="asis-v2-rail-hover-meta asis-v2-truncate"
            data-asis-user-title={hoverCardContent.detailIsUserTitle ? 'true' : undefined}
          >
            {hoverCardContent.detail}
          </div>
        </div>
      )}
      <AsisActivePlansCard
        id={plansCardId}
        open={isCollapsed && plansCardOpen}
        onOpenChange={setPlansCardOpen}
        triggerRef={plansTriggerRef}
        workspaces={workspaces}
        activePlanId={activePlanId}
        preferLast={preferLastPlan}
        onSelectPlan={onSelectPlan}
        onDeletePlan={onDeletePlan}
        onToggleSettle={onToggleSettle}
      />
    </>
  );
};
