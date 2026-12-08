/**
 * Deterministic generator and provenance validator for Asis skills derived from
 * the single source of truth in `apps/skills/`.
 *
 * Keeps upstream `apps/skills/` untouched while materializing distinguishable
 * `asis` / `asis-*` skills (CLI commands resolving to `asis`, Claude
 * `Bash(asis:*)` injections, invocation policy, preserved file modes, and
 * `.asis-skill-provenance.json` manifests).
 */

import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

export type AsisSkillScope = "core" | "claude" | "extra";

export type AsisSkillName =
  | "asis"
  | "asis-annotate"
  | "asis-review"
  | "asis-last"
  | "asis-inbox"
  | "asis-setup-goal"
  | "asis-visual-explainer"
  | "asis-compound";

export type AsisSkillProfile = "claude" | "agents" | "extra";

export interface AsisSkillEntrySpec {
  scope: AsisSkillScope;
  upstreamName: string;
  asisName: AsisSkillName;
  sourceRelativeDir: string;
  defaultModelInvocable: boolean;
  claudeInjection: boolean;
}

export const ASIS_PROVENANCE_FILENAME = ".asis-skill-provenance.json";

export const ASIS_SKILL_ENTRIES: readonly AsisSkillEntrySpec[] = [
  // Core (5)
  {
    scope: "core",
    upstreamName: "plannotator",
    asisName: "asis",
    sourceRelativeDir: "apps/skills/core/asis",
    defaultModelInvocable: true,
    claudeInjection: false,
  },
  {
    scope: "core",
    upstreamName: "plannotator-annotate",
    asisName: "asis-annotate",
    sourceRelativeDir: "apps/skills/core/asis-annotate",
    defaultModelInvocable: false,
    claudeInjection: false,
  },
  {
    scope: "core",
    upstreamName: "plannotator-review",
    asisName: "asis-review",
    sourceRelativeDir: "apps/skills/core/asis-review",
    defaultModelInvocable: false,
    claudeInjection: false,
  },
  {
    scope: "core",
    upstreamName: "plannotator-last",
    asisName: "asis-last",
    sourceRelativeDir: "apps/skills/core/asis-last",
    defaultModelInvocable: false,
    claudeInjection: false,
  },
  {
    scope: "core",
    upstreamName: "plannotator-inbox",
    asisName: "asis-inbox",
    sourceRelativeDir: "apps/skills/core/asis-inbox",
    defaultModelInvocable: false,
    claudeInjection: false,
  },
  // Claude (4)
  {
    scope: "claude",
    upstreamName: "plannotator-annotate",
    asisName: "asis-annotate",
    sourceRelativeDir: "apps/skills/claude/asis-annotate",
    defaultModelInvocable: false,
    claudeInjection: true,
  },
  {
    scope: "claude",
    upstreamName: "plannotator-review",
    asisName: "asis-review",
    sourceRelativeDir: "apps/skills/claude/asis-review",
    defaultModelInvocable: false,
    claudeInjection: true,
  },
  {
    scope: "claude",
    upstreamName: "plannotator-last",
    asisName: "asis-last",
    sourceRelativeDir: "apps/skills/claude/asis-last",
    defaultModelInvocable: false,
    claudeInjection: true,
  },
  {
    scope: "claude",
    upstreamName: "plannotator-inbox",
    asisName: "asis-inbox",
    sourceRelativeDir: "apps/skills/claude/asis-inbox",
    defaultModelInvocable: false,
    claudeInjection: true,
  },
  // Extra (3)
  {
    scope: "extra",
    upstreamName: "plannotator-setup-goal",
    asisName: "asis-setup-goal",
    sourceRelativeDir: "apps/skills/extra/asis-setup-goal",
    defaultModelInvocable: false,
    claudeInjection: false,
  },
  {
    scope: "extra",
    upstreamName: "plannotator-visual-explainer",
    asisName: "asis-visual-explainer",
    sourceRelativeDir: "apps/skills/extra/asis-visual-explainer",
    defaultModelInvocable: true,
    claudeInjection: false,
  },
  {
    scope: "extra",
    upstreamName: "plannotator-compound",
    asisName: "asis-compound",
    sourceRelativeDir: "apps/skills/extra/asis-compound",
    defaultModelInvocable: false,
    claudeInjection: false,
  },
] as const;

export const ASIS_SKILL_NAMES: readonly AsisSkillName[] = [
  "asis",
  "asis-annotate",
  "asis-review",
  "asis-last",
  "asis-inbox",
  "asis-setup-goal",
  "asis-visual-explainer",
  "asis-compound",
] as const;

const ASIS_SKILL_NAME_SET = new Set<string>(ASIS_SKILL_NAMES);

const CLI_SUBCOMMANDS = [
  "annotate-last",
  "annotate",
  "review",
  "last",
  "copilot-last",
  "archive",
  "guide",
  "sessions",
  "theme",
  "inbox",
  "daemon",
  "plan",
  "notes",
  "routine",
  "t3",
  "card",
  "setup-goal",
  "data-dir",
  "feedback",
  "update",
  "uninstall",
  "improve-context",
  "install-runtime",
  "shape",
] as const;

const CLI_SUBCOMMAND_PATTERN = CLI_SUBCOMMANDS.join("|");

export interface AsisSkillFileRecord {
  relativePath: string;
  sha256: string;
  mode: number;
}

export interface AsisSkillProvenance {
  schemaVersion: 1;
  product: "asis";
  origin: "asis-fork";
  skillName: AsisSkillName;
  scope: AsisSkillScope;
  upstreamSkillName: string;
  sourceRelativePath: string;
  binaryCommand: string;
  modelInvocable: boolean;
  sourceContentSha256: string;
  generatedContentSha256: string;
  files: AsisSkillFileRecord[];
}

export interface GeneratedSkillResult {
  entry: AsisSkillEntrySpec;
  destDir: string;
  provenancePath: string;
  provenance: AsisSkillProvenance;
}

export interface GenerateAsisSkillsOptions {
  repoRoot?: string;
  outDir: string;
  scopes?: readonly AsisSkillScope[];
  profile?: AsisSkillProfile;
  layout?: "scoped" | "flat";
  modelInvocable?: readonly string[] | string;
  binaryCommand?: string;
  clean?: boolean;
}

export interface AsisSkillValidationResult {
  valid: boolean;
  skillDir: string;
  errors: string[];
  provenance: AsisSkillProvenance | null;
}

export interface SkillProvenanceInspection {
  origin: "asis-fork" | "plannotator-upstream" | "tampered" | "unknown";
  skillName: string | null;
  hasProvenanceFile: boolean;
  provenance: AsisSkillProvenance | null;
  errors: string[];
}

export function defaultRepoRoot(): string {
  return resolve(import.meta.dir, "..", "..");
}

function sha256Buffer(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function validateBinaryCommand(binaryCommand: string): string {
  const trimmed = binaryCommand.trim();
  if (!trimmed || /[\s"'`\\/;]/.test(trimmed)) {
    throw new Error(`Invalid binaryCommand: ${JSON.stringify(binaryCommand)}`);
  }
  return trimmed;
}

/**
 * Resolve which non-default skills should have model invocation unlocked.
 * `asis` (the general reference skill) is always model-invocable.
 */
export function normalizeModelInvocableSet(
  input?: readonly string[] | string,
): Set<AsisSkillName> {
  const result = new Set<AsisSkillName>(["asis"]);
  if (input === undefined) {
    return new Set(ASIS_SKILL_ENTRIES.filter((entry) => entry.defaultModelInvocable).map((entry) => entry.asisName));
  }

  const rawTokens =
    typeof input === "string"
      ? input
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
      : input.map((t) => t.trim()).filter(Boolean);

  for (const token of rawTokens) {
    if (token === "none") continue;
    if (token === "all") {
      for (const name of ASIS_SKILL_NAMES) result.add(name);
      continue;
    }
    const mapped =
      token === "plannotator"
        ? "asis"
        : token.startsWith("plannotator-")
          ? `asis-${token.slice("plannotator-".length)}`
          : token;
    if (ASIS_SKILL_NAME_SET.has(mapped)) {
      result.add(mapped as AsisSkillName);
    }
  }
  return result;
}

export function resolveProfileEntries(profile: AsisSkillProfile): AsisSkillEntrySpec[] {
  if (profile === "claude") {
    const coreRef = ASIS_SKILL_ENTRIES.find(
      (e) => e.scope === "core" && e.asisName === "asis",
    )!;
    const claudeEntries = ASIS_SKILL_ENTRIES.filter((e) => e.scope === "claude");
    return [coreRef, ...claudeEntries];
  }
  if (profile === "agents") {
    return ASIS_SKILL_ENTRIES.filter((e) => e.scope === "core");
  }
  return ASIS_SKILL_ENTRIES.filter((e) => e.scope === "extra");
}

function splitFrontmatter(markdown: string): {
  frontmatterLines: string[];
  body: string;
} {
  const normalized = markdown.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { frontmatterLines: [], body: normalized };
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  if (endIdx < 0) {
    return { frontmatterLines: [], body: normalized };
  }
  const frontmatterRaw = normalized.slice(4, endIdx);
  const body = normalized.slice(endIdx + "\n---\n".length);
  return {
    frontmatterLines: frontmatterRaw.split("\n"),
    body,
  };
}

function rewriteFrontmatter(
  lines: string[],
  entry: AsisSkillEntrySpec,
  modelInvocable: boolean,
  bin: string,
): string {
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    if (/^name:\s*/.test(line)) {
      out.push(`name: ${entry.asisName}`);
      i++;
      continue;
    }

    if (/^allowed-tools:\s*/.test(line) && entry.scope === "claude") {
      out.push(line.replace(/Bash\((?:plannotator|asis):/g, `Bash(${bin}:`));
      i++;
      continue;
    }

    if (/^disable-model-invocation:\s*/.test(line)) {
      if (entry.asisName !== "asis" && !modelInvocable) {
        out.push("disable-model-invocation: true");
      }
      i++;
      continue;
    }

    if (entry.asisName === "asis" && /^description:\s*/.test(line)) {
      // Skip any indented continuation lines if multi-line YAML was used
      i++;
      while (i < lines.length && /^[ \t]+/.test(lines[i]!)) i++;
      out.push(
        `description: "Reference for using Asis (the \`${bin}\` CLI or a verified Asis-backed host tool): plan review, code review, reviewing and annotating HTML files, markdown, config files, URLs, folders, and running local apps, annotating the last assistant message, browsing archived plan decisions, exporting or sharing Guided Reviews, and the Asis Inbox (messages and questions the person answers later, without blocking you). Invoke when asked to use Asis (for example, to review or annotate an HTML file, plan, or diff with Asis) for anything not covered by a more specific asis-* skill, and before you leave the person a decision, a question or finished work in the Asis Inbox (if another agent started you, report to it instead)."`,
      );
      continue;
    }

    if (/^description:\s*/.test(line)) {
      out.push(rewriteProseAndCommands(line, bin));
      i++;
      while (i < lines.length && /^[ \t]+/.test(lines[i]!)) {
        out.push(rewriteProseAndCommands(lines[i]!, bin));
        i++;
      }
      continue;
    }

    out.push(line);
    i++;
  }

  if (
    entry.asisName !== "asis" &&
    !modelInvocable &&
    !out.some((l) => /^disable-model-invocation:\s*/.test(l))
  ) {
    out.push("disable-model-invocation: true");
  }

  return `---\n${out.join("\n")}\n---\n`;
}

/**
 * Rewrite CLI commands, skill names, env vars, and brand prose while preserving
 * technical compatibility identifiers (`<meta name="plannotator-theme" ...>`,
 * MCP tool names `plannotator` / `plannotator_inbox`, `.plannotator` data-dir
 * directory names, and third-party repo URLs like `nicobailon/visual-explainer`).
 */
const BIN_PLACEHOLDER = "\u0000ASIS_BIN\u0000";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function rewriteProseAndCommands(text: string, bin: string = "asis"): string {
  const SUBCMD_RE = new RegExp(
    `(?<![A-Za-z0-9_./-])(?:plannotator|asis)(\\s+(?:(?:${CLI_SUBCOMMAND_PATTERN})\\b|<command>|--(?:help|version)(?![A-Za-z0-9_-])))`,
    "g",
  );

  let out = text;

  // 1. Dynamic context injection & Claude allowed-tools
  out = out.replace(/!`(?:plannotator|asis)(?![A-Za-z0-9_./-])/g, `!\`${BIN_PLACEHOLDER}`);
  out = out.replace(/Bash\((?:plannotator|asis):/g, `Bash(${BIN_PLACEHOLDER}:`);

  // 2. CLI invocations with subcommands / --help / <command>
  out = out.replace(SUBCMD_RE, `${BIN_PLACEHOLDER}$1`);

  // 3. Piped feedback invocation & heredoc delimiter (heredoc marker stays ASIS_FEEDBACK_END)
  out = out.replace(/(\|\s*)(?:plannotator|asis)(\s+feedback\b)/g, `$1${BIN_PLACEHOLDER}$2`);
  out = out.replace(/\bPLANNOTATOR_FEEDBACK_END\b/g, "ASIS_FEEDBACK_END");

  // 4. Bare binary / CLI mentions use the configured executable; skill name stays `asis`
  out = out.replace(/`(?:plannotator|asis)`(\s+(?:binary|CLI)\b)/g, `\`${BIN_PLACEHOLDER}\`$1`);
  out = out.replace(/(\bbare\s+)`(?:plannotator|asis)`/gi, `$1\`${BIN_PLACEHOLDER}\``);
  out = out.replace(/`plannotator`(\s+skill\b)/g, "`asis`$1");

  // 5. Skill & slash-command identifiers stay `asis-*` regardless of custom binary name
  //    (keep `<meta name="plannotator-theme">` and `plannotator_inbox` MCP tool intact)
  out = out.replace(
    /\bplannotator-(annotate|review|last|inbox|setup-goal|visual-explainer|compound|\*)(?![a-z0-9_-])/g,
    "asis-$1",
  );

  // 6. Stale upstream relative link inside visual-explainer/references/pr-components.md
  out = out.replace(
    /\.\.\/\.\.\/plannotator-visual-plan\/references\/design-system\.md/g,
    "design-system.md",
  );

  // 7. Environment variables documented in the CLI reference stay ASIS_* (what the runtime reads)
  out = out.replace(
    /\bPLANNOTATOR_(REMOTE|PORT|ORIGIN|AI|SHARE|DATA_DIR|BROWSER|UPDATE_CHECK|GIT_REMOTE_CHECK|BITBUCKET_TOKEN|BITBUCKET_EMAIL|FORGEJO_TOKEN|FORGEJO_URL)\b/g,
    "ASIS_$1",
  );

  // 8. Brand prose: Plannotator -> Asis (capitalized display brand)
  out = out.replace(/\bPlannotator's\b/g, "Asis's");
  out = out.replace(/\bPlannotator\b/g, "Asis");

  // 9. MCP wire names are shared with upstream. A name or prefix alone cannot
  // identify the backing installation.
  out = out.replace(
    /Check your tools before you run any command below\. If you have a tool named `plannotator` \([^\n]+\), always call it/g,
    `Use a hosted tool only when the host configuration confirms that it routes to Asis. A tool name or MCP prefix alone is insufficient. If the route is unknown, use the \`${BIN_PLACEHOLDER}\` CLI. For a verified Asis-backed \`plannotator\` tool, call it`,
  );
  out = out.replace(
    /(?<!Asis-backed )`(plannotator|plannotator_inbox)` (host )?tool\b/g,
    "Asis-backed `$1` $2tool",
  );
  out = out.replace(
    "Nothing. Plan review opens automatically on plan exit via hooks.",
    `If the host's plan-exit hook is configured for Asis, let it open the review. Otherwise use \`${BIN_PLACEHOLDER} annotate <saved-plan> --gate --json\`.`,
  );
  out = out.replace(
    "If the plan is being handed off through the host agent's native plan flow, do not launch `annotate`; let the plan-exit hook open the approval UI automatically.",
    "For a native plan handoff, let the hook open the approval UI if it is configured for Asis.",
  );

  return out.replaceAll(BIN_PLACEHOLDER, bin);
}

export function transformSkillMarkdown(
  source: string,
  entry: AsisSkillEntrySpec,
  options: { modelInvocable?: boolean; binaryCommand?: string } = {},
): string {
  const bin = validateBinaryCommand(options.binaryCommand ?? "asis");
  const modelInvocable =
    entry.asisName === "asis" ? true : Boolean(options.modelInvocable);
  const { frontmatterLines, body } = splitFrontmatter(source);
  const rewrittenFrontmatter =
    frontmatterLines.length > 0
      ? rewriteFrontmatter(frontmatterLines, entry, modelInvocable, bin)
      : "";
  let rewrittenBody = rewriteProseAndCommands(body, bin);
  if (rewrittenBody.includes("`plannotator_inbox`") && !rewrittenBody.includes("Use a hosted Inbox tool only when")) {
    rewrittenBody = `\nUse a hosted Inbox tool only when its configuration confirms that it connects to Asis. If the route is unknown, use \`${bin} inbox mcp\`.\n` + rewrittenBody;
  }
  return `${rewrittenFrontmatter}${rewrittenBody}`;
}

export function transformOpenAiYaml(
  source: string,
  entry: AsisSkillEntrySpec,
  options: { modelInvocable?: boolean; binaryCommand?: string } = {},
): string {
  const bin = validateBinaryCommand(options.binaryCommand ?? "asis");
  const modelInvocable =
    entry.asisName === "asis" ? true : Boolean(options.modelInvocable);
  let out = rewriteProseAndCommands(source.replace(/\r\n/g, "\n"), bin);

  if (entry.asisName === "asis") {
    out = out.replace(
      /short_description:\s*".*"/,
      `short_description: "Reference for the ${bin} CLI: every subcommand and flag, including HTML review."`,
    );
    out = out.replace(
      /allow_implicit_invocation:\s*false/,
      "allow_implicit_invocation: true",
    );
  } else {
    out = out.replace(
      /allow_implicit_invocation:\s*(?:true|false)/,
      `allow_implicit_invocation: ${modelInvocable ? "true" : "false"}`,
    );
  }

  return out;
}

export function transformReferenceMarkdown(
  source: string,
  binaryCommand: string = "asis",
): string {
  const bin = validateBinaryCommand(binaryCommand);
  return rewriteProseAndCommands(source.replace(/\r\n/g, "\n"), bin);
}

function listFilesDeterministic(rootDir: string, baseDir: string = rootDir): string[] {
  const entries = readdirSync(rootDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const files: string[] = [];
  for (const entry of entries) {
    const abs = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFilesDeterministic(abs, baseDir));
    } else if (entry.isFile()) {
      const rel = relative(baseDir, abs).split(sep).join("/");
      if (/\.test\.[cm]?[jt]sx?$/i.test(rel)) continue;
      files.push(rel);
    }
  }
  return files;
}

export function generateAsisSkillEntry(
  entry: AsisSkillEntrySpec,
  destSkillDir: string,
  options: {
    repoRoot?: string;
    modelInvocable?: boolean;
    binaryCommand?: string;
    clean?: boolean;
  } = {},
): GeneratedSkillResult {
  const repoRoot = options.repoRoot ?? defaultRepoRoot();
  const bin = validateBinaryCommand(options.binaryCommand ?? "asis");
  const modelInvocable =
    entry.asisName === "asis" ? true : Boolean(options.modelInvocable);
  const nativeSrcDir = join(repoRoot, entry.sourceRelativeDir);
  const legacyRelativeDir = `apps/skills/${entry.scope}/${entry.upstreamName}`;
  const legacySrcDir = join(repoRoot, legacyRelativeDir);
  const resolvedSourceRelativeDir = existsSync(nativeSrcDir)
    ? entry.sourceRelativeDir
    : existsSync(legacySrcDir)
      ? legacyRelativeDir
      : null;
  if (!resolvedSourceRelativeDir) {
    throw new Error(`Missing source skill directory: ${nativeSrcDir}`);
  }
  const srcSkillDir = join(repoRoot, resolvedSourceRelativeDir);

  if (options.clean !== false) {
    rmSync(destSkillDir, { recursive: true, force: true });
  }
  mkdirSync(destSkillDir, { recursive: true });

  const relFiles = listFilesDeterministic(srcSkillDir);
  const fileRecords: AsisSkillFileRecord[] = [];
  let sourceSkillMd = "";
  let generatedSkillMd = "";

  for (const rel of relFiles) {
    const srcPath = join(srcSkillDir, rel);
    const destPath = join(destSkillDir, rel);
    mkdirSync(dirname(destPath), { recursive: true });
    const srcStat = statSync(srcPath);
    const mode = srcStat.mode & 0o777;

    if (rel === "SKILL.md") {
      sourceSkillMd = readFileSync(srcPath, "utf8");
      generatedSkillMd = transformSkillMarkdown(sourceSkillMd, entry, {
        modelInvocable,
        binaryCommand: bin,
      });
      writeFileSync(destPath, generatedSkillMd, "utf8");
      chmodSync(destPath, mode);
      fileRecords.push({
        relativePath: rel,
        sha256: sha256Buffer(generatedSkillMd),
        mode,
      });
    } else if (rel === "agents/openai.yaml") {
      const transformed = transformOpenAiYaml(
        readFileSync(srcPath, "utf8"),
        entry,
        { modelInvocable, binaryCommand: bin },
      );
      writeFileSync(destPath, transformed, "utf8");
      chmodSync(destPath, mode);
      fileRecords.push({
        relativePath: rel,
        sha256: sha256Buffer(transformed),
        mode,
      });
    } else if (rel.startsWith("references/") && rel.endsWith(".md")) {
      const transformed = transformReferenceMarkdown(readFileSync(srcPath, "utf8"), bin);
      writeFileSync(destPath, transformed, "utf8");
      chmodSync(destPath, mode);
      fileRecords.push({
        relativePath: rel,
        sha256: sha256Buffer(transformed),
        mode,
      });
    } else {
      copyFileSync(srcPath, destPath);
      chmodSync(destPath, mode);
      const bytes = readFileSync(destPath);
      fileRecords.push({
        relativePath: rel,
        sha256: sha256Buffer(bytes),
        mode,
      });
    }
  }

  fileRecords.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  const provenance: AsisSkillProvenance = {
    schemaVersion: 1,
    product: "asis",
    origin: "asis-fork",
    skillName: entry.asisName,
    scope: entry.scope,
    upstreamSkillName: entry.upstreamName,
    sourceRelativePath: resolvedSourceRelativeDir,
    binaryCommand: bin,
    modelInvocable,
    sourceContentSha256: sha256Buffer(sourceSkillMd),
    generatedContentSha256: sha256Buffer(generatedSkillMd),
    files: fileRecords,
  };

  const provenancePath = join(destSkillDir, ASIS_PROVENANCE_FILENAME);
  writeFileSync(provenancePath, `${JSON.stringify(provenance, null, 2)}\n`, "utf8");
  chmodSync(provenancePath, 0o644);

  return {
    entry,
    destDir: destSkillDir,
    provenancePath,
    provenance,
  };
}

export function generateAsisSkills(
  options: GenerateAsisSkillsOptions,
): GeneratedSkillResult[] {
  const repoRoot = options.repoRoot ?? defaultRepoRoot();
  const bin = validateBinaryCommand(options.binaryCommand ?? "asis");
  const invocableSet = normalizeModelInvocableSet(options.modelInvocable);

  const entries = options.profile
    ? resolveProfileEntries(options.profile)
    : ASIS_SKILL_ENTRIES.filter((entry) =>
        options.scopes ? options.scopes.includes(entry.scope) : true,
      );

  const layout = options.layout ?? (options.profile ? "flat" : "scoped");

  if (layout === "flat") {
    const seen = new Set<string>();
    for (const entry of entries) {
      if (seen.has(entry.asisName)) {
        throw new Error(
          `Flat layout collision for skill "${entry.asisName}": narrow scopes or pass a profile`,
        );
      }
      seen.add(entry.asisName);
    }
  }

  mkdirSync(options.outDir, { recursive: true });

  return entries.map((entry) => {
    const destSkillDir =
      layout === "scoped"
        ? join(options.outDir, entry.scope, entry.asisName)
        : join(options.outDir, entry.asisName);
    return generateAsisSkillEntry(entry, destSkillDir, {
      repoRoot,
      modelInvocable: invocableSet.has(entry.asisName),
      binaryCommand: bin,
      clean: options.clean,
    });
  });
}

const UPSTREAM_CLI_LEAK_RE = new RegExp(
  `(?:!\\\`plannotator\\b|Bash\\(plannotator:|\\bplannotator\\s+(?:${CLI_SUBCOMMAND_PATTERN})\\b|\\|\\s*plannotator\\b)`,
);

const DEFAULT_ASIS_CLI_LEAK_RE = new RegExp(
  `(?:!\\\`asis(?![A-Za-z0-9_./-])|Bash\\(asis:|(?<![A-Za-z0-9_./-])asis\\s+(?:(?:${CLI_SUBCOMMAND_PATTERN})\\b|<command>|--(?:help|version)(?![A-Za-z0-9_-]))|\\|\\s*asis(?![A-Za-z0-9_./-])|\`asis\`\\s+(?:binary|CLI)\\b|\\b[Bb]are\\s+\`asis\`)`,
);

function parseFrontmatterName(skillMd: string): string | null {
  const { frontmatterLines } = splitFrontmatter(skillMd);
  for (const line of frontmatterLines) {
    const match = line.match(/^name:\s*(.+?)\s*$/);
    if (match) return match[1]!.replace(/^["']|["']$/g, "");
  }
  return null;
}

export function findCliLeaksInText(text: string, expectedBin: string = "asis"): string[] {
  const expectedBinMaskRe =
    expectedBin !== "asis" && expectedBin.includes("asis")
      ? new RegExp(`(?<=^|[\\s\`(|:])${escapeRegExp(expectedBin)}(?=$|[\\s\`)|:])`, "g")
      : null;
  const leaks: string[] = [];
  for (const line of text.split("\n")) {
    if (UPSTREAM_CLI_LEAK_RE.test(line)) {
      leaks.push(line.trim());
    } else if (expectedBin !== "asis") {
      const candidate = expectedBinMaskRe ? line.replace(expectedBinMaskRe, "__EXPECTED_BIN__") : line;
      if (DEFAULT_ASIS_CLI_LEAK_RE.test(candidate)) {
        leaks.push(line.trim());
      }
    }
  }
  return leaks;
}

export function validateAsisSkillDir(
  skillDir: string,
  options: { expectedBinaryCommand?: string } = {},
): AsisSkillValidationResult {
  const errors: string[] = [];
  const expectedBin = options.expectedBinaryCommand ?? "asis";
  const provenancePath = join(skillDir, ASIS_PROVENANCE_FILENAME);

  if (!existsSync(provenancePath)) {
    return {
      valid: false,
      skillDir,
      errors: [`Missing provenance manifest: ${ASIS_PROVENANCE_FILENAME}`],
      provenance: null,
    };
  }

  let provenance: AsisSkillProvenance;
  try {
    provenance = JSON.parse(readFileSync(provenancePath, "utf8")) as AsisSkillProvenance;
  } catch (err) {
    return {
      valid: false,
      skillDir,
      errors: [
        `Invalid provenance JSON: ${err instanceof Error ? err.message : String(err)}`,
      ],
      provenance: null,
    };
  }

  if (provenance.schemaVersion !== 1) {
    errors.push(`Unsupported provenance schemaVersion: ${String(provenance.schemaVersion)}`);
  }
  if (provenance.product !== "asis" || provenance.origin !== "asis-fork") {
    errors.push(`Unexpected provenance product/origin: ${provenance.product}/${provenance.origin}`);
  }
  if (provenance.binaryCommand !== expectedBin) {
    errors.push(
      `Expected binaryCommand "${expectedBin}", found "${provenance.binaryCommand}"`,
    );
  }
  if (!ASIS_SKILL_NAME_SET.has(provenance.skillName)) {
    errors.push(`Invalid Asis skillName: ${provenance.skillName}`);
  }

  for (const record of provenance.files ?? []) {
    const filePath = join(skillDir, record.relativePath);
    if (!existsSync(filePath)) {
      errors.push(`Missing file listed in provenance: ${record.relativePath}`);
      continue;
    }
    const bytes = readFileSync(filePath);
    const actualHash = sha256Buffer(bytes);
    if (actualHash !== record.sha256) {
      errors.push(
        `SHA-256 mismatch for ${record.relativePath}: expected ${record.sha256}, got ${actualHash}`,
      );
    }
    if (process.platform !== "win32") {
      const actualMode = statSync(filePath).mode & 0o777;
      if (actualMode !== record.mode) {
        errors.push(
          `Mode mismatch for ${record.relativePath}: expected ${record.mode.toString(8)}, got ${actualMode.toString(8)}`,
        );
      }
    }
  }

  const skillMdPath = join(skillDir, "SKILL.md");
  if (!existsSync(skillMdPath)) {
    errors.push("Missing SKILL.md");
  } else {
    const skillMd = readFileSync(skillMdPath, "utf8");
    const frontmatterName = parseFrontmatterName(skillMd);
    if (frontmatterName !== provenance.skillName) {
      errors.push(
        `SKILL.md name "${frontmatterName}" does not match provenance "${provenance.skillName}"`,
      );
    }

    const { frontmatterLines } = splitFrontmatter(skillMd);
    const hasDisableModel = frontmatterLines.some((l) =>
      /^disable-model-invocation:\s*true\s*$/.test(l),
    );
    if (provenance.skillName === "asis" && hasDisableModel) {
      errors.push("asis reference skill must remain model-invocable");
    }
    if (provenance.skillName !== "asis") {
      if (provenance.modelInvocable && hasDisableModel) {
        errors.push("modelInvocable=true skill still has disable-model-invocation: true");
      }
      if (!provenance.modelInvocable && !hasDisableModel) {
        errors.push("locked skill is missing disable-model-invocation: true");
      }
    }

    if (provenance.scope === "claude") {
      const hasAllowedTools = frontmatterLines.some((l) =>
        l.includes(`Bash(${expectedBin}:*)`),
      );
      if (!hasAllowedTools) {
        errors.push(`Claude skill missing allowed-tools: Bash(${expectedBin}:*)`);
      }
      if (!skillMd.includes(`!\`${expectedBin} `)) {
        errors.push(`Claude skill missing !\`${expectedBin} ...\` dynamic injection`);
      }
    }

    for (const leak of findCliLeaksInText(skillMd, expectedBin)) {
      errors.push(`Upstream CLI command leak in SKILL.md: ${leak}`);
    }
  }

  const openaiYamlPath = join(skillDir, "agents", "openai.yaml");
  if (existsSync(openaiYamlPath)) {
    const yaml = readFileSync(openaiYamlPath, "utf8");
    for (const leak of findCliLeaksInText(yaml, expectedBin)) {
      errors.push(`Upstream CLI command leak in agents/openai.yaml: ${leak}`);
    }
    const implicitMatch = yaml.match(/allow_implicit_invocation:\s*(true|false)/);
    if (implicitMatch) {
      const yamlAllows = implicitMatch[1] === "true";
      if (yamlAllows !== provenance.modelInvocable) {
        errors.push(
          `agents/openai.yaml allow_implicit_invocation=${yamlAllows} disagrees with modelInvocable=${provenance.modelInvocable}`,
        );
      }
    }
  }

  const refsDir = join(skillDir, "references");
  if (existsSync(refsDir)) {
    for (const file of listFilesDeterministic(refsDir)) {
      if (!file.endsWith(".md")) continue;
      const content = readFileSync(join(refsDir, file), "utf8");
      for (const leak of findCliLeaksInText(content, expectedBin)) {
        errors.push(`Upstream CLI command leak in references/${file}: ${leak}`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    skillDir,
    errors,
    provenance,
  };
}

export function inspectSkillProvenance(skillDir: string): SkillProvenanceInspection {
  const skillMdPath = join(skillDir, "SKILL.md");
  const skillName = existsSync(skillMdPath)
    ? parseFrontmatterName(readFileSync(skillMdPath, "utf8"))
    : null;
  const provenancePath = join(skillDir, ASIS_PROVENANCE_FILENAME);
  const hasProvenanceFile = existsSync(provenancePath);

  if (hasProvenanceFile) {
    const validation = validateAsisSkillDir(skillDir);
    if (validation.valid && validation.provenance) {
      return {
        origin: "asis-fork",
        skillName,
        hasProvenanceFile: true,
        provenance: validation.provenance,
        errors: [],
      };
    }
    return {
      origin: "tampered",
      skillName,
      hasProvenanceFile: true,
      provenance: validation.provenance,
      errors: validation.errors,
    };
  }

  if (skillName && (skillName === "plannotator" || skillName.startsWith("plannotator-"))) {
    return {
      origin: "plannotator-upstream",
      skillName,
      hasProvenanceFile: false,
      provenance: null,
      errors: [],
    };
  }

  return {
    origin: "unknown",
    skillName,
    hasProvenanceFile: false,
    provenance: null,
    errors: [],
  };
}
