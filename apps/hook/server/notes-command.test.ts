import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startInboxServer, type InboxServer } from "@plannotator/server/inbox";
import { createPlannerClient, createPlannerStore } from "@plannotator/server/planner";
import { matchNotesSubcommand, runNotesCommand, type NotesCommandClient } from "./notes-command";

const roots: string[] = [];
const servers: InboxServer[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function makeRoot(prefix = "notes-command-test-") {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(dir);
  return dir;
}

async function startSandboxedPlanner() {
  const dataDir = makeRoot("notes-data-");
  const repoDir = makeRoot("notes-repo-");
  const store = createPlannerStore({ dataDir });
  const inbox = await startInboxServer({
    dataDir,
    port: 0,
    binaryPath: null,
    phones: false,
    plannerStore: store,
  });
  servers.push(inbox);

  const client = createPlannerClient({ dataDir });
  const published = await client.publishPlan({
    cwd: repoDir,
    filePath: "plan.md",
    markdown: "# Plan\n",
  });

  async function runCli(args: string[], cwd = repoDir) {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const subArgs = matchNotesSubcommand(args);
    if (!subArgs) throw new Error(`Not a notes subcommand: ${args.join(" ")}`);
    const code = await runNotesCommand(subArgs, {
      cwd,
      env: { PLANNOTATOR_DATA_DIR: dataDir },
      createClient: () => client,
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    });
    return { code, stdout, stderr };
  }

  return { dataDir, repoDir, client, published, runCli };
}

test("notes add and list persist AI-authored notes and auto-resolve plan from --cwd", async () => {
  const { repoDir, published, runCli } = await startSandboxedPlanner();

  const initial = await runCli(["--json", "notes", "list", "--cwd", repoDir]);
  expect(initial.code).toBe(0);
  expect(initial.stderr).toEqual([]);
  expect(JSON.parse(initial.stdout[0]!)).toMatchObject({
    planId: published.planId,
    projectId: published.projectId,
    revision: 0,
    notes: [],
  });

  const added = await runCli([
    "notes",
    "add",
    "--title",
    "Arquitectura SSE",
    "--body",
    "Publicar concept_notes.updated al guardar.",
    "--cwd",
    repoDir,
    "--json",
  ]);
  expect(added.code).toBe(0);
  expect(added.stderr).toEqual([]);
  const addedJson = JSON.parse(added.stdout[0]!);
  expect(addedJson).toMatchObject({
    planId: published.planId,
    revision: 1,
  });
  expect(addedJson.notes).toHaveLength(1);
  expect(addedJson.notes[0]).toMatchObject({
    title: "Arquitectura SSE",
    runs: [{ text: "Publicar concept_notes.updated al guardar.", by: "ai" }],
  });

  const listed = await runCli(["notes", "list", "--plan", published.planId]);
  expect(listed.code).toBe(0);
  expect(listed.stdout[0]).toContain("Arquitectura SSE [ai]");
  expect(listed.stdout[0]).toContain("Publicar concept_notes.updated al guardar.");
});

test("notes add --append appends an ai run to an existing matching title", async () => {
  const { repoDir, published, runCli } = await startSandboxedPlanner();

  const first = await runCli([
    "notes",
    "add",
    "--title",
    "Decisiones",
    "--body",
    "Primera linea",
    "--plan",
    published.planId,
    "--json",
  ]);
  expect(first.code).toBe(0);

  const appended = await runCli([
    "notes",
    "add",
    "--title",
    "decisiones",
    "--body",
    "Segunda linea",
    "--append",
    "--cwd",
    repoDir,
    "--json",
  ]);
  expect(appended.code).toBe(0);
  const appendedJson = JSON.parse(appended.stdout[0]!);
  expect(appendedJson.revision).toBe(2);
  expect(appendedJson.notes).toHaveLength(1);
  expect(appendedJson.notes[0].runs).toEqual([
    { text: "Primera linea", by: "ai" },
    { text: "\nSegunda linea", by: "ai" },
  ]);
});

test("notes add retries once automatically on 409 revision_conflict", async () => {
  const { repoDir, published, client } = await startSandboxedPlanner();

  // Seed an initial human note at revision 1.
  await client.saveConceptNotes(
    published.planId,
    [{ id: "human-1", title: "Nota humana", runs: [{ text: "Texto inicial", by: "human" }], updatedAt: "" }],
    0,
  );

  // Simulate a stale read (revision 0) on first getConceptNotes, so first save hits 409 and retries once.
  let reads = 0;
  const racingClient: NotesCommandClient = {
    listPlans: (filter) => client.listPlans(filter),
    async getConceptNotes(planId) {
      reads++;
      if (reads === 1) {
        return { projectId: published.projectId, revision: 0, notes: [], updatedAt: "" };
      }
      return client.getConceptNotes(planId);
    },
    saveConceptNotes: (planId, notes, expectedRevision) =>
      client.saveConceptNotes(planId, notes, expectedRevision),
  };

  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runNotesCommand(
    ["add", "--title", "Nota AI", "--body", "Luego de 409", "--json"],
    {
      cwd: repoDir,
      env: {},
      createClient: () => racingClient,
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
  );

  expect(code).toBe(0);
  expect(stderr).toEqual([]);
  const saved = JSON.parse(stdout[0]!);
  expect(saved.revision).toBe(2);
  expect(saved.notes.map((n: { title: string }) => n.title)).toEqual(["Nota humana", "Nota AI"]);
});

test("notes validation errors return exit code 2 without hitting the server", async () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let called = false;
  const code = await runNotesCommand(["add", "--title", "Solo titulo"], {
    cwd: process.cwd(),
    env: {},
    createClient: () => {
      called = true;
      throw new Error("should not be called");
    },
    stdout: (line) => stdout.push(line),
    stderr: (line) => stderr.push(line),
  });
  expect(code).toBe(2);
  expect(called).toBe(false);
  expect(stderr[0]).toContain("Missing --body");
});

test("notes resolves subdirectory cwd, avoids sibling prefix collision, prefers nested repo, allows -- body, and returns exit 2 on invalid --plan", async () => {
  const { root, repoDir, published, client } = await startSandboxedPlanner();
  const subDir = join(repoDir, "packages", "nested");
  const siblingDir = `${repoDir}2`;
  const childRepoDir = join(repoDir, "child-repo");
  roots.push(siblingDir);
  mkdirSync(subDir, { recursive: true });
  mkdirSync(siblingDir, { recursive: true });
  mkdirSync(childRepoDir, { recursive: true });

  // 1. Body starting with "--" works cleanly and subdirectory --cwd resolves to repoDir's plan.
  const addOut: string[] = [];
  const addErr: string[] = [];
  const addCode = await runNotesCommand(
    ["add", "--cwd", subDir, "--title", "Markdown Rule", "--body", "---\nHorizontal rule body", "--json"],
    {
      cwd: root,
      env: {},
      createClient: () => client,
      stdout: (line) => addOut.push(line),
      stderr: (line) => addErr.push(line),
    },
  );
  expect(addCode).toBe(0);
  expect(addErr).toEqual([]);
  const added = JSON.parse(addOut[0]!);
  expect(added.planId).toBe(published.planId);
  expect(added.notes[0].runs[0].text).toBe("---\nHorizontal rule body");

  // 2. Sibling prefix directory (/repo2 vs /repo) must NOT match /repo's plan.
  const sibErr: string[] = [];
  const sibCode = await runNotesCommand(["list", "--cwd", siblingDir], {
    cwd: root,
    env: {},
    createClient: () => client,
    stdout: () => {},
    stderr: (line) => sibErr.push(line),
  });
  expect(sibCode).toBe(1);
  expect(sibErr[0]).toContain("No planner plan found");

  // 3. Nested child repo beats a newer parent repo plan when running inside a subdirectory of childRepoDir.
  const childSubDir = join(childRepoDir, "src");
  mkdirSync(childSubDir, { recursive: true });
  const childPublished = await client.publishPlan({
    cwd: childRepoDir,
    filePath: ".harness/child-plan.md",
    markdown: "# Child Plan\n",
  });
  // Publish a newer plan in parent repo so parent has a newer updatedAt than child.
  await Bun.sleep(15);
  await client.publishPlan({
    cwd: repoDir,
    filePath: ".harness/parent-newer.md",
    markdown: "# Parent Plan Updated\n",
  });

  const childOut: string[] = [];
  const childCode = await runNotesCommand(["list", "--cwd", childSubDir, "--json"], {
    cwd: root,
    env: {},
    createClient: () => client,
    stdout: (line) => childOut.push(line),
    stderr: () => {},
  });
  expect(childCode).toBe(0);
  expect(JSON.parse(childOut[0]!).planId).toBe(childPublished.planId);

  // 4. Invalid --plan returns usage exit code 2.
  const badPlanErr: string[] = [];
  const badPlanCode = await runNotesCommand(["list", "--plan", "bad/plan id!"], {
    cwd: repoDir,
    env: {},
    createClient: () => client,
    stdout: () => {},
    stderr: (line) => badPlanErr.push(line),
  });
  expect(badPlanCode).toBe(2);
  expect(badPlanErr.length).toBeGreaterThan(0);
});
