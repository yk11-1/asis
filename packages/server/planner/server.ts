/**
 * Standalone Asis daemon HTTP server (`asis daemon`).
 *
 * Serves the unified Planner UI, `/api/planner/*`, themes, favicon, and
 * `/api/planner/control/stop` directly on loopback without starting Plannotator
 * Inbox SQLite or serving Inbox UI.
 */

import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { prepareAppHtml } from "@plannotator/shared/app-html";
import { loadConfig, resolveUrlHost } from "@plannotator/shared/config";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { hasCfEdgeHeaders } from "@plannotator/shared/inbox/cf-access";
import {
  isLocalhostSubdomain,
  isLoopbackForwardedFor,
  isLoopbackHostHeader,
} from "@plannotator/shared/loopback-host";
import {
  openPackedApp,
  packedAppResponse,
  PACKED_ASSET_ROUTE_PREFIX,
} from "@plannotator/shared/packed-app";
import { pageWithCustomThemes } from "@plannotator/shared/theme-files";
import { openBrowser } from "../browser";
import { createAgentEnvironment, createAgentEnvironmentFor } from "../inbox-agents";
import { inboxCanonicalRedirect } from "../inbox-canonical";
import { INBOX_FORBIDDEN_PORT } from "../inbox-ports";
import { createT3Local } from "../inbox-t3-local";
import { isDoorTailnetPort } from "../inbox-tailscale";
import { withPlannotatorServerHeader } from "../plannotator-server-marker";
import { isAddressInUseError } from "../remote";
import {
  handleApiNotFound,
  handleCustomThemesScript,
  handleFavicon,
} from "../shared-handlers";
import type { PlannerT3LocalLike } from "./feedback.ts";
import {
  daemonDir,
  daemonHome,
  isOwnDaemonDataDir,
  readDaemonRegistry,
  readLegacyInboxPort,
  writeDaemonRegistry,
  type DaemonRegistryEntry,
} from "./registry.ts";
import { isPlannerPath } from "./router.ts";
import type { PlannerStoreLike } from "./types.ts";
import { createUnifiedPlannerHook, resolveUnifiedPreferredPort } from "./unified-hook.ts";

const LOOPBACK = "127.0.0.1";
const DAEMON_MAX_REQUEST_BYTES = 16 * 1024 * 1024;
const REMOTE_HEADERS = [
  "tailscale-headers-info",
  "tailscale-user-login",
  "forwarded",
] as const;

export const DAEMON_PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

const DAEMON_PAGE_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": DAEMON_PAGE_CSP,
} as const;

const PAGE_ETAG_CAP = 8;
const pageEtags = new Map<string, string>();
function daemonPageEtag(page: string): string {
  const cached = pageEtags.get(page);
  if (cached !== undefined) {
    pageEtags.delete(page);
    pageEtags.set(page, cached);
    return cached;
  }
  const etag = `W/"${Bun.hash(page).toString(36)}"`;
  if (pageEtags.size >= PAGE_ETAG_CAP) {
    const oldest = pageEtags.keys().next().value;
    if (oldest !== undefined) pageEtags.delete(oldest);
  }
  pageEtags.set(page, etag);
  return etag;
}

function etagMatches(header: string | null, etag: string): boolean {
  if (!header) return false;
  const bare = etag.replace(/^W\//, "");
  return header.split(",").some((tag) => {
    const t = tag.trim();
    return t === "*" || t.replace(/^W\//, "") === bare;
  });
}

function hasBearerToken(req: Request, expected: string): boolean {
  const match = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization")?.trim() ?? "");
  if (!match || !expected) return false;
  const left = Buffer.from(match[1]!);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

function resolvePlannerHost(): string {
  const configured = resolveUrlHost(loadConfig());
  const localName = configured?.toLowerCase();
  if (
    localName &&
    (localName === "localhost" ||
      localName === "127.0.0.1" ||
      (isLocalhostSubdomain(localName) && localName.split(".").length === 2))
  ) {
    return localName;
  }
  return "asis.localhost";
}

function startOnLoopback(
  fetch: Parameters<typeof Bun.serve>[0]["fetch"],
  preferred: number | null,
  markPortChangedOnFallback: boolean,
): { server: ReturnType<typeof Bun.serve>; portChanged: boolean } {
  const serve = (port: number) =>
    Bun.serve(
      withPlannotatorServerHeader({
        hostname: LOOPBACK,
        port,
        idleTimeout: 0,
        maxRequestBodySize: DAEMON_MAX_REQUEST_BYTES,
        fetch,
      }) as Parameters<typeof Bun.serve>[0],
    );

  let portChanged = false;
  const forbidden = (port: number) => port === INBOX_FORBIDDEN_PORT || isDoorTailnetPort(port);

  if (preferred && !forbidden(preferred)) {
    try {
      return { server: serve(preferred), portChanged: false };
    } catch (error) {
      if (!isAddressInUseError(error)) throw error;
      portChanged = markPortChangedOnFallback;
    }
  }

  for (;;) {
    const server = serve(0);
    if (!forbidden(server.port as number)) return { server, portChanged };
    server.stop(true);
  }
}

async function daemonPageResponse(req: Request, page: string, compress: boolean): Promise<Response> {
  const etag = daemonPageEtag(page);
  const cacheHeaders = {
    "Cache-Control": "private, no-cache",
    ETag: etag,
    Vary: "Accept-Encoding",
  };
  if (etagMatches(req.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { ...DAEMON_PAGE_HEADERS, ...cacheHeaders } });
  }
  const prepared = await prepareAppHtml(page, req.headers.get("accept-encoding"), compress);
  const headers = {
    ...prepared.headers,
    ...DAEMON_PAGE_HEADERS,
    ...cacheHeaders,
    "Content-Type": "text/html; charset=utf-8",
  };
  return new Response(req.method === "HEAD" ? null : (prepared.body as BodyInit), { headers });
}

export interface PlannerDaemonServerOptions {
  dataDir?: string;
  port?: number | null;
  version?: string;
  plannerHtmlContent?: string | (() => string | undefined);
  plannerStore?: PlannerStoreLike;
  t3Local?: PlannerT3LocalLike;
  onStopRequested?: () => void;
}

export interface PlannerDaemonServer {
  port: number;
  url: string;
  host: string;
  token: string;
  serverSession: string;
  portChanged: boolean;
  registry: DaemonRegistryEntry;
  stop(): void;
}

/**
 * Start the standalone Asis daemon HTTP server on loopback (`127.0.0.1`) and
 * publish `<dataDir>/planner/daemon.json`.
 */
export async function startPlannerDaemonServer(
  options: PlannerDaemonServerOptions = {},
): Promise<PlannerDaemonServer> {
  const dataDir = resolve(options.dataDir ?? getPlannotatorDataDir());
  const version = options.version ?? "dev";
  const plannerHost = resolvePlannerHost();
  const previous = readDaemonRegistry(dataDir);
  const { preferredPort, isPreviousPort } = resolveUnifiedPreferredPort({
    explicitPort: options.port,
    previousPort: previous?.port ?? readLegacyInboxPort(dataDir),
  });

  const token = randomBytes(32).toString("hex");
  const serverSession = randomBytes(16).toString("hex");

  const ownedT3Local = options.t3Local
    ? null
    : createT3Local({
        environment: process.env.PLANNOTATOR_TEST_SANDBOX
          ? createAgentEnvironmentFor({
              platform: process.platform,
              homeDir: join(dataDir, "agents-home"),
              env: { HOME: join(dataDir, "agents-home"), PATH: "" },
            })
          : createAgentEnvironment(),
      });
  const t3Local: PlannerT3LocalLike = options.t3Local ?? ownedT3Local!;

  let port = 0;
  const baseUrl = () => `http://${plannerHost}:${port}/`;

  const plannerHook = createUnifiedPlannerHook({
    dataDir,
    store: options.plannerStore,
    getPort: () => port,
    getToken: () => token,
    getLocalName: () => plannerHost,
    serverSession,
    version,
    t3Local,
  });

  let plannerAppLoaded = false;
  let plannerAppCache: ReturnType<typeof openPackedApp> | null = null;
  const getPlannerApp = (): ReturnType<typeof openPackedApp> | null => {
    if (plannerAppLoaded) return plannerAppCache;
    plannerAppLoaded = true;
    const raw =
      typeof options.plannerHtmlContent === "function"
        ? options.plannerHtmlContent()
        : options.plannerHtmlContent;
    plannerAppCache = raw
      ? openPackedApp(raw, {
          page: (html) =>
            pageWithCustomThemes(
              html.replace(/<\/head>/i, '<meta name="asis-planner" content="unified"></head>'),
              dataDir,
            ),
        })
      : null;
    return plannerAppCache;
  };

  let stopRequested = false;
  let stopped = false;
  let bunServer: ReturnType<typeof Bun.serve>;

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    bunServer?.stop(true);
    plannerHook.stop();
    ownedT3Local?.stop();
  };

  const started = startOnLoopback(
    async (req: Request): Promise<Response> => {
      const forwardedFor = req.headers.get("x-forwarded-for");
      if (
        REMOTE_HEADERS.some((header) => req.headers.has(header)) ||
        hasCfEdgeHeaders(req.headers) ||
        (forwardedFor !== null && !isLoopbackForwardedFor(forwardedFor))
      ) {
        return Response.json({ error: "local_only", code: "local_only" }, { status: 403 });
      }
      const host = req.headers.get("host");
      if (host !== null && !isLoopbackHostHeader(host, port, plannerHost)) {
        return Response.json({ error: "forbidden_host", code: "forbidden_host" }, { status: 403 });
      }

      let url: URL;
      try {
        url = new URL(req.url, `http://${LOOPBACK}:${port}`);
      } catch {
        return Response.json({ error: "bad_request" }, { status: 400 });
      }
      const path = url.pathname;

      if (path === "/api/planner/control/stop") {
        if (req.method !== "POST") {
          return Response.json(
            { error: "method_not_allowed" },
            { status: 405, headers: { Allow: "POST" } },
          );
        }
        if (req.headers.get("origin") !== null || req.headers.has("sec-fetch-site")) {
          return Response.json({ error: "origin_not_allowed" }, { status: 403 });
        }
        if (!hasBearerToken(req, token)) {
          return Response.json({ error: "unauthorized" }, { status: 401 });
        }
        const body = (await req.json().catch(() => null)) as { data_dir?: unknown } | null;
        if (typeof body?.data_dir === "string" && !isOwnDaemonDataDir(dataDir, body.data_dir)) {
          return Response.json({ error: "not_ours", code: "not_ours" }, { status: 409 });
        }
        if (!stopRequested) {
          stopRequested = true;
          setTimeout(() => {
            stop();
            options.onStopRequested?.();
          }, 20);
        }
        return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
      }

      if (isPlannerPath(path)) {
        return plannerHook.handle(req, url);
      }

      if ((path === "/planner" || path === "/planner/") && (req.method === "GET" || req.method === "HEAD")) {
        return new Response(null, {
          status: 307,
          headers: {
            Location: `${baseUrl()}${url.search}`,
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
          },
        });
      }

      if (path === "/" && (req.method === "GET" || req.method === "HEAD")) {
        const canonical = inboxCanonicalRedirect(req, url, baseUrl(), "local", { allowIframe: true });
        if (canonical) return canonical;
        const plannerApp = getPlannerApp();
        if (plannerApp) {
          return daemonPageResponse(req, plannerApp.page(), req.headers.has("x-forwarded-for"));
        }
        return new Response(req.method === "HEAD" ? null : "Planner UI not built", {
          status: 404,
          headers: { ...DAEMON_PAGE_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
        });
      }

      if (path.startsWith(PACKED_ASSET_ROUTE_PREFIX) && (req.method === "GET" || req.method === "HEAD")) {
        const plannerApp = getPlannerApp();
        if (plannerApp !== null) {
          return packedAppResponse(plannerApp, req, path, req.headers.has("x-forwarded-for"));
        }
        return new Response("Not found", {
          status: 404,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }

      if ((path === "/favicon.png" || path === "/favicon.ico") && req.method === "GET") {
        return handleFavicon(path);
      }

      if (path === "/plannotator-themes.js" && req.method === "GET") {
        return handleCustomThemesScript(url.searchParams, dataDir);
      }

      if (path.startsWith("/api/")) {
        return handleApiNotFound(path);
      }

      return new Response("Not found", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    },
    preferredPort,
    isPreviousPort,
  );

  bunServer = started.server;
  port = bunServer.port as number;

  mkdirSync(daemonDir(dataDir), { recursive: true, mode: 0o700 });
  const home = daemonHome(dataDir);
  const registry: DaemonRegistryEntry = {
    v: 1,
    pid: process.pid,
    port,
    url: baseUrl(),
    version,
    token,
    serverSession,
    startedAt: new Date().toISOString(),
    ...(home ? { home } : {}),
  };
  writeDaemonRegistry(dataDir, registry);

  return {
    port,
    url: baseUrl(),
    host: plannerHost,
    token,
    serverSession,
    portChanged: started.portChanged,
    registry,
    stop,
  };
}

/** Print the daemon URL to stderr and open the browser when requested. */
export async function handlePlannerDaemonReady(
  server: Pick<PlannerDaemonServer, "url">,
  options: { open: boolean },
): Promise<void> {
  process.stderr.write(`Asis Daemon: ${server.url}\n`);
  const skip =
    (process.env.ASIS_SKIP_BROWSER_OPEN ?? process.env.PLANNOTATOR_SKIP_BROWSER_OPEN) === "1";
  if (options.open && !skip) {
    await openBrowser(server.url);
  }
}
