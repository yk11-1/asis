import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, realpathSync, statSync, symlinkSync, writeFileSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { accountHome, refuseRealDataDir } from "../../../../tests/helpers/real-data-dir";
import {
  PLANNER, assertBreakerPort, connectPlannerSse, createBreakerWorkspace, DEFAULT_INBOX_HEALTH_PATH,
  getActiveBreakerDriver, createRealGitRepoWithWorktrees, gateAuth, sendHttpRequest,
  sha256, spawnWaiterChild, waitForGate, waitUntil,
  type BreakerTarget, type BreakerWorkspace, type GateDecision, type GateReceipt,
  type PlannerHealth, type PlanRecord, type RoundRecord,
} from "./harness";

const driver = getActiveBreakerDriver();
let workspace: BreakerWorkspace;
beforeEach(() => { workspace = createBreakerWorkspace(); });
afterEach(async () => { await workspace.close(); });

const planPath = (planId: string) => `${PLANNER}/plans/${planId}`;
const decisionPath = (gateId: string) => `${PLANNER}/gates/${gateId}/decision`;
const fixturePath = ".harness/plan.md";

async function read<T>(target: Pick<BreakerTarget, "port" | "token">, path: string, expected = 200): Promise<T> {
  const reply = await sendHttpRequest(target, path);
  expect(reply.status).toBe(expected);
  return reply.json<T>();
}

function health(target: Pick<BreakerTarget, "port" | "token">) {
  return read<PlannerHealth>(target, `${PLANNER}/health`);
}

function listPlans(target: Pick<BreakerTarget, "port" | "token">, query = "") {
  return read<{ plans: PlanRecord[] }>(target, `${PLANNER}/plans${query}`);
}

async function planDetails(target: Pick<BreakerTarget, "port" | "token">, planId: string) {
  const details = await read<{
    plan: PlanRecord; currentRound: RoundRecord; rounds: Omit<RoundRecord, "content">[];
  }>(target, planPath(planId));
  for (const summary of details.rounds) {
    expect("content" in summary).toBe(false);
    expect("markdown" in summary).toBe(false);
  }
  return details;
}

function getRound(target: Pick<BreakerTarget, "port" | "token">, planId: string, version: number) {
  return read<{ round: RoundRecord }>(target, `${planPath(planId)}/rounds/${version}`);
}

function openBody(cwd: string, markdown: string, options: Record<string, unknown> = {}) {
  return { cwd, markdown, filePath: fixturePath, ...options };
}

async function openGate(target: Pick<BreakerTarget, "port" | "token">, cwd: string, markdown: string, options: Record<string, unknown> = {}) {
  const reply = await sendHttpRequest(target, `${PLANNER}/gates`, {
    method: "POST", headers: gateAuth(target), body: openBody(cwd, markdown, options),
  });
  expect(reply.status).toBe(201);
  return reply.json<GateReceipt>();
}

function decide(target: Pick<BreakerTarget, "port" | "token">, gate: GateReceipt, approved: boolean, options: Record<string, unknown> = {}) {
  return sendHttpRequest(target, decisionPath(gate.gateId), {
    method: "POST", body: { approved, expectedVersion: gate.version, ...options },
  });
}

async function fixture() {
  const { root } = createRealGitRepoWithWorktrees(workspace, "proj");
  return { root, target: await driver.startTarget(workspace) };
}

function verifyRound(round: RoundRecord, version: number, source: string) {
  expect(round.version).toBe(version);
  expect("markdown" in round).toBe(false);
  expect(round.contentSha256).toBe(sha256(source));
  expect(sha256(round.content)).toBe(round.contentSha256);
}

async function waitForHealth(target: Pick<BreakerTarget, "port" | "token">, matches: (status: PlannerHealth) => boolean) {
  const deadline = performance.now() + 2_000;
  do {
    const status = await health(target);
    if (matches(status)) return status;
    await Bun.sleep(5);
  } while (performance.now() < deadline);
  throw new Error("Planner health did not reach expected state");
}

describe("1. Git worktree consolidation and thread isolation", () => {
  test("groups real linked checkouts, keeps same-path threads distinct and ignores an injected Git worktree", async () => {
    const asis = createRealGitRepoWithWorktrees(workspace, "repo-asis", 3);
    const beta = createRealGitRepoWithWorktrees(workspace, "repo-beta", 2);
    const alias = join(workspace.root, "alias");
    symlinkSync(asis.worktrees[0], alias, "dir");
    const checkouts = [asis.root, ...asis.worktrees, alias, beta.root, ...beta.worktrees];
    const submissions = checkouts.map((cwd, index) => ({
      cwd, markdown: `# Plan ${index}\n`, threadId: index < 5 ? `asis_${index}` : `beta_${index}`,
    }));
    submissions.push(
      { cwd: beta.worktrees[0], markdown: "# Verel\n", threadId: "thread_verel" },
      { cwd: beta.worktrees[0], markdown: "# Navidad\n", threadId: "thread_navidad" },
    );
    for (const cwd of checkouts) {
      mkdirSync(join(cwd, ".harness"), { recursive: true });
      writeFileSync(join(cwd, fixturePath), "# Workspace file\n");
    }
    const target = await driver.startTarget(workspace, { env: {
      GIT_DIR: join(beta.root, ".git"),
      GIT_WORK_TREE: beta.root,
      GIT_COMMON_DIR: join(beta.root, ".git"),
      GIT_OBJECT_DIRECTORY: join(beta.root, ".git", "objects"),
    } });
    const receipts = await Promise.all(submissions.map(({ cwd, markdown, threadId }) => openGate(target, cwd, markdown, { threadId })));
    const asisId = receipts[0].projectId;
    const betaId = receipts[5].projectId;
    expect(new Set(receipts.slice(0, 5).map((gate) => gate.projectId))).toEqual(new Set([asisId]));
    expect(new Set(receipts.slice(5).map((gate) => gate.projectId))).toEqual(new Set([betaId]));
    expect(asisId).not.toBe(betaId);
    expect(receipts.slice(0, 5).map((gate) => gate.projectName)).toEqual(Array(5).fill(basename(asis.root)));
    expect(receipts.slice(5).map((gate) => gate.projectName)).toEqual(Array(5).fill(basename(beta.root)));

    const { projects } = await read<{ projects: { id: string; canonicalRoot: string; planCount: number }[] }>(target, `${PLANNER}/projects`);
    expect(projects).toHaveLength(2);
    expect(projects).toContainEqual(expect.objectContaining({ id: asisId, canonicalRoot: realpathSync(asis.root), planCount: 5 }));
    expect(projects).toContainEqual(expect.objectContaining({ id: betaId, canonicalRoot: realpathSync(beta.root), planCount: 5 }));
    const { plans } = await listPlans(target, `?projectId=${encodeURIComponent(betaId)}`);
    const [verel, navidad] = receipts.slice(-2);
    expect(verel.planId).not.toBe(navidad.planId);
    for (const [gate, threadId, source] of [[verel, "thread_verel", "# Verel\n"], [navidad, "thread_navidad", "# Navidad\n"]] as const) {
      expect(plans).toContainEqual(expect.objectContaining({ id: gate.planId, relativePath: fixturePath, threadBindings: [threadId] }));
      const { rounds, currentRound } = await planDetails(target, gate.planId);
      expect(rounds).toHaveLength(1);
      verifyRound(currentRound, 1, source);
    }
  });
});

describe("2. Concurrent gate isolation", () => {
  test("resolves only the two addressed waiters", async () => {
    const { target, root } = await fixture();
    const gates = await Promise.all(Array.from({ length: 5 }, (_, index) => {
      const threadId = `gate_${index + 1}`;
      return openGate(target, root, `# ${threadId}\n`, { threadId });
    }));
    expect(new Set(gates.map((gate) => gate.gateId)).size).toBe(5);
    const waits = gates.map((gate) => waitForGate(workspace, target, gate.gateId));
    await Promise.all(waits.map((wait) => wait.connected()));
    expect((await health(target)).openGates).toBe(5);

    const decisions = await Promise.all([
      decide(target, gates[2], true),
      decide(target, gates[0], false, { feedback: "Fix step 2" }),
    ]);
    expect(decisions.map((reply) => reply.status)).toEqual([200, 200]);
    for (const [index, approved, feedback] of [[2, true, undefined], [0, false, "Fix step 2"]] as const) {
      const result = await waits[index].result;
      expect(result.status).toBe(200);
      const decision = result.json<GateDecision>();
      expect(decision).toMatchObject({
        gateId: gates[index].gateId, planId: gates[index].planId, version: 1, approved,
      });
      expect(decision.feedback).toBe(feedback);
    }
    expect((await health(target)).openGates).toBe(3);
    for (const index of [1, 3, 4]) {
      expect(waits[index].settled()).toBe(false);
      expect(waits[index].responseStarted()).toBe(false);
      const { plan } = await planDetails(target, gates[index].planId);
      expect(plan.activeGateId).toBe(gates[index].gateId);
    }
  });
});

describe("3. Version conflict and atomic decision", () => {
  test("stale or invalid versions leave the current gate waiting for a valid retry", async () => {
    const { target, root } = await fixture();
    const sse = await connectPlannerSse(workspace, target);
    const v1 = await openGate(target, root, "# First\n", { threadId: "revising" });
    const firstWait = waitForGate(workspace, target, v1.gateId);
    await firstWait.connected();
    const v2 = await openGate(target, root, "# Revised\n", { threadId: "revising" });
    expect(v2.planId).toBe(v1.planId);
    expect(v2.gateId).not.toBe(v1.gateId);
    for (const receipt of [v1, v2]) {
      const { data } = await sse.waitFor("gate.opened", (event) => event.data.gate?.gateId === receipt.gateId);
      expect(data).toMatchObject({ plan: { id: receipt.planId }, gate: { version: receipt.version } });
      expect("gateId" in data).toBe(false);
      expect("planId" in data).toBe(false);
    }
    expect(v2.version).toBe(2);
    const wait = waitForGate(workspace, target, v2.gateId);
    await wait.connected();
    const stale = await decide(target, v2, true, { expectedVersion: 1 });
    expect(stale.status).toBe(409);
    const conflict = stale.json<{ error: string; currentVersion: number; expectedVersion: number; plan: PlanRecord; currentRound: RoundRecord }>();
    expect(conflict).toMatchObject({
      error: "version_conflict", expectedVersion: 1, currentVersion: 2, plan: { id: v1.planId, version: 2 },
    });
    verifyRound(conflict.currentRound, 2, "# Revised\n");
    for (const [version, code] of [["2", 400], [null, 400], [99, 409]] as const) {
      const invalid = await decide(target, v2, true, { expectedVersion: version });
      expect(invalid.status).toBe(code);
      if (code === 409) expect(invalid.json()).toMatchObject({ error: "version_conflict", currentVersion: 2 });
      expect((await health(target)).openGates).toBe(1);
      expect(wait.settled()).toBe(false);
    }
    for (const expectedVersion of [undefined, 0, -1, 1.5]) {
      const invalid = await decide(target, v2, true, { expectedVersion });
      expect(invalid.status).toBe(400);
      expect((await health(target)).openGates).toBe(1);
      expect(wait.settled()).toBe(false);
    }
    const superseded = await firstWait.result;
    expect(superseded.status).toBe(409);
    expect(superseded.json()).toEqual({ error: "gate_superseded", status: "superseded" });
    const staleGate = await decide(target, v1, true);
    expect(staleGate.status).toBe(409);
    expect(staleGate.json()).toMatchObject({
      error: "gate_superseded", expectedVersion: 1, currentVersion: 2, plan: { activeGateId: v2.gateId },
    });
    expect((await health(target)).openGates).toBe(1);
    expect((await planDetails(target, v2.planId)).plan.activeGateId).toBe(v2.gateId);
    expect(wait.settled()).toBe(false);
    expect((await decide(target, v2, true, { expectedVersion: 2 })).status).toBe(200);
    const result = await wait.result;
    expect(result.status).toBe(200);
    expect(result.json()).toEqual({ gateId: v2.gateId, planId: v2.planId, approved: true, version: 2 });
  });

  test("accepts one of sixteen decisions and delivers that decision to the waiter", async () => {
    const { target, root } = await fixture();
    const gate = await openGate(target, root, "# Once\n");
    const waiter = waitForGate(workspace, target, gate.gateId);
    await waiter.connected();
    const submissions = Array.from({ length: 16 }, (_, index) => ({
      approved: index % 2 === 0, feedback: `Decision ${index}`, annotations: [{ index }],
    }));
    const replies = await Promise.all(submissions.map(({ approved, feedback, annotations }) =>
      decide(target, gate, approved, { feedback, annotations })));
    const winner = replies.findIndex((reply) => reply.status === 200);
    expect(replies.filter((reply) => reply.status === 200)).toHaveLength(1);
    const losers = replies.filter((reply) => reply.status === 409);
    expect(losers).toHaveLength(15);
    for (const reply of losers) {
      expect(["gate_closed", "decision_in_progress"]).toContain(reply.json<{ error: string }>().error);
    }
    const result = await waiter.result;
    expect(result.status).toBe(200);
    expect(result.json()).toEqual({
      gateId: gate.gateId, planId: gate.planId, version: 1, ...submissions[winner],
    });
    expect((await health(target)).openGates).toBe(0);
  });
});

describe("4. SSE and waiter disconnects", () => {
  test("releases the SSE client and retains the waiting gate", async () => {
    const { target, root } = await fixture();
    const sse = await connectPlannerSse(workspace, target);
    expect((await sse.waitFor("ready")).latencyMs).toBeLessThan(100);
    const warmup = await openGate(target, root, "# Warm up Git resolution\n", { threadId: "warmup" });
    expect((await decide(target, warmup, true)).status).toBe(200);
    const sentAt = performance.now();
    const gate = await openGate(target, root, "# Survives browser disconnect\n");
    const opened = await sse.waitFor("gate.opened", (event) => event.data.gate?.gateId === gate.gateId);
    expect(opened.receivedAt - sentAt).toBeLessThan(100);
    expect((await health(target)).sseClients).toBe(1);

    await sse.close();
    expect((await waitForHealth(target, (state) => state.sseClients === 0)).openGates).toBe(1);
    const reconnected = await connectPlannerSse(workspace, target);
    await reconnected.waitFor("ready");
    expect((await health(target)).sseClients).toBe(1);
    expect((await planDetails(target, gate.planId)).plan.activeGateId).toBe(gate.gateId);
    expect((await decide(target, gate, true)).status).toBe(200);
    await reconnected.waitFor("gate.resolved", (event) => event.data.gate?.gateId === gate.gateId);
  });

  test("orphans both disconnected waiters while preserving their plans and an unrelated open gate", async () => {
    const { root, target } = await fixture();
    const sse = await connectPlannerSse(workspace, target);
    const sources = ["# Abort\n", "# Kill\n", "# Unrelated\n"];
    const [aborted, killed, untouched] = await Promise.all(sources.map((source, index) =>
      openGate(target, root, source, { threadId: `waiter_${index}` })));
    const waiter = waitForGate(workspace, target, aborted.gateId);
    const child = spawnWaiterChild(workspace, target, killed.gateId);
    const other = waitForGate(workspace, target, untouched.gateId);
    await waiter.connected();
    await child.ready;
    await other.connected();

    waiter.abort();
    child.terminate("SIGKILL");
    await expect(waiter.result).rejects.toThrow();
    expect(await child.exited).not.toBe(0);
    expect(child.signalCode).toBe("SIGKILL");
    for (const [gate, source] of [[aborted, sources[0]], [killed, sources[1]]] as const) {
      await sse.waitFor("gate.orphaned", (event) => event.data.gate?.gateId === gate.gateId);
      const details = await planDetails(target, gate.planId);
      expect(details.plan.activeGateId).toBeNull();
      expect(details.rounds).toHaveLength(1);
      verifyRound(details.currentRound, 1, source);
      const late = await decide(target, gate, true);
      expect(late.status).toBe(409);
      expect(late.json()).toMatchObject({ error: "gate_closed", status: "orphaned" });
    }
    expect(await health(target)).toMatchObject({ ok: true, openGates: 1 });
    expect(other.settled()).toBe(false);
    expect((await planDetails(target, untouched.planId)).plan.activeGateId).toBe(untouched.gateId);

    await target.stop();
    const restarted = await driver.startTarget(workspace);
    for (const [gate, source] of [[aborted, sources[0]], [killed, sources[1]]] as const) {
      verifyRound((await getRound(restarted, gate.planId, 1)).round, 1, source);
    }
  });
});

describe("5. Cold-start single instance", () => {
  test("converges with an empty directory and recovers from stale state", async () => {
    const { root } = createRealGitRepoWithWorktrees(workspace, "proj");
    const launch = driver.createColdStart(workspace);
    const launchHerd = async (phase: string, expectedPlans: number) => {
      const owners = await launch.ensureAll(5);
      expect(owners).toHaveLength(5);
      const [first] = owners;
      expect(owners).toEqual(Array(5).fill(first));
      expect(first.token).toBeTruthy();
      expect(() => assertBreakerPort(first.port)).not.toThrow();
      expect(launch.liveServerPids()).toEqual([first.pid]);
      const receipts = await Promise.all(owners.map((owner, index) =>
        openGate(owner, root, `# ${phase} ${index}\n`, { threadId: `${phase}-${index}` })));
      expect(new Set(receipts.map(({ gateId }) => gateId)).size).toBe(5);
      expect(await health(first)).toMatchObject({ ok: true, mode: "unified", port: first.port, pid: first.pid, plannerVersion: 1, openGates: 5 });
      expect((await listPlans(first)).plans).toHaveLength(expectedPlans);
      return first;
    };

    const first = await launchHerd("empty", 5);
    await launch.simulateStaleState();
    expect(launch.liveServerPids()).toEqual([]);
    const recovered = await launchHerd("recovered", 10);
    expect(recovered.pid).not.toBe(first.pid);
    await launch.stopAll();
    expect(launch.liveServerPids()).toEqual([]);
  });

  test("aborts an active herd before reaping its Inbox child", async () => {
    const launch = driver.createColdStart(workspace);
    const started = launch.ensureAll(5);
    const outcome = started.catch((error: unknown) => error);
    await waitUntil(() => launch.liveServerPids()[0], "cold-start child spawn");
    await launch.stopAll();
    expect(await outcome).toMatchObject({ name: "AbortError" });
    expect(launch.liveServerPids()).toEqual([]);
  });
});

describe("6. Local middleware and path boundaries", () => {
  test("rejects unauthorized agent calls and provenance headers on both write methods", async () => {
    const { target, root } = await fixture();
    const gate = await openGate(target, root, "# Local only\n");
    const body = openBody(root, "# Refused\n", { threadId: "refused" });
    for (const headers of [{}, { Authorization: "Bearer wrong" }, { ...gateAuth(target), Origin: `http://127.0.0.1:${target.port}` }]) {
      const expected = "Origin" in headers ? [403] : [401, 403];
      const requestHeaders = headers as Record<string, string>;
      const [post, wait] = await Promise.all([
        sendHttpRequest(target, `${PLANNER}/gates`, { method: "POST", headers: requestHeaders, body }),
        sendHttpRequest(target, `${PLANNER}/gates/${gate.gateId}/wait`, { headers: requestHeaders }),
      ]);
      expect(expected).toContain(post.status);
      expect(expected).toContain(wait.status);
      const encoded = await sendHttpRequest(target, `${PLANNER}/%67ates`, { method: "POST", headers: requestHeaders, body });
      expect([401, 403, 404]).toContain(encoded.status);
      expect((await health(target)).openGates).toBe(1);
      expect((await listPlans(target)).plans.map((plan) => plan.id)).toEqual([gate.planId]);
    }
    const decision = { approved: true, expectedVersion: gate.version };
    for (const [name, value] of [
      ["Host", `example.invalid:${target.port}`],
      ["Host", `sub.localhost:${target.port}`],
      ["Host", "127.0.0.1:1"],
      ["Origin", "https://example.invalid"],
      ["Origin", "null"],
      ["Sec-Fetch-Site", "cross-site"],
      ["Sec-Fetch-Site", "same-site"],
      ["Forwarded", "for=192.0.2.1"],
      ["X-Forwarded-For", "192.0.2.1"],
      ["Tailscale-User-Login", "fixture@example.invalid"],
    ]) {
      const headers = { [name]: value };
      const replies = await Promise.all([
        sendHttpRequest(target, decisionPath(gate.gateId), { method: "POST", headers, body: decision }),
        sendHttpRequest(target, planPath(gate.planId), { method: "PATCH", headers, body: { title: "Refused" } }),
      ]);
      expect(replies.map((reply) => reply.status)).toEqual([403, 403]);
    }
    const encodedWait = await sendHttpRequest(target, `${PLANNER}/gates/${gate.gateId}/%77ait`);
    expect([401, 403, 404]).toContain(encodedWait.status);
    for (const [name, value] of [
      ["Host", `example.invalid:${target.port}`],
      ["Forwarded", "for=203.0.113.9"],
      ["X-Forwarded-For", "127.0.0.1, 100.64.0.9"],
      ["Tailscale-User-Login", "fixture@example.invalid"],
      ["Tailscale-Headers-Info", "fixture"],
      ["CF-Connecting-IP", "1.2.3.4"],
    ]) {
      const refused = await sendHttpRequest(target, `${PLANNER}/plans`, { headers: { [name]: value } });
      expect(refused.status).toBe(403);
    }
    expect(await health(target)).toMatchObject({ openGates: 1 });
    expect((await listPlans(target)).plans.map((plan) => plan.id)).toEqual([gate.planId]);
    expect((await planDetails(target, gate.planId)).plan.title).toBe("Local only");
    expect((await decide(target, gate, true)).status).toBe(200);
  });

  test("serves a local Markdown file and refuses sibling, symlink and dotenv fixtures", async () => {
    const { target, root } = await fixture();
    const source = "# Visible content\n\nUTF-8 café\r\n";
    const hidden = "BREAKER_PRIVATE_FIXTURE";
    const sibling = `${root}-sibling`;
    mkdirSync(sibling);
    writeFileSync(join(sibling, "note.md"), hidden);
    mkdirSync(join(root, "sub"));
    const dotenvPaths = [".env", ".env.local", "sub/.env", "prod.env", ".envrc"];
    for (const path of dotenvPaths) writeFileSync(join(root, path), hidden);
    symlinkSync(join(sibling, "note.md"), join(root, "outside.md"));
    symlinkSync(join(root, ".env"), join(root, "inside.md"));
    writeFileSync(join(root, "note.md"), source);
    const gate = await openGate(target, root, source, { filePath: "note.md" });
    const doc = (path: string) => `${planPath(gate.planId)}/doc?path=${encodeURIComponent(path)}`;
    for (const path of [
      "../proj-sibling/note.md", join(sibling, "note.md"), "outside.md", "inside.md", ...dotenvPaths,
    ]) {
      const refused = await sendHttpRequest(target, doc(path));
      expect(refused.status).toBe(403);
      expect(refused.text).not.toContain(hidden);
      expect(refused.json()).not.toHaveProperty("content");
    }
    const nul = await sendHttpRequest(target, doc("note.md\0"));
    expect([400, 403]).toContain(nul.status);
    expect(nul.json()).not.toHaveProperty("content");
    const visible = await read<{ resolvedPath: string; content: string }>(target, doc("note.md"));
    expect(visible.resolvedPath).toBe(realpathSync(join(root, "note.md")));
    expect(sha256(visible.content)).toBe(sha256(source));
  });
});

describe("7. Plan continuity and early decision", () => {
  for (const method of ["explicitPlanId", "bindThread"] as const) {
    test(`keeps both rounds across accounts using ${method} and deduplicates identical bytes`, async () => {
      const { target, root } = await fixture();
      const first = "# Proposal\n";
      const second = "# Revised proposal\n";
      const v1 = await openGate(target, root, first, { threadId: "codex_acct1", provider: "codex" });
      expect(v1.version).toBe(1);
      expect(v1.isNewVersion).toBe(true);
      expect((await decide(target, v1, false, { feedback: "Revise" })).status).toBe(200);
      if (method === "bindThread") {
        const bind = await sendHttpRequest(target, planPath(v1.planId), { method: "PATCH", headers: gateAuth(target), body: { bindThread: "ag_acct2" } });
        expect(bind.status).toBe(200);
      }
      const options = {
        threadId: "ag_acct2", provider: "antigravity", ...(method === "explicitPlanId" ? { explicitPlanId: v1.planId } : {}),
      };
      const v2 = await openGate(target, root, second, options);
      expect(v2).toMatchObject({ planId: v1.planId, projectId: v1.projectId, version: 2, isNewVersion: true });
      const replay = await openGate(target, root, second, { threadId: "ag_acct2", provider: "antigravity" });
      expect(replay).toMatchObject({ planId: v1.planId, version: 2, isNewVersion: false });
      expect(replay.gateId).not.toBe(v2.gateId);
      const details = await planDetails(target, v1.planId);
      expect(details.rounds).toHaveLength(2);
      expect(details.rounds.map(({ version }) => version)).toEqual([1, 2]);
      verifyRound(details.currentRound, 2, second);
      verifyRound((await getRound(target, v1.planId, 1)).round, 1, first);
      verifyRound((await getRound(target, v1.planId, 2)).round, 2, second);
      expect(details.plan.threadBindings).toEqual([
        "codex:codex_acct1", ...(method === "bindThread" ? ["ag_acct2"] : []), "antigravity:ag_acct2",
      ]);
      expect(details.plan.agentMeta).toMatchObject({ threadId: "ag_acct2", provider: "antigravity" });
      expect((await listPlans(target)).plans).toHaveLength(1);
    });
  }

  test("returns a decision recorded before the first waiter connects", async () => {
    const { target, root } = await fixture();
    const annotations = [{ text: "Looks good" }];
    for (const [index, feedback] of [undefined, "Ready"].entries()) {
      const gate = await openGate(target, root, `# Early ${index}\n`, { threadId: `early_${index}` });
      expect((await decide(target, gate, true, { feedback, annotations })).status).toBe(200);
      const stored = await sendHttpRequest(target, `${PLANNER}/gates/${gate.gateId}/wait`, {
        headers: gateAuth(target), signal: AbortSignal.timeout(250),
      });
      expect(stored.status).toBe(200);
      const decision = stored.json<GateDecision>();
      expect(decision).toMatchObject({
        gateId: gate.gateId, planId: gate.planId, approved: true, version: 1, annotations,
      });
      expect(decision.feedback).toBe(feedback);
    }
  });

  test("an HTTP caller without a thread ID does not inherit the Inbox starter's thread", async () => {
    const { root } = createRealGitRepoWithWorktrees(workspace, "proj");
    const target = await driver.startTarget(workspace, { env: { CODEX_THREAD_ID: "ambient_starter" } });
    const anonymous = await openGate(target, root, "# Anonymous\n");
    const explicit = await openGate(target, root, "# Explicit\n", { provider: "codex", threadId: "ambient_starter" });
    expect((await planDetails(target, anonymous.planId)).plan.threadBindings).toEqual([]);
    expect((await planDetails(target, explicit.planId)).plan.threadBindings).toEqual(["codex:ambient_starter"]);
    expect(anonymous.planId).not.toBe(explicit.planId);
  });
});

describe("8. Error resilience, restart persistence and sandbox guards", () => {
  test("rejects malformed requests, stays responsive and leaves the scratch Inbox untouched", async () => {
    const { target, root } = await fixture();
    const inbox = join(workspace.dataDir, "inbox");
    mkdirSync(inbox, { recursive: true });
    const sentinel = join(inbox, "s3-fixture.json");
    const original = Buffer.from('{"source":"inbox"}\n');
    writeFileSync(sentinel, original);
    const inboxHealth = (listener: BreakerTarget) =>
      read(listener, listener.inboxHealthPath ?? DEFAULT_INBOX_HEALTH_PATH);
    await inboxHealth(target);

    const oversized = JSON.stringify(openBody(root, "x".repeat(10 * 1024 * 1024)));
    expect(Buffer.byteLength(oversized)).toBeGreaterThan(10 * 1024 * 1024);
    for (const [rawBody, status] of [["{", 400], [oversized, 413]] as const) {
      const refused = await sendHttpRequest(target, `${PLANNER}/gates`, { method: "POST", headers: gateAuth(target), rawBody });
      expect(refused.status).toBe(status);
    }
    await read(target, `${PLANNER}/does-not-exist`, 404);
    expect((await listPlans(target)).plans).toHaveLength(0);

    const snapshot = Object.getOwnPropertyDescriptors(Object.prototype);
    const annotations = [
      { ["__proto__"]: { breakerPolluted: "yes" } },
      { constructor: { prototype: { breakerPolluted: "yes" } } },
    ];
    const keys = { ...annotations[0], ...annotations[1] };
    const gate = await openGate(target, root, "# Valid plan\n", keys);
    const prototypePatch = await sendHttpRequest(target, planPath(gate.planId), {
      method: "PATCH",
      // A valid body between 8 and 10 MiB catches a lowered cap as well.
      body: { title: "Kept fields", ...keys, padding: "x".repeat(9 * 1024 * 1024) },
    });
    expect(prototypePatch.status).toBe(200);
    const waiter = waitForGate(workspace, target, gate.gateId);
    await waiter.connected();
    expect((await decide(target, gate, true, { annotations })).status).toBe(200);
    const decision = await waiter.result;
    expect(decision.status).toBe(200);
    expect(decision.json<GateDecision>().annotations).toEqual(annotations);
    expect(({} as Record<string, unknown>).breakerPolluted).toBeUndefined();
    expect(Object.getOwnPropertyDescriptors(Object.prototype)).toEqual(snapshot);
    const startedAt = performance.now();
    const state = await health(target);
    expect(state).toMatchObject({ ok: true, openGates: 0 });
    expect(performance.now() - startedAt).toBeLessThan(50);
    const plans = await listPlans(target);
    expect(plans.plans).toMatchObject([{ id: gate.planId, title: "Kept fields" }]);
    for (const reply of [state, plans]) {
      expect(JSON.stringify(reply)).not.toContain("breakerPolluted");
    }
    await inboxHealth(target);

    const patch = await sendHttpRequest(target, planPath(gate.planId), {
      method: "PATCH", body: { title: "Planner write", pinned: true },
    });
    expect(patch.status).toBe(200);
    expect(readFileSync(sentinel)).toEqual(original);
    await target.stop();
    const restarted = await driver.startTarget(workspace);
    await inboxHealth(restarted);
    expect(readFileSync(sentinel)).toEqual(original);
  });

  test("retains plan metadata and bytes but closes pre-restart gates", async () => {
    const { target, root } = await fixture();
    const source = "# Persistent\n";
    const gate = await openGate(target, root, source);
    const patched = await sendHttpRequest(target, planPath(gate.planId), {
      method: "PATCH", body: { title: "Kept title", pinned: true },
    });
    expect(patched.status).toBe(200);
    expect((await health(target)).openGates).toBe(1);
    await target.stop();

    const restarted = await driver.startTarget(workspace);
    expect((await health(restarted)).openGates).toBe(0);
    const details = await planDetails(restarted, gate.planId);
    expect(details.plan).toMatchObject({
      id: gate.planId, title: "Kept title", pinned: true, activeGateId: null, status: "active", contentSha256: sha256(source),
    });
    expect(details.rounds).toHaveLength(1);
    verifyRound(details.currentRound, 1, source);
    verifyRound((await getRound(restarted, gate.planId, 1)).round, 1, source);
    const late = await decide(restarted, gate, true);
    expect([404, 409]).toContain(late.status);
    expect(typeof late.json<{ error: unknown }>().error).toBe("string");
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "starts Inbox even when Planner cannot write its stale gate reconciliation", async () => {
      const { target, root } = await fixture();
      const { planId, gateId } = await openGate(target, root, "# Read-only Planner\n");
      await target.stop();

      // The store rewrites plan.json atomically in this directory.
      const plannerDir = join(workspace.dataDir, "planner");
      const recordDir = join(plannerDir, "plans", planId);
      const modes = [plannerDir, recordDir].map((path) => [path, statSync(path).mode & 0o777] as const);
      const log = spyOn(console, "error").mockImplementation(() => {});
      try {
        for (const [path] of modes) chmodSync(path, 0o555);
        const restarted = await driver.startTarget(workspace);
        await read(restarted, restarted.inboxHealthPath ?? DEFAULT_INBOX_HEALTH_PATH);
        expect((await health(restarted)).openGates).toBe(0);
        expect((await planDetails(restarted, planId)).plan.activeGateId).toBe(gateId);
        expect(log).toHaveBeenCalledWith("Asis planner could not reconcile stale gates", expect.objectContaining({ code: "EACCES" }));
      } finally {
        log.mockRestore();
        for (const [path, mode] of modes) chmodSync(path, mode);
      }
    },
  );

  test("refuses actual Asis directories and both reserved ports before I/O", async () => {
    const home = accountHome();
    expect(home).not.toBeNull();
    for (const path of [join(home!, ".local/share/asis"), join(home!, ".local/state/asis"), join(home!, ".plannotator")]) {
      expect(() => refuseRealDataDir(path, "Planner test")).toThrow("real Plannotator data directory");
    }
    const original = process.env.ASIS_DATA_DIR;
    process.env.ASIS_DATA_DIR = join(home!, ".local/share/asis");
    try {
      await expect(driver.startTarget(workspace)).rejects.toThrow("real Plannotator data directory");
    } finally {
      if (original === undefined) delete process.env.ASIS_DATA_DIR;
      else process.env.ASIS_DATA_DIR = original;
    }
    for (const port of [45283, 59812]) {
      expect(() => assertBreakerPort(port)).toThrow(`refused port ${port}`);
      expect(() => sendHttpRequest({ port, token: "fixture" }, `${PLANNER}/health`)).toThrow(`refused port ${port}`);
    }
  });
});
