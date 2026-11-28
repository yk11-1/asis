import {
  formatThreadBinding,
  isValidCanonicalPlanId,
  isValidProviderName,
  normalizePlanId,
  normalizeThreadId,
  resolveProjectIdentity,
  resolveSessionThread,
  type PlanRecord,
} from "@plannotator/server/planner";
import { PLAN_COMMAND_USAGE } from "./cli";

export { PLAN_COMMAND_USAGE };

export interface PlanCommandClient {
  bindPlanThread(planId: string, bindThread: string): Promise<{ plan: PlanRecord }>;
}

export interface PlanCommandDeps {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  createClient: () => PlanCommandClient;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}

/**
 * Matches `asis plan ...` as well as `asis --json plan ...` (where `--json` precedes `plan`).
 * Returns the arguments to pass to `runPlanCommand`, or `null` if not a `plan` invocation.
 */
export function matchPlanSubcommand(rawArgs: readonly string[]): string[] | null {
  let index = 0;
  let leadingJson = false;
  while (rawArgs[index] === "--json") {
    leadingJson = true;
    index++;
  }
  if (rawArgs[index] !== "plan") return null;
  const rest = rawArgs.slice(index + 1);
  if (leadingJson && rest[0] === "bind" && !rest.includes("--json")) return [...rest, "--json"];
  return rest;
}

type ParsedBindArgs =
  | { ok: true; help: true }
  | { ok: true; help: false; planId: string; thread?: string; provider?: string; json: boolean }
  | { ok: false; error: string };

export function parsePlanBindArgs(args: readonly string[]): ParsedBindArgs {
  if (args.includes("--help") || args.includes("-h")) return { ok: true, help: true };

  let thread: string | undefined;
  let provider: string | undefined;
  let json = false;
  const positional: string[] = [];

  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--thread" || arg.startsWith("--thread=")) {
      if (thread !== undefined) return { ok: false, error: "--thread may only be specified once" };
      const value = arg === "--thread" ? args[++index] : arg.slice("--thread=".length);
      if (value === undefined || !value.trim() || (arg === "--thread" && value.startsWith("--"))) {
        return { ok: false, error: "Missing value for --thread" };
      }
      thread = value;
      continue;
    }
    if (arg === "--provider" || arg.startsWith("--provider=")) {
      if (provider !== undefined) return { ok: false, error: "--provider may only be specified once" };
      const value = arg === "--provider" ? args[++index] : arg.slice("--provider=".length);
      if (value === undefined || !value.trim() || (arg === "--provider" && value.startsWith("--"))) {
        return { ok: false, error: "Missing value for --provider" };
      }
      if (!isValidProviderName(value)) {
        return { ok: false, error: `Invalid --provider: ${value}` };
      }
      provider = value;
      continue;
    }
    if (arg.startsWith("-")) {
      return { ok: false, error: `Unknown option: ${arg}` };
    }
    positional.push(arg);
  }

  if (positional.length === 0) return { ok: false, error: "Missing <planId>" };
  if (positional.length > 1) return { ok: false, error: `Unexpected argument: ${positional[1]}` };
  return { ok: true, help: false, planId: positional[0]!, thread, provider, json };
}

export async function runPlanCommand(argv: readonly string[], deps: PlanCommandDeps): Promise<number> {
  const out = deps.stdout ?? ((text: string) => void process.stdout.write(`${text}\n`));
  const err = deps.stderr ?? ((text: string) => void process.stderr.write(`${text}\n`));

  const subcommand = argv[0];
  if (subcommand === undefined || subcommand === "--help" || subcommand === "-h") {
    out(PLAN_COMMAND_USAGE);
    return 0;
  }
  if (subcommand !== "bind") {
    err(`Unknown plan command: ${subcommand}\n\n${PLAN_COMMAND_USAGE}`);
    return 2;
  }

  const parsed = parsePlanBindArgs(argv.slice(1));
  if (!parsed.ok) {
    err(`${parsed.error}\n\n${PLAN_COMMAND_USAGE}`);
    return 2;
  }
  if (parsed.help) {
    out(PLAN_COMMAND_USAGE);
    return 0;
  }

  const rawPlanId = parsed.planId.trim();
  const lowerPlanId = rawPlanId.toLowerCase();
  let canonicalPlanId: string;
  if (isValidCanonicalPlanId(lowerPlanId)) {
    canonicalPlanId = lowerPlanId;
  } else {
    try {
      normalizePlanId("prj_0000000000000000", rawPlanId);
    } catch (error) {
      err(error instanceof Error ? error.message : String(error));
      return 2;
    }
    try {
      const project = await resolveProjectIdentity(deps.cwd);
      canonicalPlanId = normalizePlanId(project.projectId, rawPlanId).id;
    } catch (error) {
      err(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }

  let bindThread: string;
  if (parsed.thread !== undefined) {
    const threadId = normalizeThreadId(parsed.thread);
    if (!threadId) {
      err("Invalid thread id");
      return 2;
    }
    bindThread = formatThreadBinding(threadId, parsed.provider);
  } else {
    const sessionThread = resolveSessionThread({}, deps.env);
    if (sessionThread) {
      bindThread = formatThreadBinding(sessionThread.threadId, parsed.provider ?? sessionThread.provider);
    } else {
      const tag = normalizeThreadId(deps.env.PLANNOTATOR_SESSION_TAG);
      if (!tag) {
        err("No active session thread found in environment; pass --thread <id>.");
        return 1;
      }
      bindThread = formatThreadBinding(tag, parsed.provider);
    }
  }

  try {
    const { plan } = await deps.createClient().bindPlanThread(canonicalPlanId, bindThread);
    if (parsed.json) {
      out(JSON.stringify({ plan }));
    } else {
      out(`Bound ${bindThread} to ${plan.id} (latestThreadBinding: ${plan.latestThreadBinding ?? bindThread})`);
    }
    return 0;
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
