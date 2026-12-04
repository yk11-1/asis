import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Annotation } from '@plannotator/ui/types';
import type { PlanToolMode } from '@plannotator/ui/components/Viewer';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@plannotator/ui/components/ui/dialog';
import {
  AsisV2Icon,
  type AsisV2ApprovalOption,
  type AsisV2ConflictState,
} from './types';

export interface AsisDecisionCapsuleProps {
  boundsRef?: React.RefObject<HTMLElement | null>;
  headerRef?: React.RefObject<HTMLElement | null>;
  planLabel?: string;
  planToolMode?: PlanToolMode;
  onPlanToolModeChange?: (mode: PlanToolMode) => void;
  feedbackDestination?: string;
  onCopyCheckpoint?: () => void;
  version: number;
  status?: 'waiting' | 'active' | 'approved' | 'settled';
  conflict?: AsisV2ConflictState | null;
  onAdoptLatestConflict?: () => void;
  canShowDiff?: boolean;
  isDiffActive?: boolean;
  onToggleDiff?: () => void;
  canEditMarkdown?: boolean;
  isEditingMarkdown?: boolean;
  onToggleEdit?: () => void;
  activeSkillCount?: number;
  isSkillsActive?: boolean;
  onOpenSkills?: () => void;
  annotationCount?: number;
  annotations?: Annotation[];
  onSelectAnnotation?: (id: string) => void;
  onAddQuickComment?: (text: string) => void;
  onSendWithComment?: (text: string) => boolean | Promise<boolean> | void;
  onFeedback?: () => boolean | Promise<boolean> | void;
  feedbackLabel?: string;
  feedbackTitle?: string;
  feedbackDisabled?: boolean;
  hasActiveGate?: boolean;
  onApprove?: () => void;
  approveLabel?: string;
  approveTitle?: string;
  approveDisabled?: boolean;
  approveGuard?: {
    summary: string;
    onCancel: () => void;
    onConfirm: () => void;
  };
  approvalOptions?: AsisV2ApprovalOption[];
  isSubmitting?: boolean;
  commentDraft?: string;
  onCommentDraftChange?: (draft: string) => void;
}

interface FloatingPosition {
  x: number;
  y: number;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  originLeft: number;
  originTop: number;
}

const DRAG_THRESHOLD_PX = 4;
const BOUNDS_MARGIN_PX = 6;
const DRAWER_MAX_WIDTH_PX = 340;

const PLAN_TOOLS = [
  { mode: 'feedback', label: 'Anotar', icon: 'iconoir-edit-pencil', title: 'Seleccionar texto o hacer clic para dar feedback' },
  { mode: 'interact', label: 'Cursor', icon: 'iconoir-cursor-pointer', title: 'Cursor libre: abrir desplegables, seguir enlaces y copiar texto' },
  { mode: 'highlight', label: 'Resaltar', icon: 'iconoir-palette', title: 'Resaltar texto para estudiar (local)' },
] as const;

export const AsisDecisionCapsule: React.FC<AsisDecisionCapsuleProps> = ({
  boundsRef,
  headerRef,
  planLabel,
  planToolMode = 'feedback',
  onPlanToolModeChange,
  feedbackDestination,
  onCopyCheckpoint,
  version,
  status = 'waiting',
  conflict = null,
  onAdoptLatestConflict,
  canShowDiff = false,
  isDiffActive = false,
  onToggleDiff,
  canEditMarkdown = false,
  isEditingMarkdown = false,
  onToggleEdit,
  activeSkillCount = 0,
  isSkillsActive = false,
  onOpenSkills,
  annotationCount = 0,
  annotations = [],
  onSelectAnnotation,
  onAddQuickComment,
  onSendWithComment,
  onFeedback,
  feedbackLabel = 'Feedback',
  feedbackTitle,
  feedbackDisabled = false,
  hasActiveGate = true,
  onApprove,
  approveLabel,
  approveTitle,
  approveDisabled = false,
  approveGuard,
  approvalOptions,
  isSubmitting = false,
  commentDraft: controlledDraft,
  onCommentDraftChange,
}) => {
  const wrapRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const commentBtnRef = useRef<HTMLButtonElement>(null);
  const commentInputRef = useRef<HTMLTextAreaElement>(null);
  const optionsTriggerRef = useRef<HTMLButtonElement>(null);
  const optionsMenuRef = useRef<HTMLDivElement>(null);
  const cancelApprovalRef = useRef<HTMLButtonElement>(null);

  const [floatingPos, setFloatingPos] = useState<FloatingPosition | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [opensUp, setOpensUp] = useState(false);
  const [drawerGeometry, setDrawerGeometry] = useState<{
    width?: number;
    left?: number;
    maxHeight?: number;
  }>({});
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [internalDraft, setInternalDraft] = useState('');

  const dragRef = useRef<DragState | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [confirmAdoption, setConfirmAdoption] = useState(false);
  useEffect(() => { setConfirmAdoption(false); }, [planLabel, version, conflict?.currentVersion]);
  const floatingPosRef = useRef<FloatingPosition | null>(null);
  floatingPosRef.current = floatingPos;

  const drawerId = useId();
  const optionsMenuId = useId();

  const draft = controlledDraft ?? internalDraft;
  const setDraft = useCallback(
    (next: string) => {
      if (controlledDraft === undefined) {
        setInternalDraft(next);
      }
      onCommentDraftChange?.(next);
    },
    [controlledDraft, onCommentDraftChange],
  );

  const isDetached = floatingPos !== null;
  const isConflict = conflict !== null;
  const activeApproveGuard = approveDisabled || isConflict || isSubmitting ? undefined : approveGuard;
  const cannotSendFeedback = feedbackDisabled || isSubmitting || isConflict;
  const drawerSendDisabled =
    cannotSendFeedback ||
    (!hasActiveGate
      ? !draft.trim() && annotationCount === 0
      : !draft.trim() && annotationCount === 0 && !onFeedback);

  const clampPosition = useCallback(
    (rawX: number, rawY: number): FloatingPosition => {
      const boundsEl = boundsRef?.current;
      const wrapEl = wrapRef.current;
      if (!boundsEl || !wrapEl) {
        return {
          x: Math.max(BOUNDS_MARGIN_PX, rawX),
          y: Math.max(BOUNDS_MARGIN_PX, rawY),
        };
      }
      const mainRect = boundsEl.getBoundingClientRect();
      const wrapW = wrapEl.offsetWidth || wrapEl.getBoundingClientRect().width;
      const wrapH = wrapEl.offsetHeight || wrapEl.getBoundingClientRect().height;
      const maxX = mainRect.width > 0 ? Math.max(BOUNDS_MARGIN_PX, mainRect.width - wrapW - BOUNDS_MARGIN_PX) : Number.POSITIVE_INFINITY;
      const maxY = mainRect.height > 0 ? Math.max(BOUNDS_MARGIN_PX, mainRect.height - wrapH - BOUNDS_MARGIN_PX) : Number.POSITIVE_INFINITY;
      return {
        x: Math.max(BOUNDS_MARGIN_PX, Math.min(maxX, rawX)),
        y: Math.max(BOUNDS_MARGIN_PX, Math.min(maxY, rawY)),
      };
    },
    [boundsRef],
  );

  const recomputeLayout = useCallback(() => {
    const pos = floatingPosRef.current;
    if (pos) {
      const clamped = clampPosition(pos.x, pos.y);
      if (clamped.x !== pos.x || clamped.y !== pos.y) {
        setFloatingPos(clamped);
      }
    }

    if (!drawerOpen) return;
    const boundsEl = boundsRef?.current;
    const wrapEl = wrapRef.current;
    const drawerEl = drawerRef.current;
    if (!boundsEl || !wrapEl) return;

    const mainRect = boundsEl.getBoundingClientRect();
    const capsuleRect = wrapEl.getBoundingClientRect();
    if (mainRect.width <= 0) return;

    const width = Math.max(200, Math.min(DRAWER_MAX_WIDTH_PX, mainRect.width - BOUNDS_MARGIN_PX * 2));
    const centeredLeft = capsuleRect.left + (capsuleRect.width - width) / 2;
    const clampedLeft = Math.min(
      mainRect.right - width - BOUNDS_MARGIN_PX,
      Math.max(mainRect.left + BOUNDS_MARGIN_PX, centeredLeft),
    );

    const below = mainRect.bottom - capsuleRect.bottom - 14;
    const above = capsuleRect.top - mainRect.top - 14;
    const drawerHeight = drawerEl?.scrollHeight || 200;
    const shouldOpenUp = Boolean(pos && below < drawerHeight && above > below);

    setOpensUp(shouldOpenUp);
    const nextGeometry = {
      width,
      left: clampedLeft - capsuleRect.left,
      maxHeight: Math.max(120, shouldOpenUp ? above : below),
    };
    setDrawerGeometry((prev) => prev && prev.width === nextGeometry.width && prev.left === nextGeometry.left && prev.maxHeight === nextGeometry.maxHeight ? prev : nextGeometry);
  }, [boundsRef, clampPosition, drawerOpen]);

  useLayoutEffect(() => {
    recomputeLayout();
  }, [recomputeLayout, floatingPos, drawerOpen, annotations.length]);

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => recomputeLayout());
    if (boundsRef?.current) observer.observe(boundsRef.current);
    if (headerRef?.current) observer.observe(headerRef.current);
    if (wrapRef.current) observer.observe(wrapRef.current);
    return () => observer.disconnect();
  }, [boundsRef, headerRef, recomputeLayout]);

  // Focus textarea when comment drawer opens
  useEffect(() => {
    if (drawerOpen) {
      commentInputRef.current?.focus({ preventScroll: true });
    }
  }, [drawerOpen]);

  // Close comment drawer or approval options on Escape / outside click
  useEffect(() => {
    if (activeApproveGuard || (!drawerOpen && !optionsOpen)) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (optionsOpen) {
        event.preventDefault();
        event.stopPropagation();
        setOptionsOpen(false);
        optionsTriggerRef.current?.focus();
      } else if (drawerOpen) {
        event.preventDefault();
        event.stopPropagation();
        setDrawerOpen(false);
        commentBtnRef.current?.focus();
      }
    };

    const handleClick = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (
        optionsOpen &&
        !optionsTriggerRef.current?.contains(target) &&
        !optionsMenuRef.current?.contains(target)
      ) {
        setOptionsOpen(false);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('click', handleClick);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('click', handleClick);
    };
  }, [activeApproveGuard, drawerOpen, optionsOpen]);

  const applyDragMove = useCallback(
    (clientX: number, clientY: number, pointerId: number) => {
      const active = dragRef.current;
      if (!active || active.pointerId !== pointerId) return;
      const dx = clientX - active.startX;
      const dy = clientY - active.startY;
      if (!floatingPosRef.current && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) {
        return;
      }
      const next = clampPosition(active.originLeft + dx, active.originTop + dy);
      setFloatingPos(next);
    },
    [clampPosition],
  );

  const endDrag = useCallback((pointerId: number) => {
    if (dragRef.current?.pointerId === pointerId) {
      dragRef.current = null;
      setIsDragging(false);
    }
  }, []);

  // Listen on window during drag so pointermove/pointerup work seamlessly even without native pointer capture
  useEffect(() => {
    if (!isDragging) return;
    const onWindowPointerMove = (event: PointerEvent) => {
      applyDragMove(event.clientX, event.clientY, event.pointerId);
    };
    const onWindowPointerUp = (event: PointerEvent) => {
      endDrag(event.pointerId);
    };
    window.addEventListener('pointermove', onWindowPointerMove);
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointercancel', onWindowPointerUp);
    return () => {
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerUp);
    };
  }, [applyDragMove, endDrag, isDragging]);

  const handleDragPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || dragRef.current) return;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic events in test DOMs without active pointer capture.
    }
    const wrapEl = wrapRef.current;
    const anchorEl = headerRef?.current ?? wrapEl?.parentElement;
    const capsuleRect = wrapEl?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const anchorRect = anchorEl?.getBoundingClientRect() ?? { left: 0, top: 0 };

    setIsDragging(true);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originLeft: floatingPosRef.current
        ? floatingPosRef.current.x
        : capsuleRect.left - anchorRect.left,
      originTop: floatingPosRef.current
        ? floatingPosRef.current.y
        : capsuleRect.top - anchorRect.top,
    };
  };

  const handleDragPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    applyDragMove(event.clientX, event.clientY, event.pointerId);
  };

  const handleDragPointerEnd = (event: React.PointerEvent<HTMLButtonElement>) => {
    endDrag(event.pointerId);
  };

  const handleReanchor = () => {
    dragRef.current = null;
    setIsDragging(false);
    setFloatingPos(null);
    setOpensUp(false);
    commentBtnRef.current?.focus({ preventScroll: true });
  };

  const handleAttachComment = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    onAddQuickComment?.(trimmed);
    setDraft('');
    setDrawerOpen(false);
  };

  const handleCapsuleFeedbackClick = async () => {
    if (cannotSendFeedback) return;
    if (!hasActiveGate && annotationCount === 0 && !draft.trim()) {
      setOptionsOpen(false);
      setDrawerOpen(true);
      return;
    }
    const res = onFeedback?.();
    const ok = res && typeof (res as Promise<boolean>).then === 'function' ? await res : res;
    if (ok !== false && drawerOpen) {
      setDrawerOpen(false);
    }
  };

  const handleSendDrawerFeedback = async () => {
    if (drawerSendDisabled) return;
    const trimmed = draft.trim();
    if (trimmed && onSendWithComment) {
      const res = onSendWithComment(trimmed);
      const ok = res && typeof (res as Promise<boolean>).then === 'function' ? await res : res;
      if (ok === false) return;
      if (controlledDraft === undefined) setDraft('');
      setDrawerOpen(false);
      return;
    }
    if (trimmed && onAddQuickComment) {
      onAddQuickComment(trimmed);
      setDraft('');
    }
    const res = onFeedback?.();
    const ok = res && typeof (res as Promise<boolean>).then === 'function' ? await res : res;
    if (ok === false) return;
    setDrawerOpen(false);
  };

  const resolvedApproveLabel =
    approveLabel ?? (status === 'approved' ? 'Aprobado' : `Approve v${version}`);

  const hasApprovalOptions = Boolean(approvalOptions && approvalOptions.length > 0);

  return (
    <div
      ref={wrapRef}
      className={`asis-v2-capsule-wrap${isDetached ? ' is-detached' : ''}`}
      data-asis-capsule-wrap="true"
      data-detached={String(isDetached)}
      style={
        floatingPos
          ? { left: `${floatingPos.x}px`, top: `${floatingPos.y}px` }
          : undefined
      }
    >
      <div
        className={`asis-v2-capsule${isConflict ? ' is-conflict' : ''}`}
        role="toolbar"
        aria-label="Controles de decisión del plan"
        data-asis-capsule="true"
        data-conflict={String(isConflict)}
      >
        {/* Drag Handle */}
        <button
          ref={handleRef}
          type="button"
          className="asis-v2-drag-handle"
          title="Arrastra la cápsula donde no estorbe"
          aria-label="Arrastrar cápsula de decisión"
          data-asis-capsule-drag="true"
          onPointerDown={handleDragPointerDown}
          onPointerMove={handleDragPointerMove}
          onPointerUp={handleDragPointerEnd}
          onPointerCancel={handleDragPointerEnd}
          onLostPointerCapture={handleDragPointerEnd}
        >
          <AsisV2Icon id="iconoir-more-vert" size={13} />
        </button>

        {/* Re-anchor button (visible only when detached) */}
        {isDetached && (
          <button
            type="button"
            className="asis-v2-btn asis-v2-btn-icon"
            title="Volver a anclar la cápsula"
            aria-label="Volver a anclar la cápsula"
            data-asis-capsule-dock="true"
            onClick={handleReanchor}
          >
            <AsisV2Icon id="iconoir-undo" size={12} />
          </button>
        )}

        {/* Diff toggle */}
        {onToggleDiff && <button
          type="button"
          className={`asis-v2-btn${isDiffActive ? ' is-active' : ''}`}
          aria-pressed={isDiffActive}
          disabled={!canShowDiff}
          title={
            canShowDiff
              ? 'Resaltar qué cambió en la última ronda'
              : 'Sin versión anterior para comparar'
          }
          data-asis-capsule-diff="true"
          onClick={onToggleDiff}
        >
          <AsisV2Icon id="iconoir-git-compare" size={12} />
          <span>Cambios</span>
        </button>}

        {/* Optional Markdown Edit toggle */}
        {canEditMarkdown && onToggleEdit && (
          <button
            type="button"
            className={`asis-v2-btn${isEditingMarkdown ? ' is-active' : ''}`}
            aria-pressed={isEditingMarkdown}
            title="Editar documento Markdown"
            data-asis-capsule-edit="true"
            onClick={onToggleEdit}
          >
            <AsisV2Icon id="iconoir-edit-pencil" size={12} />
            <span>Editar</span>
          </button>
        )}

        {/* Skills button */}
        <button
          type="button"
          className={`asis-v2-btn${isSkillsActive ? ' is-active' : ''}`}
          aria-label={`Skills activas (${activeSkillCount})`}
          aria-pressed={isSkillsActive}
          title="Ver skills activas en este plan"
          data-asis-capsule-skills="true"
          onClick={onOpenSkills}
        >
          <AsisV2Icon id="iconoir-spark" size={12} />
          <span>{activeSkillCount}</span>
        </button>

        {onPlanToolModeChange && (
          <div className="asis-v2-tool-switcher" data-asis-tool-switcher="true" role="group" aria-label="Modo de interacción del plan">
            {PLAN_TOOLS.map((tool) => (
              <button
                key={tool.mode}
                type="button"
                className={`asis-v2-btn${planToolMode === tool.mode ? ' is-active' : ''}`}
                data-asis-tool-mode={tool.mode}
                aria-pressed={planToolMode === tool.mode}
                title={tool.title}
                onClick={() => onPlanToolModeChange(tool.mode)}
              >
                <AsisV2Icon id={tool.icon} size={12} />
                <span>{tool.label}</span>
              </button>
            ))}
          </div>
        )}

        {/* General Comment Drawer toggle */}
        <button
          ref={commentBtnRef}
          type="button"
          className={`asis-v2-btn${drawerOpen ? ' is-active' : ''}`}
          aria-label="Comentario general"
          aria-controls={drawerId}
          aria-expanded={drawerOpen}
          title="Comentario general"
          data-asis-capsule-comment="true"
          onClick={() => {
            setOptionsOpen(false);
            setDrawerOpen((prev) => !prev);
          }}
        >
          <AsisV2Icon id="iconoir-chat-bubble" size={12} />
          <span>{annotationCount}</span>
        </button>

        <span className="asis-v2-capsule-sep" aria-hidden="true" />

        {/* Feedback button */}
        <button
          type="button"
          className="asis-v2-btn"
          title={feedbackTitle}
          disabled={cannotSendFeedback}
          data-asis-capsule-feedback="true"
          onClick={() => {
            void handleCapsuleFeedbackClick();
          }}
        >
          <AsisV2Icon id="iconoir-send" size={12} />
          <span>{feedbackLabel}</span>
        </button>

        {/* 409 Conflict Protection OR Primary Approve */}
        {isConflict && conflict ? (
          <div className="asis-v2-conflict-group" data-asis-conflict-banner="true">
            <span className="asis-v2-pill is-warn asis-v2-conflict-pill">
              <AsisV2Icon id="iconoir-warning-triangle" size={11} />
              <span>{`409 · v${conflict.currentVersion}`}</span>
            </span>
            <button
              type="button"
              className="asis-v2-btn asis-v2-btn-warn"
              data-asis-conflict-adopt="true"
              onClick={() => {
                if (annotationCount > 0 && !confirmAdoption) { setConfirmAdoption(true); return; }
                setConfirmAdoption(false);
                onAdoptLatestConflict?.();
              }}
            >
              <AsisV2Icon id="iconoir-refresh" size={12} />
              <span>{confirmAdoption ? `Tienes ${annotationCount} notas en v${version}, ¿descartar y cargar v${conflict.currentVersion}?` : `Cargar v${conflict.currentVersion}`}</span>
            </button>
          </div>
        ) : (
          <div className="asis-v2-approve-group">
            <button
              type="button"
              className={`asis-v2-btn ${
                status === 'approved' ? 'asis-v2-btn-approved' : 'asis-v2-btn-primary'
              }${hasApprovalOptions ? ' is-split-left' : ''}`}
              title={approveTitle}
              disabled={approveDisabled || isSubmitting}
              data-asis-capsule-approve="true"
              onClick={onApprove}
            >
              <AsisV2Icon
                id={status === 'approved' ? 'iconoir-check-circle' : 'iconoir-check'}
                size={12}
              />
              <span>{resolvedApproveLabel}</span>
            </button>

            {hasApprovalOptions && (
              <button
                ref={optionsTriggerRef}
                type="button"
                className="asis-v2-btn asis-v2-btn-primary is-split-right"
                aria-label="Opciones de aprobación"
                aria-expanded={optionsOpen}
                aria-controls={optionsMenuId}
                disabled={approveDisabled || isSubmitting}
                onClick={() => {
                  setDrawerOpen(false);
                  setOptionsOpen((prev) => !prev);
                }}
              >
                <AsisV2Icon id="iconoir-nav-arrow-down" size={11} />
              </button>
            )}
          </div>
        )}
      </div>

      {activeApproveGuard && (
        <Dialog
          open
          disablePointerDismissal
          onOpenChange={(open) => {
            if (!open) activeApproveGuard.onCancel();
          }}
        >
          <DialogContent
            role="alertdialog"
            hideClose
            initialFocus={cancelApprovalRef}
            className="max-w-md gap-3 p-5 transition-none"
            data-plannotator-confirm-dialog="true"
          >
            <DialogTitle className="flex items-center gap-2">
              <AsisV2Icon id="iconoir-warning-triangle" size={18} />
              Feedback sin enviar
            </DialogTitle>
            <DialogDescription>
              Tienes {activeApproveGuard.summary} sin enviar. Si apruebas ahora, el agente no recibirá ese feedback.
            </DialogDescription>
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button ref={cancelApprovalRef} type="button" className="asis-v2-btn" onClick={activeApproveGuard.onCancel}>
                Cancelar
              </button>
              <button type="button" className="asis-v2-btn" onClick={activeApproveGuard.onConfirm}>
                Aprobar sin enviar
              </button>
              <button
                type="button"
                className="asis-v2-btn asis-v2-btn-primary"
                disabled={cannotSendFeedback || !onFeedback}
                onClick={() => {
                  activeApproveGuard.onCancel();
                  void handleCapsuleFeedbackClick();
                }}
              >
                <AsisV2Icon id="iconoir-send" size={13} />
                {feedbackLabel === 'Feedback' ? 'Enviar feedback' : feedbackLabel}
              </button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Optional Approval Options Menu */}
      {optionsOpen && approvalOptions && approvalOptions.length > 0 && (
        <div
          ref={optionsMenuRef}
          id={optionsMenuId}
          className="asis-v2-approval-menu"
          role="menu"
          aria-label="Opciones de aprobación"
        >
          {approvalOptions.map((option) => (
            <button
              key={option.id}
              type="button"
              role="menuitem"
              className="asis-v2-approval-option"
              disabled={option.disabled}
              onClick={() => {
                setOptionsOpen(false);
                option.onSelect();
              }}
            >
              <span className="asis-v2-approval-option-label">{option.label}</span>
              {option.description && (
                <span className="asis-v2-approval-option-desc">{option.description}</span>
              )}
            </button>
          ))}
        </div>
      )}

      {/* Smart General Comment Drawer */}
      <div
        ref={drawerRef}
        id={drawerId}
        className={`asis-v2-comment-drawer${drawerOpen ? ' is-open' : ''}${opensUp ? ' opens-up' : ''}`}
        role="region"
        aria-label="Comentario general del plan"
        data-asis-comment-drawer="true"
        data-opens-up={String(opensUp)}
        style={
          drawerOpen
            ? {
                ...(drawerGeometry.width !== undefined ? { width: `${drawerGeometry.width}px` } : {}),
                ...(drawerGeometry.left !== undefined ? { left: `${drawerGeometry.left}px` } : {}),
                ...(drawerGeometry.maxHeight !== undefined ? { maxHeight: `${drawerGeometry.maxHeight}px` } : {}),
              }
            : undefined
        }
      >
        <div className="asis-v2-drawer-head">
          <strong className="asis-v2-drawer-title">
            <AsisV2Icon id="iconoir-chat-bubble" size={13} />
            <span className="asis-v2-truncate">
              Comentario general
              {planLabel && <> · <span data-asis-user-title="true">{planLabel}</span></>}
            </span>
          </strong>
          <button
            type="button"
            className="asis-v2-icon-btn"
            aria-label="Cerrar comentario"
            onClick={() => {
              setDrawerOpen(false);
              commentBtnRef.current?.focus();
            }}
          >
            <AsisV2Icon id="iconoir-xmark" size={13} />
          </button>
        </div>

        {annotations.length > 0 && (
          <ul className="asis-v2-drawer-annotations" aria-label="Anotaciones existentes">
            {annotations.slice(0, 6).map((ann) => (
              <li key={ann.id} className="asis-v2-drawer-ann-item">
                <button
                  type="button"
                  className="asis-v2-drawer-ann-btn"
                  onClick={() => onSelectAnnotation?.(ann.id)}
                >
                  <span className="asis-v2-mono asis-v2-drawer-ann-type">
                    {ann.type}
                  </span>
                  <span className="asis-v2-truncate">
                    {ann.text || ann.originalText || 'Anotación'}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <textarea
          ref={commentInputRef}
          className="asis-v2-comment-ta"
          value={draft}
          placeholder="Escribe tu comentario general sobre este plan sin tapar el párrafo..."
          aria-label="Escribir comentario general"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              event.stopPropagation();
              void handleSendDrawerFeedback();
            }
          }}
        />

        <div className="asis-v2-drawer-footer">
          <span className="asis-v2-mono asis-v2-drawer-hint"><AsisV2Icon id="iconoir-send" size={12} /> {feedbackDestination ?? 'Borrador de la sesión'}</span>
          {onCopyCheckpoint && <button type="button" className="asis-v2-btn" onClick={onCopyCheckpoint}><AsisV2Icon id="iconoir-copy" size={12} /> Copiar Checkpoint</button>}
          <div className="asis-v2-drawer-actions">
            <button
              type="button"
              className="asis-v2-btn"
              disabled={!draft.trim()}
              data-asis-drawer-attach="true"
              onClick={handleAttachComment}
            >
              Adjuntar
            </button>
            <button
              type="button"
              className="asis-v2-btn asis-v2-btn-primary"
              title={feedbackTitle}
              disabled={drawerSendDisabled}
              data-asis-drawer-send="true"
              onClick={() => {
                void handleSendDrawerFeedback();
              }}
            >
              <AsisV2Icon id="iconoir-send" size={12} />
              <span>Enviar feedback</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
