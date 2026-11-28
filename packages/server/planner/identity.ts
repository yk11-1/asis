import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { parse, resolve } from "node:path";
import {
  INBOX_PROJECT_ROOT_GIT_TIMEOUT_MS,
  inboxProjectRootGitEnv,
  resolveInboxProjectRoot,
  type InboxGitRunner,
} from "../inbox-project-root.ts";
import type { PlanRecord, PlanIdentitySource, UpsertPlanRoundInput } from "./types.ts";

export function computeSha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function plannerGitEnv(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, string> {
  const env = inboxProjectRootGitEnv(environment);
  delete env.GIT_CEILING_DIRECTORIES;
  delete env.GIT_OBJECT_DIRECTORY;
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  delete env.GIT_NAMESPACE;
  return env;
}

export function createPlannerGitRunner(): InboxGitRunner {
  return async (args, cwd) => {
    let proc: ReturnType<typeof Bun.spawn>;
    try {
      proc = Bun.spawn(["git", ...args], {
        cwd,
        env: plannerGitEnv(),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
        windowsHide: true,
      });
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? { exitCode: 127, stdout: "" } : null;
    }

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      proc.kill("SIGKILL");
    }, INBOX_PROJECT_ROOT_GIT_TIMEOUT_MS);
    try {
      const [stdout, exitCode] = await Promise.all([
        new Response(proc.stdout as ReadableStream).text(),
        proc.exited,
      ]);
      return timedOut || exitCode > 128 ? null : { exitCode, stdout };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
}

export async function resolveProjectIdentity(cwd: string) {
  if (!cwd?.trim() || cwd.includes("\0")) throw new Error("Invalid project cwd");
  const real = realpathSync(resolve(cwd));
  if (!statSync(real).isDirectory()) throw new Error("Project cwd must be a directory");
  if (real === parse(real).root) throw new Error("A filesystem root is not a project cwd");
  const resolved = await resolveInboxProjectRoot(real, { git: createPlannerGitRunner() });
  if (!resolved.settled) throw new Error("Could not resolve canonical git project root (git did not settle)");
  return {
    canonicalRoot: resolved.root,
    allowedRoot: resolved.worktree ?? resolved.root,
    worktreePath: resolved.worktree ?? resolved.folder,
    folder: resolved.folder,
    projectName: resolved.name,
    projectId: `prj_${computeSha256(resolved.root).slice(0, 16)}`,
  };
}

const FRONTMATTER_BYTE_LIMIT = 64 * 1024;

function frontmatterEnd(lines: string[]): number {
  if (!/^\uFEFF?---[ \t]*$/.test(lines[0])) return -1;
  return lines.findIndex((line, index) => index > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line));
}

function frontmatterLines(markdown: string): string[] {
  // Slicing code units first bounds the UTF-8 conversion even for large documents.
  const bytes = Buffer.from(markdown.slice(0, FRONTMATTER_BYTE_LIMIT));
  let prefix = bytes.subarray(0, FRONTMATTER_BYTE_LIMIT).toString("utf8");
  if (markdown.length > FRONTMATTER_BYTE_LIMIT || bytes.length > FRONTMATTER_BYTE_LIMIT) {
    prefix = prefix.slice(0, prefix.lastIndexOf("\n") + 1);
  }
  const lines = prefix.split(/\r?\n/);
  const closeIndex = frontmatterEnd(lines);
  return closeIndex < 0 ? [] : lines.slice(1, closeIndex);
}

export function extractFrontmatterPlanId(markdown: string): string | null {
  let fence: string | undefined;
  for (const line of frontmatterLines(markdown)) {
    const marker = /^[ \t]*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && line.trim() === marker) fence = undefined;
      continue;
    }
    if (fence) continue;
    const value = /^asis_plan_id:[ \t]*(.*)$/.exec(line)?.[1];
    if (value === undefined) continue;
    if (value.startsWith("'") || value.startsWith('"')) {
      const quoted = /^(?:"([^"]*)"|'([^']*)')(?:[ \t]+#.*|[ \t]*)$/.exec(value);
      return quoted ? (quoted[1] ?? quoted[2]).trim() || null : null;
    }
    return value.replace(/(?:^|[ \t]+)#.*$/, "").trim() || null;
  }
  return null;
}

export interface SessionThread {
  threadId: string;
  provider?: string;
}

export const PROVIDER_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;

export function isValidProviderName(value: string): boolean {
  return PROVIDER_NAME_RE.test(value);
}

export function normalizeThreadId(value: string | undefined): string | null {
  if (typeof value !== "string" || /[\x00-\x1f\x7f]/.test(value)) return null;
  const id = value.trim();
  return id.length > 0 && id.length <= 256 ? id : null;
}

export function extractAntigravityMetadataConversationId(raw: string | undefined): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const metadata = parsed as { conversationId?: unknown; tool?: { conversationId?: unknown } };
  for (const value of [metadata.tool?.conversationId, metadata.conversationId]) {
    const conversationId = normalizeThreadId(typeof value === "string" ? value : undefined);
    if (conversationId) return conversationId;
  }
  return null;
}

export function resolveVisualProvider(
  env: Readonly<Record<string, string | undefined>> = process.env,
  fallbackOrigin?: string,
): string | undefined {
  const override = env.ASIS_ORIGIN?.trim() || env.PLANNOTATOR_ORIGIN?.trim();
  if (override) return override.toLowerCase();
  if (normalizeThreadId(env.CODEX_THREAD_ID)) return "codex";
  if (
    normalizeThreadId(env.ANTIGRAVITY_CONVERSATION_ID) ||
    extractAntigravityMetadataConversationId(env.ANTIGRAVITY_SOURCE_METADATA)
  ) {
    return "antigravity";
  }
  const fallback = fallbackOrigin?.trim().toLowerCase();
  return fallback || undefined;
}

export function resolveSessionThread(
  input: Pick<UpsertPlanRoundInput, "threadId" | "threadProvider" | "provider">,
  env: Readonly<Record<string, string | undefined>> = process.env,
): SessionThread | null {
  if (input.threadId !== undefined) {
    const threadId = normalizeThreadId(input.threadId);
    const bindingProvider = input.threadProvider?.trim().toLowerCase() || input.provider?.trim().toLowerCase() || undefined;
    return threadId ? { threadId, provider: bindingProvider } : null;
  }

  const candidates = [
    ["T3CODE_THREAD_ID", "t3"],
    ["CODEX_THREAD_ID", "codex"],
    ["ANTIGRAVITY_CONVERSATION_ID", "antigravity"],
  ] as const;
  for (const [variable, provider] of candidates) {
    const threadId = normalizeThreadId(env[variable]);
    if (threadId) return { threadId, provider };
  }

  const antigravityConversationId = extractAntigravityMetadataConversationId(env.ANTIGRAVITY_SOURCE_METADATA);
  if (antigravityConversationId) {
    return { threadId: antigravityConversationId, provider: "antigravity" };
  }
  return null;
}

export function formatThreadBinding(threadId: string, provider?: string): string {
  if (!provider) return threadId;
  return threadId.startsWith(`${provider}:`) ? threadId : `${provider}:${threadId}`;
}

export function threadBindingCandidates(threadId: string, provider?: string): string[] {
  return provider ? [formatThreadBinding(threadId, provider), threadId] : [threadId];
}

export function effectiveLatestThreadBinding(plan: Pick<PlanRecord, "latestThreadBinding" | "threadBindings">): string | null {
  return plan.latestThreadBinding === undefined ? plan.threadBindings.at(-1) ?? null : plan.latestThreadBinding;
}

export function isValidCanonicalPlanId(value: string): boolean {
  return typeof value === "string" && /^pln_[0-9a-f]{24}$/.test(value);
}

function derivePlanId(projectId: string, source: string, key: string): string {
  return `pln_${computeSha256(`${projectId}\0${source}\0${key}`).slice(0, 24)}`;
}

export function normalizePlanId(projectId: string, value: string): { kind: "canonical" | "slug"; id: string } {
  const normalized = value.trim().toLowerCase();
  if (isValidCanonicalPlanId(normalized)) return { kind: "canonical", id: normalized };
  if (normalized.startsWith("pln_") ||
    !/^[a-z0-9](?:[a-z0-9._-]{0,78}[a-z0-9])?$/.test(normalized) || normalized.includes("..")) {
    throw new Error("Invalid plan id");
  }
  return { kind: "slug", id: derivePlanId(projectId, "explicit", normalized) };
}

export interface ResolvePlanIdentityInput {
  projectId: string;
  markdown: string;
  explicitPlanId?: string;
  relativePath: string | null;
  resolvedExternalPath?: string;
  thread?: SessionThread | null;
  findThreadPlanId?: (bindings: string[]) => string | undefined;
  contentSha256: string;
}

export function resolvePlanIdentity(input: ResolvePlanIdentityInput): { id: string; identitySource: PlanIdentitySource } {
  const { projectId, relativePath, thread } = input;
  if (input.explicitPlanId?.trim()) {
    return { id: normalizePlanId(projectId, input.explicitPlanId).id, identitySource: "explicit" };
  }

  const frontmatterId = extractFrontmatterPlanId(input.markdown);
  if (frontmatterId !== null) {
    return { id: normalizePlanId(projectId, frontmatterId).id, identitySource: "frontmatter" };
  }

  if (relativePath !== null && /^(?:\.asis|\.harness)\/plans\/(.+)\.md$/i.test(relativePath)) {
    return { id: derivePlanId(projectId, "dedicated", relativePath), identitySource: "dedicated-path" };
  }

  if (thread) {
    const { threadId, provider = "" } = thread;
    const existingId = input.findThreadPlanId?.(threadBindingCandidates(threadId, provider));
    const id = existingId ?? derivePlanId(projectId, "thread", `${provider.length}:${provider}\0${threadId}`);
    return { id, identitySource: "thread-binding" };
  }

  let id: string;
  if (relativePath !== null) id = derivePlanId(projectId, "path", relativePath);
  else if (input.resolvedExternalPath) id = derivePlanId(projectId, "extpath", input.resolvedExternalPath);
  else id = derivePlanId(projectId, "inline", input.contentSha256);
  return { id, identitySource: "path-fallback" };
}

export function extractPlanTitle(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  let fence: string | undefined;
  for (let index = frontmatterEnd(lines) + 1; index < lines.length; index++) {
    const line = lines[index];
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (marker && (!marker[1].startsWith("`") || !marker[2].includes("`"))) {
      fence = marker[1];
      continue;
    }
    const heading = /^ {0,3}#{1,6}[ \t]+(.+)$/.exec(line)?.[1];
    const title = heading?.replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trim();
    if (title) return title;
  }
  return "Untitled plan";
}
