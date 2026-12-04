import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import {
  isValidCanonicalPlanId,
  normalizePlanId,
  PlannerRequestError,
  resolveProjectIdentity,
  type ConceptNoteRecord,
  type PlanRecord,
  type RepositoryConceptNotes,
} from "@plannotator/server/planner";
import { NOTES_COMMAND_USAGE } from "./cli";

export { NOTES_COMMAND_USAGE };

export interface NotesCommandClient {
  listPlans(filter?: { projectId?: string }): Promise<{ plans: PlanRecord[] }>;
  getConceptNotes(planId: string): Promise<RepositoryConceptNotes>;
  saveConceptNotes(
    planId: string,
    notes: ConceptNoteRecord[],
    expectedRevision?: number,
  ): Promise<RepositoryConceptNotes>;
}

export interface NotesCommandDeps {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  createClient: () => NotesCommandClient;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
}

/**
 * Matches `asis notes ...` as well as `asis --json notes ...` (where `--json` precedes `notes`).
 * Returns the arguments to pass to `runNotesCommand`, or `null` if not a `notes` invocation.
 */
export function matchNotesSubcommand(rawArgs: readonly string[]): string[] | null {
  let index = 0;
  let leadingJson = false;
  while (rawArgs[index] === "--json") {
    leadingJson = true;
    index++;
  }
  if (rawArgs[index] !== "notes") return null;
  const rest = rawArgs.slice(index + 1);
  if (leadingJson && (rest[0] === "list" || rest[0] === "add") && !rest.includes("--json")) {
    return [...rest, "--json"];
  }
  return rest;
}

type ParsedListArgs =
  | { ok: true; help: true }
  | { ok: true; help: false; planId?: string; cwd?: string; json: boolean }
  | { ok: false; error: string };

type ParsedAddArgs =
  | { ok: true; help: true }
  | {
      ok: true;
      help: false;
      title: string;
      body: string;
      planId?: string;
      cwd?: string;
      append: boolean;
      json: boolean;
    }
  | { ok: false; error: string };

class UsageError extends Error {}

function readOptionValue(
  args: readonly string[],
  index: number,
  name: string,
  options?: { allowDashValue?: boolean },
): { ok: true; value: string; nextIndex: number } | { ok: false; error: string } {
  const arg = args[index]!;
  if (arg === name) {
    const value = args[index + 1];
    if (value === undefined || !value.trim() || (!options?.allowDashValue && value.startsWith("--"))) {
      return { ok: false, error: `Missing value for ${name}` };
    }
    return { ok: true, value, nextIndex: index + 1 };
  }
  const value = arg.slice(name.length + 1);
  if (!value.trim()) return { ok: false, error: `Missing value for ${name}` };
  return { ok: true, value, nextIndex: index };
}

export function parseNotesListArgs(args: readonly string[]): ParsedListArgs {
  if (args.includes("--help") || args.includes("-h")) return { ok: true, help: true };

  let planId: string | undefined;
  let cwd: string | undefined;
  let json = false;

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
      planId = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--cwd" || arg.startsWith("--cwd=")) {
      if (cwd !== undefined) return { ok: false, error: "--cwd may only be specified once" };
      const parsed = readOptionValue(args, index, "--cwd");
      if (!parsed.ok) return parsed;
      cwd = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg.startsWith("-")) {
      return { ok: false, error: `Unknown option: ${arg}` };
    }
    return { ok: false, error: `Unexpected argument: ${arg}` };
  }

  return { ok: true, help: false, planId, cwd, json };
}

export function parseNotesAddArgs(args: readonly string[]): ParsedAddArgs {
  if (args.includes("--help") || args.includes("-h")) return { ok: true, help: true };

  let title: string | undefined;
  let body: string | undefined;
  let planId: string | undefined;
  let cwd: string | undefined;
  let append = false;
  let json = false;

  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--append") {
      append = true;
      continue;
    }
    if (arg === "--title" || arg.startsWith("--title=")) {
      if (title !== undefined) return { ok: false, error: "--title may only be specified once" };
      const parsed = readOptionValue(args, index, "--title", { allowDashValue: true });
      if (!parsed.ok) return parsed;
      title = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--body" || arg.startsWith("--body=")) {
      if (body !== undefined) return { ok: false, error: "--body may only be specified once" };
      const parsed = readOptionValue(args, index, "--body", { allowDashValue: true });
      if (!parsed.ok) return parsed;
      body = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--plan" || arg.startsWith("--plan=")) {
      if (planId !== undefined) return { ok: false, error: "--plan may only be specified once" };
      const parsed = readOptionValue(args, index, "--plan");
      if (!parsed.ok) return parsed;
      planId = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--cwd" || arg.startsWith("--cwd=")) {
      if (cwd !== undefined) return { ok: false, error: "--cwd may only be specified once" };
      const parsed = readOptionValue(args, index, "--cwd");
      if (!parsed.ok) return parsed;
      cwd = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg.startsWith("-")) {
      return { ok: false, error: `Unknown option: ${arg}` };
    }
    return { ok: false, error: `Unexpected argument: ${arg}` };
  }

  if (title === undefined || !title.trim()) return { ok: false, error: "Missing --title <titulo>" };
  if (body === undefined || !body.trim()) return { ok: false, error: "Missing --body <texto>" };

  return { ok: true, help: false, title, body, planId, cwd, append, json };
}

function normalizeTitle(title: string): string {
  return title.trim().toLocaleLowerCase("es").normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

function safeRealpath(dir: string): string {
  const resolved = resolve(dir);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isSameOrSubpath(root: string, target: string): boolean {
  if (!root) return false;
  const normalizedRoot = safeRealpath(root);
  return target === normalizedRoot || target.startsWith(normalizedRoot + sep);
}

function sortPlansNewestFirst(plans: readonly PlanRecord[]): PlanRecord[] {
  return [...plans].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt));
}

async function resolveTargetPlanId(
  client: NotesCommandClient,
  planIdOption: string | undefined,
  cwdOption: string | undefined,
  defaultCwd: string,
): Promise<string> {
  const targetCwd = resolve(cwdOption ?? defaultCwd);

  if (planIdOption !== undefined) {
    const rawPlanId = planIdOption.trim();
    const lowerPlanId = rawPlanId.toLowerCase();
    if (isValidCanonicalPlanId(lowerPlanId)) return lowerPlanId;
    try {
      normalizePlanId("prj_0000000000000000", rawPlanId);
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    const project = await resolveProjectIdentity(targetCwd);
    return normalizePlanId(project.projectId, rawPlanId).id;
  }

  const targetReal = safeRealpath(targetCwd);
  let resolvedProjectId: string | undefined;
  try {
    resolvedProjectId = (await resolveProjectIdentity(targetReal)).projectId;
  } catch {
    // Directory may not exist locally when querying by canonical path string.
  }

  const { plans } = await client.listPlans();
  const ordered = sortPlansNewestFirst(plans);

  const exactAllowed = ordered.find((p) => safeRealpath(p.allowedRoot) === targetReal);
  if (exactAllowed) return exactAllowed.id;

  const exactCanonical = ordered.find((p) => safeRealpath(p.canonicalRoot) === targetReal);
  if (exactCanonical) return exactCanonical.id;

  const pickDeepestMatch = (pickRoot: (p: PlanRecord) => string): PlanRecord | undefined => {
    let best: { plan: PlanRecord; depth: number } | undefined;
    for (const plan of ordered) {
      const rootPath = pickRoot(plan);
      if (!isSameOrSubpath(rootPath, targetReal)) continue;
      const depth = safeRealpath(rootPath).length;
      if (!best || depth > best.depth) {
        best = { plan, depth };
      }
    }
    return best?.plan;
  };

  const subAllowed = pickDeepestMatch((p) => p.allowedRoot);
  if (subAllowed) return subAllowed.id;

  const subCanonical = pickDeepestMatch((p) => p.canonicalRoot);
  if (subCanonical) return subCanonical.id;

  if (resolvedProjectId) {
    const byProject = ordered.find((p) => p.projectId === resolvedProjectId);
    if (byProject) return byProject.id;
  }

  throw new Error(`No planner plan found for ${targetCwd}. Pass --plan <id> or open a plan in this repository first.`);
}

function buildUpdatedNotes(
  existingNotes: readonly ConceptNoteRecord[],
  title: string,
  body: string,
  append: boolean,
): ConceptNoteRecord[] {
  const now = new Date().toISOString();
  const trimmedTitle = title.trim();

  if (append) {
    const targetKey = normalizeTitle(trimmedTitle);
    const matchIndex = existingNotes.findIndex((note) => normalizeTitle(note.title) === targetKey);
    if (matchIndex !== -1) {
      const target = existingNotes[matchIndex]!;
      const lastRunText = target.runs.length > 0 ? target.runs[target.runs.length - 1]!.text : "";
      const hasContent = target.runs.some((run) => run.text.length > 0);
      const separator = hasContent && !lastRunText.endsWith("\n") && !body.startsWith("\n") ? "\n" : "";
      const nextNote: ConceptNoteRecord = {
        ...target,
        runs: [...target.runs, { text: `${separator}${body}`, by: "ai" }],
        updatedAt: now,
      };
      return existingNotes.map((note, idx) => (idx === matchIndex ? nextNote : note));
    }
  }

  return [
    ...existingNotes,
    {
      id: randomUUID(),
      title: trimmedTitle,
      runs: [{ text: body, by: "ai" }],
      updatedAt: now,
    },
  ];
}

function formatNotesList(planId: string, record: RepositoryConceptNotes): string {
  if (record.notes.length === 0) {
    return `No notes for ${planId} (project ${record.projectId}, revision ${record.revision}).`;
  }
  const lines: string[] = [
    `Notes for ${planId} (project ${record.projectId}, revision ${record.revision}):`,
  ];
  for (const note of record.notes) {
    const bodyText = note.runs.map((run) => run.text).join("");
    const authors = Array.from(new Set(note.runs.map((run) => run.by))).join(", ") || "empty";
    lines.push(`- ${note.title || "(untitled)"} [${authors}] (${note.id})`);
    if (bodyText.trim()) {
      for (const line of bodyText.split("\n")) {
        lines.push(`  ${line}`);
      }
    }
  }
  return lines.join("\n");
}

export async function runNotesCommand(argv: readonly string[], deps: NotesCommandDeps): Promise<number> {
  const out = deps.stdout ?? ((line: string) => console.log(line));
  const err = deps.stderr ?? ((line: string) => console.error(line));
  const subcommand = argv[0];

  if (subcommand === undefined || subcommand === "--help" || subcommand === "-h") {
    out(NOTES_COMMAND_USAGE);
    return 0;
  }

  if (subcommand === "list") {
    const parsed = parseNotesListArgs(argv.slice(1));
    if (!parsed.ok) {
      err(`${parsed.error}\n\n${NOTES_COMMAND_USAGE}`);
      return 2;
    }
    if (parsed.help) {
      out(NOTES_COMMAND_USAGE);
      return 0;
    }
    try {
      const client = deps.createClient();
      const planId = await resolveTargetPlanId(client, parsed.planId, parsed.cwd, deps.cwd);
      const record = await client.getConceptNotes(planId);
      if (parsed.json) out(JSON.stringify({ planId, ...record }));
      else out(formatNotesList(planId, record));
      return 0;
    } catch (error) {
      if (error instanceof UsageError) {
        err(`${error.message}\n\n${NOTES_COMMAND_USAGE}`);
        return 2;
      }
      err(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }

  if (subcommand === "add") {
    const parsed = parseNotesAddArgs(argv.slice(1));
    if (!parsed.ok) {
      err(`${parsed.error}\n\n${NOTES_COMMAND_USAGE}`);
      return 2;
    }
    if (parsed.help) {
      out(NOTES_COMMAND_USAGE);
      return 0;
    }
    try {
      const client = deps.createClient();
      const planId = await resolveTargetPlanId(client, parsed.planId, parsed.cwd, deps.cwd);
      const current = await client.getConceptNotes(planId);

      let saved: RepositoryConceptNotes;
      try {
        saved = await client.saveConceptNotes(
          planId,
          buildUpdatedNotes(current.notes, parsed.title, parsed.body, parsed.append),
          current.revision,
        );
      } catch (error) {
        if (error instanceof PlannerRequestError && error.status === 409) {
          const conflictBody = error.body as { current?: RepositoryConceptNotes } | null;
          const latest = conflictBody?.current && Array.isArray(conflictBody.current.notes)
            ? conflictBody.current
            : await client.getConceptNotes(planId);
          saved = await client.saveConceptNotes(
            planId,
            buildUpdatedNotes(latest.notes, parsed.title, parsed.body, parsed.append),
            latest.revision,
          );
        } else {
          throw error;
        }
      }

      if (parsed.json) out(JSON.stringify({ planId, ...saved }));
      else out(`Saved note "${parsed.title.trim()}" to ${planId} (revision ${saved.revision})`);
      return 0;
    } catch (error) {
      if (error instanceof UsageError) {
        err(`${error.message}\n\n${NOTES_COMMAND_USAGE}`);
        return 2;
      }
      err(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }

  err(`Unknown notes command: ${subcommand}\n\n${NOTES_COMMAND_USAGE}`);
  return 2;
}
