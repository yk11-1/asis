import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import type { PlanRecord, PlanRoundRecord, UpsertPlanRoundInput } from "@plannotator/server/planner";
import { matchPlanSubcommand, runPlanCommand } from "./plan-command";

const planId = "pln_0123456789abcdef01234567";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDir() {
  const dir = mkdtempSync(join(tmpdir(), "plan-command-test-"));
  dirs.push(dir);
  return dir;
}

function fixture(
  env: Record<string, string> = {},
  options: { cwd?: string; stdin?: string } = {},
) {
  const calls: string[][] = [];
  const publishCalls: UpsertPlanRoundInput[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const cwd = options.cwd ?? process.cwd();
  async function run(args: string[]) {
    return runPlanCommand(matchPlanSubcommand(args)!, {
      cwd,
      env,
      readStdin: async () => options.stdin ?? "",
      stdoutRaw: (text) => { stdout.push(text); },
      createClient: () => ({
        async getPlan() { return { plan: {} as PlanRecord, currentRound: { content: "# Latest\n" } as PlanRoundRecord }; },
        async getPlanRound(_id, version) { return { round: { version, content: "# Snapshot\n\n" } as PlanRoundRecord }; },
        async bindPlanThread(id, binding) {
          calls.push([id, binding]);
          return { plan: { id, latestThreadBinding: binding } as PlanRecord };
        },
        async publishPlan(input) {
          publishCalls.push(input);
          const id = input.explicitPlanId ?? planId;
          return {
            ok: true,
            planId: id,
            projectId: "prj_0123456789abcdef",
            projectName: "demo",
            version: 2,
            isNewVersion: true,
            appliedFeedbackRef: input.appliedFeedbackRef ?? null,
            feedbackRound: input.appliedFeedbackRef ? 1 : null,
            activeClients: 1,
            plan: { id, version: 2, status: "active", activeGateId: null } as PlanRecord,
            round: {
              version: 2,
              contentSha256: "a".repeat(64),
              createdAt: "2026-12-01T00:00:00.000Z",
              appliedFeedbackRef: input.appliedFeedbackRef ?? null,
              feedbackRound: input.appliedFeedbackRef ? 1 : null,
            },
            url: `http://asis.localhost:45283/?plan=${id}`,
          };
        },
      }),
      stdout: (line) => { stdout.push(line); },
      stderr: (line) => { stderr.push(line); },
    });
  }
  return { calls, publishCalls, stdout, stderr, run };
}

test("bind accepts JSON on either side of plan and preserves an existing provider prefix", async () => {
  for (const args of [["--json", "plan", "bind"], ["plan", "bind", "--json"]]) {
    const cli = fixture();
    expect(await cli.run([...args, planId, "--thread", "codex:t1", "--provider", "codex"])).toBe(0);
    expect(cli.calls).toEqual([[planId, "codex:t1"]]);
    expect(JSON.parse(cli.stdout[0]!)).toEqual({ plan: { id: planId, latestThreadBinding: "codex:t1" } });
    expect(cli.stderr).toEqual([]);
  }
});

test("bind picks the T3 transport even when the calling provider is Codex", async () => {
  const cli = fixture({ T3CODE_THREAD_ID: "mcp:launch:t1", CODEX_THREAD_ID: "codex-t1" });
  expect(await cli.run(["plan", "bind", planId])).toBe(0);
  expect(cli.calls).toEqual([[planId, "t3:mcp:launch:t1"]]);
});

test("bind refuses invalid providers before contacting Inbox", async () => {
  const cli = fixture();
  for (const provider of ["CODEx", "-bad", "foo:bar", "a".repeat(33)]) {
    expect(await cli.run(["plan", "bind", planId, "--thread=t1", `--provider=${provider}`])).toBe(2);
  }
  expect(cli.calls).toEqual([]);
});

test("publish sends non-blocking plan revision with appliedFeedbackRef, thread metadata, and JSON output", async () => {
  const dir = makeDir();
  const planFile = join(dir, ".harness", "plan.md");
  mkdirSync(join(dir, ".harness"), { recursive: true });
  writeFileSync(planFile, "# Revised Plan\n\nUpdated body.\n");

  for (const args of [
    ["--json", "plan", "publish", ".harness/plan.md", "--plan", planId, "--applied-feedback", "pfb_00112233445566778899"],
    ["plan", "publish", ".harness/plan.md", "--plan=" + planId, "--applied-feedback=pfb_00112233445566778899", "--json"],
  ]) {
    const cli = fixture({ T3CODE_THREAD_ID: "t3-thread-1", CODEX_THREAD_ID: "codex-1" }, { cwd: dir });
    expect(await cli.run(args)).toBe(0);
    expect(cli.stderr).toEqual([]);
    expect(cli.publishCalls).toHaveLength(1);
    expect(cli.publishCalls[0]).toMatchObject({
      cwd: dir,
      filePath: planFile,
      explicitPlanId: planId,
      appliedFeedbackRef: "pfb_00112233445566778899",
      threadId: "t3-thread-1",
      threadProvider: "t3",
      provider: "codex",
      markdown: "# Revised Plan\n\nUpdated body.\n",
    });
    expect(JSON.parse(cli.stdout[0]!)).toMatchObject({
      ok: true,
      planId,
      version: 2,
      appliedFeedbackRef: "pfb_00112233445566778899",
      feedbackRound: 1,
    });
  }
});

test("publish supports stdin (-), refuses secret files and invalid flags", async () => {
  const dir = makeDir();
  writeFileSync(join(dir, ".env"), "SECRET=1\n");

  const stdinCli = fixture({}, { cwd: dir, stdin: "# From stdin\n" });
  expect(await stdinCli.run(["plan", "publish", "-", "--plan", planId, "--title", "  My   Plan  "])).toBe(0);
  expect(stdinCli.publishCalls[0]).toMatchObject({
    markdown: "# From stdin\n",
    explicitPlanId: planId,
    title: "My Plan",
  });
  expect(stdinCli.publishCalls[0]?.filePath).toBeUndefined();
  expect(stdinCli.stdout[0]).toContain(`Published ${planId} v2`);

  const secretCli = fixture({}, { cwd: dir });
  expect(await secretCli.run(["plan", "publish", ".env", "--plan", planId])).toBe(1);
  expect(secretCli.publishCalls).toEqual([]);

  const badCli = fixture({}, { cwd: dir });
  expect(await badCli.run(["plan", "publish"])).toBe(2);
  expect(await badCli.run(["plan", "publish", "-", "--applied-feedback", "  "])).toBe(2);
  expect(badCli.publishCalls).toEqual([]);
});

test("snapshot preserves Markdown bytes and publish sends the base version", async () => {
  const cli = fixture({}, { stdin: "# Revised\n" });
  expect(await cli.run(["plan", "snapshot", planId, "--version", "1"])).toBe(0);
  expect(cli.stdout[0]).toBe("# Snapshot\n\n");
  expect(await cli.run(["--json", "plan", "snapshot", planId, "--version=1"])).toBe(0);
  expect(JSON.parse(cli.stdout[1]!)).toMatchObject({ round: { version: 1, content: "# Snapshot\n\n" } });
  expect(await cli.run(["plan", "publish", "-", "--plan", planId, "--base-version", "1", "--applied-feedback", "pfb_test"])).toBe(0);
  expect(cli.publishCalls[0]).toMatchObject({ markdown: "# Revised\n", baseVersion: 1 });
  expect(await cli.run(["plan", "snapshot", planId, "--version", "0"])).toBe(2);
});
