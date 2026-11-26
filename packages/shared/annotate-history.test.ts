import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyAnnotateFeedbackRef,
  computeAnnotateHistory,
  FEEDBACK_ROUNDS_FILENAME,
  loadAnnotateRoundSnapshots,
  readAnnotateFeedbackRounds,
  registerAnnotateFeedbackRef,
} from "./annotate-history";

const ENV_KEYS = ["ASIS_DATA_DIR", "PLANNOTATOR_DATA_DIR"] as const;

describe("annotate-history feedback rounds (R7.2)", () => {
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
  let root = "";
  let dataDir = "";
  const project = "r7-unit-project";

  beforeEach(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    root = mkdtempSync(join(tmpdir(), "asis-annotate-history-"));
    dataDir = join(root, "data");
    delete process.env.ASIS_DATA_DIR;
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key]!;
    }
    rmSync(root, { recursive: true, force: true });
  });

  test("registers verifiable feedbackRef with sha256 baseHash, 0600 permissions, and applies confirmed rounds idempotently", () => {
    const docPath = join(root, "plan.md");
    const v1 = "# Plan\n\nTexto base v1.\n";
    const v2 = "# Plan\n\nTexto editado sin feedback v2.\n";
    const v3 = "# Plan\n\nTexto corregido tras feedback R1.\n";
    const v4 = "# Plan\n\nTexto editado ordinario v4.\n";
    const v5 = "# Plan\n\nTexto corregido tras feedback R2.\n";

    const h1 = computeAnnotateHistory(project, docPath, v1)!;
    const h2 = computeAnnotateHistory(project, docPath, v2)!;
    expect(h1.versionInfo.version).toBe(1);
    expect(h2.versionInfo.version).toBe(2);

    // Before any feedback ref is applied, snapshots carry round: null
    const beforeRounds = loadAnnotateRoundSnapshots(project, h2);
    expect(beforeRounds).toEqual([
      { version: 1, plan: v1, round: null },
      { version: 2, plan: v2, round: null },
    ]);

    // Register feedback ref on v2
    const ref1 = registerAnnotateFeedbackRef({
      project,
      slug: h2.slug,
      baseVersion: h2.versionInfo.version,
      basePlan: h2.diffCurrent,
    });
    expect(ref1).toMatch(/^fb-2-[0-9a-f]{8}$/);

    // Metadata file exists with 0600 permissions (POSIX) and exact sha256 baseHash
    const metaPath = join(dataDir, "history", project, h2.slug, FEEDBACK_ROUNDS_FILENAME);
    expect(existsSync(metaPath)).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(metaPath).mode & 0o777).toBe(0o600);
    }
    const storedBeforeApply = readAnnotateFeedbackRounds(project, h2.slug);
    expect(storedBeforeApply.nextRound).toBe(1);
    expect(storedBeforeApply.refs[ref1!]?.baseVersion).toBe(2);
    expect(storedBeforeApply.refs[ref1!]?.baseHash).toBe(
      createHash("sha256").update(v2, "utf-8").digest("hex"),
    );

    // Applying ref1 without editing the file (same version/bytes) does NOT consume ref1 or bump nextRound
    const notNewer = applyAnnotateFeedbackRef({
      project,
      slug: h2.slug,
      feedbackRef: ref1!,
      targetVersion: 2,
      targetPlan: v2,
    });
    expect(notNewer).toEqual({ applied: false, round: null, reason: "version_not_newer" });
    expect(readAnnotateFeedbackRounds(project, h2.slug).nextRound).toBe(1);

    // Save v3 and apply ref1 -> assigns round 1
    const h3 = computeAnnotateHistory(project, docPath, v3)!;
    expect(h3.versionInfo.version).toBe(3);
    const applied1 = applyAnnotateFeedbackRef({
      project,
      slug: h3.slug,
      feedbackRef: ref1!,
      targetVersion: h3.versionInfo.version,
      targetPlan: h3.diffCurrent,
    });
    expect(applied1).toEqual({ applied: true, round: 1 });

    // Repeating ref1 on v3 is strictly idempotent (no duplicate, nextRound stays 2)
    const repeatSame = applyAnnotateFeedbackRef({
      project,
      slug: h3.slug,
      feedbackRef: ref1!,
      targetVersion: h3.versionInfo.version,
      targetPlan: h3.diffCurrent,
    });
    expect(repeatSame).toEqual({ applied: false, round: 1, reason: "already_applied" });
    expect(readAnnotateFeedbackRounds(project, h3.slug).nextRound).toBe(2);

    // Save ordinary v4 -> retrying ref1 must NOT mark v4
    const h4 = computeAnnotateHistory(project, docPath, v4)!;
    const repeatLater = applyAnnotateFeedbackRef({
      project,
      slug: h4.slug,
      feedbackRef: ref1!,
      targetVersion: h4.versionInfo.version,
      targetPlan: h4.diffCurrent,
    });
    expect(repeatLater).toEqual({ applied: false, round: null, reason: "already_applied" });

    // Register ref2 on v4, save v5, apply ref2 -> assigns round 2
    const ref2 = registerAnnotateFeedbackRef({
      project,
      slug: h4.slug,
      baseVersion: h4.versionInfo.version,
      basePlan: h4.diffCurrent,
    });
    expect(ref2).toMatch(/^fb-4-[0-9a-f]{8}$/);
    const h5 = computeAnnotateHistory(project, docPath, v5)!;
    const applied2 = applyAnnotateFeedbackRef({
      project,
      slug: h5.slug,
      feedbackRef: ref2!,
      targetVersion: h5.versionInfo.version,
      targetPlan: h5.diffCurrent,
    });
    expect(applied2).toEqual({ applied: true, round: 2 });

    const snapshots = loadAnnotateRoundSnapshots(project, h5);
    expect(snapshots).toEqual([
      { version: 1, plan: v1, round: null },
      { version: 2, plan: v2, round: null },
      { version: 3, plan: v3, round: 1 },
      { version: 4, plan: v4, round: null },
      { version: 5, plan: v5, round: 2 },
    ]);
  });

  test("rejects foreign slug ref, unknown ref, and revert-to-baseHash content without mutating rounds", () => {
    const docA = join(root, "a.md");
    const docB = join(root, "b.md");
    const hA1 = computeAnnotateHistory(project, docA, "# A v1\n")!;
    const hB1 = computeAnnotateHistory(project, docB, "# B v1\n")!;
    const hB2 = computeAnnotateHistory(project, docB, "# B v2\n")!;

    const refOnA = registerAnnotateFeedbackRef({
      project,
      slug: hA1.slug,
      baseVersion: hA1.versionInfo.version,
      basePlan: hA1.diffCurrent,
    })!;

    // Foreign ref (from docA) applied to docB is rejected
    expect(
      applyAnnotateFeedbackRef({
        project,
        slug: hB2.slug,
        feedbackRef: refOnA,
        targetVersion: hB2.versionInfo.version,
        targetPlan: hB2.diffCurrent,
      }),
    ).toEqual({ applied: false, round: null, reason: "unknown_ref" });

    // Unknown ref is rejected
    expect(
      applyAnnotateFeedbackRef({
        project,
        slug: hB2.slug,
        feedbackRef: "fb-1-deadbeef",
        targetVersion: hB2.versionInfo.version,
        targetPlan: hB2.diffCurrent,
      }),
    ).toEqual({ applied: false, round: null, reason: "unknown_ref" });

    // Revert back to identical bytes of baseVersion (v1 -> v2 -> v3 === v1) is rejected as unchanged_content
    const hA2 = computeAnnotateHistory(project, docA, "# A v2\n")!;
    const hA3 = computeAnnotateHistory(project, docA, "# A v1\n")!;
    expect(hA2.versionInfo.version).toBe(2);
    expect(hA3.versionInfo.version).toBe(3);
    expect(
      applyAnnotateFeedbackRef({
        project,
        slug: hA3.slug,
        feedbackRef: refOnA,
        targetVersion: hA3.versionInfo.version,
        targetPlan: hA3.diffCurrent,
      }),
    ).toEqual({ applied: false, round: null, reason: "unchanged_content" });

    expect(readAnnotateFeedbackRounds(project, hA3.slug).versionRounds).toEqual({});
    expect(readAnnotateFeedbackRounds(project, hB2.slug).versionRounds).toEqual({});
  });

  test("degrades safely on corrupt feedback-rounds.json and caps snapshots to last 12 versions", () => {
    const docPath = join(root, "many.md");
    let latest = computeAnnotateHistory(project, docPath, "# Doc v1\n")!;
    for (let v = 2; v <= 15; v += 1) {
      latest = computeAnnotateHistory(project, docPath, `# Doc v${v}\n`)!;
    }
    const metaPath = join(dataDir, "history", project, latest.slug, FEEDBACK_ROUNDS_FILENAME);
    writeFileSync(metaPath, "{corrupt json", "utf-8");

    expect(readAnnotateFeedbackRounds(project, latest.slug)).toEqual({
      version: 1,
      nextRound: 1,
      versionRounds: {},
      refs: {},
    });

    const snapshots = loadAnnotateRoundSnapshots(project, latest);
    expect(snapshots).toHaveLength(12);
    expect(snapshots?.[0].version).toBe(4);
    expect(snapshots?.[11].version).toBe(15);
    expect(snapshots?.every((s) => s.round === null)).toBe(true);
  });

  test("degrades safely without throwing when history directory is read-only", () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const docPath = join(root, "ro.md");
    const h1 = computeAnnotateHistory(project, docPath, "# RO v1\n")!;
    const slugDir = join(dataDir, "history", project, h1.slug);
    mkdirSync(slugDir, { recursive: true });
    chmodSync(slugDir, 0o500);
    try {
      const ref = registerAnnotateFeedbackRef({
        project,
        slug: h1.slug,
        baseVersion: h1.versionInfo.version,
        basePlan: h1.diffCurrent,
      });
      expect(ref).toBeNull();
    } finally {
      chmodSync(slugDir, 0o700);
    }
  });
});
