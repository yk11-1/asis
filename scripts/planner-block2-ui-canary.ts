import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openPackedApp, PACKED_ASSET_ROUTE_PREFIX, PACKED_ASSETS_MARKER } from "../packages/shared/packed-app";
import { startInboxServer, type InboxServer, type InboxServerOptions } from "../packages/server/inbox";
import { assertBreakerPort, sha256, type GateDecision, type GateReceipt, type PlannerHealth, type PlanRecord, type RoundRecord } from "../packages/server/planner/breaker/harness";
import type { PlannerProject } from "../packages/server/planner/types";
import { testHomeRefusal } from "../packages/server/test-home-guard";
import { NO_BROWSER } from "../tests/helpers/no-browser";
import { refuseRealDataDir } from "../tests/helpers/real-data-dir";

const REPO_ROOT = resolve(import.meta.dir, "..");
const PLANNER_DIST_PATH = resolve(REPO_ROOT, "apps/hook/dist/index.html");
const INBOX_DIST_PATH = resolve(REPO_ROOT, "apps/hook/dist/inbox.html");
const LOOPBACK = "127.0.0.1";
const FORBIDDEN_PORTS = new Set([45283, 59812]);

const FALLBACK_INBOX_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Asis Inbox Canary Fallback</title></head>
<body><div id="inbox-root">Asis Inbox Canary Fallback</div></body>
</html>`;

const PLAN_ALPHA_1_MD = `# 🐙 Bloque 1 — Motor Unificado & SSE

## Objetivo
Consolidar la capa de estado del Planner dentro del servidor unificado local, preservando el contrato de eventos SSE en tiempo real.

## Entregables verificados
- [x] Persistencia atomica de rondas con SHA-256 verificable
- [x] Gate hub con lease de 60s y proteccion anti-huerfanos
- [ ] Integracion de vista \`/planner\` con 0 emojis en chrome y 100% Iconoir

## Notas tecnicas
\`\`\`ts
// El usuario conserva emojis en sus datos (p. ej. 🐙 Bloque 1)
export const PLAN_STATUS = "waiting";
\`\`\`
`;

const PLAN_ALPHA_2_MD = `# 🧬 feedcolors- — Tokens Semanticos de Timeline y Diff

## Objetivo
Definir la paleta semantica Papel Puro (claro y oscuro) para tarjetas de estado, badges de ronda y diferencias de plan.

## Requisitos
- [ ] Contraste AA en modo papel blanco y oscuro
- [ ] Separacion visual clara entre planes \`Waiting\` y \`Settled\`
- [ ] Indicador de conflicto optimista \`409 version_conflict\` con recarga segura
`;

const PLAN_BETA_V1_MD = `# Arquitectura Beta

## Resumen (v1)
Borrador inicial para migrar almacenamiento local a esquema versionado por rondas.

## Pasos
- [x] Definir estructura de directorio por proyecto canonico
- [ ] Añadir politica de rollback canario antes del merge
`;

const PLAN_BETA_V2_MD = `# Arquitectura Beta

## Resumen (v2)
Revision consolidada tras feedback de la ronda 1: incluye compuerta de rollback canario y verificacion de integridad SHA-256.

## Pasos
- [x] Definir estructura de directorio por proyecto canonico
- [x] Añadir politica de rollback canario antes del merge
- [x] Validar conflicto optimista 409 y reintento con \`expectedVersion: 2\`
`;

interface CliOptions {
  serve: boolean;
  port: number;
  apiOnly: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  let serve = false;
  let port = 0;
  let apiOnly = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--serve") {
      serve = true;
    } else if (arg === "--api-only") {
      apiOnly = true;
    } else if (arg === "--port") {
      const next = argv[++i];
      if (!next || !/^\d+$/.test(next)) {
        throw new Error(`Invalid --port value: ${next ?? "(missing)"}`);
      }
      port = Number(next);
    } else if (arg.startsWith("--port=")) {
      const raw = arg.slice("--port=".length);
      if (!/^\d+$/.test(raw)) {
        throw new Error(`Invalid --port value: ${raw}`);
      }
      port = Number(raw);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: bun run scripts/planner-block2-ui-canary.ts [--serve] [--port <N>] [--api-only]\n" +
          "  --serve     Start sandboxed local server with 3 seeded plans and keep waiting gates attached until SIGINT/SIGTERM.\n" +
          "  --port <N>  Bind a specific loopback port (default: ephemeral non-forbidden port).\n" +
          "  --api-only  Skip apps/hook/dist/index.html and GET /planner + /assets/* checks.",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (port !== 0) assertBreakerPort(port);
  return { serve, port, apiOnly };
}

function extractPackedAssetPaths(bundle: string): string[] {
  const packed = openPackedApp(bundle);
  const paths = new Set<string>();

  const markerIdx = bundle.indexOf(PACKED_ASSETS_MARKER);
  if (markerIdx >= 0) {
    const indexStart = markerIdx + PACKED_ASSETS_MARKER.length;
    const nlIdx = bundle.indexOf("\n", indexStart);
    if (nlIdx > indexStart) {
      const index = JSON.parse(bundle.slice(indexStart, nlIdx)) as Record<string, { type: string }>;
      for (const assetPath of Object.keys(index)) {
        if (assetPath.startsWith(PACKED_ASSET_ROUTE_PREFIX)) {
          paths.add(assetPath);
        }
      }
    }
  }

  // Cross-check any /assets/* referenced directly in the HTML page.
  for (const m of packed.html.matchAll(/(?:src|href)=["'](\/assets\/[^"']+)["']/gi)) {
    if (m[1]) paths.add(m[1]);
  }

  return [...paths].sort();
}

function createIsolatedGitRepo(parentDir: string, name: string, gitHome: string): string {
  const repoDir = join(parentDir, name);
  mkdirSync(repoDir, { recursive: true });
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: gitHome,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
  };
  const runGit = (...args: string[]) => {
    const res = Bun.spawnSync(["git", ...args], {
      cwd: repoDir,
      env,
      windowsHide: true,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    });
    if (!res.success) {
      throw new Error(`git ${args.join(" ")} failed in ${repoDir}: ${res.stderr.toString("utf8")}`);
    }
  };
  runGit("init", "--quiet", "--template=");
  runGit(
    "-c",
    "user.name=Asis Canary",
    "-c",
    "user.email=canary@example.invalid",
    "commit",
    "--quiet",
    "--allow-empty",
    "--no-gpg-sign",
    "-m",
    `Initial commit for ${name}`,
  );
  return repoDir;
}

interface HttpReply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  byteLength: number;
  text: string;
  json<T>(): T;
}

function httpCall(
  port: number,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
    signal?: AbortSignal;
    timeoutMs?: number;
    onFlushed?: () => void;
  } = {},
): Promise<HttpReply> {
  assertBreakerPort(port);
  const rawBody = options.body === undefined ? undefined : JSON.stringify(options.body);
  const headers: Record<string, string> = {
    ...(rawBody !== undefined
      ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(rawBody)) }
      : {}),
    ...options.headers,
  };

  return new Promise<HttpReply>((resolveReply, rejectReply) => {
    let finished = false;
    let socketConnected = false;
    let flushed = false;
    let errored = false;

    const fireFlushedOnce = () => {
      if (flushed || errored) return;
      flushed = true;
      setImmediate(() => {
        if (!errored) options.onFlushed?.();
      });
    };

    const maybeNotifyFlushed = () => {
      if (finished && socketConnected) fireFlushedOnce();
    };

    const req = httpRequest(
      {
        hostname: LOOPBACK,
        port,
        path,
        method: options.method ?? "GET",
        headers,
        signal: options.signal,
        agent: false,
      },
      (res) => {
        fireFlushedOnce();
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", (err) => {
          errored = true;
          rejectReply(err);
        });
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString("utf8");
          resolveReply({
            status: res.statusCode ?? 0,
            headers: res.headers,
            byteLength: buf.byteLength,
            text,
            json: <T>() => JSON.parse(text) as T,
          });
        });
      },
    );
    req.on("socket", (socket) => {
      if (!socket.connecting) {
        socketConnected = true;
        maybeNotifyFlushed();
      } else {
        socket.once("connect", () => {
          socketConnected = true;
          maybeNotifyFlushed();
        });
      }
    });
    req.on("finish", () => {
      finished = true;
      if (req.socket && !req.socket.connecting) {
        socketConnected = true;
      }
      maybeNotifyFlushed();
    });
    const timeoutMs = options.timeoutMs ?? 5_000;
    if (timeoutMs > 0) {
      req.setTimeout(timeoutMs, () => req.destroy(new Error(`HTTP timeout on ${options.method ?? "GET"} ${path}`)));
    } else {
      req.setTimeout(0);
    }
    req.on("error", (err) => {
      errored = true;
      rejectReply(err);
    });
    req.end(rawBody);
  });
}

interface SseEvent {
  type: string;
  data: Record<string, any>;
}

interface SseClientHandle {
  events: SseEvent[];
  waitFor(type: string, match?: (event: SseEvent) => boolean, timeoutMs?: number): Promise<SseEvent>;
  close(): Promise<void>;
}

async function openSse(port: number): Promise<SseClientHandle> {
  assertBreakerPort(port);
  const controller = new AbortController();
  const res = await fetch(`http://${LOOPBACK}:${port}/api/planner/events`, {
    signal: controller.signal,
    redirect: "error",
  });
  assert.equal(res.status, 200, "GET /api/planner/events must return 200");
  assert.ok(res.headers.get("content-type")?.includes("text/event-stream"), "SSE must return text/event-stream");
  assert.ok(res.body, "SSE response must have a readable body");

  const reader = res.body.getReader();
  const events: SseEvent[] = [];
  let ended = false;
  let streamError: unknown;

  const drain = (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (let sep = /\r?\n\r?\n/.exec(buffer); sep; sep = /\r?\n\r?\n/.exec(buffer)) {
          const frame = buffer.slice(0, sep.index);
          buffer = buffer.slice(sep.index + sep[0].length);
          const lines = frame.split(/\r?\n/);
          const dataText = lines
            .filter((l) => /^data:/.test(l))
            .map((l) => l.replace(/^data: ?/, ""))
            .join("\n");
          if (!dataText) continue;
          const data = JSON.parse(dataText) as Record<string, any>;
          const eventLine = lines.find((l) => l.startsWith("event:"));
          const type = eventLine ? eventLine.slice(6).trim() : typeof data.type === "string" ? data.type : "message";
          events.push({ type, data });
        }
      }
    } catch (err) {
      if (!controller.signal.aborted) streamError = err;
    } finally {
      ended = true;
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  })();

  const waitFor = async (
    type: string,
    match: (event: SseEvent) => boolean = () => true,
    timeoutMs = 5_000,
  ): Promise<SseEvent> => {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      const found = events.find((e) => e.type === type && match(e));
      if (found) return found;
      if (ended) throw streamError ?? new Error(`SSE stream ended before receiving ${type}`);
      await Bun.sleep(10);
    }
    throw new Error(`Timed out waiting for SSE event "${type}" (seen: ${events.map((e) => e.type).join(", ")})`);
  };

  const close = async () => {
    controller.abort();
    await drain;
  };

  return { events, waitFor, close };
}

interface AttachedWaiter {
  gateId: string;
  controller: AbortController;
  connected: Promise<void>;
  result: Promise<HttpReply>;
  abort(): void;
}

function attachGateWaiter(port: number, token: string, gateId: string): AttachedWaiter {
  const controller = new AbortController();
  let connectedSettled = false;
  let markConnected!: () => void;
  let rejectConnected!: (err: unknown) => void;
  const connected = new Promise<void>((res, rej) => {
    markConnected = () => {
      if (connectedSettled) return;
      connectedSettled = true;
      res();
    };
    rejectConnected = (err: unknown) => {
      if (connectedSettled) return;
      connectedSettled = true;
      rej(err);
    };
  });
  // Prevent unhandled rejection if caller does not await `connected` before teardown abort.
  void connected.catch(() => {});

  const result = httpCall(port, `/api/planner/gates/${encodeURIComponent(gateId)}/wait`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
    signal: controller.signal,
    timeoutMs: 0, // Long-poll waiter: must stay open indefinitely in --serve mode.
    onFlushed: () => markConnected(),
  });
  // Reject `connected` if the request fails/aborts before connecting, and prevent unhandled rejection on teardown.
  void result.catch((err) => {
    rejectConnected(err);
  });

  return {
    gateId,
    controller,
    connected,
    result,
    abort: () => controller.abort(),
  };
}

function pickSafeEphemeralPort(): number {
  for (;;) {
    const candidate = randomInt(49152, 65536);
    if (!FORBIDDEN_PORTS.has(candidate)) {
      assertBreakerPort(candidate);
      return candidate;
    }
  }
}

async function startSandboxedInbox(options: {
  dataDir: string;
  port: number;
  htmlContent: string;
  plannerHtmlContent?: string;
}): Promise<InboxServer> {
  const { dataDir, port, htmlContent, plannerHtmlContent } = options;
  const maxAttempts = port === 0 ? 16 : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const candidatePort = port === 0 ? pickSafeEphemeralPort() : port;
    assertBreakerPort(candidatePort);
    try {
      const serverOpts: InboxServerOptions & { plannerHtmlContent?: string } = {
        dataDir,
        port: candidatePort,
        binaryPath: null,
        phones: false,
        htmlContent,
        ...(plannerHtmlContent !== undefined ? { plannerHtmlContent } : {}),
      };
      // Explicit dataDir in the call literal satisfies tests/never-touch-the-real-inbox.test.ts.
      const inbox = await startInboxServer({ dataDir, ...serverOpts });
      try {
        assertBreakerPort(inbox.port);
      } catch (err) {
        inbox.stop();
        throw err;
      }
      return inbox;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (port === 0 && code === "EADDRINUSE" && attempt + 1 < maxAttempts) continue;
      throw err;
    }
  }

  throw new Error("Could not bind a safe ephemeral loopback port for Block 2 UI canary");
}

async function main(): Promise<Record<string, unknown> | null> {
  const cli = parseArgs(process.argv.slice(2));

  // If launched from a shell with the real HOME while PLANNOTATOR_TEST_SANDBOX
  // is active (set by the harness import), re-exec once inside a true scratch
  // HOME so os.homedir() is fully isolated without bypassing test-home-guard.
  if (testHomeRefusal() && process.env.ASIS_CANARY_REEXEC !== "1") {
    const tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), "asis-planner-b2-canary-")));
    const scratchHome = join(tmpRoot, "home");
    const dataDir = join(tmpRoot, "data");
    const stateDir = join(tmpRoot, "state");
    mkdirSync(scratchHome, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(stateDir, { recursive: true });
    refuseRealDataDir(dataDir, "Planner Block 2 UI canary dataDir");
    refuseRealDataDir(stateDir, "Planner Block 2 UI canary stateDir");

    const childEnv: Record<string, string | undefined> = {
      ...process.env,
      HOME: scratchHome,
      ...(process.platform === "win32" ? { USERPROFILE: scratchHome } : {}),
      PLANNOTATOR_DATA_DIR: dataDir,
      ASIS_DATA_DIR: undefined,
      ASIS_STATE_DIR: stateDir,
      PLANNOTATOR_TEST_SANDBOX: tmpRoot,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      ASIS_BROWSER: undefined,
      PLANNOTATOR_SKIP_BROWSER_OPEN: "1",
      PLANNOTATOR_INBOX_CONNECT: "0",
      ASIS_PORT: undefined,
      PLANNOTATOR_PORT: undefined,
      PLANNOTATOR_LIVE_PORT: undefined,
      ASIS_PLANNER_PORT: "0",
      ASIS_CANARY_REEXEC: "1",
      ASIS_CANARY_ROOT: tmpRoot,
    };
    for (const [k, v] of Object.entries(childEnv)) {
      if (v === undefined) delete childEnv[k];
    }

    const child = Bun.spawn([process.execPath, import.meta.path, ...process.argv.slice(2)], {
      cwd: REPO_ROOT,
      env: childEnv as Record<string, string>,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });

    const forwardSigInt = () => child.kill("SIGINT");
    const forwardSigTerm = () => child.kill("SIGTERM");
    process.on("SIGINT", forwardSigInt);
    process.on("SIGTERM", forwardSigTerm);
    try {
      const exitCode = await child.exited;
      process.exitCode = exitCode;
    } finally {
      process.off("SIGINT", forwardSigInt);
      process.off("SIGTERM", forwardSigTerm);
      rmSync(tmpRoot, { recursive: true, force: true });
      assert.ok(!existsSync(tmpRoot), `Canary sandbox directory still exists after cleanup: ${tmpRoot}`);
    }
    return null;
  }

  // ── Mandatory sandbox & no-browser isolation ──────────────────────────────
  process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
  delete process.env.ASIS_BROWSER;
  process.env.PLANNOTATOR_SKIP_BROWSER_OPEN = "1";
  process.env.PLANNOTATOR_INBOX_CONNECT = "0";
  delete process.env.ASIS_PORT;
  delete process.env.PLANNOTATOR_PORT;
  delete process.env.PLANNOTATOR_LIVE_PORT;
  process.env.ASIS_PLANNER_PORT = "0";

  const inheritedRoot = process.env.ASIS_CANARY_ROOT?.trim();
  const tmpRoot = inheritedRoot && existsSync(inheritedRoot)
    ? realpathSync(inheritedRoot)
    : realpathSync(mkdtempSync(join(tmpdir(), "asis-planner-b2-canary-")));
  const dataDir = join(tmpRoot, "data");
  const stateDir = join(tmpRoot, "state");
  const gitHome = join(tmpRoot, "home");

  let inbox: InboxServer | null = null;
  let sse: SseClientHandle | null = null;
  const waiters: AttachedWaiter[] = [];

  try {
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(gitHome, { recursive: true });

    refuseRealDataDir(dataDir, "Planner Block 2 UI canary dataDir");
    refuseRealDataDir(stateDir, "Planner Block 2 UI canary stateDir");

    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    delete process.env.ASIS_DATA_DIR;
    process.env.ASIS_STATE_DIR = stateDir;

    // ── 1. Load built bundles (unless --api-only) ───────────────────────────
    let plannerHtmlContent: string | undefined;
    let packedAssetPaths: string[] = [];

    if (!cli.apiOnly) {
      if (!existsSync(PLANNER_DIST_PATH)) {
        throw new Error(
          `Missing built planner bundle at ${PLANNER_DIST_PATH}. ` +
            `Run \`bun run --cwd apps/review build && bun run build:hook\` (or \`bun run build:review && bun run build:hook\`), ` +
            `or pass --api-only to run API-only verification.`,
        );
      }
      plannerHtmlContent = readFileSync(PLANNER_DIST_PATH, "utf8");
      const packed = openPackedApp(plannerHtmlContent);
      assert.ok(packed.html.length > 0, "Packed planner HTML must be non-empty");
      packedAssetPaths = extractPackedAssetPaths(plannerHtmlContent);
      assert.ok(packedAssetPaths.length > 0, "Packed planner bundle must expose /assets/* entries");
    }

    const htmlContent = existsSync(INBOX_DIST_PATH) ? readFileSync(INBOX_DIST_PATH, "utf8") : FALLBACK_INBOX_HTML;

    // ── 2. Start sandboxed unified Inbox + Planner server ───────────────────
    inbox = await startSandboxedInbox({
      dataDir,
      port: cli.port,
      htmlContent,
      plannerHtmlContent,
    });
    const port = inbox.port;
    const authHeaders = { Authorization: `Bearer ${inbox.token}` };

    // ── 3. Verify GET / (Inbox) ─────────────────────────────────────────────
    const inboxRootRes = await httpCall(port, "/");
    assert.equal(inboxRootRes.status, 200, "GET / must return 200");
    assert.ok(
      String(inboxRootRes.headers["content-type"] ?? "").includes("text/html"),
      `GET / must return text/html, got ${String(inboxRootRes.headers["content-type"])}`,
    );

    // ── 4. Verify GET /planner & 100% of /assets/* (unless --api-only) ──────
    if (!cli.apiOnly) {
      const plannerRes = await httpCall(port, "/planner");
      assert.equal(plannerRes.status, 200, "GET /planner must return 200");
      assert.ok(
        String(plannerRes.headers["content-type"] ?? "").includes("text/html"),
        `GET /planner must return text/html, got ${String(plannerRes.headers["content-type"])}`,
      );
      assert.ok(plannerRes.text.includes('<div id="root"'), 'GET /planner HTML must contain <div id="root"');
      assert.ok(
        plannerRes.text.includes('<script type="module"') || /<title>\s*asis\s*<\/title>/i.test(plannerRes.text),
        'GET /planner HTML must contain <script type="module" or <title>asis</title>',
      );

      for (const assetPath of packedAssetPaths) {
        const assetRes = await httpCall(port, assetPath);
        assert.equal(assetRes.status, 200, `GET ${assetPath} must return 200`);
        assert.ok(assetRes.byteLength > 0, `GET ${assetPath} must return non-empty body`);
      }
    }

    // ── 5. Verify GET /api/planner/health ───────────────────────────────────
    const initialHealthRes = await httpCall(port, "/api/planner/health");
    assert.equal(initialHealthRes.status, 200, "GET /api/planner/health must return 200");
    const initialHealth = initialHealthRes.json<PlannerHealth>();
    assert.equal(initialHealth.ok, true);
    assert.equal(initialHealth.mode, "unified");
    assert.equal(initialHealth.openGates, 0);

    // ── 6. Open SSE /api/planner/events and confirm `ready` ─────────────────
    sse = await openSse(port);
    await sse.waitFor("ready");

    // ── 7. Create 2 real git repos inside tmpRoot ───────────────────────────
    const repoAlpha = createIsolatedGitRepo(tmpRoot, "repo-alpha", gitHome);
    const repoBeta = createIsolatedGitRepo(tmpRoot, "repo-beta", gitHome);

    // ── 8. Seed 3 realistic plans via POST /api/planner/gates ───────────────
    // 8a. Project Alpha, Plan 1: "🐙 Bloque 1" (waiting, attached waiter)
    const gate1Res = await httpCall(port, "/api/planner/gates", {
      method: "POST",
      headers: authHeaders,
      body: {
        cwd: repoAlpha,
        filePath: ".asis/plan-bloque-1.md",
        title: "🐙 Bloque 1",
        markdown: PLAN_ALPHA_1_MD,
        threadId: "canary-alpha-1",
        provider: "codex",
      },
    });
    assert.equal(gate1Res.status, 201, "POST /api/planner/gates (Alpha 1) must return 201");
    const gate1 = gate1Res.json<GateReceipt>();
    assert.equal(gate1.version, 1);
    assert.equal(gate1.isNewVersion, true);
    const waiter1 = attachGateWaiter(port, inbox.token, gate1.gateId);
    waiters.push(waiter1);
    await waiter1.connected;

    // 8b. Project Alpha, Plan 2: "🧬 feedcolors-" (waiting, attached waiter)
    const gate2Res = await httpCall(port, "/api/planner/gates", {
      method: "POST",
      headers: authHeaders,
      body: {
        cwd: repoAlpha,
        filePath: ".asis/plan-feedcolors.md",
        title: "🧬 feedcolors-",
        markdown: PLAN_ALPHA_2_MD,
        threadId: "canary-alpha-2",
        provider: "claude",
      },
    });
    assert.equal(gate2Res.status, 201, "POST /api/planner/gates (Alpha 2) must return 201");
    const gate2 = gate2Res.json<GateReceipt>();
    assert.equal(gate2.version, 1);
    assert.equal(gate2.isNewVersion, true);
    assert.equal(gate2.projectId, gate1.projectId, "Alpha plans must share canonical projectId");
    const waiter2 = attachGateWaiter(port, inbox.token, gate2.gateId);
    waiters.push(waiter2);
    await waiter2.connected;

    // 8c. Project Beta, Plan 3: "Arquitectura Beta" (v1 -> feedback -> v2 -> 409 conflict -> approve v2)
    const gate3v1Res = await httpCall(port, "/api/planner/gates", {
      method: "POST",
      headers: authHeaders,
      body: {
        cwd: repoBeta,
        filePath: ".asis/plan-beta.md",
        title: "Arquitectura Beta",
        markdown: PLAN_BETA_V1_MD,
        threadId: "canary-beta-1",
        provider: "codex",
      },
    });
    assert.equal(gate3v1Res.status, 201, "POST /api/planner/gates (Beta v1) must return 201");
    const gate3v1 = gate3v1Res.json<GateReceipt>();
    assert.equal(gate3v1.version, 1);
    assert.equal(gate3v1.isNewVersion, true);
    assert.notEqual(gate3v1.projectId, gate1.projectId, "Beta must have a distinct canonical projectId");

    const waiter3v1 = attachGateWaiter(port, inbox.token, gate3v1.gateId);
    waiters.push(waiter3v1);
    await waiter3v1.connected;

    const fbV1Res = await httpCall(port, `/api/planner/gates/${encodeURIComponent(gate3v1.gateId)}/decision`, {
      method: "POST",
      body: {
        expectedVersion: 1,
        approved: false,
        feedback: "Agregar politica de rollback canario antes del merge",
      },
    });
    assert.equal(fbV1Res.status, 200, "Feedback decision on Beta v1 must return 200");
    const waiter3v1Reply = await waiter3v1.result;
    assert.equal(waiter3v1Reply.status, 200);
    assert.equal(waiter3v1Reply.json<GateDecision>().approved, false);

    // Submit v2 of Plan 3 (isNewVersion: true)
    const gate3v2Res = await httpCall(port, "/api/planner/gates", {
      method: "POST",
      headers: authHeaders,
      body: {
        cwd: repoBeta,
        filePath: ".asis/plan-beta.md",
        explicitPlanId: gate3v1.planId,
        appliedFeedbackRef: gate3v1.gateId,
        title: "Arquitectura Beta",
        markdown: PLAN_BETA_V2_MD,
        threadId: "canary-beta-1",
        provider: "codex",
      },
    });
    assert.equal(gate3v2Res.status, 201, "POST /api/planner/gates (Beta v2) must return 201");
    const gate3v2 = gate3v2Res.json<GateReceipt>();
    assert.equal(gate3v2.planId, gate3v1.planId);
    assert.equal(gate3v2.version, 2);
    assert.equal(gate3v2.isNewVersion, true);

    const waiter3v2 = attachGateWaiter(port, inbox.token, gate3v2.gateId);
    waiters.push(waiter3v2);
    await waiter3v2.connected;

    // Trigger real 409 version_conflict with stale expectedVersion: 1
    const conflictRes = await httpCall(port, `/api/planner/gates/${encodeURIComponent(gate3v2.gateId)}/decision`, {
      method: "POST",
      body: { expectedVersion: 1, approved: true },
    });
    assert.equal(conflictRes.status, 409, "Stale decision with expectedVersion: 1 must return 409");
    const conflictBody = conflictRes.json<{
      error: string;
      expectedVersion: number;
      currentVersion: number;
      plan: PlanRecord;
      currentRound: RoundRecord;
    }>();
    assert.equal(conflictBody.error, "version_conflict");
    assert.equal(conflictBody.expectedVersion, 1);
    assert.equal(conflictBody.currentVersion, 2);
    assert.equal(conflictBody.plan.id, gate3v2.planId);
    assert.equal(conflictBody.currentRound.version, 2);

    // Confirm gate is still open after 409 conflict
    const midHealth = (await httpCall(port, "/api/planner/health")).json<PlannerHealth>();
    assert.equal(midHealth.openGates, 3, "Gate must remain open after 409 version_conflict");
    const planBeforeApprove = (await httpCall(port, `/api/planner/plans/${encodeURIComponent(gate3v2.planId)}`)).json<{
      plan: PlanRecord;
    }>();
    assert.equal(planBeforeApprove.plan.status, "waiting");
    assert.equal(planBeforeApprove.plan.activeGateId, gate3v2.gateId);

    // Approve Beta v2 with expectedVersion: 2 -> 200 OK & unblock waiter g2
    const approveRes = await httpCall(port, `/api/planner/gates/${encodeURIComponent(gate3v2.gateId)}/decision`, {
      method: "POST",
      body: { expectedVersion: 2, approved: true },
    });
    assert.equal(approveRes.status, 200, "Decision with expectedVersion: 2 must return 200");
    const approveBody = approveRes.json<{ ok: boolean; gateId: string; approved: boolean; version: number }>();
    assert.deepEqual(
      [approveBody.ok, approveBody.gateId, approveBody.approved, approveBody.version],
      [true, gate3v2.gateId, true, 2],
    );

    const waiter3v2Reply = await waiter3v2.result;
    assert.equal(waiter3v2Reply.status, 200, "Waiter g2 must unblock with HTTP 200");
    const g2Decision = waiter3v2Reply.json<GateDecision>();
    assert.deepEqual(
      [g2Decision.gateId, g2Decision.planId, g2Decision.version, g2Decision.approved],
      [gate3v2.gateId, gate3v2.planId, 2, true],
    );

    // Confirm SSE events for upsert, gate open, and gate resolution
    await sse.waitFor("plan.upserted", (e) => e.data.plan?.id === gate3v2.planId && e.data.plan?.version === 2);
    await sse.waitFor("gate.opened", (e) => e.data.gate?.gateId === gate3v2.gateId);
    await sse.waitFor("gate.resolved", (e) => e.data.gate?.gateId === gate3v2.gateId);

    // ── 9. Verify projects, plans & round SHA-256 integrity ─────────────────
    const projectsRes = await httpCall(port, "/api/planner/projects");
    assert.equal(projectsRes.status, 200);
    const { projects } = projectsRes.json<{ projects: PlannerProject[] }>();
    assert.equal(projects.length, 2, "Must list 2 distinct projects");

    const plansRes = await httpCall(port, "/api/planner/plans");
    assert.equal(plansRes.status, 200);
    const { plans } = plansRes.json<{ plans: PlanRecord[] }>();
    assert.equal(plans.length, 3, "Must list 3 seeded plans");

    const titles = new Set(plans.map((p) => p.title));
    assert.ok(titles.has("🐙 Bloque 1"), 'Plan title "🐙 Bloque 1" must be preserved intact');
    assert.ok(titles.has("🧬 feedcolors-"), 'Plan title "🧬 feedcolors-" must be preserved intact');
    assert.ok(titles.has("Arquitectura Beta"), 'Plan title "Arquitectura Beta" must be preserved intact');

    const waitingPlans = plans.filter((p) => p.status === "waiting");
    const approvedPlans = plans.filter((p) => p.status === "approved");
    assert.equal(waitingPlans.length, 2, "2 plans must remain in waiting status");
    assert.equal(approvedPlans.length, 1, "1 plan must be in approved status");

    const expectedRounds: Array<{ planId: string; version: number; markdown: string }> = [
      { planId: gate1.planId, version: 1, markdown: PLAN_ALPHA_1_MD },
      { planId: gate2.planId, version: 1, markdown: PLAN_ALPHA_2_MD },
      { planId: gate3v2.planId, version: 1, markdown: PLAN_BETA_V1_MD },
      { planId: gate3v2.planId, version: 2, markdown: PLAN_BETA_V2_MD },
    ];
    for (const item of expectedRounds) {
      const roundRes = await httpCall(port, `/api/planner/plans/${encodeURIComponent(item.planId)}/rounds/${item.version}`);
      assert.equal(roundRes.status, 200, `GET round v${item.version} for ${item.planId} must return 200`);
      const { round } = roundRes.json<{ round: RoundRecord }>();
      const expectedDigest = sha256(item.markdown);
      assert.equal(round.contentSha256, expectedDigest, `contentSha256 mismatch on ${item.planId} v${item.version}`);
      assert.equal(sha256(round.content), expectedDigest, `round.content SHA-256 mismatch on ${item.planId} v${item.version}`);
    }

    // ── 10. Serve mode vs one-shot canary mode ──────────────────────────────
    if (cli.serve) {
      // Log live user decisions on the 2 open waiting gates while serving.
      for (const [label, waiter] of [
        ["🐙 Bloque 1", waiter1],
        ["🧬 feedcolors-", waiter2],
      ] as const) {
        void waiter.result
          .then((reply) => {
            if (reply.status === 200) {
              const dec = reply.json<GateDecision>();
              console.log(
                `[canary --serve] Decision received for "${label}" (${dec.planId} v${dec.version}): ` +
                  `approved=${dec.approved}${dec.feedback ? ` feedback=${JSON.stringify(dec.feedback)}` : ""}`,
              );
            } else {
              console.log(`[canary --serve] Waiter for "${label}" closed with HTTP ${reply.status}`);
            }
          })
          .catch(() => {
            // Expected on shutdown abort.
          });
      }

      console.log(`Asis Block 2 Canary Sandbox Ready (NO browser opened)`);
      console.log(`  Planner URL: http://${LOOPBACK}:${port}/planner`);
      console.log(`  Inbox URL:   http://${LOOPBACK}:${port}/`);
      console.log(`  Mode:        ${cli.apiOnly ? "api-only" : "full-ui"}`);
      console.log(`  Sandbox dir: ${tmpRoot}`);
      console.log(`  Seeded:      2 projects, 3 plans (2 waiting with live waiters: "🐙 Bloque 1", "🧬 feedcolors-"; 1 approved v1->v2: "Arquitectura Beta")`);
      console.log(`  Press Ctrl+C or send SIGTERM to stop and clean up.`);

      await new Promise<void>((resolveSignal) => {
        const onStop = () => {
          process.off("SIGINT", onStop);
          process.off("SIGTERM", onStop);
          resolveSignal();
        };
        process.on("SIGINT", onStop);
        process.on("SIGTERM", onStop);
      });
      return null;
    }

    return {
      ok: true,
      mode: cli.apiOnly ? "api-only" : "full-ui",
      port,
      projects: projects.length,
      plans: plans.map((p) => ({ id: p.id, title: p.title, status: p.status, version: p.version })),
      assetsChecked: packedAssetPaths.length,
      conflictVerified: true,
      sseEvents: [...new Set(sse.events.map((e) => e.type))],
    };
  } finally {
    // ── Guaranteed Teardown ─────────────────────────────────────────────────
    for (const waiter of waiters) waiter.abort();
    await Promise.allSettled(waiters.map((w) => w.result));
    if (sse) await sse.close().catch(() => {});
    if (inbox) await inbox.stop();
    rmSync(tmpRoot, { recursive: true, force: true });
    assert.ok(!existsSync(tmpRoot), `Canary sandbox directory still exists after cleanup: ${tmpRoot}`);
  }
}

const summary = await main();
if (summary) {
  console.log(JSON.stringify({ ...summary, cleanup: true }));
}
process.exit(process.exitCode ?? 0);
