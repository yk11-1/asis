import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { childEnv, GIT_REPO_ENV } from "@plannotator/shared/child-env";
import {
  assertNotSecretFilePath,
  formatThreadBinding,
  isValidCanonicalPlanId,
  isValidProviderName,
  normalizePlanId,
  normalizeThreadId,
  resolveProjectIdentity,
  resolveSessionThread,
  resolveVisualProvider,
  type PlanRecord,
  type PlanRoundRecord,
  type PublishedPlanRound,
  type UpsertPlanRoundInput,
} from "@plannotator/server/planner";
import { PLAN_COMMAND_USAGE } from "./cli";

export { PLAN_COMMAND_USAGE };

export interface PlanCommandClient {
  bindPlanThread(planId: string, bindThread: string): Promise<{ plan: PlanRecord }>;
  publishPlan(input: UpsertPlanRoundInput): Promise<PublishedPlanRound>;
  getPlan(planId: string): Promise<{ plan: PlanRecord; currentRound: PlanRoundRecord }>;
  getPlanRound(planId: string, version: number): Promise<{ round: PlanRoundRecord }>;
}

export interface PlanCommandDeps {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  createClient: () => PlanCommandClient;
  readStdin?: () => Promise<string>;
  stdout?: (text: string) => void;
  stdoutRaw?: (text: string) => void;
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
  if (leadingJson && (rest[0] === "bind" || rest[0] === "publish" || rest[0] === "snapshot") && !rest.includes("--json")) {
    return [...rest, "--json"];
  }
  return rest;
}

type ParsedBindArgs =
  | { ok: true; help: true }
  | { ok: true; help: false; planId: string; thread?: string; provider?: string; json: boolean }
  | { ok: false; error: string };

type ParsedPublishArgs =
  | { ok: true; help: true }
  | {
      ok: true;
      help: false;
      file: string;
      planId?: string;
      appliedFeedbackRef?: string;
      baseVersion?: number;
      title?: string;
      thread?: string;
      provider?: string;
      json: boolean;
    }
  | { ok: false; error: string };

function readOptionValue(
  args: readonly string[],
  index: number,
  name: string,
): { ok: true; value: string; nextIndex: number } | { ok: false; error: string } {
  const arg = args[index]!;
  if (arg === name) {
    const value = args[index + 1];
    if (value === undefined || !value.trim() || value.startsWith("--")) {
      return { ok: false, error: `Missing value for ${name}` };
    }
    return { ok: true, value, nextIndex: index + 1 };
  }
  const value = arg.slice(name.length + 1);
  if (!value.trim()) return { ok: false, error: `Missing value for ${name}` };
  return { ok: true, value, nextIndex: index };
}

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
      const parsed = readOptionValue(args, index, "--thread");
      if (!parsed.ok) return parsed;
      thread = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--provider" || arg.startsWith("--provider=")) {
      if (provider !== undefined) return { ok: false, error: "--provider may only be specified once" };
      const parsed = readOptionValue(args, index, "--provider");
      if (!parsed.ok) return parsed;
      if (!isValidProviderName(parsed.value)) {
        return { ok: false, error: `Invalid --provider: ${parsed.value}` };
      }
      provider = parsed.value;
      index = parsed.nextIndex;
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

export function parsePlanPublishArgs(args: readonly string[]): ParsedPublishArgs {
  if (args.includes("--help") || args.includes("-h")) return { ok: true, help: true };

  let planId: string | undefined;
  let appliedFeedbackRef: string | undefined;
  let baseVersion: number | undefined;
  let title: string | undefined;
  let titleSeen = false;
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
    if (arg === "--plan" || arg.startsWith("--plan=")) {
      if (planId !== undefined) return { ok: false, error: "--plan may only be specified once" };
      const parsed = readOptionValue(args, index, "--plan");
      if (!parsed.ok) return parsed;
      planId = parsed.value.trim();
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--base-version" || arg.startsWith("--base-version=")) {
      if (baseVersion !== undefined) return { ok: false, error: "--base-version may only be specified once" };
      const parsed = readOptionValue(args, index, "--base-version");
      if (!parsed.ok) return parsed;
      if (!/^[1-9][0-9]*$/.test(parsed.value) || !Number.isSafeInteger(Number(parsed.value))) return { ok: false, error: "Invalid --base-version" };
      baseVersion = Number(parsed.value);
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--applied-feedback" || arg.startsWith("--applied-feedback=")) {
      if (appliedFeedbackRef !== undefined) return { ok: false, error: "--applied-feedback may only be specified once" };
      const parsed = readOptionValue(args, index, "--applied-feedback");
      if (!parsed.ok) return parsed;
      appliedFeedbackRef = parsed.value.trim();
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--title" || arg.startsWith("--title=")) {
      if (titleSeen) return { ok: false, error: "--title may only be specified once" };
      titleSeen = true;
      const parsed = readOptionValue(args, index, "--title");
      if (!parsed.ok) return parsed;
      title = parsed.value.replace(/\s+/g, " ").trim();
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--thread" || arg.startsWith("--thread=")) {
      if (thread !== undefined) return { ok: false, error: "--thread may only be specified once" };
      const parsed = readOptionValue(args, index, "--thread");
      if (!parsed.ok) return parsed;
      thread = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--provider" || arg.startsWith("--provider=")) {
      if (provider !== undefined) return { ok: false, error: "--provider may only be specified once" };
      const parsed = readOptionValue(args, index, "--provider");
      if (!parsed.ok) return parsed;
      if (!isValidProviderName(parsed.value)) {
        return { ok: false, error: `Invalid --provider: ${parsed.value}` };
      }
      provider = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg !== "-" && arg.startsWith("-")) {
      return { ok: false, error: `Unknown option: ${arg}` };
    }
    positional.push(arg);
  }

  if (positional.length === 0) return { ok: false, error: "Missing <file.md | ->" };
  if (positional.length > 1) return { ok: false, error: `Unexpected argument: ${positional[1]}` };
  return {
    ok: true,
    help: false,
    file: positional[0]!,
    planId,
    appliedFeedbackRef,
    baseVersion,
    title,
    thread,
    provider,
    json,
  };
}

function detectGitBranch(cwd: string): string | undefined {
  try {
    const env = childEnv();
    for (const name of GIT_REPO_ENV) delete env[name];
    const result = Bun.spawnSync(["git", "rev-parse", "--abbrev-ref", "HEAD"], {
      cwd, env, windowsHide: true, stdout: "pipe", stderr: "ignore",
    });
    const name = result.stdout.toString().trim();
    if (result.exitCode === 0 && name && name !== "HEAD") return name;
  } catch {
    // Git metadata is optional.
  }
  return undefined;
}

async function runPlanPublish(
  argv: readonly string[],
  deps: PlanCommandDeps,
  out: (text: string) => void,
  err: (text: string) => void,
): Promise<number> {
  const parsed = parsePlanPublishArgs(argv);
  if (!parsed.ok) {
    err(`${parsed.error}\n\n${PLAN_COMMAND_USAGE}`);
    return 2;
  }
  if (parsed.help) {
    out(PLAN_COMMAND_USAGE);
    return 0;
  }

  let explicitPlanId: string | undefined;
  if (parsed.planId !== undefined) {
    const lower = parsed.planId.toLowerCase();
    if (isValidCanonicalPlanId(lower)) {
      explicitPlanId = lower;
    } else {
      try {
        normalizePlanId("prj_0000000000000000", parsed.planId);
      } catch (error) {
        err(error instanceof Error ? error.message : String(error));
        return 2;
      }
      explicitPlanId = parsed.planId;
    }
  }

  let threadId: string | undefined;
  let threadProvider: string | undefined;
  if (parsed.thread !== undefined) {
    const normalized = normalizeThreadId(parsed.thread);
    if (!normalized) {
      err("Invalid thread id");
      return 2;
    }
    threadId = normalized;
    threadProvider = parsed.provider;
  } else {
    const sessionThread = resolveSessionThread({}, deps.env);
    threadId = sessionThread?.threadId ?? (normalizeThreadId(deps.env.PLANNOTATOR_SESSION_TAG) ?? undefined);
    threadProvider = sessionThread?.provider;
  }
  const provider = parsed.provider ?? resolveVisualProvider(deps.env) ?? threadProvider;

  let markdown: string;
  let filePath: string | undefined;
  if (parsed.file === "-") {
    try {
      markdown = await (deps.readStdin ? deps.readStdin() : Bun.stdin.text());
    } catch (error) {
      err(error instanceof Error ? error.message : String(error));
      return 1;
    }
  } else {
    const resolvedFile = resolve(deps.cwd, parsed.file);
    try {
      assertNotSecretFilePath(resolvedFile, deps.cwd);
      const stat = statSync(resolvedFile);
      if (!stat.isFile()) {
        err(`Expected a Markdown file, got non-file: ${parsed.file}`);
        return 1;
      }
      markdown = readFileSync(resolvedFile, "utf8");
      filePath = resolvedFile;
    } catch (error) {
      err(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }

  const branch = detectGitBranch(deps.cwd);

  try {
    const published = await deps.createClient().publishPlan({
      markdown,
      cwd: deps.cwd,
      ...(filePath !== undefined ? { filePath } : {}),
      ...(explicitPlanId !== undefined ? { explicitPlanId } : {}),
      ...(parsed.title !== undefined ? { title: parsed.title } : {}),
      ...(threadId !== undefined ? { threadId } : {}),
      ...(threadProvider !== undefined ? { threadProvider } : {}),
      ...(provider !== undefined ? { provider } : {}),
      ...(branch !== undefined ? { branch } : {}),
      ...(parsed.appliedFeedbackRef !== undefined ? { appliedFeedbackRef: parsed.appliedFeedbackRef } : {}),
      ...(parsed.baseVersion !== undefined ? { baseVersion: parsed.baseVersion } : {}),
    });
    if (parsed.json) {
      out(JSON.stringify(published));
    } else {
      const refDetail = published.appliedFeedbackRef
        ? ` (feedback: ${published.appliedFeedbackRef}, round: ${published.feedbackRound ?? "none"})`
        : "";
      out(`Published ${published.planId} v${published.version}${refDetail}: ${published.url}`);
    }
    return 0;
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

type ParsedSnapshotArgs =
  | { ok: true; help: true }
  | { ok: true; help: false; planId: string; version?: number; json: boolean }
  | { ok: false; error: string };

function parsePlanSnapshotArgs(args: readonly string[]): ParsedSnapshotArgs {
  if (args.includes("--help") || args.includes("-h")) return { ok: true, help: true };
  let version: number | undefined;
  let json = false;
  const positional: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--version" || arg.startsWith("--version=")) {
      if (version !== undefined) return { ok: false, error: "--version may only be specified once" };
      const parsed = readOptionValue(args, index, "--version");
      if (!parsed.ok) return parsed;
      const numeric = Number(parsed.value);
      if (!/^[1-9][0-9]*$/.test(parsed.value) || !Number.isSafeInteger(numeric)) {
        return { ok: false, error: `Invalid --version: ${parsed.value}` };
      }
      version = numeric;
      index = parsed.nextIndex;
      continue;
    }
    if (arg.startsWith("-")) return { ok: false, error: `Unknown option: ${arg}` };
    positional.push(arg);
  }
  if (positional.length === 0) return { ok: false, error: "Missing <planId>" };
  if (positional.length > 1) return { ok: false, error: `Unexpected argument: ${positional[1]}` };
  const planId = positional[0]!.trim().toLowerCase();
  if (!isValidCanonicalPlanId(planId)) return { ok: false, error: "Invalid plan id" };
  return { ok: true, help: false, planId, version, json };
}

export async function runPlanCommand(argv: readonly string[], deps: PlanCommandDeps): Promise<number> {
  const out = deps.stdout ?? ((text: string) => void process.stdout.write(`${text}\n`));
  const err = deps.stderr ?? ((text: string) => void process.stderr.write(`${text}\n`));

  const subcommand = argv[0];
  if (subcommand === undefined || subcommand === "--help" || subcommand === "-h") {
    out(PLAN_COMMAND_USAGE);
    return 0;
  }
  if (subcommand === "snapshot") {
    const parsed = parsePlanSnapshotArgs(argv.slice(1));
    if (!parsed.ok) {
      err(`${parsed.error}\n\n${PLAN_COMMAND_USAGE}`);
      return 2;
    }
    if (parsed.help) {
      out(PLAN_COMMAND_USAGE);
      return 0;
    }
    try {
      const client = deps.createClient();
      const round = parsed.version !== undefined
        ? (await client.getPlanRound(parsed.planId, parsed.version)).round
        : (await client.getPlan(parsed.planId)).currentRound;
      if (parsed.json) out(JSON.stringify({ round }));
      else (deps.stdoutRaw ?? ((text: string) => void process.stdout.write(text)))(round.content);
      return 0;
    } catch (error) {
      err(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }
  if (subcommand === "publish") {
    return runPlanPublish(argv.slice(1), deps, out, err);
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
