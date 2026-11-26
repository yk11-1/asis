import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { NO_BROWSER } from "./helpers/no-browser";
import { removeStubbedHtml, stubHookDistHtml } from "./helpers/hook-dist-stub";
import { closeServer, occupyConsecutivePorts } from "./helpers/ports";

const REPO_ROOT = resolve(import.meta.dir, "..");
const HOOK_ENTRYPOINT = join(REPO_ROOT, "apps/hook/server/index.ts");
const ASIS_TEST_BIN = process.env.ASIS_TEST_BIN?.trim() || undefined;

let stubbedHtml: string[] = [];

beforeAll(() => {
  if (!ASIS_TEST_BIN) {
    stubbedHtml = stubHookDistHtml();
  }
});

afterAll(() => {
  removeStubbedHtml(stubbedHtml);
});

function buildCommand(browser = NO_BROWSER): string[] {
  if (ASIS_TEST_BIN) {
    return [ASIS_TEST_BIN, "--browser", browser];
  }
  return [process.execPath, "run", HOOK_ENTRYPOINT, "--browser", browser];
}

function buildSandboxEnv(
  scratchDir: string,
  extra: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  const homeDir = join(scratchDir, "home");
  const dataDir = join(scratchDir, "data");
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  const env: Record<string, string | undefined> = {
    ...process.env,
    HOME: homeDir,
    XDG_CONFIG_HOME: join(homeDir, ".config"),
    XDG_DATA_HOME: join(homeDir, ".local", "share"),
    ASIS_DATA_DIR: dataDir,
    PLANNOTATOR_DATA_DIR: dataDir,
    ASIS_REMOTE: "0",
    ASIS_BROWSER: NO_BROWSER,
    PLANNOTATOR_BROWSER: NO_BROWSER,
    PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
    PLANNOTATOR_UPDATE_CHECK: "0",
    PLANNOTATOR_TEST_SANDBOX: "1",
    NO_ANON_PING: "1",
    ...extra,
  };

  if (!extra.ASIS_PORT) {
    delete env.ASIS_PORT;
  }
  if (!extra.PLANNOTATOR_PORT) {
    delete env.PLANNOTATOR_PORT;
  }
  return env;
}

async function allocateFreePort(): Promise<number> {
  const { start, servers } = await occupyConsecutivePorts(1);
  await Promise.all(servers.map((server) => closeServer(server)));
  return start;
}

function writeCodexRolloutJsonl(
  rolloutPath: string,
  options: { sessionId: string; turnId: string; cwd: string; planMarkdown: string },
): void {
  const baseTime = Date.now();
  const lines = [
    {
      timestamp: new Date(baseTime).toISOString(),
      type: "session_meta",
      payload: {
        id: options.sessionId,
        cwd: options.cwd,
      },
    },
    {
      timestamp: new Date(baseTime + 1).toISOString(),
      type: "event_msg",
      payload: {
        type: "task_started",
        turn_id: options.turnId,
      },
    },
    {
      timestamp: new Date(baseTime + 2).toISOString(),
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        content: [
          {
            type: "output_text",
            text: `Here is the implementation plan.\n<proposed_plan>\n${options.planMarkdown}\n</proposed_plan>`,
          },
        ],
      },
    },
  ];
  writeFileSync(rolloutPath, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
}

async function terminateProcess(proc: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined): Promise<void> {
  if (!proc) return;
  if (proc.exitCode === null) {
    proc.kill("SIGKILL");
    await Promise.race([proc.exited, Bun.sleep(2000)]);
  }
}

async function waitForPlanEndpoint(
  port: number,
  proc: Bun.Subprocess<"pipe", "pipe", "pipe">,
  stderrPromise: Promise<string>,
  stdoutPromise: Promise<string>,
  timeoutMs = 10_000,
): Promise<{ plan: string; origin?: string; serverSession?: string }> {
  const deadline = Date.now() + timeoutMs;
  const url = `http://127.0.0.1:${port}/api/plan`;

  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
      throw new Error(
        `Asis process exited early with code ${proc.exitCode} before /api/plan responded.\nstdout: ${stdout}\nstderr: ${stderr}`,
      );
    }

    try {
      const res = await fetch(url);
      if (res.status === 200) {
        return (await res.json()) as { plan: string; origin?: string; serverSession?: string };
      }
    } catch {
      // Server still starting up
    }

    await Bun.sleep(25);
  }

  throw new Error(`Timed out after ${timeoutMs}ms waiting for GET ${url}`);
}

describe("Codex Stop hook (Asis canary)", () => {
  test("exits 0 quickly with empty stdout when transcript_path does not exist", async () => {
    const scratchDir = mkdtempSync(join(tmpdir(), "asis-codex-stop-missing-"));
    let proc: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;

    try {
      const env = buildSandboxEnv(scratchDir);
      const missingRollout = join(scratchDir, "nonexistent-rollout.jsonl");
      const startedAt = Date.now();

      proc = Bun.spawn(buildCommand(), {
        cwd: scratchDir,
        env,
        stdin: new Response(
          JSON.stringify({
            hook_event_name: "Stop",
            transcript_path: missingRollout,
          }),
        ),
        stdout: "pipe",
        stderr: "pipe",
      });

      const [exitCode, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      const elapsedMs = Date.now() - startedAt;

      expect(exitCode).toBe(0);
      expect(stdout).toBe("");
      expect(elapsedMs).toBeLessThan(5_000);
      expect(stderr).not.toContain("Error:");
    } finally {
      await terminateProcess(proc);
      rmSync(scratchDir, { recursive: true, force: true });
    }
  });

  test("prefers --browser over both env overrides and exits 0 with {} on approval", async () => {
    const scratchDir = mkdtempSync(join(tmpdir(), "asis-codex-stop-approve-"));
    let proc: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;

    try {
      const port = await allocateFreePort();
      const makeBrowser = (name: string) => {
        const path = join(scratchDir, name);
        writeFileSync(path, '#!/bin/sh\nprintf "%s" "$1" > "$0.called"\n', { mode: 0o700 });
        return path;
      };
      const cliBrowser = makeBrowser("cli-browser");
      const asisBrowser = makeBrowser("asis-browser");
      const legacyBrowser = makeBrowser("legacy-browser");
      const env = buildSandboxEnv(scratchDir, {
        ASIS_PORT: String(port), ASIS_BROWSER: asisBrowser, PLANNOTATOR_BROWSER: legacyBrowser,
      });
      const rolloutPath = join(scratchDir, "rollout-approve.jsonl");
      const planMarkdown = "# Canary Plan\n\n- Verify Codex Stop hook approval\n";
      const sessionId = "sess-canary-approve";
      const turnId = "turn-canary-approve";

      writeCodexRolloutJsonl(rolloutPath, {
        sessionId,
        turnId,
        cwd: scratchDir,
        planMarkdown,
      });

      proc = Bun.spawn(buildCommand(cliBrowser), {
        cwd: scratchDir,
        env,
        stdin: new Response(
          JSON.stringify({
            hook_event_name: "Stop",
            session_id: sessionId,
            turn_id: turnId,
            cwd: scratchDir,
            transcript_path: rolloutPath,
            stop_hook_active: false,
          }),
        ),
        stdout: "pipe",
        stderr: "pipe",
      });

      const stdoutPromise = new Response(proc.stdout).text();
      const stderrPromise = new Response(proc.stderr).text();

      const planPayload = await waitForPlanEndpoint(port, proc, stderrPromise, stdoutPromise);
      expect(planPayload.origin).toBe("codex");
      expect(planPayload.plan).toContain("# Canary Plan");
      expect(planPayload.plan).toContain("Verify Codex Stop hook approval");
      expect(typeof planPayload.serverSession).toBe("string");
      expect(planPayload.serverSession?.length).toBeGreaterThan(0);

      const approveRes = await fetch(`http://127.0.0.1:${port}/api/approve`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: `http://127.0.0.1:${port}`,
        },
        body: JSON.stringify({
          serverSession: planPayload.serverSession,
        }),
      });
      expect(approveRes.status).toBe(200);

      const [exitCode, stdout] = await Promise.all([proc.exited, stdoutPromise, stderrPromise]);
      expect(exitCode).toBe(0);
      expect(JSON.parse(stdout.trim())).toEqual({});
      expect(readFileSync(cliBrowser + ".called", "utf8")).toContain(String(port));
      expect(existsSync(asisBrowser + ".called")).toBe(false);
      expect(existsSync(legacyBrowser + ".called")).toBe(false);
    } finally {
      await terminateProcess(proc);
      rmSync(scratchDir, { recursive: true, force: true });
    }
  }, 20_000);

  test("exits 0 with block decision containing feedback on POST /api/deny", async () => {
    const scratchDir = mkdtempSync(join(tmpdir(), "asis-codex-stop-deny-"));
    let proc: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;

    try {
      const port = await allocateFreePort();
      const env = buildSandboxEnv(scratchDir, { ASIS_PORT: String(port) });
      const rolloutPath = join(scratchDir, "rollout-deny.jsonl");
      const planMarkdown = "# Canary Deny Plan\n\n- Step 1\n";
      const sessionId = "sess-canary-deny";
      const turnId = "turn-canary-deny";
      const feedback = "Missing rollback verification step in phase 2";

      writeCodexRolloutJsonl(rolloutPath, {
        sessionId,
        turnId,
        cwd: scratchDir,
        planMarkdown,
      });

      proc = Bun.spawn(buildCommand(), {
        cwd: scratchDir,
        env,
        stdin: new Response(
          JSON.stringify({
            hook_event_name: "Stop",
            session_id: sessionId,
            turn_id: turnId,
            cwd: scratchDir,
            transcript_path: rolloutPath,
            stop_hook_active: false,
          }),
        ),
        stdout: "pipe",
        stderr: "pipe",
      });

      const stdoutPromise = new Response(proc.stdout).text();
      const stderrPromise = new Response(proc.stderr).text();

      const planPayload = await waitForPlanEndpoint(port, proc, stderrPromise, stdoutPromise);
      expect(planPayload.origin).toBe("codex");
      expect(planPayload.plan).toContain("# Canary Deny Plan");
      expect(typeof planPayload.serverSession).toBe("string");

      const denyRes = await fetch(`http://127.0.0.1:${port}/api/deny`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: `http://127.0.0.1:${port}`,
        },
        body: JSON.stringify({
          serverSession: planPayload.serverSession,
          feedback,
        }),
      });
      expect(denyRes.status).toBe(200);

      const [exitCode, stdout] = await Promise.all([proc.exited, stdoutPromise, stderrPromise]);
      expect(exitCode).toBe(0);

      const decisionPayload = JSON.parse(stdout.trim()) as { decision?: string; reason?: string };
      expect(decisionPayload.decision).toBe("block");
      expect(typeof decisionPayload.reason).toBe("string");
      expect(decisionPayload.reason).toContain(feedback);
    } finally {
      await terminateProcess(proc);
      rmSync(scratchDir, { recursive: true, force: true });
    }
  }, 20_000);
});
