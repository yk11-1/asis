import { afterEach, expect, test } from "bun:test";
import { EMBED_MAX_BYTES, EMBED_RESPONSE_CSP, EMBED_SANDBOX, embedIdFromUrl } from "@plannotator/core/html-embed";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer, type InboxServer } from "../inbox";
import { createT3ReachabilityCache, type PlannerT3LocalLike } from "./feedback.ts";
import type { PlannerStoreLike } from "./types.ts";
import type { OpenedPlannerGate } from "./client";
import { createGateHub } from "./gate-hub";
import { createPlannerStore } from "./store.ts";
import { createPlannerRouter } from "./router";
import { createPlannerSseHub } from "./sse";
import { DEFAULT_PLANNER_PORT, resolveUnifiedPreferredPort } from "./unified-hook";

const roots: string[] = [];
const servers: InboxServer[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeRoot() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "asis-planner-http-")));
  roots.push(root);
  return root;
}

async function fixture(root = makeRoot(), plannerStore?: PlannerStoreLike, plannerT3Local?: PlannerT3LocalLike) {
  const inbox = await startInboxServer({
    dataDir: root,
    port: 0,
    binaryPath: null,
    phones: false,
    plannerStore,
    plannerT3Local,
  });
  servers.push(inbox);
  const origin = `http://127.0.0.1:${inbox.port}`;
  const request = (path: string, options?: RequestInit) => fetch(origin + "/api/planner" + path, options);
  const token = { Authorization: `Bearer ${inbox.registry.token}` };
  const post = (path: string, data: unknown, headers = {}) => request(path, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(data),
  });
  const open = async (planId: string, markdown = "# Original") => {
    const response = await post("/gates", { explicitPlanId: planId, cwd: root, markdown }, token);
    expect(response.status).toBe(201);
    return await response.json() as OpenedPlannerGate;
  };
  const room = (gateId: string) => `/gates/${gateId}`;
  const wait = (gateId: string, signal?: AbortSignal) => request(`${room(gateId)}/wait`, { headers: token, signal });
  const decide = (gateId: string, payload: { approved: boolean; expectedVersion: number; feedback?: string; annotations?: unknown[] }) =>
    post(`${room(gateId)}/decision`, payload);
  const health = async () => await (await request("/health")).json() as { openGates: number; sseClients: number };
  return { inbox, root, origin, request, post, open, wait, decide, token, health };
}

test("Planner embeds require a local writer and stay scoped to the round and server instance", async () => {
  const { inbox, root, request, post, open, token } = await fixture();
  const html = "<p>Planner chart</p><script>const chart = true</script>";
  const first = await open("embed-plan");
  const second = await open("other-embed-plan");
  const scope = (id: string, version = 1) => `/${encodeURIComponent(id)}/${version}`;
  const registration = "/embeds" + scope(first.planId);
  const browser = { "Sec-Fetch-Site": "same-origin" };
  expect((await post(registration, { html })).status).toBe(401);
  expect((await post(registration, { html }, { ...token, Origin: "null" })).status).toBe(403);
  expect((await post(registration, { html }, { ...token, "X-Forwarded-For": "192.0.2.5" })).status).toBe(403);
  expect((await post("/embeds" + scope(first.planId, 2), { html }, browser)).status).toBe(404);
  expect((await post(registration, { html: "x".repeat(EMBED_MAX_BYTES + 1) }, browser)).status).toBe(413);
  const registered = await post(registration, { html }, browser);
  expect(registered.status).toBe(200);
  const { url } = await registered.json() as { url: string };
  const framePath = url.slice("/api/planner".length);
  const frame = await request(framePath);
  expect(frame.status).toBe(200);
  expect(frame.headers.get("Content-Security-Policy")).toBe(EMBED_RESPONSE_CSP);
  expect(EMBED_RESPONSE_CSP).toContain(`sandbox ${EMBED_SANDBOX}`);
  expect(frame.headers.get("Cache-Control")).toBe("no-store");
  expect(await frame.text()).toContain(html);
  expect((await request(framePath, { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(403);
  expect((await request(framePath + "?slide=2")).status).toBe(200);
  expect((await request(framePath.replace(scope(first.planId), scope(second.planId)))).status).toBe(404);

  const annotationRegistration = await post("/embed-pages" + scope(first.planId), { html }, token);
  expect(annotationRegistration.status).toBe(200);
  const annotationUrl = (await annotationRegistration.json() as { url: string }).url;
  const annotationFrame = await request(annotationUrl.slice("/api/planner".length));
  expect(annotationFrame.headers.get("Content-Security-Policy")).toBe(EMBED_RESPONSE_CSP);
  expect(await annotationFrame.text()).toBe(html);

  inbox.stop();
  const restarted = await fixture(root);
  expect((await restarted.request(framePath)).status).toBe(404);
  const registeredAgain = await restarted.post(registration, { html }, browser);
  const nextUrl = (await registeredAgain.json() as { url: string }).url;
  expect(nextUrl).not.toBe(url);
  expect(embedIdFromUrl(nextUrl)).not.toBeNull();
  expect(embedIdFromUrl(nextUrl)).toBe(embedIdFromUrl(url));
});

async function connectSse(request: Awaited<ReturnType<typeof fixture>>["request"]) {
  const response = await request("/events", { signal: AbortSignal.timeout(2000) });
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("text/event-stream; charset=utf-8");
  expect(response.headers.get("Cache-Control")).toBe("no-cache, no-transform");
  expect(response.headers.get("X-Accel-Buffering")).toBe("no");
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  return {
    reader,
    async next(kind: string) {
      while (!pending.includes("\n\n")) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`SSE ended before ${kind}`);
        pending += decoder.decode(value, { stream: true });
      }
      const end = pending.indexOf("\n\n");
      const [event, data] = pending.slice(0, end).split("\n");
      pending = pending.slice(end + 2);
      expect(event).toBe(`event: ${kind}`);
      return JSON.parse(data.slice("data: ".length)) as Record<string, unknown>;
    },
  };
}

function rawGet(port: number, host: string, path = "/api/planner/health", headers = ""): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let raw = "";
    socket.setTimeout(1000, () => socket.destroy(new Error("GET timed out")));
    socket.setEncoding("utf8");
    socket.on("data", (data) => { raw += data; });
    socket.on("error", reject);
    socket.on("end", () => resolve({ status: Number(raw.split(" ")[1]), body: raw.split("\r\n\r\n")[1] }));
    socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n${headers}\r\n`);
  });
}

test("all planner reads and writes round-trip a real Markdown document with matching SHA-256", async () => {
  const { inbox, root, request, open, wait, decide, health, origin } = await fixture();
  const doc = join(root, "plan.md");
  const markdown = await Bun.file(new URL("../../../README.md", import.meta.url)).text();
  writeFileSync(doc, markdown);
  const digest = (input: string) => createHash("sha256").update(input).digest("hex");
  const sse = await connectSse(request);
  expect(await sse.next("ready")).toMatchObject({ ok: true, plannerVersion: 1 });
  expect(await (await request("/health")).json()).toMatchObject({
    ok: true, mode: "unified", plannerVersion: 1, port: inbox.port, pid: process.pid, sseClients: 1, openGates: 0,
  });
  expect(await (await request("/projects")).json()).toEqual({ projects: [] });

  let sent = performance.now();
  const gate = await open("plan-with-spaces", await Bun.file(doc).text());
  expect(gate.url).toBe(`http://asis.localhost:${inbox.port}/?plan=${gate.planId}`);
  expect(await sse.next("plan.upserted")).toMatchObject({ isNewVersion: true, plan: { activeGateId: gate.gateId } });
  expect(await sse.next("gate.opened")).toMatchObject({ gate: { gateId: gate.gateId, status: "waiting" } });
  expect(performance.now() - sent).toBeLessThan(100);

  expect(await (await request("/projects")).json()).toMatchObject({ projects: [{ id: gate.projectId, planCount: 1, waitingCount: 1 }] });
  expect(await (await request(`/plans?status=waiting&projectId=${gate.projectId}`)).json()).toMatchObject({ plans: [{ id: gate.planId }] });
  expect(await (await request("/plans?status=active")).json()).toEqual({ plans: [] });
  expect((await request("/plans?status=bogus")).status).toBe(400);

  const planPath = `/plans/${encodeURIComponent(gate.planId)}`;
  const info = await (await request(planPath)).json() as {
    currentRound: { content: string; contentSha256: string };
    rounds: unknown[];
  };
  expect(digest(info.currentRound.content)).toBe(digest(markdown));
  expect(info.currentRound.contentSha256).toBe(digest(markdown));
  expect(info.rounds).toMatchObject([{ version: 1, contentSha256: digest(markdown) }]);
  expect(info.rounds[0]).not.toHaveProperty("content");
  expect(await (await request(`${planPath}/rounds/1`)).json()).toMatchObject({ round: { content: markdown, version: 1 } });
  expect((await request(`${planPath}/rounds/-1`)).status).toBe(400);
  expect((await request(`${planPath}/rounds/2`)).status).toBe(404);
  expect((await request("/plans/missing")).status).toBe(404);
  expect(await (await request(`${planPath}/doc?path=plan.md`)).json()).toEqual({ resolvedPath: doc, content: markdown });
  expect((await request(`${planPath}/doc`)).status).toBe(400);
  expect((await request(`${planPath}/doc?path=../outside`)).status).toBe(403);
  expect((await request(`${planPath}/doc?path=missing.md`)).status).toBe(404);
  const optional = await request(`${planPath}/doc?path=missing.md&optional=1`);
  expect(optional.status).toBe(200);
  expect(await optional.json()).toEqual({ exists: false, content: null });
  expect((await request(`${planPath}/doc?path=../outside&optional=1`)).status).toBe(403);

  sent = performance.now();
  const unauthBind = await request(planPath, {
    method: "PATCH", headers: { Origin: origin, "Sec-Fetch-Site": "same-origin" },
    body: JSON.stringify({ bindThread: "thread_42" }),
  });
  expect(unauthBind.status).toBe(401);
  const patch = await request(planPath, {
    method: "PATCH", headers: { Origin: origin, "Sec-Fetch-Site": "same-origin", Authorization: `Bearer ${inbox.registry.token}` },
    body: JSON.stringify({ title: "Renamed", pinned: true, bindThread: "thread_42" }),
  });
  expect(patch.status).toBe(200);
  expect(await patch.json()).toMatchObject({ plan: { title: "Renamed", pinned: true, threadBindings: expect.arrayContaining(["thread_42"]), latestThreadBinding: "thread_42" } });
  expect(await sse.next("plan.updated")).toMatchObject({ plan: { title: "Renamed" } });
  expect(performance.now() - sent).toBeLessThan(100);

  sent = performance.now();
  const payload = { approved: false, expectedVersion: gate.version, feedback: "Tighten this", annotations: ["one"] };
  const decision = await decide(gate.gateId, payload);
  expect(decision.status).toBe(200);
  expect(await sse.next("gate.resolved")).toMatchObject({ gate: { gateId: gate.gateId, status: "feedback" } });
  expect(performance.now() - sent).toBeLessThan(100);
  expect(await (await wait(gate.gateId)).json()).toEqual({
    gateId: gate.gateId, planId: gate.planId, approved: false, version: 1, feedback: "Tighten this", annotations: ["one"],
  });
  expect((await health()).openGates).toBe(0);

  inbox.stop();
  const ended = await sse.reader.read().catch((error: NodeJS.ErrnoException) => {
    // Inbox force-stops its listener after closing all application streams.
    expect(error.code).toBe("ECONNRESET");
    return { done: true };
  });
  expect(ended.done).toBe(true);
});

test("DELETE removes the stored plan and publishes an event while releasing its active waiter", async () => {
  const root = makeRoot();
  const gateHub = createGateHub();
  const sseHub = createPlannerSseHub();
  const router = createPlannerRouter({
    store: createPlannerStore({ dataDir: root }), gateHub, sse: sseHub,
    getPort: () => 3456, getToken: () => "token",
  });
  const request = async (path: string, init?: RequestInit) =>
    router.handle(new Request(`http://localhost:3456/api/planner${path}`, init));
  const token = { Authorization: "Bearer token" };
  const sse = await connectSse(request);
  try {
    await sse.next("ready");
    const source = join(root, "plan.md");
    writeFileSync(source, "# Plan to delete");
    const opened = await request("/gates", {
      method: "POST", headers: { ...token, "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: root, filePath: source, markdown: "# Plan to delete" }),
    });
    expect(opened.status).toBe(201);
    const gate = await opened.json() as OpenedPlannerGate;
    await sse.next("plan.upserted");
    await sse.next("gate.opened");
    const waiting = request(`/gates/${gate.gateId}/wait`, { headers: token, signal: AbortSignal.timeout(1000) });
    const duplicate = await request(`/gates/${gate.gateId}/wait`, { headers: token });
    expect(await duplicate.json()).toMatchObject({ error: "gate_waiter_active" });

    const directory = join(root, "planner", "plans", gate.planId);
    expect(existsSync(join(directory, "rounds", "v1.json"))).toBe(true);
    const path = `/plans/${gate.planId}`;
    const deleted = await request(path, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    const body = await deleted.json();
    expect(body).toMatchObject({ ok: true, planId: gate.planId, plan: { id: gate.planId } });
    expect(await sse.next("plan.deleted")).toMatchObject({
      type: "plan.deleted", planId: gate.planId, plan: body.plan, timestamp: expect.any(String),
    });
    const released = await waiting;
    expect(released.status).toBe(409);
    expect(await released.json()).toEqual({ error: "gate_closed", status: "cancelled" });
    expect(gateHub.openCount()).toBe(0);
    expect(existsSync(directory)).toBe(false);
    expect(await Bun.file(source).text()).toBe("# Plan to delete");
    expect((await request(path)).status).toBe(404);
    expect(await (await request("/plans")).json()).toEqual({ plans: [] });
    expect(await (await request("/projects")).json()).toEqual({ projects: [] });
    for (const missing of [path, "/plans/pln_000000000000000000000000"]) {
      const response = await request(missing, { method: "DELETE" });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "plan_not_found" });
    }
  } finally {
    await sse.reader.cancel();
    gateHub.stop();
    router.stop();
    sseHub.closeAll();
  }
});

test("the real store refuses document traversal and secret paths", async () => {
  const { root, request, open, post, token } = await fixture();
  const gate = await open("safe-plan");
  for (const path of ["../../../etc/passwd", ".env"]) {
    const response = await request(`/plans/${gate.planId}/doc?path=${encodeURIComponent(path)}`);
    expect(response.status).toBe(403);
  }
  const response = await post("/gates", {
    cwd: root, filePath: ".env", explicitPlanId: "secret", markdown: "SECRET=fixture",
  }, token);
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: "forbidden_path" });
  expect(existsSync(join(root, ".env"))).toBe(false);
  const { plans } = await (await request("/plans")).json();
  expect(plans).toHaveLength(1);
  expect(plans[0].id).toBe(gate.planId);
});

test("a canonical explicit plan ID cannot be reused from another repository", async () => {
  const { root, post, token } = await fixture();
  const explicitPlanId = "pln_0123456789abcdef01234567";
  const repos = ["first", "second"].map((name) => {
    const cwd = join(root, name);
    mkdirSync(cwd);
    const git = Bun.spawnSync(["git", "init", "--quiet"], {
      cwd, env: { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined },
      windowsHide: true, stdout: "pipe", stderr: "pipe",
    });
    expect(git.exitCode).toBe(0);
    return cwd;
  });
  expect((await post("/gates", { cwd: repos[0], explicitPlanId, markdown: "# First" }, token)).status).toBe(201);
  const conflict = await post("/gates", { cwd: repos[1], explicitPlanId, markdown: "# Second" }, token);
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toEqual({ error: "project_mismatch" });
});

test("invalid gate and patch inputs from the real store return 400", async () => {
  const { root, open, request, post, token } = await fixture();
  const file = join(root, "plan.md");
  writeFileSync(file, "# Plan");
  for (const [input, error] of [
    [{ cwd: "\0" }, "Invalid project cwd"],
    [{ cwd: join(root, "missing", "child") }, "Invalid project cwd"],
    [{ cwd: file }, "Project cwd must be a directory"],
    [{ cwd: join(file, "sub") }, "Invalid project cwd"],
    [{ cwd: join(root, "a".repeat(4096)) }, "Invalid project cwd"],
    [{ explicitPlanId: "invalid plan id" }, "Invalid plan id"],
    [{ filePath: "plan\0.md" }, "Invalid plan file path"],
  ] as const) {
    const response = await post("/gates", { cwd: root, markdown: "# Plan", ...input }, token);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error });
  }
  const gate = await open("invalid-binding");
  const patch = await request(`/plans/${gate.planId}`, {
    method: "PATCH", headers: token, body: JSON.stringify({ bindThread: "invalid\0binding" }),
  });
  expect(patch.status).toBe(400);
  expect(await patch.json()).toEqual({ error: "Invalid thread binding" });
});

test.skipIf(process.platform === "win32")("a circular symlink in the project cwd is forbidden", async () => {
  const { root, post, token } = await fixture();
  const loop = join(root, "loop");
  symlinkSync("loop", loop);
  const response = await post("/gates", { cwd: join(loop, "child"), markdown: "# Plan" }, token);
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: "forbidden_path" });
});

test("the planner reloads the project, approved plan and both rounds after Inbox restarts", async () => {
  const { inbox, root, request, open, decide } = await fixture();
  const markdown = await Bun.file(new URL("../../../README.md", import.meta.url)).text();
  const first = await open("persisted", markdown);
  const latest = await open(first.planId, markdown + "\n# Second review\n");
  expect((await decide(latest.gateId, { approved: true, expectedVersion: latest.version })).status).toBe(200);
  const path = `/plans/${first.planId}`;
  const projects = await (await request("/projects")).json();
  const plan = await (await request(path)).json();
  expect(projects).toMatchObject({ projects: [{ id: first.projectId, planCount: 1, waitingCount: 0 }] });
  expect(plan).toMatchObject({
    plan: { id: first.planId, status: "approved", activeGateId: null, version: 2 },
    rounds: [{ version: 1 }, { version: 2 }],
  });
  expect(existsSync(join(root, "planner", "plans", first.planId, "plan.json"))).toBe(true);
  inbox.stop();

  const restarted = await fixture(root);
  expect(await (await restarted.request("/projects")).json()).toEqual(projects);
  expect(await (await restarted.request(path)).json()).toEqual(plan);
  const { round } = await (await restarted.request(`${path}/rounds/1`)).json();
  const digest = (content: string) => createHash("sha256").update(content).digest("hex");
  expect(digest(round.content)).toBe(digest(markdown));
  expect(round.contentSha256).toBe(digest(markdown));
});

test("planner refuses off-origin and proxied traffic before auth without CORS headers", async () => {
  const { inbox, request, post, root, origin, token } = await fixture();
  expect((await rawGet(inbox.port, `asis.localhost:${inbox.port}`)).status).toBe(200);
  for (const host of [`sub.localhost:${inbox.port}`, "evil.com", `127.0.0.1.evil.com:${inbox.port}`, "localhost:19432"]) {
    const answer = await rawGet(inbox.port, host);
    expect(answer.status).toBe(403);
    expect(JSON.parse(answer.body)).toEqual({ error: "forbidden_host" });
  }
  for (const [headers, error] of [
    [{ Origin: "https://evil.example" }, "cross_origin"],
    [{ "Sec-Fetch-Site": "same-site" }, "cross_origin"],
    [{ "X-Forwarded-For": "100.64.0.1" }, "local_only"],
    [{ "tailscale-user-login": "foo" }, "local_only"],
    [{ "tailscale-headers-info": "foo" }, "local_only"],
    [{ "cf-connecting-ip": "127.0.0.1" }, "local_only"],
    [{ "cf-ray": "foo" }, "local_only"],
    [{ "cf-access-jwt-assertion": "foo" }, "local_only"],
    [{ "cf-access-authenticated-user-email": "foo" }, "local_only"],
    [{ Forwarded: "for=127.0.0.1" }, "local_only"],
  ] as [HeadersInit, string][]) {
    const response = await request("/health", { headers });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error });
    expect(response.headers.has("Access-Control-Allow-Origin")).toBe(false);
  }
  const input = { markdown: "", cwd: root };
  for (const headers of [{}, { Authorization: "Bearer bad" }]) {
    const response = await post("/gates", input, headers);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "unauthorized" });
  }
  for (const response of [
    await post("/gates", input, { ...token, "Sec-Fetch-Site": "same-origin" }),
    await request("/gates/unknown/wait", { headers: { ...token, "Sec-Fetch-Site": "same-origin" } }),
  ]) {
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "origin_not_allowed" });
  }
  const browser = await post("/gates", input, { ...token, Origin: origin });
  expect(browser.status).toBe(403);
  expect(await browser.json()).toEqual({ error: "origin_not_allowed" });
  expect((await request("/gates/unknown/wait")).status).toBe(401);
  expect((await request("/gates/unknown/wait", { headers: { "X-Asis-Token": inbox.registry.token } })).status).toBe(404);
  expect((await request("/health", { headers: { "X-Forwarded-For": "127.0.0.1, ::1" } })).headers.has("Access-Control-Allow-Origin")).toBe(false);
});

test("malformed proxied requests fail closed at the Inbox boundary", async () => {
  const { inbox } = await fixture();
  const response = await rawGet(inbox.port, "[", "//[", "X-Forwarded-For: 100.64.0.1\r\n");
  expect(response.status).toBe(403);
  expect((await rawGet(inbox.port, "[", "//[")).status).toBe(403);
});

test("known planner routes advertise their allowed methods", async () => {
  const { request } = await fixture();
  for (const [path, allow] of [
    ["/health", "GET"], ["/projects", "GET"], ["/plans", "GET, POST"], ["/plans/id", "GET, PATCH, DELETE"],
    ["/plans/id/rounds/1", "GET"], ["/plans/id/doc", "GET"], ["/gates", "POST"],
    ["/gates/id/wait", "GET"], ["/gates/id/decision", "POST"], ["/events", "GET"],
  ]) {
    const response = await request(path, { method: "PUT" });
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe(allow);
    expect(await response.json()).toEqual({ error: "method_not_allowed" });
  }
  expect((await request("/unknown", { method: "DELETE" })).status).toBe(404);
});

test("body cap and schema reject malformed inputs without mutating state", async () => {
  const { request, post, root, token, health } = await fixture();
  expect((await request("/gates", { method: "POST", headers: token, body: "{" })).status).toBe(400);
  expect((await post("/gates", { markdown: 1, cwd: root }, token)).status).toBe(400);
  expect((await post("/gates", { markdown: "", cwd: " " }, token)).status).toBe(400);
  expect((await post("/gates", { markdown: "", cwd: root, provider: 123 }, token)).status).toBe(400);
  expect((await post("/gates", { markdown: "a".repeat(10 * 1024 * 1024), cwd: root }, token)).status).toBe(413);
  expect((await post("/gates/gate/decision", { approved: true, expectedVersion: 0 })).status).toBe(400);
  expect((await request("/plans/nonexistent", { method: "PATCH", body: '{"status":"bad"}' })).status).toBe(400);

  for (const value of ["", "  "]) {
    const open = await post("/gates", { markdown: "", cwd: root, explicitPlanId: value }, token);
    expect(await open.json()).toEqual({ error: "invalid_plan" });
    expect(open.status).toBe(400);
    const patch = await request("/plans/id", { method: "PATCH", headers: token, body: JSON.stringify({ bindThread: value }) });
    expect(await patch.json()).toEqual({ error: "invalid_patch" });
    expect(patch.status).toBe(400);
  }
  const empty = await request("/plans/id", { method: "PATCH", body: "{}" });
  expect(empty.status).toBe(400);
  expect(await empty.json()).toEqual({ error: "empty_patch" });

  const gateHub = createGateHub();
  const sse = createPlannerSseHub();
  const router = createPlannerRouter({ store: createPlannerStore({ dataDir: root }), gateHub, sse, getPort: () => 3456, getToken: () => "token" });
  let pulls = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (pulls++ === 11) controller.close();
      else controller.enqueue(new Uint8Array(1024 * 1024).fill(0x20));
    },
  });
  const chunked = new Request("http://localhost:3456/api/planner/gates", { method: "POST", headers: { "X-Asis-Token": "token" }, body });
  expect((await router.handle(chunked)).status).toBe(413);
  expect((await health()).openGates).toBe(0);
});

test("closing a real SSE connection leaves the CLI lease alive", async () => {
  const { request, open, wait, decide, health } = await fixture();
  const sse = await connectSse(request);
  await sse.next("ready");
  const gate = await open("browser-close");
  const waiting = wait(gate.gateId, AbortSignal.timeout(1200));
  void waiting.catch(() => {});
  await sse.reader.cancel();
  const deadline = performance.now() + 500;
  while ((await health()).sseClients && performance.now() < deadline) await Bun.sleep(5);
  expect(await health()).toMatchObject({ sseClients: 0, openGates: 1 });
  expect((await decide(gate.gateId, { approved: true, expectedVersion: gate.version })).status).toBe(200);
  expect(await (await waiting).json()).toMatchObject({ gateId: gate.gateId, approved: true });
});

test("supersedes the old waiter, then orphans only the current gate if its waiter aborts", async () => {
  const { request, open, wait, decide, health } = await fixture();
  const first = await open("revisions", "# First");
  const previousWait = wait(first.gateId, AbortSignal.timeout(1000));
  const second = await open("revisions", "# Second");
  const superseded = await previousWait;
  expect(superseded.status).toBe(409);
  expect(await superseded.json()).toEqual({ error: "gate_superseded", status: "superseded" });
  expect((await health()).openGates).toBe(1);
  const sse = await connectSse(request);
  await sse.next("ready");

  const controller = new AbortController();
  const waiting = wait(second.gateId, controller.signal);
  void waiting.catch(() => {});
  await Bun.sleep(30);
  controller.abort();
  await expect(waiting).rejects.toThrow();
  expect(await sse.next("gate.orphaned")).toMatchObject({ gate: { gateId: second.gateId, status: "orphaned" } });
  expect(await (await request(`/plans/${first.planId}`)).json()).toMatchObject({
    plan: { status: "active", version: 2, activeGateId: null },
    currentRound: { content: "# Second" },
    rounds: [{ version: 1 }, { version: 2 }],
  });
  const decision = await decide(second.gateId, { approved: true, expectedVersion: 2 });
  expect(decision.status).toBe(409);
  expect(await decision.json()).toEqual({ error: "gate_closed", status: "orphaned" });
  expect((await health()).openGates).toBe(0);
  await sse.reader.cancel();
});

test("HTTP distinguishes stale versions from superseded gates and accepts the current gate", async () => {
  const { open, decide, wait } = await fixture();
  const first = await open("retry", "# v1");
  const second = await open("retry", "# v2");
  const stale = await decide(second.gateId, { approved: true, expectedVersion: 1 });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({
    error: "version_conflict", expectedVersion: 1, currentVersion: 2, currentRound: { content: "# v2" },
  });
  const superseded = await decide(first.gateId, { approved: true, expectedVersion: 2 });
  expect(superseded.status).toBe(409);
  expect(await superseded.json()).toMatchObject({
    error: "gate_superseded", expectedVersion: 2, currentVersion: 2,
    plan: { activeGateId: second.gateId }, currentRound: { content: "# v2" },
  });
  expect((await decide(second.gateId, { approved: true, expectedVersion: 2 })).status).toBe(200);
  expect(await (await wait(second.gateId)).json()).toMatchObject({ approved: true, version: 2 });
});

test("only a Bearer-authenticated bind can move a thread to another plan in the same project", async () => {
  const { root, origin, request, post, open, decide, token } = await fixture();
  const thread = { threadId: "moving-thread", provider: "codex" };
  const binding = "codex:moving-thread";
  const first = await post("/gates", { cwd: root, explicitPlanId: "plan-a", markdown: "# A", ...thread }, token);
  expect(first.status).toBe(201);
  const a = await first.json() as OpenedPlannerGate;
  const b = await open("plan-b", "# B");
  expect(b.projectId).toBe(a.projectId);
  const browser = { Origin: origin, "Sec-Fetch-Site": "same-origin" };
  const bind = (headers: Record<string, string>) => request(`/plans/${b.planId}`, {
    method: "PATCH", headers, body: JSON.stringify({ bindThread: binding }),
  });
  const plan = async (id: string) => (await (await request(`/plans/${id}`)).json()).plan;

  expect((await bind(browser)).status).toBe(401);
  expect(await plan(a.planId)).toMatchObject({ threadBindings: [binding], latestThreadBinding: binding });
  expect(await plan(b.planId)).toMatchObject({ threadBindings: [] });

  expect((await bind({ ...browser, ...token })).status).toBe(200);
  expect(await plan(a.planId)).toMatchObject({ threadBindings: [], latestThreadBinding: null });
  expect(await plan(b.planId)).toMatchObject({ threadBindings: [binding], latestThreadBinding: binding });

  const next = await post("/gates", { cwd: root, markdown: "# Follow-up", ...thread }, token);
  expect(next.status).toBe(201);
  const gate = await next.json() as OpenedPlannerGate;
  expect(gate).toMatchObject({ planId: b.planId, version: 2 });
  expect(await plan(a.planId)).toMatchObject({ version: 1, activeGateId: a.gateId, threadBindings: [] });

  const decision = await decide(gate.gateId, { expectedVersion: 2, approved: true });
  expect(decision.status).toBe(200);
  const detail = await (await request(`/plans/${b.planId}`)).json();
  expect(await decision.json()).toMatchObject({ feedbackTarget: detail.feedbackTarget });
  expect(detail.feedbackTarget).toBeDefined();
});

test("a planner store exception leaves Inbox health available", async () => {
  const root = makeRoot();
  const store = createPlannerStore({ dataDir: root });
  store.listPlans = async () => { throw new Error("intentional store failure"); };
  const { origin, request } = await fixture(root, store);
  const result = await request("/plans");
  expect(result.status).toBe(500);
  expect(await result.json()).toEqual({ error: "planner_internal_error" });
  expect((await fetch(origin + "/api/inbox/health")).status).toBe(200);
});

test("port selection honors the precedence and keeps test starts ephemeral", () => {
  expect(process.env.NODE_ENV).toBe("test");
  expect(resolveUnifiedPreferredPort({ env: {} })).toEqual({ preferredPort: DEFAULT_PLANNER_PORT, isPreviousPort: false });
  expect(resolveUnifiedPreferredPort({ explicitPort: 0, previousPort: 3555, env: { ASIS_PLANNER_PORT: "4555" } })).toEqual({ preferredPort: null, isPreviousPort: false });
  expect(resolveUnifiedPreferredPort({ explicitPort: 65535, previousPort: 3555, env: { ASIS_PLANNER_PORT: "4555" } })).toEqual({ preferredPort: 65535, isPreviousPort: false });
  expect(resolveUnifiedPreferredPort({ previousPort: 3555, env: { ASIS_PLANNER_PORT: " 4555 " } })).toEqual({ preferredPort: 4555, isPreviousPort: false });
  expect(resolveUnifiedPreferredPort({ previousPort: 3555, env: { ASIS_PLANNER_PORT: "0" } })).toEqual({ preferredPort: null, isPreviousPort: false });
  for (const invalid of [19432, 8443, 8444, 8445, 8446, 8447, 8448, 8449, 8450, -1, 1.1, 65536]) {
    expect(resolveUnifiedPreferredPort({ previousPort: invalid, env: { NODE_ENV: "test" } })).toEqual({ preferredPort: null, isPreviousPort: false });
    expect(resolveUnifiedPreferredPort({ previousPort: invalid, env: {} })).toEqual({ preferredPort: DEFAULT_PLANNER_PORT, isPreviousPort: false });
    expect(resolveUnifiedPreferredPort({ explicitPort: invalid, previousPort: 3555, env: { ASIS_PLANNER_PORT: String(invalid) } })).toEqual({ preferredPort: 3555, isPreviousPort: true });
  }
  const env = { ...process.env, NODE_ENV: "production", PLANNOTATOR_TEST_SANDBOX: "", BUN_TEST: "", ASIS_PLANNER_PORT: "" };
  const modulePath = new URL("./unified-hook.ts", import.meta.url).pathname;
  const result = Bun.spawnSync([process.execPath, "--eval", `import { resolveUnifiedPreferredPort } from ${JSON.stringify(modulePath)}; console.log(JSON.stringify(resolveUnifiedPreferredPort()));`], { env });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString())).toEqual({ preferredPort: DEFAULT_PLANNER_PORT, isPreviousPort: false });
});

test("a collision reports portChanged only for a registered previous port", async () => {
  const { inbox, root } = await fixture();
  const blocker = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("busy") });
  try {
    const preferred = await startInboxServer({ dataDir: join(root, "preferred"), port: blocker.port, binaryPath: null, phones: false });
    servers.push(preferred);
    expect(preferred.port).not.toBe(blocker.port);
    expect(preferred.portChanged).toBe(false);
    expect(preferred.port).not.toBe(inbox.port);
  } finally {
    blocker.stop(true);
  }
});

test("SSE pre-abort, peer abort, heartbeat and hub teardown own their subscriptions", async () => {
  const hub = createPlannerSseHub({ heartbeatMs: 5 });
  const url = "http://localhost:3456/api/planner/events";
  const preAborted = hub.createResponse(new Request(url, { signal: AbortSignal.abort() }));
  expect(await preAborted.body!.getReader().read()).toMatchObject({ done: true });
  expect(hub.clientCount()).toBe(0);

  const abort = new AbortController();
  const first = hub.createResponse(new Request(url, { signal: abort.signal })).body!.getReader();
  const second = hub.createResponse(new Request(url)).body!.getReader();
  const decoder = new TextDecoder();
  expect(decoder.decode((await first.read()).value)).toStartWith("event: ready\n");
  expect(decoder.decode((await second.read()).value)).toStartWith("event: ready\n");
  expect(decoder.decode((await second.read()).value)).toStartWith("event: heartbeat\n");
  expect(hub.clientCount()).toBe(2);
  abort.abort();
  expect(hub.clientCount()).toBe(1);
  hub.closeAll();
  expect(hub.clientCount()).toBe(0);
  expect(await second.read()).toMatchObject({ done: true });
});

test("plan reads stay below 50 ms while slow T3 probes deduplicate and cache both outcomes", async () => {
  const probes: string[] = [];
  let running = false;
  const completions = new Map<string, Promise<boolean>>();
  const t3Local: PlannerT3LocalLike = {
    running: () => running,
    async send() { return { unknown: "Thread thread-present was not found" }; },
    has(threadId) {
      probes.push(threadId);
      const completion = Bun.sleep(1_500).then(() => threadId === "thread-present");
      completions.set(threadId, completion);
      return completion;
    },
  };
  const { root, request, decide, post, token } = await fixture(makeRoot(), undefined, t3Local);
  const paths = await Promise.all(["thread-missing", "thread-present"].map(async (threadId) => {
    const opened = await post("/gates", {
      cwd: root, markdown: `# ${threadId}`, threadId, threadProvider: "t3",
    }, token);
    expect(opened.status).toBe(201);
    const gate = await opened.json() as OpenedPlannerGate;
    expect((await decide(gate.gateId, { approved: true, expectedVersion: 1 })).status).toBe(200);
    return `/plans/${gate.planId}`;
  }));
  running = true;

  const coldReadTimes: number[] = [];
  const read = async (path: string, cold = false) => {
    const start = performance.now();
    const response = await request(path);
    expect(response.status).toBe(200);
    const detail = await response.json();
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(50);
    if (cold) coldReadTimes.push(elapsed);
    return detail.feedbackTarget;
  };
  const cold = await Promise.all(paths.flatMap((path) => [read(path, true), read(path, true)]));
  console.log(`Planner detail HTTP reads with a 1500 ms T3 probe (max of ${coldReadTimes.length}): ${Math.max(...coldReadTimes).toFixed(2)} ms`);
  expect(cold.map((target) => target.reachable)).toEqual([true, true, true, true]);
  expect(probes.toSorted()).toEqual(["thread-missing", "thread-present"]);
  expect((await read(paths[0]!)).reachable).toBe(true);
  expect(probes).toHaveLength(2);

  await Promise.all(completions.values());
  expect((await read(paths[0]!)).reachable).toBe(false);
  expect((await read(paths[1]!)).reachable).toBe(true);
  expect(probes).toHaveLength(2);

  const response = await post(`${paths[1]}/feedback`, {
    idempotencyKey: "gone", expectedVersion: 1, feedback: "Keep this feedback",
  });
  expect(await response.json()).toMatchObject({
    delivery: "stored", deliveryNote: "t3_thread_gone", feedbackTarget: { reachable: false },
  });
  expect((await read(paths[1]!)).reachable).toBe(false);
  expect(probes).toHaveLength(2);
});

test("expired T3 results are probed again and late probes cannot overwrite a delivery failure", async () => {
  const expiredProbe = Promise.withResolvers<boolean>();
  let now = 0;
  let probes = 0;
  const cache = createT3ReachabilityCache({
    running: () => true,
    async send() { return { sent: true }; },
    async has() { return ++probes === 1 ? false : expiredProbe.promise; },
  }, 5, () => now);
  try {
    expect(await cache.read("thread")).toBe(false);
    now = 29_999;
    expect(await cache.read("thread")).toBe(false);
    expect(probes).toBe(1);
    now++;
    expect(await cache.read("thread")).toBe(true);
    expect(probes).toBe(2);
    const pending = cache.read("thread", true);
    cache.remember("thread", false);
    expiredProbe.resolve(true);
    expect(await pending).toBe(false);
    expect(await cache.read("thread")).toBe(false);
    expect(probes).toBe(2);
  } finally {
    cache.stop();
  }
});

test("T3 reachability cache prunes expired entries and bounds capacity by LRU", async () => {
  let now = 0;
  const probed: string[] = [];
  const cache = createT3ReachabilityCache({
    running: () => true,
    async send() { return { sent: true }; },
    async has(threadId) {
      probed.push(threadId);
      return true;
    },
  }, 5, () => now, 2);
  try {
    expect(await cache.read("thread-1")).toBe(true);
    now = 1_000;
    expect(await cache.read("thread-2")).toBe(true);
    expect(cache.size()).toBe(2);

    // Touch thread-1 so thread-2 becomes the least-recently-used entry.
    expect(await cache.read("thread-1")).toBe(true);
    expect(probed).toEqual(["thread-1", "thread-2"]);

    // Adding thread-3 evicts thread-2 and keeps thread-1.
    expect(await cache.read("thread-3")).toBe(true);
    expect(cache.size()).toBe(2);
    expect(await cache.read("thread-1")).toBe(true);
    expect(probed).toEqual(["thread-1", "thread-2", "thread-3"]);

    // Advance past thread-1 and thread-3 TTL; writing thread-4 prunes expired entries.
    now = 32_000;
    cache.remember("thread-4", false);
    expect(cache.size()).toBe(1);
    expect(await cache.read("thread-4")).toBe(false);
    expect(probed).toEqual(["thread-1", "thread-2", "thread-3"]);
  } finally {
    cache.stop();
  }
});

test("feedback prefers the waiter, then sends to the one exact T3 thread and persists replays", async () => {
  const sends: Array<[string, string]> = [];
  const t3Local: PlannerT3LocalLike = {
    running: () => true,
    async send(thread, body) { sends.push([thread, body]); return { sent: true }; },
  };
  const { inbox, root, request, post, token, wait } = await fixture(makeRoot(), undefined, t3Local);
  const open = await post("/gates", {
    cwd: root, markdown: "# T3 feedback", threadId: "thread-a", threadProvider: "t3", provider: "codex",
  }, token);
  expect(open.status).toBe(201);
  const gate = await open.json() as OpenedPlannerGate;
  const path = `/plans/${gate.planId}`;
  const feedback = (idempotencyKey: string, extra = {}) =>
    post(`${path}/feedback`, { idempotencyKey, expectedVersion: 1, feedback: "Revise step 2", ...extra });

  expect(await (await request(path)).json()).toMatchObject({
    plan: { latestThreadBinding: "t3:thread-a", agentMeta: { provider: "codex" } },
    feedbackTarget: { kind: "gate", gateId: gate.gateId, version: 1 },
  });
  expect((await feedback("injection", { targetInboxThreadId: "other" })).status).toBe(400);
  const stale = await feedback("stale", { expectedVersion: 2 });
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ error: "version_conflict", currentVersion: 1, currentRound: { content: "# T3 feedback" } });
  const throughGate = await feedback("first");
  expect(throughGate.status).toBe(200);
  const gateReceipt = await throughGate.json();
  expect(gateReceipt).toMatchObject({ delivery: "gate", gateId: gate.gateId });
  const gateDecision = await (await wait(gate.gateId)).json();
  expect(gateDecision).toMatchObject({ approved: false, feedback: "Revise step 2" });
  expect(gateDecision.formattedFeedback).toContain(`asis plan publish - --plan ${gate.planId} --base-version 1 --applied-feedback ${gateReceipt.persistedFeedbackId}`);
  expect(sends).toEqual([]);
  expect(await (await feedback("first")).json()).toMatchObject({ delivery: "gate", replayed: true });

  const attempts = await Promise.all(Array.from({ length: 6 }, () => feedback("second", {
    annotations: [{ type: "COMMENT", text: "Use the old schema", originalText: "step 2" }],
  })));
  const receipts = await Promise.all(attempts.map(async (response) => {
    expect(response.status).toBe(200);
    return await response.json();
  }));
  expect(receipts.filter((entry) => !entry.replayed)).toHaveLength(1);
  expect(receipts.every((entry) => entry.delivery === "t3_thread" && entry.threadId === "thread-a")).toBe(true);
  expect(sends).toHaveLength(1);
  expect(sends[0]![0]).toBe("thread-a");
  expect(sends[0]![1].startsWith(`[Asis Feedback · Plan "T3 feedback" · ${gate.planId} · v1]`)).toBe(true);
  expect(sends[0]![1].split("\n", 1)[0]!.endsWith(`(${receipts[0].persistedFeedbackId})`)).toBe(true);
  expect(sends[0]![1]).toContain("Use the old schema");
  expect(sends[0]![1]).toContain("[Asis Response Contract]");
  expect(sends[0]![1]).toContain(`asis plan publish - --plan ${gate.planId} --base-version 1 --applied-feedback ${receipts[0].persistedFeedbackId}`);
  expect(sends[0]![1]).toContain(`asis plan snapshot ${gate.planId} --version 1`);

  inbox.stop();
  const restarted = await fixture(root, undefined, t3Local);
  const replay = await restarted.post(`${path}/feedback`, {
    idempotencyKey: "second", expectedVersion: 1, feedback: "Different body on retry",
  });
  expect(await replay.json()).toMatchObject({
    delivery: "t3_thread", persistedFeedbackId: receipts[0].persistedFeedbackId, replayed: true,
  });
  const details = await (await restarted.request(path)).json();
  expect(details.feedbackHistory.map((entry: { idempotencyKey: string }) => entry.idempotencyKey)).toEqual(["first", "second"]);
  expect(sends).toHaveLength(1);
});

test("feedback stores an ambiguous T3 result without also sending to an Inbox thread", async () => {
  const t3Local: PlannerT3LocalLike = {
    running: () => true,
    async send() { return { unknown: "no answer" }; },
  };
  const { inbox, root, open, decide, token, request, post } = await fixture(makeRoot(), undefined, t3Local);
  const gate = await open("ambiguous");
  await decide(gate.gateId, { approved: true, expectedVersion: 1 });
  const project = inbox.store.ensureProject({ name: "planner", root });
  const thread = inbox.store.sendMessage({ project_id: project.id, subject: "Matching T3", body: "Initial",
    author: { kind: "agent", host: "t3", session: "thread-a" }, idempotency_key: "initial",
  }).message;
  const path = `/plans/${gate.planId}`;
  expect((await request(path, { method: "PATCH", headers: token, body: JSON.stringify({ bindThread: "t3:thread-a" }) })).status).toBe(200);
  const response = await post(`${path}/feedback`, { idempotencyKey: "ambiguous", expectedVersion: 1, feedback: "Keep me" });
  expect(await response.json()).toMatchObject({ delivery: "stored", deliveryNote: "t3_unreachable" });
  expect(inbox.store.thread(thread.thread_id)?.messages).toHaveLength(1);
  expect(await (await request(path)).json()).toMatchObject({ pendingFeedback: [{ feedback: "Keep me" }] });
  expect(existsSync(join(root, "planner", "plans", gate.planId, "feedback.json"))).toBe(true);
});

test("Inbox feedback goes only to the exact owner session, with no project fallback", async () => {
  const { inbox, root, open, decide, request, post, token } = await fixture();
  const gate = await open("inbox-recipient");
  expect((await decide(gate.gateId, { approved: true, expectedVersion: 1 })).status).toBe(200);
  const project = inbox.store.ensureProject({ name: "planner", root });
  const makeThread = (subject: string, session: string) => inbox.store.sendMessage({
    project_id: project.id, subject, body: "Initial",
    author: { kind: "agent", host: "codex", session },
  }).message;
  const owner = makeThread("Recipient", "owner-session");
  const neighbor = makeThread("Neighbor", "other-session");
  inbox.store.sendReply(owner.id, {
    words: "Add a participant",
    idempotency_key: "join-neighbor",
    tags: [{ host: "codex", session: "other-session", wakes: true, joined: true }],
  });
  expect(inbox.store.addedSessions(owner.thread_id).map((tag) => tag.session)).toEqual(["other-session"]);
  const path = `/plans/${gate.planId}`;
  const postFeedback = (idempotencyKey: string) => post(`${path}/feedback`, {
    idempotencyKey, expectedVersion: 1, feedback: "Only for this plan",
  });
  expect(await (await postFeedback("unbound")).json()).toMatchObject({ delivery: "stored" });
  expect((await request(path, {
    method: "PATCH", headers: token, body: JSON.stringify({ bindThread: "codex:owner-session" }),
  })).status).toBe(200);
  expect(await (await request(path)).json()).toMatchObject({
    feedbackTarget: { kind: "inbox", inboxThreadId: owner.thread_id, session: "owner-session", host: "codex", wakes: false },
  });
  const receipt = await postFeedback("exact");
  expect(receipt.status).toBe(200);
  expect(await receipt.json()).toMatchObject({ delivery: "inbox", inboxThreadId: owner.thread_id, wakes: false });
  expect(await (await postFeedback("exact")).json()).toMatchObject({ delivery: "inbox", replayed: true });
  const ownerMessages = inbox.store.thread(owner.thread_id)!.messages;
  expect(ownerMessages).toHaveLength(3);
  expect(ownerMessages[2]).toMatchObject({
    to: { host: "codex", session: "owner-session" },
    idempotency_key: `planner-feedback:${gate.planId}:exact`,
  });
  expect(ownerMessages[2]?.body).toContain("Only for this plan");
  expect(ownerMessages[2]?.tags).toBeUndefined();
  expect(inbox.store.thread(neighbor.thread_id)?.messages).toHaveLength(1);
});


test("browser launch grants are suppressed by active clients and the cooldown", async () => {
  const { open, request } = await fixture();
  const first = await open("launch-first");
  expect(first).toMatchObject({ activeClients: 0, shouldOpenBrowser: true });
  const second = await open("launch-second");
  expect(second).toMatchObject({ activeClients: 0, shouldOpenBrowser: false });
  const stream = await connectSse(request);
  await stream.next("ready");
  const third = await open("launch-third");
  expect(third).toMatchObject({ activeClients: 1, shouldOpenBrowser: false });
  await stream.reader.cancel();
});

test("browser launch cooldown expires according to its injected clock", async () => {
  const root = makeRoot();
  const store = createPlannerStore({ dataDir: root });
  const gateHub = createGateHub();
  const sse = createPlannerSseHub();
  let now = 100;
  const router = createPlannerRouter({ store, gateHub, sse, getPort: () => 12345, getToken: () => 'token', now: () => now, browserOpenCooldownMs: 3000 });
  const open = async (id: string) => {
    const response = await router.handle(new Request('http://127.0.0.1:12345/api/planner/gates', {
      method: 'POST', headers: { Authorization: 'Bearer token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ cwd: root, markdown: '# Test', explicitPlanId: id }),
    }));
    expect(response.status).toBe(201);
    return await response.json() as OpenedPlannerGate;
  };
  try {
    expect((await open('first')).shouldOpenBrowser).toBe(true);
    now += 2999;
    expect((await open('second')).shouldOpenBrowser).toBe(false);
    now++;
    expect((await open('third')).shouldOpenBrowser).toBe(true);
  } finally { gateHub.stop(); sse.closeAll(); }
});

test("plan detail exposes bounded ordered snapshots", async () => {
  const root = makeRoot();
  const store = createPlannerStore({ dataDir: root });
  const first = await store.upsertPlanRound({ cwd: root, filePath: "plan.md", markdown: "v1" });
  for (let version = 2; version <= 14; version++) {
    await store.upsertPlanRound({ cwd: root, explicitPlanId: first.plan.id, markdown: `v${version}` });
  }
  const { request } = await fixture(root, store);
  const detail = await (await request(`/plans/${first.plan.id}`)).json();
  expect(detail.roundSnapshots).toEqual(Array.from({ length: 12 }, (_, i) => ({ version: i + 3, plan: `v${i + 3}`, round: null })));
});

test("plan detail stays readable when feedback.json on disk is corrupt", async () => {
  const root = makeRoot();
  const store = createPlannerStore({ dataDir: root });
  const first = await store.upsertPlanRound({ cwd: root, filePath: "plan.md", markdown: "v1" });
  writeFileSync(join(root, "planner", "plans", first.plan.id, "feedback.json"), "{corrupt json");
  const { request } = await fixture(root, store);
  const response = await request(`/plans/${first.plan.id}`);
  expect(response.status).toBe(200);
  const detail = await response.json();
  expect(detail.roundSnapshots).toEqual([{ version: 1, plan: "v1", round: null }]);
  expect(detail.feedbackHistory).toBeUndefined();
});

test("presence and launch release routes enforce document isolation, conservative suppression, and positive failure recovery", async () => {
  const root = makeRoot();
  const store = createPlannerStore({ dataDir: root });
  const gateHub = createGateHub();
  const sse = createPlannerSseHub();
  let now = 1_000;
  const router = createPlannerRouter({
    store,
    gateHub,
    sse,
    dataDir: root,
    getPort: () => 12345,
    getToken: () => "token",
    now: () => now,
    reloadGraceMs: 2_500,
  });
  const call = (path: string, init?: RequestInit) =>
    router.handle(new Request(`http://127.0.0.1:12345/api/planner${path}`, init));
  const open = async (id: string) => {
    const response = await call("/gates", {
      method: "POST",
      headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
      body: JSON.stringify({ cwd: root, markdown: "# Plan", explicitPlanId: id }),
    });
    expect(response.status).toBe(201);
    return await response.json() as OpenedPlannerGate;
  };
  const presence = (body: unknown) =>
    call("/presence", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  try {
    expect((await call("/presence")).status).toBe(405);
    expect((await presence({ tabId: "", state: "closing" })).status).toBe(400);
    expect((await presence({ tabId: "tab-a", docId: "bad id!", state: "closing" })).status).toBe(400);
    expect((await presence({ tabId: "tab-a", state: "unknown" })).status).toBe(400);

    // Cold bootstrap grants once with launchId; slow startup does not re-grant purely by time.
    const cold = await open("cold-1");
    expect(cold.shouldOpenBrowser).toBe(true);
    expect(cold.launchId).toBeTruthy();
    now += 3_600_000;
    expect((await open("cold-slow")).shouldOpenBrowser).toBe(false);

    // Release requires Bearer auth and no browser Origin.
    expect((await call("/browser-launch/release", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ launchId: cold.launchId }),
    })).status).toBe(401);
    expect((await call("/browser-launch/release", {
      method: "POST",
      headers: { Authorization: "Bearer token", Origin: "http://127.0.0.1:12345", "Content-Type": "application/json" },
      body: JSON.stringify({ launchId: cold.launchId }),
    })).status).toBe(403);
    const released = await call("/browser-launch/release", {
      method: "POST",
      headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
      body: JSON.stringify({ launchId: cold.launchId }),
    });
    expect(released.status).toBe(200);
    expect(await released.json()).toEqual({ ok: true, released: true });
    expect((await open("cold-retry")).shouldOpenBrowser).toBe(true);

    // Document 1 connects, then F5 reload connects doc-2 on the same tabId before doc-1's closing beacon arrives.
    const sse1 = new AbortController();
    const res1 = await call("/events?tabId=tab-a&docId=doc-1", { signal: sse1.signal });
    const reader1 = res1.body!.getReader();
    await reader1.read();
    sse1.abort();
    await reader1.cancel().catch(() => {});

    const sse2 = new AbortController();
    const res2 = await call("/events?tabId=tab-a&docId=doc-2", { signal: sse2.signal });
    const reader2 = res2.body!.getReader();
    await reader2.read();

    // Delayed closing beacon from doc-1 must NOT invalidate doc-2.
    expect((await presence({ tabId: "tab-a", docId: "doc-1", state: "closing" })).status).toBe(200);
    now += 3_000;
    sse2.abort();
    await reader2.cancel().catch(() => {});

    // Even long after SSE drop (1 hour) or long freeze (2 hours), doc-2 still suppresses relaunch.
    now += 3_600_000;
    expect((await open("doc2-dropped")).shouldOpenBrowser).toBe(false);
    expect((await presence({ tabId: "tab-a", docId: "doc-2", state: "suspended" })).status).toBe(200);
    now += 7_200_000;
    expect((await open("doc2-frozen")).shouldOpenBrowser).toBe(false);

    // Authentic close of doc-2 waits only reloadGraceMs before re-enabling bootstrap.
    expect((await presence({ tabId: "tab-a", docId: "doc-2", state: "closing" })).status).toBe(200);
    now += 2_499;
    expect((await open("during-reload-grace")).shouldOpenBrowser).toBe(false);
    now += 1;
    expect((await open("after-authentic-close")).shouldOpenBrowser).toBe(true);
  } finally {
    gateHub.stop();
    sse.closeAll();
  }
});

test("router presence persists across restart without intermediate check and blocks out-of-order resurrection", async () => {
  const root = makeRoot();
  let now = 1_000;
  const makeRouter = () => {
    const store = createPlannerStore({ dataDir: root });
    const gateHub = createGateHub();
    const sse = createPlannerSseHub();
    const router = createPlannerRouter({
      store,
      gateHub,
      sse,
      dataDir: root,
      getPort: () => 12345,
      getToken: () => "token",
      now: () => now,
      reloadGraceMs: 2_500,
    });
    const call = (path: string, init?: RequestInit) =>
      router.handle(new Request(`http://127.0.0.1:12345/api/planner${path}`, init));
    return {
      call,
      stop: () => { gateHub.stop(); sse.closeAll(); },
      open: async (id: string) => {
        const res = await call("/gates", {
          method: "POST",
          headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: root, markdown: "# Plan", explicitPlanId: id }),
        });
        expect(res.status).toBe(201);
        return await res.json() as OpenedPlannerGate;
      },
      presence: (body: unknown) =>
        call("/presence", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
    };
  };

  // 1. Pending launch survives restart and can be released after restart.
  const r1 = makeRouter();
  let launchId: string;
  try {
    expect((await r1.presence({ tabId: "t1", docId: "d1", gen: 0, state: "alive" })).status).toBe(400);
    expect((await r1.presence({ tabId: "t1", docId: "d1", seq: -1, state: "alive" })).status).toBe(400);
    const cold = await r1.open("cold-restart");
    expect(cold.shouldOpenBrowser).toBe(true);
    launchId = cold.launchId!;
  } finally {
    r1.stop();
  }

  const r2 = makeRouter();
  try {
    expect((await r2.open("after-restart-pending")).shouldOpenBrowser).toBe(false);
    const rel = await r2.call("/browser-launch/release", {
      method: "POST",
      headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
      body: JSON.stringify({ launchId }),
    });
    expect(await rel.json()).toEqual({ ok: true, released: true });

    // 2. SSE -> closing -> disconnect -> immediate restart (NO intermediate check).
    const c1 = new AbortController();
    const sse1 = await r2.call("/events?tabId=t1&docId=d1&gen=1", { signal: c1.signal });
    const rd1 = sse1.body!.getReader();
    await rd1.read();
    expect((await r2.presence({ tabId: "t1", docId: "d1", gen: 1, seq: 3, state: "closing" })).status).toBe(200);
    c1.abort();
    await rd1.cancel().catch(() => {});
  } finally {
    r2.stop();
  }

  // After restart, reloadGraceMs expires cleanly AND delayed seq 1/2 cannot resurrect d1.
  now += 2_500;
  const r3 = makeRouter();
  try {
    expect((await r3.presence({ tabId: "t1", docId: "d1", gen: 1, seq: 1, state: "suspended" })).status).toBe(200);
    expect((await r3.presence({ tabId: "t1", docId: "d1", gen: 1, seq: 2, state: "alive" })).status).toBe(200);
    expect((await r3.open("after-closing-restart")).shouldOpenBrowser).toBe(true);
  } finally {
    r3.stop();
  }
});

test("POST /plans publishes non-blocking feedback-linked revisions, emits plan.upserted without gate.opened, and preserves v1", async () => {
  const { root, request, post, token, open, wait } = await fixture();
  expect((await request("/plans", { method: "POST", body: JSON.stringify({ cwd: root, markdown: "# Nope" }) })).status).toBe(401);
  expect((await request("/plans", {
    method: "POST",
    headers: { ...token, Origin: "http://evil.example", "Content-Type": "application/json" },
    body: JSON.stringify({ cwd: root, markdown: "# Nope" }),
  })).status).toBe(403);
  expect((await post("/plans", { cwd: root, markdown: "# Bad ref", appliedFeedbackRef: "   " }, token)).status).toBe(400);

  const gate = await open("nonblocking-rev");
  const v1Wait = wait(gate.gateId);
  const v1Detail = await (await request(`/plans/${gate.planId}`)).json();
  const v1Sha = v1Detail.currentRound.contentSha256;

  const feedbackResponse = await post(`/plans/${gate.planId}/feedback`, {
    idempotencyKey: "fb-1",
    expectedVersion: 1,
    feedback: "Clarify step 2",
  });
  expect(feedbackResponse.status).toBe(200);
  const feedbackReceipt = await feedbackResponse.json() as { persistedFeedbackId: string };
  expect((await v1Wait).status).toBe(200);

  const sse = await connectSse(request);
  await sse.next("ready");

  const publishResponse = await post("/plans", {
    cwd: root,
    explicitPlanId: gate.planId,
    markdown: "# Revised Plan\n\nClarified step 2\n",
    appliedFeedbackRef: feedbackReceipt.persistedFeedbackId,
  }, token);
  expect(publishResponse.status).toBe(201);
  const published = await publishResponse.json();
  expect(published).toMatchObject({
    ok: true,
    planId: gate.planId,
    version: 2,
    isNewVersion: true,
    appliedFeedbackRef: feedbackReceipt.persistedFeedbackId,
    feedbackRound: 1,
    plan: { id: gate.planId, version: 2, status: "active", activeGateId: null },
    round: { version: 2, appliedFeedbackRef: feedbackReceipt.persistedFeedbackId, feedbackRound: 1 },
  });

  const upsertedEvent = await sse.next("plan.upserted");
  expect(upsertedEvent).toMatchObject({
    isNewVersion: true,
    plan: { id: gate.planId, version: 2, status: "active", activeGateId: null },
  });
  // No gate.opened should be emitted for non-blocking publication.
  expect((await (await request("/health")).json()).openGates).toBe(0);

  // Idempotent re-publish with identical content preserves v2 without creating v3, even with an open v2 gate.
  const v2Gate = await (await post("/gates", {
    cwd: root,
    explicitPlanId: gate.planId,
    markdown: "# Revised Plan\n\nClarified step 2\n",
  }, token)).json() as OpenedPlannerGate;
  const v2Wait = wait(v2Gate.gateId);

  const replayPublish = await post("/plans", {
    cwd: root,
    explicitPlanId: gate.planId,
    markdown: "# Revised Plan\n\nClarified step 2\n",
    baseVersion: 1,
    appliedFeedbackRef: feedbackReceipt.persistedFeedbackId,
  }, token);
  expect(replayPublish.status).toBe(200);
  expect(await replayPublish.json()).toMatchObject({
    version: 2,
    isNewVersion: false,
    replayed: true,
    appliedFeedbackRef: feedbackReceipt.persistedFeedbackId,
    feedbackRound: 1,
  });

  // Publishing a new revision while v2Gate is waiting is rejected with 409 active_gate_open without cancelling v2Gate.
  const blockedByGate = await post("/plans", {
    cwd: root,
    explicitPlanId: gate.planId,
    markdown: "# Revised Plan v3\n",
    baseVersion: 2,
  }, token);
  expect(blockedByGate.status).toBe(409);
  expect(await blockedByGate.json()).toMatchObject({ error: "active_gate_open", gateId: v2Gate.gateId, currentVersion: 2 });
  expect((await (await request("/health")).json()).openGates).toBe(1);

  const approveV2 = await post(`/gates/${v2Gate.gateId}/decision`, { approved: true, expectedVersion: 2 });
  expect(approveV2.status).toBe(200);
  expect(await (await v2Wait).json()).toMatchObject({ approved: true, version: 2 });

  // Once the gate resolves, publishing v3 succeeds cleanly with null appliedFeedbackRef.
  const v3Response = await post("/plans", {
    cwd: root,
    explicitPlanId: gate.planId,
    markdown: "# Revised Plan v3\n",
    baseVersion: 2,
    appliedFeedbackRef: null,
  }, token);
  expect(v3Response.status).toBe(201);
  expect(await v3Response.json()).toMatchObject({ version: 3, isNewVersion: true, plan: { status: "active", activeGateId: null } });

  // Exact replay of v2 still returns v2's original receipt even after v3 exists.
  const replayV2AfterV3 = await post("/plans", {
    cwd: root,
    explicitPlanId: gate.planId,
    markdown: "# Revised Plan\n\nClarified step 2\n",
    baseVersion: 1,
    appliedFeedbackRef: feedbackReceipt.persistedFeedbackId,
  }, token);
  expect(replayV2AfterV3.status).toBe(200);
  expect(await replayV2AfterV3.json()).toMatchObject({
    version: 2,
    isNewVersion: false,
    replayed: true,
    appliedFeedbackRef: feedbackReceipt.persistedFeedbackId,
    feedbackRound: 1,
  });

  const detail = await (await request(`/plans/${gate.planId}`)).json();
  expect(detail.roundSnapshots[0]).toEqual({ version: 1, plan: "# Original", round: null });
  expect((await (await request(`/plans/${gate.planId}/rounds/1`)).json()).round.contentSha256).toBe(v1Sha);
  expect(detail.roundSnapshots[1]).toMatchObject({ version: 2, round: 1, appliedFeedbackRef: feedbackReceipt.persistedFeedbackId });
  expect(detail.roundSnapshots[2]).toMatchObject({ version: 3, round: null, appliedFeedbackRef: null });
  expect(detail.rounds[1]).toMatchObject({
    version: 2,
    appliedFeedbackRef: feedbackReceipt.persistedFeedbackId,
    feedbackRound: 1,
  });
  await sse.reader.cancel();
});

test("end-to-end feedback delivery contract on a relativePath plan drives non-blocking v2 round with intact v1", async () => {
  const delivered: Array<[string, string]> = [];
  const t3Local: PlannerT3LocalLike = {
    running: () => true,
    async send(thread, body) { delivered.push([thread, body]); return { sent: true }; },
  };
  const { root, request, post, token, wait } = await fixture(makeRoot(), undefined, t3Local);
  const v1Markdown = "# Mission Plan\n\nInitial step 1.\n";
  const openResponse = await post("/gates", {
    cwd: root,
    filePath: ".harness/plan.md",
    markdown: v1Markdown,
    threadId: "thread-mission",
    threadProvider: "t3",
    provider: "antigravity",
  }, token);
  expect(openResponse.status).toBe(201);
  const v1Gate = await openResponse.json() as OpenedPlannerGate;
  const v1Wait = wait(v1Gate.gateId);

  // Close initial v1 gate cleanly (simulating post-gate feedback loop as in real T3 usage).
  const initialDecision = await post(`/gates/${v1Gate.gateId}/decision`, {
    approved: false,
    expectedVersion: 1,
  });
  expect(initialDecision.status).toBe(200);
  expect((await v1Wait).status).toBe(200);

  const v1Sha = (await (await request(`/plans/${v1Gate.planId}/rounds/1`)).json()).round.contentSha256;
  const sse = await connectSse(request);
  await sse.next("ready");

  const feedbackResponse = await post(`/plans/${v1Gate.planId}/feedback`, {
    idempotencyKey: "mission-fb-1",
    expectedVersion: 1,
    feedback: "Update step 1 to clarify persistence",
    annotations: [{ id: "ann-1", type: "COMMENT", originalText: "Initial step 1.", text: "Explain persistence" }],
  });
  expect(feedbackResponse.status).toBe(200);
  const receipt = await feedbackResponse.json() as { delivery: string; persistedFeedbackId: string };
  expect(receipt.delivery).toBe("t3_thread");

  expect(delivered).toHaveLength(1);
  const deliveredBody = delivered[0]![1];
  expect(deliveredBody.split("\n", 1)[0]!.endsWith(`(${receipt.persistedFeedbackId})`)).toBe(true);
  expect(deliveredBody).toContain(`asis plan publish - --plan ${v1Gate.planId} --base-version 1 --applied-feedback ${receipt.persistedFeedbackId}`);

  // Publish v2 non-blockingly using the contract values.
  const v2Markdown = "# Mission Plan\n\nInitial step 1 with SQLite persistence.\n";
  const publishResponse = await post("/plans", {
    cwd: root,
    filePath: ".harness/plan.md",
    explicitPlanId: v1Gate.planId,
    markdown: v2Markdown,
    appliedFeedbackRef: receipt.persistedFeedbackId,
  }, token);
  expect(publishResponse.status).toBe(201);
  const published = await publishResponse.json();
  expect(published).toMatchObject({
    ok: true,
    planId: v1Gate.planId,
    version: 2,
    isNewVersion: true,
    appliedFeedbackRef: receipt.persistedFeedbackId,
    feedbackRound: 1,
    plan: { id: v1Gate.planId, version: 2, status: "active", activeGateId: null },
  });

  expect(await sse.next("plan.upserted")).toMatchObject({
    isNewVersion: true,
    plan: { id: v1Gate.planId, version: 2, status: "active", activeGateId: null },
  });
  expect((await (await request("/health")).json()).openGates).toBe(0);

  const detail = await (await request(`/plans/${v1Gate.planId}`)).json();
  expect(detail.plan.id).toBe(v1Gate.planId);
  expect(detail.currentRound).toMatchObject({
    version: 2,
    appliedFeedbackRef: receipt.persistedFeedbackId,
    feedbackRound: 1,
  });
  expect(detail.roundSnapshots).toEqual([
    { version: 1, plan: v1Markdown, round: null },
    { version: 2, plan: v2Markdown, round: 1, appliedFeedbackRef: receipt.persistedFeedbackId },
  ]);
  expect((await (await request(`/plans/${v1Gate.planId}/rounds/1`)).json()).round.contentSha256).toBe(v1Sha);
  expect(detail.feedbackHistory).toHaveLength(1);
  expect(detail.feedbackHistory[0].id).toBe(receipt.persistedFeedbackId);
  await sse.reader.cancel();
});

test("POST /plans rejects nonsense/foreign/stale markers, concurrent double-apply, same-bytes marker mismatch, and protects open gates", async () => {
  const { root, request, post, token, wait } = await fixture();
  const planA = await (await post("/plans", {
    cwd: root,
    filePath: ".harness/plan-a.md",
    markdown: "# Plan A\n\nV1.\n",
    threadId: "owner-thread",
    threadProvider: "t3",
    provider: "codex",
  }, token)).json() as { planId: string; plan: { identitySource: string; relativePath: string | null } };
  const planB = await (await post("/plans", {
    cwd: root,
    filePath: ".harness/plan-b.md",
    markdown: "# Plan B\n\nV1.\n",
  }, token)).json() as { planId: string };

  const fbA1 = await (await post(`/plans/${planA.planId}/feedback`, {
    idempotencyKey: "a1", expectedVersion: 1, feedback: "First feedback on A",
  })).json() as { persistedFeedbackId: string };
  const fbA2 = await (await post(`/plans/${planA.planId}/feedback`, {
    idempotencyKey: "a2", expectedVersion: 1, feedback: "Second feedback on A",
  })).json() as { persistedFeedbackId: string };
  const fbB1 = await (await post(`/plans/${planB.planId}/feedback`, {
    idempotencyKey: "b1", expectedVersion: 1, feedback: "Feedback on B",
  })).json() as { persistedFeedbackId: string };

  // Nonsense & cross-plan markers return 404.
  expect((await post("/plans", { cwd: root, explicitPlanId: planA.planId, markdown: "# Plan A\n\nV2.\n", baseVersion: 1, appliedFeedbackRef: "nonsense" }, token)).status).toBe(404);
  expect((await post("/plans", { cwd: root, explicitPlanId: planA.planId, markdown: "# Plan A\n\nV2.\n", baseVersion: 1, appliedFeedbackRef: fbB1.persistedFeedbackId }, token)).status).toBe(404);
  expect((await post("/plans", { cwd: root, explicitPlanId: planA.planId, markdown: "# Plan A\n\nV2.\n", baseVersion: 0, appliedFeedbackRef: fbA1.persistedFeedbackId }, token)).status).toBe(400);
  // Mismatched baseVersion vs feedback.version returns 409.
  expect((await post("/plans", { cwd: root, explicitPlanId: planA.planId, markdown: "# Plan A\n\nV2.\n", baseVersion: 2, appliedFeedbackRef: fbA1.persistedFeedbackId }, token)).status).toBe(409);

  // Concurrent double application with fbA1: one succeeds 201, one gets 409 feedback_already_applied.
  const v2Markdown = "# Plan A\n\nV2 from A1.\n";
  const [res1, res2] = await Promise.all([
    post("/plans", { cwd: root, explicitPlanId: planA.planId, markdown: v2Markdown, baseVersion: 1, appliedFeedbackRef: fbA1.persistedFeedbackId }, token),
    post("/plans", { cwd: root, explicitPlanId: planA.planId, markdown: "# Plan A\n\nV2 competing.\n", baseVersion: 1, appliedFeedbackRef: fbA1.persistedFeedbackId }, token),
  ]);
  const statuses = [res1.status, res2.status].sort((a, b) => a - b);
  expect(statuses).toEqual([201, 409]);

  // Same v2 bytes declared with fbA2 (different marker on v1) -> 409 conflict, preserving v2's original marker.
  const mismatch = await post("/plans", {
    cwd: root, explicitPlanId: planA.planId, markdown: v2Markdown, baseVersion: 1, appliedFeedbackRef: fbA2.persistedFeedbackId,
  }, token);
  expect(mismatch.status).toBe(409);
  const detailAfterV2 = await (await request(`/plans/${planA.planId}`)).json();
  expect(detailAfterV2.plan.version).toBe(2);
  expect(detailAfterV2.currentRound.appliedFeedbackRef).toBe(fbA1.persistedFeedbackId);

  // Stale baseVersion 1 when current version is 2 -> 409 version_conflict.
  const stale = await post("/plans", { cwd: root, explicitPlanId: planA.planId, markdown: "# Plan A\n\nStale from v1.\n", baseVersion: 1 }, token);
  expect(stale.status).toBe(409);

  // Publishing from disposable path/different thread preserves original plan path, identitySource, agentMeta, and ownership.
  const v3Clean = await post("/plans", {
    cwd: root, filePath: "tmp/disposable.md", explicitPlanId: planA.planId, markdown: "# Plan A\n\nV3 clean.\n",
    baseVersion: 2, appliedFeedbackRef: null, threadId: "hijack-thread", threadProvider: "t3", provider: "antigravity",
  }, token);
  expect(v3Clean.status).toBe(201);
  const detailV3 = await (await request(`/plans/${planA.planId}`)).json();
  expect(detailV3.plan).toMatchObject({
    version: 3,
    identitySource: planA.plan.identitySource,
    relativePath: ".harness/plan-a.md",
    latestThreadBinding: "t3:owner-thread",
    threadBindings: ["t3:owner-thread"],
    agentMeta: { provider: "codex", threadId: "owner-thread" },
  });

  // Open an active gate on v3 and prove rejected bad markers leave the gate open and alive.
  const gateV3 = await (await post("/gates", { cwd: root, explicitPlanId: planA.planId, markdown: "# Plan A\n\nV3 clean.\n" }, token)).json() as OpenedPlannerGate;
  const gateV3Wait = wait(gateV3.gateId);
  expect((await post("/plans", { cwd: root, explicitPlanId: planA.planId, markdown: "# Nope", baseVersion: 3, appliedFeedbackRef: "nonsense" }, token)).status).toBe(404);
  expect((await (await request("/health")).json()).openGates).toBe(1);
  expect((await post(`/gates/${gateV3.gateId}/decision`, { approved: true, expectedVersion: 3 })).status).toBe(200);
  expect(await (await gateV3Wait).json()).toMatchObject({ approved: true, version: 3 });
});

test("concept notes persist per repository, isolate different repos, and reject stale revisions", async () => {
  const repoA = makeRoot();
  const repoB = makeRoot();
  const store = createPlannerStore({ dataDir: makeRoot() });
  const { request, post, token } = await fixture(repoA, store);

  const planA1 = await (await post("/plans", { cwd: repoA, filePath: "plan-a1.md", markdown: "# Repo A1" }, token)).json();
  const planA2 = await (await post("/plans", { cwd: repoA, filePath: "plan-a2.md", markdown: "# Repo A2" }, token)).json();
  const planB = await (await post("/plans", { cwd: repoB, filePath: "plan-b.md", markdown: "# Repo B" }, token)).json();

  const sse = await connectSse(request);
  await sse.next("ready");

  const initialA = await request(`/plans/${planA1.planId}/concept-notes`);
  expect(initialA.status).toBe(200);
  expect(await initialA.json()).toMatchObject({ projectId: planA1.plan.projectId, revision: 0, notes: [] });

  const saveA = await request(`/plans/${planA1.planId}/concept-notes`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedRevision: 0,
      notes: [
        { id: "n1", title: "7 Seekers", runs: [{ text: "Reglas fijas", by: "human", mark: "yellow" }, { text: " cita", by: "paste" }] },
        { id: "empty-draft", title: "   ", runs: [{ text: "   ", by: "human" }] },
      ],
    }),
  });
  expect(saveA.status).toBe(200);
  const savedA = await saveA.json();
  expect(savedA.revision).toBe(1);
  expect(await sse.next("concept_notes.updated")).toMatchObject({
    type: "concept_notes.updated",
    projectId: planA1.plan.projectId,
    planId: planA1.planId,
    revision: 1,
  });
  expect(savedA.notes).toHaveLength(1);
  expect(savedA.notes[0]).toMatchObject({
    id: "n1",
    title: "7 Seekers",
    runs: [{ text: "Reglas fijas", by: "human", mark: "yellow" }, { text: " cita", by: "paste" }],
  });
  expect("mark" in savedA.notes[0].runs[1]).toBe(false);

  // Another plan in the SAME repo sees the same notes.
  const sharedA2 = await (await request(`/plans/${planA2.planId}/concept-notes`)).json();
  expect(sharedA2.notes.map((n: { title: string }) => n.title)).toEqual(["7 Seekers"]);
  expect(sharedA2.notes[0].runs).toEqual([
    { text: "Reglas fijas", by: "human", mark: "yellow" },
    { text: " cita", by: "paste" },
  ]);

  // A plan in a DIFFERENT repo is strictly isolated.
  const isolatedB = await (await request(`/plans/${planB.planId}/concept-notes`)).json();
  expect(isolatedB).toMatchObject({ projectId: planB.plan.projectId, revision: 0, notes: [] });

  // Stale expectedRevision returns 409 with current state.
  const conflict = await request(`/plans/${planA1.planId}/concept-notes`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevision: 0, notes: [{ id: "n2", title: "Stale", runs: [] }] }),
  });
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({ error: "revision_conflict", current: { revision: 1 } });

  // Malformed payloads and unknown plans fail closed.
  expect((await request(`/plans/${planA1.planId}/concept-notes`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ notes: [{ id: "bad", title: "Bad", runs: [{ text: "x", by: "unknown" }] }] }),
  })).status).toBe(400);
  expect((await request(`/plans/${planA1.planId}/concept-notes`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ notes: [{ id: "bad-mark", title: "Bad mark", runs: [{ text: "x", by: "human", mark: "neon" }] }] }),
  })).status).toBe(400);
  expect((await request("/plans/pln_000000000000000000000000/concept-notes")).status).toBe(404);
});

test("POST /plans/:id/approve approves without an active gate, wakes linked T3 thread, enforces 409 version_conflict, and resolves open gates", async () => {
  const delivered: Array<[string, string]> = [];
  const t3Local: PlannerT3LocalLike = {
    running: () => true,
    has: async (threadId) => threadId === "t3-approve-thread",
    send: async (threadId, message) => {
      delivered.push([threadId, message]);
      return { sent: true };
    },
  };
  const { root, request, post, open, wait, token } = await fixture(makeRoot(), undefined, t3Local);
  const sse = await connectSse(request);
  await sse.next("ready");

  // 1. Non-blocking plan (activeGateId === null) with T3 binding.
  const published = await (await post("/plans", {
    cwd: root,
    filePath: ".harness/approve-plan.md",
    markdown: "# Approve Plan\n\nStep 1.\n",
    threadId: "t3-approve-thread",
    threadProvider: "t3",
    provider: "codex",
  }, token)).json() as { planId: string; version: number; plan: { activeGateId: string | null } };
  expect(published.plan.activeGateId).toBeNull();
  await sse.next("plan.upserted");

  // Stale version returns 409 version_conflict.
  const staleRes = await post(`/plans/${published.planId}/approve`, { expectedVersion: 99 });
  expect(staleRes.status).toBe(409);
  expect(await staleRes.json()).toMatchObject({
    error: "version_conflict",
    expectedVersion: 99,
    currentVersion: 1,
    plan: { id: published.planId, status: "active", activeGateId: null },
  });

  // Approve without active gate.
  const approveRes = await post(`/plans/${published.planId}/approve`, { expectedVersion: 1 });
  expect(approveRes.status).toBe(200);
  expect(await approveRes.json()).toMatchObject({
    ok: true,
    planId: published.planId,
    version: 1,
    approved: true,
    delivery: "t3_thread",
    plan: { id: published.planId, status: "approved", activeGateId: null },
  });
  expect(await sse.next("plan.updated")).toMatchObject({
    plan: { id: published.planId, status: "approved", activeGateId: null },
  });
  expect(delivered).toHaveLength(1);
  expect(delivered[0]![0]).toBe("t3-approve-thread");
  expect(delivered[0]![1].split("\n", 1)[0]).toMatch(/\(pfb_[0-9a-f]+\)$/);
  expect(delivered[0]![1]).toContain(`Plan approved (v1)`);
  expect(delivered[0]![1]).toContain(published.planId);
  expect(delivered[0]![1]).toContain(".harness/approve-plan.md");

  // Idempotent repeat approve does not send a duplicate T3 wake.
  const repeatRes = await post(`/plans/${published.planId}/approve`, { expectedVersion: 1 });
  expect(repeatRes.status).toBe(200);
  expect(await repeatRes.json()).toMatchObject({
    ok: true,
    planId: published.planId,
    version: 1,
    approved: true,
    plan: { id: published.planId, status: "approved" },
  });
  expect(delivered).toHaveLength(1);

  // 2. Plan with an open active gate resolves the gate through POST /plans/:id/approve.
  const gated = await open("gated-approve", "# Gated Plan\n\nStep 1.\n");
  const gateWait = wait(gated.gateId);
  const gatedApprove = await post(`/plans/${gated.planId}/approve`, { expectedVersion: gated.version });
  expect(gatedApprove.status).toBe(200);
  expect(await gatedApprove.json()).toMatchObject({
    ok: true,
    planId: gated.planId,
    version: gated.version,
    approved: true,
    delivery: "gate",
    gateId: gated.gateId,
    plan: { id: gated.planId, status: "approved", activeGateId: null },
  });
  expect(await (await gateWait).json()).toMatchObject({ approved: true, gateId: gated.gateId });

  await sse.reader.cancel();
});

test("POST /plans/:id/approve handles settled plans, orphaned activeGateId, and T3 unreachable fallback", async () => {
  const root = makeRoot();
  const store = createPlannerStore(root);
  const t3Local: PlannerT3LocalLike = {
    running: () => false,
    has: async () => false,
    send: async () => ({ sent: false, unreachable: true }),
  };
  const { request, post, token } = await fixture(root, store, t3Local);

  // 1. Orphaned activeGateId on disk (not open in gateHub) still approves cleanly
  //    and surfaces deliveryNote: "t3_unreachable" when T3 cannot be reached.
  const orphanedPlan = await (await post("/plans", {
    cwd: root,
    filePath: ".harness/orphaned-approve.md",
    markdown: "# Orphaned Gate Plan\n",
    threadId: "t3-unreachable-thread",
    threadProvider: "t3",
    provider: "codex",
  }, token)).json() as { planId: string; version: number };

  await store.setActiveGate(orphanedPlan.planId, "gate_orphaned_stale", "waiting");

  const orphanRes = await post(`/plans/${orphanedPlan.planId}/approve`, { expectedVersion: 1 });
  expect(orphanRes.status).toBe(200);
  expect(await orphanRes.json()).toMatchObject({
    ok: true,
    planId: orphanedPlan.planId,
    version: 1,
    approved: true,
    delivery: "stored",
    deliveryNote: "t3_unreachable",
    plan: { id: orphanedPlan.planId, status: "approved", activeGateId: null },
  });

  // 2. Settled plan rejects with 409 plan_settled including expectedVersion and plan.
  const settledPlan = await (await post("/plans", {
    cwd: root,
    filePath: ".harness/settled-approve.md",
    markdown: "# Settled Plan\n",
    provider: "codex",
  }, token)).json() as { planId: string; version: number };
  expect((await request(`/plans/${settledPlan.planId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status: "settled" }),
  })).status).toBe(200);

  const settledRes = await post(`/plans/${settledPlan.planId}/approve`, { expectedVersion: 1 });
  expect(settledRes.status).toBe(409);
  expect(await settledRes.json()).toMatchObject({
    error: "plan_settled",
    expectedVersion: 1,
    currentVersion: 1,
    plan: { id: settledPlan.planId, status: "settled" },
  });
});

test("GET /gates/:id/wait?waitMs returns pending chunks without orphaning and validates waitMs", async () => {
  const { request, post, open, token, health } = await fixture();
  const sse = await connectSse(request);
  await sse.next("ready");

  const gate = await open("router-chunk-wait", "# Chunked Wait\n");
  await sse.next("plan.upserted");
  await sse.next("gate.opened");

  const chunk = await request(`/gates/${gate.gateId}/wait?waitMs=20`, { headers: token });
  expect(chunk.status).toBe(200);
  expect(chunk.headers.get("Cache-Control")).toBe("no-store");
  expect(await chunk.json()).toEqual({
    pending: true,
    gateId: gate.gateId,
    planId: gate.planId,
    version: gate.version,
  });

  const detail = await (await request(`/plans/${gate.planId}`)).json() as { plan: { activeGateId: string | null; status: string } };
  expect(detail.plan).toMatchObject({ activeGateId: gate.gateId, status: "waiting" });
  expect(await health()).toMatchObject({ openGates: 1 });

  for (const invalid of ["0", "-5", "abc", "1.5", ""]) {
    const bad = await request(`/gates/${gate.gateId}/wait?waitMs=${encodeURIComponent(invalid)}`, { headers: token });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "invalid_wait_ms" });
  }
  expect(await health()).toMatchObject({ openGates: 1 });

  // Resolve and verify no gate.orphaned SSE was emitted before resolution.
  const nextChunk = request(`/gates/${gate.gateId}/wait?waitMs=999999`, { headers: token });
  expect((await post(`/gates/${gate.gateId}/decision`, { approved: true, expectedVersion: gate.version })).status).toBe(200);
  expect(await (await nextChunk).json()).toMatchObject({ gateId: gate.gateId, planId: gate.planId, approved: true });
  expect(await sse.next("gate.resolved")).toMatchObject({ gate: { gateId: gate.gateId, status: "approved" } });
  await sse.reader.cancel();
});

test("POST /plans/:id/approve and /feedback after a pending wait chunk resolve through the active gate", async () => {
  const { request, post, open, token, health } = await fixture();

  // 1. Approve after pending chunk.
  const gateA = await open("w2-approve-after-pending", "# Plan A\n");
  const pendingA = await request(`/gates/${gateA.gateId}/wait?waitMs=15`, { headers: token });
  expect(pendingA.status).toBe(200);
  expect(await pendingA.json()).toMatchObject({ pending: true, gateId: gateA.gateId });

  const approveRes = await post(`/plans/${gateA.planId}/approve`, { expectedVersion: gateA.version });
  expect(approveRes.status).toBe(200);
  expect(await approveRes.json()).toMatchObject({
    ok: true,
    planId: gateA.planId,
    version: gateA.version,
    approved: true,
    delivery: "gate",
    gateId: gateA.gateId,
    plan: { id: gateA.planId, status: "approved", activeGateId: null },
  });
  const nextA = await request(`/gates/${gateA.gateId}/wait?waitMs=15`, { headers: token });
  expect(nextA.status).toBe(200);
  expect(await nextA.json()).toMatchObject({ gateId: gateA.gateId, planId: gateA.planId, version: gateA.version, approved: true });

  // 2. Feedback after pending chunk.
  const gateB = await open("w2-feedback-after-pending", "# Plan B\n");
  const pendingB = await request(`/gates/${gateB.gateId}/wait?waitMs=15`, { headers: token });
  expect(pendingB.status).toBe(200);
  expect(await pendingB.json()).toMatchObject({ pending: true, gateId: gateB.gateId });

  const fbRes = await post(`/plans/${gateB.planId}/feedback`, {
    idempotencyKey: "after-pending-fb",
    expectedVersion: gateB.version,
    feedback: "Revise after pending",
  });
  expect(fbRes.status).toBe(200);
  expect(await fbRes.json()).toMatchObject({
    ok: true,
    delivery: "gate",
    gateId: gateB.gateId,
    plan: { id: gateB.planId, status: "active", activeGateId: null },
  });
  const nextB = await request(`/gates/${gateB.gateId}/wait?waitMs=15`, { headers: token });
  expect(nextB.status).toBe(200);
  expect(await nextB.json()).toMatchObject({
    gateId: gateB.gateId,
    planId: gateB.planId,
    version: gateB.version,
    approved: false,
    feedback: "Revise after pending",
  });
  expect(await health()).toMatchObject({ openGates: 0 });
});
