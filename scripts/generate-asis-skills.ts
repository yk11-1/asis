#!/usr/bin/env bun
/**
 * Generate or validate Asis skill directories from the single source in `apps/skills/`.
 *
 * Examples:
 *   bun scripts/generate-asis-skills.ts --out /tmp/asis-skills
 *   bun scripts/generate-asis-skills.ts --out ~/.claude/skills --profile claude
 *   bun scripts/generate-asis-skills.ts --out ~/.agents/skills --profile agents --model-invocable asis-review
 *   bun scripts/generate-asis-skills.ts --validate /tmp/asis-skills --json
 */

import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  ASIS_PROVENANCE_FILENAME,
  generateAsisSkills,
  validateAsisSkillDir,
  type AsisSkillProfile,
  type AsisSkillScope,
  type AsisSkillValidationResult,
} from "../packages/shared/asis-skills";

interface CliOptions {
  repoRoot?: string;
  outDir?: string;
  validateDir?: string;
  scopes?: AsisSkillScope[];
  profile?: AsisSkillProfile;
  layout?: "scoped" | "flat";
  modelInvocable?: string;
  binaryCommand: string;
  json: boolean;
}

function parseCliArgs(argv: readonly string[]): CliOptions | null {
  const opts: CliOptions = {
    binaryCommand: "asis",
    json: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--source" && argv[i + 1]) {
      opts.repoRoot = resolve(argv[++i]!);
    } else if (arg.startsWith("--source=")) {
      opts.repoRoot = resolve(arg.slice("--source=".length));
    } else if (arg === "--out" && argv[i + 1]) {
      opts.outDir = resolve(argv[++i]!);
    } else if (arg.startsWith("--out=")) {
      opts.outDir = resolve(arg.slice("--out=".length));
    } else if (arg === "--validate" && argv[i + 1]) {
      opts.validateDir = resolve(argv[++i]!);
    } else if (arg.startsWith("--validate=")) {
      opts.validateDir = resolve(arg.slice("--validate=".length));
    } else if (arg === "--scope" && argv[i + 1]) {
      opts.scopes = parseScopeArg(argv[++i]!);
    } else if (arg.startsWith("--scope=")) {
      opts.scopes = parseScopeArg(arg.slice("--scope=".length));
    } else if (arg === "--profile" && argv[i + 1]) {
      opts.profile = parseProfileArg(argv[++i]!);
    } else if (arg.startsWith("--profile=")) {
      opts.profile = parseProfileArg(arg.slice("--profile=".length));
    } else if (arg === "--layout" && argv[i + 1]) {
      opts.layout = parseLayoutArg(argv[++i]!);
    } else if (arg.startsWith("--layout=")) {
      opts.layout = parseLayoutArg(arg.slice("--layout=".length));
    } else if (arg === "--model-invocable" && argv[i + 1]) {
      opts.modelInvocable = argv[++i]!;
    } else if (arg.startsWith("--model-invocable=")) {
      opts.modelInvocable = arg.slice("--model-invocable=".length);
    } else if (arg === "--binary" && argv[i + 1]) {
      opts.binaryCommand = argv[++i]!;
    } else if (arg.startsWith("--binary=")) {
      opts.binaryCommand = arg.slice("--binary=".length);
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "-h" || arg === "--help") {
      printUsage();
      return null;
    } else {
      throw new Error(`Unknown or incomplete option: ${arg}`);
    }
  }
  return opts;
}

function parseScopeArg(value: string): AsisSkillScope[] | undefined {
  if (value === "all") return ["core", "claude", "extra"];
  const parts = value.split(",").map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    if (part !== "core" && part !== "claude" && part !== "extra") {
      throw new Error(`Invalid --scope value: ${part}`);
    }
  }
  return parts as AsisSkillScope[];
}

function parseProfileArg(value: string): AsisSkillProfile {
  if (value !== "claude" && value !== "agents" && value !== "extra") {
    throw new Error(`Invalid --profile value: ${value}`);
  }
  return value;
}

function parseLayoutArg(value: string): "scoped" | "flat" {
  if (value !== "scoped" && value !== "flat") {
    throw new Error(`Invalid --layout value: ${value}`);
  }
  return value;
}

function printUsage(): void {
  process.stdout.write(
    [
      "Usage:",
      "  bun scripts/generate-asis-skills.ts --out <dir> [--source <checkout>] [--scope all|core,claude,extra] [--layout scoped|flat] [--profile claude|agents|extra] [--model-invocable <list|none>] [--binary <cmd>] [--json]",
      "  bun scripts/generate-asis-skills.ts --validate <dir> [--binary <cmd>] [--json]",
      "",
    ].join("\n"),
  );
}

function findSkillDirs(root: string): string[] {
  if (existsSync(join(root, ASIS_PROVENANCE_FILENAME)) || existsSync(join(root, "SKILL.md"))) {
    return [root];
  }
  const found: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!entry.isDirectory()) continue;
    found.push(...findSkillDirs(join(root, entry.name)));
  }
  return found;
}

export function runGenerateAsisSkills(argv: readonly string[]): number {
  try {
    const opts = parseCliArgs(argv);
    if (!opts) return 0;
    if (opts.validateDir) {
      const dirs = findSkillDirs(opts.validateDir);
      const results: AsisSkillValidationResult[] = dirs.map((dir) =>
        validateAsisSkillDir(dir, { expectedBinaryCommand: opts.binaryCommand }),
      );
      const valid = results.length > 0 && results.every((r) => r.valid);
      if (opts.json) {
        process.stdout.write(`${JSON.stringify({ valid, count: results.length, results }, null, 2)}\n`);
      } else {
        for (const r of results) {
          process.stdout.write(`${r.valid ? "OK" : "FAIL"} ${r.skillDir}\n`);
          for (const err of r.errors) process.stdout.write(`  - ${err}\n`);
        }
      }
      return valid ? 0 : 1;
    }

    if (!opts.outDir) {
      printUsage();
      return 2;
    }

    const generated = generateAsisSkills({
      repoRoot: opts.repoRoot,
      outDir: opts.outDir,
      scopes: opts.scopes,
      profile: opts.profile,
      layout: opts.layout,
      modelInvocable: opts.modelInvocable,
      binaryCommand: opts.binaryCommand,
    });

    if (opts.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            count: generated.length,
            skills: generated.map((g) => ({
              scope: g.entry.scope,
              skillName: g.entry.asisName,
              destDir: g.destDir,
              provenancePath: g.provenancePath,
              modelInvocable: g.provenance.modelInvocable,
              generatedContentSha256: g.provenance.generatedContentSha256,
            })),
          },
          null,
          2,
        )}\n`,
      );
    } else {
      for (const g of generated) {
        process.stdout.write(`Generated ${g.entry.scope}/${g.entry.asisName} -> ${g.destDir}\n`);
      }
    }
    return 0;
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

if (import.meta.main) process.exit(runGenerateAsisSkills(process.argv.slice(2)));
