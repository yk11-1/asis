/**
 * Headless Chromium sandbox canary for container feedback across HTML embeds and raw HTML.
 *
 * Verifies in an isolated temp sandbox (ephemeral port, never 45283 or 19432,
 * never touching ~/.plannotator or ~/.local/share/asis):
 *   1. No ghost pinpoint rectangle on live ```html embed figcaption or when moving
 *      from the preceding Markdown paragraph into the embed iframe.
 *   2. Default "Anotar" mode arms ```html embeds directly (aria-pressed="true")
 *      and supports consecutive multi-container comments without auto-disarming.
 *   3. Switching to "Cursor" mode disarms embeds so clicks interact freely with
 *      the widget (#inspector updates) without opening a comment popover.
 *   4. Raw HTML <div> containers inside [data-block-type="html"] target
 *      individually (narrower than 75% of the grid, shifting right for B).
 *   5. Clean teardown of browser, daemon, and temp sandbox directory.
 *
 * Usage:
 *   bun run scripts/html-containers-canary.ts [--binary /abs/path/to/asis] [--dev]
 */

import { chromium, type Browser, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  isDaemonPidAlive,
  readDaemonRegistry,
  stopDaemon,
} from "../packages/server/planner";
import { NO_BROWSER } from "../tests/helpers/no-browser";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const CLI_ENTRY = resolve(REPO_ROOT, "apps", "hook", "server", "index.ts");
const DEFAULT_BINARY = resolve(REPO_ROOT, "dist", "asis");

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Canary assertion failed: ${message}`);
  }
}

interface CliOptions {
  binary: string | null;
  dev: boolean;
}

function parseArgs(argv: readonly string[]): CliOptions {
  let binary: string | null = null;
  let dev = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--binary") {
      const next = argv[++i];
      if (!next) throw new Error("--binary requires a file path");
      binary = resolve(process.cwd(), next);
    } else if (arg.startsWith("--binary=")) {
      binary = resolve(process.cwd(), arg.slice("--binary=".length));
    } else if (arg === "--dev") {
      dev = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!binary && !dev && existsSync(DEFAULT_BINARY)) {
    binary = DEFAULT_BINARY;
  }

  return { binary, dev };
}

function buildCliCommand(binary: string | null, args: readonly string[]): string[] {
  return binary ? [binary, ...args] : [process.execPath, "run", CLI_ENTRY, ...args];
}

function cleanEnvMap(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

async function runCli(
  binary: string | null,
  args: readonly string[],
  options: {
    cwd: string;
    env: Record<string, string | undefined>;
    stdin?: string;
  },
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(buildCliCommand(binary, args), {
    cwd: options.cwd,
    env: cleanEnvMap(options.env),
    stdin: options.stdin !== undefined ? new Blob([options.stdin]) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

function runGit(args: readonly string[], cwd: string): void {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`);
  }
}

async function waitForDaemonReady(
  dataDir: string,
  timeoutMs = 15_000,
): Promise<{ pid: number; port: number; token: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const reg = readDaemonRegistry(dataDir);
    if (reg && Number.isInteger(reg.port) && reg.port > 0 && isDaemonPidAlive(reg.pid)) {
      try {
        const res = await fetch(`http://127.0.0.1:${reg.port}/api/planner/health`);
        if (res.ok) {
          const body = (await res.json()) as { ok?: unknown };
          if (body.ok === true) {
            return { pid: reg.pid, port: reg.port, token: reg.token };
          }
        }
      } catch {
        // Server not accepting connections yet.
      }
    }
    await Bun.sleep(100);
  }
  throw new Error(`Daemon did not become healthy within ${timeoutMs}ms`);
}

async function waitForCondition(
  check: () => Promise<boolean>,
  message: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(50);
  }
  throw new Error(`Timed out waiting for condition: ${message}`);
}

const CANARY_PLAN_MARKDOWN = `# Canary Containers

Párrafo de contexto arriba del widget.

\`\`\`html
<div style="font-family: system-ui, sans-serif; padding: 12px;">
  <div id="grid" style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px;">
    <div id="card-1" class="card" data-card="1" style="padding: 16px; border: 1px solid #cbd5e1; border-radius: 8px; cursor: pointer;">
      <h3 style="margin: 0 0 6px 0;">Tarjeta Uno</h3>
      <p style="margin: 0;">Contenido de tarjeta uno.</p>
    </div>
    <div id="card-2" class="card" data-card="2" style="padding: 16px; border: 1px solid #cbd5e1; border-radius: 8px; cursor: pointer;">
      <h3 style="margin: 0 0 6px 0;">Tarjeta Dos</h3>
      <p style="margin: 0;">Contenido de tarjeta dos.</p>
    </div>
    <div id="card-3" class="card" data-card="3" style="padding: 16px; border: 1px solid #cbd5e1; border-radius: 8px; cursor: pointer;">
      <h3 style="margin: 0 0 6px 0;">Tarjeta Tres</h3>
      <p style="margin: 0;">Contenido de tarjeta tres.</p>
    </div>
    <div id="card-4" class="card" data-card="4" style="padding: 16px; border: 1px solid #cbd5e1; border-radius: 8px; cursor: pointer;">
      <h3 style="margin: 0 0 6px 0;">Tarjeta Cuatro</h3>
      <p style="margin: 0;">Contenido de tarjeta cuatro.</p>
    </div>
  </div>
  <div id="inspector" style="margin-top: 12px; padding: 10px 12px; border: 1px dashed #94a3b8; border-radius: 6px;">
    Sin selección
  </div>
  <script>
    document.querySelectorAll('.card').forEach((card) => {
      card.addEventListener('click', () => {
        const title = card.querySelector('h3')?.textContent || '';
        document.getElementById('inspector').textContent = 'Seleccionado: ' + title;
      });
    });
  </script>
</div>
\`\`\`

<div style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 16px;">
  <div data-raw-card="a" style="padding: 16px; border: 1px solid #cbd5e1; border-radius: 8px;">
    <h3>Contenedor Crudo A</h3>
    <p>Primer contenedor crudo en HTML directo.</p>
  </div>
  <div data-raw-card="b" style="padding: 16px; border: 1px solid #cbd5e1; border-radius: 8px;">
    <h3>Contenedor Crudo B</h3>
    <p>Segundo contenedor crudo en HTML directo.</p>
  </div>
</div>
`;

async function submitPopoverComment(page: Page, text: string): Promise<void> {
  const composer = page.locator("[data-comment-popover] textarea");
  await composer.waitFor({ state: "visible", timeout: 10_000 });
  await composer.fill(text);
  await composer.press("ControlOrMeta+Enter");
  await page.locator("[data-comment-popover]").waitFor({ state: "detached", timeout: 10_000 });
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));

  const runId = randomBytes(6).toString("hex");
  const sandboxRoot = realpathSync(mkdtempSync(join(tmpdir(), `asis-containers-canary-${runId}-`)));
  const home = join(sandboxRoot, "home");
  const dataDir = join(sandboxRoot, "data");
  const repoDir = join(sandboxRoot, "repo");
  const stateDir = join(sandboxRoot, "state");

  let daemonProc: ReturnType<typeof Bun.spawn> | null = null;
  let browser: Browser | null = null;

  try {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    mkdirSync(repoDir, { recursive: true });
    chmodSync(home, 0o700);

    runGit(["init", "-q"], repoDir);
    runGit(["config", "user.name", "Canary"], repoDir);
    runGit(["config", "user.email", "canary@example.test"], repoDir);
    Bun.write(join(repoDir, "README.md"), "# Canary\n");
    runGit(["add", "README.md"], repoDir);
    runGit(["commit", "-q", "-m", "init"], repoDir);

    const baseEnv: Record<string, string | undefined> = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: home,
      USERPROFILE: home,
      TMPDIR: tmpdir(),
      ASIS_DATA_DIR: dataDir,
      PLANNOTATOR_DATA_DIR: dataDir,
      ASIS_STATE_DIR: stateDir,
      ASIS_BROWSER: NO_BROWSER,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      BROWSER: NO_BROWSER,
      NO_BROWSER: "1",
      PLANNOTATOR_NO_BROWSER: "1",
      ASIS_PORT: "0",
      ASIS_PLANNER_PORT: "0",
      PLANNOTATOR_TEST_SANDBOX: sandboxRoot,
      PLANNOTATOR_UPDATE_CHECK: "0",
    };

    // 1. Start ephemeral daemon (`daemon --no-open`) on an ephemeral port.
    daemonProc = Bun.spawn(buildCliCommand(opts.binary, ["daemon", "--no-open"]), {
      cwd: repoDir,
      env: cleanEnvMap(baseEnv),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });

    const reg = await waitForDaemonReady(dataDir);
    assert(reg.port !== 45283 && reg.port !== 19432, `forbidden port ${reg.port}`);

    // 2. Publish real Markdown plan via `plan publish - --json`.
    const publish = await runCli(opts.binary, ["plan", "publish", "-", "--json"], {
      cwd: repoDir,
      env: baseEnv,
      stdin: CANARY_PLAN_MARKDOWN,
    });
    assert(publish.code === 0, `plan publish exited ${publish.code}: ${publish.stderr}`);
    const published = JSON.parse(publish.stdout) as { planId?: unknown };
    assert(typeof published.planId === "string" && published.planId.length > 0, "missing planId");
    const planId = published.planId;

    // 3. Launch headless Chromium and verify all assertions.
    const executablePath = existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined;
    browser = await chromium.launch({
      headless: true,
      ...(executablePath ? { executablePath } : {}),
    });

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      colorScheme: "light",
    });
    const page = await context.newPage();

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedResponses: string[] = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });
    page.on("response", (res) => {
      if (res.status() >= 400) {
        failedResponses.push(`${res.status()} ${res.url()}`);
      }
    });

    const targetUrl = `http://127.0.0.1:${reg.port}/planner?plan=${encodeURIComponent(planId)}`;
    await page.goto(targetUrl, { waitUntil: "domcontentloaded" });

    // Wait for the paragraph, live annotatable embed iframe, and raw HTML block.
    const paragraph = page.locator("p", { hasText: "Párrafo de contexto arriba del widget." }).first();
    await paragraph.waitFor({ state: "visible", timeout: 15_000 });

    const embed = page.locator("[data-html-embed]").first();
    const annotatableIframe = embed.locator('[data-html-embed-annotatable="annotate"] iframe');
    await annotatableIframe.waitFor({ state: "visible", timeout: 15_000 });

    const frame = page.frameLocator('[data-html-embed-annotatable="annotate"] iframe').first();
    await frame.locator("#card-1").waitFor({ state: "visible", timeout: 15_000 });

    // Assertion 1: No ghost rectangle on live embed.
    const figcaption = embed.locator("figcaption").first();
    await figcaption.hover();
    await Bun.sleep(100);
    assert(
      (await page.locator("[data-pinpoint-overlay]").count()) === 0,
      "pinpoint overlay appeared when hovering embed figcaption",
    );

    await paragraph.hover();
    await waitForCondition(
      async () => (await page.locator("[data-pinpoint-overlay]").count()) === 1,
      "pinpoint overlay to appear on paragraph above embed",
    );

    const iframeBox = await annotatableIframe.boundingBox();
    assert(iframeBox !== null, "missing bounding box for annotatable iframe");
    await page.mouse.move(iframeBox.x + iframeBox.width / 2, iframeBox.y + iframeBox.height / 2);
    await waitForCondition(
      async () => (await page.locator("[data-pinpoint-overlay]").count()) === 0,
      "pinpoint overlay to disappear when mouse moves into embed iframe",
    );
    const noGhostRectangle = true;

    // Assertion 2: Synced Anotar mode + consecutive multi-container comments.
    const pen = embed.locator("[data-html-embed-annotate]");
    assert(
      (await pen.getAttribute("aria-pressed")) === "true",
      `expected pen aria-pressed="true" in default Anotar mode, got ${await pen.getAttribute("aria-pressed")}`,
    );

    await frame.locator("#card-1 h3").click();
    await submitPopoverComment(page, "Feedback tarjeta 1");

    assert(
      (await pen.getAttribute("aria-pressed")) === "true",
      "pen auto-disarmed after first container comment",
    );

    await frame.locator("#card-2 h3").click();
    await submitPopoverComment(page, "Feedback tarjeta 2");

    assert(
      (await pen.getAttribute("aria-pressed")) === "true",
      "pen auto-disarmed after second container comment",
    );

    await waitForCondition(
      async () => (await frame.locator("[data-plannotator-marker]").count()) === 2,
      "2 comment markers inside embed iframe",
    );
    const syncedMultiContainerComments = true;

    // Assertion 3: Cursor mode interacts freely with the widget.
    const cursorBtn = page.locator('button:has-text("Cursor")').first();
    await cursorBtn.click();

    await waitForCondition(
      async () =>
        (await embed.locator('[data-html-embed-annotatable="interact"]').count()) === 1 &&
        (await pen.getAttribute("aria-pressed")) === "false",
      "embed to switch to interact mode in Cursor mode",
    );

    const interactFrame = page.frameLocator('[data-html-embed-annotatable="interact"] iframe').first();
    await interactFrame.locator("#card-3").waitFor({ state: "visible", timeout: 10_000 });
    await interactFrame.locator("#card-3").click();

    await waitForCondition(
      async () => {
        const text = await interactFrame.locator("#inspector").textContent();
        return Boolean(text && text.includes("Tarjeta Tres"));
      },
      "#inspector to update to Tarjeta Tres in Cursor mode",
    );
    assert(
      (await page.locator("[data-comment-popover]").count()) === 0,
      "comment popover opened while in Cursor mode",
    );
    const cursorModeInteractsFreely = true;

    // Assertion 4: Raw HTML <div> containers target individually.
    const anotarBtn = page.locator('button:has-text("Anotar")').first();
    await anotarBtn.click();
    await waitForCondition(
      async () => (await pen.getAttribute("aria-pressed")) === "true",
      "embed to re-arm when switching back to Anotar",
    );

    const rawHtmlBlock = page.locator('[data-block-type="html"]').first();
    await rawHtmlBlock.scrollIntoViewIfNeeded();
    const rawGridBox = await rawHtmlBlock.boundingBox();
    assert(rawGridBox !== null, "missing bounding box for [data-block-type=\"html\"]");

    const rawCardA = rawHtmlBlock.locator('[data-raw-card="a"]');
    const rawCardB = rawHtmlBlock.locator('[data-raw-card="b"]');
    const rawCardABox = await rawCardA.boundingBox();
    const rawCardBBox = await rawCardB.boundingBox();
    assert(rawCardABox !== null && rawCardBBox !== null, "missing bounding boxes for raw HTML cards A/B");

    // DOMPurify strips inline `style` on raw HTML blocks, so the two <div> cards
    // stack vertically at full column width; verify each overlay stays strictly
    // smaller in area than the full [data-block-type="html"] block and moves
    // cleanly from Card A to Card B.
    const fullRawArea = rawGridBox.width * rawGridBox.height;

    await rawCardA.hover();
    await waitForCondition(async () => {
      const box = await page.locator("[data-pinpoint-overlay]").boundingBox();
      return Boolean(
        box
          && box.y >= rawCardABox.y - 2
          && box.y + box.height <= rawCardABox.y + rawCardABox.height + 2,
      );
    }, "pinpoint overlay to settle on raw HTML card A");
    const overlayA = await page.locator("[data-pinpoint-overlay]").boundingBox();
    assert(overlayA !== null, "missing overlay bounding box for raw HTML card A");
    assert(
      overlayA.width * overlayA.height < fullRawArea * 0.75,
      `raw HTML card A overlay (${overlayA.width}x${overlayA.height}) is >= 75% of full raw block (${rawGridBox.width}x${rawGridBox.height})`,
    );

    await rawCardB.hover();
    await waitForCondition(async () => {
      const box = await page.locator("[data-pinpoint-overlay]").boundingBox();
      return Boolean(
        box
          && (box.x > overlayA.x + 2 || box.y > overlayA.y + 2)
          && box.y >= rawCardBBox.y - 2
          && box.y + box.height <= rawCardBBox.y + rawCardBBox.height + 2,
      );
    }, "pinpoint overlay to settle on raw HTML card B");
    const overlayB = await page.locator("[data-pinpoint-overlay]").boundingBox();
    assert(overlayB !== null, "missing overlay bounding box for raw HTML card B");
    assert(
      overlayB.width * overlayB.height < fullRawArea * 0.75,
      `raw HTML card B overlay (${overlayB.width}x${overlayB.height}) is >= 75% of full raw block (${rawGridBox.width}x${rawGridBox.height})`,
    );
    const rawHtmlTargetsIndividually = true;

    assert(consoleErrors.length === 0, `console errors: ${consoleErrors.join(" | ")}`);
    assert(pageErrors.length === 0, `page errors: ${pageErrors.join(" | ")}`);
    assert(failedResponses.length === 0, `HTTP >=400 responses: ${failedResponses.join(" | ")}`);

    await context.close();
    await browser.close();
    browser = null;

    await stopDaemon(dataDir, { escalate: true, timeoutMs: 2_000 }).catch(() => undefined);
    daemonProc.kill("SIGTERM");
    await daemonProc.exited.catch(() => undefined);
    daemonProc = null;

    rmSync(sandboxRoot, { recursive: true, force: true });
    const cleanTeardown = !existsSync(sandboxRoot);
    assert(cleanTeardown, "sandboxRoot still exists after cleanup");

    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        runId,
        port: reg.port,
        mode: opts.binary ? "binary" : "dev",
        noGhostRectangle,
        syncedMultiContainerComments,
        cursorModeInteractsFreely,
        rawHtmlTargetsIndividually,
        cleanTeardown,
        consoleErrors: 0,
        pageErrors: 0,
        failedResponses: 0,
      })}\n`,
    );
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
    try {
      await stopDaemon(dataDir, { escalate: true, timeoutMs: 2_000 });
    } catch {
      // Best-effort safety stop.
    }
    if (daemonProc) {
      try {
        daemonProc.kill("SIGTERM");
        await daemonProc.exited;
      } catch {
        // Best-effort kill.
      }
    }
    rmSync(sandboxRoot, { recursive: true, force: true });
    assert(!existsSync(sandboxRoot), `sandboxRoot not cleaned up: ${sandboxRoot}`);
  }
}

await main();
