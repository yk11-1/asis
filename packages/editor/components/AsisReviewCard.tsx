import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTheme } from '@plannotator/ui/components/ThemeProvider';
import type { Annotation, InputMethod, WideModeType } from '@plannotator/ui/types';
import type { VersionInfo } from '@plannotator/ui/hooks/usePlanDiff';
import type { DecisionActionId, DecisionMenuItem, DecisionSpec } from '@plannotator/ui/utils/decisionSpec';
import type { DecisionControlProps, DecisionHandler } from '@plannotator/ui/components/DecisionControl';
import type { CallbackConfig } from '@plannotator/ui/utils/callback';
import { AsisIcon } from './AsisIconSprite';
import type { ContextTreeNode } from './AsisContextTreeView';

export interface AsisDecisionBinding {
  spec: DecisionSpec;
  handlers: Record<DecisionActionId, DecisionHandler>;
  menuFooter?: DecisionControlProps['menuFooter'];
  closeTitle?: string;
}

export interface AsisReviewCardProps {
  /** 'lane' renders in right Column 3 (.asis-review-lane); 'docked-left' stacks above AsisPlanTimeline in the sticky left column; 'topbar' renders inline horizontally inside the Context Tree topbar. */
  placement?: 'lane' | 'docked-left' | 'topbar';
  isOpen: boolean;
  onClose: () => void;
  onReopen?: () => void;
  activeView: 'plan' | 'tree';
  shortScopeTitle?: string | null;
  versionInfo: VersionInfo | null;

  // Real session & submission state
  isApiMode: boolean;
  isSharedSession: boolean;
  annotateMode: boolean;
  archiveMode: boolean;
  goalSetupMode: boolean;
  documentReadOnly: boolean;
  isSubmitting: boolean;
  isExiting: boolean;
  submitted: 'approved' | 'denied' | 'done' | 'exited' | null;
  /** Optional reload trigger shown while waiting live for the next round. */
  onReloadNextRound?: () => void;

  // Decision engines
  planDecision?: AsisDecisionBinding;
  annotateDecision?: AsisDecisionBinding;
  hasFeedbackToSend?: boolean;
  onOpenDecisionComposer: (id: DecisionMenuItem['id']) => void;
  onOpenDecisionConfirm: (id: DecisionMenuItem['id']) => void;
  onAnnotateExit?: () => void;
  onSendWithComment?: (text: string, nodeAnchor: ContextTreeNode | null) => void;

  // Goal setup / Archive / Callback engines
  goalSetupCanSubmit: boolean;
  goalSetupIsSubmitting: boolean;
  goalSetupSubmitLabel: string;
  onGoalSetupSubmit: () => void;
  onGoalSetupExit: () => void;
  onArchiveDone: () => void;
  onArchiveCopy: () => void;
  callbackConfig: CallbackConfig | null;
  callbackShareUrlReady: boolean;
  onCallbackApprove: () => void;
  onCallbackFeedback: () => void;

  // Comments & AnnotationPanel
  annotations: Annotation[];
  annotationCount: number;
  selectedTreeNode: ContextTreeNode | null;
  isAnnotationPanelOpen: boolean;
  onToggleAnnotationPanel: () => void;
  onSelectAnnotation: (id: string) => void;
  onAddQuickComment: (text: string, nodeAnchor: ContextTreeNode | null) => void;
  openCommentsRequest?: { seq: number; nodeId?: string } | null;

  // Skills shortcut
  onOpenSkills: () => void;

  // Options & Pinpoint controls
  canShowDiff: boolean;
  isPlanDiffActive: boolean;
  onTogglePlanDiff: () => void;
  inputMethod: InputMethod;
  onInputMethodChange?: (method: InputMethod) => void;
  isHtmlSurface: boolean;
  htmlAnnotateArmed: boolean;
  onToggleHtmlAnnotate?: () => void;
  canRefreshHtml: boolean;
  isRefreshingHtml: boolean;
  onRefreshHtml: () => void;
  htmlLinkedDocBackTarget?: string | null;
  onHtmlLinkedDocBack?: () => void;
  canEditMarkdown: boolean;
  isEditingMarkdown: boolean;
  onEditToggle: () => void;
  canUseWideMode: boolean;
  wideModeType: WideModeType | null;
  onToggleViewMode: (type: WideModeType) => void;
  onExitWideMode?: () => void;
  onCopyDocument?: () => Promise<boolean> | boolean | void;
  onOpenExport: () => void;
  agentInstructionsEnabled: boolean;
  onCopyAgentInstructions: () => void;
  onOpenSettings: () => void;
}

type ReviewDisclosure = 'approval' | 'comments' | 'options' | null;

export const AsisReviewCard: React.FC<AsisReviewCardProps> = ({
  placement = 'lane',
  isOpen,
  onClose,
  onReopen,
  activeView,
  shortScopeTitle,
  versionInfo,
  isApiMode,
  isSharedSession,
  annotateMode,
  archiveMode,
  goalSetupMode,
  documentReadOnly,
  isSubmitting,
  isExiting,
  submitted,
  onReloadNextRound,
  planDecision,
  annotateDecision,
  hasFeedbackToSend,
  onOpenDecisionComposer,
  onOpenDecisionConfirm,
  onAnnotateExit,
  onSendWithComment,
  goalSetupCanSubmit,
  goalSetupIsSubmitting,
  goalSetupSubmitLabel,
  onGoalSetupSubmit,
  onGoalSetupExit,
  onArchiveDone,
  onArchiveCopy,
  callbackConfig,
  callbackShareUrlReady,
  onCallbackApprove,
  onCallbackFeedback,
  annotations,
  annotationCount,
  selectedTreeNode,
  isAnnotationPanelOpen,
  onToggleAnnotationPanel,
  onSelectAnnotation,
  onAddQuickComment,
  openCommentsRequest,
  onOpenSkills,
  canShowDiff,
  isPlanDiffActive,
  onTogglePlanDiff,
  inputMethod,
  onInputMethodChange,
  isHtmlSurface,
  htmlAnnotateArmed,
  onToggleHtmlAnnotate,
  canRefreshHtml,
  isRefreshingHtml,
  onRefreshHtml,
  htmlLinkedDocBackTarget,
  onHtmlLinkedDocBack,
  canEditMarkdown,
  isEditingMarkdown,
  onEditToggle,
  canUseWideMode,
  wideModeType,
  onToggleViewMode,
  onExitWideMode,
  onCopyDocument,
  onOpenExport,
  agentInstructionsEnabled,
  onCopyAgentInstructions,
  onOpenSettings,
}) => {
  const { resolvedMode, setMode } = useTheme();
  const cardRef = useRef<HTMLElement>(null);
  const commentTextareaRef = useRef<HTMLTextAreaElement>(null);
  const copyDocTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);

  const [openDisclosure, setOpenDisclosure] = useState<ReviewDisclosure>(null);
  const [commentText, setCommentText] = useState('');
  const [commentGeneralOnly, setCommentGeneralOnly] = useState(false);
  const [copiedDocument, setCopiedDocument] = useState(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyDocTimerRef.current !== null) {
        clearTimeout(copyDocTimerRef.current);
        copyDocTimerRef.current = null;
      }
    };
  }, []);

  // Open comments disclosure when requested from Context Tree ("Feedback" or node note pill)
  useEffect(() => {
    if (!openCommentsRequest) return;
    setCommentGeneralOnly(!openCommentsRequest.nodeId);
    setOpenDisclosure('comments');
    requestAnimationFrame(() => commentTextareaRef.current?.focus());
  }, [openCommentsRequest]);

  // Collapse disclosures when card closes (except inline topbar placement which stays mounted)
  useEffect(() => {
    if (!isOpen && placement !== 'topbar') setOpenDisclosure(null);
  }, [isOpen, placement]);

  // Escape (and outside click in topbar placement) closes active disclosure inside the review card
  useEffect(() => {
    if ((!isOpen && placement !== 'topbar') || !openDisclosure) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (placement === 'topbar' || cardRef.current?.contains(event.target as Node | null)) {
        setOpenDisclosure(null);
        event.preventDefault();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (placement !== 'topbar') return;
      if (cardRef.current?.contains(event.target as Node | null)) return;
      setOpenDisclosure(null);
    };
    document.addEventListener('keydown', onKeyDown);
    if (placement === 'topbar') {
      document.addEventListener('pointerdown', onPointerDown);
    }
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (placement === 'topbar') {
        document.removeEventListener('pointerdown', onPointerDown);
      }
    };
  }, [isOpen, openDisclosure, placement]);

  const busy = isSubmitting || isExiting || goalSetupIsSubmitting;
  const activeDecision = annotateMode ? annotateDecision : planDecision;
  const useCallbackMode = Boolean(callbackConfig && !isApiMode && isSharedSession);

  const scopeTitle =
    activeView === 'tree'
      ? 'Árbol'
      : archiveMode
        ? 'Archivo'
        : goalSetupMode
          ? 'Goal'
          : shortScopeTitle || 'Plan';

  const isWaitingNextRound = isApiMode && submitted === 'denied';

  const statusInfo = (() => {
    if (submitted === 'approved') return { text: '✓ Aprobado', state: 'approved' as const };
    if (isWaitingNextRound) {
      return { text: 'Feedback enviado · esperando la siguiente ronda…', state: 'changes' as const };
    }
    if (submitted === 'denied') return { text: 'Feedback enviado', state: 'changes' as const };
    if (submitted === 'done') return { text: '✓ Listo', state: 'approved' as const };
    if (submitted === 'exited') return { text: 'Cerrado', state: 'pending' as const };
    if (busy) return { text: 'Enviando…', state: 'pending' as const };
    if (annotationCount > 0) {
      return {
        text: `${annotationCount} ${annotationCount === 1 ? 'nota' : 'notas'}`,
        state: 'changes' as const,
      };
    }
    return { text: 'Pendiente', state: 'pending' as const };
  })();

  const activeAnchorNode =
    activeView === 'tree' && selectedTreeNode && !commentGeneralOnly ? selectedTreeNode : null;

  const anchorLabel = activeAnchorNode
    ? `Árbol · ${activeAnchorNode.code.split(' · ')[0]}`
    : `${activeView === 'tree' ? 'Árbol' : 'Plan'} · general`;

  const handleToggleDisclosure = (which: Exclude<ReviewDisclosure, null>) => {
    setOpenDisclosure((prev) => (prev === which ? null : which));
    if (which === 'comments') {
      requestAnimationFrame(() => commentTextareaRef.current?.focus());
    }
  };

  const handlePrimaryClick = useCallback(() => {
    if (busy) return;
    setOpenDisclosure(null);
    if (goalSetupMode) {
      if (goalSetupCanSubmit) onGoalSetupSubmit();
      return;
    }
    if (archiveMode) {
      onArchiveDone();
      return;
    }
    if (useCallbackMode) {
      if (callbackShareUrlReady) onCallbackApprove();
      return;
    }
    if (activeDecision && !activeDecision.spec.primary.muted) {
      activeDecision.handlers.primary();
    }
  }, [
    activeDecision,
    archiveMode,
    busy,
    callbackShareUrlReady,
    goalSetupCanSubmit,
    goalSetupMode,
    onArchiveDone,
    onCallbackApprove,
    onGoalSetupSubmit,
    useCallbackMode,
  ]);

  const handleDecisionMenuItem = useCallback(
    (item: DecisionMenuItem) => {
      if (busy || item.muted) return;
      setOpenDisclosure(null);
      if (item.composer) {
        onOpenDecisionComposer(item.id);
        return;
      }
      if (item.confirm) {
        onOpenDecisionConfirm(item.id);
        return;
      }
      activeDecision?.handlers[item.id]();
    },
    [activeDecision, busy, onOpenDecisionComposer, onOpenDecisionConfirm],
  );

  const handleCommentSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = commentText.trim();
    if (!trimmed || documentReadOnly) return;
    onAddQuickComment(trimmed, activeAnchorNode);
    setCommentText('');
    commentTextareaRef.current?.focus();
  };

  const primaryLabel = goalSetupMode
    ? goalSetupSubmitLabel || 'Enviar'
    : archiveMode
      ? 'Listo'
      : useCallbackMode
        ? 'Aprobar'
        : activeDecision?.spec.primary.label || 'Aprobar';

  const primaryTitle = goalSetupMode
    ? 'Enviar respuestas'
    : archiveMode
      ? 'Cerrar archivo'
      : useCallbackMode
        ? 'Aprobar y enviar al bot'
        : activeDecision?.spec.primary.title || 'Aprobar';

  const primaryDisabled =
    busy ||
    isWaitingNextRound ||
    (goalSetupMode && !goalSetupCanSubmit) ||
    (useCallbackMode && !callbackShareUrlReady) ||
    Boolean(!goalSetupMode && !archiveMode && !useCallbackMode && activeDecision?.spec.primary.muted);

  const hasApprovalDropdown =
    goalSetupMode ||
    archiveMode ||
    useCallbackMode ||
    Boolean(
      activeDecision &&
        (activeDecision.spec.items.length > 0 || activeDecision.menuFooter || (annotateMode && onAnnotateExit)),
    );

  const isSendPrimary =
    !goalSetupMode &&
    !archiveMode &&
    !useCallbackMode &&
    (activeDecision?.spec.primary.icon === 'send' || annotationCount > 0 || Boolean(hasFeedbackToSend));

  const primaryIconId = isSendPrimary ? 'iconoir-send' : 'iconoir-check';

  const canTogglePinpoint =
    !goalSetupMode &&
    !archiveMode &&
    !documentReadOnly &&
    activeView === 'plan' &&
    (isHtmlSurface ? Boolean(onToggleHtmlAnnotate) : Boolean(onInputMethodChange));

  const isPinpointActive = isHtmlSurface ? htmlAnnotateArmed : inputMethod === 'pinpoint';

  const handleTogglePinpoint = () => {
    if (isHtmlSurface) {
      onToggleHtmlAnnotate?.();
      return;
    }
    onInputMethodChange?.(inputMethod === 'pinpoint' ? 'drag' : 'pinpoint');
  };

  const handleSendFromComments = () => {
    if (busy) return;
    const trimmed = commentText.trim();
    if (trimmed && !documentReadOnly && onSendWithComment) {
      setOpenDisclosure(null);
      setCommentText('');
      onSendWithComment(trimmed, activeAnchorNode);
      return;
    }
    handlePrimaryClick();
  };

  const handleCopyDocClick = async () => {
    if (!onCopyDocument) return;
    const ok = await onCopyDocument();
    if (!isMountedRef.current) return;
    if (ok !== false) {
      setCopiedDocument(true);
      if (copyDocTimerRef.current !== null) {
        clearTimeout(copyDocTimerRef.current);
      }
      copyDocTimerRef.current = setTimeout(() => {
        copyDocTimerRef.current = null;
        if (isMountedRef.current) {
          setCopiedDocument(false);
        }
      }, 1800);
    }
  };

  const handleThemeToggle = () => {
    setMode(resolvedMode === 'light' ? 'dark' : 'light');
  };

  const recentComments = annotations.slice(-4).reverse();

  if (placement === 'topbar') {
    return (
      <div
        ref={cardRef as React.RefObject<HTMLDivElement>}
        className="asis-review-topbar"
        id="review-bar"
        data-review-placement="topbar"
        data-print-hide
        role="region"
        aria-label="Revisión contextual"
      >
        <span
          className="sr-only"
          id="review-status"
          role="status"
          data-state={statusInfo.state}
        >
          {statusInfo.text}
        </span>

        {/* Comentarios */}
        {!goalSetupMode && (
          <div className="review-topbar-slot">
            <button
              type="button"
              className="review-topbar-btn"
              id="review-comments-toggle"
              aria-label={annotationCount ? `Comentarios (${annotationCount})` : 'Comentarios'}
              title={annotationCount ? `Comentarios (${annotationCount})` : 'Comentarios'}
              aria-controls="review-comments"
              aria-expanded={openDisclosure === 'comments'}
              onClick={() => handleToggleDisclosure('comments')}
            >
              <AsisIcon id="review-chat-icon" className="ui-icon review-btn-icon" />
              <span>Comentarios</span>
              {annotationCount > 0 && (
                <span className="review-row-badge" id="review-comments-count">
                  {annotationCount}
                </span>
              )}
            </button>

            {openDisclosure === 'comments' && (
              <div className="review-disclosure review-topbar-popover" id="review-comments">
                {!documentReadOnly && (
                  <form id="review-comment-form" onSubmit={handleCommentSubmit}>
                    <div className="review-anchor-row">
                      <span className="review-comment-context" id="review-comment-context" title={anchorLabel}>
                        {anchorLabel}
                      </span>
                      {activeView === 'tree' && selectedTreeNode && (
                        <button
                          type="button"
                          className="review-link-btn"
                          id="review-comment-general"
                          onClick={() => setCommentGeneralOnly((v) => !v)}
                        >
                          {commentGeneralOnly ? 'Anclar' : 'General'}
                        </button>
                      )}
                    </div>
                    <textarea
                      ref={commentTextareaRef}
                      id="review-comment"
                      className="review-comment-textarea"
                      aria-label="Comentario"
                      aria-describedby="review-comment-context"
                      placeholder={
                        activeAnchorNode
                          ? `Nota para ${activeAnchorNode.code.split(' · ')[0]}...`
                          : 'Agregar comentario global...'
                      }
                      maxLength={1000}
                      value={commentText}
                      onChange={(e) => setCommentText(e.target.value)}
                      required
                    />
                    <div className="review-comment-actions">
                      <button
                        type="submit"
                        className="review-btn review-btn-compact"
                        title="Guarda la nota en el borrador local"
                      >
                        Agregar nota
                      </button>
                      {!goalSetupMode && !archiveMode && !useCallbackMode && (annotationCount > 0 || commentText.trim().length > 0 || Boolean(hasFeedbackToSend)) && (
                        <button
                          type="button"
                          className="review-btn review-btn-primary review-btn-compact review-btn-send-inline"
                          id="review-comments-send"
                          disabled={busy}
                          onClick={handleSendFromComments}
                        >
                          <AsisIcon id="iconoir-send" className="ui-icon review-btn-icon" />
                          <span>Enviar feedback</span>
                        </button>
                      )}
                    </div>
                    <p className="review-comment-hint">
                      Agregar nota guarda en el borrador local; usa Enviar feedback para enviarlo.
                    </p>
                  </form>
                )}

                {documentReadOnly && !goalSetupMode && !archiveMode && !useCallbackMode && (annotationCount > 0 || Boolean(hasFeedbackToSend)) && (
                  <button
                    type="button"
                    className="review-btn review-btn-primary review-btn-compact review-btn-send-inline"
                    id="review-comments-send"
                    disabled={busy}
                    onClick={handleSendFromComments}
                  >
                    <AsisIcon id="iconoir-send" className="ui-icon review-btn-icon" />
                    <span>Enviar feedback</span>
                  </button>
                )}

                <button
                  type="button"
                  className={`review-sub-btn${isAnnotationPanelOpen ? ' is-active' : ''}`}
                  id="review-open-annotation-panel"
                  onClick={onToggleAnnotationPanel}
                >
                  {isAnnotationPanelOpen
                    ? 'Ocultar panel completo'
                    : `Panel de anotaciones${annotationCount > 0 ? ` (${annotationCount})` : ''}`}
                </button>

                {recentComments.length > 0 && (
                  <ul className="review-comments-list" id="review-comments-list" aria-live="polite">
                    {recentComments.map((ann) => (
                      <li key={ann.id} className="review-comment-item">
                        <button
                          type="button"
                          className="review-comment-tag"
                          onClick={() => {
                            onSelectAnnotation(ann.id);
                            if (!isAnnotationPanelOpen) onToggleAnnotationPanel();
                          }}
                        >
                          {ann.type === 'GLOBAL_COMMENT' ? 'Global' : ann.type === 'DELETION' ? 'Eliminar' : 'Nota'}
                        </button>
                        <p className="review-comment-text">
                          {ann.text || ann.originalText || '(sin texto)'}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}

        {/* Skills */}
        <button
          type="button"
          className="review-topbar-btn"
          id="review-skills"
          aria-label="Ver skills del plan"
          title="Skills del plan"
          onClick={onOpenSkills}
        >
          <AsisIcon id="iconoir-spark" className="ui-icon review-btn-icon" />
          <span>Skills</span>
        </button>

        {/* Opciones (···) */}
        <div className="review-topbar-slot">
          <button
            type="button"
            className="review-topbar-btn review-topbar-btn-icon"
            id="review-options-toggle"
            aria-label="Opciones"
            title="Opciones"
            aria-controls="review-options"
            aria-expanded={openDisclosure === 'options'}
            onClick={() => handleToggleDisclosure('options')}
          >
            <AsisIcon id="review-options-icon" className="ui-icon review-btn-icon" />
          </button>

          {openDisclosure === 'options' && (
            <div className="review-disclosure review-topbar-popover" id="review-options">
              <button
                type="button"
                className="review-sub-btn"
                id="mode-toggle"
                onClick={handleThemeToggle}
              >
                Tema <span id="mode-lbl">{resolvedMode === 'light' ? 'oscuro' : 'blanco'}</span>
              </button>

              {canShowDiff && (
                <button
                  type="button"
                  className={`review-sub-btn${isPlanDiffActive ? ' is-active' : ''}`}
                  id="review-toggle-diff"
                  onClick={onTogglePlanDiff}
                >
                  {isPlanDiffActive ? 'Ocultar cambios' : 'Show changes'}
                </button>
              )}

              {canUseWideMode && (
                <button
                  type="button"
                  className={`review-sub-btn${wideModeType === 'focus' ? ' is-active' : ''}`}
                  onClick={() => {
                    setOpenDisclosure(null);
                    onToggleViewMode('focus');
                  }}
                >
                  {wideModeType === 'focus' ? 'Salir de foco' : 'Foco'}
                </button>
              )}

              {onCopyDocument && (
                <button
                  type="button"
                  className="review-sub-btn"
                  id="review-copy-document"
                  onClick={() => { void handleCopyDocClick(); }}
                >
                  {copiedDocument ? '✓ Documento copiado' : 'Copiar documento'}
                </button>
              )}

              <button
                type="button"
                className="review-sub-btn"
                id="review-export"
                onClick={() => {
                  setOpenDisclosure(null);
                  onOpenExport();
                }}
              >
                Exportar / Compartir
              </button>

              {agentInstructionsEnabled && (
                <button
                  type="button"
                  className="review-sub-btn"
                  id="review-copy-instructions"
                  onClick={() => {
                    setOpenDisclosure(null);
                    onCopyAgentInstructions();
                  }}
                >
                  Copiar instrucciones
                </button>
              )}

              <button
                type="button"
                className="review-sub-btn"
                id="review-settings"
                onClick={() => {
                  setOpenDisclosure(null);
                  onOpenSettings();
                }}
              >
                Ajustes
              </button>
            </div>
          )}
        </div>

        {/* Primary Approve Split Button (Papel Puro #0a0a0a) */}
        <div className="review-topbar-slot review-topbar-approval">
          <div className="review-approval-actions">
            <button
              type="button"
              className={`review-btn review-btn-primary review-approve-btn${hasApprovalDropdown ? '' : ' is-solo'}`}
              id="review-approve"
              title={primaryTitle}
              aria-describedby="review-status"
              disabled={primaryDisabled}
              onClick={handlePrimaryClick}
            >
              <AsisIcon id={primaryIconId} className="ui-icon review-btn-icon" />
              <span id="review-approve-lbl">{primaryLabel}</span>
            </button>

            {hasApprovalDropdown && (
              <button
                type="button"
                className="review-btn review-btn-primary review-approval-menu review-topbar-approval-caret"
                id="review-approval-toggle"
                aria-label="Opciones de aprobación"
                title="Más acciones de decisión"
                aria-controls="review-approval"
                aria-expanded={openDisclosure === 'approval'}
                disabled={busy}
                onClick={() => handleToggleDisclosure('approval')}
              >
                <AsisIcon id="iconoir-nav-arrow-down" className="ui-icon review-btn-icon" />
              </button>
            )}
          </div>

          {openDisclosure === 'approval' && hasApprovalDropdown && (
            <div className="review-disclosure review-topbar-popover" id="review-approval">
              {goalSetupMode && (
                <button
                  type="button"
                  className="review-sub-btn"
                  onClick={() => {
                    setOpenDisclosure(null);
                    onGoalSetupExit();
                  }}
                >
                  Salir sin enviar
                </button>
              )}

              {archiveMode && (
                <button
                  type="button"
                  className="review-sub-btn"
                  onClick={() => {
                    setOpenDisclosure(null);
                    onArchiveCopy();
                  }}
                >
                  Copiar plan
                </button>
              )}

              {useCallbackMode && (
                <button
                  type="button"
                  className="review-sub-btn"
                  disabled={busy || !callbackShareUrlReady}
                  onClick={() => {
                    setOpenDisclosure(null);
                    onCallbackFeedback();
                  }}
                >
                  Enviar feedback
                </button>
              )}

              {!goalSetupMode && !archiveMode && !useCallbackMode && activeDecision && (
                <>
                  {activeDecision.spec.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="review-sub-btn"
                      data-review-action={item.id}
                      disabled={busy || item.muted}
                      title={item.subtitle}
                      onClick={() => handleDecisionMenuItem(item)}
                    >
                      <span>{item.label}</span>
                      {item.subtitle && (
                        <span className="review-sub-desc">{item.subtitle}</span>
                      )}
                    </button>
                  ))}

                  {activeDecision.menuFooter && (
                    <div className="pt-1 border-t border-border/60">
                      {typeof activeDecision.menuFooter === 'function'
                        ? activeDecision.menuFooter({
                            closeMenu: () => setOpenDisclosure(null),
                          })
                        : activeDecision.menuFooter}
                    </div>
                  )}

                  {annotateMode && onAnnotateExit && (
                    <button
                      type="button"
                      className="review-sub-btn"
                      data-review-action="annotate-exit"
                      title={activeDecision.closeTitle || 'Cerrar sin enviar'}
                      onClick={() => {
                        setOpenDisclosure(null);
                        onAnnotateExit();
                      }}
                    >
                      Cerrar sin enviar
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  const isDockedLeft = placement === 'docked-left';

  if (!isOpen) {
    if (isDockedLeft || wideModeType === null) return null;
    return (
      <div className="asis-review-lane is-wide-pill-lane" data-review-placement="lane" data-print-hide>
        <div className="asis-wide-pill" id="review-wide-pill" role="region" aria-label="Controles de foco">
          <button
            type="button"
            className="review-btn review-btn-primary asis-wide-pill-primary"
            id="review-wide-primary"
            title={primaryTitle}
            disabled={primaryDisabled}
            onClick={handlePrimaryClick}
          >
            <AsisIcon id={primaryIconId} className="ui-icon review-btn-icon" />
            <span>{primaryLabel}</span>
          </button>
          <button
            type="button"
            className="review-btn asis-wide-pill-btn"
            id="review-exit-wide"
            onClick={() => (onExitWideMode ? onExitWideMode() : onToggleViewMode(wideModeType))}
          >
            {wideModeType === 'focus' ? 'Salir de foco' : 'Salir de ancho'}
          </button>
          {onReopen && (
            <button
              type="button"
              className="icon-btn asis-wide-pill-reopen"
              id="review-open"
              aria-label="Abrir revisión"
              title="Abrir tarjeta de revisión"
              onClick={onReopen}
            >
              <AsisIcon id="iconoir-check-circle" />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className={isDockedLeft ? 'asis-review-docked' : 'asis-review-lane'}
      data-review-placement={placement}
      data-print-hide
    >
      <aside
        ref={cardRef}
        className={`review-bar${isDockedLeft ? ' is-docked' : ''}`}
        id="review-bar"
        aria-label="Revisión contextual"
      >
        <div className="review-head">
          <div className="review-ident">
            <div className="review-name">
              <strong id="review-scope-title">{scopeTitle}</strong>
              {versionInfo && (
                <span className="review-version">v{versionInfo.version}</span>
              )}
            </div>
            <p
              className="review-status"
              id="review-status"
              role="status"
              data-state={statusInfo.state}
            >
              {statusInfo.text}
            </p>
          </div>
          <button
            type="button"
            className="icon-btn review-close"
            id="review-close"
            aria-label="Cerrar revisión"
            title="Cerrar"
            aria-controls="review-bar"
            onClick={onClose}
          >
            <AsisIcon id="iconoir-xmark" />
          </button>
        </div>

        <div className="review-body">
          {isWaitingNextRound && (
            <div className="review-live-wait" data-asis-card-live-wait="true">
              <button
                type="button"
                className="review-sub-btn review-live-wait-reload"
                id="review-reload-now"
                onClick={() => (onReloadNextRound ? onReloadNextRound() : window.location.reload())}
              >
                Recargar ahora
              </button>
            </div>
          )}
          <div className="review-list">
            {/* Primary Decision + Menu */}
            <div className="review-item review-item-approval">
              <div className="review-row-approval">
                <div className="review-approval-actions">
                  <button
                    type="button"
                    className={`review-btn review-btn-primary review-approve-btn${hasApprovalDropdown ? '' : ' is-solo'}`}
                    id="review-approve"
                    title={primaryTitle}
                    aria-describedby="review-status"
                    disabled={primaryDisabled}
                    onClick={handlePrimaryClick}
                  >
                    <AsisIcon id={primaryIconId} className="ui-icon review-btn-icon" />
                    <span id="review-approve-lbl">{primaryLabel}</span>
                  </button>

                  {hasApprovalDropdown && (
                    <button
                      type="button"
                      className="review-btn review-approval-menu"
                      id="review-approval-toggle"
                      aria-label="Opciones de aprobación"
                      title="Más acciones de decisión"
                      aria-controls="review-approval"
                      aria-expanded={openDisclosure === 'approval'}
                      disabled={busy}
                      onClick={() => handleToggleDisclosure('approval')}
                    >
                      <AsisIcon id="iconoir-nav-arrow-down" className="ui-icon review-btn-icon" />
                    </button>
                  )}
                </div>
              </div>

              {openDisclosure === 'approval' && hasApprovalDropdown && (
                <div className="review-disclosure" id="review-approval">
                  {goalSetupMode && (
                    <button
                      type="button"
                      className="review-sub-btn"
                      onClick={() => {
                        setOpenDisclosure(null);
                        onGoalSetupExit();
                      }}
                    >
                      Salir sin enviar
                    </button>
                  )}

                  {archiveMode && (
                    <button
                      type="button"
                      className="review-sub-btn"
                      onClick={() => {
                        setOpenDisclosure(null);
                        onArchiveCopy();
                      }}
                    >
                      Copiar plan
                    </button>
                  )}

                  {useCallbackMode && (
                    <button
                      type="button"
                      className="review-sub-btn"
                      disabled={busy || !callbackShareUrlReady}
                      onClick={() => {
                        setOpenDisclosure(null);
                        onCallbackFeedback();
                      }}
                    >
                      Enviar feedback
                    </button>
                  )}

                  {!goalSetupMode && !archiveMode && !useCallbackMode && activeDecision && (
                    <>
                      {activeDecision.spec.items.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className="review-sub-btn"
                          data-review-action={item.id}
                          disabled={busy || item.muted}
                          title={item.subtitle}
                          onClick={() => handleDecisionMenuItem(item)}
                        >
                          <span>{item.label}</span>
                          {item.subtitle && (
                            <span className="review-sub-desc">{item.subtitle}</span>
                          )}
                        </button>
                      ))}

                      {activeDecision.menuFooter && (
                        <div className="pt-1 border-t border-border/60">
                          {typeof activeDecision.menuFooter === 'function'
                            ? activeDecision.menuFooter({
                                closeMenu: () => setOpenDisclosure(null),
                              })
                            : activeDecision.menuFooter}
                        </div>
                      )}

                      {annotateMode && onAnnotateExit && (
                        <button
                          type="button"
                          className="review-sub-btn"
                          data-review-action="annotate-exit"
                          title={activeDecision.closeTitle || 'Cerrar sin enviar'}
                          onClick={() => {
                            setOpenDisclosure(null);
                            onAnnotateExit();
                          }}
                        >
                          Cerrar sin enviar
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            {wideModeType !== null && (
              <div className="review-item">
                <button
                  type="button"
                  className="review-sub-btn review-exit-wide-btn"
                  id="review-exit-wide"
                  onClick={() => (onExitWideMode ? onExitWideMode() : onToggleViewMode(wideModeType))}
                >
                  {wideModeType === 'focus' ? 'Salir de foco' : 'Salir de ancho'}
                </button>
              </div>
            )}

            {/* Row: Cruz de feedback (Pinpoint) */}
            {canTogglePinpoint && (
              <div className="review-item">
                <button
                  type="button"
                  className={`review-row-btn review-pinpoint-btn${isPinpointActive ? ' is-pinpoint-on' : ''}`}
                  id="review-pinpoint-toggle"
                  aria-pressed={isPinpointActive}
                  aria-label={isPinpointActive ? 'Cruz de feedback activa' : isHtmlSurface ? 'Modo navegar' : 'Modo seleccionar'}
                  title={
                    isHtmlSurface
                      ? isPinpointActive
                        ? 'Cruz activa: clic en un elemento del HTML para comentar (clic aquí para navegar)'
                        : 'Modo navegar: clic aquí para activar la cruz de feedback'
                      : isPinpointActive
                        ? 'Cruz activa: clic en un bloque para comentar (clic aquí para seleccionar texto)'
                        : 'Modo seleccionar texto: clic aquí para activar la cruz de feedback'
                  }
                  onClick={handleTogglePinpoint}
                >
                  <AsisIcon id="iconoir-crosshair" className="ui-icon review-row-icon" />
                  <span className="review-row-label">
                    {isPinpointActive ? 'Cruz activa' : isHtmlSurface ? 'Navegar' : 'Seleccionar'}
                  </span>
                  <span className={`review-row-badge${isPinpointActive ? ' is-active' : ''}`} id="review-pinpoint-state">
                    {isPinpointActive ? 'ON' : 'OFF'}
                  </span>
                </button>
              </div>
            )}

            {/* Row: Comentarios */}
            {!goalSetupMode && (
              <div className="review-item">
                <button
                  type="button"
                  className="review-row-btn"
                  id="review-comments-toggle"
                  aria-label={annotationCount ? `Comentarios (${annotationCount})` : 'Comentarios'}
                  title={annotationCount ? `Comentarios (${annotationCount})` : 'Comentarios'}
                  aria-controls="review-comments"
                  aria-expanded={openDisclosure === 'comments'}
                  onClick={() => handleToggleDisclosure('comments')}
                >
                  <AsisIcon id="review-chat-icon" className="ui-icon review-row-icon" />
                  <span className="review-row-label">Comentarios</span>
                  {annotationCount > 0 && (
                    <span className="review-row-badge" id="review-comments-count">
                      {annotationCount}
                    </span>
                  )}
                  <AsisIcon id="iconoir-nav-arrow-right" className="ui-icon review-row-chev" />
                </button>

                {openDisclosure === 'comments' && (
                  <div className="review-disclosure" id="review-comments">
                    {!documentReadOnly && (
                      <form id="review-comment-form" onSubmit={handleCommentSubmit}>
                        <div className="review-anchor-row">
                          <span className="review-comment-context" id="review-comment-context" title={anchorLabel}>
                            {anchorLabel}
                          </span>
                          {activeView === 'tree' && selectedTreeNode && (
                            <button
                              type="button"
                              className="review-link-btn"
                              id="review-comment-general"
                              onClick={() => setCommentGeneralOnly((v) => !v)}
                            >
                              {commentGeneralOnly ? 'Anclar' : 'General'}
                            </button>
                          )}
                        </div>
                        <textarea
                          ref={commentTextareaRef}
                          id="review-comment"
                          className="review-comment-textarea"
                          aria-label="Comentario"
                          aria-describedby="review-comment-context"
                          placeholder={
                            activeAnchorNode
                              ? `Nota para ${activeAnchorNode.code.split(' · ')[0]}...`
                              : 'Agregar comentario global...'
                          }
                          maxLength={1000}
                          value={commentText}
                          onChange={(e) => setCommentText(e.target.value)}
                          required
                        />
                        <div className="review-comment-actions">
                          <button
                            type="submit"
                            className="review-btn review-btn-compact"
                            title="Guarda la nota en el borrador local"
                          >
                            Agregar nota
                          </button>
                          {!goalSetupMode && !archiveMode && !useCallbackMode && (annotationCount > 0 || commentText.trim().length > 0 || Boolean(hasFeedbackToSend)) && (
                            <button
                              type="button"
                              className="review-btn review-btn-primary review-btn-compact review-btn-send-inline"
                              id="review-comments-send"
                              disabled={busy}
                              onClick={handleSendFromComments}
                            >
                              <AsisIcon id="iconoir-send" className="ui-icon review-btn-icon" />
                              <span>Enviar feedback</span>
                            </button>
                          )}
                        </div>
                        <p className="review-comment-hint">
                          Agregar nota guarda en el borrador local; usa Enviar feedback para enviarlo.
                        </p>
                      </form>
                    )}

                    {documentReadOnly && !goalSetupMode && !archiveMode && !useCallbackMode && (annotationCount > 0 || Boolean(hasFeedbackToSend)) && (
                      <button
                        type="button"
                        className="review-btn review-btn-primary review-btn-compact review-btn-send-inline"
                        id="review-comments-send"
                        disabled={busy}
                        onClick={handleSendFromComments}
                      >
                        <AsisIcon id="iconoir-send" className="ui-icon review-btn-icon" />
                        <span>Enviar feedback</span>
                      </button>
                    )}

                    <button
                      type="button"
                      className={`review-sub-btn${isAnnotationPanelOpen ? ' is-active' : ''}`}
                      id="review-open-annotation-panel"
                      onClick={onToggleAnnotationPanel}
                    >
                      {isAnnotationPanelOpen
                        ? 'Ocultar panel completo'
                        : `Panel de anotaciones${annotationCount > 0 ? ` (${annotationCount})` : ''}`}
                    </button>

                    {recentComments.length > 0 && (
                      <ul className="review-comments-list" id="review-comments-list" aria-live="polite">
                        {recentComments.map((ann) => (
                          <li key={ann.id} className="review-comment-item">
                            <button
                              type="button"
                              className="review-comment-tag"
                              onClick={() => {
                                onSelectAnnotation(ann.id);
                                if (!isAnnotationPanelOpen) onToggleAnnotationPanel();
                              }}
                            >
                              {ann.type === 'GLOBAL_COMMENT' ? 'Global' : ann.type === 'DELETION' ? 'Eliminar' : 'Nota'}
                            </button>
                            <p className="review-comment-text">
                              {ann.text || ann.originalText || '(sin texto)'}
                            </p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Row: Skills */}
            <div className="review-item">
              <button
                type="button"
                className="review-row-btn"
                id="review-skills"
                aria-label="Ver skills del plan"
                title="Skills del plan"
                onClick={onOpenSkills}
              >
                <AsisIcon id="iconoir-spark" className="ui-icon review-row-icon" />
                <span className="review-row-label">Skills</span>
                <AsisIcon id="iconoir-arrow-right" className="ui-icon review-row-chev" />
              </button>
            </div>

            {/* Row: Opciones */}
            <div className="review-item">
              <button
                type="button"
                className="review-row-btn"
                id="review-options-toggle"
                aria-label="Opciones"
                title="Opciones"
                aria-controls="review-options"
                aria-expanded={openDisclosure === 'options'}
                onClick={() => handleToggleDisclosure('options')}
              >
                <AsisIcon id="review-options-icon" className="ui-icon review-row-icon" />
                <span className="review-row-label">Opciones</span>
                <AsisIcon id="iconoir-nav-arrow-right" className="ui-icon review-row-chev" />
              </button>

              {openDisclosure === 'options' && (
                <div className="review-disclosure" id="review-options">
                  <button
                    type="button"
                    className="review-sub-btn"
                    id="mode-toggle"
                    onClick={handleThemeToggle}
                  >
                    Tema <span id="mode-lbl">{resolvedMode === 'light' ? 'oscuro' : 'blanco'}</span>
                  </button>

                  {canShowDiff && (
                    <button
                      type="button"
                      className={`review-sub-btn${isPlanDiffActive ? ' is-active' : ''}`}
                      id="review-toggle-diff"
                      onClick={onTogglePlanDiff}
                    >
                      {isPlanDiffActive ? 'Ocultar cambios' : 'Show changes'}
                    </button>
                  )}

                  {isHtmlSurface && !documentReadOnly && onToggleHtmlAnnotate && (
                    <button
                      type="button"
                      className={`review-sub-btn${htmlAnnotateArmed ? ' is-active' : ''}`}
                      id="review-html-annotate"
                      onClick={onToggleHtmlAnnotate}
                    >
                      {htmlAnnotateArmed ? 'Modo: Anotar' : 'Modo: Interactuar'}
                    </button>
                  )}

                  {isHtmlSurface && canRefreshHtml && (
                    <button
                      type="button"
                      className="review-sub-btn"
                      id="review-html-refresh"
                      disabled={isRefreshingHtml}
                      onClick={onRefreshHtml}
                    >
                      {isRefreshingHtml ? 'Refrescando…' : 'Refrescar HTML'}
                    </button>
                  )}

                  {isHtmlSurface && htmlLinkedDocBackTarget && onHtmlLinkedDocBack && (
                    <button
                      type="button"
                      className="review-sub-btn"
                      id="review-html-back"
                      onClick={onHtmlLinkedDocBack}
                    >
                      ← {htmlLinkedDocBackTarget}
                    </button>
                  )}

                  {canEditMarkdown && !isPlanDiffActive && !archiveMode && !isHtmlSurface && (
                    <button
                      type="button"
                      className={`review-sub-btn${isEditingMarkdown ? ' is-active' : ''}`}
                      id="review-edit-toggle"
                      onClick={() => {
                        setOpenDisclosure(null);
                        onEditToggle();
                      }}
                    >
                      {isEditingMarkdown ? 'Terminar edición' : 'Editar'}
                    </button>
                  )}

                  {canUseWideMode && (
                    <>
                      {!isHtmlSurface && (
                        <button
                          type="button"
                          className={`review-sub-btn${wideModeType === 'wide' ? ' is-active' : ''}`}
                          onClick={() => {
                            setOpenDisclosure(null);
                            onToggleViewMode('wide');
                          }}
                        >
                          Ancho
                        </button>
                      )}
                      <button
                        type="button"
                        className={`review-sub-btn${wideModeType === 'focus' ? ' is-active' : ''}`}
                        onClick={() => {
                          setOpenDisclosure(null);
                          onToggleViewMode('focus');
                        }}
                      >
                        Foco
                      </button>
                    </>
                  )}

                  {onCopyDocument && (
                    <button
                      type="button"
                      className="review-sub-btn"
                      id="review-copy-document"
                      onClick={() => { void handleCopyDocClick(); }}
                    >
                      {copiedDocument ? '✓ Documento copiado' : 'Copiar documento'}
                    </button>
                  )}

                  <button
                    type="button"
                    className="review-sub-btn"
                    id="review-export"
                    onClick={() => {
                      setOpenDisclosure(null);
                      onOpenExport();
                    }}
                  >
                    Exportar / Compartir
                  </button>

                  {agentInstructionsEnabled && (
                    <button
                      type="button"
                      className="review-sub-btn"
                      id="review-copy-instructions"
                      onClick={() => {
                        setOpenDisclosure(null);
                        onCopyAgentInstructions();
                      }}
                    >
                      Copiar instrucciones
                    </button>
                  )}

                  <button
                    type="button"
                    className="review-sub-btn"
                    id="review-settings"
                    onClick={() => {
                      setOpenDisclosure(null);
                      onOpenSettings();
                    }}
                  >
                    Ajustes
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </aside>
    </div>
  );
};
