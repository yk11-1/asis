/**
 * Tests for R2: Asis skill generation, provenance, PATH resolution against a
 * decoy `plannotator`, and operational verification of all 3 extra skills in
 * sandboxed temp directories.
 */

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { normalizeGoalSetupBundle } from "./goal-setup";
import { hasHostThemeOptIn } from "../ui/components/html-viewer/srcdoc";
import { removeStubbedHtml, stubHookDistHtml } from "../../tests/helpers/hook-dist-stub";
import { NO_BROWSER } from "../../tests/helpers/no-browser";
import {
  ASIS_PROVENANCE_FILENAME,
  ASIS_SKILL_ENTRIES,
  ASIS_SKILL_NAMES,
  findCliLeaksInText,
  generateAsisSkills,
  inspectSkillProvenance,
  rewriteProseAndCommands,
  validateAsisSkillDir,
  type AsisSkillProvenance,
} from "./asis-skills";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const CLI_ENTRY = join(REPO_ROOT, "apps", "hook", "server", "index.ts");

const tempDirs: string[] = [];
let hookDistStubs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function sha256(content: Buffer | string): string {
  return createHash("sha256").update(content).digest("hex");
}

function listAllFilesRelative(root: string, base: string = root): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const abs = join(root, entry.name);
    if (entry.isDirectory()) {
      out.push(...listAllFilesRelative(abs, base));
    } else if (entry.isFile()) {
      out.push(abs.slice(base.length + 1));
    }
  }
  return out;
}

function extractClaudeInjectionCommand(skillMd: string): string {
  const match = skillMd.match(/^!\`([^\n`]+)\`$/m);
  if (!match) throw new Error("Missing Claude !`...` dynamic injection line");
  return match[1]!;
}

function extractCoreBashCommand(skillMd: string): string {
  const match = skillMd.match(/```bash\n([^\n`]+)\n```/);
  if (!match) throw new Error("Missing core ```bash command block");
  return match[1]!;
}

async function waitForFileContent(path: string, timeoutMs: number = 10_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      const content = readFileSync(path, "utf8");
      if (content.trim()) return content;
    }
    await Bun.sleep(25);
  }
  throw new Error(`Timed out waiting for ${path}`);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

afterAll(() => {
  removeStubbedHtml(hookDistStubs);
  hookDistStubs = [];
});

describe("asis-skills generation from single upstream source", () => {
  test("generates all 5 core, 4 claude, and 3 extra entries deterministically", () => {
    const outA = makeTempDir("asis-skills-a-");
    const outB = makeTempDir("asis-skills-b-");

    const resultsA = generateAsisSkills({ repoRoot: REPO_ROOT, outDir: outA });
    const resultsB = generateAsisSkills({ repoRoot: REPO_ROOT, outDir: outB });

    expect(resultsA).toHaveLength(12);
    expect(ASIS_SKILL_ENTRIES).toHaveLength(12);
    expect(resultsA.filter((r) => r.entry.scope === "core")).toHaveLength(5);
    expect(resultsA.filter((r) => r.entry.scope === "claude")).toHaveLength(4);
    expect(resultsA.filter((r) => r.entry.scope === "extra")).toHaveLength(3);

    const uniqueNames = new Set(resultsA.map((r) => r.entry.asisName));
    expect([...uniqueNames].sort()).toEqual([...ASIS_SKILL_NAMES].sort());

    const filesA = listAllFilesRelative(outA);
    const filesB = listAllFilesRelative(outB);
    expect(filesA).toEqual(filesB);

    for (const rel of filesA) {
      expect(sha256(readFileSync(join(outA, rel)))).toBe(
        sha256(readFileSync(join(outB, rel))),
      );
    }

    // Repo test files from upstream extra folders must not be shipped as skill assets
    expect(filesA.some((f) => f.endsWith("SKILL.test.ts"))).toBe(false);
    // Required auxiliaries are copied faithfully
    expect(filesA).toContain("core/asis/agents/openai.yaml");
    expect(filesA).toContain("extra/asis-setup-goal/agents/openai.yaml");
    expect(filesA).toContain("extra/asis-visual-explainer/references/theme-override.md");
    expect(filesA).toContain("extra/asis-visual-explainer/references/diagram-shell.md");
    expect(filesA).toContain("extra/asis-compound/assets/report-template.html");
    expect(filesA).toContain("extra/asis-compound/references/claude-code-fallback.md");
    expect(filesA).toContain("extra/asis-compound/scripts/extract_exit_plan_mode_outcomes.py");
  });

  test("enables the general reference and visual explainer by default with explicit overrides", () => {
    const outLocked = makeTempDir("asis-skills-locked-");
    const locked = generateAsisSkills({ repoRoot: REPO_ROOT, outDir: outLocked });

    const coreAsis = locked.find(
      (r) => r.entry.scope === "core" && r.entry.asisName === "asis",
    )!;
    const coreAsisMd = readFileSync(join(coreAsis.destDir, "SKILL.md"), "utf8");
    const coreAsisYaml = readFileSync(
      join(coreAsis.destDir, "agents", "openai.yaml"),
      "utf8",
    );

    expect(coreAsisMd).toContain("name: asis\n");
    expect(coreAsisMd).not.toContain("disable-model-invocation: true");
    expect(coreAsisMd.toLowerCase()).toContain("asis");
    expect(coreAsisMd.toLowerCase()).toContain("html");
    expect(coreAsisYaml).toContain("allow_implicit_invocation: true");

    for (const item of locked) {
      const expected = ["asis", "asis-visual-explainer"].includes(item.entry.asisName);
      const md = readFileSync(join(item.destDir, "SKILL.md"), "utf8");
      expect(md.includes("disable-model-invocation: true")).toBe(!expected);
      expect(item.provenance.modelInvocable).toBe(expected);
    }

    const explicit = generateAsisSkills({
      repoRoot: REPO_ROOT,
      outDir: makeTempDir("asis-skills-explicit-none-"),
      modelInvocable: "none",
    });
    const visual = explicit.find((item) => item.entry.asisName === "asis-visual-explainer")!;
    expect(readFileSync(join(visual.destDir, "SKILL.md"), "utf8")).toContain("disable-model-invocation: true");
    expect(visual.provenance.modelInvocable).toBe(false);

    const outUnlocked = makeTempDir("asis-skills-unlocked-");
    const unlocked = generateAsisSkills({
      repoRoot: REPO_ROOT,
      outDir: outUnlocked,
      modelInvocable: "asis-review,asis-visual-explainer",
    });

    for (const item of unlocked) {
      const md = readFileSync(join(item.destDir, "SKILL.md"), "utf8");
      const shouldBeUnlocked =
        item.entry.asisName === "asis" ||
        item.entry.asisName === "asis-review" ||
        item.entry.asisName === "asis-visual-explainer";
      expect(item.provenance.modelInvocable).toBe(shouldBeUnlocked);
      if (shouldBeUnlocked) {
        expect(md).not.toContain("disable-model-invocation: true");
      } else {
        expect(md).toContain("disable-model-invocation: true");
      }
    }

    const reviewYaml = readFileSync(
      join(outUnlocked, "core", "asis-review", "agents", "openai.yaml"),
      "utf8",
    );
    expect(reviewYaml).toContain("allow_implicit_invocation: true");
  });

  test("preserves Claude dynamic-context injection semantics with Bash(asis:*)", () => {
    const out = makeTempDir("asis-skills-claude-");
    generateAsisSkills({
      repoRoot: REPO_ROOT,
      outDir: out,
      profile: "claude",
    });

    expect(existsSync(join(out, "asis", "SKILL.md"))).toBe(true);
    const expectedInjections: Record<string, string> = {
      "asis-annotate": "!`asis annotate $ARGUMENTS`",
      "asis-review": "!`asis review $ARGUMENTS`",
      "asis-last": "!`asis annotate-last $ARGUMENTS`",
      "asis-inbox": "!`asis inbox --open`",
    };

    for (const [skill, injection] of Object.entries(expectedInjections)) {
      const skillDir = join(out, skill);
      const md = readFileSync(join(skillDir, "SKILL.md"), "utf8");
      expect(md).toContain(`name: ${skill}`);
      expect(md).toContain("allowed-tools: Bash(asis:*)");
      expect(md).toContain(injection);
      expect(validateAsisSkillDir(skillDir).valid).toBe(true);
    }
  });

  test("preserves inline Planner widget guidance and rewrites references in generated `asis-visual-explainer` and `asis`", () => {
    const out = makeTempDir("asis-skills-inline-widgets-");
    const generated = generateAsisSkills({ repoRoot: REPO_ROOT, outDir: out });

    const visual = generated.find(
      (item) => item.entry.scope === "extra" && item.entry.asisName === "asis-visual-explainer",
    )!;
    const visualMd = readFileSync(join(visual.destDir, "SKILL.md"), "utf8");

    expect(validateAsisSkillDir(visual.destDir).valid).toBe(true);
    expect(findCliLeaksInText(visualMd)).toEqual([]);
    expect(visualMd.indexOf("## Inline Plan Widget path (default for Planner Markdown plans)")).toBeGreaterThan(-1);
    expect(visualMd.indexOf("## Inline Plan Widget path (default for Planner Markdown plans)")).toBeLessThan(
      visualMd.indexOf("\n## Plan path\n"),
    );
    expect(visualMd).toContain("asis annotate <plan.md> --gate --json");
    expect(visualMd).toContain("asis annotate <file> --render-html --gate");
    expect(visualMd).not.toContain("plannotator annotate");
    expect(visualMd).toContain("ChapterScrubber");
    expect(visualMd).toContain(":::question");
    expect(visualMd).toContain("EMBED_THEME_TOKENS");
    expect(visualMd).toContain("Papel Puro");
    expect(visualMd).toContain("clipPx: 960");

    const coreAsis = generated.find(
      (item) => item.entry.scope === "core" && item.entry.asisName === "asis",
    )!;
    const coreAsisMd = readFileSync(join(coreAsis.destDir, "SKILL.md"), "utf8");

    expect(validateAsisSkillDir(coreAsis.destDir).valid).toBe(true);
    expect(findCliLeaksInText(coreAsisMd)).toEqual([]);
    expect(coreAsisMd).toContain("## Inline HTML and SVG in Markdown");
    expect(coreAsisMd).toContain("allow-scripts allow-forms");
    expect(coreAsisMd).toContain("512 KB");
    expect(coreAsisMd).toContain("```html");
    expect(coreAsisMd).toContain("```svg");
    expect(coreAsisMd).toContain("asis-visual-explainer");
    expect(coreAsisMd).not.toContain("plannotator-visual-explainer");
    expect(coreAsisMd).toContain("## asis notes");
    expect(coreAsisMd).toContain("asis notes list");
    expect(coreAsisMd).toContain("asis notes add");
    expect(coreAsisMd).not.toContain("plannotator notes");
  });
});

describe("provenance, permissions, and leak-free validation", () => {
  test("validates all 12 skills, catches upstream command leaks, and preserves executable bits", () => {
    const out = makeTempDir("asis-skills-validate-");
    const generated = generateAsisSkills({ repoRoot: REPO_ROOT, outDir: out });

    for (const item of generated) {
      const check = validateAsisSkillDir(item.destDir);
      expect(check.errors).toEqual([]);
      expect(check.valid).toBe(true);

      // Scan every markdown/yaml file for leaked upstream CLI commands
      for (const rel of listAllFilesRelative(item.destDir)) {
        if (!rel.endsWith(".md") && !rel.endsWith(".yaml")) continue;
        const text = readFileSync(join(item.destDir, rel), "utf8");
        expect(findCliLeaksInText(text)).toEqual([]);
      }
    }

    // Verify executable permission preservation explicitly with a 0755 script in a staged source tree
    const stagedRepo = makeTempDir("asis-staged-repo-");
    const stagedSkills = join(stagedRepo, "apps", "skills");
    cpSync(join(REPO_ROOT, "apps", "skills"), stagedSkills, { recursive: true });
    const stagedScript = join(
      stagedSkills,
      "extra",
      "asis-compound",
      "scripts",
      "extract_exit_plan_mode_outcomes.py",
    );
    chmodSync(stagedScript, 0o755);

    const stagedOut = makeTempDir("asis-staged-out-");
    generateAsisSkills({
      repoRoot: stagedRepo,
      outDir: stagedOut,
      scopes: ["extra"],
    });
    const destScript = join(
      stagedOut,
      "extra",
      "asis-compound",
      "scripts",
      "extract_exit_plan_mode_outcomes.py",
    );
    expect(statSync(destScript).mode & 0o777).toBe(0o755);
    expect(validateAsisSkillDir(join(stagedOut, "extra", "asis-compound")).valid).toBe(true);
  });

  test("distinguishes Asis vs upstream Plannotator provenance even when document bytes match", () => {
    const out = makeTempDir("asis-provenance-");
    generateAsisSkills({ repoRoot: REPO_ROOT, outDir: out });

    const upstreamVisual = join(makeTempDir("upstream-fixture-"), "plannotator-visual-explainer");
    cpSync(join(REPO_ROOT, "apps", "skills", "extra", "asis-visual-explainer"), upstreamVisual, { recursive: true });
    const upstreamSkill = join(upstreamVisual, "SKILL.md");
    writeFileSync(upstreamSkill, readFileSync(upstreamSkill, "utf8").replace("name: asis-visual-explainer", "name: plannotator-visual-explainer"));
    const asisVisual = join(out, "extra", "asis-visual-explainer");

    // Auxiliary reference file `diagram-shell.md` has identical content in a neutral file,
    // yet provenance inspection distinguishes origin reliably.
    const asisInfo = inspectSkillProvenance(asisVisual);
    const upstreamInfo = inspectSkillProvenance(upstreamVisual);

    expect(asisInfo.origin).toBe("asis-fork");
    expect(asisInfo.skillName).toBe("asis-visual-explainer");
    expect(asisInfo.hasProvenanceFile).toBe(true);
    expect(asisInfo.provenance?.binaryCommand).toBe("asis");

    expect(upstreamInfo.origin).toBe("plannotator-upstream");
    expect(upstreamInfo.skillName).toBe("plannotator-visual-explainer");
    expect(upstreamInfo.hasProvenanceFile).toBe(false);

    // Identical bytes of report-template.html across upstream & asis-compound
    const upstreamTemplate = readFileSync(
      join(REPO_ROOT, "apps", "skills", "extra", "asis-compound", "assets", "report-template.html"),
    );
    const asisTemplate = readFileSync(
      join(out, "extra", "asis-compound", "assets", "report-template.html"),
    );
    expect(sha256(upstreamTemplate)).toBe(sha256(asisTemplate));
    expect(inspectSkillProvenance(join(out, "extra", "asis-compound")).origin).toBe("asis-fork");
    expect(
      inspectSkillProvenance(join(REPO_ROOT, "apps", "skills", "extra", "asis-compound")).origin,
    ).toBe("unknown");

    // Tampering with a file inside the generated skill is detected via provenance hash check
    const provPath = join(asisVisual, ASIS_PROVENANCE_FILENAME);
    const prov = JSON.parse(readFileSync(provPath, "utf8")) as AsisSkillProvenance;
    expect(prov.files.length).toBeGreaterThan(1);
    writeFileSync(join(asisVisual, "SKILL.md"), "---\nname: asis-visual-explainer\n---\n# Tampered\n");
    const tamperedInfo = inspectSkillProvenance(asisVisual);
    expect(tamperedInfo.origin).toBe("tampered");
    expect(tamperedInfo.errors.some((e) => e.includes("SHA-256 mismatch"))).toBe(true);
  });
});

describe("PATH resolution with harmless plannotator decoy", () => {
  test("commands instructed by asis-{annotate,review,last,inbox} resolve to asis and never hit decoy plannotator", () => {
    const sandbox = makeTempDir("asis-path-decoy-");
    const skillsOut = join(sandbox, "skills");
    const decoyBin = join(sandbox, "decoy-bin");
    const asisBin = join(sandbox, "asis-bin");
    mkdirSync(decoyBin, { recursive: true });
    mkdirSync(asisBin, { recursive: true });

    generateAsisSkills({ repoRoot: REPO_ROOT, outDir: skillsOut });

    // Harmless decoy placed FIRST in PATH: fails loudly if ever invoked
    const decoyPath = join(decoyBin, "plannotator");
    writeFileSync(
      decoyPath,
      "#!/bin/sh\necho 'DECOY_PLANNOTATOR_CALLED' >&2\nexit 99\n",
      "utf8",
    );
    chmodSync(decoyPath, 0o755);

    // Real/stub Asis binary placed AFTER decoy in PATH: emits its own identity, version, and SHA-256
    const asisPath = join(asisBin, "asis");
    const asisBody = [
      "#!/bin/sh",
      'SELF="$0"',
      'HASH=$(sha256sum "$SELF" | awk \'{print $1}\')',
      'echo "BINARY=asis VERSION=0.29.3-asis-test SHA256=$HASH ARGS=$*"',
      "exit 0",
      "",
    ].join("\n");
    writeFileSync(asisPath, asisBody, "utf8");
    chmodSync(asisPath, 0o755);
    const expectedAsisHash = sha256(asisBody);

    const testEnv = {
      ...process.env,
      PATH: `${decoyBin}:${asisBin}:${process.env.PATH ?? ""}`,
    };

    const launcherExpectations: Array<{
      path: string;
      mode: "core" | "claude";
      argSub: string;
      expectedSubcmd: string;
    }> = [
      {
        path: join(skillsOut, "core", "asis-annotate", "SKILL.md"),
        mode: "core",
        argSub: "sample.html",
        expectedSubcmd: "annotate sample.html",
      },
      {
        path: join(skillsOut, "core", "asis-review", "SKILL.md"),
        mode: "core",
        argSub: "--base main",
        expectedSubcmd: "review --base main",
      },
      {
        path: join(skillsOut, "core", "asis-last", "SKILL.md"),
        mode: "core",
        argSub: "",
        expectedSubcmd: "last",
      },
      {
        path: join(skillsOut, "core", "asis-inbox", "SKILL.md"),
        mode: "core",
        argSub: "",
        expectedSubcmd: "inbox --open",
      },
      {
        path: join(skillsOut, "claude", "asis-annotate", "SKILL.md"),
        mode: "claude",
        argSub: "sample.html --gate --json",
        expectedSubcmd: "annotate sample.html --gate --json",
      },
      {
        path: join(skillsOut, "claude", "asis-review", "SKILL.md"),
        mode: "claude",
        argSub: "--diff-type uncommitted",
        expectedSubcmd: "review --diff-type uncommitted",
      },
      {
        path: join(skillsOut, "claude", "asis-last", "SKILL.md"),
        mode: "claude",
        argSub: "--json",
        expectedSubcmd: "annotate-last --json",
      },
      {
        path: join(skillsOut, "claude", "asis-inbox", "SKILL.md"),
        mode: "claude",
        argSub: "",
        expectedSubcmd: "inbox --open",
      },
    ];

    for (const item of launcherExpectations) {
      const md = readFileSync(item.path, "utf8");
      const rawCmd =
        item.mode === "claude"
          ? extractClaudeInjectionCommand(md)
          : extractCoreBashCommand(md);

      expect(rawCmd.startsWith("asis ")).toBe(true);
      const concreteCmd = rawCmd
        .replace("<path-or-url>", item.argSub)
        .replace("[--base <ref>] [--diff-type <type>] [directory-or-pr-url]", item.argSub)
        .replace("$ARGUMENTS", item.argSub)
        .trim();

      const res = Bun.spawnSync(["/bin/sh", "-c", concreteCmd], {
        env: testEnv,
        stdout: "pipe",
        stderr: "pipe",
      });

      expect(res.exitCode).toBe(0);
      const stdout = res.stdout.toString();
      const stderr = res.stderr.toString();
      expect(stderr).not.toContain("DECOY_PLANNOTATOR_CALLED");
      expect(stdout).toContain("BINARY=asis");
      expect(stdout).toContain(`SHA256=${expectedAsisHash}`);
      expect(stdout).toContain(`ARGS=${item.expectedSubcmd}`);
    }
  });
});

describe("operational verification of the 3 extra skills in sandbox", () => {
  function setupRealAsisShimOnPath(sandboxRoot: string): {
    binEnv: Record<string, string>;
    dataDir: string;
  } {
    if (hookDistStubs.length === 0) {
      hookDistStubs = stubHookDistHtml();
    }
    const decoyBin = join(sandboxRoot, "decoy-bin");
    const asisBin = join(sandboxRoot, "asis-bin");
    const dataDir = join(sandboxRoot, "asis-data");
    mkdirSync(decoyBin, { recursive: true });
    mkdirSync(asisBin, { recursive: true });
    mkdirSync(dataDir, { recursive: true });

    const decoyPath = join(decoyBin, "plannotator");
    writeFileSync(
      decoyPath,
      "#!/bin/sh\necho 'DECOY_PLANNOTATOR_CALLED' >&2\nexit 99\n",
      "utf8",
    );
    chmodSync(decoyPath, 0o755);

    const asisPath = join(asisBin, "asis");
    writeFileSync(
      asisPath,
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI_ENTRY)} "$@"\n`,
      "utf8",
    );
    chmodSync(asisPath, 0o755);

    return {
      dataDir,
      binEnv: {
        ...process.env,
        PATH: `${decoyBin}:${asisBin}:${process.env.PATH ?? ""}`,
        ASIS_DATA_DIR: dataDir,
        PLANNOTATOR_DATA_DIR: dataDir,
        ASIS_BROWSER: NO_BROWSER,
        PLANNOTATOR_BROWSER: NO_BROWSER,
        ASIS_REMOTE: "0",
        PLANNOTATOR_REMOTE: "0",
        ASIS_PORT: "0",
        PLANNOTATOR_PORT: "0",
        ASIS_AI: "disabled",
        PLANNOTATOR_AI: "disabled",
        ASIS_UPDATE_CHECK: "0",
        PLANNOTATOR_UPDATE_CHECK: "0",
        NO_ANON_PING: "1",
      },
    };
  }

  test("asis-setup-goal runs interview and facts flow via `asis setup-goal` and produces facts.md + facts.meta.json", async () => {
    const sandbox = makeTempDir("asis-extra-setup-goal-");
    const skillsOut = join(sandbox, "skills");
    generateAsisSkills({ repoRoot: REPO_ROOT, outDir: skillsOut, scopes: ["extra"] });

    const setupGoalMd = readFileSync(
      join(skillsOut, "extra", "asis-setup-goal", "SKILL.md"),
      "utf8",
    );
    expect(setupGoalMd).toContain("asis setup-goal interview goals/<slug>/interview.json --json");
    expect(setupGoalMd).toContain("asis setup-goal facts goals/<slug>/facts-review.json --json");
    expect(setupGoalMd).not.toContain("plannotator setup-goal");

    const { binEnv } = setupRealAsisShimOnPath(sandbox);
    const goalDir = join(sandbox, "goals", "sample-goal");
    mkdirSync(goalDir, { recursive: true });

    // 1. Interview stage
    const interviewBundle = {
      stage: "interview",
      title: "Sample Goal Setup",
      goalSlug: "sample-goal",
      questions: [
        {
          id: "scope",
          prompt: "What should be in scope?",
          answerMode: "single-custom",
          recommendedOptionIds: ["cli"],
          options: [
            { id: "cli", label: "CLI" },
            { id: "ui", label: "UI" },
          ],
          required: true,
        },
      ],
    };
    const interviewPath = join(goalDir, "interview.json");
    writeFileSync(interviewPath, JSON.stringify(interviewBundle, null, 2));
    expect(normalizeGoalSetupBundle(interviewBundle, "interview").questions).toHaveLength(1);

    const interviewReadyFile = join(sandbox, "interview-ready.json");
    const interviewProc = Bun.spawn(
      ["asis", "setup-goal", "interview", interviewPath, "--json"],
      {
        cwd: sandbox,
        env: { ...binEnv, ASIS_READY_FILE: interviewReadyFile },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    let interviewResult: {
      decision: string;
      stage: string;
      result: { answers: Array<{ answer: string }> };
    };
    try {
      const interviewReady = JSON.parse(await waitForFileContent(interviewReadyFile)) as {
        url: string;
      };
      const goalPayload = await fetch(`${interviewReady.url}/api/goal-setup`).then((r) => r.json());
      expect(goalPayload.mode).toBe("goal-setup");
      expect(goalPayload.goalSetup.stage).toBe("interview");

      const submitInterviewRes = await fetch(`${interviewReady.url}/api/goal-setup/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          answers: [
            {
              questionId: "scope",
              selectedOptionIds: ["cli"],
              customAnswer: "",
              answer: "CLI",
              completed: true,
            },
          ],
        }),
      });
      expect(submitInterviewRes.status).toBe(200);

      const [interviewExit, interviewStdout, interviewStderr] = await Promise.all([
        interviewProc.exited,
        new Response(interviewProc.stdout).text(),
        new Response(interviewProc.stderr).text(),
      ]);
      expect(interviewExit).toBe(0);
      expect(interviewStderr).not.toContain("DECOY_PLANNOTATOR_CALLED");

      interviewResult = JSON.parse(interviewStdout);
      writeFileSync(join(goalDir, "interview-result.json"), interviewStdout);
      expect(interviewResult.decision).toBe("submitted");
      expect(interviewResult.stage).toBe("interview");
      expect(interviewResult.result.answers[0]!.answer).toBe("CLI");
    } finally {
      try {
        interviewProc.kill();
      } catch {
        // Already exited
      }
    }

    // 2. Facts stage
    const factsBundle = {
      stage: "facts",
      title: "Sample Goal Facts",
      goalSlug: "sample-goal",
      facts: [
        {
          id: "fact-1",
          text: "The CLI command resolves to asis without hitting plannotator.",
          accepted: false,
          removed: false,
          recommendedAutomatedVerification: true,
          automatedVerification: true,
        },
      ],
    };
    const factsPath = join(goalDir, "facts-review.json");
    writeFileSync(factsPath, JSON.stringify(factsBundle, null, 2));
    expect(normalizeGoalSetupBundle(factsBundle, "facts").facts).toHaveLength(1);

    const factsReadyFile = join(sandbox, "facts-ready.json");
    const factsProc = Bun.spawn(
      ["asis", "setup-goal", "facts", factsPath, "--json"],
      {
        cwd: sandbox,
        env: { ...binEnv, ASIS_READY_FILE: factsReadyFile },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    let factsResult: {
      decision: string;
      stage: string;
      result: {
        facts: Array<{
          id: string;
          text: string;
          comment?: string;
          accepted: boolean;
          removed: boolean;
          recommendedAutomatedVerification?: boolean;
          automatedVerification?: boolean;
        }>;
      };
    };
    try {
      const factsReady = JSON.parse(await waitForFileContent(factsReadyFile)) as { url: string };
      const submitFactsRes = await fetch(`${factsReady.url}/api/goal-setup/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          facts: [
            {
              id: "fact-1",
              text: "The CLI command resolves to asis without hitting plannotator.",
              accepted: true,
              removed: false,
              recommendedAutomatedVerification: true,
              automatedVerification: true,
              comment: "Verified in sandbox",
            },
          ],
        }),
      });
      expect(submitFactsRes.status).toBe(200);

      const [factsExit, factsStdout, factsStderr] = await Promise.all([
        factsProc.exited,
        new Response(factsProc.stdout).text(),
        new Response(factsProc.stderr).text(),
      ]);
      expect(factsExit).toBe(0);
      expect(factsStderr).not.toContain("DECOY_PLANNOTATOR_CALLED");

      factsResult = JSON.parse(factsStdout);
      writeFileSync(join(goalDir, "facts-result.json"), factsStdout);
      expect(factsResult.decision).toBe("submitted");
      expect(factsResult.stage).toBe("facts");
      expect(factsResult.result.facts[0]!.accepted).toBe(true);
      expect(factsResult.result.facts[0]!.automatedVerification).toBe(true);
    } finally {
      try {
        factsProc.kill();
      } catch {
        // Already exited
      }
    }

    // Emit facts.md and facts.meta.json per asis-setup-goal Phase 3
    const acceptedFacts = factsResult.result.facts.filter(
      (f: { accepted: boolean; removed: boolean }) => f.accepted && !f.removed,
    );
    writeFileSync(
      join(goalDir, "facts.md"),
      acceptedFacts.map((f: { text: string }) => `- ${f.text}`).join("\n") + "\n",
    );
    writeFileSync(
      join(goalDir, "facts.meta.json"),
      JSON.stringify(
        acceptedFacts.map(
          (f: {
            id: string;
            text: string;
            comment?: string;
            recommendedAutomatedVerification?: boolean;
            automatedVerification?: boolean;
          }) => ({
            id: f.id,
            text: f.text,
            comment: f.comment ?? "",
            recommendedAutomatedVerification: Boolean(f.recommendedAutomatedVerification),
            automatedVerification: Boolean(f.automatedVerification),
          }),
        ),
        null,
        2,
      ),
    );
    expect(existsSync(join(goalDir, "facts.md"))).toBe(true);
    expect(existsSync(join(goalDir, "facts.meta.json"))).toBe(true);
  }, 30_000);

  test("asis-visual-explainer produces host-themed, contract-valid HTML revisable via `asis annotate --render-html --gate --json`", async () => {
    const sandbox = makeTempDir("asis-extra-visual-");
    const skillsOut = join(sandbox, "skills");
    generateAsisSkills({ repoRoot: REPO_ROOT, outDir: skillsOut, scopes: ["extra"] });

    const veDir = join(skillsOut, "extra", "asis-visual-explainer");
    const skillMd = readFileSync(join(veDir, "SKILL.md"), "utf8");
    const themeRef = readFileSync(join(veDir, "references", "theme-override.md"), "utf8");
    const shellRef = readFileSync(join(veDir, "references", "diagram-shell.md"), "utf8");

    expect(skillMd).toContain("asis annotate <file> --render-html --gate");
    expect(skillMd).not.toContain("plannotator annotate");
    expect(themeRef).toContain('<meta name="plannotator-theme" content="host">');

    // Extract CSS contract pieces from the generated references to build a real explainer HTML
    const shellCssMatch = shellRef.match(/```css\n([\s\S]*?)\n```/);
    expect(shellCssMatch).not.toBeNull();
    const viewportRule = shellRef.match(/\.mermaid-viewport\s*\{([^}]*)\}/)?.[1] ?? "";
    const canvasRule = shellRef.match(/\.mermaid-canvas\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(viewportRule).toMatch(/position:\s*relative/);
    expect(viewportRule).toMatch(/overflow:\s*hidden/);
    expect(canvasRule).toMatch(/position:\s*absolute/);

    const htmlPath = join(sandbox, "explainer.html");
    const explainerHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="plannotator-theme" content="host">
<title>Asis Visual Explainer Probe</title>
<style>
:root {
  --background: oklch(0.97 0.005 260);
  --foreground: oklch(0.18 0.02 260);
  --card: oklch(1 0 0);
  --muted: oklch(0.92 0.01 260);
  --primary: oklch(0.50 0.25 280);
  --border: oklch(0.88 0.01 260);
}
body { background: var(--background); color: var(--foreground); font-family: system-ui, sans-serif; }
.diagram-shell { border: 1px solid var(--border); background: var(--card); overflow: hidden; }
.mermaid-wrap { position: relative; }
.mermaid-viewport { position: relative; height: 320px; overflow: hidden; }
.mermaid-canvas { position: absolute; top: 0; left: 0; }
</style>
</head>
<body>
<main>
  <h1>Asis Skill Architecture</h1>
  <figure class="diagram-shell">
    <div class="mermaid-wrap">
      <div class="mermaid-viewport">
        <div class="mermaid-canvas">
          <svg role="img" aria-label="Architecture diagram"><rect width="120" height="48"/></svg>
        </div>
      </div>
    </div>
    <figcaption><b>Figure 1.</b> Source to Asis skill derivation.</figcaption>
  </figure>
</main>
</body>
</html>`;
    writeFileSync(htmlPath, explainerHtml, "utf8");
    expect(hasHostThemeOptIn(explainerHtml)).toBe(true);

    // Serve the generated HTML via real `asis annotate <file> --render-html --gate --json` and approve it via HTTP
    const { binEnv } = setupRealAsisShimOnPath(sandbox);
    const readyFile = join(sandbox, "annotate-ready.json");
    const resultFile = join(sandbox, "explainer-decision.json");

    const proc = Bun.spawn(
      ["asis", "annotate", htmlPath, "--render-html", "--gate", "--json", "--result-file", resultFile],
      {
        cwd: sandbox,
        env: { ...binEnv, ASIS_READY_FILE: readyFile },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    try {
      const ready = JSON.parse(await waitForFileContent(readyFile)) as { url: string };
      const planRes = await fetch(`${ready.url}/api/plan`).then((r) => r.json());
      expect(planRes.mode).toBe("annotate");
      expect(planRes.renderAs).toBe("html");
      expect(planRes.rawHtml).toContain("Asis Skill Architecture");

      const approveRes = await fetch(`${ready.url}/api/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          feedback: "Verified Asis host-theme HTML structure",
          serverSession: planRes.serverSession,
        }),
      });
      expect(approveRes.status).toBe(200);

      const [exitCode, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      expect(exitCode).toBe(0);
      expect(stderr).not.toContain("DECOY_PLANNOTATOR_CALLED");

      const decision = JSON.parse(stdout);
      expect(decision.decision).toBe("approved");
      expect(decision.feedback).toBe("Verified Asis host-theme HTML structure");
      expect(JSON.parse(readFileSync(resultFile, "utf8"))).toEqual(decision);
    } finally {
      try {
        proc.kill();
      } catch {
        // Already exited
      }
    }
  }, 30_000);

  test("asis-compound executes its parser on controlled denied-plan history and derives report + corrective prompt", () => {
    const sandbox = makeTempDir("asis-extra-compound-");
    const skillsOut = join(sandbox, "skills");
    generateAsisSkills({ repoRoot: REPO_ROOT, outDir: skillsOut, scopes: ["extra"] });

    const compoundDir = join(skillsOut, "extra", "asis-compound");
    const compoundMd = readFileSync(join(compoundDir, "SKILL.md"), "utf8");
    const fallbackMd = readFileSync(
      join(compoundDir, "references", "claude-code-fallback.md"),
      "utf8",
    );
    expect(compoundMd).toContain("asis data-dir");
    expect(fallbackMd).toContain("asis data-dir");
    const generatedReportTemplate = readFileSync(
      join(compoundDir, "assets", "report-template.html"),
      "utf8",
    );
    expect(generatedReportTemplate).toContain("Asis archive");
    expect(generatedReportTemplate).not.toMatch(/plannotator|backnotprop/i);

    const { binEnv, dataDir } = setupRealAsisShimOnPath(sandbox);

    // Confirm `asis data-dir` resolves to the sandbox dataDir (without creating stray ~/.plannotator)
    const dataDirRes = Bun.spawnSync(["asis", "data-dir"], {
      env: binEnv,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(dataDirRes.exitCode).toBe(0);
    expect(dataDirRes.stdout.toString().trim()).toBe(dataDir);
    expect(dataDirRes.stderr.toString()).not.toContain("DECOY_PLANNOTATOR_CALLED");

    // 1. Seed a controlled Claude Code JSONL transcript fixture with approvals and denials
    const claudeProjectsDir = join(sandbox, "claude-projects", "proj-a");
    mkdirSync(claudeProjectsDir, { recursive: true });
    const fixtureEvents = [
      {
        type: "assistant",
        timestamp: "2026-10-01T10:00:00Z",
        sessionId: "sess-1",
        cwd: "/tmp/proj-a",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "tu-approve-1",
              name: "ExitPlanMode",
              input: { plan: "# Plan 1\nAdd tests first." },
            },
          ],
        },
      },
      {
        type: "user",
        timestamp: "2026-10-01T10:01:00Z",
        sessionId: "sess-1",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tu-approve-1",
              is_error: false,
              content: "User has approved your plan.",
            },
          ],
        },
      },
      {
        type: "assistant",
        timestamp: "2026-10-02T11:00:00Z",
        sessionId: "sess-2",
        cwd: "/tmp/proj-a",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "tu-deny-1",
              name: "ExitPlanMode",
              input: { plan: "# Plan 2\nRewrite everything across 20 files." },
            },
          ],
        },
      },
      {
        type: "user",
        timestamp: "2026-10-02T11:02:00Z",
        sessionId: "sess-2",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tu-deny-1",
              is_error: true,
              content:
                "The user doesn't want to proceed with this tool use. The tool use was rejected To tell you how to proceed, the user said:\nScope too broad: split into smaller milestones and add rollback verification.",
            },
          ],
        },
      },
      {
        type: "assistant",
        timestamp: "2026-10-03T12:00:00Z",
        sessionId: "sess-3",
        cwd: "/tmp/proj-a",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "tu-deny-2",
              name: "ExitPlanMode",
              input: { plan: "# Plan 3\nSkip integration check." },
            },
          ],
        },
      },
      {
        type: "user",
        timestamp: "2026-10-03T12:03:00Z",
        sessionId: "sess-3",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tu-deny-2",
              is_error: true,
              content:
                "The user doesn't want to proceed with this tool use. The tool use was rejected To tell you how to proceed, the user said:\nMissing verification command: name the exact test command and rollback step.",
            },
          ],
        },
      },
    ];
    writeFileSync(
      join(claudeProjectsDir, "session.jsonl"),
      fixtureEvents.map((e) => JSON.stringify(e)).join("\n") + "\n",
    );

    const parserScript = join(
      compoundDir,
      "scripts",
      "extract_exit_plan_mode_outcomes.py",
    );
    const jsonOut = join(sandbox, "compound-out", "human-reasons.json");
    mkdirSync(join(sandbox, "compound-out"), { recursive: true });

    const pyRes = Bun.spawnSync(
      [
        "python3",
        parserScript,
        "--projects-dir",
        join(sandbox, "claude-projects"),
        "--json-out",
        jsonOut,
        "--show-samples",
        "0",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    expect(pyRes.exitCode).toBe(0);

    const manifestPath = join(
      sandbox,
      "compound-out",
      "human-reasons",
      "human-reasons.manifest.json",
    );
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      records_filter_record_count: number;
      part_count: number;
      summary: {
        total_exit_plan_attempts: number;
        approved_native: number;
        denied_native_with_reason: number;
        human_reasons_total: number;
      };
      parts: Array<{ part_index: number; file_name: string; record_count: number }>;
    };

    expect(manifest.summary.total_exit_plan_attempts).toBe(3);
    expect(manifest.summary.approved_native).toBe(1);
    expect(manifest.summary.denied_native_with_reason).toBe(2);
    expect(manifest.summary.human_reasons_total).toBe(2);
    expect(manifest.records_filter_record_count).toBe(2);
    expect(manifest.parts.length).toBeGreaterThanOrEqual(1);

    // Dynamically read all part files (no hardcoded answers)
    const extractedReasons: Array<{
      session_id: string;
      human_reason: string;
      timestamp: string;
    }> = [];
    for (const part of manifest.parts) {
      const partPath = resolve(manifestPath, "..", part.file_name);
      const partData = JSON.parse(readFileSync(partPath, "utf8")) as {
        records: Array<{ session_id: string; human_reason: string; timestamp: string }>;
      };
      extractedReasons.push(...partData.records);
    }
    expect(extractedReasons).toHaveLength(manifest.records_filter_record_count);

    // Derive taxonomy and corrective instructions purely from extractedReasons
    const categoryBuckets = new Map<string, string[]>();
    for (const rec of extractedReasons) {
      const key = rec.human_reason.split(":")[0]!.trim();
      const list = categoryBuckets.get(key) ?? [];
      list.push(rec.human_reason);
      categoryBuckets.set(key, list);
    }

    const directives = [...categoryBuckets.entries()].map(
      ([category, reasons], idx) =>
        `${idx + 1}. Address "${category}" upfront: ${reasons[0]}`,
    );
    const coveragePct = Math.round(
      (extractedReasons.length / manifest.summary.human_reasons_total) * 100,
    );

    const plansDir = join(dataDir, "plans");
    const hookDir = join(dataDir, "hooks", "compound");
    mkdirSync(plansDir, { recursive: true });
    mkdirSync(hookDir, { recursive: true });

    const proposalPath = join(hookDir, "enterplanmode-improve-hook.txt");
    writeFileSync(proposalPath, directives.join("\n") + "\n", "utf8");

    const templateHtml = readFileSync(
      join(compoundDir, "assets", "report-template.html"),
      "utf8",
    );
    expect(templateHtml).toContain("<!DOCTYPE html>");

    const generatedReportPath = join(plansDir, "compound-planning-report.html");
    const dashboardHtml = [
      "<!doctype html>",
      '<html lang="en">',
      '<head><meta charset="utf-8"><meta name="plannotator-theme" content="host"><title>Asis Compound Report</title></head>',
      "<body>",
      `<header><h1>Compound Planning Analysis</h1><span>${manifest.summary.human_reasons_total} denials · ${manifest.summary.total_exit_plan_attempts} attempts</span></header>`,
      `<section id="coverage"><p>Corrective instructions address ${coveragePct}% of recovered denial reasons.</p></section>`,
      `<section id="taxonomy"><ul>${[...categoryBuckets.entries()]
        .map(([cat, list]) => `<li><strong>${cat}</strong> (${list.length}): ${list[0]}</li>`)
        .join("")}</ul></section>`,
      `<section id="corrective-prompt"><pre>${directives.join("\n")}</pre></section>`,
      "</body>",
      "</html>",
    ].join("\n");
    writeFileSync(generatedReportPath, dashboardHtml, "utf8");

    const savedProposal = readFileSync(proposalPath, "utf8");
    const savedReport = readFileSync(generatedReportPath, "utf8");
    expect(savedProposal).toContain("Scope too broad");
    expect(savedProposal).toContain("Missing verification command");
    expect(savedReport).toContain(`${manifest.summary.human_reasons_total} denials`);
    expect(savedReport).toContain(`${coveragePct}%`);
    expect(hasHostThemeOptIn(savedReport)).toBe(true);
  }, 30_000);

  test("custom binaryCommand rewrites native asis executable mentions and rejects unrewritten asis leaks", () => {
    const out = makeTempDir("asis-skills-custom-bin-");
    const generated = generateAsisSkills({
      repoRoot: REPO_ROOT,
      outDir: out,
      binaryCommand: "asis-local",
    });
    expect(generated.length).toBe(12);

    for (const item of generated) {
      const check = validateAsisSkillDir(item.destDir, {
        expectedBinaryCommand: "asis-local",
      });
      expect(check.valid, `${item.entry.scope}/${item.entry.asisName}: ${check.errors.join("; ")}`).toBe(true);
    }

    const coreSkillMd = readFileSync(join(out, "core", "asis", "SKILL.md"), "utf8");
    expect(coreSkillMd).toContain("`asis-local` CLI");
    expect(coreSkillMd).toContain("`asis-local` binary");
    expect(coreSkillMd).toContain("bare `asis-local`");
    expect(coreSkillMd).toContain("ASIS_SHARE");
    expect(coreSkillMd).not.toContain("ASIS_LOCAL_SHARE");
    expect(coreSkillMd).not.toContain("`asis` CLI");
    expect(coreSkillMd).not.toContain("`asis` binary");
    expect(coreSkillMd).not.toContain("bare `asis`");

    const goalYaml = readFileSync(join(out, "extra", "asis-setup-goal", "agents", "openai.yaml"), "utf8");
    expect(goalYaml).toContain("$asis-setup-goal");
    expect(goalYaml).not.toContain("$asis-local-setup-goal");

    // Custom binary names ending in `asis` (e.g. `dev.asis`, `dev+asis`) must not double-rewrite or trip leak detection
    for (const customBin of ["dev.asis", "dev+asis"]) {
      const customOut = makeTempDir(`asis-skills-custom-${customBin.replace(/[^a-z0-9]/gi, "_")}-`);
      const customGenerated = generateAsisSkills({
        repoRoot: REPO_ROOT,
        outDir: customOut,
        binaryCommand: customBin,
      });
      expect(customGenerated.length).toBe(12);
      for (const item of customGenerated) {
        const check = validateAsisSkillDir(item.destDir, {
          expectedBinaryCommand: customBin,
        });
        expect(check.valid, `${customBin} ${item.entry.scope}/${item.entry.asisName}: ${check.errors.join("; ")}`).toBe(true);
      }
      const claudeReviewMd = readFileSync(join(customOut, "claude", "asis-review", "SKILL.md"), "utf8");
      expect(claudeReviewMd).toContain(`!\`${customBin} review $ARGUMENTS\``);
      expect(claudeReviewMd).not.toContain(`${customBin.slice(0, -4)}${customBin}`);
    }

    // Injecting an unrewritten `asis` command, `--version`, or `<command>` template must be flagged by validateAsisSkillDir
    expect(findCliLeaksInText("Run `asis review`.", "review").length).toBe(1);
    expect(findCliLeaksInText("Run `asis --version`.", "dev+asis").length).toBe(1);
    expect(rewriteProseAndCommands("Run `asis --version`.", "dev+asis")).toBe("Run `dev+asis --version`.");

    const annotatePath = join(out, "core", "asis-annotate", "SKILL.md");
    const leaked = `${readFileSync(annotatePath, "utf8")}\nRun \`asis <command>\`.\n`;
    writeFileSync(annotatePath, leaked, "utf8");
    const leakedCheck = validateAsisSkillDir(join(out, "core", "asis-annotate"), {
      expectedBinaryCommand: "asis-local",
    });
    expect(leakedCheck.valid).toBe(false);
    expect(leakedCheck.errors.some((e) => e.includes("Upstream CLI command leak in SKILL.md"))).toBe(true);
  });

  test("supports legacy pre-rename apps/skills/plannotator* source checkouts via repoRoot", () => {
    const legacyRepo = makeTempDir("asis-legacy-skills-source-");
    for (const entry of ASIS_SKILL_ENTRIES) {
      cpSync(
        join(REPO_ROOT, entry.sourceRelativeDir),
        join(legacyRepo, "apps", "skills", entry.scope, entry.upstreamName),
        { recursive: true },
      );
    }

    const out = makeTempDir("asis-skills-from-legacy-");
    const generated = generateAsisSkills({
      repoRoot: legacyRepo,
      outDir: out,
    });
    expect(generated.length).toBe(12);
    for (const item of generated) {
      expect(item.provenance.sourceRelativePath).toBe(`apps/skills/${item.entry.scope}/${item.entry.upstreamName}`);
      const check = validateAsisSkillDir(item.destDir);
      expect(check.valid, `${item.entry.scope}/${item.entry.asisName}: ${check.errors.join("; ")}`).toBe(true);
    }
  });
});
