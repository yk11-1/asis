import React, { useEffect, useRef, useState } from 'react';
import { configStore, useConfigValue } from '@plannotator/ui/config';
import { markLookAndFeelChoiceResolved } from '@plannotator/ui/utils/lookAndFeelAnnouncement';
import { PLAN_WIDTH_OPTIONS, type PlanWidth } from '@plannotator/ui/utils/uiPreferences';
import { DOCUMENT_TEXT_SIZE_OPTIONS } from '@plannotator/ui/utils/documentTextSize';
import { DOCUMENT_FONT_OPTIONS } from '@plannotator/ui/utils/documentFont';
import { normalizeFontFamilyName } from '@plannotator/ui/utils/cssFontFamily';
import { useTheme, type Mode } from '@plannotator/ui/components/ThemeProvider';
import { requestDesktopNotificationPermission } from './AsisGateNotificationToast';
import {
  AsisV2Icon,
  type AsisV2IconId,
  type AsisV2SettingsState,
} from './types';

type DesktopPushNotice = {
  kind: 'denied' | 'unsupported' | 'dismissed';
  message: string;
};

export type AsisV2SettingsTabId = 'general' | 'appearance' | 'skills' | 'git' | 'engine';

export interface AsisSettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: AsisV2SettingsState;
  onUpdateSettings: (patch: Partial<AsisV2SettingsState>) => void;
  initialTab?: AsisV2SettingsTabId;
  planWidth?: PlanWidth;
  onPlanWidthChange?: (width: PlanWidth) => void;
  isUnifiedMode?: boolean;
  isConnectedSse?: boolean;
  activeProjectName?: string;
  activePlanId?: string | null;
  activeSkillCount?: number;
  totalSkillCount?: number;
  onRefreshPlanner?: () => void;
  onOpenLegacySettings?: () => void;
}

const SETTINGS_TABS: ReadonlyArray<{
  id: AsisV2SettingsTabId;
  label: string;
  icon: AsisV2IconId;
}> = [
  { id: 'general', label: 'General', icon: 'iconoir-settings' },
  { id: 'appearance', label: 'Theme', icon: 'iconoir-palette' },
  { id: 'skills', label: 'Skills', icon: 'iconoir-spark' },
  { id: 'git', label: 'Git & Commits', icon: 'iconoir-git-branch' },
  { id: 'engine', label: 'Motor Único', icon: 'iconoir-refresh' },
];

const MODE_OPTIONS: ReadonlyArray<{ id: Mode; label: string }> = [
  { id: 'light', label: 'Claro' },
  { id: 'dark', label: 'Oscuro' },
  { id: 'system', label: 'Sistema' },
];

export const AsisSettingsModal: React.FC<AsisSettingsModalProps> = ({
  open,
  onClose,
  settings,
  onUpdateSettings,
  initialTab = 'general',
  planWidth = 'compact',
  onPlanWidthChange,
  isUnifiedMode = false,
  isConnectedSse = false,
  activeProjectName,
  activePlanId,
  activeSkillCount = 0,
  totalSkillCount = 0,
  onRefreshPlanner,
  onOpenLegacySettings,
}) => {
  const documentFontFamily = useConfigValue('documentFontFamily');
  const documentTextSize = useConfigValue('documentTextSize');
  const gridEnabled = useConfigValue('gridEnabled');
  const [fontName, setFontName] = useState(documentFontFamily);
  const [customFont, setCustomFont] = useState(() => !!documentFontFamily && !DOCUMENT_FONT_OPTIONS.some(option => option.value === documentFontFamily));
  const [activeTab, setActiveTab] = useState<AsisV2SettingsTabId>(initialTab);
  const [desktopPushPending, setDesktopPushPending] = useState(false);
  const [desktopPushNotice, setDesktopPushNotice] = useState<DesktopPushNotice | null>(null);
  const mountedRef = useRef(true);
  const {
    mode,
    setMode,
    resolvedMode,
    colorTheme,
    setColorTheme,
    setHalfTheme,
    availableThemes,
  } = useTheme();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
    } else {
      setDesktopPushNotice(null);
      setDesktopPushPending(false);
    }
  }, [initialTab, open]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose, open]);

  if (!open) return null;

  const activeTabMeta = SETTINGS_TABS.find((t) => t.id === activeTab) ?? SETTINGS_TABS[0];

  const handleToggleDesktopPush = async () => {
    if (desktopPushPending) return;
    if (settings.desktopPushNotifications) {
      setDesktopPushNotice(null);
      onUpdateSettings({ desktopPushNotifications: false });
      return;
    }

    setDesktopPushPending(true);
    try {
      const permission = await requestDesktopNotificationPermission();
      if (!mountedRef.current) return;

      if (permission === 'granted') {
        setDesktopPushNotice(null);
        onUpdateSettings({ desktopPushNotifications: true });
      } else if (permission === 'denied') {
        setDesktopPushNotice({
          kind: 'denied',
          message:
            'Permiso denegado por el navegador. Habilita las notificaciones para este sitio en la configuración del navegador.',
        });
        onUpdateSettings({ desktopPushNotifications: false });
      } else if (permission === 'unsupported') {
        setDesktopPushNotice({
          kind: 'unsupported',
          message: 'Este navegador no admite notificaciones de escritorio.',
        });
        onUpdateSettings({ desktopPushNotifications: false });
      } else {
        setDesktopPushNotice({
          kind: 'dismissed',
          message: 'Permiso no concedido. Acepta el aviso del navegador para activarlas.',
        });
        onUpdateSettings({ desktopPushNotifications: false });
      }
    } finally {
      if (mountedRef.current) {
        setDesktopPushPending(false);
      }
    }
  };

  const renderToggleRow = (
    key: keyof AsisV2SettingsState,
    title: string,
    description: string,
  ) => {
    const checked = settings[key];
    return (
      <div className="asis-v2-setting-row" key={key}>
        <div className="asis-v2-setting-copy">
          <div className="asis-v2-setting-title">{title}</div>
          <div className="asis-v2-setting-desc">{description}</div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          aria-label={title}
          className={`asis-v2-toggle${checked ? ' is-on' : ''}`}
          data-asis-setting-toggle={key}
          onClick={() => onUpdateSettings({ [key]: !checked })}
        />
      </div>
    );
  };

  return (
    <div
      className="asis-v2-modal-backdrop"
      data-asis-settings-backdrop="true"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="asis-v2-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Configuración de Asis"
        data-asis-settings-modal="true"
      >
        <nav className="asis-v2-modal-nav" aria-label="Secciones de configuración">
          <div className="asis-v2-modal-brand">
            <AsisV2Icon id="iconoir-settings" size={14} />
            <span>Settings · Asis</span>
          </div>
          {SETTINGS_TABS.map((tab) => {
            const isActive = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                type="button"
                className={`asis-v2-nav-item${isActive ? ' is-active' : ''}`}
                aria-current={isActive ? 'page' : undefined}
                data-asis-settings-tab={tab.id}
                onClick={() => setActiveTab(tab.id)}
              >
                <span className="asis-v2-nav-left">
                  <AsisV2Icon id={tab.icon} size={13} />
                  <span>{tab.label}</span>
                </span>
              </button>
            );
          })}
        </nav>

        <div className="asis-v2-modal-body">
          <div className="asis-v2-modal-head">
            <strong className="asis-v2-modal-title">
              {`Settings / ${activeTabMeta.label}`}
            </strong>
            <button
              type="button"
              className="asis-v2-icon-btn"
              aria-label="Cerrar configuración"
              data-asis-settings-close="true"
              onClick={onClose}
            >
              <AsisV2Icon id="iconoir-xmark" size={14} />
            </button>
          </div>

          <div className="asis-v2-modal-content">
            {activeTab === 'general' && (
              <>
                {renderToggleRow(
                  'autoGroupWorktrees',
                  'Unificar worktrees por Proyecto',
                  'Agrupa todos los worktrees de un mismo repositorio bajo 1 Proyecto canónico.',
                )}
                {renderToggleRow(
                  'blockBlind409',
                  'Escudo 409 anti-aprobación ciega',
                  'Impide aprobar a ciegas si llegó una versión más nueva mientras revisabas.',
                )}
                {renderToggleRow(
                  'inAppGateNotifications',
                  'Notificaciones en la app',
                  'Muestra un aviso discreto cuando otro plan queda esperando feedback mientras lees uno distinto.',
                )}
                <div className="asis-v2-setting-row">
                  <div className="asis-v2-setting-copy">
                    <div className="asis-v2-setting-title">
                      Notificaciones de escritorio (push del navegador)
                    </div>
                    <div className="asis-v2-setting-desc">
                      Envía una notificación nativa del navegador cuando Asis está en segundo plano y otro plan espera feedback.
                    </div>
                    {desktopPushNotice && (
                      <div
                        className={`asis-v2-setting-note${desktopPushNotice.kind === 'denied' ? ' is-warn' : ''}`}
                        role="status"
                        data-asis-desktop-push-status={desktopPushNotice.kind}
                      >
                        {desktopPushNotice.kind === 'denied' && (
                          <AsisV2Icon id="iconoir-warning-triangle" size={12} />
                        )}
                        <span>{desktopPushNotice.message}</span>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.desktopPushNotifications}
                    aria-label="Notificaciones de escritorio (push del navegador)"
                    disabled={desktopPushPending}
                    className={`asis-v2-toggle${settings.desktopPushNotifications ? ' is-on' : ''}`}
                    data-asis-setting-toggle="desktopPushNotifications"
                    onClick={() => {
                      void handleToggleDesktopPush();
                    }}
                  />
                </div>
                {onOpenLegacySettings && (
                  <div className="asis-v2-setting-row">
                    <div className="asis-v2-setting-copy">
                      <div className="asis-v2-setting-title">Configuración avanzada</div>
                      <div className="asis-v2-setting-desc">
                        Exportación, Obsidian, notas, compartición y opciones heredadas.
                      </div>
                    </div>
                    <button
                      type="button"
                      className="asis-v2-btn"
                      onClick={() => {
                        onClose();
                        onOpenLegacySettings();
                      }}
                    >
                      <span>Abrir configuración avanzada</span>
                      <AsisV2Icon id="iconoir-arrow-right" size={12} />
                    </button>
                  </div>
                )}
              </>
            )}

            {activeTab === 'appearance' && (
              <>
                <div className="asis-v2-setting-row">
                  <div className="asis-v2-setting-copy"><div className="asis-v2-setting-title">Cuadrícula</div></div>
                  <button type="button" role="switch" aria-label="Cuadrícula" aria-checked={gridEnabled} className={`asis-v2-toggle${gridEnabled ? ' is-on' : ''}`} onClick={() => { configStore.set('gridEnabled', !gridEnabled); markLookAndFeelChoiceResolved(); }} />
                </div>
                {onPlanWidthChange && <div className="asis-v2-setting-row asis-v2-setting-row-stack">
                  <label className="asis-v2-setting-title" htmlFor="asis-plan-width">Ancho del plan</label>
                  <select id="asis-plan-width" value={planWidth} onChange={event => onPlanWidthChange(event.target.value as PlanWidth)}>
                    {PLAN_WIDTH_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                  </select>
                </div>}
                <div className="asis-v2-setting-row asis-v2-setting-row-stack">
                  <div className="asis-v2-setting-title">Tamaño del texto</div>
                  <div className="asis-v2-segmented" role="group" aria-label="Tamaño del texto">
                    {DOCUMENT_TEXT_SIZE_OPTIONS.map(size => <button key={size} type="button" className={`asis-v2-segmented-btn${size === documentTextSize ? ' is-active' : ''}`} aria-pressed={size === documentTextSize} onClick={() => configStore.set('documentTextSize', size)}>{size} px</button>)}
                  </div>
                </div>
                <div className="asis-v2-setting-row asis-v2-setting-row-stack">
                  <label className="asis-v2-setting-title" htmlFor="asis-document-font">Fuente del documento</label>
                  <select id="asis-document-font" value={customFont || !DOCUMENT_FONT_OPTIONS.some(option => option.value === documentFontFamily) ? 'custom' : documentFontFamily} onChange={event => { const value = event.target.value; setCustomFont(value === 'custom'); if (value !== 'custom') configStore.set('documentFontFamily', value); }}>
                    {DOCUMENT_FONT_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                    <option value="custom">Fuente instalada</option>
                  </select>
                  {customFont && <label>Nombre de fuente instalada <input value={fontName} onChange={event => setFontName(event.target.value)} onBlur={() => {
                    const family = normalizeFontFamilyName(fontName);
                    setFontName(family);
                    setCustomFont(!!family && !DOCUMENT_FONT_OPTIONS.some(option => option.value === family));
                    configStore.set('documentFontFamily', family);
                  }} /></label>}
                </div>
                <div className="asis-v2-setting-row asis-v2-setting-row-stack">
                  <div className="asis-v2-setting-copy">
                    <div className="asis-v2-setting-title">Modo de color</div>
                    <div className="asis-v2-setting-desc">
                      Cambia en vivo entre claro, oscuro o preferencia del sistema.
                    </div>
                  </div>
                  <div
                    className="asis-v2-segmented"
                    role="group"
                    aria-label="Modo de apariencia"
                  >
                    {MODE_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`asis-v2-segmented-btn${mode === opt.id ? ' is-active' : ''}`}
                        aria-pressed={mode === opt.id}
                        data-asis-mode-option={opt.id}
                        onClick={() => setMode(opt.id)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="asis-v2-setting-row asis-v2-setting-row-stack">
                  <div className="asis-v2-setting-copy">
                    <div className="asis-v2-setting-title">Tema de paleta</div>
                    <div className="asis-v2-setting-desc">
                      {`Paleta aplicada al modo actual (${resolvedMode === 'light' ? 'claro' : 'oscuro'}).`}
                    </div>
                  </div>
                  {isUnifiedMode ? <div>Papel Puro</div> : <div className="asis-v2-theme-grid" data-asis-theme-grid="true">
                    {availableThemes.map((themeInfo) => {
                      const isSelected = colorTheme === themeInfo.id;
                      const supportsCurrent =
                        themeInfo.modeSupport === 'both' ||
                        (themeInfo.modeSupport === 'light-only' && resolvedMode === 'light') ||
                        (themeInfo.modeSupport === 'dark-only' && resolvedMode === 'dark');
                      const swatchSet =
                        themeInfo.modeSupport === 'dark-only'
                          ? themeInfo.colors.dark
                          : themeInfo.modeSupport === 'light-only'
                            ? themeInfo.colors.light
                            : themeInfo.colors[resolvedMode];

                      return (
                        <button
                          key={themeInfo.id}
                          type="button"
                          className={`asis-v2-theme-card${isSelected ? ' is-active' : ''}`}
                          aria-pressed={isSelected}
                          data-asis-theme-option={themeInfo.id}
                          onClick={() => {
                            if (supportsCurrent) {
                              setHalfTheme(resolvedMode, themeInfo.id);
                            } else {
                              setColorTheme(themeInfo.id);
                            }
                          }}
                        >
                          <span className="asis-v2-theme-swatches" aria-hidden="true">
                            <span
                              className="asis-v2-theme-swatch"
                              style={{ backgroundColor: swatchSet.background }}
                            />
                            <span
                              className="asis-v2-theme-swatch"
                              style={{ backgroundColor: swatchSet.primary }}
                            />
                            <span
                              className="asis-v2-theme-swatch"
                              style={{ backgroundColor: swatchSet.accent }}
                            />
                          </span>
                          <span className="asis-v2-truncate">{themeInfo.name}</span>
                        </button>
                      );
                    })}
                  </div>}
                </div>
              </>
            )}

            {activeTab === 'skills' && (
              <>
                <div className="asis-v2-setting-row">
                  <div className="asis-v2-setting-copy">
                    <div className="asis-v2-setting-title">Resumen del catálogo</div>
                    <div className="asis-v2-setting-desc">
                      {`${activeSkillCount} activas en este plan · ${totalSkillCount} instaladas en catálogo.`}
                    </div>
                  </div>
                  <span className="asis-v2-pill is-ok">{`${activeSkillCount}/${totalSkillCount}`}</span>
                </div>
              </>
            )}

            {activeTab === 'git' && (
              <>
                {renderToggleRow(
                  'conventionalCommits',
                  'Conventional Commits por categoría',
                  'Consolida por feat / fix / test al integrar a main en vez de commits por acción.',
                )}
                {renderToggleRow(
                  'requireNeonReviewBeforePush',
                  'Exigir review Neon High antes de Push',
                  'Bloquea Push/Merge a main hasta tener 0 hallazgos críticos abiertos.',
                )}
              </>
            )}

            {activeTab === 'engine' && (
              <>
                <div className="asis-v2-setting-row">
                  <div className="asis-v2-setting-copy">
                    <div className="asis-v2-setting-title">Modo de ejecución</div>
                    <div className="asis-v2-setting-desc">
                      {isUnifiedMode
                        ? 'Unified Planner (/planner) con estado persistido por proyecto.'
                        : 'Legacy Session (/api/plan) de instancia única.'}
                    </div>
                  </div>
                  <span className={`asis-v2-pill${isUnifiedMode ? ' is-ok' : ''}`}>
                    {isUnifiedMode ? 'Unified' : 'Legacy'}
                  </span>
                </div>

                <div className="asis-v2-setting-row">
                  <div className="asis-v2-setting-copy">
                    <div className="asis-v2-setting-title">Canal en tiempo real (SSE)</div>
                    <div className="asis-v2-setting-desc">
                      {isUnifiedMode
                        ? isConnectedSse
                          ? 'Suscripción SSE activa sin abrir pestañas extra.'
                          : 'Reconectando con el motor único.'
                        : 'Canal local de sesión directa.'}
                    </div>
                  </div>
                  <span
                    className={`asis-v2-pill${
                      isUnifiedMode ? (isConnectedSse ? ' is-ok' : ' is-wait') : ''
                    }`}
                  >
                    {isUnifiedMode ? (isConnectedSse ? 'Conectado' : 'Reconectando') : 'Local'}
                  </span>
                </div>

                <div className="asis-v2-setting-row">
                  <div className="asis-v2-setting-copy">
                    <div className="asis-v2-setting-title">Contexto activo</div>
                    <div className="asis-v2-setting-desc asis-v2-mono">
                      {`${activeProjectName ?? 'sin proyecto'} · ${activePlanId ?? 'sin plan'}`}
                    </div>
                  </div>
                  {onRefreshPlanner && (
                    <button
                      type="button"
                      className="asis-v2-btn"
                      data-asis-refresh-planner="true"
                      onClick={onRefreshPlanner}
                    >
                      <AsisV2Icon id="iconoir-refresh" size={12} />
                      <span>Refrescar estado</span>
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
