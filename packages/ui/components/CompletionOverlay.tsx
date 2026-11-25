import { useEffect, useRef, type ReactNode } from 'react';
import { useAutoClose } from '../hooks/useAutoClose';

export const ASIS_LIVE_RELOAD_SCROLL_KEY = 'asis:live-reload-scroll-y';
export const LIVE_SESSION_POLL_INTERVAL_MS = 750;

export interface LiveSessionSignature {
  serverSession?: string | null;
  version?: number | null;
  plan?: string | null;
}

export function saveReloadScrollPosition(getScrollY?: () => number): void {
  try {
    if (typeof window === 'undefined') return;
    const raw = getScrollY ? getScrollY() : window.scrollY;
    const scrollY = Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
    window.sessionStorage?.setItem(
      ASIS_LIVE_RELOAD_SCROLL_KEY,
      JSON.stringify({ pathname: window.location.pathname, scrollY }),
    );
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

export function consumeReloadScrollPosition(): number | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.sessionStorage?.getItem(ASIS_LIVE_RELOAD_SCROLL_KEY);
    if (!raw) return null;
    window.sessionStorage.removeItem(ASIS_LIVE_RELOAD_SCROLL_KEY);
    const parsed = JSON.parse(raw) as { pathname?: unknown; scrollY?: unknown };
    if (typeof parsed.pathname === 'string' && parsed.pathname !== window.location.pathname) {
      return null;
    }
    if (typeof parsed.scrollY === 'number' && Number.isFinite(parsed.scrollY) && parsed.scrollY >= 0) {
      return parsed.scrollY;
    }
  } catch {
    // Ignore malformed storage entries.
  }
  return null;
}

function hasSessionChanged(
  baseline: LiveSessionSignature,
  next: {
    serverSession?: unknown;
    versionInfo?: { version?: unknown } | null;
    plan?: unknown;
  } | null,
): boolean {
  if (!next || typeof next !== 'object') return false;
  if (
    baseline.serverSession &&
    typeof next.serverSession === 'string' &&
    next.serverSession.length > 0 &&
    next.serverSession !== baseline.serverSession
  ) {
    return true;
  }
  if (
    typeof baseline.version === 'number' &&
    typeof next.versionInfo?.version === 'number' &&
    next.versionInfo.version > baseline.version
  ) {
    return true;
  }
  if (
    typeof baseline.plan === 'string' &&
    typeof next.plan === 'string' &&
    next.plan !== baseline.plan
  ) {
    return true;
  }
  return false;
}

export function useLiveNextSessionReload({
  enabled,
  baseline,
  getScrollY,
  intervalMs = LIVE_SESSION_POLL_INTERVAL_MS,
}: {
  enabled: boolean;
  baseline?: LiveSessionSignature | null;
  getScrollY?: () => number;
  intervalMs?: number;
}): void {
  const baselineRef = useRef<LiveSessionSignature | null>(baseline ?? null);
  const getScrollYRef = useRef(getScrollY);
  getScrollYRef.current = getScrollY;

  useEffect(() => {
    if (enabled && baseline) {
      baselineRef.current = { ...baseline };
    } else if (!enabled) {
      baselineRef.current = null;
    }
  }, [enabled, baseline?.serverSession, baseline?.version, baseline?.plan]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let sawDisconnect = false;
    let inFlight = false;
    let capturedBaseline: LiveSessionSignature | null = baselineRef.current
      ? { ...baselineRef.current }
      : null;

    const triggerReload = () => {
      saveReloadScrollPosition(getScrollYRef.current);
      window.location.reload();
    };

    const poll = async () => {
      if (cancelled || inFlight) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      inFlight = true;
      try {
        const res = await fetch('/api/plan', { cache: 'no-store' });
        if (cancelled) return;
        if (!res.ok) {
          sawDisconnect = true;
          return;
        }
        let payload: {
          serverSession?: unknown;
          versionInfo?: { version?: unknown } | null;
          plan?: unknown;
        } | null = null;
        try {
          payload = (await res.json()) as {
            serverSession?: unknown;
            versionInfo?: { version?: unknown } | null;
            plan?: unknown;
          };
        } catch {
          payload = null;
        }
        if (cancelled) return;

        if (sawDisconnect) {
          triggerReload();
          return;
        }

        if (capturedBaseline === null) {
          capturedBaseline = {
            serverSession: typeof payload?.serverSession === 'string' ? payload.serverSession : null,
            version: typeof payload?.versionInfo?.version === 'number' ? payload.versionInfo.version : null,
            plan: typeof payload?.plan === 'string' ? payload.plan : null,
          };
          return;
        }

        if (hasSessionChanged(capturedBaseline, payload)) {
          triggerReload();
        }
      } catch {
        if (!cancelled) {
          sawDisconnect = true;
        }
      } finally {
        inFlight = false;
      }
    };

    const handleWake = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void poll();
    };

    const intervalId = setInterval(() => {
      void poll();
    }, intervalMs);

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleWake);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleWake);
    }

    return () => {
      cancelled = true;
      clearInterval(intervalId);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleWake);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', handleWake);
      }
    };
  }, [enabled, intervalMs]);
}

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------

const CheckIcon = () => (
  <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
  </svg>
);

const ChatBubbleIcon = () => (
  <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
    <path
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
    />
  </svg>
);

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface CompletionOverlayProps {
  /** `done`: the session finished with nothing sent (an annotate Done with
   *  no feedback). Neutral styling. `done` and `exited` (Close) send nothing,
   *  so neither shows the "response has been sent" line. */
  submitted: 'approved' | 'denied' | 'feedback' | 'done' | 'exited' | null | false;
  title: string;
  subtitle: string;
  agentLabel: string;
  /**
   * Optional destinations shown under the subtitle as ordinary links (opened
   * in a new tab by a real click, so no popup blocker applies) — e.g. the PR
   * a platform review was just posted to. Omitted or empty renders nothing.
   * `sameTab` opens the link in this tab instead (a shared plan's way back to
   * the issue its bot posted it on).
   */
  links?: ReadonlyArray<{ href: string; label: string; sameTab?: boolean }>;
  /**
   * Optional content in place under the done message (Plannotator's "Star the repo" card, `useStarAskDoneScreen`).
   * With it, the done block moves to the top of the screen (480 px wide) to make room, and the screen scrolls. Omitted
   * or null: the done screen is exactly as before.
   */
  footer?: ReactNode;
  /**
   * Opt-in: disables auto-close completely regardless of any persisted
   * `plannotator-auto-close` setting, hides the countdown/checkbox, and keeps
   * the tab open with Spanish copy and a manual reload button.
   */
  disableAutoClose?: boolean;
  /**
   * Opt-in: when `submitted` is `'denied'` or `'feedback'`, polls `/api/plan`
   * every 750 ms while the tab is visible (and immediately on focus/visibility
   * return) and reloads when a disconnect/reconnect OR a changed session
   * signature (`serverSession`, `versionInfo.version`, or `plan`) is observed.
   */
  autoReloadOnNextSession?: boolean;
  /** Optional baseline signature captured when feedback was sent. */
  sessionBaseline?: LiveSessionSignature | null;
}

export function CompletionOverlay({
  submitted,
  title,
  subtitle,
  agentLabel,
  links,
  footer,
  disableAutoClose = false,
  autoReloadOnNextSession = false,
  sessionBaseline = null,
}: CompletionOverlayProps) {
  const { state, enableAndStart } = useAutoClose(!disableAutoClose && !!submitted);
  const isWaitingForNextSession =
    autoReloadOnNextSession && (submitted === 'denied' || submitted === 'feedback');

  useLiveNextSessionReload({
    enabled: isWaitingForNextSession,
    baseline: sessionBaseline,
  });

  if (!submitted) return null;

  const isApproved = submitted === 'approved';
  const isFeedback = submitted === 'denied' || submitted === 'feedback';
  const isDone = submitted === 'done';
  const sentNothing = isDone || submitted === 'exited';
  const hasFooter = footer !== undefined && footer !== null && footer !== false;

  return (
    <div
      className={hasFooter
        ? 'fixed inset-0 z-[100] bg-background flex items-start justify-center overflow-y-auto pt-10 pb-8 sm:pt-[72px] sm:pb-12'
        : 'fixed inset-0 z-[100] bg-background flex items-center justify-center'}
      data-completion-state={submitted}
    >
      <div className={hasFooter ? 'text-center space-y-6 w-full max-w-[480px] px-8' : 'text-center space-y-6 max-w-md px-8'}>
        <div
          className={`mx-auto w-16 h-16 rounded-full flex items-center justify-center ${
            isApproved ? 'bg-success/20 text-success'
            : isDone ? 'bg-muted text-muted-foreground'
            : 'bg-accent/20 text-accent-text'
          }`}
        >
          {isApproved || isDone ? <CheckIcon /> : <ChatBubbleIcon />}
        </div>

        <div className="space-y-2">
          <h2 className="text-xl font-semibold text-foreground">{title}</h2>
          <p className="text-muted-foreground">{subtitle}</p>
          {links && links.length > 0 && (
            <div className="flex flex-col items-center gap-1 pt-1">
              {links.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  target={link.sameTab ? undefined : '_blank'}
                  rel="noopener noreferrer"
                  data-completion-link
                  className="text-sm font-medium text-primary underline-offset-4 hover:underline break-all"
                >
                  {link.label}
                </a>
              ))}
            </div>
          )}
        </div>

        <div className="pt-4 border-t border-border space-y-2">
          {disableAutoClose ? (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                {isFeedback
                  ? 'Tu feedback ya llegó al agente. Esta pestaña se queda abierta esperando la siguiente versión (v2).'
                  : isApproved
                    ? 'Plan aprobado. Esta pestaña permanece abierta sin cerrarse sola.'
                    : 'Esta pestaña permanece abierta sin cerrarse sola.'}
              </p>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center justify-center rounded-md border border-border bg-muted/40 px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted transition-colors"
              >
                Recargar ahora
              </button>
            </div>
          ) : state.phase === 'counting' ? (
            <>
              <p className="text-sm text-muted-foreground">
                This tab will close in <span className="text-foreground font-medium">{state.remaining}</span> second
                {state.remaining !== 1 ? 's' : ''}...
              </p>
              <p className="text-xs text-muted-foreground/60">You can change this in Settings.</p>
            </>
          ) : state.phase === 'closeFailed' ? (
            <>
              <p className="text-sm text-muted-foreground">
                Could not close this tab automatically. Please close it manually.
              </p>
              <p className="text-xs text-muted-foreground/60">
                Auto-close works when the tab is opened by {agentLabel}.
              </p>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                You can close this tab and return to <span className="text-foreground font-medium">{agentLabel}</span>.
              </p>
              {state.phase === 'prompt' ? (
                <>
                  <label className="flex items-center justify-center gap-2 cursor-pointer group">
                    <input type="checkbox" checked={false} onChange={enableAndStart} className="accent-primary" />
                    <span className="text-xs text-muted-foreground group-hover:text-foreground transition-colors">
                      Auto-close this tab after 3 seconds
                    </span>
                  </label>
                  <p className="text-xs text-muted-foreground/60">You can change the delay in Settings.</p>
                </>
              ) : sentNothing ? null : (
                <p className="text-xs text-muted-foreground/60">Your response has been sent.</p>
              )}
            </>
          )}
        </div>
        {hasFooter && footer}
      </div>
    </div>
  );
}
