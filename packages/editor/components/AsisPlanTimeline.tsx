import React, { useMemo } from 'react';
import type { Annotation, Block } from '@plannotator/ui/types';
import { getAnnotationCountBySection, tocHeadings } from '@plannotator/ui/utils/annotationHelpers';
import { AsisIcon } from './AsisIconSprite';

export interface AsisPlanTimelineProps {
  blocks: Block[];
  annotations: Annotation[];
  activeSection: string | null;
  onNavigate: (blockId: string) => void;
  onOpenTree: () => void;
  modeLabel?: 'Lectura' | 'Cambios' | 'Edición';
}

interface TimelineStation {
  id: string;
  code: string;
  label: string;
  sub: string;
  y: number;
  cx: number;
  isBranch: boolean;
  isActive: boolean;
  isDone: boolean;
}

function truncateLabel(text: string, max = 18): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, max - 1).trimEnd()}…`;
}

export const AsisPlanTimeline: React.FC<AsisPlanTimelineProps> = ({
  blocks,
  annotations,
  activeSection,
  onNavigate,
  onOpenTree,
  modeLabel,
}) => {
  const headings = useMemo(() => tocHeadings(blocks, 3), [blocks]);
  const annotationCounts = useMemo(
    () => getAnnotationCountBySection(blocks, annotations),
    [blocks, annotations],
  );

  const { stations, branchPaths, activeY, activeCode, svgHeight } = useMemo(() => {
    if (headings.length === 0) {
      return {
        stations: [] as TimelineStation[],
        branchPaths: [] as string[],
        activeY: 28,
        activeCode: '01',
        svgHeight: 120,
      };
    }

    const minLevel = Math.min(...headings.map((h) => h.level ?? 1));
    const hasBranches = headings.some((h) => (h.level ?? 1) >= 3) && minLevel < 3;

    const activeIdx = Math.max(
      0,
      activeSection ? headings.findIndex((h) => h.id === activeSection) : 0,
    );

    let mainCounter = 0;
    let branchCounter = 0;
    const stepY = 56;
    const startY = 28;

    const built: TimelineStation[] = headings.map((heading, idx) => {
      const level = heading.level ?? 1;
      const isBranch = hasBranches && level >= 3 && idx > 0;
      let code: string;
      if (isBranch) {
        branchCounter += 1;
        code = `F${branchCounter}`;
      } else {
        mainCounter += 1;
        code = String(mainCounter).padStart(2, '0');
      }
      const count = annotationCounts.get(heading.id) ?? 0;
      const isActive = idx === activeIdx;
      const isDone = idx < activeIdx;
      const sub = count > 0
        ? `${count} ${count === 1 ? 'nota' : 'notas'}`
        : isActive
          ? 'En vista'
          : isBranch
            ? `Rama · H${level}`
            : `Sección · H${level}`;

      return {
        id: heading.id,
        code,
        label: `${code} · ${truncateLabel(heading.content, 16)}`,
        sub,
        y: startY + idx * stepY,
        cx: isBranch ? 36 : 16,
        isBranch,
        isActive,
        isDone,
      };
    });

    // Build smooth dashed connector curves for consecutive branch runs
    const paths: string[] = [];
    let i = 0;
    while (i < built.length) {
      if (!built[i].isBranch) {
        i += 1;
        continue;
      }
      const startBranchIdx = i;
      while (i < built.length && built[i].isBranch) {
        i += 1;
      }
      const endBranchIdx = i - 1;
      const prevMainY = startBranchIdx > 0 ? built[startBranchIdx - 1].y : built[startBranchIdx].y - 28;
      const firstBranchY = built[startBranchIdx].y;
      const lastBranchY = built[endBranchIdx].y;
      const nextMainY = i < built.length ? built[i].y : null;

      let d = `M 16,${prevMainY} C 16,${prevMainY + 26} 36,${firstBranchY - 26} 36,${firstBranchY} L 36,${lastBranchY}`;
      if (nextMainY !== null) {
        d += ` C 36,${lastBranchY + 26} 16,${nextMainY - 24} 16,${nextMainY}`;
      }
      paths.push(d);
    }

    const activeStation = built[activeIdx] ?? built[0];
    const lastY = built[built.length - 1]?.y ?? startY;

    return {
      stations: built,
      branchPaths: paths,
      activeY: activeStation.y,
      activeCode: activeStation.code,
      svgHeight: lastY + 32,
    };
  }, [activeSection, annotationCounts, headings]);

  if (stations.length < 2) return null;

  const firstY = stations[0].y;
  const lastY = stations[stations.length - 1].y;

  return (
    <aside
      className="asis-plan-timeline v-metro"
      data-print-hide
      aria-label="Timeline vertical acoplada al scroll"
    >
      <div className="vm-head">
        <span>Timeline · Scroll</span>
        <span id="vm-cur-id">{activeCode}</span>
      </div>

      <svg
        className="v-metro-svg"
        viewBox={`0 0 202 ${svgHeight}`}
        role="group"
        aria-label="Timeline vertical del plan"
      >
        {branchPaths.map((d, idx) => (
          <path
            key={idx}
            d={d}
            fill="none"
            stroke="var(--asis-rail-branch)"
            strokeWidth="2"
            strokeDasharray="4,3"
          />
        ))}

        <line
          x1="16"
          y1={firstY}
          x2="16"
          y2={lastY}
          stroke="var(--asis-rail-base)"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <line
          id="vm-progress"
          x1="16"
          y1={firstY}
          x2="16"
          y2={activeY}
          stroke="var(--asis-ink)"
          strokeWidth="2.5"
          strokeLinecap="round"
        />

        {stations.map((st) => (
          <g
            key={st.id}
            className={`vst${st.isDone ? ' is-done' : ''}${st.isBranch ? ' is-branch' : ''}${st.isActive ? ' is-active' : ''}`}
            tabIndex={0}
            role="button"
            aria-label={`Ir a sección ${st.code}`}
            aria-current={st.isActive ? 'location' : undefined}
            data-vtarget={st.id}
            data-y={st.y}
            data-code={st.code}
            onClick={() => onNavigate(st.id)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              onNavigate(st.id);
            }}
          >
            <rect
              className="vst-bg"
              x={st.isBranch ? 24 : 4}
              y={st.y - 20}
              width={st.isBranch ? 174 : 194}
              height={40}
              rx="6"
            />
            <circle className="vst-halo" cx={st.cx} cy={st.y} r={st.isBranch ? 8.5 : 9} />
            <circle className="vst-dot" cx={st.cx} cy={st.y} r={st.isBranch ? 4.4 : 4.8} />
            <text className="vst-lbl" x="50" y={st.y - 2}>
              {st.label}
            </text>
            <text className="vst-sub" x="50" y={st.y + 11}>
              {st.sub}
            </text>
          </g>
        ))}
      </svg>

      <button
        type="button"
        className="vm-tree-link"
        id="back-to-tree"
        onClick={onOpenTree}
      >
        <AsisIcon id="iconoir-pine-tree" className="asis-v2-icon asis-v2-icon-12" />
        <span>Ver Árbol de Contexto</span>
      </button>

      {modeLabel && (
        <div className="vm-mode-badge" data-asis-timeline-mode={modeLabel}>
          <span className="asis-v2-dot is-ok" aria-hidden="true" />
          <span>{`Fija · ${modeLabel}`}</span>
        </div>
      )}
    </aside>
  );
};
