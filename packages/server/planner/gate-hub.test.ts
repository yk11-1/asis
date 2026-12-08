import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGateHub } from "./gate-hub";
import { createPlannerStore } from "./store.ts";

const hubs: ReturnType<typeof createGateHub>[] = [];
const roots: string[] = [];
afterEach(() => {
  for (const hub of hubs.splice(0)) hub.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function setup() {
  const hub = createGateHub({ resolvedRetentionMs: 1000 });
  hubs.push(hub);
  const dataDir = mkdtempSync(join(tmpdir(), "asis-planner-gates-"));
  roots.push(dataDir);
  const store = createPlannerStore({ dataDir });
  const addPlan = (id: string, markdown = "# Plan") => store.upsertPlanRound({ cwd: dataDir, explicitPlanId: id, markdown });
  async function open(planId: string) {
    const { plan } = await addPlan(planId);
    const gate = hub.openGate({ planId: plan.id, version: plan.version });
    await store.setActiveGate(plan.id, gate.gateId, "waiting");
    return gate;
  }
  return { hub, store, addPlan, open };
}

test("a decision before wait is retained with its exact annotations and feedback", async () => {
  const { hub, store, open } = await setup();
  const gate = await open("before-wait");
  expect(gate.gateId).toMatch(/^[a-f0-9]{32}$/);
  expect(Object.isFrozen(gate)).toBe(true);
  const payload = { approved: true, feedback: "Proceed", annotations: [{ note: "A" }], expectedVersion: 1 };
  expect((await hub.resolveGate(gate.gateId, payload, store)).ok).toBe(true);
  expect(await hub.waitForGate(gate.gateId, AbortSignal.abort(), () => {})).toEqual({
    ok: true, result: { gateId: gate.gateId, planId: gate.planId, version: 1, approved: true, feedback: payload.feedback, annotations: payload.annotations },
  });
  expect(hub.openCount()).toBe(0);
});

test("three live waiters get only their own outcomes and a duplicate waiter cannot orphan them", async () => {
  const { hub, store, open } = await setup();
  const gates = await Promise.all(["one", "two", "three"].map(open));
  const delivered: string[] = [];
  const waiters = gates.map(({ gateId }) => hub.waitForGate(gateId, new AbortController().signal, () => {}).then((result) => {
    delivered.push(gateId);
    return result;
  }));
  expect(await hub.waitForGate(gates[1].gateId, AbortSignal.abort(), () => { throw new Error("duplicate orphaned"); })).toEqual({
    ok: false, error: "gate_waiter_active", status: 409, gateStatus: "waiting",
  });
  expect((await hub.resolveGate(gates[1].gateId, { approved: false, expectedVersion: 1 }, store)).ok).toBe(true);
  expect(await waiters[1]).toMatchObject({ ok: true, result: { planId: gates[1].planId, approved: false } });
  expect(delivered).toEqual([gates[1].gateId]);
  expect(hub.openCount()).toBe(2);
  hub.stop();
  expect(await waiters[0]).toMatchObject({ error: "gate_closed", gateStatus: "cancelled" });
  expect(await waiters[2]).toMatchObject({ error: "gate_closed", gateStatus: "cancelled" });
});

test("a version conflict preserves the waiter and refuses cross-version resolution on an old gate", async () => {
  const { hub, store, open, addPlan } = await setup();
  const v1Gate = await open("revision");
  const v1Wait = hub.waitForGate(v1Gate.gateId, new AbortController().signal, () => {});
  const { plan: v2Plan } = await addPlan("revision", "# Revision two");
  expect(await hub.resolveGate(v1Gate.gateId, { approved: true, expectedVersion: 1 }, store)).toMatchObject({
    ok: false, status: 409, error: "version_conflict", expectedVersion: 1,
    currentVersion: 2, currentRound: { content: "# Revision two" },
  });
  // A v1 gate must never be resolved with expectedVersion: 2.
  expect(await hub.resolveGate(v1Gate.gateId, { approved: true, expectedVersion: 2 }, store)).toMatchObject({
    ok: false, status: 409, error: "version_conflict", expectedVersion: 2,
    currentVersion: 2, currentRound: { content: "# Revision two" },
  });
  expect(hub.openCount()).toBe(1);

  // Opening a v2 gate supersedes the v1 gate atomically so |openGates(planId)| <= 1.
  const v2Gate = hub.openGate({ planId: v2Plan.id, version: v2Plan.version });
  await store.setActiveGate(v2Plan.id, v2Gate.gateId, "waiting");
  expect(hub.openCount()).toBe(1);
  expect(await v1Wait).toEqual({ ok: false, status: 409, error: "gate_superseded", gateStatus: "superseded" });
  expect(hub.openCount()).toBe(1);

  // Deciding on the superseded v1 gate returns gate_superseded with current plan & round.
  expect(await hub.resolveGate(v1Gate.gateId, { approved: true, expectedVersion: 1 }, store)).toMatchObject({
    ok: false, status: 409, error: "gate_superseded", gateStatus: "superseded",
    expectedVersion: 1, currentVersion: 2, currentRound: { content: "# Revision two" },
  });

  const v2Wait = hub.waitForGate(v2Gate.gateId, new AbortController().signal, () => {});
  expect(await hub.resolveGate(v2Gate.gateId, { approved: true, expectedVersion: 1 }, store)).toMatchObject({
    ok: false, status: 409, error: "version_conflict", expectedVersion: 1,
    currentVersion: 2, currentRound: { content: "# Revision two" },
  });
  expect(await hub.resolveGate(v2Gate.gateId, { approved: true, expectedVersion: 2 }, store)).toMatchObject({
    ok: true, gate: { version: 2, status: "approved" },
  });
  expect(await v2Wait).toMatchObject({ ok: true, result: { version: 2, approved: true } });
});

test("concurrent decisions call applyDecision exactly once", async () => {
  const { hub, store, open } = await setup();
  const { gateId } = await open("double");
  const apply = spyOn(store, "applyDecision");
  const results = await Promise.all([
    hub.resolveGate(gateId, { approved: true, expectedVersion: 1 }, store),
    hub.resolveGate(gateId, { approved: false, expectedVersion: 1 }, store),
  ]);
  expect(results[0]).toMatchObject({ ok: true, result: { approved: true } });
  expect(results[1]).toEqual({ ok: false, status: 409, error: "decision_in_progress", gateStatus: "waiting" });
  expect(apply).toHaveBeenCalledTimes(1);
});

test("aborts, decisions and stop detach wait listeners immediately", async () => {
  const { hub, store, open } = await setup();
  for (const action of ["abort", "approve", "stop"] as const) {
    const { gateId } = await open(action);
    const controller = new AbortController();
    const add = spyOn(controller.signal, "addEventListener");
    const remove = spyOn(controller.signal, "removeEventListener");
    const orphaned: string[] = [];
    const wait = hub.waitForGate(gateId, controller.signal, (gate) => {
      orphaned.push(gate.gateId);
      expect(gate.status).toBe("orphaned");
    });

    if (action === "abort") {
      controller.abort();
      expect(await wait).toEqual({ ok: false, status: 499, error: "gate_orphaned", gateStatus: "orphaned" });
      expect(await hub.resolveGate(gateId, { approved: true, expectedVersion: 1 }, store)).toMatchObject({ gateStatus: "orphaned" });
    } else if (action === "approve") {
      await hub.resolveGate(gateId, { approved: true, expectedVersion: 1 }, store);
      expect(await wait).toMatchObject({ ok: true });
    } else {
      hub.stop();
      expect(await wait).toMatchObject({ error: "gate_closed", gateStatus: "cancelled" });
    }
    expect(add).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls).toEqual([["abort", add.mock.calls[0][1]]]);
    expect(orphaned).toEqual(action === "abort" ? [gateId] : []);
  }
  expect(hub.openCount()).toBe(0);
});

for (const expectedVersion of [1, 2]) {
  test(`abort during applyDecision respects the store result (expected version ${expectedVersion})`, async () => {
    const { hub, store, open } = await setup();
    const { gateId, planId } = await open("abort-during-write");
    const controller = new AbortController();
    const orphaned: string[] = [];
    const wait = hub.waitForGate(gateId, controller.signal, async (gate) => {
      await store.setActiveGate(gate.planId, null, "active");
      orphaned.push(gate.gateId);
    });
    const decision = await hub.resolveGate(gateId, { approved: true, expectedVersion }, {
      async getPlan(id) {
        if (expectedVersion !== 1) {
          controller.abort();
          expect(orphaned).toEqual([]);
        }
        return store.getPlan(id);
      },
      async applyDecision(input) {
        controller.abort();
        expect(orphaned).toEqual([]);
        return store.applyDecision(input);
      },
    });
    if (expectedVersion === 1) {
      expect(decision).toMatchObject({ ok: true, gate: { status: "approved", version: 1 } });
      expect(await wait).toMatchObject({ ok: true, result: { approved: true } });
      expect(await store.getPlan(planId)).toMatchObject({ plan: { status: "approved", activeGateId: null } });
      expect(orphaned).toEqual([]);
    } else {
      expect(decision).toMatchObject({ error: "version_conflict" });
      expect(await wait).toMatchObject({ error: "gate_orphaned" });
      expect(await store.getPlan(planId)).toMatchObject({ plan: { status: "active", activeGateId: null } });
      expect(orphaned).toEqual([gateId]);
    }
  });
}

test("a gate without a waiter or decision expires and runs orphan cleanup", async () => {
  const hub = createGateHub({ unattachedTimeoutMs: 30 });
  hubs.push(hub);
  const { promise, resolve } = Promise.withResolvers<{ status: string; gateId: string }>();
  const { gateId } = hub.openGate({ planId: "unattached", version: 1 }, resolve);
  expect(await promise).toMatchObject({ gateId, status: "orphaned" });
  expect(hub.openCount()).toBe(0);
});

test("an already-aborted waiter is orphaned and expired by the retention timer", async () => {
  const hub = createGateHub({ resolvedRetentionMs: 10 });
  hubs.push(hub);
  const { gateId } = hub.openGate({ planId: "expired", version: 1 });
  const orphaned: string[] = [];
  expect(await hub.waitForGate(gateId, AbortSignal.abort(), (gate) => { orphaned.push(gate.gateId); })).toMatchObject({ error: "gate_orphaned" });
  expect(orphaned).toEqual([gateId]);
  await Bun.sleep(30);
  expect(await hub.waitForGate(gateId, AbortSignal.abort(), () => {})).toMatchObject({ error: "gate_not_found" });
});

test("supersedeGatesForPlan closes waiting gates for that plan without affecting others", async () => {
  const { hub, open } = await setup();
  const a = await open("plan-a");
  const b = await open("plan-b");
  const waitA = hub.waitForGate(a.gateId, new AbortController().signal, () => {});
  const superseded = hub.supersedeGatesForPlan(a.planId);
  expect(superseded).toHaveLength(1);
  expect(superseded[0]).toMatchObject({ gateId: a.gateId, status: "superseded" });
  expect(await waitA).toEqual({ ok: false, status: 409, error: "gate_superseded", gateStatus: "superseded" });
  expect(hub.isOpen(b.gateId)).toBe(true);
  expect(hub.openCount()).toBe(1);
});

test("resolveGate preserves optional feedbackRef and formattedFeedback for gate CLI delivery", async () => {
  const { hub, store, open } = await setup();
  const opened = await open("gate-contract");
  const waiting = hub.waitForGate(opened.gateId, new AbortController().signal, () => {});
  const resolved = await hub.resolveGate(opened.gateId, {
    approved: false,
    expectedVersion: 1,
    feedback: "Raw comment",
    feedbackRef: "pfb_abc123",
    formattedFeedback: "[Asis Feedback ...] (pfb_abc123)\n\nRaw comment",
  }, store);
  expect(resolved).toMatchObject({ ok: true, result: { feedback: "Raw comment", feedbackRef: "pfb_abc123" } });
  expect(await waiting).toEqual({
    ok: true,
    result: {
      gateId: opened.gateId,
      planId: opened.planId,
      version: 1,
      approved: false,
      feedback: "Raw comment",
      feedbackRef: "pfb_abc123",
      formattedFeedback: "[Asis Feedback ...] (pfb_abc123)\n\nRaw comment",
    },
  });
});

test("chunked wait returns pending without orphaning and subsequent wait delivers decision", async () => {
  const hub = createGateHub({ resolvedRetentionMs: 1000, reconnectTimeoutMs: 500 });
  hubs.push(hub);
  const dataDir = mkdtempSync(join(tmpdir(), "asis-planner-gates-"));
  roots.push(dataDir);
  const store = createPlannerStore({ dataDir });
  const { plan } = await store.upsertPlanRound({ cwd: dataDir, explicitPlanId: "chunk-pending", markdown: "# Plan" });
  const orphaned: string[] = [];
  const gate = hub.openGate({ planId: plan.id, version: plan.version }, (g) => { orphaned.push(g.gateId); });
  await store.setActiveGate(plan.id, gate.gateId, "waiting");

  const first = await hub.waitForGate(gate.gateId, new AbortController().signal, (g) => { orphaned.push(g.gateId); }, { waitMs: 20 });
  expect(first).toEqual({ ok: true, pending: true, gateId: gate.gateId, planId: gate.planId, version: 1 });
  expect(hub.isOpen(gate.gateId)).toBe(true);
  expect(hub.openCount()).toBe(1);
  expect(orphaned).toEqual([]);

  const second = hub.waitForGate(gate.gateId, new AbortController().signal, (g) => { orphaned.push(g.gateId); }, { waitMs: 500 });
  expect((await hub.resolveGate(gate.gateId, { approved: true, expectedVersion: 1, feedback: "After chunk" }, store)).ok).toBe(true);
  expect(await second).toEqual({
    ok: true,
    result: { gateId: gate.gateId, planId: gate.planId, version: 1, approved: true, feedback: "After chunk" },
  });
  expect(orphaned).toEqual([]);
  expect(hub.openCount()).toBe(0);
});

test("decision arriving in the inter-chunk gap is retained for the next waitForGate", async () => {
  const hub = createGateHub({ resolvedRetentionMs: 1000, reconnectTimeoutMs: 500 });
  hubs.push(hub);
  const dataDir = mkdtempSync(join(tmpdir(), "asis-planner-gates-"));
  roots.push(dataDir);
  const store = createPlannerStore({ dataDir });
  const { plan } = await store.upsertPlanRound({ cwd: dataDir, explicitPlanId: "chunk-gap", markdown: "# Plan" });
  const orphaned: string[] = [];
  const gate = hub.openGate({ planId: plan.id, version: plan.version });
  await store.setActiveGate(plan.id, gate.gateId, "waiting");

  expect(await hub.waitForGate(gate.gateId, new AbortController().signal, (g) => { orphaned.push(g.gateId); }, { waitMs: 15 })).toEqual({
    ok: true, pending: true, gateId: gate.gateId, planId: gate.planId, version: 1,
  });
  expect((await hub.resolveGate(gate.gateId, { approved: false, expectedVersion: 1, feedback: "Gap decision" }, store)).ok).toBe(true);
  expect(await hub.waitForGate(gate.gateId, new AbortController().signal, (g) => { orphaned.push(g.gateId); }, { waitMs: 15 })).toEqual({
    ok: true,
    result: { gateId: gate.gateId, planId: gate.planId, version: 1, approved: false, feedback: "Gap decision" },
  });
  expect(orphaned).toEqual([]);
});

test("abandoned client that never reconnects after pending orphans after reconnectTimeoutMs", async () => {
  const hub = createGateHub({ unattachedTimeoutMs: 5_000, reconnectTimeoutMs: 25 });
  hubs.push(hub);
  const { promise, resolve } = Promise.withResolvers<{ status: string; gateId: string }>();
  const gate = hub.openGate({ planId: "abandoned-chunk", version: 1 }, resolve);

  expect(await hub.waitForGate(gate.gateId, new AbortController().signal, resolve, { waitMs: 15 })).toEqual({
    ok: true, pending: true, gateId: gate.gateId, planId: gate.planId, version: 1,
  });
  expect(hub.isOpen(gate.gateId)).toBe(true);
  expect(await promise).toMatchObject({ gateId: gate.gateId, status: "orphaned" });
  expect(hub.isOpen(gate.gateId)).toBe(false);
  expect(hub.openCount()).toBe(0);
});

test("abort mid-chunk orphans immediately and detaches listeners", async () => {
  const hub = createGateHub({ resolvedRetentionMs: 1000, reconnectTimeoutMs: 500 });
  hubs.push(hub);
  const gate = hub.openGate({ planId: "mid-chunk-abort", version: 1 });
  const controller = new AbortController();
  const add = spyOn(controller.signal, "addEventListener");
  const remove = spyOn(controller.signal, "removeEventListener");
  const orphaned: string[] = [];

  const wait = hub.waitForGate(gate.gateId, controller.signal, (g) => { orphaned.push(g.gateId); }, { waitMs: 5_000 });
  controller.abort();
  expect(await wait).toEqual({ ok: false, status: 499, error: "gate_orphaned", gateStatus: "orphaned" });
  expect(orphaned).toEqual([gate.gateId]);
  expect(hub.openCount()).toBe(0);
  expect(add).toHaveBeenCalledTimes(1);
  expect(remove.mock.calls).toEqual([["abort", add.mock.calls[0][1]]]);
});

test("chunk timeout while resolving does not orphan and next waitForGate receives stored result", async () => {
  const hub = createGateHub({ resolvedRetentionMs: 1000, reconnectTimeoutMs: 10 });
  hubs.push(hub);
  const dataDir = mkdtempSync(join(tmpdir(), "asis-planner-gates-"));
  roots.push(dataDir);
  const store = createPlannerStore({ dataDir });
  const { plan } = await store.upsertPlanRound({ cwd: dataDir, explicitPlanId: "chunk-resolving", markdown: "# Plan" });
  const gate = hub.openGate({ planId: plan.id, version: plan.version });
  await store.setActiveGate(plan.id, gate.gateId, "waiting");

  const orphaned: string[] = [];
  const applyStarted = Promise.withResolvers<void>();
  const releaseApply = Promise.withResolvers<void>();

  const wait1 = hub.waitForGate(gate.gateId, new AbortController().signal, (g) => { orphaned.push(g.gateId); }, { waitMs: 15 });
  const resolving = hub.resolveGate(gate.gateId, { approved: true, expectedVersion: 1, feedback: "Slow write" }, {
    async applyDecision(input) {
      applyStarted.resolve();
      await releaseApply.promise;
      return store.applyDecision(input);
    },
  });

  await applyStarted.promise;
  expect(await wait1).toEqual({ ok: true, pending: true, gateId: gate.gateId, planId: gate.planId, version: 1 });
  // Let reconnectTimeoutMs elapse while applyDecision is still in flight.
  await Bun.sleep(25);
  expect(orphaned).toEqual([]);
  expect(hub.isOpen(gate.gateId)).toBe(true);

  releaseApply.resolve();
  expect(await resolving).toMatchObject({ ok: true, gate: { status: "approved" } });
  expect(orphaned).toEqual([]);
  expect(await hub.waitForGate(gate.gateId, new AbortController().signal, (g) => { orphaned.push(g.gateId); }, { waitMs: 15 })).toEqual({
    ok: true,
    result: { gateId: gate.gateId, planId: gate.planId, version: 1, approved: true, feedback: "Slow write" },
  });
  expect(orphaned).toEqual([]);
});
