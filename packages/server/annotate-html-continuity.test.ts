/**
 * R3 end-to-end HTML annotation continuity, atomic receipts, persistent
 * idempotent ledger, real HTML bridge anchor resolution, draft persistence,
 * negative controls, and concurrency controls.
 *
 * Drives the real Bun annotate server (`startAnnotateServer`), the real CLI
 * entrypoint (`apps/hook/server/index.ts`), the real persistent ledger
 * (`AnnotateContinuityLedger`), and the real HTML bridge (`BRIDGE_SCRIPT` +
 * `mergeUnanchoredIds`) inside an isolated sandbox without opening a browser
 * or touching real user data.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AnnotateContinuityLedger,
  sha256Hex,
  type StrictAnnotateDecision,
} from "@plannotator/shared/annotate-continuity-ledger";
import { deriveAnnotateHistorySlug } from "@plannotator/shared/annotate-history";
import { getPlannotatorDataDir } from "@plannotator/shared/data-dir";
import { BRIDGE_SCRIPT } from "../ui/components/html-viewer/bridge-script";
import { AnnotationType, type Annotation } from "../ui/types";
import { mergeUnanchoredIds } from "../ui/components/html-viewer/unanchored";
import { removeStubbedHtml, stubHookDistHtml } from "../../tests/helpers/hook-dist-stub";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { startAnnotateServer } from "./annotate";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const CLI_ENTRY = join(REPO_ROOT, "apps", "hook", "server", "index.ts");
const MINIMAL_UI_HTML = "<html><body>Plannotator</body></html>";

const uiRequire = createRequire(join(REPO_ROOT, "packages", "ui", "package.json"));
const regRequire = createRequire(uiRequire.resolve("@happy-dom/global-registrator"));
const { Window: HappyDomWindow } = regRequire("happy-dom") as {
  Window: new (opts?: { url?: string }) => {
    document: Document;
    Element: typeof Element;
    MessageEvent: typeof MessageEvent;
    parent: unknown;
    eval: (code: string) => unknown;
    dispatchEvent: (event: Event) => boolean;
    close: () => Promise<void> | void;
  };
};

const ENV_KEYS = [
  "PLANNOTATOR_DATA_DIR",
  "PLANNOTATOR_PORT",
  "PLANNOTATOR_REMOTE",
  "PLANNOTATOR_AI",
  "PLANNOTATOR_ANNOTATE_HISTORY",
  "PLANNOTATOR_FEEDBACK_HISTORY",
  "PLANNOTATOR_BROWSER",
  "PLANNOTATOR_RELAY_URL",
  "PLANNOTATOR_INBOX_CONNECT",
  "ASIS_DATA_DIR",
  "ASIS_PORT",
  "ASIS_REMOTE",
  "ASIS_AI",
  "ASIS_ANNOTATE_HISTORY",
  "ASIS_FEEDBACK_HISTORY",
  "ASIS_BROWSER",
  "ASIS_RELAY_URL",
  "ASIS_INBOX_CONNECT",
  "ASIS_CWD",
] as const;

function buildSampleHtml(opts: {
  heroText: string;
  footerText: string;
  keepHeroCardA?: boolean;
  extraSection?: string;
}): string {
  const keepHeroCardA = opts.keepHeroCardA ?? true;
  return [
    "<!doctype html>",
    "<html lang=\"es\">",
    "<head><meta charset=\"utf-8\"><title>Ficha R3</title></head>",
    "<body>",
    "  <main>",
    keepHeroCardA
      ? `    <section id="hero"><h1>Encabezado estable</h1><p id="card-a">${opts.heroText}</p></section>`
      : `    <section id="hero"><h1>Encabezado estable</h1><p>${opts.heroText}</p></section>`,
    ...(opts.extraSection ? [`    ${opts.extraSection}`] : []),
    "    <section id=\"body\"><p>Contenido preservado intacto entre rondas.</p></section>",
    `    <footer id="footer-note"><p>${opts.footerText}</p></footer>`,
    "  </main>",
    "</body>",
    "</html>",
  ].join("\n");
}

function buildSandboxChildEnv(
  base: NodeJS.ProcessEnv,
  opts: { cwd: string; dataDir: string },
): Record<string, string | undefined> {
  return {
    ...base,
    PLANNOTATOR_CWD: opts.cwd,
    PLANNOTATOR_DATA_DIR: opts.dataDir,
    PLANNOTATOR_REMOTE: "0",
    PLANNOTATOR_AI: "disabled",
    PLANNOTATOR_BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
    PLANNOTATOR_INBOX_CONNECT: "0",
    PLANNOTATOR_ANNOTATE_HISTORY: "1",
    PLANNOTATOR_FEEDBACK_HISTORY: "1",
    ASIS_CWD: opts.cwd,
    ASIS_DATA_DIR: opts.dataDir,
    ASIS_REMOTE: "0",
    ASIS_PORT: "",
    ASIS_AI: "disabled",
    ASIS_BROWSER: NO_BROWSER,
    ASIS_RELAY_URL: "http://127.0.0.1:9",
    ASIS_INBOX_CONNECT: "0",
    ASIS_ANNOTATE_HISTORY: "1",
    ASIS_FEEDBACK_HISTORY: "1",
  };
}

/**
 * Evaluate the real HTML viewer `BRIDGE_SCRIPT` inside an isolated HappyDOM
 * window (zero global DOM mutation) over the `rawHtml` from `/api/plan` and
 * annotations from `/api/draft`.
 */
async function probeRealBridgeRestoration(
  rawHtml: string,
  annotations: Annotation[],
): Promise<{
  bridgeUnanchoredIds: string[];
  mergedUnanchoredIds: string[];
  scrolledTargets: Array<{ id: string | null; text: string | null; parentId: string | null }>;
}> {
  const win = new HappyDomWindow({ url: "http://localhost/" });
  const unanchoredReports: string[][] = [];
  const scrolledTargets: Array<{ id: string | null; text: string | null; parentId: string | null }> = [];
  const fakeParent = {
    postMessage: (msg: unknown) => {
      if (!msg || typeof msg !== "object") return;
      const record = msg as { type?: unknown; ids?: unknown };
      if (record.type === "plannotator-bridge-unanchored" && Array.isArray(record.ids)) {
        unanchoredReports.push(record.ids as string[]);
      }
    },
  };
  Object.defineProperty(win, "parent", { value: fakeParent });
  const originalScrollIntoView = win.Element.prototype.scrollIntoView;
  win.Element.prototype.scrollIntoView = function (this: Element) {
    scrolledTargets.push({
      id: this.id || null,
      text: this.textContent ?? null,
      parentId: this.parentElement?.id || null,
    });
  };

  try {
    win.document.open();
    win.document.write(rawHtml);
    win.document.close();
    win.eval(BRIDGE_SCRIPT);

    const postToBridge = (data: Record<string, unknown>) => {
      win.dispatchEvent(new win.MessageEvent("message", { data, source: fakeParent as unknown as Window }));
    };

    for (const ann of annotations) {
      postToBridge({
        type: "plannotator-bridge-find-and-mark",
        id: ann.id,
        originalText: ann.originalText,
        annotationType: ann.type === AnnotationType.DELETION ? "deletion" : "comment",
        anchor: ann.htmlAnchor,
      });
    }
    postToBridge({ type: "plannotator-bridge-report-unanchored" });
    const reportDeadline = Date.now() + 2_000;
    while (unanchoredReports.length === 0 && Date.now() < reportDeadline) {
      await Bun.sleep(10);
    }
    expect(unanchoredReports.length).toBeGreaterThan(0);

    for (const ann of annotations) {
      postToBridge({ type: "plannotator-bridge-scroll-to", id: ann.id });
    }
    await Bun.sleep(20);

    const bridgeUnanchoredIds = unanchoredReports.at(-1)!;
    const mergedUnanchoredIds = mergeUnanchoredIds({
      bridgeIds: bridgeUnanchoredIds,
      annotations,
      createdIds: new Set<string>(),
    });
    return { bridgeUnanchoredIds, mergedUnanchoredIds, scrolledTargets };
  } finally {
    win.Element.prototype.scrollIntoView = originalScrollIntoView;
    await win.close();
  }
}

interface SpawnedCliSession {
  url: string;
  stderr: () => string;
  stdout: () => string;
  waitExit: () => Promise<{ exitCode: number; stdout: string; stderr: string }>;
  kill: () => void;
}

let distStubs: string[] = [];

beforeAll(() => {
  distStubs = stubHookDistHtml();
});

afterAll(() => {
  removeStubbedHtml(distStubs);
});

describe("annotate HTML continuity, strict receipts, persistent ledger, and concurrency (R3)", () => {
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
  let root = "";
  let workspaceDir = "";
  let dataDir = "";
  const servers: Array<{ stop: () => void }> = [];
  const activeCliChildren: Array<{ cleanup: () => Promise<void> }> = [];

  beforeEach(() => {
    for (const key of ENV_KEYS) saved[key] = process.env[key];
    root = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-html-r3-")));
    workspaceDir = join(root, "workspace");
    dataDir = join(root, "data");
    mkdirSync(workspaceDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });

    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    process.env.ASIS_DATA_DIR = dataDir;
    delete process.env.PLANNOTATOR_PORT;
    delete process.env.ASIS_PORT;
    process.env.PLANNOTATOR_REMOTE = "0";
    process.env.ASIS_REMOTE = "0";
    process.env.PLANNOTATOR_AI = "disabled";
    process.env.ASIS_AI = "disabled";
    process.env.PLANNOTATOR_ANNOTATE_HISTORY = "1";
    process.env.ASIS_ANNOTATE_HISTORY = "1";
    process.env.PLANNOTATOR_FEEDBACK_HISTORY = "1";
    process.env.ASIS_FEEDBACK_HISTORY = "1";
    process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
    process.env.ASIS_BROWSER = NO_BROWSER;
    process.env.PLANNOTATOR_RELAY_URL = "http://127.0.0.1:9";
    process.env.ASIS_RELAY_URL = "http://127.0.0.1:9";
    process.env.PLANNOTATOR_INBOX_CONNECT = "0";
    process.env.ASIS_INBOX_CONNECT = "0";
    process.env.ASIS_CWD = workspaceDir;
  });

  afterEach(async () => {
    for (const child of activeCliChildren.splice(0)) {
      await child.cleanup();
    }
    for (const server of servers.splice(0)) server.stop();
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key]!;
    }
    rmSync(root, { recursive: true, force: true });
  });

  async function spawnCliAnnotate(args: string[]): Promise<SpawnedCliSession> {
    const child = Bun.spawn([process.execPath, CLI_ENTRY, "annotate", ...args], {
      cwd: workspaceDir,
      env: buildSandboxChildEnv(process.env, { cwd: workspaceDir, dataDir }),
      stdout: "pipe",
      stderr: "pipe",
    });

    const sinks = { stdout: "", stderr: "" };
    const drain = async (stream: ReadableStream<Uint8Array>, key: "stdout" | "stderr") => {
      const decoder = new TextDecoder();
      try {
        for await (const chunk of stream) {
          sinks[key] += decoder.decode(chunk, { stream: true });
        }
      } catch {
        // Stream closes on exit.
      }
    };
    const drained = Promise.all([drain(child.stdout, "stdout"), drain(child.stderr, "stderr")]);
    let exited = false;
    const handle = {
      cleanup: async () => {
        if (exited) return;
        child.kill();
        await child.exited;
        await drained;
        exited = true;
      },
    };
    activeCliChildren.push(handle);

    const deadline = Date.now() + 20_000;
    let url = "";
    while (Date.now() < deadline) {
      const match = sinks.stderr.match(/Plannotator session ready: (http:\/\/[^\s]+)/);
      if (match) {
        url = match[1]!;
        break;
      }
      await Bun.sleep(25);
    }
    if (!url) {
      await handle.cleanup();
      throw new Error(`CLI annotate did not emit ready URL. stderr=${sinks.stderr}`);
    }

    return {
      url,
      stderr: () => sinks.stderr,
      stdout: () => sinks.stdout,
      waitExit: async () => {
        const exitCode = await child.exited;
        await drained;
        exited = true;
        return { exitCode, stdout: sinks.stdout, stderr: sinks.stderr };
      },
      kill: () => child.kill(),
    };
  }

  function spawnCliExpectImmediateFailure(args: string[]) {
    return Bun.spawnSync([process.execPath, CLI_ENTRY, "annotate", ...args], {
      cwd: workspaceDir,
      env: buildSandboxChildEnv(process.env, { cwd: workspaceDir, dataDir }),
      stdout: "pipe",
      stderr: "pipe",
      timeout: 15_000,
    });
  }

  const makeAnnotation = (id: string, text: string, originalText: string, selector = "#card-a"): Annotation => ({
    id,
    blockId: "",
    startOffset: 0,
    endOffset: 0,
    type: AnnotationType.COMMENT,
    text,
    originalText,
    createdA: Date.now(),
    htmlAnchor: {
      selector,
      tagName: "p",
      text: originalText,
    },
  });

  test("round 1 & round 2 CLI gate: canonical path, atomic 0600 receipts, persistent ledger recovery, 3 reopen observations, and approve exit 0", async () => {
    const htmlPath = join(workspaceDir, "ficha.html");
    const v1 = buildSampleHtml({
      heroText: "Texto inicial de elemento A",
      footerText: "Pie inicial de elemento B",
    });
    writeFileSync(htmlPath, v1, "utf8");
    const canonicalHtml = realpathSync(htmlPath);
    const hashV1 = sha256Hex(v1);

    const receiptsDir = join(root, "receipts");
    mkdirSync(receiptsDir, { recursive: true });
    const receipt1Path = join(receiptsDir, "round-1.json");
    const receipt2Path = join(receiptsDir, "round-2.json");
    const receipt3ApprovePath = join(receiptsDir, "round-3-approve.json");
    const ledgerPath = join(dataDir, "continuity", "ledger.jsonl");

    // --- Round 1 via real CLI (`--gate --json --require-approval --result-file`) ---
    const cli1 = await spawnCliAnnotate([
      canonicalHtml,
      "--gate",
      "--json",
      "--require-approval",
      "--result-file",
      receipt1Path,
    ]);
    expect(cli1.stdout()).toBe("");

    const plan1Res = await fetch(`${cli1.url}/api/plan`);
    expect(plan1Res.status).toBe(200);
    const plan1 = (await plan1Res.json()) as {
      mode: string;
      renderAs: string;
      filePath: string;
      rawHtml: string;
      serverSession: string;
      gate: boolean;
      previousPlan: string | null;
      versionInfo: { version: number; totalVersions: number; project: string };
    };
    expect(plan1.mode).toBe("annotate");
    expect(plan1.renderAs).toBe("html");
    expect(plan1.filePath).toBe(canonicalHtml);
    expect(plan1.gate).toBe(true);
    expect(plan1.serverSession).toBeTruthy();
    expect(plan1.rawHtml).toContain("Texto inicial de elemento A");
    expect(plan1.versionInfo.version).toBe(1);
    expect(plan1.previousPlan).toBeNull();

    const annA = makeAnnotation("ann-a", "Corregir A por texto validado", "Texto inicial de elemento A", "#card-a");
    expect(
      (
        await fetch(`${cli1.url}/api/draft`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ annotations: [annA], globalAttachments: [], draftGeneration: 1, ts: Date.now() }),
        })
      ).status,
    ).toBe(200);

    const feedbackA = "Ronda 1: cambiar Texto inicial de elemento A -> Texto corregido A";
    expect(
      (
        await fetch(`${cli1.url}/api/feedback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            feedback: feedbackA,
            annotations: [annA],
            serverSession: plan1.serverSession,
            draftGeneration: 2,
          }),
        })
      ).status,
    ).toBe(200);

    const exit1 = await cli1.waitExit();
    expect(exit1.exitCode).toBe(1);
    const parsedStdout1 = JSON.parse(exit1.stdout.trim()) as StrictAnnotateDecision;
    expect(parsedStdout1).toEqual({ decision: "annotated", feedback: feedbackA });
    const receipt1Raw = readFileSync(receipt1Path, "utf8");
    expect(receipt1Raw).toBe(exit1.stdout);
    if (process.platform !== "win32") {
      expect(statSync(receipt1Path).mode & 0o077).toBe(0);
    }

    // --- Real persistent ledger (`AnnotateContinuityLedger`) on disk ---
    const ledgerBeforeCrash = new AnnotateContinuityLedger(ledgerPath);
    expect(
      ledgerBeforeCrash.canCloseRound({
        resultFilePath: receipt1Path,
        receiptRound: 1,
        expectedRound: 1,
      }),
    ).toBe(true);

    const interrupted = ledgerBeforeCrash.applyIdempotent({
      filePath: canonicalHtml,
      round: 1,
      suggestionId: "sug-A",
      baseHash: hashV1,
      feedback: parsedStdout1.feedback!,
      targetOriginal: "Texto inicial de elemento A",
      replacement: "Texto corregido A",
      simulateCrashBeforeAck: true,
    });
    expect(interrupted.outcome).toBe("interrupted_before_ack");
    expect(ledgerBeforeCrash.get(canonicalHtml, 1, "sug-A")?.status).toBe("recibida");
    if (process.platform !== "win32") {
      expect(statSync(ledgerPath).mode & 0o077).toBe(0);
    }

    // Simulate process restart with a brand new ledger instance reading only from disk:
    const ledgerRecovered = new AnnotateContinuityLedger(ledgerPath);
    expect(ledgerRecovered.get(canonicalHtml, 1, "sug-A")?.status).toBe("recibida");

    const recoveredApply = ledgerRecovered.applyIdempotent({
      filePath: canonicalHtml,
      round: 1,
      suggestionId: "sug-A",
      baseHash: hashV1,
      feedback: parsedStdout1.feedback!,
      targetOriginal: "Texto inicial de elemento A",
      replacement: "Texto corregido A",
    });
    expect(recoveredApply.outcome).toBe("applied");
    expect(recoveredApply.recoveredFromPendingAck).toBe(true);
    expect(ledgerRecovered.get(canonicalHtml, 1, "sug-A")?.status).toBe("aplicada");
    const hashV2 = recoveredApply.currentHash;
    expect(hashV2).not.toBe(hashV1);

    // A fresh ledger instance re-delivering the exact same round/identity is a strict no-op:
    const ledgerReplay = new AnnotateContinuityLedger(ledgerPath);
    const duplicateRound = ledgerReplay.applyIdempotent({
      filePath: canonicalHtml,
      round: 1,
      suggestionId: "sug-A",
      baseHash: hashV1,
      feedback: parsedStdout1.feedback!,
      targetOriginal: "Texto inicial de elemento A",
      replacement: "OTRO",
    });
    expect(duplicateRound.outcome).toBe("noop_already_applied");
    expect(duplicateRound.currentHash).toBe(hashV2);

    // --- Round 2 reopening the SAME canonical HTML path via real CLI ---
    const cli2 = await spawnCliAnnotate([
      canonicalHtml,
      "--gate",
      "--json",
      "--require-approval",
      "--result-file",
      receipt2Path,
    ]);

    const plan2 = (await (await fetch(`${cli2.url}/api/plan`)).json()) as {
      filePath: string;
      rawHtml: string;
      diffHtml?: string;
      previousPlan: string | null;
      diffCurrent: string;
      serverSession: string;
      versionInfo: { version: number; totalVersions: number; project: string };
    };

    // Observation (a): corrected content in rawHtml/diffHtml and preservation of untouched HTML.
    expect(plan2.filePath).toBe(canonicalHtml);
    expect(plan2.rawHtml).toContain("Texto corregido A");
    expect(plan2.rawHtml).not.toContain("Texto inicial de elemento A");
    expect(plan2.rawHtml).toContain("Contenido preservado intacto entre rondas.");
    expect(plan2.rawHtml).toContain("Pie inicial de elemento B");

    // Observation (b): consultable history (versionInfo, previousPlan, diffHtml, /api/plan/versions, /api/plan/version).
    expect(plan2.versionInfo.version).toBe(2);
    expect(plan2.versionInfo.totalVersions).toBe(2);
    expect(plan2.previousPlan).toBe(v1);
    expect(plan2.diffHtml).toContain("<del class=\"plannotator-diff\">");
    expect(plan2.diffHtml).toContain("<ins class=\"plannotator-diff\">");
    expect(plan2.diffHtml).toContain("corregido");

    const versionsPayload = (await (await fetch(`${cli2.url}/api/plan/versions`)).json()) as {
      versions: Array<{ version: number }>;
    };
    expect(versionsPayload.versions.map((v) => v.version)).toEqual([1, 2]);
    const v1Fetched = (await (await fetch(`${cli2.url}/api/plan/version?v=1`)).json()) as { plan: string };
    const v2Fetched = (await (await fetch(`${cli2.url}/api/plan/version?v=2`)).json()) as { plan: string };
    expect(v1Fetched.plan).toBe(v1);
    expect(v2Fetched.plan).toContain("Texto corregido A");

    // Observation (c) after /api/feedback: submitted draft A was cleared on submit (not resurrected on reopen).
    expect((await fetch(`${cli2.url}/api/draft`)).status).toBe(204);

    // Annotate second element B in round 2, submit, verify receipt B without altering receipt A:
    const annB = makeAnnotation("ann-b", "Actualizar pie B", "Pie inicial de elemento B", "#footer-note");
    const feedbackB = "Ronda 2: cambiar Pie inicial de elemento B -> Pie corregido B";
    expect(
      (
        await fetch(`${cli2.url}/api/feedback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            feedback: feedbackB,
            annotations: [annB],
            serverSession: plan2.serverSession,
            draftGeneration: 3,
          }),
        })
      ).status,
    ).toBe(200);

    const exit2 = await cli2.waitExit();
    expect(exit2.exitCode).toBe(1);
    const parsedStdout2 = JSON.parse(exit2.stdout.trim()) as StrictAnnotateDecision;
    expect(parsedStdout2).toEqual({ decision: "annotated", feedback: feedbackB });
    expect(readFileSync(receipt2Path, "utf8")).toBe(exit2.stdout);
    if (process.platform !== "win32") {
      expect(statSync(receipt2Path).mode & 0o077).toBe(0);
    }
    expect(readFileSync(receipt1Path, "utf8")).toBe(receipt1Raw);

    const applyB = ledgerReplay.applyIdempotent({
      filePath: canonicalHtml,
      round: 2,
      suggestionId: "sug-B",
      baseHash: hashV2,
      feedback: parsedStdout2.feedback!,
      targetOriginal: "Pie inicial de elemento B",
      replacement: "Pie corregido B",
    });
    expect(applyB.outcome).toBe("applied");
    const hashV3 = applyB.currentHash;
    expect(hashV3).not.toBe(hashV2);
    expect(hashV3).not.toBe(hashV1);
    const finalHtml = readFileSync(canonicalHtml, "utf8");
    expect(finalHtml).toContain("Texto corregido A");
    expect(finalHtml).toContain("Pie corregido B");
    expect(finalHtml).toContain("Contenido preservado intacto entre rondas.");

    // --- Round 3 positive approval via CLI (`POST /api/approve` -> exit 0) ---
    const cli3 = await spawnCliAnnotate([
      canonicalHtml,
      "--gate",
      "--json",
      "--require-approval",
      "--result-file",
      receipt3ApprovePath,
    ]);
    const plan3 = (await (await fetch(`${cli3.url}/api/plan`)).json()) as { serverSession: string };
    expect(
      (
        await fetch(`${cli3.url}/api/approve`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ serverSession: plan3.serverSession }),
        })
      ).status,
    ).toBe(200);
    const exit3 = await cli3.waitExit();
    expect(exit3.exitCode).toBe(0);
    expect(JSON.parse(exit3.stdout.trim())).toEqual({ decision: "approved" });
    expect(readFileSync(receipt3ApprovePath, "utf8")).toBe(exit3.stdout);
    if (process.platform !== "win32") {
      expect(statSync(receipt3ApprovePath).mode & 0o077).toBe(0);
    }
    expect(
      ledgerReplay.canCloseRound({
        resultFilePath: receipt3ApprovePath,
        receiptRound: 3,
        expectedRound: 3,
      }),
    ).toBe(true);
  }, 40_000);

  test("exit 2 with decision on stdout when result-file publication fails after decision (pending delivery)", async () => {
    const htmlPath = join(workspaceDir, "raced.html");
    writeFileSync(htmlPath, buildSampleHtml({ heroText: "A", footerText: "B" }), "utf8");
    const canonicalHtml = realpathSync(htmlPath);
    const racedResult = join(root, "raced-result.json");
    const cli = await spawnCliAnnotate([
      canonicalHtml,
      "--gate",
      "--json",
      "--require-approval",
      "--result-file",
      racedResult,
    ]);

    const plan = (await (await fetch(`${cli.url}/api/plan`)).json()) as { serverSession: string };
    // Simulate another writer claiming the destination after startup validation.
    writeFileSync(racedResult, "existing-sentinel", { mode: 0o600 });

    expect(
      (
        await fetch(`${cli.url}/api/feedback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            feedback: "Anotacion pendiente de entrega",
            annotations: [makeAnnotation("a-race", "nota", "A")],
            serverSession: plan.serverSession,
          }),
        })
      ).status,
    ).toBe(200);

    const exit = await cli.waitExit();
    expect(exit.exitCode).toBe(2);
    expect(JSON.parse(exit.stdout.trim())).toEqual({
      decision: "annotated",
      feedback: "Anotacion pendiente de entrega",
    });
    expect(exit.stderr).toContain("EEXIST");
    expect(readFileSync(racedResult, "utf8")).toBe("existing-sentinel");
  }, 20_000);

  test("persistent ledger: same text with distinct identity IS applied, and external edit triggers conflict without overwriting", () => {
    const htmlPath = join(workspaceDir, "conflict.html");
    const initial = buildSampleHtml({ heroText: "Objetivo A", footerText: "Objetivo B" });
    writeFileSync(htmlPath, initial, "utf8");
    const canonicalPath = realpathSync(htmlPath);
    const hash1 = sha256Hex(initial);
    const ledgerPath = join(dataDir, "continuity", "conflict-ledger.jsonl");

    const ledger = new AnnotateContinuityLedger(ledgerPath);
    // Apply round 1 with suggestionId "id-1"
    const first = ledger.applyIdempotent({
      filePath: canonicalPath,
      round: 1,
      suggestionId: "id-1",
      baseHash: hash1,
      feedback: "Cambiar texto repetido",
      targetOriginal: "Objetivo A",
      replacement: "Objetivo A v2",
    });
    expect(first.outcome).toBe("applied");

    // Another comment with the EXACT same feedback text, but distinct identity ("id-2", round 2), IS processed:
    const ledgerReloaded = new AnnotateContinuityLedger(ledgerPath);
    const second = ledgerReloaded.applyIdempotent({
      filePath: canonicalPath,
      round: 2,
      suggestionId: "id-2",
      baseHash: first.currentHash,
      feedback: "Cambiar texto repetido",
      targetOriginal: "Objetivo B",
      replacement: "Objetivo B v2",
    });
    expect(second.outcome).toBe("applied");

    // External process edits target zone before round 3 applies -> conflict detected & suggestion preserved on disk:
    const externallyEdited = readFileSync(canonicalPath, "utf8").replace(
      "Objetivo B v2",
      "Editado externamente",
    );
    writeFileSync(canonicalPath, externallyEdited, "utf8");
    const conflict = ledgerReloaded.applyIdempotent({
      filePath: canonicalPath,
      round: 3,
      suggestionId: "id-3",
      baseHash: second.currentHash,
      feedback: "Ajustar Objetivo B v2",
      targetOriginal: "Objetivo B v2",
      replacement: "Objetivo B v3",
    });
    expect(conflict.outcome).toBe("conflict");

    const afterReload = new AnnotateContinuityLedger(ledgerPath);
    const storedConflict = afterReload.get(canonicalPath, 3, "id-3");
    expect(storedConflict?.status).toBe("conflict_pending_reconcile");
    expect(storedConflict?.feedback).toBe("Ajustar Objetivo B v2");
    expect(readFileSync(canonicalPath, "utf8")).toContain("Editado externamente");
  });

  test("observation (c) continuity across /api/host/close vs /api/feedback, real bridge anchor move vs deletion, and interrupt recovery", async () => {
    const htmlPath = join(workspaceDir, "continuity.html");
    const v1 = buildSampleHtml({
      heroText: "Ancla original A",
      footerText: "Pie B",
    });
    writeFileSync(htmlPath, v1, "utf8");
    const canonicalPath = realpathSync(htmlPath);
    const hostToken = "r3-continuity-host-token-0123456789abcdef";
    const project = `r3-continuity-${Date.now()}`;

    const annA = makeAnnotation("ann-a-keep", "Revisar ancla A", "Ancla original A", "#card-a");

    // 1) Interrupt BEFORE sending -> recover draft via /api/draft on reopen (even across symlink alias).
    const s1 = await startAnnotateServer({
      markdown: "",
      filePath: canonicalPath,
      htmlContent: MINIMAL_UI_HTML,
      rawHtml: v1,
      renderHtml: true,
      project,
      gate: true,
    });
    servers.push(s1);
    expect(
      (
        await fetch(`${s1.url}/api/draft`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ annotations: [annA], globalAttachments: [], draftGeneration: 1, ts: Date.now() }),
        })
      ).status,
    ).toBe(200);
    s1.stop();
    servers.pop();

    const aliasPath = join(workspaceDir, "continuity-alias.html");
    symlinkSync(canonicalPath, aliasPath);
    const s1Recovered = await startAnnotateServer({
      markdown: "",
      filePath: aliasPath,
      htmlContent: MINIMAL_UI_HTML,
      rawHtml: v1,
      renderHtml: true,
      project,
      gate: true,
    });
    servers.push(s1Recovered);
    const recoveredBeforeSend = await fetch(`${s1Recovered.url}/api/draft`);
    expect(recoveredBeforeSend.status).toBe(200);
    expect(((await recoveredBeforeSend.json()) as { annotations: Annotation[] }).annotations.map((a) => a.id)).toEqual([
      "ann-a-keep",
    ]);
    s1Recovered.stop();
    servers.pop();

    // 2) Agent close (/api/host/close) preserves draft A across edits that move or delete its anchor.
    const sHostClose = await startAnnotateServer({
      markdown: "",
      filePath: canonicalPath,
      htmlContent: MINIMAL_UI_HTML,
      rawHtml: v1,
      renderHtml: true,
      project,
      gate: true,
      hostControlToken: hostToken,
    });
    servers.push(sHostClose);
    const closeRes = await fetch(`${sHostClose.url}/api/host/close`, {
      method: "POST",
      headers: { Authorization: `Bearer ${hostToken}` },
    });
    expect(closeRes.status).toBe(200);
    expect(await closeRes.json()).toEqual({ unsentAnnotations: 1 });
    expect((await fetch(`${sHostClose.url}/api/draft?generation=9`, { method: "DELETE" })).status).toBe(200);
    sHostClose.stop();
    servers.pop();

    // 2a) Anchor/element moved in HTML (ONLY ONE id="card-a") -> real bridge re-anchors A onto #moved > #card-a.
    const vMoved = buildSampleHtml({
      heroText: "Otro texto en hero",
      footerText: "Pie B",
      keepHeroCardA: false,
      extraSection: '<section id="moved"><p id="card-a">Ancla original A</p></section>',
    });
    writeFileSync(canonicalPath, vMoved, "utf8");
    const sMoved = await startAnnotateServer({
      markdown: "",
      filePath: canonicalPath,
      htmlContent: MINIMAL_UI_HTML,
      rawHtml: vMoved,
      renderHtml: true,
      project,
      gate: true,
    });
    servers.push(sMoved);
    const movedPlan = (await (await fetch(`${sMoved.url}/api/plan`)).json()) as { rawHtml: string };
    const movedDraft = (await (await fetch(`${sMoved.url}/api/draft`)).json()) as {
      annotations: Annotation[];
    };
    expect(movedPlan.rawHtml.match(/id="card-a"/g)?.length).toBe(1);
    expect(movedDraft.annotations[0]?.id).toBe("ann-a-keep");
    const movedBridge = await probeRealBridgeRestoration(movedPlan.rawHtml, movedDraft.annotations);
    expect(movedBridge.bridgeUnanchoredIds).toEqual([]);
    expect(movedBridge.mergedUnanchoredIds).toEqual([]);
    expect(movedBridge.scrolledTargets).toEqual([
      { id: "card-a", text: "Ancla original A", parentId: "moved" },
    ]);
    sMoved.stop();
    servers.pop();

    // 2b) Anchor and quoted text deleted -> server restores draft A and real bridge reports it as Unanchored.
    const vDeleted = [
      "<!doctype html>",
      "<html><body><main><p>Contenido completamente distinto.</p></main></body></html>",
    ].join("\n");
    writeFileSync(canonicalPath, vDeleted, "utf8");
    const sDeleted = await startAnnotateServer({
      markdown: "",
      filePath: canonicalPath,
      htmlContent: MINIMAL_UI_HTML,
      rawHtml: vDeleted,
      renderHtml: true,
      project,
      gate: true,
    });
    servers.push(sDeleted);
    const deletedPlan = (await (await fetch(`${sDeleted.url}/api/plan`)).json()) as { rawHtml: string };
    const deletedDraft = (await (await fetch(`${sDeleted.url}/api/draft`)).json()) as {
      annotations: Annotation[];
    };
    expect(deletedPlan.rawHtml).not.toContain('id="card-a"');
    expect(deletedPlan.rawHtml).not.toContain("Ancla original A");
    expect(deletedDraft.annotations.map((a) => a.id)).toEqual(["ann-a-keep"]);
    const deletedBridge = await probeRealBridgeRestoration(deletedPlan.rawHtml, deletedDraft.annotations);
    expect(deletedBridge.bridgeUnanchoredIds).toEqual(["ann-a-keep"]);
    expect(deletedBridge.mergedUnanchoredIds).toEqual(["ann-a-keep"]);
    expect(deletedBridge.scrolledTargets).toEqual([]);

    // 3) Interrupt AFTER persisting (/api/feedback) -> draft clears, durable feedback survives in archive & submissions.
    const feedbackText = "Feedback persistido antes de corte del consumidor";
    expect(
      (
        await fetch(`${sDeleted.url}/api/feedback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            feedback: feedbackText,
            annotations: [annA],
            draftGeneration: 3,
          }),
        })
      ).status,
    ).toBe(200);
    sDeleted.stop();
    servers.pop();

    const slug = deriveAnnotateHistorySlug(resolve(canonicalPath));
    const submissionsDir = join(getPlannotatorDataDir(), "history", project, slug, "submissions");
    const submissionFiles = readdirSync(submissionsDir).filter((f) => f.endsWith(".md"));
    expect(submissionFiles.length).toBe(1);
    expect(readFileSync(join(submissionsDir, submissionFiles[0]!), "utf8")).toContain(feedbackText);

    const archiveIndex = join(getPlannotatorDataDir(), "feedback", project, "index.jsonl");
    expect(existsSync(archiveIndex)).toBe(true);
    expect(readFileSync(archiveIndex, "utf8")).toContain(feedbackText);

    // Reopen after /api/feedback -> draft is gone (204).
    const sAfterPersist = await startAnnotateServer({
      markdown: "",
      filePath: canonicalPath,
      htmlContent: MINIMAL_UI_HTML,
      rawHtml: vDeleted,
      renderHtml: true,
      project,
      gate: true,
    });
    servers.push(sAfterPersist);
    expect((await fetch(`${sAfterPersist.url}/api/draft`)).status).toBe(204);
  });

  test("concurrent tabs: first wins waitForDecision, second gets 409, draft stays 204 on reopen", async () => {
    const htmlPath = join(workspaceDir, "concurrent.html");
    const html = buildSampleHtml({ heroText: "Elemento X", footerText: "Pie Y" });
    writeFileSync(htmlPath, html, "utf8");
    const canonicalPath = realpathSync(htmlPath);
    const project = `r3-concurrent-${Date.now()}`;

    const server = await startAnnotateServer({
      markdown: "",
      filePath: canonicalPath,
      htmlContent: MINIMAL_UI_HTML,
      rawHtml: html,
      renderHtml: true,
      project,
      gate: true,
    });
    servers.push(server);

    const plan = (await (await fetch(`${server.url}/api/plan`)).json()) as { serverSession: string };
    const ann = makeAnnotation("ann-c1", "Primera pestaña", "Elemento X");

    expect(
      (
        await fetch(`${server.url}/api/draft`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ annotations: [ann], globalAttachments: [], draftGeneration: 1, ts: Date.now() }),
        })
      ).status,
    ).toBe(200);

    // Wrong serverSession nonce is rejected with 409 without settling the open session:
    const wrongSessionRes = await fetch(`${server.url}/api/feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        feedback: "Sesion obsoleta",
        annotations: [ann],
        serverSession: "foreign-session-nonce",
      }),
    });
    expect(wrongSessionRes.status).toBe(409);

    // Concurrent race: two logical tabs submit simultaneously; first wins (200), second loses (409).
    const [r1, r2] = await Promise.all([
      fetch(`${server.url}/api/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          feedback: "Gana pestaña 1",
          annotations: [ann],
          serverSession: plan.serverSession,
          draftGeneration: 2,
        }),
      }),
      fetch(`${server.url}/api/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          feedback: "Gana pestaña 2",
          annotations: [ann],
          serverSession: plan.serverSession,
          draftGeneration: 2,
        }),
      }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const winnerFeedback = r1.status === 200 ? "Gana pestaña 1" : "Gana pestaña 2";
    const resolved = await server.waitForDecision();
    expect(resolved.feedback).toBe(winnerFeedback);
    expect(resolved.exit).toBeUndefined();
    expect(resolved.approved).toBeUndefined();

    // Subsequent approve or exit also receive 409 already_decided:
    const lateApprove = await fetch(`${server.url}/api/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serverSession: plan.serverSession }),
    });
    expect(lateApprove.status).toBe(409);
    expect(((await lateApprove.json()) as { code?: string }).code).toBe("already_decided");

    const lateExit = await fetch(`${server.url}/api/exit?serverSession=${encodeURIComponent(plan.serverSession)}`, {
      method: "POST",
    });
    expect(lateExit.status).toBe(409);

    // Second tab trying to save a draft at a higher generation cannot resurrect the decided draft:
    const resurrect = await fetch(`${server.url}/api/draft`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ annotations: [ann], globalAttachments: [], draftGeneration: 99, ts: Date.now() }),
    });
    expect(resurrect.status).toBe(409);
    expect(((await resurrect.json()) as { decided?: boolean }).decided).toBe(true);

    server.stop();
    servers.pop();

    // Reopening the same canonical path after the 409 attempt still yields 204 (no draft resurrection):
    const reopened = await startAnnotateServer({
      markdown: "",
      filePath: canonicalPath,
      htmlContent: MINIMAL_UI_HTML,
      rawHtml: html,
      renderHtml: true,
      project,
      gate: true,
    });
    servers.push(reopened);
    expect((await fetch(`${reopened.url}/api/draft`)).status).toBe(204);
  });

  test("real CLI/server negative controls: /api/exit dismissed, empty feedback, reused receipt, and killed CLI after HTTP 200 ack", async () => {
    const htmlPath = join(workspaceDir, "negatives.html");
    const html = buildSampleHtml({ heroText: "Elemento N", footerText: "Pie N" });
    writeFileSync(htmlPath, html, "utf8");
    const canonicalPath = realpathSync(htmlPath);
    const ledger = new AnnotateContinuityLedger(join(dataDir, "continuity", "negatives-ledger.jsonl"));

    // 1) Real CLI: POST /api/exit under --gate --json --require-approval --result-file -> dismissed, exit 1, draft cleared.
    const dismissedReceipt = join(root, "dismissed.json");
    const cliDismiss = await spawnCliAnnotate([
      canonicalPath,
      "--gate",
      "--json",
      "--require-approval",
      "--result-file",
      dismissedReceipt,
    ]);
    const dismissPlan = (await (await fetch(`${cliDismiss.url}/api/plan`)).json()) as { serverSession: string };
    await fetch(`${cliDismiss.url}/api/draft`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        annotations: [makeAnnotation("d1", "borrador descartado", "Elemento N")],
        globalAttachments: [],
        draftGeneration: 1,
        ts: Date.now(),
      }),
    });
    expect(
      (
        await fetch(
          `${cliDismiss.url}/api/exit?serverSession=${encodeURIComponent(dismissPlan.serverSession)}&generation=2`,
          { method: "POST" },
        )
      ).status,
    ).toBe(200);
    const dismissExit = await cliDismiss.waitExit();
    expect(dismissExit.exitCode).toBe(1);
    expect(JSON.parse(dismissExit.stdout.trim())).toEqual({ decision: "dismissed" });
    expect(readFileSync(dismissedReceipt, "utf8")).toBe(dismissExit.stdout);
    expect(
      ledger.canCloseRound({ resultFilePath: dismissedReceipt, receiptRound: 1, expectedRound: 1 }),
    ).toBe(false);

    // Reopen after /api/exit -> draft was cleared (204).
    const afterDismiss = await startAnnotateServer({
      markdown: "",
      filePath: canonicalPath,
      htmlContent: MINIMAL_UI_HTML,
      rawHtml: html,
      renderHtml: true,
      project: "r3-negatives",
      gate: true,
    });
    servers.push(afterDismiss);
    expect((await fetch(`${afterDismiss.url}/api/draft`)).status).toBe(204);
    afterDismiss.stop();
    servers.pop();

    // 2) Real CLI: POST /api/feedback with empty feedback ("", nothingToSend: true) -> exit 1, cannot close round.
    const emptyReceipt = join(root, "empty-feedback.json");
    const cliEmpty = await spawnCliAnnotate([
      canonicalPath,
      "--gate",
      "--json",
      "--require-approval",
      "--result-file",
      emptyReceipt,
    ]);
    const emptyPlan = (await (await fetch(`${cliEmpty.url}/api/plan`)).json()) as { serverSession: string };
    expect(
      (
        await fetch(`${cliEmpty.url}/api/feedback`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            feedback: "",
            annotations: [],
            nothingToSend: true,
            serverSession: emptyPlan.serverSession,
          }),
        })
      ).status,
    ).toBe(200);
    const emptyExit = await cliEmpty.waitExit();
    expect(emptyExit.exitCode).toBe(1);
    expect(JSON.parse(emptyExit.stdout.trim())).toEqual({ decision: "annotated", feedback: "" });
    expect(readFileSync(emptyReceipt, "utf8")).toBe(emptyExit.stdout);
    expect(
      ledger.canCloseRound({ resultFilePath: emptyReceipt, receiptRound: 1, expectedRound: 1 }),
    ).toBe(false);

    // 3) Real CLI: Reusing an existing previous receipt path (`--result-file dismissedReceipt`) -> exit 2, empty stdout, file intact.
    const previousBytes = readFileSync(dismissedReceipt, "utf8");
    const reuseResult = spawnCliExpectImmediateFailure([
      canonicalPath,
      "--gate",
      "--json",
      "--require-approval",
      "--result-file",
      dismissedReceipt,
    ]);
    expect(reuseResult.exitCode).toBe(2);
    expect(reuseResult.stdout.toString()).toBe("");
    expect(reuseResult.stderr.toString()).toContain("Result file already exists");
    expect(readFileSync(dismissedReceipt, "utf8")).toBe(previousBytes);
    expect(
      ledger.canCloseRound({ resultFilePath: dismissedReceipt, receiptRound: 1, expectedRound: 2 }),
    ).toBe(false);

    // Also verify a VALID receipt (annotated with feedback, or approved) from round 1 cannot close round 2:
    const validRound1Annotated = join(root, "valid-r1-annotated.json");
    const validRound1Approved = join(root, "valid-r1-approved.json");
    writeFileSync(validRound1Annotated, '{"decision":"annotated","feedback":"Cambio valido ronda 1"}\n', "utf8");
    writeFileSync(validRound1Approved, '{"decision":"approved"}\n', "utf8");
    expect(
      ledger.canCloseRound({ resultFilePath: validRound1Annotated, receiptRound: 1, expectedRound: 2 }),
    ).toBe(false);
    expect(
      ledger.canCloseRound({ resultFilePath: validRound1Approved, receiptRound: 1, expectedRound: 2 }),
    ).toBe(false);
    expect(
      ledger.canCloseRound({ resultFilePath: validRound1Annotated, receiptRound: 1, expectedRound: 1 }),
    ).toBe(true);

    // 4) Real CLI: HTTP 200 ack of /api/feedback when CLI dies before publishing result file -> no receipt on disk, round stays open.
    const abortedReceipt = join(root, "aborted-receipt.json");
    const cliAbort = await spawnCliAnnotate([
      canonicalPath,
      "--gate",
      "--json",
      "--require-approval",
      "--result-file",
      abortedReceipt,
    ]);
    const abortPlan = (await (await fetch(`${cliAbort.url}/api/plan`)).json()) as { serverSession: string };
    const httpAck = await fetch(`${cliAbort.url}/api/feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        feedback: "Acuse HTTP sin recibo publicado",
        annotations: [makeAnnotation("ab1", "nota", "Elemento N")],
        serverSession: abortPlan.serverSession,
      }),
    });
    expect(httpAck.status).toBe(200);
    // Kill CLI immediately during settleAfterDecision (1500ms) before it can write stdout/resultFile.
    cliAbort.kill();
    await cliAbort.waitExit();
    expect(existsSync(abortedReceipt)).toBe(false);
    expect(
      ledger.canCloseRound({
        resultFilePath: abortedReceipt,
        receiptRound: 2,
        expectedRound: 2,
      }),
    ).toBe(false);
    expect(
      ledger.canCloseRound({
        decision: null,
        receiptRound: 2,
        expectedRound: 2,
        httpAckOnly: true,
      }),
    ).toBe(false);
  }, 40_000);

  test("ledger regressions: truncated JSONL recovery, monotonic aplicada across shared instances, literal $ replacement, empty targetOriginal, and malformed receipts", () => {
    const htmlPath = join(workspaceDir, "ledger-regressions.html");
    const initial = buildSampleHtml({ heroText: "Texto base $", footerText: "Pie $" });
    writeFileSync(htmlPath, initial, "utf8");
    const canonicalPath = realpathSync(htmlPath);
    const ledgerPath = join(dataDir, "continuity", "regression-ledger.jsonl");
    mkdirSync(join(dataDir, "continuity"), { recursive: true });

    // 1) Truncated line without trailing '\n' does not corrupt the next appended event:
    writeFileSync(ledgerPath, '{"ts":1,"type":"recibida","canonicalPath":', "utf8");

    const ledgerA = new AnnotateContinuityLedger(ledgerPath);
    const ledgerB = new AnnotateContinuityLedger(ledgerPath);

    // 2) Literal replacement with $&, $$, $', $` is never interpreted as RegExp replacement patterns:
    const dollarReplacement = "Precio $& $$ $' $` literal";
    const applied = ledgerA.applyIdempotent({
      filePath: canonicalPath,
      round: 1,
      suggestionId: "dollar-1",
      baseHash: sha256Hex(initial),
      feedback: "Mantener simbolos $ literales",
      targetOriginal: "Texto base $",
      replacement: dollarReplacement,
    });
    expect(applied.outcome).toBe("applied");
    expect(readFileSync(canonicalPath, "utf8")).toContain(dollarReplacement);

    // Second instance sharing the same ledgerPath sees `aplicada` and returns noop_already_applied:
    const replayB = ledgerB.applyIdempotent({
      filePath: canonicalPath,
      round: 1,
      suggestionId: "dollar-1",
      baseHash: sha256Hex(initial),
      feedback: "Mantener simbolos $ literales",
      targetOriginal: "Texto base $",
      replacement: "NO DEBE APLICAR",
    });
    expect(replayB.outcome).toBe("noop_already_applied");

    // 3) Monotonic `aplicada`: even if a stale/out-of-order `recibida` or `conflict_pending_reconcile` line is present, reload keeps `aplicada`:
    writeFileSync(
      ledgerPath,
      `${readFileSync(ledgerPath, "utf8")}${JSON.stringify({
        ts: Date.now(),
        type: "recibida",
        canonicalPath,
        round: 1,
        suggestionId: "dollar-1",
        baseHash: "stale",
        feedback: "stale",
        targetOriginal: "x",
        replacement: "y",
      })}\n${JSON.stringify({
        ts: Date.now(),
        type: "conflict_pending_reconcile",
        canonicalPath,
        round: 1,
        suggestionId: "dollar-1",
        observedHash: "stale-conflict",
      })}\n`,
      "utf8",
    );
    const ledgerAfterStaleEvents = new AnnotateContinuityLedger(ledgerPath);
    expect(ledgerAfterStaleEvents.get(canonicalPath, 1, "dollar-1")?.status).toBe("aplicada");

    // 4) Empty `targetOriginal: ""` must never edit the file, and repeated conflicts with same observedHash are deduplicated:
    const currentHash = sha256Hex(readFileSync(canonicalPath, "utf8"));
    const emptyTarget1 = ledgerA.applyIdempotent({
      filePath: canonicalPath,
      round: 2,
      suggestionId: "empty-target",
      baseHash: currentHash,
      feedback: "No editar con target vacio",
      targetOriginal: "",
      replacement: "INYECTADO",
    });
    expect(emptyTarget1.outcome).toBe("conflict");
    expect(readFileSync(canonicalPath, "utf8")).not.toContain("INYECTADO");
    const linesAfterFirstConflict = readFileSync(ledgerPath, "utf8").trim().split("\n").length;

    const emptyTarget2 = ledgerA.applyIdempotent({
      filePath: canonicalPath,
      round: 2,
      suggestionId: "empty-target",
      baseHash: currentHash,
      feedback: "No editar con target vacio",
      targetOriginal: "",
      replacement: "INYECTADO",
    });
    expect(emptyTarget2.outcome).toBe("conflict");
    expect(readFileSync(ledgerPath, "utf8").trim().split("\n").length).toBe(linesAfterFirstConflict);

    // 5) Malformed JSON, non-object JSON, and non-string feedback in canCloseRound fail closed without throwing:
    const badJson = join(root, "bad.json");
    const nonObjectJson = join(root, "array.json");
    const nonStringFeedbackJson = join(root, "non-string-feedback.json");
    writeFileSync(badJson, "{not-json", "utf8");
    writeFileSync(nonObjectJson, '["annotated"]', "utf8");
    writeFileSync(nonStringFeedbackJson, '{"decision":"annotated","feedback":123}', "utf8");

    expect(ledgerA.canCloseRound({ resultFilePath: badJson, receiptRound: 1, expectedRound: 1 })).toBe(false);
    expect(ledgerA.canCloseRound({ resultFilePath: nonObjectJson, receiptRound: 1, expectedRound: 1 })).toBe(false);
    expect(ledgerA.canCloseRound({ resultFilePath: nonStringFeedbackJson, receiptRound: 1, expectedRound: 1 })).toBe(false);
    expect(
      ledgerA.canCloseRound({
        decision: { decision: "annotated", feedback: 123 as unknown as string },
        receiptRound: 1,
        expectedRound: 1,
      }),
    ).toBe(false);
  });
});
