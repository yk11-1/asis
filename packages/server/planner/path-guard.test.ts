import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_ANNOTATABLE_FILE_BYTES } from "@plannotator/shared/annotatable";
import { assertNotSecretFilePath, readGuardedPlanDoc, resolveRelativePathInsideRoot } from "./path-guard.ts";

let scratch: string;
let root: string;
beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "planner-path-")));
  root = join(scratch, "proj");
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, "docs", "plan.md"), "# Plan café\n");
});

afterEach(() => rmSync(scratch, { recursive: true, force: true }));

test("reads a relative path, an absolute path and an in-root symlink", async () => {
  const path = join(root, "docs", "plan.md");
  symlinkSync(path, join(root, "alias.md"));
  for (const request of ["docs/plan.md", path, "alias.md"]) {
    expect(await readGuardedPlanDoc(root, request)).toEqual({ ok: true, resolvedPath: path, content: "# Plan café\n" });
  }
  expect(resolveRelativePathInsideRoot("plan.md", join(root, "docs"), root)).toBe("docs/plan.md");
  expect(resolveRelativePathInsideRoot("alias.md", root, root)).toBe("alias.md");
});

test("absolute paths using an alias to the root preserve the relative path and check inner links", async () => {
  const alias = join(scratch, "linked");
  symlinkSync(root, alias, "dir");
  const path = join(root, "docs", "plan.md");
  const requested = join(alias, "docs", "plan.md");
  symlinkSync(path, join(root, "docs", "alias.md"));
  for (const request of [requested, join(alias, "docs", "alias.md")]) {
    expect(await readGuardedPlanDoc(root, request)).toEqual({ ok: true, resolvedPath: path, content: "# Plan café\n" });
  }
  expect(resolveRelativePathInsideRoot(requested, root, root)).toBe("docs/plan.md");
  expect(resolveRelativePathInsideRoot(join(alias, ".harness", "plans", "new.md"), root, root))
    .toBe(".harness/plans/new.md");

  symlinkSync(join(scratch, "outside.md"), join(root, "docs", "outside.md"));
  const outside = join(alias, "docs", "outside.md");
  expect(await readGuardedPlanDoc(root, outside)).toMatchObject({ ok: false, status: 403 });
  expect(resolveRelativePathInsideRoot(outside, root, root)).toBeNull();
});

test("absolute root aliases allow dedicated documents but cannot leave the root through a parent", async () => {
  const alias = join(scratch, "linked");
  const plans = join(root, ".harness", "plans");
  mkdirSync(plans, { recursive: true });
  writeFileSync(join(plans, "auth.md"), "# Auth");
  writeFileSync(join(scratch, "outside.md"), "# Outside");
  symlinkSync(root, alias, "dir");

  expect(await readGuardedPlanDoc(root, join(alias, ".harness", "plans", "auth.md")))
    .toMatchObject({ ok: true, content: "# Auth" });
  expect(await readGuardedPlanDoc(root, `${alias}/../outside.md`)).toMatchObject({ ok: false, status: 403 });
  expect(await readGuardedPlanDoc(root, `${alias}/../proj/.harness/plans/auth.md`))
    .toMatchObject({ ok: false, status: 403 });
});

test("external intermediate links cannot masquerade as paths inside the root", async () => {
  const deep = join(scratch, "deep");
  mkdirSync(join(deep, "sub"), { recursive: true });
  symlinkSync(join(deep, "sub"), join(root, "sub"), "dir");
  writeFileSync(join(deep, "outside.md"), "# Outside");
  writeFileSync(join(root, "outside.md"), "# Inside");
  for (const path of ["sub/../outside.md", "sub/../.harness/plans/auth.md", "sub/../../proj/docs/plan.md"]) {
    expect(resolveRelativePathInsideRoot(path, root, root)).toBeNull();
    expect(await readGuardedPlanDoc(root, path)).toMatchObject({ ok: false, status: 403 });
  }
});

test("env directories in the root ancestry, document path and link targets are allowed", async () => {
  const project = join(scratch, "env", "my-app");
  const envDocs = join(project, "docs", "env");
  mkdirSync(envDocs, { recursive: true });
  const path = join(envDocs, "plan.md");
  writeFileSync(path, "# Inside env directory");
  symlinkSync("docs/env", join(project, "env-docs"), "dir");
  for (const request of ["docs/env/plan.md", "env-docs/plan.md", path]) {
    expect(() => assertNotSecretFilePath(request, project)).not.toThrow();
    expect(await readGuardedPlanDoc(project, request))
      .toEqual({ ok: true, resolvedPath: path, content: "# Inside env directory" });
  }
});

test("rejects traversal, sibling prefixes, and existing or dangling links outside the root", async () => {
  const sibling = join(scratch, "proj-evil");
  mkdirSync(sibling);
  const outside = join(sibling, "outside.md");
  writeFileSync(outside, "outside");
  symlinkSync(outside, join(root, "escape.md"));
  symlinkSync(join(sibling, "missing.md"), join(root, "dangling.md"));
  symlinkSync(join(sibling, "missing-dir"), join(root, "dangling-dir"), "dir");
  symlinkSync(sibling, join(root, "outside-dir"), "dir");
  symlinkSync(join(root, "outside-dir", "missing.md"), join(root, "indirect.md"));
  symlinkSync("outside-dir/../missing.md", join(root, "indirect-parent.md"));
  for (const path of ["../../../etc/passwd", outside, "escape.md", "dangling.md", "dangling-dir/readme.md", "indirect.md", "indirect-parent.md"]) {
    expect(await readGuardedPlanDoc(root, path)).toMatchObject({ ok: false, status: 403 });
    expect(resolveRelativePathInsideRoot(path, root, root)).toBeNull();
  }
});

test("rejects dotenv paths and aliases to both present and absent secrets", async () => {
  writeFileSync(join(root, ".env.local"), "fixture");
  symlinkSync("../.env.local", join(root, "docs", "readme.md"));
  symlinkSync("../.env.production", join(root, "docs", "missing.md"));
  const secrets = [
    ".env", ".env.local", ".env.production", ".envrc", "prod.env", ".prod.env",
    "prod.env ", ".envrc ", "prod.env. ", ".envrc...", "docs/readme.md", "docs/missing.md",
  ];
  for (const path of secrets) {
    expect(await readGuardedPlanDoc(root, path)).toMatchObject({ ok: false, status: 403 });
    expect(() => assertNotSecretFilePath(path, root)).toThrow();
  }
  writeFileSync(join(root, ".env.example"), "PUBLIC=example");
  expect(await readGuardedPlanDoc(root, ".env.example")).toMatchObject({ ok: true, content: "PUBLIC=example" });
  expect(() => assertNotSecretFilePath(".env.example", root)).not.toThrow();
});

test("rejects secret aliases reached after expanding links before parent traversal", () => {
  const deep = join(scratch, "deep");
  const external = join(deep, "real-project");
  const internal = join(root, "real", "sub");
  const absoluteAlias = join(scratch, "project-link");
  mkdirSync(external, { recursive: true });
  mkdirSync(internal, { recursive: true });
  symlinkSync(external, join(root, "sub"), "dir");
  symlinkSync(external, absoluteAlias, "dir");
  symlinkSync("real/sub", join(root, "link-sub"), "dir");
  writeFileSync(join(deep, ".env"), "SECRET=fixture");
  writeFileSync(join(root, "real", ".env"), "SECRET=fixture");
  symlinkSync(".env", join(deep, "alias.md"));
  symlinkSync(".env", join(root, "real", "alias.md"));
  symlinkSync(".env.production", join(deep, "dangling.md"));

  for (const filePath of ["sub/../alias.md", `${absoluteAlias}/../alias.md`, "link-sub/../alias.md", "sub/../dangling.md"]) {
    expect(() => assertNotSecretFilePath(filePath, root)).toThrow("secret file");
  }
});

test("checks secret aliases after backing out of missing path components", () => {
  const deep = join(scratch, "deep");
  mkdirSync(deep);
  symlinkSync(join(deep, "missing-dir"), join(root, "dangling-sub"), "dir");
  for (const directory of [root, deep]) {
    writeFileSync(join(directory, ".env"), "SECRET=fixture");
    symlinkSync(".env", join(directory, "alias.md"));
  }
  symlinkSync("missing-dir/../alias.md", join(root, "sneaky.md"));

  for (const path of ["missing-dir/../alias.md", "dangling-sub/../alias.md", "sneaky.md"]) {
    expect(() => assertNotSecretFilePath(path, root)).toThrow("secret file");
  }
  expect(resolveRelativePathInsideRoot("sneaky.md", root, root)).toBeNull();
});

test("rejects missing parent traversal before dedicated plan aliases", () => {
  const plans = join(root, ".harness", "plans");
  const outside = join(scratch, "outside.md");
  mkdirSync(plans, { recursive: true });
  writeFileSync(outside, "# Outside");
  writeFileSync(join(plans, ".env"), "SECRET=fixture");
  symlinkSync(outside, join(plans, "evil-outside.md"));
  symlinkSync(".env", join(plans, "evil-env.md"));
  symlinkSync("missing-dir/../evil-outside.md", join(plans, "sneaky-ded.md"));

  expect(resolveRelativePathInsideRoot("missing-dir/../.harness/plans/evil-outside.md", root, root)).toBeNull();
  expect(() => assertNotSecretFilePath("missing-dir/../.harness/plans/evil-env.md", root)).toThrow("secret file");
  expect(resolveRelativePathInsideRoot(".harness/plans/sneaky-ded.md", root, root)).toBeNull();
});

test("checks secret aliases relative to a base containing a symlink and parent component", () => {
  const deep = join(scratch, "deep");
  const realProject = join(deep, "real-project");
  mkdirSync(realProject, { recursive: true });
  symlinkSync(realProject, join(root, "sub"), "dir");
  writeFileSync(join(deep, ".env"), "SECRET=fixture");
  symlinkSync(".env", join(deep, "deep-only-alias.md"));

  expect(() => assertNotSecretFilePath("deep-only-alias.md", `${root}/sub/..`)).toThrow("secret file");
});

test("rejects parent traversal through a regular file when resolving inside the root", async () => {
  const plans = join(root, ".harness", "plans");
  mkdirSync(plans, { recursive: true });
  writeFileSync(join(plans, "auth.md"), "# Auth");
  writeFileSync(join(root, "regular.txt"), "fixture");
  writeFileSync(join(root, ".env"), "SECRET=fixture");
  symlinkSync(".env", join(root, "alias.md"));

  const path = "regular.txt/../.harness/plans/auth.md";
  expect(resolveRelativePathInsideRoot(path, root, root)).toBeNull();
  expect(await readGuardedPlanDoc(root, path)).toMatchObject({ ok: false, status: 404 });
  expect(() => assertNotSecretFilePath("regular.txt/../alias.md", root)).toThrow("secret file");
});

test("permission errors at either the root or document return 403", async () => {
  for (const code of ["EACCES", "EPERM"]) {
    const denied = () => { throw Object.assign(new Error("Denied fixture read"), { code }); };
    const realpath = spyOn(fs, "realpathSync").mockImplementationOnce(denied);
    try {
      expect(await readGuardedPlanDoc(root, "docs/plan.md")).toMatchObject({ ok: false, status: 403 });
    } finally {
      realpath.mockRestore();
    }

    const open = spyOn(fs, "openSync").mockImplementationOnce(denied);
    try {
      expect(await readGuardedPlanDoc(root, "docs/plan.md")).toMatchObject({ ok: false, status: 403 });
    } finally {
      open.mockRestore();
    }
  }
});

test("distinguishes bad requests, missing documents and the byte limit", async () => {
  for (const path of ["bad\0path", "", " ", "."]) {
    expect(await readGuardedPlanDoc(root, path)).toMatchObject({ ok: false, status: 400 });
  }
  expect(() => assertNotSecretFilePath("bad\0path", root)).toThrow();
  expect(await readGuardedPlanDoc(root, "docs/absent.md")).toMatchObject({ ok: false, status: 404 });
  symlinkSync("absent.md", join(root, "docs", "in-root-dangling.md"));
  expect(await readGuardedPlanDoc(root, "docs/in-root-dangling.md")).toMatchObject({ ok: false, status: 404 });
  expect(await readGuardedPlanDoc(join(root, "missing"), "test.md")).toMatchObject({ ok: false, status: 404 });
  expect(await readGuardedPlanDoc(join(root, "docs", "plan.md"), "test.md")).toMatchObject({ ok: false, status: 404 });
  writeFileSync(join(root, "oversize.md"), Buffer.alloc(MAX_ANNOTATABLE_FILE_BYTES + 1));
  expect(await readGuardedPlanDoc(root, "oversize.md")).toMatchObject({ ok: false, status: 400 });
});
