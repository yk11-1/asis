/**
 * R4 Client Session & Account Handoff Matrix (Codex, Claude + T3 Code, Antigravity + Inbox MCP)
 *
 * Proves in isolated sandboxes (no real ~/.plannotator, ~/.codex, ~/.claude, ~/.gemini, or Inbox;
 * simulated profiles/credentials in scratch directories rather than a second live external account):
 * 1. Codex: Stop hook on plan turn (approve/deny), subsequent non-plan turn (clean exit 0, no block),
 *    `ASIS_DEBUG=1` skip diagnostics, explicit HTML `annotate --gate --json --result-file`,
 *    conscious receipt recovery from a new session and from another simulated profile/account sharing
 *    the workspace, and real Stop/dataDir witness-thread isolation.
 * 2. Claude (+ T3 Code): PermissionRequest (ExitPlanMode allow + deny), `prepareT3Hook` + `T3Delivery`
 *    + `T3Reviews` delivery to the exact origin thread, mod/hook deduplication (`claudeModServesThread`),
 *    `asis` vs `plannotator` command scoping & `ASIS_*` env isolation, CLI `--result-file` gate,
 *    grant/account rotation, and witness-thread isolation.
 * 3. Antigravity (+ Inbox MCP): sandboxed Inbox conversation (`send_message`, `read_thread`, human reply,
 *    Antigravity wake delivery), witness-thread isolation, and exact boundary between Inbox transport
 *    (same-dataDir sessions) vs on-disk workspace receipt recovery across simulated isolated profiles.
 */
import "../../tests/setup/sandbox-data-dir";
import { afterEach, beforeAll, afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { InboxAuthor, InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { InboxStore } from "@plannotator/shared/inbox/store";
import { T3Credentials } from "@plannotator/t3-code/auth";
import { T3Delivery, T3DeliveryRefused } from "@plannotator/t3-code/delivery";
import { prepareT3Hook } from "@plannotator/t3-code/hook";
import { T3Thread, type T3Rpc } from "@plannotator/t3-code/t3-client";
import { claudeToolItemId } from "../t3-code/hook-routing";
import { T3Reviews } from "../t3-code/reviews";
import { T3SessionBridge } from "../t3-code/session-bridge";
import { fillInboxToolArguments } from "../../apps/hook/server/inbox-mcp-shim";
import { createFakeAgy, type FakeAgy } from "../../tests/helpers/fake-agy";
import {
  createInboxWorld,
  destroyInboxWorld,
  personSends,
  startInbox,
  thread as fetchInboxThread,
  waitFor,
  type InboxWorld,
} from "../../tests/helpers/inbox-world";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import { removeStubbedHtml, stubHookDistHtml } from "../../tests/helpers/hook-dist-stub";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createInboxAntigravityWake, type InboxAntigravityWake } from "./inbox-antigravity-wake";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const CLI_ENTRY = join(REPO_ROOT, "apps", "hook", "server", "index.ts");

const roots: string[] = [];
const worlds: InboxWorld[] = [];
const clients: Client[] = [];
const wakes: InboxAntigravityWake[] = [];
const fakes: FakeAgy[] = [];
const servers: Array<{ stop: (closeActive?: boolean) => void }> = [];
let stubs: string[] = [];

beforeAll(() => {
  stubs = stubHookDistHtml();
});

afterAll(() => {
  removeStubbedHtml(stubs);
});

afterEach(async () => {
  for (const wake of wakes.splice(0)) wake.stop();
  for (const client of clients.splice(0)) await client.close().catch(() => {});
  for (const server of servers.splice(0)) {
    try {
      server.stop(true);
    } catch {
      // Already stopped.
    }
  }
  for (const world of worlds.splice(0)) await destroyInboxWorld(world);
  for (const fake of fakes.splice(0)) fake.remove();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeScratch(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(dir);
  return dir;
}

function sandboxCliEnv(root: string, overrides: Record<string, string | undefined> = {}): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: join(root, "home"),
    TMPDIR: join(root, "tmp"),
    PLANNOTATOR_DATA_DIR: join(root, "data"),
    PLANNOTATOR_TEST_SANDBOX: root,
    PLANNOTATOR_REMOTE: "0",
    PLANNOTATOR_PORT: "0",
    PLANNOTATOR_BROWSER: NO_BROWSER,
    BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_SKIP_BROWSER_OPEN: "1",
    PLANNOTATOR_INBOX_CONNECT: "0",
    PLANNOTATOR_AI: "disabled",
    PLANNOTATOR_SHARE: "disabled",
    PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
    NO_ANON_PING: "1",
  };
  mkdirSync(env.HOME, { recursive: true });
  mkdirSync(env.TMPDIR, { recursive: true });
  mkdirSync(env.PLANNOTATOR_DATA_DIR, { recursive: true });
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

async function waitForReadyUrl(readyFile: string, timeoutMs = 15_000): Promise<string> {
  return waitFor(
    `ready file ${readyFile}`,
    () => {
      if (!existsSync(readyFile)) return null;
      const lines = readFileSync(readyFile, "utf8").trim().split("\n").filter(Boolean);
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line) as { url?: string };
          if (parsed.url) return parsed.url;
        } catch {
          // Wait for complete line.
        }
      }
      return null;
    },
    timeoutMs,
  );
}

async function runCliWithAction(options: {
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdinText?: string;
  readyFile: string;
  onReady: (url: string) => Promise<void>;
}): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn([process.execPath, "run", CLI_ENTRY, ...options.args], {
    cwd: options.cwd,
    env: options.env,
    stdin: options.stdinText === undefined ? "ignore" : new TextEncoder().encode(options.stdinText),
    stdout: "pipe",
    stderr: "pipe",
  });
  const url = await waitForReadyUrl(options.readyFile);
  await options.onReady(url);
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

function codexRolloutPath(codexHome: string, threadId: string): string {
  const dayDir = join(codexHome, "sessions", "2026", "11", "24");
  mkdirSync(dayDir, { recursive: true });
  return join(dayDir, `rollout-2026-11-24T12-00-00-${threadId}.jsonl`);
}

function rolloutLine(type: string, payload: Record<string, unknown>): string {
  return JSON.stringify({ timestamp: "2026-11-24T12:00:00.000Z", type, payload });
}

describe("R4 · Codex Stop, explicit HTML receipt handoff, and witness isolation", () => {
  test("Stop handles plan turns (approve + deny) and exits cleanly on subsequent non-plan turns", async () => {
    const root = makeScratch("plannotator-r4-codex-stop-");
    const workspace = join(root, "workspace");
    const codexHome = join(root, "codex-home-a");
    mkdirSync(workspace, { recursive: true });
    Bun.spawnSync(["git", "init", "-q"], { cwd: workspace });

    const threadId = "019a0000-1111-7000-8000-000000000001";
    const witnessThreadId = "019a0000-1111-7000-8000-000000000099";
    const rollout = codexRolloutPath(codexHome, threadId);
    const witnessRollout = codexRolloutPath(codexHome, witnessThreadId);

    writeFileSync(
      rollout,
      [
        rolloutLine("session_meta", { id: threadId, cwd: workspace, source: "cli", model_provider: "openai" }),
        rolloutLine("event_msg", { type: "task_started", turn_id: "turn-plan-1" }),
        rolloutLine("turn_context", { cwd: workspace, turn_id: "turn-plan-1" }),
        rolloutLine("event_msg", {
          type: "item_completed",
          turn_id: "turn-plan-1",
          item: { type: "Plan", id: "plan-1", text: "# Codex R4 Plan\n\n1. Verify Stop hook\n2. Keep witness isolated\n" },
        }),
      ].join("\n") + "\n",
    );
    writeFileSync(
      witnessRollout,
      [
        rolloutLine("session_meta", { id: witnessThreadId, cwd: workspace, source: "cli", model_provider: "openai" }),
        rolloutLine("event_msg", { type: "task_started", turn_id: "turn-witness-1" }),
        rolloutLine("response_item", {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Witness idle response." }],
        }),
        rolloutLine("event_msg", { type: "task_complete", turn_id: "turn-witness-1" }),
      ].join("\n") + "\n",
    );

    const witnessBefore = readFileSync(witnessRollout, "utf8");

    // 1a. Turn with plan -> deny -> returns Codex block JSON targeting that turn's stdout.
    const denyReady = join(root, "ready-deny.jsonl");
    const denyEnv = sandboxCliEnv(root, {
      CODEX_HOME: codexHome,
      CODEX_THREAD_ID: threadId,
      PLANNOTATOR_READY_FILE: denyReady,
    });
    const denyResult = await runCliWithAction({
      args: [],
      cwd: workspace,
      env: denyEnv,
      readyFile: denyReady,
      stdinText: JSON.stringify({
        hook_event_name: "Stop",
        session_id: threadId,
        transcript_path: rollout,
        turn_id: "turn-plan-1",
        stop_hook_active: false,
        cwd: workspace,
      }),
      onReady: async (url) => {
        const res = await fetch(`${url}/api/deny`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ feedback: "CODEX-STOP-DENY: add rollback step" }),
        });
        expect(res.status).toBe(200);
      },
    });
    expect(denyResult.code).toBe(0);
    const denyJson = JSON.parse(denyResult.stdout.trim()) as { decision?: string; reason?: string };
    expect(denyJson.decision).toBe("block");
    expect(denyJson.reason).toContain("CODEX-STOP-DENY: add rollback step");

    // 1b. Turn with plan -> approve -> returns `{}`.
    const approveReady = join(root, "ready-approve.jsonl");
    const approveResult = await runCliWithAction({
      args: [],
      cwd: workspace,
      env: sandboxCliEnv(root, {
        CODEX_HOME: codexHome,
        CODEX_THREAD_ID: threadId,
        PLANNOTATOR_READY_FILE: approveReady,
      }),
      readyFile: approveReady,
      stdinText: JSON.stringify({
        hook_event_name: "Stop",
        session_id: threadId,
        transcript_path: rollout,
        turn_id: "turn-plan-1",
        stop_hook_active: false,
        cwd: workspace,
      }),
      onReady: async (url) => {
        const res = await fetch(`${url}/api/approve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        });
        expect(res.status).toBe(200);
      },
    });
    expect(approveResult.code).toBe(0);
    expect(JSON.parse(approveResult.stdout.trim())).toEqual({});

    // 2. Subsequent turn WITHOUT plan -> exits cleanly (code 0, empty stdout, no server started).
    writeFileSync(
      rollout,
      readFileSync(rollout, "utf8") +
        [
          rolloutLine("event_msg", { type: "task_started", turn_id: "turn-plain-2" }),
          rolloutLine("turn_context", { cwd: workspace, turn_id: "turn-plain-2" }),
          rolloutLine("response_item", {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "Done implementing the fix; no plan emitted." }],
          }),
          rolloutLine("event_msg", { type: "task_complete", turn_id: "turn-plain-2" }),
        ].join("\n") +
        "\n",
    );

    const noPlanReady = join(root, "ready-no-plan.jsonl");
    const noPlanProc = Bun.spawnSync([process.execPath, "run", CLI_ENTRY], {
      cwd: workspace,
      env: sandboxCliEnv(root, {
        CODEX_HOME: codexHome,
        CODEX_THREAD_ID: threadId,
        PLANNOTATOR_READY_FILE: noPlanReady,
      }),
      stdin: new TextEncoder().encode(
        JSON.stringify({
          hook_event_name: "Stop",
          session_id: threadId,
          transcript_path: rollout,
          turn_id: "turn-plain-2",
          stop_hook_active: false,
          cwd: workspace,
        }),
      ),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(noPlanProc.exitCode).toBe(0);
    expect(noPlanProc.stdout.toString()).toBe("");
    expect(existsSync(noPlanReady)).toBe(false);
    expect(readFileSync(witnessRollout, "utf8")).toBe(witnessBefore);

    // 3. ASIS_DEBUG=1 surfaces Codex Stop skip diagnostics on blank turn_id without starting a server.
    const debugProc = Bun.spawnSync([process.execPath, "run", CLI_ENTRY], {
      cwd: workspace,
      env: sandboxCliEnv(root, {
        CODEX_HOME: codexHome,
        CODEX_THREAD_ID: threadId,
        ASIS_DEBUG: "1",
        PLANNOTATOR_READY_FILE: noPlanReady,
      }),
      stdin: new TextEncoder().encode(
        JSON.stringify({
          hook_event_name: "Stop",
          session_id: threadId,
          transcript_path: rollout,
          turn_id: "   ",
          stop_hook_active: false,
          cwd: workspace,
        }),
      ),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(debugProc.exitCode).toBe(0);
    expect(debugProc.stdout.toString()).toBe("");
    expect(debugProc.stderr.toString()).toContain("[DEBUG] Codex Stop plan review skipped: unusable Stop payload turn_id");
    expect(existsSync(noPlanReady)).toBe(false);
  }, 30_000);

  test("explicit HTML CLI gate writes atomic receipt recoverable by a new session and another simulated profile/account without leaking to a witness", async () => {
    const root = makeScratch("plannotator-r4-codex-handoff-");
    const workspace = join(root, "shared-workspace");
    const harnessDir = join(workspace, ".harness");
    mkdirSync(harnessDir, { recursive: true });
    Bun.spawnSync(["git", "init", "-q"], { cwd: workspace });
    const htmlPath = join(workspace, "mock.html");
    writeFileSync(htmlPath, "<!doctype html><html><body><h1>Header</h1><p>Body text</p></body></html>");

    const account1Root = join(root, "account-1");
    const account2Root = join(root, "account-2");
    const codexHome1 = join(account1Root, "codex");
    const codexHome2 = join(account2Root, "codex");
    const codexData1 = join(account1Root, "data");
    const codexData2 = join(account2Root, "data");
    mkdirSync(codexHome1, { recursive: true });
    mkdirSync(codexHome2, { recursive: true });
    mkdirSync(codexData1, { recursive: true });
    mkdirSync(codexData2, { recursive: true });

    const receiptPath = join(harnessDir, "receipt-r4-codex.json");
    const readyFile = join(account1Root, "ready.jsonl");
    const session1 = "019a0000-2222-7000-8000-000000000001";
    const sessionNewSameAcct = "019a0000-2222-7000-8000-000000000002";
    const sessionOtherAcct = "019a0000-3333-7000-8000-000000000003";
    const witnessSession = "019a0000-9999-7000-8000-000000000099";

    const witnessRollout = codexRolloutPath(codexHome1, witnessSession);
    writeFileSync(
      witnessRollout,
      [
        rolloutLine("session_meta", { id: witnessSession, cwd: workspace, source: "cli", model_provider: "openai" }),
        rolloutLine("event_msg", { type: "task_started", turn_id: "turn-witness-1" }),
        rolloutLine("response_item", {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Witness session idle turn." }],
        }),
        rolloutLine("event_msg", { type: "task_complete", turn_id: "turn-witness-1" }),
      ].join("\n") + "\n",
    );
    const witnessBefore = readFileSync(witnessRollout, "utf8");

    const run = await runCliWithAction({
      args: ["annotate", htmlPath, "--gate", "--json", "--result-file", receiptPath],
      cwd: workspace,
      env: sandboxCliEnv(account1Root, {
        PLANNOTATOR_DATA_DIR: codexData1,
        CODEX_HOME: codexHome1,
        CODEX_THREAD_ID: session1,
        PLANNOTATOR_READY_FILE: readyFile,
        PLANNOTATOR_CWD: workspace,
      }),
      readyFile,
      onReady: async (url) => {
        const res = await fetch(`${url}/api/feedback`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ feedback: "CODEX-HTML-R4-A: align header spacing", annotations: [] }),
        });
        expect(res.status).toBe(200);
      },
    });

    expect(run.code).toBe(0);
    const stdoutRecord = JSON.parse(run.stdout.trim()) as { decision: string; feedback: string };
    expect(stdoutRecord.decision).toBe("annotated");
    expect(stdoutRecord.feedback).toContain("CODEX-HTML-R4-A: align header spacing");

    // Receipt exists on shared workspace, private 0600, matching stdout.
    expect(existsSync(receiptPath)).toBe(true);
    expect(statSync(receiptPath).mode & 0o077).toBe(0);
    const onDisk = JSON.parse(readFileSync(receiptPath, "utf8")) as { decision: string; feedback: string };
    expect(onDisk).toEqual(stdoutRecord);

    // Real CLI invocations from:
    // (a) a new Codex session in simulated Profile 1 (CODEX_THREAD_ID=sessionNewSameAcct, CODEX_HOME=codexHome1, PLANNOTATOR_DATA_DIR=codexData1)
    // (b) a second simulated Codex profile/account sharing only the workspace (CODEX_THREAD_ID=sessionOtherAcct, CODEX_HOME=codexHome2, ASIS_DATA_DIR=codexData2)
    // Neither inherits stdout from Session 1; real `sessions --json` / `data-dir` invocations confirm isolated state
    // while both consciously recover the exact decision from `receiptPath` on the shared workspace.
    for (const reader of [
      {
        rootDir: account1Root,
        codexHome: codexHome1,
        dataDir: codexData1,
        thread: sessionNewSameAcct,
        envOverrides: { PLANNOTATOR_DATA_DIR: codexData1, ASIS_DATA_DIR: undefined },
      },
      {
        rootDir: account2Root,
        codexHome: codexHome2,
        dataDir: codexData2,
        thread: sessionOtherAcct,
        envOverrides: { PLANNOTATOR_DATA_DIR: undefined, ASIS_DATA_DIR: codexData2 },
      },
    ]) {
      const dataDirCheck = Bun.spawnSync([process.execPath, "run", CLI_ENTRY, "data-dir"], {
        cwd: workspace,
        env: sandboxCliEnv(reader.rootDir, {
          CODEX_HOME: reader.codexHome,
          CODEX_THREAD_ID: reader.thread,
          ...reader.envOverrides,
        }),
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(dataDirCheck.exitCode).toBe(0);
      expect(dataDirCheck.stdout.toString().trim()).toBe(reader.dataDir);

      const sessionsCheck = Bun.spawnSync([process.execPath, "run", CLI_ENTRY, "sessions", "--json"], {
        cwd: workspace,
        env: sandboxCliEnv(reader.rootDir, {
          CODEX_HOME: reader.codexHome,
          CODEX_THREAD_ID: reader.thread,
          ...reader.envOverrides,
        }),
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(sessionsCheck.exitCode).toBe(0);
      expect(JSON.parse(sessionsCheck.stdout.toString())).toEqual([]);

      const recovered = JSON.parse(readFileSync(receiptPath, "utf8")) as { decision: string; feedback: string };
      expect(recovered.decision).toBe("annotated");
      expect(recovered.feedback).toContain("CODEX-HTML-R4-A: align header spacing");
    }

    // Profile 2's private dataDir has zero feedback/history from Profile 1.
    expect(existsSync(join(codexData2, "feedback"))).toBe(false);
    expect(existsSync(join(codexData2, "history"))).toBe(false);

    // Witness thread invoked via Stop (resolving by CODEX_THREAD_ID without transcript_path) exits 0 cleanly,
    // starts no review server, and leaves both its rollout and the shared receipt untouched.
    const witnessReady = join(account1Root, "witness-ready.jsonl");
    const witnessStop = Bun.spawnSync([process.execPath, "run", CLI_ENTRY], {
      cwd: workspace,
      env: sandboxCliEnv(account1Root, {
        PLANNOTATOR_DATA_DIR: codexData1,
        CODEX_HOME: codexHome1,
        CODEX_THREAD_ID: witnessSession,
        PLANNOTATOR_READY_FILE: witnessReady,
      }),
      stdin: new TextEncoder().encode(
        JSON.stringify({
          hook_event_name: "Stop",
          session_id: witnessSession,
          turn_id: "turn-witness-1",
          stop_hook_active: false,
          cwd: workspace,
        }),
      ),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(witnessStop.exitCode).toBe(0);
    expect(witnessStop.stdout.toString()).toBe("");
    expect(existsSync(witnessReady)).toBe(false);
    expect(readFileSync(witnessRollout, "utf8")).toBe(witnessBefore);
    expect(JSON.parse(readFileSync(receiptPath, "utf8"))).toEqual(stdoutRecord);
  }, 30_000);
});

describe("R4 · Claude (+ T3 Code) ExitPlanMode, T3 hook + delivery, mod dedup, and CLI gate", () => {
  test("Claude PermissionRequest (ExitPlanMode) returns allow/deny decisions cleanly", async () => {
    const root = makeScratch("plannotator-r4-claude-plan-");
    const workspace = join(root, "workspace");
    mkdirSync(workspace, { recursive: true });
    const allowReady = join(root, "ready-allow.jsonl");
    const denyReady = join(root, "ready-deny.jsonl");

    const event = {
      session_id: "11111111-2222-4333-8444-555555556666",
      transcript_path: join(root, "transcript.jsonl"),
      cwd: workspace,
      permission_mode: "plan",
      hook_event_name: "PermissionRequest",
      tool_name: "ExitPlanMode",
      tool_input: { plan: "# Claude R4 Plan\n\n1. Verify PermissionRequest\n" },
    };

    const allowRun = await runCliWithAction({
      args: [],
      cwd: workspace,
      env: sandboxCliEnv(root, { PLANNOTATOR_READY_FILE: allowReady }),
      readyFile: allowReady,
      stdinText: JSON.stringify(event),
      onReady: async (url) => {
        const res = await fetch(`${url}/api/approve`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        });
        expect(res.status).toBe(200);
      },
    });

    expect(allowRun.code).toBe(0);
    const allowOut = JSON.parse(allowRun.stdout.trim()) as {
      hookSpecificOutput: {
        hookEventName: string;
        decision: { behavior: string; updatedInput?: { plan?: string } };
      };
    };
    expect(allowOut.hookSpecificOutput.hookEventName).toBe("PermissionRequest");
    expect(allowOut.hookSpecificOutput.decision.behavior).toBe("allow");
    expect(allowOut.hookSpecificOutput.decision.updatedInput?.plan).toContain("# Claude R4 Plan");

    const denyRun = await runCliWithAction({
      args: [],
      cwd: workspace,
      env: sandboxCliEnv(root, { PLANNOTATOR_READY_FILE: denyReady }),
      readyFile: denyReady,
      stdinText: JSON.stringify(event),
      onReady: async (url) => {
        const res = await fetch(`${url}/api/deny`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ feedback: "CLAUDE-PLAN-DENY: add rollback check" }),
        });
        expect(res.status).toBe(200);
      },
    });

    expect(denyRun.code).toBe(0);
    const denyOut = JSON.parse(denyRun.stdout.trim()) as {
      hookSpecificOutput: {
        hookEventName: string;
        decision: { behavior: string; message?: string };
      };
    };
    expect(denyOut.hookSpecificOutput.hookEventName).toBe("PermissionRequest");
    expect(denyOut.hookSpecificOutput.decision.behavior).toBe("deny");
    expect(denyOut.hookSpecificOutput.decision.message).toContain("CLAUDE-PLAN-DENY: add rollback check");
  }, 30_000);

  test("T3 hook routing, mod deduplication (claudeModServesThread), T3Delivery idempotency/reauth, and witness isolation", async () => {
    const root = makeScratch("plannotator-r4-t3-");
    const workspace = join(root, "workspace");
    const dataDir = join(root, "data");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(dataDir, { recursive: true });

    const originThread = "mcp:launch:1111111111111111111111111111111111111111111111111111111111111111";
    const witnessThread = "mcp:launch:2222222222222222222222222222222222222222222222222222222222222222";
    const toolId = "toolu_R4OriginAnnotate";
    const itemId = claudeToolItemId(toolId);

    const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const threadMessages = new Map<string, Array<{ messageId: string; text: string; clientRequestId: string }>>([
      [originThread, []],
      [witnessThread, []],
    ]);

    const t3Server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        if (request.method === "DELETE") return new Response(null, { status: 200 });
        if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
        const auth = request.headers.get("authorization");
        if (auth !== "Bearer tok-acct-1" && auth !== "Bearer tok-acct-2") {
          return new Response("Unauthorized", { status: 401 });
        }
        const rpc = (await request.json()) as {
          id?: number;
          method: string;
          params?: { name?: string; arguments?: Record<string, unknown> };
        };
        if (rpc.id === undefined) return new Response(null, { status: 202 });
        let result: unknown;
        if (rpc.method === "initialize") {
          result = { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "r4-t3", version: "1" } };
        } else if (rpc.method === "tools/list") {
          result = { tools: ["t3_project_list", "t3_project_read", "t3_thread_list", "t3_thread_read", "t3_thread_send"].map((name) => ({ name, inputSchema: { type: "object" } })) };
        } else {
          const name = rpc.params!.name!;
          const args = rpc.params!.arguments!;
          rpcCalls.push({ name, args });
          let output: Record<string, unknown>;
          if (name === "t3_project_list") {
            output = { projects: [{ id: "proj-1", workspaceRoot: workspace }], nextCursor: null };
          } else if (name === "t3_project_read") {
            output = { workspaceRoot: workspace };
          } else if (name === "t3_thread_list") {
            output = { threads: [{ threadId: witnessThread }, { threadId: originThread }], nextCursor: null };
          } else if (name === "t3_thread_read") {
            const tid = String(args.threadId);
            const owning = tid === originThread && args.view === "activity" && args.itemId === itemId;
            output = {
              thread: { threadId: tid, projectId: "proj-1", worktreePath: null, archived: false, status: "idle", activeRunId: null, latestRunId: null, itemCount: 0, pendingRequestCount: 0 },
              recentRuns: [],
              items: owning
                ? [{ itemId, sourceThreadId: originThread, visibility: "local", status: "running", type: "command_execution", position: 0, messageId: null, runId: "r-1", text: "$ asis annotate brief.html" }]
                : [],
              nextPosition: null,
              hasMore: false,
            };
          } else if (name === "t3_thread_send") {
            const tid = String(args.threadId);
            const list = threadMessages.get(tid)!;
            const reqId = String(args.clientRequestId);
            const existing = list.find((m) => m.clientRequestId === reqId);
            if (existing) {
              output = { threadId: tid, messageId: existing.messageId, runId: "r-send", status: "queued", delivery: "queued" };
            } else {
              const messageId = `msg-${list.length + 1}`;
              list.push({ messageId, text: String(args.message), clientRequestId: reqId });
              output = { threadId: tid, messageId, runId: "r-send", status: "queued", delivery: "queued" };
            }
          } else {
            output = {};
          }
          result = { content: [{ type: "text", text: JSON.stringify(output) }], structuredContent: output };
        }
        return Response.json({ jsonrpc: "2.0", id: rpc.id, result });
      },
    });
    servers.push(t3Server);

    const endpoint = new URL(`http://127.0.0.1:${t3Server.port}/mcp`);
    const creds = new T3Credentials(dataDir, endpoint);
    creds.save({ endpoint: endpoint.href, epoch: "acct-1", tokens: { access_token: "tok-acct-1", token_type: "Bearer" } });

    const baseHookEvent = {
      hook_event_name: "PreToolUse" as const,
      tool_name: "Bash" as const,
      tool_use_id: toolId,
      session_id: "claude-native-1",
      cwd: workspace,
    };

    // 1. When Claude Code mod already serves this thread (PLANNOTATOR_SESSION_TAG=t3:<originThread>),
    //    the T3 hook MUST stand aside with `{}` and make ZERO RPC calls -> zero duplicate reviews.
    const countBeforeModDedup = rpcCalls.length;
    const modActiveResult = await prepareT3Hook(
      { ...baseHookEvent, tool_input: { command: "asis annotate brief.html --gate" } },
      ["asis"],
      dataDir,
      { CLAUDE_CODE_ENTRYPOINT: "t3-code", T3CODE_THREAD_ID: originThread, PLANNOTATOR_SESSION_TAG: `t3:${originThread}` },
    );
    expect(modActiveResult).toEqual({});
    expect(rpcCalls.length).toBe(countBeforeModDedup);

    // 2. When mod is absent (or another session's tag is present), each hook binary routes ONLY its own
    //    command (`asis` routes `asis ...` and ignores `plannotator ...`; `plannotator` routes `plannotator ...`
    //    and ignores `asis ...`), targeting `originThread` and never `witnessThread`.
    for (const [selfBin, ownCmd, otherCmd] of [
      ["/usr/local/bin/asis", "asis annotate brief.html --gate", "plannotator annotate brief.html --gate"],
      ["plannotator", "plannotator annotate brief.html --gate", "asis annotate brief.html --gate"],
    ] as const) {
      const otherIgnored = await prepareT3Hook(
        { ...baseHookEvent, tool_input: { command: otherCmd } },
        [selfBin],
        dataDir,
        { CLAUDE_CODE_ENTRYPOINT: "t3-code", T3CODE_THREAD_ID: originThread },
      );
      expect(otherIgnored).toEqual({});

      const routed = await prepareT3Hook(
        { ...baseHookEvent, tool_input: { command: ownCmd } },
        [selfBin],
        dataDir,
        { CLAUDE_CODE_ENTRYPOINT: "t3-code", T3CODE_THREAD_ID: originThread },
      );
      const updatedCmd = (routed as { hookSpecificOutput?: { updatedInput?: { command?: string } } }).hookSpecificOutput?.updatedInput?.command;
      expect(updatedCmd).toContain("t3-hook");
      expect(updatedCmd).toContain("open");
      const launchPath = updatedCmd!.match(/'([^']+\.json)'/)![1]!;
      const launchPayload = JSON.parse(readFileSync(launchPath, "utf8")) as { thread: string; endpoint: string };
      expect(launchPayload.thread).toBe(originThread);
      expect(launchPayload.thread).not.toBe(witnessThread);
      rmSync(launchPath, { force: true });
    }

    // 3. Scripted CLI gate (`--gate --json --result-file`) is NEVER hijacked by T3 hook (`{}`).
    const strictGateResult = await prepareT3Hook(
      { ...baseHookEvent, tool_input: { command: "asis annotate brief.html --gate --json --result-file .harness/r4.json" } },
      ["asis"],
      dataDir,
      { CLAUDE_CODE_ENTRYPOINT: "t3-code", T3CODE_THREAD_ID: originThread },
    );
    expect(strictGateResult).toEqual({});

    // 4. Delivery to origin thread (idempotent), zero leaks to witness thread, and re-auth/account switch guard.
    const rpc: T3Rpc = {
      async call(name, args) {
        if (name === "t3_thread_send") {
          const tid = String(args.threadId);
          const list = threadMessages.get(tid)!;
          const reqId = String(args.clientRequestId);
          const existing = list.find((m) => m.clientRequestId === reqId);
          if (existing) return { threadId: tid, messageId: existing.messageId, runId: "r-d", status: "queued", delivery: "queued" };
          const messageId = `msg-${list.length + 1}`;
          list.push({ messageId, text: String(args.message), clientRequestId: reqId });
          return { threadId: tid, messageId, runId: "r-d", status: "queued", delivery: "queued" };
        }
        return {};
      },
    };
    const originT3Thread = new T3Thread(rpc, originThread);
    const delivery = new T3Delivery(originT3Thread, creds);
    const firstSend = await delivery.send("R4-CLAUDE-T3-A: fix button contrast", "plannotator-review:pn-111111");
    const duplicateSend = await delivery.send("R4-CLAUDE-T3-A: fix button contrast", "plannotator-review:pn-111111");
    expect(firstSend.messageId).toBe(duplicateSend.messageId);
    expect(threadMessages.get(originThread)).toHaveLength(1);
    expect(threadMessages.get(witnessThread)).toHaveLength(0);

    // Account/grant switch: a fresh decision under new grant `acct-2` succeeds on `originThread` (not `witnessThread`).
    creds.save({ endpoint: endpoint.href, epoch: "acct-2", tokens: { access_token: "tok-acct-2", token_type: "Bearer" } });
    await delivery.send("R4-CLAUDE-T3-B: second round under acct-2", "plannotator-review:pn-222222");
    expect(threadMessages.get(originThread)).toHaveLength(2);
    expect(threadMessages.get(witnessThread)).toHaveLength(0);

    // Uncertain pre-reauth delivery cannot silently replay under `acct-2`: refuses explicitly.
    const uncertainThread = new T3Thread({ async call() { throw new Error("network drop"); } }, originThread);
    creds.save({ endpoint: endpoint.href, epoch: "acct-1", tokens: { access_token: "tok-acct-1", token_type: "Bearer" } });
    await expect(new T3Delivery(uncertainThread, creds).send("Uncertain msg", "req-uncertain")).rejects.toThrow("network drop");
    creds.save({ endpoint: endpoint.href, epoch: "acct-2", tokens: { access_token: "tok-acct-2", token_type: "Bearer" } });
    await expect(new T3Delivery(originT3Thread, creds).send("Uncertain msg", "req-uncertain")).rejects.toThrow(T3DeliveryRefused);
  });

  test("T3Reviews strips inherited ASIS_* overrides so the spawned review uses the thread's dataDir, local mode, and ready/result files", async () => {
    const root = makeScratch("plannotator-r4-t3-asis-env-");
    const workspace = join(root, "workspace");
    const threadDataDir = join(root, "thread-data");
    // Host result side-channel (host-result.ts) accepts result.json only under <dataDir>/{t3-code,claude-code-mod,dsh}/.
    const reviewDir = join(threadDataDir, "t3-code", "reviews");
    const shadowedDataDir = join(root, "wrong-asis-data");
    const shadowedReady = join(root, "wrong-ready.jsonl");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(reviewDir, { recursive: true });
    mkdirSync(shadowedDataDir, { recursive: true });
    writeFileSync(join(workspace, "brief.html"), "<h1>Brief</h1>");

    const sentToT3: Array<{ threadId: string; message: string; clientRequestId: string }> = [];
    const rpc: T3Rpc = {
      async call(name, args) {
        if (name === "t3_thread_read") {
          return {
            thread: { threadId: "thread-1", projectId: "p", status: "idle", activeRunId: null, latestRunId: null, itemCount: 0, worktreePath: null, archived: false, pendingRequestCount: 0 },
            recentRuns: [],
            items: [],
            nextPosition: null,
            hasMore: false,
          };
        }
        if (name === "t3_thread_send") {
          sentToT3.push({
            threadId: String(args.threadId),
            message: String(args.message),
            clientRequestId: String(args.clientRequestId),
          });
          return { threadId: String(args.threadId), messageId: "m-1", runId: "r-1", status: "queued", delivery: "queued" };
        }
        return {};
      },
    };
    const bridge = new T3SessionBridge(new T3Thread(rpc, "thread-1"));
    const creds = new T3Credentials(threadDataDir, new URL("http://127.0.0.1:3773/mcp"));
    creds.save({ endpoint: "http://127.0.0.1:3773/mcp", epoch: "e1", tokens: { access_token: "tok", token_type: "Bearer" } });
    const delivery = new T3Delivery(new T3Thread(rpc, "thread-1"), creds);
    const reviews = new T3Reviews(reviewDir, [process.execPath, "run", CLI_ENTRY], workspace, threadDataDir, bridge, delivery);
    reviews.start();

    const savedEnv = {
      ASIS_DATA_DIR: process.env.ASIS_DATA_DIR,
      ASIS_ORIGIN: process.env.ASIS_ORIGIN,
      ASIS_REMOTE: process.env.ASIS_REMOTE,
      ASIS_READY_FILE: process.env.ASIS_READY_FILE,
      ASIS_BROWSER: process.env.ASIS_BROWSER,
      ASIS_SKIP_BROWSER_OPEN: process.env.ASIS_SKIP_BROWSER_OPEN,
      PLANNOTATOR_BROWSER: process.env.PLANNOTATOR_BROWSER,
      PLANNOTATOR_SKIP_BROWSER_OPEN: process.env.PLANNOTATOR_SKIP_BROWSER_OPEN,
    };
    process.env.ASIS_DATA_DIR = shadowedDataDir;
    process.env.ASIS_ORIGIN = "codex";
    process.env.ASIS_REMOTE = "1";
    process.env.ASIS_READY_FILE = shadowedReady;
    process.env.ASIS_BROWSER = NO_BROWSER;
    process.env.ASIS_SKIP_BROWSER_OPEN = "1";
    process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
    process.env.PLANNOTATOR_SKIP_BROWSER_OPEN = "1";

    try {
      const opened = await reviews.call({ action: "annotate", target: "brief.html", gate: true });
      const id = opened.match(/Session: (pn-[0-9a-f]{6})/)![1]!;
      const url = opened.match(/http:\/\/\S+/)![0]!;

      const readyPath = join(reviewDir, id, "ready.jsonl");
      expect(existsSync(shadowedReady)).toBe(false);
      expect(existsSync(readyPath)).toBe(true);
      const readyLine = JSON.parse(readFileSync(readyPath, "utf8").trim().split("\n")[0]!) as { isRemote?: boolean };
      expect(readyLine.isRemote).toBe(false);

      const planState = (await (await fetch(`${url}/api/plan`)).json()) as { origin?: string };
      expect(planState.origin).toBe("claude-code");

      const approveRes = await fetch(`${url}/api/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(approveRes.status).toBe(200);

      const resultPath = join(reviewDir, id, "result.json");
      await waitFor("result.json and T3 delivery", () => existsSync(resultPath) && sentToT3.length === 1);

      const hostResult = JSON.parse(readFileSync(resultPath, "utf8")) as { decision?: string; surface?: string };
      expect(hostResult.decision).toBe("approved");
      expect(hostResult.surface).toBe("annotate");
      expect(sentToT3).toHaveLength(1);
      expect(sentToT3[0]!.threadId).toBe("thread-1");
      expect(sentToT3[0]!.message).toContain(`(${id}) — Approved.`);
      expect(readdirSync(shadowedDataDir)).toEqual([]);
    } finally {
      reviews.dispose();
      bridge.dispose();
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }, 30_000);

  test("Claude CLI gate (`--gate --json --result-file`) writes atomic receipt recoverable across sessions", async () => {
    const root = makeScratch("plannotator-r4-claude-gate-");
    const workspace = join(root, "workspace");
    const harnessDir = join(workspace, ".harness");
    mkdirSync(harnessDir, { recursive: true });
    writeFileSync(join(workspace, "review.html"), "<!doctype html><html><body><p>Claude gate check</p></body></html>");

    const receipt = join(harnessDir, "receipt-r4-claude.json");
    const readyFile = join(root, "ready.jsonl");
    const run = await runCliWithAction({
      args: ["annotate", join(workspace, "review.html"), "--gate", "--json", "--result-file", receipt],
      cwd: workspace,
      env: sandboxCliEnv(root, {
        ASIS_ORIGIN: "claude-code",
        PLANNOTATOR_READY_FILE: readyFile,
        PLANNOTATOR_CWD: workspace,
      }),
      readyFile,
      onReady: async (url) => {
        const res = await fetch(`${url}/api/feedback`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ feedback: "CLAUDE-HTML-R4: tighten contrast", annotations: [] }),
        });
        expect(res.status).toBe(200);
      },
    });
    expect(run.code).toBe(0);
    const parsed = JSON.parse(readFileSync(receipt, "utf8")) as { decision: string; feedback: string };
    expect(parsed.decision).toBe("annotated");
    expect(parsed.feedback).toContain("CLAUDE-HTML-R4: tighten contrast");
  }, 30_000);
});

describe("R4 · Antigravity (+ Inbox MCP) sandbox conversation, wake, witness isolation, and receipt boundary", () => {
  test("Inbox MCP routes send_message/read_thread/wake to origin conversation only, isolates witness, and shows profile boundary vs workspace receipt", async () => {
    const worldA = createInboxWorld("plannotator-r4-agy-a-", "agy-a", "r4");
    const worldB = createInboxWorld("plannotator-r4-agy-b-", "agy-b", "r4");
    worlds.push(worldA, worldB);

    // Both worlds share the same workspace path, simulating two distinct profiles/accounts on the same repo.
    const sharedWorkspace = worldA.project;
    writeFileSync(join(sharedWorkspace, "page.html"), "<!doctype html><html><body><main>Antigravity R4</main></body></html>");
    mkdirSync(join(sharedWorkspace, ".harness"), { recursive: true });

    const regA = startInbox(worldA);
    const regB = startInbox(worldB);

    const clientA = new Client({ name: "antigravity-origin", version: "1.0.0" });
    await clientA.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${regA.port}/mcp`)));
    clients.push(clientA);

    const clientB = new Client({ name: "antigravity-other-account", version: "1.0.0" });
    await clientB.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${regB.port}/mcp`)));
    clients.push(clientB);

    const AGY_ORIGIN = "11111111-1111-4111-8111-111111111111";
    const AGY_WITNESS = "22222222-2222-4222-8222-222222222222";
    const AGY_NEW_SAME_PROFILE = "33333333-3333-4333-8333-333333333333";

    // Fill arguments through the exact Antigravity stdio-shim normalizer (`_meta["antigravity.google/conversation_id"]`).
    const originSendReq = fillInboxToolArguments(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "send_message",
          arguments: { body: "R4-AGY-ORIGIN: check header" },
          _meta: {
            "antigravity.google/conversation_id": AGY_ORIGIN,
            "antigravity.google/root_conversation_id": AGY_ORIGIN,
          },
        },
      },
      sharedWorkspace,
      "ses_fallback",
      null,
    );
    const witnessSendReq = fillInboxToolArguments(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "send_message",
          arguments: { body: "R4-AGY-WITNESS: unrelated task" },
          _meta: {
            "antigravity.google/conversation_id": AGY_WITNESS,
            "antigravity.google/root_conversation_id": AGY_WITNESS,
          },
        },
      },
      sharedWorkspace,
      "ses_fallback",
      null,
    );

    const originRes = await clientA.callTool({
      name: "send_message",
      arguments: originSendReq.params!.arguments as Record<string, unknown>,
      _meta: originSendReq.params!._meta,
    });
    const originIds = originRes.structuredContent as { message_id: string; thread_id: string };

    const witnessRes = await clientA.callTool({
      name: "send_message",
      arguments: witnessSendReq.params!.arguments as Record<string, unknown>,
      _meta: witnessSendReq.params!._meta,
    });
    const witnessIds = witnessRes.structuredContent as { message_id: string; thread_id: string };
    expect(witnessIds.thread_id).not.toBe(originIds.thread_id);

    // Person replies in Inbox A to Origin's message.
    await personSends(worldA, originIds.message_id, "R4-AGY-HUMAN-REPLY: apply fix to Origin only");

    // Origin reads its thread via MCP `read_thread` -> sees human reply.
    const originRead = await clientA.callTool({
      name: "read_thread",
      arguments: { thread_id: originIds.thread_id, project_path: sharedWorkspace, agent_session: AGY_ORIGIN },
    });
    const originReadText = (originRead.content as Array<{ text: string }>)[0]!.text;
    expect(originReadText).toContain("R4-AGY-HUMAN-REPLY: apply fix to Origin only");
    expect(originReadText).not.toContain("R4-AGY-WITNESS");

    // Witness reads its own thread via MCP `read_thread` -> zero leakage from Origin!
    const witnessRead = await clientA.callTool({
      name: "read_thread",
      arguments: { thread_id: witnessIds.thread_id, project_path: sharedWorkspace, agent_session: AGY_WITNESS },
    });
    const witnessReadText = (witnessRead.content as Array<{ text: string }>)[0]!.text;
    expect(witnessReadText).toContain("R4-AGY-WITNESS: unrelated task");
    expect(witnessReadText).not.toContain("R4-AGY-HUMAN-REPLY");
    expect(witnessReadText).not.toContain("R4-AGY-ORIGIN");

    // New Antigravity session in the SAME Inbox profile (`worldA`) can recover the thread via `read_thread(thread_id)`.
    const sameProfileNewSessionRead = await clientA.callTool({
      name: "read_thread",
      arguments: { thread_id: originIds.thread_id, project_path: sharedWorkspace, agent_session: AGY_NEW_SAME_PROFILE },
    });
    expect((sameProfileNewSessionRead.content as Array<{ text: string }>)[0]!.text).toContain("R4-AGY-HUMAN-REPLY: apply fix to Origin only");

    // Different account / isolated Inbox profile (`worldB`) CANNOT read `worldA`'s thread via Inbox MCP,
    // demonstrating the transport boundary: Inbox covers same-profile transport, whereas cross-account
    // handoff requires an explicit shared-workspace receipt (`--gate --json --result-file`).
    const otherProfileRead = await clientB.callTool({
      name: "read_thread",
      arguments: { thread_id: originIds.thread_id, project_path: sharedWorkspace, agent_session: AGY_NEW_SAME_PROFILE },
    });
    expect(otherProfileRead.isError).toBe(true);

    // Meanwhile, Antigravity wake transport delivers to AGY_ORIGIN and never to AGY_WITNESS.
    const fake = createFakeAgy();
    fakes.push(fake);
    const wakeStore = InboxStore.open(join(fake.root, "data", "inbox"));
    const wakeProject = wakeStore.ensureProject({ name: "r4", root: sharedWorkspace });
    const author: Extract<InboxAuthor, { kind: "agent" }> = { kind: "agent", host: "antigravity", session: AGY_ORIGIN, name: "Antigravity" };
    const asked = wakeStore.sendMessage({ project_id: wakeProject.id, author, body: "R4 wake check", wakes: true }).message;
    const reply = wakeStore.sendReply(asked.id, { words: "R4-AGY-WAKE-ONLY-ORIGIN", idempotency_key: "wake-r4-1" }).reply!;
    fake.server("localhost:57931", { up: true, token: "agy-r4-token-0123456789", product: "app", conversations: [AGY_ORIGIN, AGY_WITNESS] });
    fake.hub("app", 57931, "agy-r4-token-0123456789");
    const env = createAgentEnvironmentFor({ platform: "linux", homeDir: fake.home, env: { PATH: "/usr/bin:/bin", HOME: fake.home } });
    const commandOf = (item: InboxMessage): InboxReplyCommand => ({
      type: "reply",
      id: item.id,
      thread_id: item.thread_id,
      reply_to: item.reply_to ?? null,
      subject: null,
      body: item.body,
      url: "http://127.0.0.1/#thread",
    });
    const wake = createInboxAntigravityWake({ store: wakeStore, environment: env, commandOf, appClients: [], waitCheckMs: 50 });
    wakes.push(wake);
    await wake.sweep();
    expect(fake.sends()).toHaveLength(1);
    expect(fake.sends()[0]!.args.slice(0, 2)).toEqual(["send-message", AGY_ORIGIN]);
    expect(fake.sends()[0]!.args[2]).toContain(`(${reply.id})`);
    expect(fake.transcript("app", AGY_WITNESS)).toBe("");

    // Confirm Inbox A's thread store matches what MCP returned.
    const storedA = await fetchInboxThread(worldA, originIds.thread_id);
    expect(storedA.messages.some((m) => m.body.includes("R4-AGY-HUMAN-REPLY"))).toBe(true);
    const storedWitness = await fetchInboxThread(worldA, witnessIds.thread_id);
    expect(storedWitness.messages.some((m) => m.body.includes("R4-AGY-HUMAN-REPLY"))).toBe(false);

    // Explicit on-disk receipt in shared workspace bridges across isolated accounts (`worldA` -> `worldB`).
    const sharedReceipt = join(sharedWorkspace, ".harness", "receipt-r4-agy.json");
    const readyFile = join(worldA.root, "agy-ready.jsonl");
    const cliRun = await runCliWithAction({
      args: ["annotate", join(sharedWorkspace, "page.html"), "--gate", "--json", "--result-file", sharedReceipt],
      cwd: sharedWorkspace,
      env: sandboxCliEnv(worldA.root, {
        PLANNOTATOR_DATA_DIR: worldA.dataDir,
        PLANNOTATOR_READY_FILE: readyFile,
        PLANNOTATOR_CWD: sharedWorkspace,
      }),
      readyFile,
      onReady: async (url) => {
        const res = await fetch(`${url}/api/feedback`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ feedback: "AGY-RECEIPT-R4: shared workspace recovery", annotations: [] }),
        });
        expect(res.status).toBe(200);
      },
    });
    expect(cliRun.code).toBe(0);
    expect(JSON.parse(readFileSync(sharedReceipt, "utf8"))).toEqual({
      decision: "annotated",
      feedback: "AGY-RECEIPT-R4: shared workspace recovery",
    });
  }, 45_000);
});
