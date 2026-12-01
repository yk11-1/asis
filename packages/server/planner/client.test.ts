import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readInboxRegistry, writeInboxRegistry } from "@plannotator/shared/inbox/registry";
import { inboxTurnedOnPath } from "@plannotator/shared/inbox/turned-on";
import { removeStubbedHtml, stubHookDistHtml } from "../../../tests/helpers/hook-dist-stub";
import { NO_BROWSER } from "../../../tests/helpers/no-browser";
import { startInboxServer, type InboxServer } from "../inbox";
import { acquireSingleInstanceLock, createPlannerClient, ensureUnifiedServer, resolveDetachedSpawnArgs } from "./client";
import type { PlanRecord } from "./types";

const roots: string[] = [];
const servers: InboxServer[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), "asis-planner-client-"));
  roots.push(root);
  return root;
}

async function start(dataDir: string) {
  const inbox = await startInboxServer({ dataDir, port: 0, binaryPath: null, phones: false });
  servers.push(inbox);
  return inbox;
}

for (const stale of [false, true]) {
  test(`five callers share one real Inbox cold start (${stale ? "dead owner" : "no lock"})`, async () => {
    const dataDir = makeRoot();
    const lockPath = join(dataDir, "inbox", "planner-start.lock");
    if (stale) {
      const processGone = Bun.spawn([process.execPath, "-e", ""]);
      expect(await processGone.exited).toBe(0);
      mkdirSync(join(dataDir, "inbox"), { recursive: true });
      writeFileSync(lockPath, JSON.stringify({ pid: processGone.pid, nonce: "stale", startedAt: Date.now() }));
    }
    let spawnCount = 0;
    const instances = await Promise.all(Array.from({ length: 5 }, () => ensureUnifiedServer({
      dataDir, startTimeoutMs: 2000,
      async spawnServer(supplied) {
        spawnCount++;
        expect(supplied.dataDir).toBe(dataDir);
        expect(supplied.env.ASIS_DATA_DIR).toBe(dataDir);
        expect(supplied.env.PLANNOTATOR_DATA_DIR).toBe(dataDir);
        expect(JSON.parse(readFileSync(lockPath, "utf8")).nonce).not.toBe("stale");
        await Bun.sleep(65);
        await start(dataDir);
      },
    })));
    expect(spawnCount).toBe(1);
    const [instance] = instances;
    for (const same of instances) expect(same).toEqual(instance);
    expect(instance).toMatchObject({ pid: process.pid, port: servers[0].port, token: servers[0].token });
    expect(existsSync(lockPath)).toBe(false);
    expect(existsSync(lockPath + ".reap")).toBe(false);
  });
}

test("a failed starter releases the lock and an existing caller takes over promptly", async () => {
  const dataDir = makeRoot();
  const attempts: number[] = [];
  const clock = performance.now();
  const clients = Array.from({ length: 5 }, (_, index) => ensureUnifiedServer({
    dataDir, startTimeoutMs: 2000,
    async spawnServer() {
      attempts.push(index);
      if (attempts.length === 1) {
        await Bun.sleep(10);
        throw new Error("starter crashed");
      }
      await start(dataDir);
    },
  }));
  const instances = await Promise.all(clients);
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).not.toBe(attempts[0]);
  expect(performance.now() - clock).toBeLessThan(500);
  expect(new Set(instances.map((instance) => instance.port)).size).toBe(1);
});

test("a child that repeatedly exits with an error stops startup after three attempts", async () => {
  const dataDir = makeRoot();
  let attempts = 0;
  const clock = performance.now();
  await expect(ensureUnifiedServer({
    dataDir,
    async spawnServer() {
      attempts++;
      const child = Bun.spawn([process.execPath, "-e", "process.exit(42)"], {
        windowsHide: true,
      });
      const code = await child.exited;
      if (code !== 0) throw new Error(`child exited with code ${code}`);
    },
  })).rejects.toThrow("after 3 failed startup attempts: child exited with code 42");
  expect(attempts).toBe(3);
  expect(performance.now() - clock).toBeLessThan(1000);
  expect(existsSync(join(dataDir, "inbox", "planner-start.lock"))).toBe(false);
});

test("aborting startup rejects both the gate request and a direct waiter within 250 ms", async () => {
  const dataDir = makeRoot();
  const lockPath = join(dataDir, "inbox", "planner-start.lock");
  mkdirSync(join(dataDir, "inbox"));
  const owner = Bun.spawn([process.execPath, "--eval", `
    require("node:fs").writeFileSync(${JSON.stringify(lockPath)}, JSON.stringify({
      pid: process.pid, nonce: "busy", startedAt: Date.now(),
    }));
    console.log("locked");
    await new Response(Bun.stdin.stream()).text();
  `], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  try {
    const reader = owner.stdout.getReader();
    try {
      expect(new TextDecoder().decode((await reader.read()).value).trim()).toBe("locked");
    } finally {
      reader.releaseLock();
    }
    const options = { dataDir, startTimeoutMs: 750, spawnServer() { throw new Error("Lock was bypassed"); } };
    const controller = new AbortController();
    const { signal } = controller;
    const reason = new Error("Interrupted");
    const client = createPlannerClient(options);
    const clock = performance.now();
    const timer = setTimeout(() => controller.abort(reason), 20);
    try {
      await Promise.all([
        expect(client.openGate({ cwd: dataDir, markdown: "# Test" }, { signal })).rejects.toBe(reason),
        expect(ensureUnifiedServer({ ...options, signal })).rejects.toBe(reason),
      ]);
      expect(performance.now() - clock).toBeLessThan(250);
      expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(owner.pid);
    } finally {
      clearTimeout(timer);
    }
  } finally {
    owner.stdin.end();
    await owner.exited;
  }
});

test("reaping handles corrupt locks and does not let a former owner remove a replacement", async () => {
  const dataDir = makeRoot();
  const lockPath = join(dataDir, "owner.lock");
  writeFileSync(lockPath, "{");
  expect(acquireSingleInstanceLock(lockPath)).toBeNull();
  const old = new Date(Date.now() - 5000);
  utimesSync(lockPath, old, old);
  writeFileSync(lockPath + ".reap", JSON.stringify({ pid: 999999, nonce: "dead-reaper", startedAt: Date.now() }));
  const releaseOld = acquireSingleInstanceLock(lockPath);
  expect(releaseOld).not.toBeNull();
  const before = readFileSync(lockPath, "utf8");
  await Bun.sleep(10);
  const releaseNew = acquireSingleInstanceLock(lockPath, { staleMs: 1 });
  expect(releaseNew).not.toBeNull();
  const replacement = readFileSync(lockPath, "utf8");
  expect(replacement).not.toBe(before);
  await releaseOld!();
  expect(readFileSync(lockPath, "utf8")).toBe(replacement);
  await releaseNew!();
  expect(existsSync(lockPath)).toBe(false);
});

test("eight OS processes contend over a stale lock and exactly one owns the replacement", async () => {
  const lockPath = join(makeRoot(), "process.lock");
  writeFileSync(lockPath, JSON.stringify({ pid: 999999, nonce: "dead", startedAt: Date.now() }));
  const modulePath = new URL("./client.ts", import.meta.url).pathname;
  const childScript = `
    import { acquireSingleInstanceLock } from ${JSON.stringify(modulePath)};
    const reader = Bun.stdin.stream().getReader();
    await reader.read();
    const release = acquireSingleInstanceLock(${JSON.stringify(lockPath)});
    console.log(release ? "winner" : "lost");
    if (release) {
      await reader.read();
      await release();
    }
  `;
  const contenders = Array.from({ length: 8 }, () =>
    Bun.spawn([process.execPath, "--eval", childScript], { stdin: "pipe", stdout: "pipe", stderr: "inherit" }));
  try {
    for (const child of contenders) {
      child.stdin.write("start\n");
      child.stdin.flush();
    }
    const results = await Promise.all(contenders.map(async (child) => {
      const reader = child.stdout.getReader();
      try {
        const { value } = await reader.read();
        return new TextDecoder().decode(value).trim();
      } finally {
        reader.releaseLock();
      }
    }));
    expect(results.filter((value) => value === "winner")).toHaveLength(1);
    expect(results.filter((value) => value === "lost")).toHaveLength(7);
    expect(JSON.parse(readFileSync(lockPath, "utf8")).pid).toBe(contenders[results.indexOf("winner")].pid);
    for (const child of contenders) child.stdin.end();
    expect(await Promise.all(contenders.map((child) => child.exited))).toEqual(Array.from({ length: 8 }, () => 0));
    expect(existsSync(lockPath)).toBe(false);
  } finally {
    for (const child of contenders) child.kill();
    await Promise.all(contenders.map((child) => child.exited));
  }
});

test("client opens a gate, receives an external HTTP decision and keeps its Inbox running", async () => {
  const dataDir = makeRoot();
  let started = 0;
  const client = createPlannerClient({ dataDir, startTimeoutMs: 2000, async spawnServer() {
    started++;
    await start(dataDir);
  } });
  const instance = await client.ensureServer();
  const note = { feedback: "Add the canary", annotations: [{ line: 2, note: "Include cleanup" }] };
  let openedPlanId: string | undefined;
  const result = await client.openAndWaitGate({ explicitPlanId: "client-e2e", cwd: dataDir, markdown: "# Test" }, {
    async onOpened(gate) {
      openedPlanId = gate.planId;
      const response = await fetch(`http://127.0.0.1:${instance.port}/api/planner/gates/${gate.gateId}/decision`, {
        method: "POST", body: JSON.stringify({ approved: false, expectedVersion: gate.version, ...note }),
      });
      expect(response.status).toBe(200);
    },
  });
  expect(openedPlanId).toMatch(/^pln_[a-f0-9]{24}$/);
  expect(result).toEqual({ gateId: expect.stringMatching(/^[a-f0-9]{32}$/), planId: openedPlanId, version: 1, approved: false, ...note });
  expect(started).toBe(1);
  expect(await client.health()).toMatchObject({ ok: true, openGates: 0, port: instance.port });

  await fetch(`http://127.0.0.1:${instance.port}/api/planner/plans/${openedPlanId}/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idempotencyKey: "client-fb-1", expectedVersion: 1, feedback: "Polish test v2" }),
  }).then(async (res) => {
    expect(res.status).toBe(200);
    return await res.json();
  }).then(async (fb: { persistedFeedbackId: string }) => {
    const published = await client.publishPlan({
      explicitPlanId: openedPlanId,
      cwd: dataDir,
      markdown: "# Test v2",
      baseVersion: 1,
      appliedFeedbackRef: fb.persistedFeedbackId,
    });
    expect(published).toMatchObject({
      ok: true,
      planId: openedPlanId,
      version: 2,
      isNewVersion: true,
      appliedFeedbackRef: fb.persistedFeedbackId,
      feedbackRound: 1,
      plan: { id: openedPlanId, version: 2, status: "active", activeGateId: null },
    });
  });
  expect(await client.health()).toMatchObject({ ok: true, openGates: 0, port: instance.port });
});

for (const scenario of ["reuse existing Inbox", "detached cold start", "SIGINT", "SIGTERM", "superseded gate"] as const) {
  test(`unified annotate handles ${scenario}`, async () => {
    const cold = scenario === "detached cold start";
    const dataDir = makeRoot();
    const existing = cold ? null : await start(dataDir);
    const git = (args: string[]) => {
      const result = Bun.spawnSync(["git", ...args], {
        cwd: dataDir, env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined },
        windowsHide: true, stdout: "pipe", stderr: "pipe",
      });
      expect(result.exitCode).toBe(0);
    };
    git(["init", "--initial-branch=planner-branch"]);
    git(["-c", "user.name=Planner Test", "-c", "user.email=planner@example.invalid", "commit", "--allow-empty", "-m", "Initial"]);
    const planPath = join(dataDir, "plan.md");
    const resultPath = join(dataDir, "result.json");
    writeFileSync(planPath, "# CLI integration");
    const turnedOnPath = inboxTurnedOnPath(dataDir);
    if (cold) expect(existsSync(turnedOnPath)).toBe(false);
    const stubs = stubHookDistHtml();
    const cliPath = new URL("../../../apps/hook/server/index.ts", import.meta.url).pathname;
    const planId = "pln_0123456789abcdef01234567";
    const child = Bun.spawn([
      process.execPath, cliPath, "annotate", ...(cold ? [] : [`--plan=${planId}`]), planPath,
      "--gate", "--json", "--require-approval", "--result-file", resultPath,
    ], {
      cwd: dataDir,
      env: {
        ...process.env,
        ASIS_DATA_DIR: dataDir,
        PLANNOTATOR_DATA_DIR: dataDir,
        PLANNOTATOR_CWD: dataDir,
        ASIS_PLANNER_PORT: "0",
        ASIS_BROWSER: NO_BROWSER,
        PLANNOTATOR_BROWSER: NO_BROWSER,
        ASIS_UNIFIED_PLANNER: undefined,
        PLANNOTATOR_TEST_INBOX_ON: cold ? "0" : process.env.PLANNOTATOR_TEST_INBOX_ON,
        PLANNOTATOR_INBOX_CONNECT: undefined,
        T3CODE_THREAD_ID: cold ? "  " : "  t3-thread  ",
        CODEX_THREAD_ID: "  codex-thread  ",
        ANTIGRAVITY_CONVERSATION_ID: "antigravity-thread",
        PLANNOTATOR_SESSION_TAG: "session-tag",
        GIT_DIR: join(dataDir, "wrong-repo"),
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    const stdout = new Response(child.stdout).text();
    const stderr = new Response(child.stderr).text();
    try {
      const deadline = performance.now() + 2500;
      let port: number | undefined;
      let plan: PlanRecord | undefined;
      while (performance.now() < deadline) {
        port = readInboxRegistry(dataDir)?.port;
        if (port) {
          const suffix = cold ? "" : `/${planId}`;
          const response = await fetch(`http://127.0.0.1:${port}/api/planner/plans${suffix}`);
          if (response.ok) {
            const body = await response.json() as { plan?: PlanRecord; plans?: PlanRecord[] };
            plan = cold ? body.plans?.[0] : body.plan;
            if (plan?.activeGateId) break;
          }
        }
        await Bun.sleep(15);
      }
      if (!plan?.activeGateId) {
        child.kill("SIGKILL");
        const log = join(dataDir, "inbox", "planner-start.log");
        const startup = existsSync(log) ? readFileSync(log, "utf8") : "";
        throw new Error(`CLI never opened a gate: ${await stderr}
${startup}`);
      }
      if (existing) expect(port).toBe(existing.port);
      if (cold) {
        expect(existsSync(turnedOnPath)).toBe(false);
        const agents = await fetch(`http://127.0.0.1:${port}/api/inbox/agents`);
        expect(agents.status).toBe(200);
        expect(await agents.json()).toMatchObject({ connect_env_off: false });
      }
      expect(plan).toMatchObject({
        latestThreadBinding: cold ? "codex:codex-thread" : "t3:t3-thread",
        agentMeta: { provider: "codex", threadId: cold ? "codex-thread" : "t3-thread", branch: "planner-branch" },
      });
      const base = `http://127.0.0.1:${port}/api/planner`;
      if (scenario === "SIGINT" || scenario === "SIGTERM") {
        // Let the CLI's HTTP waiter attach before interrupting the process.
        await Bun.sleep(30);
        child.kill(scenario);
        expect(await child.exited).toBe(scenario === "SIGINT" ? 130 : 143);
        expect(await stdout).toBe("");
        expect(existsSync(resultPath)).toBe(false);
        const deadline = performance.now() + 500;
        let current: { activeGateId: string | null; status: string };
        do {
          current = (await (await fetch(`${base}/plans/${planId}`)).json()).plan;
          if (current.activeGateId === null) break;
          await Bun.sleep(10);
        } while (performance.now() < deadline);
        expect(current).toMatchObject({ status: "active", activeGateId: null });
        return;
      }
      if (scenario === "superseded gate") {
        const replacement = await createPlannerClient({ dataDir }).openGate({
          cwd: dataDir, markdown: "# A newer revision", explicitPlanId: plan.id,
        });
        expect(replacement.version).toBe(2);
        expect(await child.exited).toBe(1);
        expect(JSON.parse(await stdout)).toMatchObject({
          approved: false, planId: plan.id, gateId: plan.activeGateId, reason: "gate_superseded",
        });
        expect(JSON.parse(readFileSync(resultPath, "utf8"))).toMatchObject({ decision: "dismissed", approved: false });
        expect(await stderr).toContain("was superseded by a newer gate");
        expect((await (await fetch(`${base}/plans/${plan.id}`)).json()).plan.activeGateId).toBe(replacement.gateId);
        return;
      }
      const decision = await fetch(`${base}/gates/${plan.activeGateId}/decision`, {
        method: "POST",
        body: JSON.stringify({ approved: true, expectedVersion: plan.version, feedback: "Approved by HTTP test" }),
      });
      expect(decision.status).toBe(200);
      expect(await child.exited).toBe(0);
      expect(await stderr).toContain(`  Plannotator session ready: http://asis.localhost:${port}/?plan=${plan.id}`);
      expect(JSON.parse(await stdout)).toEqual({ decision: "approved", feedback: "Approved by HTTP test", planId: plan.id });
      expect(JSON.parse(readFileSync(resultPath, "utf8"))).toEqual({ decision: "approved", feedback: "Approved by HTTP test", planId: plan.id });
      expect((await fetch(`${base}/health`)).status).toBe(200);
    } finally {
      child.kill("SIGKILL");
      await child.exited;
      try {
        const detached = cold ? readInboxRegistry(dataDir) : null;
        if (detached) {
          const stopped = await fetch(`http://127.0.0.1:${detached.port}/api/inbox/control/stop`, {
            method: "POST",
            headers: { Authorization: `Bearer ${detached.token}` },
            body: JSON.stringify({ data_dir: dataDir }),
            signal: AbortSignal.timeout(500),
          });
          expect(stopped.status).toBe(200);
          const isListening = () => fetch(`http://127.0.0.1:${detached.port}/api/planner/health`, {
            signal: AbortSignal.timeout(100),
          }).then(() => true, () => false);
          const deadline = performance.now() + 1000;
          while (performance.now() < deadline && await isListening()) await Bun.sleep(10);
          expect(await isListening()).toBe(false);
        }
      } finally {
        removeStubbedHtml(stubs);
      }
    }
  });
}

test("annotate parses --plan before removing --gate and refuses incompatible explicit modes", async () => {
  const dataDir = makeRoot();
  const stubs = stubHookDistHtml();
  try {
    const cliPath = new URL("../../../apps/hook/server/index.ts", import.meta.url).pathname;
    for (const [args, message, exitCode] of [
      [["--plan", "--gate", "plan.md", "--json", "--require-approval"], "Missing value for --plan", 2],
      [["--unified", "plan.md"], "require --gate", 1],
      [["--unified", "--gate", "https://example.invalid/plan.md"], "local Markdown file", 1],
      [["--plan=example", "--gate", "plan.txt"], "local Markdown file", 1],
    ] as const) {
      const child = Bun.spawn([process.execPath, cliPath, "annotate", ...args], {
        cwd: dataDir,
        env: { ...process.env, ASIS_DATA_DIR: dataDir, PLANNOTATOR_DATA_DIR: dataDir, ASIS_BROWSER: NO_BROWSER, PLANNOTATOR_BROWSER: NO_BROWSER },
        stdout: "ignore", stderr: "pipe",
      });
      expect(await new Response(child.stderr).text()).toContain(message);
      expect(await child.exited).toBe(exitCode);
    }
  } finally {
    removeStubbedHtml(stubs);
  }
});

test("a registered old Inbox fails fast without trying another process", async () => {
  const dataDir = makeRoot();
  const old = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response(null, { status: 404 }) });
  try {
    writeInboxRegistry(dataDir, {
      v: 1, pid: process.pid, port: old.port, url: `http://localhost:${old.port}/`,
      version: "0.0.1", token: "a".repeat(64), serverSession: "legacy", startedAt: new Date().toISOString(),
    });
    let starts = 0;
    const began = performance.now();
    await expect(ensureUnifiedServer({ dataDir, startTimeoutMs: 700, spawnServer: async () => { starts++; } }))
      .rejects.toThrow(`Asis Inbox on :${old.port} predates unified planner; run 'asis inbox restart'`);
    expect(starts).toBe(0);
    expect(performance.now() - began).toBeLessThan(1000);
  } finally {
    old.stop(true);
  }
});

test("the detached Inbox command does not pass compiled Bun's virtual entry as an argument", () => {
  expect(resolveDetachedSpawnArgs("/$bunfs/root/cli.ts", () => true)).toEqual([]);
  expect(resolveDetachedSpawnArgs("C:\\~BUN\\root\\cli.ts", () => true)).toEqual([]);
  expect(resolveDetachedSpawnArgs("/project/cli.ts", () => true)).toEqual(["/project/cli.ts"]);
});
