import { expect, test } from "bun:test";
import type { PlanRecord } from "@plannotator/server/planner";
import { matchPlanSubcommand, runPlanCommand } from "./plan-command";

const planId = "pln_0123456789abcdef01234567";

function fixture(env: Record<string, string> = {}) {
  const calls: string[][] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  async function run(args: string[]) {
    return runPlanCommand(matchPlanSubcommand(args)!, {
      cwd: process.cwd(), env,
      createClient: () => ({
        async bindPlanThread(id, binding) {
          calls.push([id, binding]);
          return { plan: { id, latestThreadBinding: binding } as PlanRecord };
        },
      }),
      stdout: (line) => { stdout.push(line); },
      stderr: (line) => { stderr.push(line); },
    });
  }
  return { calls, stdout, stderr, run };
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
