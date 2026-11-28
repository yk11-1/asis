import React, { useEffect, useRef } from 'react';
import { AsisV2Icon, type AsisV2GateNotification } from './types';

export interface AsisGateNotificationToastProps {
  notifications: AsisV2GateNotification[];
  enabled: boolean;
  onOpenPlan: (notificationId: string) => void;
  onDismiss: (notificationId: string) => void;
}

export interface UseAsisDesktopGateNotificationsOptions {
  notifications: AsisV2GateNotification[];
  enabled: boolean;
  selectedPlanId?: string | null;
  onOpenPlan: (notificationId: string) => void;
}

export async function requestDesktopNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }
  const notificationApi = window.Notification;
  if (!notificationApi) {
    return 'unsupported';
  }
  if (
    notificationApi.permission === 'granted' ||
    notificationApi.permission === 'denied'
  ) {
    return notificationApi.permission;
  }
  if (typeof notificationApi.requestPermission !== 'function') {
    return 'unsupported';
  }
  try {
    return await notificationApi.requestPermission();
  } catch {
    return 'denied';
  }
}

export function useAsisDesktopGateNotifications({
  notifications,
  enabled,
  selectedPlanId,
  onOpenPlan,
}: UseAsisDesktopGateNotificationsOptions): void {
  const dispatchedIdsRef = useRef<Set<string>>(new Set());
  const onOpenPlanRef = useRef(onOpenPlan);
  onOpenPlanRef.current = onOpenPlan;

  useEffect(() => {
    const activeIds = new Set(notifications.map((item) => item.id));
    for (const id of dispatchedIdsRef.current) {
      if (!activeIds.has(id)) {
        dispatchedIdsRef.current.delete(id);
      }
    }

    if (!enabled || notifications.length === 0) return;
    if (typeof document === 'undefined' || (!document.hidden && document.hasFocus())) return;
    if (typeof window === 'undefined' || !('Notification' in window)) return;

    const NotificationCtor = window.Notification;
    if (
      typeof NotificationCtor !== 'function' ||
      NotificationCtor.permission !== 'granted'
    ) {
      return;
    }

    for (const item of notifications) {
      if (!document.hidden && item.planId === selectedPlanId) continue;
      if (dispatchedIdsRef.current.has(item.id)) continue;
      dispatchedIdsRef.current.add(item.id);
      try {
        const notification = new NotificationCtor(
          `${item.projectName} · ${item.planTitle} (v${item.version})`,
          {
            body: 'Esperando feedback en Asis',
            tag: `asis-gate-${item.id}`,
          },
        );
        notification.onclick = () => {
          window.focus();
          onOpenPlanRef.current(item.id);
          notification.close();
        };
      } catch {
        // Ignore restricted browser contexts where direct Notification construction throws.
      }
    }
  }, [enabled, notifications, selectedPlanId]);
}

export const AsisGateNotificationToast: React.FC<AsisGateNotificationToastProps> = ({
  notifications,
  enabled,
  onOpenPlan,
  onDismiss,
}) => {
  if (!enabled || notifications.length === 0) return null;

  return (
    <div
      className="asis-v2-gate-toast-stack"
      role="region"
      aria-label="Notificaciones de planes"
      aria-live="polite"
      data-asis-v2-gate-toasts="true"
    >
      {notifications.slice(0, 3).map((item) => (
        <div
          key={item.id}
          className="asis-v2-gate-toast"
          role="status"
          data-asis-gate-toast={item.id}
        >
          <div className="asis-v2-gate-toast-head">
            <span className="asis-v2-gate-toast-icon" aria-hidden="true">
              <AsisV2Icon id="iconoir-bell" size={14} />
            </span>
            <div className="asis-v2-gate-toast-copy">
              <div className="asis-v2-gate-toast-title">
                {item.projectName}
                {' · '}
                <span data-asis-user-title="true">{item.planTitle}</span>
                {` (v${item.version})`}
              </div>
              <div className="asis-v2-gate-toast-sub">esperando feedback</div>
            </div>
            <button
              type="button"
              className="asis-v2-icon-btn asis-v2-gate-toast-dismiss"
              aria-label="Descartar notificación"
              data-asis-gate-toast-dismiss={item.id}
              onClick={() => onDismiss(item.id)}
            >
              <AsisV2Icon id="iconoir-xmark" size={13} />
            </button>
          </div>
          <div className="asis-v2-gate-toast-actions">
            <button
              type="button"
              className="asis-v2-btn asis-v2-btn-primary asis-v2-gate-toast-open"
              data-asis-gate-toast-open={item.id}
              onClick={() => onOpenPlan(item.id)}
            >
              <span>Ir al plan</span>
              <AsisV2Icon id="iconoir-arrow-right" size={13} />
            </button>
          </div>
        </div>
      ))}
      {notifications.length > 3 && <span className="asis-v2-pill">+{notifications.length - 3} más</span>}
    </div>
  );
};
