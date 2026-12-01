import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join, parse } from "node:path";
import { computeSha256, createPlannerStore, plannerGitEnv, type PlannerStoreLike } from "./index.ts";

const SESSION_KEYS = ["T3CODE_THREAD_ID", "CODEX_THREAD_ID", "ANTIGRAVITY_CONVERSATION_ID", "ANTIGRAVITY_SOURCE_METADATA"] as const;
let saved: (string | undefined)[];
let scratch: string;
let dataDir: string;
let project: string;
let store: PlannerStoreLike;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "planner-store-")));
  dataDir = mkdtempSync(join(scratch, "data-"));
  project = join(scratch, "orchard");
  mkdirSync(project);
  store = createPlannerStore({ dataDir });
  saved = SESSION_KEYS.map((key) => process.env[key]);
  for (const key of SESSION_KEYS) delete process.env[key];
});

afterEach(() => {
  SESSION_KEYS.forEach((key, index) => {
    const value = saved[index];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  });
  rmSync(scratch, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    env: {
      ...plannerGitEnv(),
      GIT_CONFIG_GLOBAL: devNull,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Planner fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.com",
      GIT_COMMITTER_NAME: "Planner fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.com",
    },
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

function worktrees(): [string, string] {
  git(project, "init", "-q");
  git(project, "commit", "--allow-empty", "-qm", "initial");
  const a = join(scratch, "work-a");
  const b = join(scratch, "work-b");
  git(project, "worktree", "add", "-q", "-b", "a", a);
  git(project, "worktree", "add", "-q", "-b", "b", b);
  return [a, b];
}

test("parallel threads on sibling worktrees stay separate in one project", async () => {
  const [a, b] = worktrees();
  const filePath = ".harness/plan.md";
  const [first, second] = await Promise.all([
    store.upsertPlanRound({ cwd: a, filePath, threadId: "verel", markdown: "# Verel" }),
    store.upsertPlanRound({ cwd: b, filePath, threadId: "diseno-navideno", markdown: "# Diseño navideño" }),
  ]);
  expect(first.plan.id).not.toBe(second.plan.id);
  expect(first.plan.allowedRoot).toBe(a);
  expect(second.plan.allowedRoot).toBe(b);
  await store.setActiveGate(first.plan.id, "gate-a", "waiting");
  await store.updatePlan(first.plan.id, { pinned: true });
  const projects = await store.listProjects();
  expect(projects).toEqual([expect.objectContaining({
    id: first.plan.projectId, canonicalRoot: project, planCount: 2, waitingCount: 1,
  })]);
  expect((await store.listPlans({ projectId: first.plan.projectId })).map((plan) => plan.id))
    .toEqual([first.plan.id, second.plan.id]);
  expect((await store.listPlans({ status: "waiting" })).map((plan) => plan.id)).toEqual([first.plan.id]);
  expect((await store.getRound(first.plan.id, 1))?.content).toBe("# Verel");
  expect((await store.getRound(second.plan.id, 1))?.content).toBe("# Diseño navideño");
});

test("parallel threads editing the same absolute mission path get independent rounds", async () => {
  const [a] = worktrees();
  const filePath = join(a, ".harness", "plan.md");
  const results = await Promise.all(["verel", "diseno-navideno"].map((threadId) =>
    store.upsertPlanRound({ cwd: a, filePath, threadId, markdown: threadId })));
  expect(new Set(results.map(({ plan }) => plan.id)).size).toBe(2);
  expect(results.map(({ round }) => [round.version, round.content])).toEqual([[1, "verel"], [1, "diseno-navideno"]]);
});

test("an explicit canonical id continues a Codex plan in Antigravity on another worktree", async () => {
  const [a, b] = worktrees();
  const filePath = ".harness/plan.md";
  process.env.CODEX_THREAD_ID = "codex-acct-1";
  const first = await store.upsertPlanRound({ cwd: a, filePath, markdown: "# First" });

  delete process.env.CODEX_THREAD_ID;
  process.env.ANTIGRAVITY_CONVERSATION_ID = "agy-conv-2";
  const next = await store.upsertPlanRound({
    cwd: b, filePath, markdown: "# Next", explicitPlanId: first.plan.id,
  });
  expect(first.plan.version).toBe(1);
  expect(next.plan).toMatchObject({
    id: first.plan.id,
    version: 2,
    allowedRoot: b,
    threadBindings: ["codex:codex-acct-1", "antigravity:agy-conv-2"],
    agentMeta: { threadId: "agy-conv-2", provider: "antigravity", worktreePath: b },
  });
  expect(await store.listPlans()).toHaveLength(1);
});

test("a concurrent thread lookup sees the preceding explicit bind even if its Git resolves first", async () => {
  git(project, "init", "-q");
  const cwd = project;
  const { plan } = await store.upsertPlanRound({ cwd, markdown: "# First", explicitPlanId: "auth" });
  let releaseGit!: (code: number) => void;
  const explicitGit = new Promise<number>((resolve) => { releaseGit = resolve; });
  const gitReply = (exited: Promise<number>) => ({
    stdout: new Blob([`${project}\n.git\n.git\n`]).stream(),
    kill: () => {},
    exited,
  }) as ReturnType<typeof Bun.spawn>;
  const spawn = spyOn(Bun, "spawn")
    .mockImplementationOnce(() => gitReply(explicitGit))
    .mockImplementationOnce(() => gitReply(Promise.resolve(0)));
  const binding = { cwd, threadId: "agy-2", provider: "antigravity" };
  try {
    const explicit = store.upsertPlanRound({ ...binding, markdown: "# Bind", explicitPlanId: plan.id });
    const implicit = store.upsertPlanRound({ ...binding, markdown: "# Continue" });
    const completed = Promise.all([explicit, implicit]);
    await Bun.sleep(0);
    releaseGit(0);
    const results = await completed;
    expect(results.map(({ plan }) => [plan.id, plan.version])).toEqual([[plan.id, 2], [plan.id, 3]]);
    expect(await store.listProjects()).toEqual([expect.objectContaining({ planCount: 1 })]);
  } finally {
    releaseGit(0);
    spawn.mockRestore();
  }
});

test("updatePlan can bind a thread while its concurrent upsert resolves Git", async () => {
  const cwd = project;
  const { plan } = await store.upsertPlanRound({ cwd, markdown: "# First", explicitPlanId: "auth" });
  const [next, bound] = await Promise.all([
    store.upsertPlanRound({ cwd, markdown: "# Continue", threadId: "agy-2", provider: "antigravity" }),
    store.updatePlan(plan.id, { bindThread: "agy-2" }),
  ]);
  expect(bound?.threadBindings).toEqual(["agy-2"]);
  expect(next.plan).toMatchObject({ id: plan.id, version: 2 });
  expect(await store.listProjects()).toEqual([expect.objectContaining({ planCount: 1 })]);
});

test("a bare thread binding continues Codex in Antigravity without an explicit plan id", async () => {
  const [a, b] = worktrees();
  const filePath = ".harness/plan.md";
  process.env.CODEX_THREAD_ID = "codex-acct-1";
  const first = await store.upsertPlanRound({ cwd: a, filePath, markdown: "# First" });
  await expect(store.updatePlan(first.plan.id, { bindThread: "bad\0id" })).rejects.toThrow();
  await store.updatePlan(first.plan.id, { bindThread: "agy-conv-2" });
  await store.updatePlan(first.plan.id, { bindThread: "agy-conv-2" });

  delete process.env.CODEX_THREAD_ID;
  process.env.ANTIGRAVITY_CONVERSATION_ID = "agy-conv-2";
  const next = await store.upsertPlanRound({ cwd: b, filePath, markdown: "# Next" });
  expect(first.plan.version).toBe(1);
  expect(next.plan).toMatchObject({
    id: first.plan.id, version: 2, allowedRoot: b, identitySource: "thread-binding",
    threadBindings: ["codex:codex-acct-1", "agy-conv-2", "antigravity:agy-conv-2"],
  });
  expect(await store.listPlans()).toHaveLength(1);
});

test("both explicit and frontmatter canonical ids reject cross-project reuse without a disk write", async () => {
  const { plan } = await store.upsertPlanRound({ cwd: project, markdown: "# Original" });
  const another = join(scratch, "other");
  mkdirSync(another);
  const planFile = join(dataDir, "planner", "plans", plan.id, "plan.json");
  const before = readFileSync(planFile);
  await expect(store.upsertPlanRound({
    cwd: another, markdown: "# Hijack", explicitPlanId: plan.id,
  })).rejects.toThrow("project_mismatch");
  await expect(store.upsertPlanRound({
    cwd: another, markdown: `---\nasis_plan_id: ${plan.id}\n---\n# Hijack`,
  })).rejects.toThrow("project_mismatch");
  expect(readFileSync(planFile)).toEqual(before);
  expect(await store.listPlans()).toHaveLength(1);
  expect(await store.getRound(plan.id, 2)).toBeNull();
});

test("direct and aliased secret inputs fail before planner directories exist", async () => {
  writeFileSync(join(project, ".env"), "SECRET=fixture");
  symlinkSync(".env.production", join(project, "missing.md"));
  symlinkSync(".env", join(project, "alias.md"));
  for (const filePath of [".env", "missing.md", "missing-dir/../alias.md"]) {
    await expect(store.upsertPlanRound({ cwd: project, filePath, markdown: "SECRET=fixture" }))
      .rejects.toThrow("secret file");
    expect(existsSync(join(dataDir, "planner"))).toBe(false);
  }
  expect(await store.listPlans()).toEqual([]);
});

test("rejects secret aliases reached after expanding links before parent traversal", async () => {
  const deep = join(scratch, "deep");
  const external = join(deep, "real-project");
  const internal = join(project, "real", "sub");
  const absoluteAlias = join(scratch, "project-link");
  mkdirSync(external, { recursive: true });
  mkdirSync(internal, { recursive: true });
  symlinkSync(external, join(project, "sub"), "dir");
  symlinkSync(external, absoluteAlias, "dir");
  symlinkSync("real/sub", join(project, "link-sub"), "dir");
  writeFileSync(join(deep, ".env"), "SECRET=fixture");
  writeFileSync(join(project, "real", ".env"), "SECRET=fixture");
  symlinkSync(".env", join(deep, "alias.md"));
  symlinkSync(".env", join(project, "real", "alias.md"));
  symlinkSync(".env.production", join(deep, "dangling.md"));

  for (const filePath of ["sub/../alias.md", `${absoluteAlias}/../alias.md`, "link-sub/../alias.md", "sub/../dangling.md"]) {
    await expect(store.upsertPlanRound({ cwd: project, filePath, markdown: "SECRET=fixture" }))
      .rejects.toThrow("secret file");
    expect(existsSync(join(dataDir, "planner"))).toBe(false);
  }
});

test("a symlinked cwd checks relative paths against the real project before writing", async () => {
  const parent = join(scratch, "deep");
  const realProject = join(parent, "real-project");
  const cwd = join(scratch, "project-link");
  mkdirSync(realProject, { recursive: true });
  symlinkSync(realProject, cwd, "dir");
  writeFileSync(join(parent, ".env"), "SECRET=fixture");
  symlinkSync(".env", join(parent, "alias.md"));
  await expect(store.upsertPlanRound({ cwd, filePath: "../alias.md", markdown: "SECRET=fixture" }))
    .rejects.toThrow("secret file");
  expect(existsSync(join(dataDir, "planner"))).toBe(false);
});

test("rejects root and blank cwd inputs without creating a readable plan", async () => {
  for (const cwd of [parse(project).root, "", " \t"]) {
    await expect(store.upsertPlanRound({ cwd, markdown: "# Fixture" })).rejects.toThrow();
  }
  expect(existsSync(join(dataDir, "planner"))).toBe(false);
});

test("an absolute dedicated path through a project alias keeps its dedicated identity", async () => {
  const alias = join(scratch, "project-link");
  symlinkSync(project, alias, "dir");
  const relativePath = ".harness/plans/auth.md";
  const { plan } = await store.upsertPlanRound({
    cwd: project, filePath: join(alias, relativePath), markdown: "# First", threadId: "thread",
  });
  const { plan: second } = await store.upsertPlanRound({
    cwd: project, filePath: relativePath, markdown: "# Next", threadId: "other",
  });
  expect(plan).toMatchObject({ relativePath, identitySource: "dedicated-path" });
  expect(second).toMatchObject({ id: plan.id, version: 2 });
});

test("parent traversal through an external link uses the POSIX destination for plan identity", async () => {
  const deep = join(scratch, "deep");
  mkdirSync(join(deep, "sub"), { recursive: true });
  symlinkSync(join(deep, "sub"), join(project, "sub"), "dir");
  const filePath = ".harness/plans/auth.md";
  const external = await store.upsertPlanRound({
    cwd: project, filePath: `sub/../${filePath}`, markdown: "# Auth",
  });
  const direct = await store.upsertPlanRound({
    cwd: project, filePath: join(deep, filePath), markdown: "# Revised auth",
  });
  expect(external.plan.identitySource).not.toBe("dedicated-path");
  expect(direct.plan.id).toBe(external.plan.id);
});

test("corrupt plan records are skipped in lists and binding lookups", async () => {
  const thread = { cwd: project, threadId: "same-thread" };
  const { plan } = await store.upsertPlanRound({ ...thread, markdown: "# Original" });
  const plans = join(dataDir, "planner", "plans");
  const syntaxId = `pln_${"0".repeat(24)}`;
  const shapeId = `pln_${"f".repeat(24)}`;
  mkdirSync(join(plans, syntaxId));
  mkdirSync(join(plans, shapeId));
  writeFileSync(join(plans, syntaxId, "plan.json"), "{");
  writeFileSync(join(plans, shapeId, "plan.json"), JSON.stringify({
    ...plan, id: shapeId, threadBindings: 4,
  }));

  await expect(store.getPlan(syntaxId)).rejects.toThrow("Invalid JSON");
  await expect(store.getPlan(shapeId)).rejects.toThrow("Invalid plan record");
  expect(await store.listPlans()).toEqual([plan]);
  expect(await store.listProjects()).toEqual([expect.objectContaining({ planCount: 1 })]);
  const next = await store.upsertPlanRound({ ...thread, markdown: "# Next" });
  expect(next.plan).toMatchObject({ id: plan.id, version: 2 });
});

test("a malformed round is rejected before it can be returned or reused", async () => {
  const input = { cwd: project, explicitPlanId: "auth", markdown: "# Original" };
  const { plan, round } = await store.upsertPlanRound(input);
  const dir = join(dataDir, "planner", "plans", plan.id);
  const planFile = join(dir, "plan.json");
  const before = readFileSync(planFile);
  writeFileSync(join(dir, "rounds", "v1.json"), JSON.stringify({ ...round, content: 12 }));
  await expect(store.getRound(plan.id, 1)).rejects.toThrow("Invalid round 1");
  await expect(store.getPlan(plan.id)).rejects.toThrow("Invalid round 1");
  await expect(store.upsertPlanRound({ ...input, title: "Changed" })).rejects.toThrow("Invalid round 1");
  expect(readFileSync(planFile)).toEqual(before);
  expect((await store.updatePlan(plan.id, { pinned: true }))?.pinned).toBe(true);
});

test("updatePlan trims a title and preserves it when a later patch supplies blanks", async () => {
  const { plan } = await store.upsertPlanRound({ cwd: project, markdown: "# Original" });
  expect(await store.updatePlan(plan.id, { title: "  New title \t" })).toMatchObject({ title: "New title" });
  for (const title of ["", " \t "]) {
    expect(await store.updatePlan(plan.id, { title, pinned: true })).toMatchObject({ title: "New title", pinned: true });
  }
});

test("an identical digest keeps the version, decision and original round while metadata updates", async () => {
  const [a, b] = worktrees();
  const markdown = "# Same";
  const { plan, round } = await store.upsertPlanRound({
    cwd: a, markdown, filePath: ".harness/plan.md", explicitPlanId: "auth",
  });
  await store.updatePlan(plan.id, { status: "settled" });
  const duplicate = await store.upsertPlanRound({
    cwd: b, markdown, explicitPlanId: plan.id, title: " Reviewed ", threadId: "next",
  });
  expect(duplicate.isNewVersion).toBe(false);
  expect(duplicate.round).toEqual(await store.getRound(plan.id, 1));
  expect(duplicate.round.contentSha256).toBe(round.contentSha256);
  expect(duplicate.plan).toMatchObject({
    version: 1, status: "settled", allowedRoot: b, relativePath: ".harness/plan.md",
    title: "Reviewed", threadBindings: ["next"],
  });
  const changed = await store.upsertPlanRound({
    cwd: b, markdown: "# Changed", explicitPlanId: plan.id, appliedFeedbackRef: "review-1",
  });
  expect(changed.isNewVersion).toBe(true);
  expect(changed.plan).toMatchObject({ version: 2, status: "active", title: "Reviewed", relativePath: ".harness/plan.md" });
  expect(changed.round).toMatchObject({ version: 2, appliedFeedbackRef: "review-1" });
});

test("a stale approval returns version 2 and leaves the active gate and plan bytes intact", async () => {
  const { plan } = await store.upsertPlanRound({ cwd: project, markdown: "v1" });
  const gateId = "gate-one";
  await store.setActiveGate(plan.id, gateId, "waiting");
  await store.upsertPlanRound({ cwd: project, markdown: "v2", explicitPlanId: plan.id });
  const planFile = join(dataDir, "planner", "plans", plan.id, "plan.json");
  const before = readFileSync(planFile);
  const decision = await store.applyDecision({ planId: plan.id, expectedVersion: 1, approved: true, gateId });
  expect(decision).toMatchObject({
    ok: false,
    reason: "version_conflict",
    currentVersion: 2,
    plan: { version: 2, status: "waiting", activeGateId: gateId },
    currentRound: { version: 2, content: "v2" },
  });
  expect(readFileSync(planFile)).toEqual(before);
  expect(await store.applyDecision({ planId: plan.id, expectedVersion: 2, approved: true, gateId }))
    .toMatchObject({ ok: true, plan: { status: "approved", activeGateId: null } });
});

test("ten concurrent upserts publish each round atomically and preserve the history witness", async () => {
  const witness = join(dataDir, "history", "witness.txt");
  mkdirSync(join(dataDir, "history"));
  writeFileSync(witness, "historical bytes\n");
  const sourcePath = join(project, "canary.md");
  writeFileSync(sourcePath, "# Prueba canaria café\n");
  const sourceBytes = readFileSync(sourcePath, "utf8");
  const digest = computeSha256(sourceBytes);
  const results = await Promise.all(Array.from({ length: 10 }, (_, index) =>
    store.upsertPlanRound({ cwd: project, threadId: "concurrent", markdown: index === 0 ? sourceBytes : `# Round ${index}` })));
  const reopened = createPlannerStore({ dataDir });
  const planId = results[0].plan.id;
  expect(await reopened.listProjects()).toEqual([expect.objectContaining({ planCount: 1 })]);
  const snapshot = await reopened.getPlan(planId);
  expect(snapshot?.plan.version).toBe(10);
  expect(snapshot?.rounds.map((round) => round.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(snapshot?.rounds.every((round) => !("content" in round))).toBe(true);
  expect(snapshot?.currentRound.version).toBe(10);

  for (const { round } of results) {
    const persisted = await reopened.getRound(planId, round.version);
    expect(persisted?.content).toBe(round.content);
    expect(persisted?.contentSha256).toBe(computeSha256(round.content));
  }
  const canary = await reopened.getRound(planId, results[0].round.version);
  expect(canary?.contentSha256).toBe(digest);
  expect(Buffer.from(canary!.content)).toEqual(readFileSync(sourcePath));

  const planner = join(dataDir, "planner");
  const plans = join(planner, "plans");
  const planDir = join(plans, planId);
  const rounds = join(planDir, "rounds");
  expect(readdirSync(planner)).toEqual(["plans"]);
  expect(readdirSync(plans)).toEqual([planId]);
  expect(readdirSync(planDir).sort()).toEqual(["plan.json", "rounds"]);
  expect(readdirSync(rounds).sort()).toEqual(Array.from({ length: 10 }, (_, index) => `v${index + 1}.json`).sort());
  expect(readFileSync(witness, "utf8")).toBe("historical bytes\n");

  if (process.platform !== "win32") {
    for (const dir of [planner, plans, planDir, rounds]) expect(statSync(dir).mode & 0o777).toBe(0o700);
    for (const file of [join(planDir, "plan.json"), ...readdirSync(rounds).map((entry) => join(rounds, entry))]) {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  }
});

test("reads docs from the active worktree root and rejects bad plan ids, traversal, links and secrets", async () => {
  const [a] = worktrees();
  const src = join(a, "src");
  mkdirSync(src);
  const path = join(a, "doc.md");
  writeFileSync(path, "# Document");
  writeFileSync(join(a, ".env"), "SECRET=fixture");
  symlinkSync(join(project, "missing.md"), join(a, "escape.md"));
  const { plan } = await store.upsertPlanRound({ cwd: src, markdown: "# Plan" });
  for (const id of ["../escape", "pln_" + "0".repeat(24)]) {
    expect(await store.readPlanDoc(id, "doc.md")).toMatchObject({ ok: false, status: 404 });
    expect(await store.applyDecision({ planId: id, expectedVersion: 1, approved: true, gateId: "gate" }))
      .toEqual({ ok: false, reason: "not_found" });
    expect(await store.updatePlan(id, { pinned: true })).toBeNull();
    expect(await store.setActiveGate(id, "gate")).toBeNull();
  }
  for (const path of ["../outside.md", "escape.md", ".env"]) {
    expect(await store.readPlanDoc(plan.id, path)).toMatchObject({ ok: false, status: 403 });
  }
  expect(await store.readPlanDoc(plan.id, "doc.md")).toEqual({ ok: true, resolvedPath: path, content: "# Document" });
});

test("moving a binding to a different plan leaves a renamed legacy plan unable to take it back", async () => {
  const thread = { threadId: "thread-a", threadProvider: "t3", provider: "codex" };
  const binding = "t3:thread-a";
  const first = (await store.upsertPlanRound({ ...thread, cwd: project, markdown: "# Original" })).plan;
  const firstFile = join(dataDir, "planner", "plans", first.id, "plan.json");
  const { latestThreadBinding: _, ...legacy } = first;
  writeFileSync(firstFile, JSON.stringify(legacy));
  expect(await store.updatePlan(first.id, { pinned: true })).toMatchObject({ latestThreadBinding: binding });
  const second = (await store.upsertPlanRound({
    ...thread, cwd: project, markdown: "# New", explicitPlanId: "new",
  })).plan;
  expect(second.id).not.toBe(first.id);
  expect(await store.updatePlan(first.id, { title: "Renamed" })).toMatchObject({ threadBindings: [], latestThreadBinding: null });
  expect((await store.upsertPlanRound({ ...thread, cwd: project, markdown: "# Revised" })).plan.id).toBe(second.id);
  expect(await store.updatePlan(first.id, { bindThread: binding })).toMatchObject({ latestThreadBinding: binding });
  expect((await store.getPlan(second.id))?.plan).toMatchObject({ latestThreadBinding: null, threadBindings: [] });
});

test("feedback rounds survive clean edits, deduplication and legacy records", async () => {
  const first = await store.upsertPlanRound({ cwd: project, filePath: "plan.md", markdown: "v1" });
  const id = first.plan.id;
  const save = (markdown: string) => store.upsertPlanRound({ cwd: project, explicitPlanId: id, markdown });
  const feedback = async (version: number) => store.recordPlanFeedback(id, {
    id: `f${version}`, planId: id, version, idempotencyKey: `f${version}`,
    feedback: "change", delivery: "stored", createdAt: new Date().toISOString(),
  });
  await feedback(1);
  expect((await save("v2")).round.feedbackRound).toBe(1);
  expect((await save("v2")).isNewVersion).toBe(false);
  await feedback(2);
  expect((await save("v3")).round.feedbackRound).toBe(2);
  expect((await save("v4")).round.feedbackRound).toBeNull();
  await feedback(4);
  expect((await save("v5")).round.feedbackRound).toBe(3);
  const path = join(dataDir, "planner", "plans", id, "rounds", "v2.json");
  const legacy = JSON.parse(readFileSync(path, "utf8"));
  delete legacy.feedbackRound;
  writeFileSync(path, JSON.stringify(legacy));
  expect((await store.getPlan(id))?.roundSnapshots.map(({ round }) => round)).toEqual([null, 1, 2, null, 3]);
  expect(JSON.parse(readFileSync(path, "utf8")).feedbackRound).toBeUndefined();
});

test("snapshot history keeps the newest contiguous window within version and byte limits", async () => {
  const first = await store.upsertPlanRound({ cwd: project, filePath: "plan.md", markdown: "v1" });
  for (let i = 2; i <= 15; i++) await store.upsertPlanRound({ cwd: project, explicitPlanId: first.plan.id, markdown: `v${i}` });
  expect((await store.getPlan(first.plan.id))?.roundSnapshots.map((s) => s.version)).toEqual(Array.from({ length: 12 }, (_, i) => i + 4));
  await store.upsertPlanRound({ cwd: project, explicitPlanId: first.plan.id, markdown: "é".repeat(1024 * 1024) });
  expect((await store.getPlan(first.plan.id))?.roundSnapshots.map((s) => s.version)).toEqual([16]);
  await store.upsertPlanRound({ cwd: project, explicitPlanId: first.plan.id, markdown: "x".repeat(2 * 1024 * 1024 + 1) });
  expect((await store.getPlan(first.plan.id))?.roundSnapshots.map((s) => s.version)).toEqual([17]);
});

test("corrupt feedback.json does not block publishing a new revision or reading plan detail", async () => {
  const first = await store.upsertPlanRound({ cwd: project, filePath: "plan.md", markdown: "v1" });
  const feedbackFile = join(dataDir, "planner", "plans", first.plan.id, "feedback.json");
  writeFileSync(feedbackFile, "{not valid json");
  const second = await store.upsertPlanRound({ cwd: project, explicitPlanId: first.plan.id, markdown: "v2" });
  expect(second.round.version).toBe(2);
  expect(second.round.feedbackRound).toBeNull();
  const detail = await store.getPlan(first.plan.id);
  expect(detail?.roundSnapshots.map((s) => s.version)).toEqual([1, 2]);
});

test("appliedFeedbackRef trims whitespace, explicit null leaves clean edits unrounded, and v1 bytes stay intact", async () => {
  const first = await store.upsertPlanRound({ cwd: project, filePath: ".harness/plan.md", markdown: "# V1\n\nOriginal\n" });
  const id = first.plan.id;
  const v1File = join(dataDir, "planner", "plans", id, "rounds", "v1.json");
  const v1Before = readFileSync(v1File);
  const v1Digest = computeSha256(first.round.content);

  await store.recordPlanFeedback(id, {
    id: "pfb_00112233445566778899",
    planId: id,
    version: 1,
    idempotencyKey: "k1",
    feedback: "Update section 2",
    delivery: "t3_thread",
    createdAt: new Date().toISOString(),
  });

  const clean = await store.upsertPlanRound({
    cwd: project,
    explicitPlanId: id,
    markdown: "# V1\n\nClean typo fix\n",
    appliedFeedbackRef: null,
  });
  expect(clean.round).toMatchObject({ version: 2, appliedFeedbackRef: null, feedbackRound: null });

  const linked = await store.upsertPlanRound({
    cwd: project,
    explicitPlanId: id,
    markdown: "# V1\n\nOriginal\n\n## Section 2\nUpdated\n",
    appliedFeedbackRef: "  pfb_00112233445566778899  ",
  });
  expect(linked.round).toMatchObject({
    version: 3,
    appliedFeedbackRef: "pfb_00112233445566778899",
    feedbackRound: 1,
  });
  expect(readFileSync(v1File)).toEqual(v1Before);
  expect((await store.getRound(id, 1))?.contentSha256).toBe(v1Digest);

  const detail = await store.getPlan(id);
  expect(detail?.rounds.map((r) => ({ version: r.version, appliedFeedbackRef: r.appliedFeedbackRef, feedbackRound: r.feedbackRound }))).toEqual([
    { version: 1, appliedFeedbackRef: undefined, feedbackRound: null },
    { version: 2, appliedFeedbackRef: null, feedbackRound: null },
    { version: 3, appliedFeedbackRef: "pfb_00112233445566778899", feedbackRound: 1 },
  ]);
  expect(detail?.roundSnapshots.map((s) => ({ version: s.version, round: s.round, appliedFeedbackRef: s.appliedFeedbackRef }))).toEqual([
    { version: 1, round: null },
    { version: 2, round: null, appliedFeedbackRef: null },
    { version: 3, round: 1, appliedFeedbackRef: "pfb_00112233445566778899" },
  ]);
});

test("publishPlanRound validates feedback refs, prevents double apply, replays exact retries after later edits, and preserves plan metadata", async () => {
  const created = await store.upsertPlanRound({
    cwd: project,
    filePath: ".harness/plan.md",
    markdown: "# Plan\n\nV1 body.\n",
    threadId: "t3-owner-1",
    threadProvider: "t3",
    provider: "codex",
    branch: "feat/original",
  });
  const id = created.plan.id;
  const other = await store.upsertPlanRound({ cwd: project, filePath: ".harness/other.md", markdown: "# Other\n" });

  await store.recordPlanFeedback(id, {
    id: "pfb_v1_primary",
    planId: id,
    version: 1,
    idempotencyKey: "k1",
    feedback: "Update V1",
    delivery: "t3_thread",
    createdAt: new Date().toISOString(),
  });
  await store.recordPlanFeedback(other.plan.id, {
    id: "pfb_other_plan",
    planId: other.plan.id,
    version: 1,
    idempotencyKey: "ko",
    feedback: "Other plan",
    delivery: "t3_thread",
    createdAt: new Date().toISOString(),
  });

  // Invalid / foreign / wrong base version / unchanged bytes all fail cleanly without creating rounds.
  expect(await store.publishPlanRound({ cwd: project, explicitPlanId: id, markdown: "# V2", appliedFeedbackRef: "nonsense", baseVersion: 1 })).toMatchObject({
    ok: false, status: 404, error: "feedback_not_found",
  });
  expect(await store.publishPlanRound({ cwd: project, explicitPlanId: id, markdown: "# V2", appliedFeedbackRef: "pfb_other_plan", baseVersion: 1 })).toMatchObject({
    ok: false, status: 404, error: "feedback_not_found",
  });
  expect(await store.publishPlanRound({ cwd: project, explicitPlanId: id, markdown: "# V2", appliedFeedbackRef: "pfb_v1_primary", baseVersion: 2 })).toMatchObject({
    ok: false, status: 409, error: "feedback_version_mismatch",
  });
  expect(await store.publishPlanRound({ cwd: project, explicitPlanId: id, markdown: "# Plan\n\nV1 body.\n", appliedFeedbackRef: "pfb_v1_primary", baseVersion: 1 })).toMatchObject({
    ok: false, status: 409, error: "unchanged_revision",
  });

  // Concurrent double application: exactly one succeeds at v2, the other gets 409 feedback_already_applied.
  const v2Markdown = "# Plan\n\nV2 applied feedback.\n";
  const [firstAttempt, secondAttempt] = await Promise.all([
    store.publishPlanRound({
      cwd: project,
      explicitPlanId: id,
      filePath: "tmp/disposable-copy.md",
      markdown: v2Markdown,
      appliedFeedbackRef: "pfb_v1_primary",
      baseVersion: 1,
      threadId: "helper-thread",
      threadProvider: "t3",
      provider: "antigravity",
      branch: "helper/branch",
    }),
    store.publishPlanRound({
      cwd: project,
      explicitPlanId: id,
      markdown: "# Plan\n\nConcurrent different revision.\n",
      appliedFeedbackRef: "pfb_v1_primary",
      baseVersion: 1,
    }),
  ]);
  const winner = firstAttempt.ok ? firstAttempt : secondAttempt;
  const loser = firstAttempt.ok ? secondAttempt : firstAttempt;
  expect(winner).toMatchObject({
    ok: true,
    isNewVersion: true,
    replayed: false,
    round: { version: 2, appliedFeedbackRef: "pfb_v1_primary", feedbackRound: 1 },
  });
  expect(loser).toMatchObject({
    ok: false,
    status: 409,
    error: "feedback_already_applied",
    appliedVersion: 2,
    currentVersion: 2,
  });

  // Origin path, identitySource, agentMeta, and threadBindings/latestThreadBinding on plan remain preserved.
  const afterV2 = (await store.getPlan(id))!.plan;
  expect(created.plan.identitySource).toBe("thread-binding");
  expect(afterV2).toMatchObject({
    version: 2,
    relativePath: ".harness/plan.md",
    identitySource: created.plan.identitySource,
    latestThreadBinding: "t3:t3-owner-1",
    threadBindings: ["t3:t3-owner-1"],
    agentMeta: { provider: "codex", threadId: "t3-owner-1", branch: "feat/original", worktreePath: project },
  });

  // Advance to v3 cleanly and open an active gate on v3.
  const v3 = await store.publishPlanRound({
    cwd: project,
    explicitPlanId: id,
    markdown: "# Plan\n\nV3 clean revision.\n",
    baseVersion: 2,
    appliedFeedbackRef: null,
  });
  expect(v3).toMatchObject({ ok: true, isNewVersion: true, round: { version: 3, appliedFeedbackRef: null, feedbackRound: null } });
  await store.setActiveGate(id, "gate-v3", "waiting");

  // Active open gate rejects new non-replayed edits without clearing activeGateId.
  const blocked = await store.publishPlanRound({ cwd: project, explicitPlanId: id, markdown: "# Plan\n\nV4 unauthorized.\n", baseVersion: 3 }, {
    isGateOpen: (gateId) => gateId === "gate-v3",
  });
  expect(blocked).toMatchObject({ ok: false, status: 409, error: "active_gate_open", gateId: "gate-v3", currentVersion: 3 });
  expect((await store.getPlan(id))?.plan.activeGateId).toBe("gate-v3");

  // Exact replay of earlier feedback-linked publication (or clean v2->v3) still returns original receipt without touching v3 or its gate.
  if (!firstAttempt.ok) throw new Error("expected firstAttempt to match winner content for replay check");
  const replayV2 = await store.publishPlanRound({
    cwd: project,
    explicitPlanId: id,
    markdown: v2Markdown,
    appliedFeedbackRef: "pfb_v1_primary",
    baseVersion: 1,
  }, { isGateOpen: (gateId) => gateId === "gate-v3" });
  expect(replayV2).toMatchObject({
    ok: true,
    isNewVersion: false,
    replayed: true,
    round: { version: 2, appliedFeedbackRef: "pfb_v1_primary", feedbackRound: 1 },
  });
  expect((await store.getPlan(id))?.plan).toMatchObject({ version: 3, activeGateId: "gate-v3", status: "waiting" });
});
