/**
 * Remote session detection and port configuration
 *
 * Environment variables:
 *   PLANNOTATOR_REMOTE - Set to "1"/"true" to force remote, "0"/"false" to force local
 *   PLANNOTATOR_PORT   - Fixed port or inclusive range (default: random locally, 19432 for remote)
 *
 * Legacy (still supported): SSH_TTY, SSH_CONNECTION
 */

import { createHash } from "node:crypto";
import { parsePortSelection } from "@plannotator/shared/port-range";
import { getAsisEnv, loadConfig, resolveLocalUrlHostname } from "@plannotator/shared/config";
import { resolveAdvertisedSessionUrl } from "@plannotator/shared/advertised-url";

const DEFAULT_REMOTE_PORT = 19432;
const LOOPBACK_HOST = "127.0.0.1";
const MAX_FIXED_PORT_RETRIES = 5;
const PORT_RETRY_DELAY_MS = 500;
const DETERMINISTIC_LOCAL_PORT_MIN = 21000;
const DETERMINISTIC_LOCAL_PORT_SPAN = 5000; // 21000..25999 inclusive
const DETERMINISTIC_PORT_FALLBACK_COUNT = 8;

export interface StartServerPortOptions {
  /**
   * Optional preferred local port (e.g. derived deterministically from a file's
   * canonical path) used only when no explicit ASIS_PORT/PLANNOTATOR_PORT is
   * configured and the session is local. Falls back cleanly on EADDRINUSE.
   */
  preferredLocalPort?: number;
}

/**
 * Derive a stable local port in [21000, 25999] from a canonical path so
 * reopening the same document across rounds stays on the same localhost URL.
 */
export function deriveDeterministicLocalPort(canonicalPath: string): number {
  const digest = createHash("sha256").update(canonicalPath).digest();
  const offset = digest.readUInt32BE(0) % DETERMINISTIC_LOCAL_PORT_SPAN;
  return DETERMINISTIC_LOCAL_PORT_MIN + offset;
}

function isLoopbackIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();
  return (
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "::ffff:127.0.0.1"
  );
}

function hasLocalGuiDisplay(): boolean {
  return Boolean(process.env.WAYLAND_DISPLAY?.trim() || process.env.DISPLAY?.trim());
}

function isLoopbackSshConnection(sshConnection: string | undefined): boolean {
  if (!sshConnection) return false;
  const parts = sshConnection.trim().split(/\s+/);
  if (parts.length === 0 || !parts[0]) return false;
  if (parts.length >= 3) {
    return isLoopbackIp(parts[0]) && isLoopbackIp(parts[2]);
  }
  return isLoopbackIp(parts[0]);
}

function hasRemoteSshSignal(): boolean {
  if (process.env.SSH_TTY) {
    return true;
  }
  const sshConnection = process.env.SSH_CONNECTION;
  if (!sshConnection) {
    return false;
  }
  // Local shells spawned by desktop hosts (e.g. T3 Code) inject a loopback-only
  // SSH_CONNECTION ("127.0.0.1 0 127.0.0.1 0") alongside WAYLAND_DISPLAY /
  // DISPLAY. Do not misclassify those local GUI shells as remote SSH sessions.
  if (hasLocalGuiDisplay() && isLoopbackSshConnection(sshConnection)) {
    return false;
  }
  return true;
}

/** Return whether a runtime listen failure represents an occupied address. */
export function isAddressInUseError(err: unknown): boolean {
  return err instanceof Error && (
    (err as NodeJS.ErrnoException).code === "EADDRINUSE" ||
    err.message.includes("EADDRINUSE")
  );
}

/**
 * Every configured port is taken. `message` keeps the historical text (Pi's
 * self-preemption and tests match it); `cliMessage` is the one line a CLI
 * prints instead of a stack trace.
 */
export class PortInUseError extends Error {
  constructor(
    message: string,
    readonly port: number,
    /** The configured range, when PLANNOTATOR_PORT names one. */
    readonly range: readonly [number, number] | null,
    /** True when the port came from PLANNOTATOR_PORT, false for the remote-mode default. */
    readonly fromEnv: boolean,
  ) {
    super(message);
    this.name = "PortInUseError";
  }

  get cliMessage(): string {
    if (this.range) {
      return `Asis: every port in ASIS_PORT/PLANNOTATOR_PORT ${this.range[0]}-${this.range[1]} is already in use, most likely by other Asis sessions. Finish or close one, or widen the range.`;
    }
    const what = this.fromEnv
      ? `port ${this.port} (ASIS_PORT/PLANNOTATOR_PORT)`
      : `port ${this.port}`;
    const why = this.fromEnv ? "" : " (remote mode uses a fixed port so it can be forwarded)";
    return `Asis: ${what} is already in use, most likely by another Asis session${why}. Finish or close that session, or set ASIS_PORT (or PLANNOTATOR_PORT) to a different port.`;
  }
}

function getRemoteOverride(): boolean | null {
  const remote = getAsisEnv("REMOTE");
  if (remote === undefined) {
    return null;
  }

  if (remote === "1" || remote?.toLowerCase() === "true") {
    return true;
  }

  if (remote === "0" || remote?.toLowerCase() === "false") {
    return false;
  }

  return null;
}

/**
 * Check if running in a remote session (SSH, devcontainer, etc.)
 */
export function isRemoteSession(): boolean {
  const remoteOverride = getRemoteOverride();
  if (remoteOverride !== null) {
    return remoteOverride;
  }

  // Legacy: SSH_TTY/SSH_CONNECTION (deprecated, silent)
  if (hasRemoteSshSignal()) {
    return true;
  }

  return false;
}

/**
 * Remote mode that only SSH turned on (`PLANNOTATOR_REMOTE` unset, `SSH_TTY`
 * or `SSH_CONNECTION` set). The server binds and advertises exactly as in any
 * remote mode, but a request that comes over loopback (the person's own SSH
 * tunnel, or a browser on that machine) is answered as in a local session:
 * `isSshTunnelRequest` in this-machine.ts. `PLANNOTATOR_REMOTE=1` keeps
 * remote mode whole (a proxy on this machine also arrives over loopback).
 */
export function isSshDetectedRemote(): boolean {
  return getRemoteOverride() === null && hasRemoteSshSignal();
}

/**
 * Get the server ports to try, in order.
 */
export function getServerPorts(): number[] {
  return getServerPortConfiguration().ports;
}

function getServerPortConfiguration(): {
  ports: number[];
  isRange: boolean;
} {
  const envPort = getAsisEnv("PORT");
  if (envPort) {
    const parsed = parsePortSelection(envPort);
    if (parsed) {
      return { ports: parsed.ports, isRange: parsed.kind === "range" };
    }
    console.error(
      `[Asis] Warning: Invalid ASIS_PORT/PLANNOTATOR_PORT "${envPort}", using default`
    );
  }

  // Remote sessions use fixed port for port forwarding; local uses random
  return {
    ports: [isRemoteSession() ? DEFAULT_REMOTE_PORT : 0],
    isRange: false,
  };
}

/**
 * Get the first configured server port.
 */
export function getServerPort(): number {
  return getServerPorts()[0];
}

/**
 * Start a Bun server on the first available configured port.
 *
 * Bounded ranges advance immediately after EADDRINUSE. A fixed port retains
 * the existing five-attempt retry behavior for transient conflicts.
 */
export async function startBunServerOnAvailablePort<TServer>(
  startServer: (port: number) => TServer,
  options?: StartServerPortOptions,
): Promise<TServer> {
  const { ports: configuredPorts, isRange } = getServerPortConfiguration();
  const configuredPort = getAsisEnv("PORT");
  const fromEnv = Boolean(configuredPort && parsePortSelection(configuredPort));

  const preferredLocalPort = options?.preferredLocalPort;
  if (
    !fromEnv &&
    !isRemoteSession() &&
    typeof preferredLocalPort === "number" &&
    Number.isInteger(preferredLocalPort) &&
    preferredLocalPort >= 1 &&
    preferredLocalPort <= 65535
  ) {
    const candidates: number[] = [];
    for (let step = 0; step < DETERMINISTIC_PORT_FALLBACK_COUNT; step += 1) {
      const candidate =
        preferredLocalPort >= DETERMINISTIC_LOCAL_PORT_MIN &&
        preferredLocalPort < DETERMINISTIC_LOCAL_PORT_MIN + DETERMINISTIC_LOCAL_PORT_SPAN
          ? DETERMINISTIC_LOCAL_PORT_MIN +
            ((preferredLocalPort - DETERMINISTIC_LOCAL_PORT_MIN + step) % DETERMINISTIC_LOCAL_PORT_SPAN)
          : preferredLocalPort + step <= 65535
            ? preferredLocalPort + step
            : 0;
      if (candidate > 0 && !candidates.includes(candidate)) {
        candidates.push(candidate);
      }
    }
    candidates.push(0);

    for (const [index, candidatePort] of candidates.entries()) {
      try {
        return startServer(candidatePort);
      } catch (error: unknown) {
        if (!isAddressInUseError(error) || index === candidates.length - 1) {
          throw error;
        }
      }
    }
  }

  const portsToTry = isRange
    ? configuredPorts
    : Array(MAX_FIXED_PORT_RETRIES).fill(configuredPorts[0]);

  for (const [index, port] of portsToTry.entries()) {
    try {
      return startServer(port);
    } catch (error: unknown) {
      if (!isAddressInUseError(error)) {
        throw error;
      }

      if (index < portsToTry.length - 1) {
        if (!isRange) {
          await Bun.sleep(PORT_RETRY_DELAY_MS);
        }
        continue;
      }

      if (!isRange) {
        const hint = isRemoteSession()
          ? " (set PLANNOTATOR_PORT to use different port)"
          : "";
        throw new PortInUseError(
          `Port ${port} in use after ${MAX_FIXED_PORT_RETRIES} retries${hint}`,
          port,
          null,
          fromEnv,
        );
      }

      const first = configuredPorts[0] as number;
      const last = configuredPorts.at(-1) as number;
      const hint = isRemoteSession()
        ? " (set PLANNOTATOR_PORT to use a different port or range)"
        : "";
      throw new PortInUseError(
        `Port selection ${first}-${last} exhausted${hint}`,
        port,
        [first, last],
        true,
      );
    }
  }

  throw new Error("Failed to start server");
}

/**
 * Bind local sessions to loopback. Remote sessions bind every interface so other
 * devices and published Docker ports can reach them; `ssh -L` and editor port
 * forwards reach loopback.
 */
export function getServerHostname(): string {
  return isRemoteSession() ? "0.0.0.0" : LOOPBACK_HOST;
}

/**
 * The localhost subdomain sessions are advertised at (`urlHost:
 * "plannotator.localhost"`, #2184), or undefined. Servers read it once at
 * start and hand it to the loopback Host checks of the routes a page calls
 * (Ask this session, `/api/update`), so a page at that name is "this computer".
 */
export function getLocalUrlHostname(): string | undefined {
  return resolveLocalUrlHostname(loadConfig());
}

/** Compose the display-only URL advertised for a bound server port. */
export function buildAdvertisedUrl(port: number): string {
  return resolveAdvertisedSessionUrl(port, isRemoteSession());
}
