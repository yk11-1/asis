import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { join, parse, relative } from "node:path";
import {
  computeSha256,
  extractFrontmatterPlanId,
  extractPlanTitle,
  isValidCanonicalPlanId,
  plannerGitEnv,
  resolvePlanIdentity,
  resolveProjectIdentity,
  resolveSessionThread,
  resolveVisualProvider,
  type ResolvePlanIdentityInput,
} from "./identity.ts";
import { resolveRelativePathInsideRoot } from "./path-guard.ts";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "planner-identity-")));
  scratch.push(root);
  return root;
}

function git(cwd: string, ...args: string[]): void {
  const result = Bun.spawnSync(["git", "-c", "protocol.file.allow=always", ...args], {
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

function repo(root: string, name: string): string {
  const dir = join(root, name);
  mkdirSync(join(dir, "src"), { recursive: true });
  git(dir, "init", "-q");
  writeFileSync(join(dir, "src", "index.md"), "# Fixture");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "initial");
  return dir;
}

test("main, two worktrees, a subdirectory and a symlink share the canonical project", async () => {
  const root = tempRoot();
  const main = repo(root, "orchard");
  const a = join(root, "work-a");
  const b = join(root, "work-b");
  const link = join(root, "linked-b");
  git(main, "worktree", "add", "-q", "-b", "a", a);
  git(main, "worktree", "add", "-q", "-b", "b", b);
  symlinkSync(b, link, "dir");

  const inputs = [main, a, b, relative(process.cwd(), join(a, "src")), link];
  const identities = await Promise.all(inputs.map(resolveProjectIdentity));
  expect(new Set(identities.map((id) => id.projectId))).toEqual(new Set([`prj_${computeSha256(main).slice(0, 16)}`]));
  expect(new Set(identities.map((id) => id.projectName))).toEqual(new Set(["orchard"]));
  expect(new Set(identities.map((id) => id.canonicalRoot))).toEqual(new Set([main]));
  expect(identities.map((id) => id.allowedRoot)).toEqual([main, a, b, a, b]);
  expect(identities[3]).toMatchObject({ folder: join(a, "src"), worktreePath: a });

  const plans = [identities[1], identities[2]].map((project) => {
    const file = join(project.allowedRoot, ".harness", "plans", "auth.md");
    const relativePath = resolveRelativePathInsideRoot(file, project.folder, project.allowedRoot);
    return identify({ projectId: project.projectId, relativePath });
  });
  expect(plans[0].identitySource).toBe("dedicated-path");
  expect(plans[0].id).toBe(plans[1].id);
});

test("repository overrides in the live environment cannot redirect project identity", async () => {
  const root = tempRoot();
  const main = repo(root, "main");
  const other = repo(root, "other");
  const poison = {
    GIT_DIR: join(other, ".git"),
    GIT_WORK_TREE: other,
    GIT_COMMON_DIR: join(other, ".git"),
    GIT_CEILING_DIRECTORIES: main,
    GIT_OBJECT_DIRECTORY: join(other, ".git", "objects"),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: join(other, ".git", "objects"),
    GIT_NAMESPACE: "other",
  };
  const keys = Object.keys(poison);
  const before = keys.map((key) => process.env[key]);
  try {
    Object.assign(process.env, poison);
    expect(Object.keys(plannerGitEnv()).filter((key) => keys.includes(key))).toEqual([]);
    expect((await resolveProjectIdentity(join(main, "src"))).canonicalRoot).toBe(main);
  } finally {
    keys.forEach((key, index) => {
      const value = before[index];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  }
});

test("submodules, bare repositories and non-Git folders have independent roots", async () => {
  const root = tempRoot();
  const source = repo(root, "source");
  const main = repo(root, "parent");
  const module = join(main, "module");
  const notes = join(root, "notes");
  const bare = join(root, "bare.git");
  mkdirSync(notes);
  git(main, "submodule", "add", "-q", source, "module");
  git(root, "clone", "-q", "--bare", source, bare);
  const identities = await Promise.all([main, module, notes, bare].map(resolveProjectIdentity));
  expect(identities.map((id) => id.canonicalRoot)).toEqual([main, module, notes, bare]);
  expect(new Set(identities.map((id) => id.projectId)).size).toBe(4);
});

test("rejects blank, NUL, non-directory and filesystem-root cwd values", async () => {
  const dir = tempRoot();
  const root = parse(dir).root;
  const rootLink = join(dir, "root-link");
  symlinkSync(root, rootLink, "dir");
  const file = join(dir, "file.md");
  writeFileSync(file, "fixture");
  for (const cwd of ["", " \t", "bad\0cwd"]) {
    await expect(resolveProjectIdentity(cwd)).rejects.toThrow("Invalid project cwd");
  }
  for (const cwd of [root, rootLink]) {
    await expect(resolveProjectIdentity(cwd)).rejects.toThrow("filesystem root");
  }
  await expect(resolveProjectIdentity(file)).rejects.toThrow("must be a directory");
  await expect(resolveProjectIdentity(join(dir, "missing"))).rejects.toThrow();
});

test("a Git invocation that fails to start leaves the project identity unresolved", async () => {
  const dir = tempRoot();
  const spawn = spyOn(Bun, "spawn").mockImplementationOnce(() => {
    throw Object.assign(new Error("Could not start fixture Git"), { code: "EACCES" });
  });
  try {
    await expect(resolveProjectIdentity(dir)).rejects.toThrow("Could not resolve canonical git project root (git did not settle)");
  } finally {
    spawn.mockRestore();
  }
});

function identify(input: Partial<ResolvePlanIdentityInput> = {}) {
  return resolvePlanIdentity({
    projectId: "prj_one",
    markdown: "# Auth",
    relativePath: null,
    contentSha256: computeSha256("# Auth"),
    ...input,
  });
}

test("PlanId uses the first available source in the five-level precedence", () => {
  const thread = { threadId: "verel", provider: "t3" };
  const markdown = "---\nasis_plan_id: auth\n---\n# Auth";
  const relativePath = ".asis/plans/auth.md";
  expect(identify({ markdown, relativePath, thread, explicitPlanId: "override" }).identitySource).toBe("explicit");
  expect(identify({ markdown, relativePath, thread }).identitySource).toBe("frontmatter");
  for (const path of [relativePath, ".harness/plans/auth.MD"]) {
    expect(identify({ relativePath: path, thread }).identitySource).toBe("dedicated-path");
  }
  for (const path of [".harness/plan.md", ".asis/plan.md"]) {
    expect(identify({ relativePath: path, thread }).identitySource).toBe("thread-binding");
    expect(identify({ relativePath: path }).identitySource).toBe("path-fallback");
  }

  const inline = identify();
  const path = identify({ relativePath: "plan.md" });
  const external = identify({ resolvedExternalPath: "/external/plan.md" });
  expect(new Set([inline.id, path.id, external.id]).size).toBe(3);
});

test("frontmatter accepts bounded, top-level scalar values only", () => {
  expect(extractFrontmatterPlanId("\uFEFF---  \r\nasis_plan_id: 'one' # note\r\n...\r\n")).toBe("one");
  expect(extractFrontmatterPlanId('---\nasis_plan_id: "two"\n---')).toBe("two");
  expect(extractFrontmatterPlanId("---\nasis_plan_id: tri-o \t# note\n---\n")).toBe("tri-o");
  expect(extractFrontmatterPlanId("---\n  asis_plan_id: nested\n---\nasis_plan_id: body")).toBeNull();
  expect(extractFrontmatterPlanId(" \n---\nasis_plan_id: too-late\n---")).toBeNull();
  expect(extractFrontmatterPlanId("\uFEFF\uFEFF---\nasis_plan_id: two-boms\n---")).toBeNull();
  expect(extractFrontmatterPlanId("```yaml\n---\nasis_plan_id: code\n---\n```")).toBeNull();
  expect(extractFrontmatterPlanId("---\n```yaml\nasis_plan_id: code\n```\n---")).toBeNull();
  expect(extractFrontmatterPlanId("---\nasis_plan_id: open")).toBeNull();
  expect(extractFrontmatterPlanId('---\nasis_plan_id: "open\n---')).toBeNull();
  expect(extractFrontmatterPlanId(`---\nasis_plan_id: hidden\nnote: ${"é".repeat(32_768)}\n---`)).toBeNull();
});

test("blank or comment-only frontmatter ids fall through to the remaining identity sources", () => {
  for (const value of ["", '""', "'' # todo", '"   "', "# todo"]) {
    const markdown = `---\nasis_plan_id: ${value}\n---\n# Auth`;
    const thread = { threadId: "thread" };
    expect(extractFrontmatterPlanId(markdown)).toBeNull();
    expect(identify({ markdown, relativePath: ".harness/plans/auth.md", thread }).identitySource).toBe("dedicated-path");
    expect(identify({ markdown, thread }).identitySource).toBe("thread-binding");
    expect(identify({ markdown }).identitySource).toBe("path-fallback");
  }
});

test("titles skip closed frontmatter and both kinds of fenced code", () => {
  const markdown = [
    "---", "# Frontmatter comment", "...",
    "````md", "# Backtick example", "```", "# Still fenced", "````",
    "~~~ markdown", "# Tilde example", "~~~~",
    "## Plan title ##",
  ].join("\n");
  expect(extractPlanTitle(markdown)).toBe("Plan title");
  expect(extractPlanTitle("~~~\n# Not a title")).toBe("Untitled plan");
  expect(extractPlanTitle("---\n# Title after a thematic break")).toBe("Title after a thematic break");
});

test("explicit thread wins over T3, Codex and Antigravity in that order", () => {
  const env = {
    T3CODE_THREAD_ID: "mcp:launch:123",
    CODEX_THREAD_ID: "codex-acct-1",
    ANTIGRAVITY_CONVERSATION_ID: "agy-conv",
  };
  expect(resolveSessionThread({ threadId: "  verel ", provider: "CODEX" }, env))
    .toEqual({ threadId: "verel", provider: "codex" });
  expect(resolveSessionThread({}, env)).toEqual({ threadId: env.T3CODE_THREAD_ID, provider: "t3" });
  expect(resolveSessionThread({}, { ...env, T3CODE_THREAD_ID: " " }))
    .toEqual({ threadId: env.CODEX_THREAD_ID, provider: "codex" });
  expect(resolveSessionThread({}, { ANTIGRAVITY_CONVERSATION_ID: env.ANTIGRAVITY_CONVERSATION_ID }))
    .toEqual({ threadId: env.ANTIGRAVITY_CONVERSATION_ID, provider: "antigravity" });
  for (const threadId of ["", "bad\0id", "bad\nid", "bad\x7fid", "x".repeat(257)]) {
    expect(resolveSessionThread({ threadId }, env)).toBeNull();
  }
});

test("singular mission files are distinct per thread, including ids with provider delimiters", () => {
  const relativePath = ".harness/plan.md";
  const id = (threadId: string, provider: string) => identify({ relativePath, thread: { threadId, provider } }).id;
  expect(id("verel", "t3")).not.toBe(id("diseno-navideno", "t3"));
  expect(id("b:c", "a")).not.toBe(id("c", "a:b"));
});

test("explicit slugs are project-scoped and reject traversal, separators and NUL", () => {
  const a = identify({ explicitPlanId: " Same-Slug " }).id;
  expect(isValidCanonicalPlanId(a)).toBe(true);
  expect(identify({ explicitPlanId: "same-slug" }).id).toBe(a);
  expect(identify({ projectId: "prj_two", explicitPlanId: "same-slug" }).id).not.toBe(a);
  expect(identify({ explicitPlanId: a }).id).toBe(a);
  expect(identify({ explicitPlanId: ` ${a.toUpperCase()} \t` }).id).toBe(a);
  expect(identify({ markdown: `---\nasis_plan_id: "${a.toUpperCase()}"\n---` }).id).toBe(a);
  for (const explicitPlanId of ["PLN_1234", "pln_" + "g".repeat(24), "pln_" + "a".repeat(25)]) {
    expect(() => identify({ explicitPlanId })).toThrow("Invalid plan id");
  }
  for (const explicitPlanId of ["../escape", "a/b", "a\\b", "\0", "a..b", "a b", "a".repeat(81)]) {
    expect(() => identify({ explicitPlanId })).toThrow();
  }
});

test("Antigravity metadata identifies the visual provider independently of T3 transport", () => {
  for (const metadata of [{ conversationId: "ag-thread" }, { tool: { conversationId: "ag-thread" } }]) {
    const env = { ANTIGRAVITY_SOURCE_METADATA: JSON.stringify(metadata) };
    expect(resolveSessionThread({}, env)).toEqual({ provider: "antigravity", threadId: "ag-thread" });
    const inT3 = { ...env, T3CODE_THREAD_ID: "mcp:launch:fixture" };
    expect(resolveSessionThread({}, inT3)).toEqual({ provider: "t3", threadId: "mcp:launch:fixture" });
    expect(resolveVisualProvider(inT3, "claude-code")).toBe("antigravity");
  }
});
