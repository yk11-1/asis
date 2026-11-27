import React from 'react';
import { AsisBranchTree } from './AsisPlanHeaderBar';
import {
  AsisV2Icon,
  type AsisV2BranchItem,
  type AsisV2SettingsState,
} from './types';

export interface AsisGitPanelViewProps {
  planTitle: string;
  projectName: string;
  branches: AsisV2BranchItem[];
  settings: Pick<AsisV2SettingsState, 'conventionalCommits' | 'requireNeonReviewBeforePush'>;
  onOpenSettings?: () => void;
}

export const AsisGitPanelView: React.FC<AsisGitPanelViewProps> = ({
  planTitle,
  projectName,
  branches,
  settings,
  onOpenSettings,
}) => {
  return (
    <section
      className="asis-v2-view-pane"
      aria-label="Git · Push y Merge"
      data-asis-git-view="true"
    >
      <div className="asis-v2-view-header">
        <div className="asis-v2-view-title-group">
          <h2 className="asis-v2-view-title">
            <AsisV2Icon id="iconoir-git-merge" size={16} />
            <span>Git · Push &amp; Merge</span>
          </h2>
          <p className="asis-v2-view-subtitle">
            <span>{projectName}</span>
            <span> · </span>
            <span data-asis-user-title="true">{planTitle}</span>
          </p>
        </div>

        <div className="asis-v2-git-status">
          <span className="asis-v2-pill is-ok">
            <AsisV2Icon id="iconoir-check-circle" size={11} />
            <span>Bloque 1 API activo</span>
          </span>
          <span className="asis-v2-pill">Controles de Push/Merge en Bloque 1.5</span>
        </div>
      </div>

      {/* Real Branch Hierarchy Card */}
      <div className="asis-v2-section-card" data-asis-git-branches="true">
        <div className="asis-v2-section-title">
          <span className="asis-v2-nav-left">
            <AsisV2Icon id="iconoir-git-branch" size={14} />
            <span>Ramas del plan</span>
          </span>
          <span className="asis-v2-pill">{branches.length}</span>
        </div>
        <AsisBranchTree branches={branches} showWorktreePath />
      </div>

      {/* Commit & Merge Governance Rules */}
      <div className="asis-v2-section-card" data-asis-git-governance="true">
        <div className="asis-v2-section-title">
          <span>Gobernanza de commits y merge</span>
          {onOpenSettings && (
            <button
              type="button"
              className="asis-v2-btn"
              onClick={onOpenSettings}
            >
              <AsisV2Icon id="iconoir-settings" size={12} />
              <span>Ajustar en Settings</span>
            </button>
          )}
        </div>

        <div className="asis-v2-governance-list">
          <div className="asis-v2-governance-row">
            <div>
              <div className="asis-v2-governance-title">Conventional Commits por categoría</div>
              <div className="asis-v2-muted-note">
                Consolida commits por categoría (feat, fix, test) antes de integrar a la rama principal.
              </div>
            </div>
            <span className={`asis-v2-pill${settings.conventionalCommits ? ' is-ok' : ''}`}>
              {settings.conventionalCommits ? 'Activa' : 'Libre'}
            </span>
          </div>

          <div className="asis-v2-governance-row">
            <div>
              <div className="asis-v2-governance-title">Review Neon High antes de Push</div>
              <div className="asis-v2-muted-note">
                Requiere revisión independiente sin hallazgos críticos antes de habilitar Push/Merge.
              </div>
            </div>
            <span className={`asis-v2-pill${settings.requireNeonReviewBeforePush ? ' is-ok' : ''}`}>
              {settings.requireNeonReviewBeforePush ? 'Activa' : 'Opcional'}
            </span>
          </div>
        </div>
      </div>

      {/* Honest Bloque 1.5 Disabled Controls */}
      <div className="asis-v2-section-card asis-v2-git-footer-card">
        <div className="asis-v2-git-notice">
          <AsisV2Icon id="iconoir-warning-triangle" size={14} />
          <p className="asis-v2-muted-note">
            Las operaciones mutantes de Git (agrupar commits, push y merge) se conectarán al backend en Bloque 1.5. Ningún botón aquí ejecuta mutaciones simuladas.
          </p>
        </div>

        <div className="asis-v2-git-actions">
          <button
            type="button"
            className="asis-v2-btn"
            disabled
            title="Disponible en Bloque 1.5"
            data-asis-git-group-btn="true"
          >
            <AsisV2Icon id="iconoir-git-compare" size={12} />
            <span>Agrupar por categoría</span>
          </button>

          <button
            type="button"
            className="asis-v2-btn asis-v2-btn-primary"
            disabled
            title="Disponible en Bloque 1.5"
            data-asis-git-push-btn="true"
          >
            <AsisV2Icon id="iconoir-git-merge" size={12} />
            <span>Push / Merge a main</span>
          </button>
        </div>
      </div>
    </section>
  );
};
