import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  PLANNER, connectPlannerSse, createBreakerWorkspace, getActiveBreakerDriver,
  createRealGitRepoWithWorktrees, gateAuth, sendHttpRequest, sha256, waitForGate,
  type BreakerTarget, type GateDecision, type GateReceipt, type PlannerHealth, type PlanRecord, type RoundRecord,
} from "../packages/server/planner/breaker/harness";

async function expectJson<T>(
  target: BreakerTarget, path: string, status: number, options?: Parameters<typeof sendHttpRequest>[2],
) {
  const reply = await sendHttpRequest(target, path, options);
  assert.equal(reply.status, status, `${options?.method ?? "GET"} ${path}`);
  return reply.json<T>();
}

async function run() {
  const driver = getActiveBreakerDriver();
  const runId = randomUUID();
  const workspace = createBreakerWorkspace();
  try {
    const bytes = readFileSync(resolve(import.meta.dir, "../README.md"));
    const digest = sha256(bytes);
    const { root } = createRealGitRepoWithWorktrees(workspace, `_canary/${runId}/planner-canary`);
    const file = "README.md";
    const dotenvFixture = "S3_CANARY=generated_fixture\n";
    writeFileSync(join(root, file), bytes);
    writeFileSync(join(root, ".env"), dotenvFixture);

    const target = await driver.startTarget(workspace);
    async function verifyHealth(listener: BreakerTarget, openGates: number, sseClients: number) {
      const state = await expectJson<PlannerHealth>(listener, `${PLANNER}/health`, 200);
      assert.deepEqual(
        [state.ok, state.mode, state.plannerVersion, state.openGates, state.sseClients],
        [true, "unified", 1, openGates, sseClients],
      );
    }
    await verifyHealth(target, 0, 0);
    const sse = await connectPlannerSse(workspace, target);
    const ready = await sse.waitFor("ready");

    const submittedAt = performance.now();
    const gate = await expectJson<GateReceipt>(target, `${PLANNER}/gates`, 201, {
      method: "POST", headers: gateAuth(target),
      body: { cwd: root, filePath: file, markdown: bytes.toString("utf8"), threadId: runId, provider: "codex" },
    });
    const planPath = `${PLANNER}/plans/${gate.planId}`;
    const gatePath = `${PLANNER}/gates/${gate.gateId}`;
    assert.equal(gate.version, 1);
    assert.equal(typeof gate.projectId, "string");
    assert.ok(gate.projectId.trim());
    assert.equal(gate.projectName, basename(root));
    assert.equal(gate.isNewVersion, true);
    await verifyHealth(target, 1, 1);
    const waiter = waitForGate(workspace, target, gate.gateId);
    await waiter.connected();
    await sse.waitFor("plan.upserted", (event) => event.data.plan?.id === gate.planId);
    const opened = await sse.waitFor("gate.opened", (event) => event.data.gate?.gateId === gate.gateId);

    async function verifyStoredBytes(listener: BreakerTarget) {
      const { plan, currentRound, rounds } = await expectJson<{
        plan: PlanRecord; currentRound: RoundRecord; rounds: Omit<RoundRecord, "content">[];
      }>(listener, planPath, 200);
      assert.equal(plan.projectId, gate.projectId);
      assert.equal(plan.projectName, gate.projectName);
      assert.deepEqual(plan.threadBindings, [`codex:${runId}`]);
      assert.equal(currentRound.contentSha256, digest);
      assert.equal(sha256(currentRound.content), digest);
      assert.equal(rounds.length, 1);
      assert.equal("content" in rounds[0], false);
      assert.equal("markdown" in rounds[0], false);
      const { round } = await expectJson<{ round: RoundRecord }>(listener, `${planPath}/rounds/1`, 200);
      assert.equal(round.contentSha256, digest);
      assert.equal(sha256(round.content), digest);
      const doc = await expectJson<{ resolvedPath: string; content: string }>(listener, `${planPath}/doc?path=${file}`, 200);
      assert.equal(doc.resolvedPath, join(root, file));
      assert.equal(sha256(doc.content), digest);
    }
    await verifyStoredBytes(target);
    const forbidden = await sendHttpRequest(target, `${planPath}/doc?path=.env`);
    assert.equal(forbidden.status, 403);
    assert.ok(!forbidden.text.includes(dotenvFixture.trim()));
    assert.ok(!Object.hasOwn(forbidden.json<object>(), "content"));

    const title = `Canary ${runId}`;
    const patch = await expectJson<{ plan: PlanRecord }>(target, planPath, 200, {
      method: "PATCH", body: { title, pinned: true },
    });
    assert.equal(patch.plan.title, title);
    assert.equal(patch.plan.pinned, true);
    await sse.waitFor("plan.updated", (event) => event.data.plan?.id === gate.planId);
    const result = await expectJson<{ ok: boolean; gateId: string; approved: boolean }>(target, `${gatePath}/decision`, 200, {
      method: "POST", body: { expectedVersion: 1, approved: true },
    });
    assert.deepEqual([result.ok, result.gateId, result.approved], [true, gate.gateId, true]);
    const waited = await waiter.result;
    assert.equal(waited.status, 200);
    const decision = waited.json<GateDecision>();
    assert.deepEqual([decision.gateId, decision.planId, decision.version, decision.approved], [gate.gateId, gate.planId, 1, true]);
    assert.equal(decision.feedback, undefined);
    await sse.waitFor("gate.resolved", (event) => event.data.gate?.gateId === gate.gateId);

    await sse.close();
    await target.stop();
    const restarted = await driver.startTarget(workspace);
    await verifyHealth(restarted, 0, 0);
    await verifyStoredBytes(restarted);
    const { plan } = await expectJson<{ plan: PlanRecord }>(restarted, planPath, 200);
    assert.equal(plan.title, title);
    assert.equal(plan.pinned, true);

    return {
      target: driver.name,
      sha256: digest,
      latencyMs: {
        ready: Number(ready.latencyMs.toFixed(2)),
        gateOpened: Number((opened.receivedAt - submittedAt).toFixed(2)),
      },
      events: sse.events.map((event) => event.type),
    };
  } finally {
    await workspace.close();
    assert.ok(!existsSync(workspace.root), "Canary workspace still exists");
  }
}

console.log(JSON.stringify({ ...await run(), cleanup: true }));
