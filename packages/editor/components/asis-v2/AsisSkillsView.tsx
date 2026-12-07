import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { Annotation } from '@plannotator/ui/types';
import {
  fetchSkillCatalog,
  onSkillCatalogReload,
  reloadSkillCatalog,
} from '@plannotator/ui/utils/skillCatalog';
import type { SkillCatalogEntry, SkillRootId } from '@plannotator/ui/utils/skillReferences';
import {
  detectReferencedSkills,
  formatSkillOriginBadge,
} from '../AsisWorkspaceSidebar';
import { AsisV2Icon } from './types';

export interface AsisSkillsViewProps {
  planTitle: string;
  markdown: string;
  annotations?: Annotation[];
  isUnifiedMode?: boolean;
  initialCatalog?: SkillCatalogEntry[];
  onCatalogLoaded?: (entries: SkillCatalogEntry[]) => void;
  onActiveSkillsCountChange?: (count: number) => void;
}

function normalizeFallbackEntry(raw: unknown): SkillCatalogEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.name !== 'string' || !record.name) return null;
  const root: SkillRootId =
    record.root === 'claude' ||
    record.root === 'codex' ||
    record.root === 'universal' ||
    record.root === 'plannotator'
      ? record.root
      : 'universal';
  return {
    name: record.name,
    root,
    ...(typeof record.description === 'string' && record.description
      ? { description: record.description }
      : {}),
    humanOnly: record.humanOnly === true,
    ...(typeof record.dir === 'string' && record.dir ? { dir: record.dir } : {}),
  };
}

async function fetchUnifiedSkillsFallback(): Promise<SkillCatalogEntry[]> {
  try {
    const response = await fetch('/api/planner/skills');
    if (!response.ok) return [];
    const payload = (await response.json()) as { skills?: unknown };
    if (!Array.isArray(payload.skills)) return [];
    return payload.skills
      .map(normalizeFallbackEntry)
      .filter((entry): entry is SkillCatalogEntry => entry !== null);
  } catch {
    return [];
  }
}

function matchesSkillQuery(entry: SkillCatalogEntry, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  if (entry.name.toLowerCase().includes(q)) return true;
  if (entry.description?.toLowerCase().includes(q)) return true;
  if (entry.dir?.toLowerCase().includes(q)) return true;
  if (formatSkillOriginBadge(entry.root).toLowerCase().includes(q)) return true;
  return false;
}

export const AsisSkillsView: React.FC<AsisSkillsViewProps> = ({
  planTitle,
  markdown,
  annotations = [],
  isUnifiedMode = false,
  initialCatalog,
  onCatalogLoaded,
  onActiveSkillsCountChange,
}) => {
  const [catalog, setCatalog] = useState<SkillCatalogEntry[]>(() => initialCatalog ?? []);
  const [isLoading, setIsLoading] = useState<boolean>(() => !initialCatalog);
  const [query, setQuery] = useState('');
  const [catalogExpanded, setCatalogExpanded] = useState(false);

  const loadSkills = useCallback(async () => {
    setIsLoading(true);
    try {
      let entries = await fetchSkillCatalog();
      if (entries.length === 0 && isUnifiedMode) {
        entries = await fetchUnifiedSkillsFallback();
      }
      setCatalog(entries);
      onCatalogLoaded?.(entries);
    } finally {
      setIsLoading(false);
    }
  }, [isUnifiedMode, onCatalogLoaded]);

  useEffect(() => {
    if (initialCatalog) {
      setCatalog(initialCatalog);
      setIsLoading(false);
      return;
    }
    void loadSkills();
    return onSkillCatalogReload(() => {
      void loadSkills();
    });
  }, [initialCatalog, loadSkills]);

  const activeSkills = useMemo(
    () => detectReferencedSkills(catalog, markdown, annotations),
    [annotations, catalog, markdown],
  );

  useEffect(() => {
    onActiveSkillsCountChange?.(activeSkills.length);
  }, [activeSkills.length, onActiveSkillsCountChange]);

  const activeNameSet = useMemo(
    () => new Set(activeSkills.map((entry) => entry.name)),
    [activeSkills],
  );

  const trimmedQuery = query.trim();

  const filteredActiveSkills = useMemo(
    () => activeSkills.filter((entry) => matchesSkillQuery(entry, trimmedQuery)),
    [activeSkills, trimmedQuery],
  );

  const installedOtherSkills = useMemo(
    () =>
      catalog.filter(
        (entry) => !activeNameSet.has(entry.name) && matchesSkillQuery(entry, trimmedQuery),
      ),
    [activeNameSet, catalog, trimmedQuery],
  );

  const isCatalogOpen = catalogExpanded || (trimmedQuery.length > 0 && installedOtherSkills.length > 0);

  const handleRefresh = () => {
    reloadSkillCatalog();
    void loadSkills();
  };

  const renderSkillCard = (entry: SkillCatalogEntry, isActive: boolean) => (
    <article
      key={`${entry.root}:${entry.name}`}
      className={`asis-v2-mini-card${isActive ? ' is-active' : ''}`}
      data-asis-skill-card={entry.name}
    >
      <div className="asis-v2-mini-card-head">
        <strong className="asis-v2-mono">{entry.name}</strong>
        <div className="asis-v2-card-badges">
          {entry.humanOnly && <span className="asis-v2-pill is-wait">human-only</span>}
          <span className={`asis-v2-pill${isActive ? ' is-ok' : ''}`}>
            {formatSkillOriginBadge(entry.root)}
          </span>
        </div>
      </div>
      {entry.description && (
        <p className="asis-v2-mini-card-desc">{entry.description}</p>
      )}
      {entry.dir && (
        <span className="asis-v2-mono asis-v2-mini-card-path asis-v2-truncate" title={entry.dir}>
          {entry.dir}
        </span>
      )}
    </article>
  );

  return (
    <section
      className="asis-v2-view-pane"
      aria-label="Skills del Plan"
      data-asis-skills-view="true"
    >
      <div className="asis-v2-view-header">
        <div className="asis-v2-view-title-group">
          <h2 className="asis-v2-view-title">
            <AsisV2Icon id="iconoir-spark" size={16} />
            <span>
              Skills del Plan ·{' '}
              <span data-asis-user-title="true">{planTitle}</span>
            </span>
          </h2>
          <div className="asis-v2-view-meta">
            <span className="asis-v2-pill is-ok">{activeSkills.length} activas</span>
            <span className="asis-v2-pill">{catalog.length} en catálogo</span>
          </div>
        </div>

        <div className="asis-v2-view-controls">
          <div className="asis-v2-search-wrap asis-v2-inline-search">
            <span className="asis-v2-search-icon" aria-hidden="true">
              <AsisV2Icon id="iconoir-search" size={13} />
            </span>
            <input
              type="search"
              className="asis-v2-search-input"
              value={query}
              placeholder="Filtrar skills..."
              aria-label="Filtrar skills"
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button
                type="button"
                className="asis-v2-search-clear"
                aria-label="Limpiar filtro de skills"
                onClick={() => setQuery('')}
              >
                <AsisV2Icon id="iconoir-xmark" size={11} />
              </button>
            )}
          </div>

          <button
            type="button"
            className="asis-v2-btn"
            aria-label="Recargar catálogo de skills"
            title="Recargar catálogo de skills"
            disabled={isLoading}
            onClick={handleRefresh}
          >
            <AsisV2Icon id="iconoir-refresh" size={13} />
            <span>Recargar</span>
          </button>
        </div>
      </div>

      {/* Primary Section: Active Skills in this Plan */}
      <div className="asis-v2-section-block">
        <div className="asis-v2-section-heading">
          <h3>Skills activas en este plan</h3>
          <span className="asis-v2-pill is-ok">{filteredActiveSkills.length}</span>
        </div>

        {isLoading ? (
          <div className="asis-v2-section-card">
            <p className="asis-v2-muted-note">Cargando catálogo de skills...</p>
          </div>
        ) : filteredActiveSkills.length > 0 ? (
          <div className="asis-v2-grid-cards" data-asis-active-skills-grid="true">
            {filteredActiveSkills.map((entry) => renderSkillCard(entry, true))}
          </div>
        ) : (
          <div className="asis-v2-section-card">
            <p className="asis-v2-muted-note">
              {trimmedQuery
                ? 'Ninguna skill activa coincide con el filtro actual.'
                : 'Este plan todavía no referencia skills instaladas. Menciona una skill en el plan o en un comentario para verla destacada aquí.'}
            </p>
          </div>
        )}
      </div>

      {/* Secondary Collapsible Section: Installed Catalog */}
      <div className="asis-v2-section-block">
        <button
          type="button"
          className="asis-v2-collapse-heading"
          aria-expanded={isCatalogOpen}
          data-asis-installed-skills-toggle="true"
          onClick={() => setCatalogExpanded((prev) => !prev)}
        >
          <span className="asis-v2-nav-left">
            <AsisV2Icon
              id={isCatalogOpen ? 'iconoir-nav-arrow-down' : 'iconoir-nav-arrow-right'}
              size={13}
            />
            <span>Catálogo instalado</span>
          </span>
          <span className="asis-v2-pill">{installedOtherSkills.length}</span>
        </button>

        {isCatalogOpen && (
          <div className="asis-v2-installed-body" data-asis-installed-skills-list="true">
            {installedOtherSkills.length > 0 ? (
              <div className="asis-v2-grid-cards">
                {installedOtherSkills.map((entry) => renderSkillCard(entry, false))}
              </div>
            ) : (
              <div className="asis-v2-section-card">
                <p className="asis-v2-muted-note">
                  {trimmedQuery
                    ? 'Sin coincidencias en el catálogo instalado.'
                    : 'No hay skills adicionales fuera de las activas en este plan.'}
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
