#!/usr/bin/env bun
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  parseAsisChronicleTree,
  renderAsisTreeMarkdown,
} from '../packages/shared/asis-context-tree';

function parseArgs(argv: string[]): { input: string; output: string; check: boolean } {
  let input = '.asis/tree.json';
  let output = '.asis/TREE.md';
  let check = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if ((arg === '--input' || arg === '-i') && argv[i + 1]) {
      input = argv[++i];
    } else if ((arg === '--output' || arg === '-o') && argv[i + 1]) {
      output = argv[++i];
    } else if (arg === '--check') {
      check = true;
    }
  }

  return { input, output, check };
}

const { input, output, check } = parseArgs(process.argv.slice(2));
const inputPath = resolve(process.cwd(), input);
const outputPath = resolve(process.cwd(), output);

let rawText: string;
try {
  rawText = readFileSync(inputPath, 'utf8');
} catch (error) {
  console.error(`Error reading ${inputPath}:`, error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const tree = parseAsisChronicleTree(rawText);
if (!tree) {
  console.error(`Invalid Asis chronicle schema in ${inputPath}. Expected version: 1 with project, pillars, phases, and nodes.`);
  process.exit(1);
}

const markdown = renderAsisTreeMarkdown(tree);

if (check) {
  let current = '';
  try {
    current = readFileSync(outputPath, 'utf8');
  } catch {
    console.error(`${outputPath} does not exist. Run: bun scripts/generate-asis-tree-md.ts`);
    process.exit(1);
  }
  if (current !== markdown) {
    console.error(`${outputPath} is out of sync with ${inputPath}. Run: bun scripts/generate-asis-tree-md.ts`);
    process.exit(1);
  }
  console.log(`OK: ${output} is up to date (${tree.phases.length} phases, ${tree.nodes.length} concepts).`);
  process.exit(0);
}

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, markdown, 'utf8');
console.log(`Generated ${output} from ${input} (${tree.phases.length} phases, ${tree.nodes.length} concepts).`);
