import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import React, { act, useMemo, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ThemeProvider } from '@plannotator/ui/components/ThemeProvider';
import { Viewer } from '@plannotator/ui/components/Viewer';
import { parseMarkdownToBlocks } from '@plannotator/ui/utils/parser';
import { configStore } from '@plannotator/ui/config';
import { resetSkillCatalogCache } from '@plannotator/ui/utils/skillCatalog';
import { resetStorageBackend, setStorageBackend } from '@plannotator/ui/utils/storage';
import { getUploadTransport } from '@plannotator/ui/utils/upload';
import type { Block } from '@plannotator/ui/types';
import { AsisIcon, AsisIconSprite, type AsisIconId } from '../AsisIconSprite';
import { ChapterScrubber } from '../ChapterScrubber';
import { derivePlanChapters } from '../planChapterDivision';
import { derivePlanBranches, useAsisPlanner } from '../../hooks/useAsisPlanner';
import { AsisNotesPopover } from './AsisNotesPopover';
import {
  AsisDecisionCapsule,
  AsisFloatingSidebar,
  AsisGateNotificationToast,
  AsisGitPanelView,
  AsisPlanHeaderBar,
  AsisSettingsModal,
  AsisSkillsView,
  DEFAULT_ASIS_V2_SETTINGS,
  useAsisDesktopGateNotifications,
  type AsisV2BranchItem,
  type AsisV2ConflictState,
  type AsisV2PlanSummary,
  type AsisV2SettingsState,
  type AsisV2ViewId,
} from './index';
import type { GateRecord, PlanRecord, PlanRoundRecord, PlanStatus, PlannerProject } from '../../../server/planner/types';
import { bridgeSanitizerDom } from '../../../../tests/helpers/chat-sanitizer-dom';

const hasDom = typeof document !== 'undefined';
const App = hasDom ? (await import('../../App')).default : null;

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const SPRITE_PATH = resolve(import.meta.dir, '../AsisIconSprite.tsx');
const ASIS_V2_DIR = resolve(import.meta.dir);

// ============================================================================
// 1. Guard Engine: Zero-Emoji / Zero-Pictographic & 100% Iconoir Integrity
// ============================================================================

const tsxTranspiler = new Bun.Transpiler({ loader: 'tsx' });
const tsTranspiler = new Bun.Transpiler({ loader: 'ts' });

export function transpileTsx(source: string): string {
  return tsxTranspiler.transformSync(source);
}

type JsTokenKind =
  | 'ident'
  | 'number'
  | 'string'
  | 'template-nosub'
  | 'template-head'
  | 'template-middle'
  | 'template-tail'
  | 'regex'
  | 'punct';

interface JsToken {
  kind: JsTokenKind;
  value: string;
  raw: string;
  pos: number;
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'default',
  'in',
  'instanceof',
  'typeof',
  'void',
  'delete',
  'new',
  'yield',
  'await',
  'of',
  'else',
  'do',
  'export',
]);

const REGEX_PRECEDING_PUNCTS = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '?',
  '=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '**=',
  '<<=',
  '>>=',
  '>>>=',
  '&=',
  '^=',
  '|=',
  '&&=',
  '||=',
  '??=',
  '=>',
  '!',
  '~',
  '+',
  '-',
  '*',
  '/',
  '%',
  '**',
  '&',
  '|',
  '^',
  '&&',
  '||',
  '??',
  '<',
  '<=',
  '>',
  '>=',
  '==',
  '!=',
  '===',
  '!==',
  '<<',
  '>>',
  '>>>',
  '...',
]);

const MULTI_CHAR_PUNCTS = [
  '>>>=',
  '===',
  '!==',
  '>>>',
  '**=',
  '<<=',
  '>>=',
  '&&=',
  '||=',
  '??=',
  '...',
  '=>',
  '?.',
  '&&',
  '||',
  '??',
  '==',
  '!=',
  '<=',
  '>=',
  '<<',
  '>>',
  '++',
  '--',
  '**',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '^=',
  '|=',
];

export function decodeJsString(rawInner: string): string {
  let out = '';
  for (let i = 0; i < rawInner.length; i++) {
    const ch = rawInner[i]!;
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    if (i + 1 >= rawInner.length) break;
    const next = rawInner[++i]!;
    switch (next) {
      case 'n':
        out += '\n';
        break;
      case 'r':
        out += '\r';
        break;
      case 't':
        out += '\t';
        break;
      case 'b':
        out += '\b';
        break;
      case 'f':
        out += '\f';
        break;
      case 'v':
        out += '\v';
        break;
      case '0':
        out += '\0';
        break;
      case '\r':
        if (rawInner[i + 1] === '\n') i++;
        break;
      case '\n':
        break;
      case 'x': {
        const hex = rawInner.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 2;
        } else {
          out += next;
        }
        break;
      }
      case 'u': {
        if (rawInner[i + 1] === '{') {
          const close = rawInner.indexOf('}', i + 2);
          if (close > i + 2) {
            const hex = rawInner.slice(i + 2, close);
            if (/^[0-9a-fA-F]+$/.test(hex)) {
              out += String.fromCodePoint(Number.parseInt(hex, 16));
              i = close;
              break;
            }
          }
          out += next;
        } else {
          const hex = rawInner.slice(i + 1, i + 5);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) {
            out += String.fromCharCode(Number.parseInt(hex, 16));
            i += 4;
          } else {
            out += next;
          }
        }
        break;
      }
      default:
        out += next;
        break;
    }
  }
  return out;
}

function canStartRegex(prev: JsToken | undefined): boolean {
  if (!prev) return true;
  if (prev.kind === 'ident') return REGEX_PRECEDING_KEYWORDS.has(prev.value);
  if (prev.kind === 'template-head' || prev.kind === 'template-middle') return true;
  if (prev.kind === 'punct') {
    if (prev.value === '}') return true;
    return REGEX_PRECEDING_PUNCTS.has(prev.value);
  }
  return false;
}

export function tokenizeJs(code: string): JsToken[] {
  const tokens: JsToken[] = [];
  const templateBraceDepths: number[] = [];
  let i = 0;

  const readTemplateSegment = (startPos: number, isHead: boolean): void => {
    let raw = '';
    while (i < code.length) {
      const ch = code[i]!;
      if (ch === '\\') {
        raw += ch;
        if (i + 1 < code.length) raw += code[++i]!;
        i++;
        continue;
      }
      if (ch === '`') {
        i++;
        tokens.push({
          kind: isHead ? 'template-nosub' : 'template-tail',
          value: decodeJsString(raw),
          raw,
          pos: startPos,
        });
        return;
      }
      if (ch === '$' && code[i + 1] === '{') {
        i += 2;
        tokens.push({
          kind: isHead ? 'template-head' : 'template-middle',
          value: decodeJsString(raw),
          raw,
          pos: startPos,
        });
        templateBraceDepths.push(0);
        return;
      }
      raw += ch;
      i++;
    }
    tokens.push({
      kind: isHead ? 'template-nosub' : 'template-tail',
      value: decodeJsString(raw),
      raw,
      pos: startPos,
    });
  };

  while (i < code.length) {
    const ch = code[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Comments (defensive; Bun.Transpiler strips comments already).
    if (ch === '/' && code[i + 1] === '/') {
      i += 2;
      while (i < code.length && code[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && code[i + 1] === '*') {
      const end = code.indexOf('*/', i + 2);
      i = end === -1 ? code.length : end + 2;
      continue;
    }

    // String literals ("..." or '...').
    if (ch === '"' || ch === "'") {
      const startPos = i;
      const quote = ch;
      i++;
      let raw = '';
      while (i < code.length) {
        const cur = code[i]!;
        if (cur === '\\') {
          raw += cur;
          if (i + 1 < code.length) raw += code[++i]!;
          i++;
          continue;
        }
        if (cur === quote) {
          i++;
          break;
        }
        raw += cur;
        i++;
      }
      tokens.push({
        kind: 'string',
        value: decodeJsString(raw),
        raw: `${quote}${raw}${quote}`,
        pos: startPos,
      });
      continue;
    }

    // Template literal start.
    if (ch === '`') {
      const startPos = i;
      i++;
      readTemplateSegment(startPos, true);
      continue;
    }

    // Closing brace: may close a template expression `${ ... }`.
    if (ch === '}' && templateBraceDepths.length > 0) {
      const top = templateBraceDepths[templateBraceDepths.length - 1]!;
      if (top === 0) {
        const startPos = i;
        templateBraceDepths.pop();
        i++;
        readTemplateSegment(startPos, false);
        continue;
      }
      templateBraceDepths[templateBraceDepths.length - 1] = top - 1;
      tokens.push({ kind: 'punct', value: '}', raw: '}', pos: i });
      i++;
      continue;
    }

    if (ch === '{' && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1]! += 1;
      tokens.push({ kind: 'punct', value: '{', raw: '{', pos: i });
      i++;
      continue;
    }

    // RegExp literal vs division operator.
    if (ch === '/' && canStartRegex(tokens[tokens.length - 1])) {
      const startPos = i;
      i++;
      let inClass = false;
      while (i < code.length) {
        const cur = code[i]!;
        if (cur === '\\') {
          i += 2;
          continue;
        }
        if (cur === '[') {
          inClass = true;
          i++;
          continue;
        }
        if (cur === ']') {
          inClass = false;
          i++;
          continue;
        }
        if (cur === '/' && !inClass) {
          i++;
          break;
        }
        if (cur === '\n') break;
        i++;
      }
      while (i < code.length && /[a-zA-Z]/.test(code[i]!)) i++;
      const raw = code.slice(startPos, i);
      tokens.push({ kind: 'regex', value: raw, raw, pos: startPos });
      continue;
    }

    // Identifiers and keywords.
    if (/[A-Za-z_$]/.test(ch)) {
      const startPos = i;
      i++;
      while (i < code.length && /[A-Za-z0-9_$]/.test(code[i]!)) i++;
      const ident = code.slice(startPos, i);
      tokens.push({ kind: 'ident', value: ident, raw: ident, pos: startPos });
      continue;
    }

    // Numbers.
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(code[i + 1] ?? ''))) {
      const startPos = i;
      i++;
      while (i < code.length && /[0-9a-zA-Z_.]/.test(code[i]!)) {
        if ((code[i] === 'e' || code[i] === 'E') && (code[i + 1] === '+' || code[i + 1] === '-')) {
          i += 2;
          continue;
        }
        i++;
      }
      const num = code.slice(startPos, i);
      tokens.push({ kind: 'number', value: num, raw: num, pos: startPos });
      continue;
    }

    // Punctuators.
    const startPos = i;
    let matchedPunct: string | null = null;
    for (const p of MULTI_CHAR_PUNCTS) {
      if (code.startsWith(p, i)) {
        matchedPunct = p;
        break;
      }
    }
    if (matchedPunct) {
      tokens.push({ kind: 'punct', value: matchedPunct, raw: matchedPunct, pos: startPos });
      i += matchedPunct.length;
    } else {
      tokens.push({ kind: 'punct', value: ch, raw: ch, pos: startPos });
      i++;
    }
  }

  return tokens;
}

const EXTENDED_PICTOGRAPHIC_RE = /\p{Extended_Pictographic}/u;

export function isForbiddenChromeCodePoint(cp: number): boolean {
  if (cp === 0x2194 || cp === 0x2195) return false; // ↔ and ↕ allowed
  if (cp >= 0x2600 && cp <= 0x26ff) return true; // Misc Symbols (⚙ ⚡ ⚠ ★ ☆ ☐ ☑ ☒ ...)
  if (cp >= 0x2700 && cp <= 0x27bf) return true; // Dingbats (✓ ✔ ✕ ✖ ✗ ✘ ✎ ✨ ...)
  if (cp === 0x2387 || cp === 0xfe0f || cp === 0x20e3) return true; // ⎇, VS16, Keycap
  if (cp >= 0x1f000 && cp <= 0x1faff) return true; // Emoji blocks
  return EXTENDED_PICTOGRAPHIC_RE.test(String.fromCodePoint(cp));
}

export function formatCodePoint(cp: number): string {
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

export interface EmojiViolation {
  file: string;
  literal: string;
  char: string;
  codePoint: string;
}

export function scanZeroEmojiViolations(file: string, tsxSource: string): EmojiViolation[] {
  const js = file.endsWith('.ts') ? tsTranspiler.transformSync(tsxSource) : transpileTsx(tsxSource);
  const tokens = tokenizeJs(js);
  const violations: EmojiViolation[] = [];

  for (const tok of tokens) {
    if (
      tok.kind !== 'string' &&
      tok.kind !== 'template-nosub' &&
      tok.kind !== 'template-head' &&
      tok.kind !== 'template-middle' &&
      tok.kind !== 'template-tail'
    ) {
      continue;
    }
    for (const ch of tok.value) {
      const cp = ch.codePointAt(0)!;
      if (isForbiddenChromeCodePoint(cp)) {
        violations.push({
          file,
          literal: tok.value,
          char: ch,
          codePoint: formatCodePoint(cp),
        });
      }
    }
  }

  return violations;
}

// ── Phase B: AsisIconSprite Bijection + Fail-Closed Iconoir & Inline-SVG Guard ──

export interface SpriteAuditResult {
  symbolIds: Set<string>;
  typeIds: Set<string>;
  duplicateSymbols: string[];
  duplicateTypeIds: string[];
  missingInSprite: string[];
  missingInType: string[];
}

function stripTsComments(source: string): string {
  let out = '';
  let quote: string | null = null;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) out += source[++i]!;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      if (i < source.length) out += '\n';
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? source.length : end + 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    out += ch;
  }
  return out;
}

function findMatchingClose(tokens: JsToken[], openIdx: number, openChar: string, closeChar: string): number {
  let depth = 0;
  for (let i = openIdx; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok.kind === 'punct') {
      if (tok.value === openChar) depth++;
      else if (tok.value === closeChar) {
        depth--;
        if (depth === 0) return i;
      }
    }
  }
  return tokens.length - 1;
}

function splitTopLevelCommas(tokens: JsToken[], start: number, end: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let segStart = start;
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let tplDepth = 0;

  for (let i = start; i <= end; i++) {
    const tok = tokens[i]!;
    if (tok.kind === 'template-head') tplDepth++;
    else if (tok.kind === 'template-tail' && tplDepth > 0) tplDepth--;
    else if (tok.kind === 'punct') {
      if (tok.value === '(') paren++;
      else if (tok.value === ')') paren--;
      else if (tok.value === '{') brace++;
      else if (tok.value === '}') brace--;
      else if (tok.value === '[') bracket++;
      else if (tok.value === ']') bracket--;
      else if (tok.value === ',' && paren === 0 && brace === 0 && bracket === 0 && tplDepth === 0) {
        if (i - 1 >= segStart) ranges.push([segStart, i - 1]);
        segStart = i + 1;
      }
    }
  }
  if (end >= segStart) ranges.push([segStart, end]);
  return ranges;
}

function isJsxFactoryCall(tokens: JsToken[], idx: number): { argsOpenIdx: number } | null {
  const tok = tokens[idx];
  if (!tok || tok.kind !== 'ident') return null;

  // jsx*(...) or createElement(...)
  if (/^(?:jsx[A-Za-z0-9_$]*|createElement)$/.test(tok.value)) {
    if (tokens[idx + 1]?.kind === 'punct' && tokens[idx + 1]?.value === '(') {
      return { argsOpenIdx: idx + 1 };
    }
  }
  // React.createElement(...)
  if (
    tok.value === 'React' &&
    tokens[idx + 1]?.kind === 'punct' &&
    tokens[idx + 1]?.value === '.' &&
    tokens[idx + 2]?.kind === 'ident' &&
    tokens[idx + 2]?.value === 'createElement' &&
    tokens[idx + 3]?.kind === 'punct' &&
    tokens[idx + 3]?.value === '('
  ) {
    return { argsOpenIdx: idx + 3 };
  }
  return null;
}

function getObjectProps(
  tokens: JsToken[],
  braceOpenIdx: number,
  braceCloseIdx: number,
): {
  props: Map<string, [number, number]>;
  hasSpread: boolean;
  spreadAfterId: boolean;
  spreadAfterKeys: Set<string>;
} {
  const props = new Map<string, [number, number]>();
  const spreadAfterKeys = new Set<string>();
  let hasSpread = false;
  const entries = splitTopLevelCommas(tokens, braceOpenIdx + 1, braceCloseIdx - 1);

  for (const [s, e] of entries) {
    const first = tokens[s];
    if (!first) continue;
    if (first.kind === 'punct' && first.value === '...') {
      hasSpread = true;
      for (const existingKey of props.keys()) spreadAfterKeys.add(existingKey);
      continue;
    }
    if ((first.kind === 'ident' || first.kind === 'string') && s === e) {
      // Shorthand property: { id }
      props.set(first.value, [s, s]);
      spreadAfterKeys.delete(first.value);
      continue;
    }
    if (
      (first.kind === 'ident' || first.kind === 'string') &&
      tokens[s + 1]?.kind === 'punct' &&
      tokens[s + 1]?.value === ':'
    ) {
      if (s + 2 <= e) {
        props.set(first.value, [s + 2, e]);
        spreadAfterKeys.delete(first.value);
      }
    }
  }
  return { props, hasSpread, spreadAfterId: spreadAfterKeys.has('id'), spreadAfterKeys };
}

export function parseAsisIconSprite(spriteSource: string): SpriteAuditResult {
  const symbolIds = new Set<string>();
  const duplicateSymbols: string[] = [];

  const js = transpileTsx(spriteSource);
  const tokens = tokenizeJs(js);
  for (let i = 0; i < tokens.length; i++) {
    const factory = isJsxFactoryCall(tokens, i);
    if (!factory) continue;
    const argsClose = findMatchingClose(tokens, factory.argsOpenIdx, '(', ')');
    const args = splitTopLevelCommas(tokens, factory.argsOpenIdx + 1, argsClose - 1);
    if (args.length < 2) continue;
    const [tagStart, tagEnd] = args[0]!;
    if (tagStart !== tagEnd || tokens[tagStart]?.kind !== 'string' || tokens[tagStart]?.value !== 'symbol') continue;
    const [propsStart, propsEnd] = args[1]!;
    if (tokens[propsStart]?.kind !== 'punct' || tokens[propsStart]?.value !== '{') continue;
    const { props } = getObjectProps(tokens, propsStart, propsEnd);
    const idRange = props.get('id');
    if (idRange && idRange[0] === idRange[1] && tokens[idRange[0]]?.kind === 'string') {
      const id = tokens[idRange[0]]!.value;
      if (symbolIds.has(id)) duplicateSymbols.push(id);
      symbolIds.add(id);
    }
  }

  // Extract `export type AsisIconId = ...;` from raw TypeScript source (comments stripped).
  const typeIds = new Set<string>();
  const duplicateTypeIds: string[] = [];
  const cleanTs = stripTsComments(spriteSource);
  const typeMatch = /\bexport\s+type\s+AsisIconId\s*=\s*([^;]+);/.exec(cleanTs);
  if (typeMatch) {
    const unionBody = typeMatch[1]!;
    for (const m of unionBody.matchAll(/(['"])([^'"]+)\1/g)) {
      const id = m[2]!;
      if (typeIds.has(id)) duplicateTypeIds.push(id);
      typeIds.add(id);
    }
  }

  const missingInSprite = [...typeIds].filter((id) => !symbolIds.has(id));
  const missingInType = [...symbolIds].filter((id) => !typeIds.has(id));

  return { symbolIds, typeIds, duplicateSymbols, duplicateTypeIds, missingInSprite, missingInType };
}

type StaticValue =
  | { kind: 'unknown' }
  | { kind: 'literals'; values: Set<string>; unknown: boolean }
  | { kind: 'object'; props: Map<string, StaticValue>; allValues: StaticValue }
  | { kind: 'array'; element: StaticValue };

const UNKNOWN_VAL: StaticValue = { kind: 'unknown' };

function mergeStaticValues(a: StaticValue, b: StaticValue): StaticValue {
  if (a.kind === 'unknown' || b.kind === 'unknown') {
    const values = new Set<string>();
    if (a.kind === 'literals') for (const v of a.values) values.add(v);
    if (b.kind === 'literals') for (const v of b.values) values.add(v);
    return values.size > 0 ? { kind: 'literals', values, unknown: true } : UNKNOWN_VAL;
  }
  if (a.kind === 'literals' && b.kind === 'literals') {
    return {
      kind: 'literals',
      values: new Set([...a.values, ...b.values]),
      unknown: a.unknown || b.unknown,
    };
  }
  if (a.kind === 'object' && b.kind === 'object') {
    const props = new Map<string, StaticValue>();
    const allKeys = new Set([...a.props.keys(), ...b.props.keys()]);
    for (const k of allKeys) {
      const va = a.props.get(k);
      const vb = b.props.get(k);
      if (va && vb) props.set(k, mergeStaticValues(va, vb));
      else props.set(k, (va ?? vb)!);
    }
    return {
      kind: 'object',
      props,
      allValues: mergeStaticValues(a.allValues, b.allValues),
    };
  }
  if (a.kind === 'array' && b.kind === 'array') {
    return { kind: 'array', element: mergeStaticValues(a.element, b.element) };
  }
  return UNKNOWN_VAL;
}

function lookupScope(scopes: Array<Map<string, StaticValue>>, name: string): StaticValue {
  for (let i = scopes.length - 1; i >= 0; i--) {
    if (scopes[i]!.has(name)) return scopes[i]!.get(name)!;
  }
  return UNKNOWN_VAL;
}

function trimParens(tokens: JsToken[], start: number, end: number): [number, number] {
  let s = start;
  let e = end;
  while (s <= e && tokens[s]?.kind === 'punct' && tokens[s]?.value === '(') {
    const close = findMatchingClose(tokens, s, '(', ')');
    if (close === e) {
      s++;
      e--;
    } else {
      break;
    }
  }
  return [s, e];
}

function evaluateExpr(tokens: JsToken[], start: number, end: number, scopes: Array<Map<string, StaticValue>>): StaticValue {
  if (start > end) return UNKNOWN_VAL;
  const [s, e] = trimParens(tokens, start, end);
  if (s > e) return UNKNOWN_VAL;

  // 1. Scan top-level ternary `? ... : ...` and logical `??` / `||` operators.
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let tplDepth = 0;
  let questionIdx = -1;
  let ternaryNest = 0;
  let colonIdx = -1;
  let nullishOrIdx = -1;

  for (let i = s; i <= e; i++) {
    const tok = tokens[i]!;
    if (tok.kind === 'template-head') tplDepth++;
    else if (tok.kind === 'template-tail' && tplDepth > 0) tplDepth--;
    else if (tok.kind === 'punct') {
      if (tok.value === '(') paren++;
      else if (tok.value === ')') paren--;
      else if (tok.value === '{') brace++;
      else if (tok.value === '}') brace--;
      else if (tok.value === '[') bracket++;
      else if (tok.value === ']') bracket--;
      else if (paren === 0 && brace === 0 && bracket === 0 && tplDepth === 0) {
        if (tok.value === '?') {
          if (questionIdx === -1) questionIdx = i;
          else ternaryNest++;
        } else if (tok.value === ':' && questionIdx !== -1) {
          if (ternaryNest === 0) {
            colonIdx = i;
            break;
          }
          ternaryNest--;
        } else if ((tok.value === '??' || tok.value === '||') && questionIdx === -1) {
          nullishOrIdx = i;
        }
      }
    }
  }

  if (questionIdx !== -1 && colonIdx !== -1) {
    const truthy = evaluateExpr(tokens, questionIdx + 1, colonIdx - 1, scopes);
    const falsy = evaluateExpr(tokens, colonIdx + 1, e, scopes);
    return mergeStaticValues(truthy, falsy);
  }

  if (nullishOrIdx !== -1) {
    const left = evaluateExpr(tokens, s, nullishOrIdx - 1, scopes);
    const right = evaluateExpr(tokens, nullishOrIdx + 1, e, scopes);
    return mergeStaticValues(left, right);
  }

  // 2. Single token expressions.
  if (s === e) {
    const tok = tokens[s]!;
    if (tok.kind === 'string' || tok.kind === 'template-nosub') {
      return { kind: 'literals', values: new Set([tok.value]), unknown: false };
    }
    if (tok.kind === 'ident') {
      return lookupScope(scopes, tok.value);
    }
    return UNKNOWN_VAL;
  }

  // 3. Template literal with interpolations: `prefix${expr}suffix`.
  if (tokens[s]?.kind === 'template-head') {
    let cur = s;
    let combos: string[] = [tokens[cur]!.value];
    cur++;
    let hasUnknown = false;
    while (cur <= e) {
      let exprEnd = cur;
      let innerTpl = 0;
      while (exprEnd <= e) {
        const t = tokens[exprEnd]!;
        if (t.kind === 'template-head') innerTpl++;
        else if (t.kind === 'template-tail') {
          if (innerTpl === 0) break;
          innerTpl--;
        } else if (t.kind === 'template-middle' && innerTpl === 0) {
          break;
        }
        exprEnd++;
      }
      const interp = evaluateExpr(tokens, cur, exprEnd - 1, scopes);
      if (interp.kind !== 'literals' || interp.unknown || interp.values.size === 0) {
        hasUnknown = true;
        break;
      }
      const tailText = tokens[exprEnd]?.value ?? '';
      const nextCombos: string[] = [];
      for (const prefix of combos) {
        for (const mid of interp.values) {
          nextCombos.push(`${prefix}${mid}${tailText}`);
        }
      }
      combos = nextCombos;
      if (tokens[exprEnd]?.kind === 'template-tail') {
        if (exprEnd === e) {
          return { kind: 'literals', values: new Set(combos), unknown: false };
        }
        break;
      }
      cur = exprEnd + 1;
    }
    if (hasUnknown) return UNKNOWN_VAL;
  }

  // 4. Object literal `{ k: v, ... }`.
  if (tokens[s]?.kind === 'punct' && tokens[s]?.value === '{' && findMatchingClose(tokens, s, '{', '}') === e) {
    const props = new Map<string, StaticValue>();
    let allValues: StaticValue | null = null;
    const entries = splitTopLevelCommas(tokens, s + 1, e - 1);
    for (const [es, ee] of entries) {
      const first = tokens[es];
      if (!first) continue;
      if (first.kind === 'punct' && first.value === '...') {
        const spreadVal = evaluateExpr(tokens, es + 1, ee, scopes);
        if (spreadVal.kind === 'object') {
          for (const [k, v] of spreadVal.props) {
            props.set(k, v);
            allValues = allValues ? mergeStaticValues(allValues, v) : v;
          }
          allValues = allValues ? mergeStaticValues(allValues, spreadVal.allValues) : spreadVal.allValues;
        } else {
          allValues = UNKNOWN_VAL;
        }
        continue;
      }
      if ((first.kind === 'ident' || first.kind === 'string') && es === ee) {
        const val = lookupScope(scopes, first.value);
        props.set(first.value, val);
        allValues = allValues ? mergeStaticValues(allValues, val) : val;
        continue;
      }
      if (
        (first.kind === 'ident' || first.kind === 'string') &&
        tokens[es + 1]?.kind === 'punct' &&
        tokens[es + 1]?.value === ':'
      ) {
        const val = evaluateExpr(tokens, es + 2, ee, scopes);
        props.set(first.value, val);
        allValues = allValues ? mergeStaticValues(allValues, val) : val;
      }
    }
    return { kind: 'object', props, allValues: allValues ?? UNKNOWN_VAL };
  }

  // 5. Array literal `[e1, e2, ...]`.
  if (tokens[s]?.kind === 'punct' && tokens[s]?.value === '[' && findMatchingClose(tokens, s, '[', ']') === e) {
    const items = splitTopLevelCommas(tokens, s + 1, e - 1);
    let merged: StaticValue | null = null;
    for (const [is, ie] of items) {
      let itemVal: StaticValue;
      if (tokens[is]?.kind === 'punct' && tokens[is]?.value === '...') {
        const spreadVal = evaluateExpr(tokens, is + 1, ie, scopes);
        itemVal = spreadVal.kind === 'array' ? spreadVal.element : UNKNOWN_VAL;
      } else {
        itemVal = evaluateExpr(tokens, is, ie, scopes);
      }
      merged = merged ? mergeStaticValues(merged, itemVal) : itemVal;
    }
    return { kind: 'array', element: merged ?? UNKNOWN_VAL };
  }

  // 6. Object.values(mapExpr) -> array of mapExpr.allValues.
  if (
    tokens[s]?.kind === 'ident' &&
    tokens[s]?.value === 'Object' &&
    tokens[s + 1]?.kind === 'punct' &&
    tokens[s + 1]?.value === '.' &&
    tokens[s + 2]?.kind === 'ident' &&
    tokens[s + 2]?.value === 'values' &&
    tokens[s + 3]?.kind === 'punct' &&
    tokens[s + 3]?.value === '(' &&
    findMatchingClose(tokens, s + 3, '(', ')') === e
  ) {
    const inner = evaluateExpr(tokens, s + 4, e - 1, scopes);
    if (inner.kind === 'object') return { kind: 'array', element: inner.allValues };
    return UNKNOWN_VAL;
  }

  // 7. Trailing postfix operations: `.prop`, `?.prop`, `[expr]`, or array-preserving method calls `.filter(...)` / `.slice(...)`.
  // Find the rightmost top-level postfix segment.
  const tokEnd = tokens[e]!;
  if (tokEnd.kind === 'punct' && tokEnd.value === ']') {
    // Find matching '['
    let depth = 0;
    let openBracket = -1;
    for (let i = e; i >= s; i--) {
      if (tokens[i]?.kind === 'punct') {
        if (tokens[i]!.value === ']') depth++;
        else if (tokens[i]!.value === '[') {
          depth--;
          if (depth === 0) {
            openBracket = i;
            break;
          }
        }
      }
    }
    if (openBracket > s) {
      const targetEnd =
        tokens[openBracket - 1]?.kind === 'punct' && tokens[openBracket - 1]?.value === '?.'
          ? openBracket - 2
          : openBracket - 1;
      const base = evaluateExpr(tokens, s, targetEnd, scopes);
      const keyStart = openBracket + 1;
      const keyEnd = e - 1;
      if (base.kind === 'object') {
        if (keyStart === keyEnd && tokens[keyStart]?.kind === 'string') {
          return base.props.get(tokens[keyStart]!.value) ?? UNKNOWN_VAL;
        }
        return base.allValues;
      }
      if (base.kind === 'array') {
        return base.element;
      }
      return UNKNOWN_VAL;
    }
  }

  if (tokEnd.kind === 'ident' && e - 1 > s && tokens[e - 1]?.kind === 'punct' && (tokens[e - 1]!.value === '.' || tokens[e - 1]!.value === '?.')) {
    const base = evaluateExpr(tokens, s, e - 2, scopes);
    if (base.kind === 'object') {
      return base.props.get(tokEnd.value) ?? UNKNOWN_VAL;
    }
    return UNKNOWN_VAL;
  }

  if (tokEnd.kind === 'punct' && tokEnd.value === ')') {
    let depth = 0;
    let openParen = -1;
    for (let i = e; i >= s; i--) {
      if (tokens[i]?.kind === 'punct') {
        if (tokens[i]!.value === ')') depth++;
        else if (tokens[i]!.value === '(') {
          depth--;
          if (depth === 0) {
            openParen = i;
            break;
          }
        }
      }
    }
    if (
      openParen >= s + 3 &&
      tokens[openParen - 1]?.kind === 'ident' &&
      ['filter', 'slice', 'sort', 'reverse', 'toSorted', 'toReversed'].includes(tokens[openParen - 1]!.value) &&
      tokens[openParen - 2]?.kind === 'punct' &&
      (tokens[openParen - 2]!.value === '.' || tokens[openParen - 2]!.value === '?.')
    ) {
      const base = evaluateExpr(tokens, s, openParen - 3, scopes);
      if (base.kind === 'array') return base;
    }
  }

  return UNKNOWN_VAL;
}

function bindPattern(
  tokens: JsToken[],
  start: number,
  end: number,
  value: StaticValue,
  targetScope: Map<string, StaticValue>,
  lookupScopes: Array<Map<string, StaticValue>>,
): void {
  if (start > end) return;
  const first = tokens[start]!;
  if (first.kind === 'ident' && start === end) {
    targetScope.set(first.value, value);
    return;
  }
  // Object destructuring: `{ a, b: alias, c = "default" }`
  if (first.kind === 'punct' && first.value === '{' && findMatchingClose(tokens, start, '{', '}') === end) {
    const entries = splitTopLevelCommas(tokens, start + 1, end - 1);
    for (const [es, ee] of entries) {
      const keyTok = tokens[es];
      if (!keyTok || (keyTok.kind !== 'ident' && keyTok.kind !== 'string')) continue;
      if (keyTok.kind === 'punct' && keyTok.value === '...') continue;
      const propVal = value.kind === 'object' ? (value.props.get(keyTok.value) ?? UNKNOWN_VAL) : UNKNOWN_VAL;

      // Check for `: alias` or `= default`
      let bindName = keyTok.value;
      let effectiveVal = propVal;
      let cursor = es + 1;

      if (cursor <= ee && tokens[cursor]?.kind === 'punct' && tokens[cursor]?.value === ':') {
        cursor++;
        if (tokens[cursor]?.kind === 'ident') {
          bindName = tokens[cursor]!.value;
          cursor++;
        } else if (tokens[cursor]?.kind === 'punct' && tokens[cursor]?.value === '{') {
          const nestedClose = findMatchingClose(tokens, cursor, '{', '}');
          bindPattern(tokens, cursor, nestedClose, propVal, targetScope, lookupScopes);
          continue;
        }
      }

      if (cursor <= ee && tokens[cursor]?.kind === 'punct' && tokens[cursor]?.value === '=') {
        const defVal = evaluateExpr(tokens, cursor + 1, ee, lookupScopes);
        effectiveVal = value.kind === 'unknown' ? UNKNOWN_VAL : mergeStaticValues(propVal, defVal);
      }

      targetScope.set(bindName, effectiveVal);
    }
    return;
  }
  // Array destructuring: `[a, b]`
  if (first.kind === 'punct' && first.value === '[' && findMatchingClose(tokens, start, '[', ']') === end) {
    const elemVal = value.kind === 'array' ? value.element : UNKNOWN_VAL;
    const entries = splitTopLevelCommas(tokens, start + 1, end - 1);
    for (const [es, ee] of entries) {
      const tok = tokens[es];
      if (tok?.kind === 'ident') {
        targetScope.set(tok.value, elemVal);
      } else if (tok?.kind === 'punct' && tok.value === '{') {
        const close = findMatchingClose(tokens, es, '{', '}');
        bindPattern(tokens, es, close, elemVal, targetScope, lookupScopes);
      }
    }
  }
}

function findStatementEnd(tokens: JsToken[], start: number): number {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let tplDepth = 0;
  for (let i = start; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok.kind === 'template-head') tplDepth++;
    else if (tok.kind === 'template-tail' && tplDepth > 0) tplDepth--;
    else if (tok.kind === 'punct') {
      if (tok.value === '(') paren++;
      else if (tok.value === ')') {
        if (paren === 0) return i - 1;
        paren--;
      } else if (tok.value === '{') brace++;
      else if (tok.value === '}') {
        if (brace === 0) return i - 1;
        brace--;
      } else if (tok.value === '[') bracket++;
      else if (tok.value === ']') {
        if (bracket === 0) return i - 1;
        bracket--;
      } else if (tok.value === ';' && paren === 0 && brace === 0 && bracket === 0 && tplDepth === 0) {
        return i - 1;
      }
    }
  }
  return tokens.length - 1;
}

function parseVarDeclarators(
  tokens: JsToken[],
  declStart: number,
  targetScope: Map<string, StaticValue>,
  scopes: Array<Map<string, StaticValue>>,
): number {
  const stmtEnd = findStatementEnd(tokens, declStart);
  const parts = splitTopLevelCommas(tokens, declStart, stmtEnd);
  for (const [ps, pe] of parts) {
    // Find top-level `=`
    let paren = 0;
    let brace = 0;
    let bracket = 0;
    let eqIdx = -1;
    for (let i = ps; i <= pe; i++) {
      const tok = tokens[i]!;
      if (tok.kind === 'punct') {
        if (tok.value === '(') paren++;
        else if (tok.value === ')') paren--;
        else if (tok.value === '{') brace++;
        else if (tok.value === '}') brace--;
        else if (tok.value === '[') bracket++;
        else if (tok.value === ']') bracket--;
        else if (tok.value === '=' && paren === 0 && brace === 0 && bracket === 0) {
          eqIdx = i;
          break;
        }
      }
    }
    if (eqIdx === -1) {
      bindPattern(tokens, ps, pe, UNKNOWN_VAL, targetScope, scopes);
    } else {
      const val = evaluateExpr(tokens, eqIdx + 1, pe, scopes);
      bindPattern(tokens, ps, eqIdx - 1, val, targetScope, scopes);
    }
  }
  return stmtEnd;
}

const ICON_COMPONENT_NAMES = new Set(['AsisIcon', 'AsisV2Icon']);

function resolveAsisIconAliases(tokens: JsToken[]): Set<string> {
  const aliases = new Set<string>(ICON_COMPONENT_NAMES);
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i]?.kind !== 'ident' || tokens[i]?.value !== 'import') continue;
    // Scan `import { AsisIcon as X, AsisV2Icon as Y } from "..."`
    const j = i + 1;
    if (tokens[j]?.kind === 'punct' && tokens[j]?.value === '{') {
      const close = findMatchingClose(tokens, j, '{', '}');
      for (let k = j + 1; k < close; k++) {
        if (
          tokens[k]?.kind === 'ident' &&
          ICON_COMPONENT_NAMES.has(tokens[k]!.value) &&
          tokens[k + 1]?.kind === 'ident' &&
          tokens[k + 1]?.value === 'as' &&
          tokens[k + 2]?.kind === 'ident'
        ) {
          aliases.add(tokens[k + 2]!.value);
        }
      }
    }
  }
  return aliases;
}

const RAW_SVG_SHAPES = new Set(['path', 'circle', 'rect', 'line', 'polygon', 'polyline', 'ellipse']);

export interface IconoirViolation {
  file: string;
  kind: 'unresolved-icon-id' | 'unknown-icon-id' | 'inline-svg-icon';
  detail: string;
}

export interface IconoirScanReport {
  checkedCalls: number;
  verifiedIds: Set<string>;
  violations: IconoirViolation[];
}

export function scanIconoirIntegrity(
  file: string,
  tsxSource: string,
  validSymbolIds: ReadonlySet<string>,
  options: {
    allowInlineSvg?: boolean;
    typedIconProps?: { component: string; props: ReadonlyMap<string, StaticValue> };
  } = {},
): IconoirScanReport {
  const js = transpileTsx(tsxSource);
  const tokens = tokenizeJs(js);
  const violations: IconoirViolation[] = [];
  const verifiedIds = new Set<string>();
  let checkedCalls = 0;
  const iconNames = resolveAsisIconAliases(tokens);

  // Pass 1: collect top-level (module scope, brace depth 0) const/let/var declarations.
  const moduleScope = new Map<string, StaticValue>();
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok.kind === 'punct') {
      if (tok.value === '{') depth++;
      else if (tok.value === '}') depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth === 0 && tok.kind === 'ident' && (tok.value === 'const' || tok.value === 'let' || tok.value === 'var')) {
      i = parseVarDeclarators(tokens, i + 1, moduleScope, [moduleScope]);
    }
  }

  // Pass 2: recursive block/expression walk with lexical scopes.
  const scopes: Array<Map<string, StaticValue>> = [moduleScope];

  const extractIterableExpression = (dotIdx: number): [number, number] | null => {
    // Walk backwards from `.map` / `.forEach` / `.flatMap` to find the start of the receiver expression.
    let i = dotIdx - 1;
    while (i >= 0) {
      const tok = tokens[i]!;
      if (tok.kind === 'punct' && tok.value === ')') {
        let d = 0;
        while (i >= 0) {
          if (tokens[i]?.kind === 'punct' && tokens[i]!.value === ')') d++;
          else if (tokens[i]?.kind === 'punct' && tokens[i]!.value === '(') {
            d--;
            if (d === 0) break;
          }
          i--;
        }
        i--;
        continue;
      }
      if (tok.kind === 'punct' && tok.value === ']') {
        let d = 0;
        while (i >= 0) {
          if (tokens[i]?.kind === 'punct' && tokens[i]!.value === ']') d++;
          else if (tokens[i]?.kind === 'punct' && tokens[i]!.value === '[') {
            d--;
            if (d === 0) break;
          }
          i--;
        }
        i--;
        continue;
      }
      if (tok.kind === 'ident') {
        if (tokens[i - 1]?.kind === 'punct' && (tokens[i - 1]!.value === '.' || tokens[i - 1]!.value === '?.')) {
          i -= 2;
          continue;
        }
        return [i, dotIdx - 1];
      }
      break;
    }
    return i + 1 <= dotIdx - 1 ? [i + 1, dotIdx - 1] : null;
  };

  const walkRange = (start: number, end: number): void => {
    for (let i = start; i <= end; i++) {
      const tok = tokens[i]!;

      // 1. Variable declarations inside current scope.
      if (tok.kind === 'ident' && (tok.value === 'const' || tok.value === 'let' || tok.value === 'var')) {
        // Check for `for (const x of arr)` — handled below when `for` is encountered.
        const stmtEnd = Math.min(end, findStatementEnd(tokens, i + 1));
        parseVarDeclarators(tokens, i + 1, scopes[scopes.length - 1]!, scopes);
        // Also walk inside RHS expressions so JSX inside `const el = <AsisIcon ... />` is checked!
        walkRange(i + 1, stmtEnd);
        i = stmtEnd;
        continue;
      }

      // 1b. Reassignment `ident = expr` updates owning scope (merging old + new so all branches are checked).
      if (
        tok.kind === 'ident' &&
        tokens[i + 1]?.kind === 'punct' &&
        tokens[i + 1]?.value === '=' &&
        !(tokens[i - 1]?.kind === 'punct' && (tokens[i - 1]!.value === '.' || tokens[i - 1]!.value === '?.'))
      ) {
        const rhsEnd = Math.min(end, findStatementEnd(tokens, i + 2));
        const rhsVal = evaluateExpr(tokens, i + 2, rhsEnd, scopes);
        for (let si = scopes.length - 1; si >= 0; si--) {
          if (scopes[si]!.has(tok.value)) {
            scopes[si]!.set(tok.value, mergeStaticValues(scopes[si]!.get(tok.value)!, rhsVal));
            break;
          }
        }
        walkRange(i + 2, rhsEnd);
        i = rhsEnd;
        continue;
      }

      // 1c. Block / object braces push a nested lexical scope so inner `const` cannot clobber outer bindings.
      if (tok.kind === 'punct' && tok.value === '{') {
        const close = findMatchingClose(tokens, i, '{', '}');
        scopes.push(new Map());
        walkRange(i + 1, Math.min(end, close - 1));
        scopes.pop();
        i = close;
        continue;
      }

      // 2. `for (const lhs of rhs) { ... }`
      if (tok.kind === 'ident' && tok.value === 'for' && tokens[i + 1]?.kind === 'punct' && tokens[i + 1]?.value === '(') {
        const headerClose = findMatchingClose(tokens, i + 1, '(', ')');
        let ofIdx = -1;
        let p = 0;
        let b = 0;
        let k = 0;
        for (let j = i + 2; j < headerClose; j++) {
          const t = tokens[j]!;
          if (t.kind === 'punct') {
            if (t.value === '(') p++;
            else if (t.value === ')') p--;
            else if (t.value === '{') b++;
            else if (t.value === '}') b--;
            else if (t.value === '[') k++;
            else if (t.value === ']') k--;
          } else if (t.kind === 'ident' && t.value === 'of' && p === 0 && b === 0 && k === 0) {
            ofIdx = j;
            break;
          }
        }
        if (ofIdx !== -1) {
          const lhsStart =
            tokens[i + 2]?.kind === 'ident' && ['const', 'let', 'var'].includes(tokens[i + 2]!.value) ? i + 3 : i + 2;
          const rhsVal = evaluateExpr(tokens, ofIdx + 1, headerClose - 1, scopes);
          const elemVal = rhsVal.kind === 'array' ? rhsVal.element : UNKNOWN_VAL;
          const loopScope = new Map<string, StaticValue>();
          bindPattern(tokens, lhsStart, ofIdx - 1, elemVal, loopScope, scopes);
          scopes.push(loopScope);
          if (tokens[headerClose + 1]?.kind === 'punct' && tokens[headerClose + 1]?.value === '{') {
            const bodyClose = findMatchingClose(tokens, headerClose + 1, '{', '}');
            walkRange(headerClose + 2, bodyClose - 1);
            scopes.pop();
            i = bodyClose;
          } else {
            const stmtEnd = Math.min(end, findStatementEnd(tokens, headerClose + 1));
            walkRange(headerClose + 1, stmtEnd);
            scopes.pop();
            i = stmtEnd;
          }
          continue;
        }
      }

      // 3. Array iteration methods: `<expr>.map(cb)` / `.flatMap(cb)` / `.forEach(cb)`
      if (
        tok.kind === 'punct' &&
        (tok.value === '.' || tok.value === '?.') &&
        tokens[i + 1]?.kind === 'ident' &&
        ['map', 'flatMap', 'forEach'].includes(tokens[i + 1]!.value) &&
        tokens[i + 2]?.kind === 'punct' &&
        tokens[i + 2]?.value === '('
      ) {
        const callClose = findMatchingClose(tokens, i + 2, '(', ')');
        const callArgs = splitTopLevelCommas(tokens, i + 3, callClose - 1);
        const receiverRange = extractIterableExpression(i);
        if (callArgs.length >= 1 && receiverRange) {
          const receiverVal = evaluateExpr(tokens, receiverRange[0], receiverRange[1], scopes);
          const elemVal = receiverVal.kind === 'array' ? receiverVal.element : UNKNOWN_VAL;
          const [cbStart, cbEnd] = callArgs[0]!;
          const handled = walkCallbackWithElement(cbStart, cbEnd, elemVal);
          if (handled) {
            // Walk any extra arguments if present.
            for (let a = 1; a < callArgs.length; a++) {
              walkRange(callArgs[a]![0], callArgs[a]![1]);
            }
            i = callClose;
            continue;
          }
        }
      }

      // 4. Function declaration / expression: `function [name](params) { body }`
      if (tok.kind === 'ident' && tok.value === 'function') {
        let pOpen = i + 1;
        if (tokens[pOpen]?.kind === 'punct' && tokens[pOpen]?.value === '*') pOpen++;
        if (tokens[pOpen]?.kind === 'ident') pOpen++;
        if (tokens[pOpen]?.kind === 'punct' && tokens[pOpen]?.value === '(') {
          const pClose = findMatchingClose(tokens, pOpen, '(', ')');
          if (tokens[pClose + 1]?.kind === 'punct' && tokens[pClose + 1]?.value === '{') {
            const bodyClose = findMatchingClose(tokens, pClose + 1, '{', '}');
            const fnScope = new Map<string, StaticValue>();
            for (const [ps, pe] of splitTopLevelCommas(tokens, pOpen + 1, pClose - 1)) {
              bindPattern(tokens, ps, pe, UNKNOWN_VAL, fnScope, scopes);
            }
            scopes.push(fnScope);
            walkRange(pClose + 2, bodyClose - 1);
            scopes.pop();
            i = bodyClose;
            continue;
          }
        }
      }

      // 5. Arrow functions: `(params) => body` or `param => body`
      if (tok.kind === 'punct' && tok.value === '(') {
        const pClose = findMatchingClose(tokens, i, '(', ')');
        if (tokens[pClose + 1]?.kind === 'punct' && tokens[pClose + 1]?.value === '=>') {
          const fnScope = new Map<string, StaticValue>();
          const typedProps = options.typedIconProps;
          const hasTypedProps = typedProps && tokens[i - 1]?.value === '=' &&
            tokens[i - 2]?.value === typedProps.component;
          for (const [ps, pe] of splitTopLevelCommas(tokens, i + 1, pClose - 1)) {
            const value: StaticValue = hasTypedProps && ps === i + 1
              ? { kind: 'object', props: new Map(typedProps.props), allValues: UNKNOWN_VAL }
              : UNKNOWN_VAL;
            bindPattern(tokens, ps, pe, value, fnScope, scopes);
          }
          scopes.push(fnScope);
          const nextIdx = walkArrowBody(pClose + 2, end);
          scopes.pop();
          i = nextIdx;
          continue;
        }
      }
      if (tok.kind === 'ident' && tokens[i + 1]?.kind === 'punct' && tokens[i + 1]?.value === '=>') {
        const fnScope = new Map<string, StaticValue>();
        fnScope.set(tok.value, UNKNOWN_VAL);
        scopes.push(fnScope);
        const nextIdx = walkArrowBody(i + 2, end);
        scopes.pop();
        i = nextIdx;
        continue;
      }

      // 6. JSX calls: `<AsisIcon ... />` and inline `<svg ...>`
      const factory = isJsxFactoryCall(tokens, i);
      if (factory) {
        const argsClose = findMatchingClose(tokens, factory.argsOpenIdx, '(', ')');
        const args = splitTopLevelCommas(tokens, factory.argsOpenIdx + 1, argsClose - 1);
        if (args.length >= 2) {
          const [tagStart, tagEnd] = args[0]!;
          const [propsStart, propsEnd] = args[1]!;

          // 6a. `<AsisIcon ... />` / `<AsisV2Icon ... />` (and imported aliases)
          if (tagStart === tagEnd && tokens[tagStart]?.kind === 'ident' && iconNames.has(tokens[tagStart]!.value)) {
            const componentName = tokens[tagStart]!.value;
            checkedCalls += 1;
            if (tokens[propsStart]?.kind !== 'punct' || tokens[propsStart]?.value !== '{') {
              violations.push({
                file,
                kind: 'unresolved-icon-id',
                detail: `${componentName} called with non-literal props object: ${tokens
                  .slice(propsStart, propsEnd + 1)
                  .map((t) => t.raw)
                  .join(' ')}`,
              });
            } else {
              const { props, spreadAfterId } = getObjectProps(tokens, propsStart, propsEnd);
              const idRange = props.get('id');
              if (!idRange || spreadAfterId) {
                violations.push({
                  file,
                  kind: 'unresolved-icon-id',
                  detail: spreadAfterId
                    ? `${componentName} spreads unknown props after id (fail-closed)`
                    : `${componentName} missing static id prop (fail-closed)`,
                });
              } else {
                const resolved = evaluateExpr(tokens, idRange[0], idRange[1], scopes);
                const exprText = tokens
                  .slice(idRange[0], idRange[1] + 1)
                  .map((t) => t.raw)
                  .join(' ');
                if (resolved.kind !== 'literals' || resolved.unknown || resolved.values.size === 0) {
                  violations.push({
                    file,
                    kind: 'unresolved-icon-id',
                    detail: `${componentName} id cannot be statically verified (fail-closed): ${exprText}`,
                  });
                } else {
                  for (const id of resolved.values) {
                    if (!validSymbolIds.has(id)) {
                      violations.push({
                        file,
                        kind: 'unknown-icon-id',
                        detail: `${componentName} id "${id}" not found in AsisIconSprite.tsx (from ${exprText})`,
                      });
                    } else {
                      verifiedIds.add(id);
                    }
                  }
                }
              }
            }
          }

          // 6b. Inline `<svg>` check (outside AsisIconSprite.tsx)
          if (
            !options.allowInlineSvg &&
            tagStart === tagEnd &&
            tokens[tagStart]?.kind === 'string' &&
            tokens[tagStart]?.value === 'svg'
          ) {
            let isChart = false;
            let useCount = 0;
            let validUseCount = 0;
            let useViolationRecorded = false;
            let hasRawShape = false;

            if (tokens[propsStart]?.kind === 'punct' && tokens[propsStart]?.value === '{') {
              const { props } = getObjectProps(tokens, propsStart, propsEnd);
              const chartRange = props.get('data-asis-svg');
              if (chartRange) {
                const chartVal = evaluateExpr(tokens, chartRange[0], chartRange[1], scopes);
                if (chartVal.kind === 'literals' && !chartVal.unknown && chartVal.values.size === 1 && chartVal.values.has('chart')) {
                  isChart = true;
                }
              }
            }

            if (!isChart) {
              // Inspect child JSX elements inside the `<svg>` call arguments.
              for (let k = propsStart; k <= argsClose; k++) {
                const innerFactory = isJsxFactoryCall(tokens, k);
                if (!innerFactory) continue;
                const innerClose = findMatchingClose(tokens, innerFactory.argsOpenIdx, '(', ')');
                const innerArgs = splitTopLevelCommas(tokens, innerFactory.argsOpenIdx + 1, innerClose - 1);
                if (innerArgs.length < 1) continue;
                const [innerTagStart, innerTagEnd] = innerArgs[0]!;
                if (innerTagStart !== innerTagEnd || tokens[innerTagStart]?.kind !== 'string') continue;
                const tagName = tokens[innerTagStart]!.value;
                if (RAW_SVG_SHAPES.has(tagName)) {
                  hasRawShape = true;
                } else if (tagName === 'use') {
                  useCount += 1;
                  if (innerArgs.length < 2) continue;
                  const [uPropsStart, uPropsEnd] = innerArgs[1]!;
                  if (tokens[uPropsStart]?.kind !== 'punct' || tokens[uPropsStart]?.value !== '{') {
                    useViolationRecorded = true;
                    violations.push({
                      file,
                      kind: 'unresolved-icon-id',
                      detail: `<use> called with non-literal props object: ${tokens
                        .slice(uPropsStart, uPropsEnd + 1)
                        .map((t) => t.raw)
                        .join(' ')}`,
                    });
                    continue;
                  }

                  const { props: uProps, hasSpread: useHasSpread, spreadAfterKeys } = getObjectProps(
                    tokens,
                    uPropsStart,
                    uPropsEnd,
                  );
                  const hrefAttrs = (['href', 'xlinkHref'] as const).filter((attr) => uProps.has(attr));
                  if (hrefAttrs.length === 0) {
                    if (useHasSpread) {
                      useViolationRecorded = true;
                      violations.push({
                        file,
                        kind: 'unresolved-icon-id',
                        detail: '<use> spreads unknown props without static href/xlinkHref (fail-closed)',
                      });
                    }
                    continue;
                  }

                  let thisUseValid = true;
                  for (const attr of hrefAttrs) {
                    if (spreadAfterKeys.has(attr)) {
                      thisUseValid = false;
                      useViolationRecorded = true;
                      violations.push({
                        file,
                        kind: 'unresolved-icon-id',
                        detail: `<use> spreads unknown props after ${attr} (fail-closed)`,
                      });
                      continue;
                    }
                    const attrRange = uProps.get(attr)!;
                    const resolved = evaluateExpr(tokens, attrRange[0], attrRange[1], scopes);
                    const exprText = tokens
                      .slice(attrRange[0], attrRange[1] + 1)
                      .map((t) => t.raw)
                      .join(' ');
                    if (resolved.kind !== 'literals' || resolved.unknown || resolved.values.size === 0) {
                      thisUseValid = false;
                      useViolationRecorded = true;
                      violations.push({
                        file,
                        kind: 'unresolved-icon-id',
                        detail: `<use ${attr}> cannot be statically verified (fail-closed): ${exprText}`,
                      });
                      continue;
                    }
                    for (const val of resolved.values) {
                      if (!val.startsWith('#') || val.length <= 1) {
                        thisUseValid = false;
                        useViolationRecorded = true;
                        violations.push({
                          file,
                          kind: 'unknown-icon-id',
                          detail: `<use ${attr}> value "${val}" must start with "#" and match AsisIconSprite.tsx (from ${exprText})`,
                        });
                        continue;
                      }
                      const symbolId = val.slice(1);
                      if (!validSymbolIds.has(symbolId)) {
                        thisUseValid = false;
                        useViolationRecorded = true;
                        violations.push({
                          file,
                          kind: 'unknown-icon-id',
                          detail: `<use ${attr}> symbol id "${symbolId}" not found in AsisIconSprite.tsx (from ${exprText})`,
                        });
                      } else {
                        verifiedIds.add(symbolId);
                      }
                    }
                  }

                  if (thisUseValid) validUseCount += 1;
                }
              }
              if (hasRawShape || useCount === 0 || (validUseCount === 0 && !useViolationRecorded)) {
                violations.push({
                  file,
                  kind: 'inline-svg-icon',
                  detail: 'Inline <svg> disallowed in asis-v2 (must use <AsisIcon />, <AsisV2Icon />, <use href="#..." />, or data-asis-svg="chart")',
                });
              }
            }
          }
        }
      }
    }
  };

  const walkArrowBody = (bodyStart: number, limitEnd: number): number => {
    if (tokens[bodyStart]?.kind === 'punct' && tokens[bodyStart]?.value === '{') {
      const bodyClose = findMatchingClose(tokens, bodyStart, '{', '}');
      walkRange(bodyStart + 1, bodyClose - 1);
      return bodyClose;
    }
    // Concise expression arrow body ends at matching delimiter/comma/semicolon.
    let paren = 0;
    let brace = 0;
    let bracket = 0;
    let tplDepth = 0;
    let bodyEnd = limitEnd;
    for (let j = bodyStart; j <= limitEnd; j++) {
      const t = tokens[j]!;
      if (t.kind === 'template-head') tplDepth++;
      else if (t.kind === 'template-tail' && tplDepth > 0) tplDepth--;
      else if (t.kind === 'punct') {
        if (t.value === '(') paren++;
        else if (t.value === ')') {
          if (paren === 0) {
            bodyEnd = j - 1;
            break;
          }
          paren--;
        } else if (t.value === '{') brace++;
        else if (t.value === '}') {
          if (brace === 0) {
            bodyEnd = j - 1;
            break;
          }
          brace--;
        } else if (t.value === '[') bracket++;
        else if (t.value === ']') {
          if (bracket === 0) {
            bodyEnd = j - 1;
            break;
          }
          bracket--;
        } else if ((t.value === ',' || t.value === ';') && paren === 0 && brace === 0 && bracket === 0 && tplDepth === 0) {
          bodyEnd = j - 1;
          break;
        }
      }
    }
    walkRange(bodyStart, bodyEnd);
    return bodyEnd;
  };

  const walkCallbackWithElement = (cbStart: number, cbEnd: number, elemVal: StaticValue): boolean => {
    // `(item, idx) => ...`
    if (tokens[cbStart]?.kind === 'punct' && tokens[cbStart]?.value === '(') {
      const pClose = findMatchingClose(tokens, cbStart, '(', ')');
      if (tokens[pClose + 1]?.kind === 'punct' && tokens[pClose + 1]?.value === '=>') {
        const params = splitTopLevelCommas(tokens, cbStart + 1, pClose - 1);
        const cbScope = new Map<string, StaticValue>();
        if (params.length >= 1) {
          bindPattern(tokens, params[0]![0], params[0]![1], elemVal, cbScope, scopes);
        }
        for (let p = 1; p < params.length; p++) {
          bindPattern(tokens, params[p]![0], params[p]![1], UNKNOWN_VAL, cbScope, scopes);
        }
        scopes.push(cbScope);
        walkArrowBody(pClose + 2, cbEnd);
        scopes.pop();
        return true;
      }
    }
    // `item => ...`
    if (tokens[cbStart]?.kind === 'ident' && tokens[cbStart + 1]?.kind === 'punct' && tokens[cbStart + 1]?.value === '=>') {
      const cbScope = new Map<string, StaticValue>();
      cbScope.set(tokens[cbStart]!.value, elemVal);
      scopes.push(cbScope);
      walkArrowBody(cbStart + 2, cbEnd);
      scopes.pop();
      return true;
    }
    // `function (item) { ... }`
    if (tokens[cbStart]?.kind === 'ident' && tokens[cbStart]?.value === 'function') {
      let pOpen = cbStart + 1;
      if (tokens[pOpen]?.kind === 'ident') pOpen++;
      if (tokens[pOpen]?.kind === 'punct' && tokens[pOpen]?.value === '(') {
        const pClose = findMatchingClose(tokens, pOpen, '(', ')');
        if (tokens[pClose + 1]?.kind === 'punct' && tokens[pClose + 1]?.value === '{') {
          const bodyClose = findMatchingClose(tokens, pClose + 1, '{', '}');
          const params = splitTopLevelCommas(tokens, pOpen + 1, pClose - 1);
          const cbScope = new Map<string, StaticValue>();
          if (params.length >= 1) {
            bindPattern(tokens, params[0]![0], params[0]![1], elemVal, cbScope, scopes);
          }
          for (let p = 1; p < params.length; p++) {
            bindPattern(tokens, params[p]![0], params[p]![1], UNKNOWN_VAL, cbScope, scopes);
          }
          scopes.push(cbScope);
          walkRange(pClose + 2, bodyClose - 1);
          scopes.pop();
          return true;
        }
      }
    }
    return false;
  };

  walkRange(0, tokens.length - 1);
  return { checkedCalls, verifiedIds, violations };
}

function collectNonTestTsxFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectNonTestTsxFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.tsx') && !/\.(?:test|spec)\.tsx$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function collectNonTestSourceFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectNonTestSourceFiles(full, out);
    } else if (entry.isFile() && /\.(?:ts|tsx)$/.test(entry.name) && !/\.(?:test|spec)\.(?:ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

// ============================================================================
// 2. Guard Engine Self-Tests & Live Repository Scan (Always Run, No DOM Needed)
// ============================================================================

describe('Asis Block 2 Guard Engine — Phase A (Zero-Emoji / Zero-Pictographic)', () => {
  test('catches direct emojis, pictographics, misc symbols, dingbats, JS escapes, HTML entities, and template chunks', () => {
    const cases: Array<{ label: string; src: string; expectedCodePoint: string }> = [
      { label: 'octopus emoji', src: `const A = () => <span>🐙 Bloque</span>;`, expectedCodePoint: 'U+1F419' },
      { label: 'dna emoji', src: `const A = () => <span>🧬 feedcolors</span>;`, expectedCodePoint: 'U+1F9EC' },
      { label: 'page emoji', src: `const A = () => <span>📄 Doc</span>;`, expectedCodePoint: 'U+1F4C4' },
      { label: 'tree emoji', src: `const A = () => <span>🌲 Tree</span>;`, expectedCodePoint: 'U+1F332' },
      { label: 'speech emoji', src: `const A = () => <span>💬 Chat</span>;`, expectedCodePoint: 'U+1F4AC' },
      { label: 'pin emoji', src: `const A = () => <span>📌 Pin</span>;`, expectedCodePoint: 'U+1F4CC' },
      { label: 'gear symbol', src: `const A = () => <button>⚙ Config</button>;`, expectedCodePoint: 'U+2699' },
      { label: 'lightning symbol', src: `const A = () => <span>⚡ Fast</span>;`, expectedCodePoint: 'U+26A1' },
      { label: 'branch alt symbol', src: `const A = () => <span>⎇ main</span>;`, expectedCodePoint: 'U+2387' },
      { label: 'checkmark dingbat', src: `const A = () => <span>✓ Done</span>;`, expectedCodePoint: 'U+2713' },
      { label: 'cross dingbat', src: `const A = () => <span>✕ Close</span>;`, expectedCodePoint: 'U+2715' },
      { label: 'pencil dingbat', src: `const A = () => <span>✎ Edit</span>;`, expectedCodePoint: 'U+270E' },
      { label: 'star misc symbol', src: `const A = () => <span>★ Fav</span>;`, expectedCodePoint: 'U+2605' },
      { label: 'warning misc symbol', src: `const A = () => <span>⚠ Alert</span>;`, expectedCodePoint: 'U+26A0' },
      { label: 'JS \\u2699 escape', src: `const A = () => <span>{"\\u2699"}</span>;`, expectedCodePoint: 'U+2699' },
      { label: 'JS \\u{1F419} escape', src: `const A = () => <span>{"\\u{1F419}"}</span>;`, expectedCodePoint: 'U+1F419' },
      { label: 'JSX hex entity &#x2699;', src: `const A = () => <span>&#x2699;</span>;`, expectedCodePoint: 'U+2699' },
      { label: 'JSX decimal entity &#128025;', src: `const A = () => <span>&#128025;</span>;`, expectedCodePoint: 'U+1F419' },
      { label: 'nested template literal chunk', src: 'const A = (x: boolean) => <span>{`ok ${x ? `bad ⚠` : "clean"}`}</span>;', expectedCodePoint: 'U+26A0' },
    ];

    for (const c of cases) {
      const violations = scanZeroEmojiViolations(`fixture:${c.label}`, c.src);
      expect(violations.length, `Expected violation for ${c.label}`).toBeGreaterThan(0);
      expect(
        violations.some((v) => v.codePoint === c.expectedCodePoint),
        `Expected ${c.expectedCodePoint} for ${c.label}, got ${JSON.stringify(violations)}`,
      ).toBe(true);
    }
  });

  test('ignores comments and RegExp literals while properly disambiguating division vs regex', () => {
    const cleanSource = `
      // ⚙ Gear in single-line comment and 🐙 octopus
      /* 🧬 Multi-line comment with ✓ ✕ ⚠ 📌 */
      export function parseStatus(line: string, count: number, total: number) {
        const matchDone = /✓|\\[done\\]|🐙|⚙/i;
        const ratio = count / total;
        const label = \`Progreso: \${ratio} — listo\`;
        return matchDone.test(line) ? label : "Pendiente";
      }
    `;
    expect(scanZeroEmojiViolations('fixture:comments-regex', cleanSource)).toEqual([]);

    // Division before a string literal must NOT swallow the string as a RegExp.
    const divisionThenEmoji = `
      export function ratioLabel(a: number, b: number) {
        const ratio = a / b;
        const msg = "🐙 fallo tras division";
        return ratio > 0 ? msg : "ok";
      }
    `;
    const divViolations = scanZeroEmojiViolations('fixture:division-then-emoji', divisionThenEmoji);
    expect(divViolations.some((v) => v.codePoint === 'U+1F419')).toBe(true);
  });

  test('allows legitimate typography, arrows, Spanish accents, and macOS shortcut glyphs with zero false positives', () => {
    const typoSource = `
      export const Typo = () => (
        <div>
          <span>→ ← ↑ ↓ ↔ ↕ · • — – … × − ≠ ≤ ≥ «»‹›</span>
          <span>áéíóúñ¡¿ ÁÉÍÓÚÑ</span>
          <kbd>⌘⌥⇧⌃↵⌫⇥</kbd>
        </div>
      );
    `;
    expect(scanZeroEmojiViolations('fixture:typography', typoSource)).toEqual([]);
  });
});

describe('Asis Block 2 Guard Engine — Phase B (100% Iconoir Integrity & Fail-Closed)', () => {
  const spriteSource = readFileSync(SPRITE_PATH, 'utf8');
  const spriteAudit = parseAsisIconSprite(spriteSource);

  test('validates static, ternary, map lookup, array .map (dot & destructured), for..of, destructured alias, AsisV2Icon, and valid <svg><use href="#..." /> references', () => {
    const validFixture = `
      import React from 'react';
      import { AsisIcon } from '../AsisIconSprite';
      import { AsisV2Icon, AsisV2Icon as CustomV2Icon } from './types';

      const STATUS_ICON = {
        waiting: 'iconoir-spark',
        approved: 'iconoir-check-circle',
      } as const;

      const NAV_ITEMS = [
        { key: 'tree', icon: 'iconoir-pine-tree' as const },
        { key: 'plan', icon: 'iconoir-list-select' as const },
        { key: 'files', icon: 'iconoir-folder' as const },
      ];

      export const ValidComponent = ({ open, status }: { open: boolean; status: 'waiting' | 'approved' }) => {
        const directId = open ? 'iconoir-nav-arrow-down' : 'iconoir-nav-arrow-right';
        const nestedId = open ? 'iconoir-check' : status === 'waiting' ? 'iconoir-spark' : 'iconoir-xmark';
        const cfg = { icon: 'iconoir-pin' };
        const { icon: pinAlias } = cfg;
        const fromLoop: React.ReactNode[] = [];
        for (const item of NAV_ITEMS) {
          fromLoop.push(<AsisIcon key={item.key} id={item.icon} />);
        }
        return (
          <div>
            <AsisIcon id="iconoir-send" />
            <AsisV2Icon id="iconoir-bell" />
            <CustomV2Icon id="iconoir-settings" />
            <AsisIcon id={directId} />
            <AsisIcon id={nestedId} />
            <AsisIcon id={STATUS_ICON[status] ?? 'iconoir-folder'} />
            <AsisIcon id={pinAlias} />
            {NAV_ITEMS.filter(Boolean).map((item) => <AsisIcon key={item.key} id={item.icon} />)}
            {NAV_ITEMS.map(({ icon, key }) => <AsisIcon key={key} id={icon} />)}
            {fromLoop}
            <svg data-asis-svg="chart" viewBox="0 0 100 40"><path d="M0 20 L100 20" /></svg>
            <svg aria-hidden="true"><use href="#iconoir-check" /></svg>
            <svg aria-hidden="true"><use href="#iconoir-bell" /></svg>
          </div>
        );
      };
    `;

    const report = scanIconoirIntegrity('fixture:valid-iconoir', validFixture, spriteAudit.symbolIds);
    expect(report.violations).toEqual([]);
    expect(report.checkedCalls).toBe(10);
    expect(report.verifiedIds.has('iconoir-bell')).toBe(true);
    expect(report.verifiedIds.has('iconoir-settings')).toBe(true);
    expect(report.verifiedIds.has('iconoir-send')).toBe(true);
  });

  test('fails on nonexistent icon id (AsisIcon, AsisV2Icon, alias, <use>), broken ternary/map/array, unknown prop (fail-closed), and raw inline SVG', () => {
    const invalidCases: Array<{ label: string; src: string; expectedKind: IconoirViolation['kind'] }> = [
      {
        label: 'direct nonexistent AsisIcon id',
        src: `const A = () => <AsisIcon id="iconoir-inexistente" />;`,
        expectedKind: 'unknown-icon-id',
      },
      {
        label: 'direct nonexistent AsisV2Icon id',
        src: `const A = () => <AsisV2Icon id="iconoir-inexistente" />;`,
        expectedKind: 'unknown-icon-id',
      },
      {
        label: 'aliased nonexistent AsisV2Icon id',
        src: `import { AsisV2Icon as LocalV2 } from './types'; const A = () => <LocalV2 id="iconoir-inexistente" />;`,
        expectedKind: 'unknown-icon-id',
      },
      {
        label: 'fail-closed on unknown AsisV2Icon prop',
        src: `const A = ({ propDesconocida }: { propDesconocida: any }) => <AsisV2Icon id={propDesconocida} />;`,
        expectedKind: 'unresolved-icon-id',
      },
      {
        label: 'broken branch in nested ternary',
        src: `const A = (a: boolean, b: boolean) => <AsisIcon id={a ? "iconoir-check" : b ? "iconoir-pin" : "iconoir-missing-branch"} />;`,
        expectedKind: 'unknown-icon-id',
      },
      {
        label: 'broken value in map',
        src: `const MAP = { ok: "iconoir-check", bad: "iconoir-nope" }; const A = (k: keyof typeof MAP) => <AsisIcon id={MAP[k]} />;`,
        expectedKind: 'unknown-icon-id',
      },
      {
        label: 'broken value in array of objects',
        src: `const ITEMS = [{ icon: "iconoir-folder" }, { icon: "iconoir-ghost" }]; const A = () => <>{ITEMS.map((it) => <AsisIcon id={it.icon} />)}</>;`,
        expectedKind: 'unknown-icon-id',
      },
      {
        label: 'fail-closed on unknown component prop',
        src: `const A = ({ propDesconocida }: { propDesconocida: any }) => <AsisIcon id={propDesconocida} />;`,
        expectedKind: 'unresolved-icon-id',
      },
      {
        label: 'fail-closed when parameter shadows module-level constant',
        src: `const iconId = "iconoir-check"; const A = ({ iconId }: { iconId: any }) => <AsisIcon id={iconId} />;`,
        expectedKind: 'unresolved-icon-id',
      },
      {
        label: 'fail-closed on dynamic function call',
        src: `const A = (getId: () => any) => <AsisIcon id={getId()} />;`,
        expectedKind: 'unresolved-icon-id',
      },
      {
        label: 'fail-closed on let reassignment to broken or dynamic icon',
        src: `const A = (flag: boolean, dyn: any) => { let id = "iconoir-check"; if (flag) id = dyn; return <AsisIcon id={id} />; };`,
        expectedKind: 'unresolved-icon-id',
      },
      {
        label: 'fail-closed on spread after id prop',
        src: `const A = (rest: any) => <AsisIcon id="iconoir-check" {...rest} />;`,
        expectedKind: 'unresolved-icon-id',
      },
      {
        label: 'hardcoded inline SVG icon without chart opt-in or <use>',
        src: `const A = () => <svg viewBox="0 0 24 24"><path d="M5 13L9 17L19 7" /></svg>;`,
        expectedKind: 'inline-svg-icon',
      },
      {
        label: 'inline <svg><use> referencing nonexistent sprite symbol',
        src: `const A = () => <svg><use href="#iconoir-inexistente" /></svg>;`,
        expectedKind: 'unknown-icon-id',
      },
      {
        label: 'inline <svg><use xlinkHref> referencing nonexistent sprite symbol',
        src: `const A = () => <svg><use xlinkHref="#iconoir-inexistente" /></svg>;`,
        expectedKind: 'unknown-icon-id',
      },
      {
        label: 'inline <svg><use> with unresolved dynamic template href (fail-closed)',
        src: 'const A = ({ unknownVar }: { unknownVar: string }) => <svg><use href={`#${unknownVar}`} /></svg>;',
        expectedKind: 'unresolved-icon-id',
      },
      {
        label: 'inline <svg><use> without leading # fragment',
        src: `const A = () => <svg><use href="iconoir-bell" /></svg>;`,
        expectedKind: 'unknown-icon-id',
      },
    ];

    for (const c of invalidCases) {
      const report = scanIconoirIntegrity(`fixture:${c.label}`, c.src, spriteAudit.symbolIds);
      expect(report.violations.length, `Expected violation for ${c.label}`).toBeGreaterThan(0);
      expect(
        report.violations.some((v) => v.kind === c.expectedKind),
        `Expected ${c.expectedKind} for ${c.label}, got ${JSON.stringify(report.violations)}`,
      ).toBe(true);
    }

    // Valid <AsisV2Icon id="iconoir-bell" /> and <svg><use href="#iconoir-bell" /></svg> pass cleanly.
    const validV2Report = scanIconoirIntegrity(
      'fixture:valid-v2-bell',
      `const A = () => <><AsisV2Icon id="iconoir-bell" /><svg><use href="#iconoir-bell" /></svg></>;`,
      spriteAudit.symbolIds,
    );
    expect(validV2Report.violations).toEqual([]);
    expect(validV2Report.checkedCalls).toBe(1);
    expect(validV2Report.verifiedIds.has('iconoir-bell')).toBe(true);
  });

  test('detects duplicate <symbol id> and S_sym !== S_type drift in synthetic AsisIconSprite fixtures', () => {
    const brokenSprite = `
      import React from 'react';
      export type AsisIconId = 'iconoir-a' | 'iconoir-missing-symbol';
      export const AsisIconSprite = () => (
        <svg>
          <symbol id="iconoir-a" />
          <symbol id="iconoir-a" />
          <symbol id="iconoir-extra-symbol" />
        </svg>
      );
    `;
    const audit = parseAsisIconSprite(brokenSprite);
    expect(audit.duplicateSymbols).toEqual(['iconoir-a']);
    expect(audit.missingInSprite).toEqual(['iconoir-missing-symbol']);
    expect(audit.missingInType).toEqual(['iconoir-extra-symbol']);
  });
});

describe('Asis Block 2 Real Repository Audit (AsisIconSprite.tsx + asis-v2/**/*.tsx)', () => {
  test('AsisIconSprite.tsx maintains an exact bijection S_sym === S_type with the required icons, zero duplicates and zero emojis', () => {
    const spriteSource = readFileSync(SPRITE_PATH, 'utf8');
    const audit = parseAsisIconSprite(spriteSource);

    expect(audit.symbolIds.size).toBeGreaterThanOrEqual(15);
    for (const icon of ['iconoir-bell', 'iconoir-menu', 'iconoir-trash']) {
      expect(audit.symbolIds.has(icon)).toBe(true);
      expect(audit.typeIds.has(icon)).toBe(true);
    }
    expect(audit.duplicateSymbols).toEqual([]);
    expect(audit.duplicateTypeIds).toEqual([]);
    expect(audit.missingInSprite).toEqual([]);
    expect(audit.missingInType).toEqual([]);
    expect(scanZeroEmojiViolations(relative(REPO_ROOT, SPRITE_PATH), spriteSource)).toEqual([]);
  });

  test('all non-test files in packages/editor/components/asis-v2/**/*.{ts,tsx} pass Zero-Emoji and all .tsx components pass 100% Iconoir guards with positive checked call counts', () => {
    const spriteAudit = parseAsisIconSprite(readFileSync(SPRITE_PATH, 'utf8'));
    const typeSource = readFileSync(join(ASIS_V2_DIR, 'types.ts'), 'utf8');
    expect(typeSource).toMatch(/export type AsisV2IconId = AsisIconId;/);
    const v2SourceFiles = collectNonTestSourceFiles(ASIS_V2_DIR);
    const relV2SourceFiles = v2SourceFiles.map((absPath) => relative(REPO_ROOT, absPath));
    const v2TsxFiles = collectNonTestTsxFiles(ASIS_V2_DIR);
    const relV2TsxFiles = v2TsxFiles.map((absPath) => relative(REPO_ROOT, absPath));

    expect(v2TsxFiles.length).toBeGreaterThanOrEqual(7);
    expect(relV2SourceFiles).toContain('packages/editor/components/asis-v2/types.ts');
    expect(relV2SourceFiles).toContain('packages/editor/components/asis-v2/index.ts');
    expect(relV2TsxFiles).toContain('packages/editor/components/asis-v2/AsisGateNotificationToast.tsx');
    expect(relV2TsxFiles).toContain('packages/editor/components/asis-v2/AsisActivePlansCard.tsx');

    const emojiViolations: EmojiViolation[] = [];
    for (const absPath of v2SourceFiles) {
      const relPath = relative(REPO_ROOT, absPath);
      const source = readFileSync(absPath, 'utf8');
      emojiViolations.push(...scanZeroEmojiViolations(relPath, source));
    }

    const iconViolations: IconoirViolation[] = [];
    const reportsByRelPath = new Map<string, IconoirScanReport>();
    let totalCheckedCalls = 0;

    for (const absPath of v2TsxFiles) {
      const relPath = relative(REPO_ROOT, absPath);
      const source = readFileSync(absPath, 'utf8');
      expect(source, relPath).not.toMatch(/<svg\b/);
      const options: Parameters<typeof scanIconoirIntegrity>[3] = {};
      if (absPath === join(ASIS_V2_DIR, 'AsisFloatingSidebar.tsx')) {
        // The transpiler erases types. Seed only the typed component's prop
        // binding, so defaults, reassignment and local shadowing are still audited.
        expect(source).toMatch(/interface AsisFloatingSidebarProps\s*\{[^}]*\bactivePlansIcon\?: AsisV2IconId;/);
        expect(source).toMatch(/const AsisFloatingSidebar: React\.FC<AsisFloatingSidebarProps> = \(/);
        options.typedIconProps = {
          component: 'AsisFloatingSidebar',
          props: new Map([['activePlansIcon', { kind: 'literals', values: spriteAudit.typeIds, unknown: false }]]),
        };
      }
      const report = scanIconoirIntegrity(relPath, source, spriteAudit.symbolIds, options);
      reportsByRelPath.set(relPath, report);
      totalCheckedCalls += report.checkedCalls;
      iconViolations.push(...report.violations);
    }

    expect(emojiViolations).toEqual([]);
    expect(iconViolations).toEqual([]);
    expect(totalCheckedCalls).toBeGreaterThanOrEqual(50);

    const toastReport = reportsByRelPath.get('packages/editor/components/asis-v2/AsisGateNotificationToast.tsx');
    expect(toastReport).toBeDefined();
    expect(toastReport!.checkedCalls).toBeGreaterThanOrEqual(3);
    expect(toastReport!.verifiedIds.has('iconoir-bell')).toBe(true);
  });
});

// ============================================================================
// 3. DOM + Fetch/SSE Harness & Block 2 Contract Smoke Tests (DOM_TESTS=1)
// ============================================================================

export class MockEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: MockEventSource[] = [];

  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readyState: number = MockEventSource.OPEN;
  readonly url: string;
  readonly withCredentials = false;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;

  private readonly listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  constructor(url: string | URL) {
    this.url = String(url);
    MockEventSource.instances.push(this);
  }

  static reset(): void {
    for (const instance of MockEventSource.instances) instance.close();
    MockEventSource.instances = [];
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (!listener) return;
    let bucket = this.listeners.get(type);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(type, bucket);
    }
    bucket.add(listener);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null): void {
    if (!listener) return;
    this.listeners.get(type)?.delete(listener);
  }

  dispatchEvent(event: Event): boolean {
    if (this.readyState === MockEventSource.CLOSED) return false;
    const bucket = this.listeners.get(event.type);
    if (bucket) {
      for (const listener of [...bucket]) {
        if (typeof listener === 'function') listener(event);
        else listener.handleEvent(event);
      }
    }
    if (event.type === 'message' && this.onmessage) {
      this.onmessage(event as MessageEvent);
    }
    return true;
  }

  emit(eventName: string, data: unknown): void {
    if (this.readyState === MockEventSource.CLOSED) return;
    const payload = typeof data === 'string' ? data : JSON.stringify(data);
    const event = new MessageEvent(eventName, { data: payload });
    this.dispatchEvent(event);
  }

  close(): void {
    this.readyState = MockEventSource.CLOSED;
  }
}

export interface PlannerApiMockCall {
  method: string;
  path: string;
  query: string;
  body?: unknown;
}

export interface PlannerApiMockController {
  fetch: typeof fetch;
  calls: PlannerApiMockCall[];
  emitSse(eventName: string, data: unknown): void;
  bumpPlanVersion(
    planId: string,
    nextMarkdown: string,
    options?: { silent?: boolean },
  ): { plan: PlanRecord; gate: GateRecord; round: PlanRoundRecord };
  getPlanState(planId: string): PlanRecord | undefined;
}

export function createPlannerApiMock(withRoundFeedback = false): PlannerApiMockController {
  const calls: PlannerApiMockCall[] = [];
  const now = '2026-11-27T14:00:00.000Z';

  const alphaRoot = '/sandbox/repo-alpha';
  const betaRoot = '/sandbox/repo-beta';

  const plans = new Map<string, PlanRecord>([
    [
      'pln_alpha_bloque1',
      {
        id: 'pln_alpha_bloque1',
        projectId: 'prj_alpha00000000001',
        projectName: 'repo-alpha',
        canonicalRoot: alphaRoot,
        allowedRoot: alphaRoot,
        title: '🐙 Bloque 1',
        pinned: true,
        status: 'waiting',
        version: 1,
        contentSha256: 'a'.repeat(64),
        identitySource: 'dedicated-path',
        relativePath: '.asis/plan-bloque-1.md',
        threadBindings: ['codex:thread-alpha-1'],
        activeGateId: 'gate_alpha_1',
        agentMeta: { provider: 'codex', threadId: 'thread-alpha-1', branch: 'feat/bloque-1' },
        createdAt: now,
        updatedAt: now,
      },
    ],
    [
      'pln_alpha_feedcolors',
      {
        id: 'pln_alpha_feedcolors',
        projectId: 'prj_alpha00000000001',
        projectName: 'repo-alpha',
        canonicalRoot: alphaRoot,
        allowedRoot: alphaRoot,
        title: '🧬 feedcolors-',
        pinned: false,
        status: 'waiting',
        version: 1,
        contentSha256: 'b'.repeat(64),
        identitySource: 'dedicated-path',
        relativePath: '.asis/plan-feedcolors.md',
        threadBindings: ['claude:thread-alpha-2'],
        activeGateId: 'gate_alpha_2',
        agentMeta: { provider: 'claude', threadId: 'thread-alpha-2', branch: 'feat/feedcolors' },
        createdAt: now,
        updatedAt: now,
      },
    ],
    [
      'pln_beta_arch',
      {
        id: 'pln_beta_arch',
        projectId: 'prj_beta000000000002',
        projectName: 'repo-beta',
        canonicalRoot: betaRoot,
        allowedRoot: betaRoot,
        title: 'Arquitectura Beta',
        pinned: false,
        status: 'approved',
        version: 2,
        contentSha256: 'c'.repeat(64),
        identitySource: 'dedicated-path',
        relativePath: '.asis/plan-beta.md',
        threadBindings: ['codex:thread-beta-1'],
        activeGateId: null,
        agentMeta: { provider: 'codex', threadId: 'thread-beta-1', branch: 'main' },
        createdAt: now,
        updatedAt: now,
      },
    ],
  ]);

  const rounds = new Map<string, PlanRoundRecord[]>([
    [
      'pln_alpha_bloque1',
      [
        {
          version: 1,
          content: '# 🐙 Bloque 1\n\nMotor unificado + SSE en vivo.\n',
          contentSha256: 'a'.repeat(64),
          createdAt: now,
        },
      ],
    ],
    [
      'pln_alpha_feedcolors',
      [
        {
          version: 1,
          content: '# 🧬 feedcolors-\n\nTokens de color para timeline y diff.\n',
          contentSha256: 'b'.repeat(64),
          createdAt: now,
        },
      ],
    ],
    [
      'pln_beta_arch',
      [
        {
          version: 1,
          content: '# Arquitectura Beta (v1)\n\nBorrador inicial.\n',
          contentSha256: 'd'.repeat(64),
          createdAt: now,
        },
        {
          version: 2,
          content: '# Arquitectura Beta (v2)\n\nPlan consolidado y aprobado.\n',
          contentSha256: 'c'.repeat(64),
          createdAt: now,
          appliedFeedbackRef: 'gate_beta_1',
        },
      ],
    ],
  ]);

  const gates = new Map<string, GateRecord>([
    [
      'gate_alpha_1',
      { gateId: 'gate_alpha_1', planId: 'pln_alpha_bloque1', version: 1, status: 'waiting', createdAt: now },
    ],
    [
      'gate_alpha_2',
      { gateId: 'gate_alpha_2', planId: 'pln_alpha_feedcolors', version: 1, status: 'waiting', createdAt: now },
    ],
  ]);

  const emitSse = (eventName: string, data: unknown): void => {
    for (const es of MockEventSource.instances) {
      if (es.readyState !== MockEventSource.CLOSED && es.url.includes('/api/planner/events')) {
        es.emit(eventName, data);
      }
    }
  };

  const buildProjects = (): PlannerProject[] => {
    const byId = new Map<string, PlannerProject>();
    for (const plan of plans.values()) {
      const existing = byId.get(plan.projectId);
      if (!existing) {
        byId.set(plan.projectId, {
          id: plan.projectId,
          name: plan.projectName,
          canonicalRoot: plan.canonicalRoot,
          updatedAt: plan.updatedAt,
          planCount: 1,
          waitingCount: plan.status === 'waiting' ? 1 : 0,
        });
      } else {
        existing.planCount += 1;
        if (plan.status === 'waiting') existing.waitingCount += 1;
      }
    }
    return [...byId.values()];
  };

  let gateSeq = 10;

  const bumpPlanVersion = (planId: string, nextMarkdown: string, options: { silent?: boolean } = {}) => {
    const plan = plans.get(planId);
    if (!plan) throw new Error(`Unknown mock planId: ${planId}`);
    const nextVersion = plan.version + 1;
    const ts = new Date().toISOString();
    const round: PlanRoundRecord = {
      version: nextVersion,
      content: nextMarkdown,
      contentSha256: `${nextVersion}`.repeat(64).slice(0, 64),
      createdAt: ts,
    };
    const list = rounds.get(planId) ?? [];
    list.push(round);
    rounds.set(planId, list);

    const gateId = `gate_${planId}_v${nextVersion}_${++gateSeq}`;
    const gate: GateRecord = {
      gateId,
      planId,
      version: nextVersion,
      status: 'waiting',
      createdAt: ts,
      agentMeta: plan.agentMeta,
    };
    gates.set(gateId, gate);

    const updatedPlan: PlanRecord = {
      ...plan,
      version: nextVersion,
      status: 'waiting',
      contentSha256: round.contentSha256,
      activeGateId: gateId,
      updatedAt: ts,
    };
    plans.set(planId, updatedPlan);

    if (!options.silent) {
      emitSse('plan.upserted', { type: 'plan.upserted', plan: updatedPlan, isNewVersion: true, timestamp: ts });
      emitSse('gate.opened', { type: 'gate.opened', gate, plan: updatedPlan, timestamp: ts });
    }
    return { plan: updatedPlan, gate, round };
  };

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = input instanceof Request ? input.url : String(input);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const url = new URL(rawUrl, 'http://127.0.0.1:19480');

    let parsedBody: unknown;
    if (typeof init?.body === 'string') {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    }
    calls.push({ method, path: url.pathname, query: url.search, body: parsedBody });

    if (method === 'GET' && url.pathname === '/api/planner/health') {
      const openGates = [...gates.values()].filter((g) => g.status === 'waiting').length;
      const sseClients = MockEventSource.instances.filter((es) => es.readyState !== MockEventSource.CLOSED).length;
      return Response.json({ ok: true, mode: 'unified', port: 19480, pid: process.pid, plannerVersion: 1, sseClients, openGates });
    }

    if (method === 'GET' && url.pathname === '/api/planner/projects') {
      return Response.json({ projects: buildProjects() });
    }

    if (method === 'GET' && url.pathname === '/api/planner/plans') {
      const projectId = url.searchParams.get('projectId');
      const status = url.searchParams.get('status') as PlanStatus | null;
      const filtered = [...plans.values()].filter(
        (p) => (!projectId || p.projectId === projectId) && (!status || p.status === status),
      );
      return Response.json({ plans: filtered });
    }

    const planMatch = /^\/api\/planner\/plans\/([^/]+)$/.exec(url.pathname);
    if (planMatch) {
      const planId = decodeURIComponent(planMatch[1]!);
      const plan = plans.get(planId);
      if (!plan) return Response.json({ error: 'plan_not_found' }, { status: 404 });
      if (method === 'GET') {
        const planRounds = rounds.get(planId) ?? [];
        const currentRound = planRounds[planRounds.length - 1]!;
        const summaries = planRounds.map(({ content: _omit, ...meta }) => meta);
        return Response.json({ plan, currentRound, rounds: summaries,
          ...(withRoundFeedback ? {
            roundSnapshots: planRounds.map(r => ({ version: r.version, plan: r.content, round: r.version > 1 ? r.version - 1 : null })),
            feedbackHistory: [{ id: 'f1', version: 1, feedback: 'Improve the engine', annotations: [{ id: 'a1', type: 'COMMENT', originalText: 'Motor unificado', text: 'Improve the engine' }] }, { id: 'f2', version: 2, feedback: 'Add clarity' }],
          } : {}),
        });
      }
      if (method === 'DELETE') {
        plans.delete(planId);
        rounds.delete(planId);
        if (plan.activeGateId) gates.delete(plan.activeGateId);
        emitSse('plan.deleted', { type: 'plan.deleted', planId, plan, timestamp: now });
        return Response.json({ ok: true, planId, plan });
      }
      if (method === 'PATCH') {
        const patch = (parsedBody ?? {}) as Partial<Pick<PlanRecord, 'title' | 'pinned' | 'status'>>;
        const updated: PlanRecord = {
          ...plan,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          updatedAt: new Date().toISOString(),
        };
        plans.set(planId, updated);
        emitSse('plan.updated', { type: 'plan.updated', plan: updated, timestamp: updated.updatedAt });
        return Response.json({ plan: updated });
      }
    }

    const roundMatch = /^\/api\/planner\/plans\/([^/]+)\/rounds\/(\d+)$/.exec(url.pathname);
    if (method === 'GET' && roundMatch) {
      const planId = decodeURIComponent(roundMatch[1]!);
      const ver = Number(roundMatch[2]!);
      const round = (rounds.get(planId) ?? []).find((r) => r.version === ver);
      return round ? Response.json({ round }) : Response.json({ error: 'round_not_found' }, { status: 404 });
    }

    const decisionMatch = /^\/api\/planner\/gates\/([^/]+)\/decision$/.exec(url.pathname);
    if (method === 'POST' && decisionMatch) {
      const gateId = decodeURIComponent(decisionMatch[1]!);
      const gate = gates.get(gateId);
      if (!gate) return Response.json({ error: 'gate_not_found' }, { status: 404 });
      if (gate.status !== 'waiting') {
        return Response.json({ error: 'gate_closed', status: gate.status }, { status: 409 });
      }
      const payload = (parsedBody ?? {}) as { expectedVersion?: number; approved?: boolean };
      const plan = plans.get(gate.planId)!;
      const planRounds = rounds.get(gate.planId) ?? [];
      const currentRound = planRounds[planRounds.length - 1]!;

      if (payload.expectedVersion !== plan.version) {
        return Response.json(
          {
            error: 'version_conflict',
            expectedVersion: payload.expectedVersion,
            currentVersion: plan.version,
            plan,
            currentRound,
          },
          { status: 409 },
        );
      }

      const ts = new Date().toISOString();
      const resolvedGate: GateRecord = {
        ...gate,
        status: payload.approved ? 'approved' : 'feedback',
        resolvedAt: ts,
      };
      gates.set(gateId, resolvedGate);

      const updatedPlan: PlanRecord = {
        ...plan,
        status: payload.approved ? 'approved' : 'active',
        activeGateId: null,
        updatedAt: ts,
      };
      plans.set(plan.id, updatedPlan);
      emitSse('gate.resolved', { type: 'gate.resolved', gate: resolvedGate, plan: updatedPlan, timestamp: ts });

      return Response.json({
        ok: true,
        gateId,
        planId: updatedPlan.id,
        version: payload.expectedVersion,
        approved: Boolean(payload.approved),
        plan: updatedPlan,
      });
    }

    return Response.json({ error: 'not_found' }, { status: 404 });
  }) as typeof fetch;

  return {
    fetch: mockFetch,
    calls,
    emitSse,
    bumpPlanVersion,
    getPlanState: (planId) => plans.get(planId),
  };
}

const originalFetchDesc = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
const originalEventSourceDesc = Object.getOwnPropertyDescriptor(globalThis, 'EventSource');

function definePlannerGlobal(key: 'fetch' | 'EventSource', value: unknown): void {
  Object.defineProperty(globalThis, key, {
    value,
    writable: true,
    configurable: true,
    enumerable: true,
  });
}

function restoreGlobalDescriptor(key: 'fetch' | 'EventSource', desc: PropertyDescriptor | undefined): void {
  if (desc) {
    Object.defineProperty(globalThis, key, desc);
  } else {
    delete (globalThis as Record<string, unknown>)[key];
  }
}

function restorePlannerGlobals(): void {
  restoreGlobalDescriptor('fetch', originalFetchDesc);
  restoreGlobalDescriptor('EventSource', originalEventSourceDesc);
}

describe('Asis Block 2 DOM & Planner Contract Harness (DOM_TESTS=1)', () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    MockEventSource.reset();
    restorePlannerGlobals();
    clearUnifiedDraftStorage();
  });

  afterAll(() => {
    restorePlannerGlobals();
    clearUnifiedDraftStorage();
  });

  test.skipIf(!hasDom)('round feedback opens only from the explicit pill via click or keyboard and leaves highlighted text purely visual', async () => {
    const before = 'Keep **alpha** and old phrase.\n\nOld sentence.\n\n> Quoted old claim.\n\nRemove this.\n\nKeep trailing.';
    const markdown = 'Keep **alpha** and **new phrase**.\n\nNew sentence.\n\n> Quoted revised claim.\n\nKeep trailing.\n\nAdded without note.';
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    await act(async () => root!.render(<Viewer blocks={parseMarkdownToBlocks(markdown)} markdown={markdown} annotations={[]} onAddAnnotation={() => {}} onSelectAnnotation={() => {}} selectedAnnotationId={null} mode="comment" inputMethod="drag" taterMode={false} stickyActions={false} disableCodePathValidation roundSnapshots={[{ version: 1, plan: before }, { version: 2, plan: markdown, round: 1 }]} roundFeedbackHistory={[{ id: 'f', version: 1, feedback: 'Fallback round note', annotations: [{ id: 'a', type: 'COMMENT', originalText: 'old phrase', text: 'Clarify inline phrase' }, { id: 'b', type: 'COMMENT', originalText: 'Old sentence.', text: 'Change it' }, { id: 'q', type: 'COMMENT', originalText: 'old claim', text: 'Tighten quote' }, { id: 'd', type: 'DELETION', originalText: 'Remove this.' }] }]} />));
    expect(host.querySelector('[data-asis-round-why-card]')).toBeNull();
    expect(host.querySelector('[data-asis-round-interactive]')).toBeNull();

    // Highlighted text (inline + mixed bold + blockquote) stays purely visual.
    const inlineHl = host.querySelector<HTMLElement>('.asis-round-hl.asis-round-r1')!;
    expect(inlineHl.getAttribute('role')).toBeNull();
    expect(inlineHl.getAttribute('tabindex')).toBeNull();
    const boldInsideHl = inlineHl.querySelector<HTMLElement>('strong')!;
    expect(boldInsideHl.textContent).toBe('new phrase');
    await act(async () => boldInsideHl.click());
    expect(host.querySelector('[data-asis-round-why-card]')).toBeNull();

    const quote = host.querySelector<HTMLElement>('blockquote')!;
    expect(quote.getAttribute('role')).toBeNull();
    expect(quote.getAttribute('tabindex')).toBeNull();
    const quoteHl = quote.querySelector<HTMLElement>('.asis-round-hl.asis-round-r1')!;
    expect(quoteHl.getAttribute('role')).toBeNull();
    await act(async () => quoteHl.click());
    expect(host.querySelector('[data-asis-round-why-card]')).toBeNull();

    // Added paragraph without exact annotation has a decorative badge, never an interactive pill.
    const addedParagraph = [...host.querySelectorAll<HTMLElement>('p.asis-round-block')].find(p => p.textContent?.includes('Added without note.'))!;
    expect(addedParagraph).toBeDefined();
    expect(addedParagraph.getAttribute('role')).toBeNull();
    expect(addedParagraph.querySelector('button[data-asis-round-trigger]')).toBeNull();
    expect(addedParagraph.querySelector('span.asis-round-block-badge')?.getAttribute('aria-hidden')).toBe('true');

    // Explicit inline pill toggles via keyboard (Enter / Space) and click, and closes with Escape.
    const inlinePill = inlineHl.querySelector<HTMLButtonElement>('button[data-asis-round-trigger="1"]')!;
    expect(inlinePill).not.toBeNull();
    expect(inlinePill.hasAttribute('data-pinpoint-ignore')).toBe(true);
    expect(inlinePill.classList.contains('annotation-exclude')).toBe(true);
    expect(inlinePill.getAttribute('aria-expanded')).toBe('false');

    await act(async () => inlinePill.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(inlinePill.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[data-asis-round-why-card]')?.textContent).toContain('Clarify inline phrase');
    const repeatEnter = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
    await act(async () => { inlinePill.dispatchEvent(repeatEnter); });
    expect(repeatEnter.defaultPrevented).toBe(true);
    expect(inlinePill.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[data-asis-round-why-card]')).not.toBeNull();
    await act(async () => inlinePill.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })));
    expect(inlinePill.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('[data-asis-round-why-card]')).toBeNull();
    const repeatSpace = new KeyboardEvent('keydown', { key: ' ', repeat: true, bubbles: true, cancelable: true });
    await act(async () => { inlinePill.dispatchEvent(repeatSpace); });
    expect(repeatSpace.defaultPrevented).toBe(true);
    expect(inlinePill.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('[data-asis-round-why-card]')).toBeNull();

    // Blockquote explicit pill opens its exact why card.
    const quotePill = quoteHl.querySelector<HTMLButtonElement>('button[data-asis-round-trigger="1"]')!;
    expect(quotePill).not.toBeNull();
    await act(async () => quotePill.click());
    expect(host.querySelector('[data-asis-round-why-card]')?.textContent).toContain('Tighten quote');
    await act(async () => quotePill.click());
    expect(host.querySelector('[data-asis-round-why-card]')).toBeNull();

    // Second paragraph pill opens, verifies no strikethrough, and closes with Escape.
    const sentenceParagraph = [...host.querySelectorAll<HTMLElement>('p')].find(p => p.textContent?.includes('sentence.'))!;
    const sentencePill = sentenceParagraph.querySelector<HTMLButtonElement>('button[data-asis-round-trigger="1"]')!;
    await act(async () => sentencePill.click());
    expect(host.querySelector('[data-asis-round-why-card]')?.textContent).toContain('Change it');
    expect(host.querySelector('[data-asis-round-why-card]')?.textContent).toContain('Old sentence.');
    expect(window.getComputedStyle(host.querySelector('[data-asis-round-why-card]')!).textDecorationLine).not.toContain('line-through');
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(host.querySelector('[data-asis-round-why-card]')).toBeNull();

    await act(async () => host!.querySelector<HTMLElement>('[data-asis-round-removed-chip]')!.click());
    expect(host.querySelector('[data-asis-round-why-card]')?.textContent).toContain('Remove this.');
    expect(host.querySelector('del')).toBeNull();
    await act(async () => host!.querySelector<HTMLElement>('[data-round-filter="clean"]')!.click());
    expect(host.querySelector('[data-asis-round-why-card]')).toBeNull();
    expect(host.querySelector('[data-asis-round-removed-chip]')).toBeNull();
    expect(host.querySelector('button[data-asis-round-trigger]')).toBeNull();
  });

  test.skipIf(!hasDom)('mixed inline rounds only make pills interactive when exact feedback exists for that round', async () => {
    const v1 = 'Keep old-alpha and old-beta steady.';
    const v2 = 'Keep new-alpha and old-beta steady.';
    const v3 = 'Keep new-alpha and new-beta steady.';
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    await act(async () => root!.render(<Viewer blocks={parseMarkdownToBlocks(v3)} markdown={v3} annotations={[]} onAddAnnotation={() => {}} onSelectAnnotation={() => {}} selectedAnnotationId={null} mode="comment" inputMethod="drag" taterMode={false} stickyActions={false} disableCodePathValidation roundSnapshots={[{ version: 1, plan: v1 }, { version: 2, plan: v2, round: 1 }, { version: 3, plan: v3, round: 2 }]} roundFeedbackHistory={[{ id: 'f1', version: 1, feedback: '', annotations: [{ id: 'a1', type: 'COMMENT', originalText: 'old-alpha', text: 'Update alpha' }] }, { id: 'f2', version: 2, feedback: 'Unmatched round note' }]} />));
    expect(host.querySelector('button[data-asis-round-trigger="1"]')).not.toBeNull();
    expect(host.querySelector('button[data-asis-round-trigger="2"]')).toBeNull();
    expect(host.querySelector('.asis-round-hl.asis-round-r2 > sup.asis-round-badge')).not.toBeNull();
  });

  test.skipIf(!hasDom)('a deletion-only round groups removed points and clean mode hides them', async () => {
    const before = 'Keep this.\n\nRemove first.\n\nRemove second.';
    const markdown = 'Keep this.';
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    await act(async () => root!.render(<Viewer blocks={parseMarkdownToBlocks(markdown)} markdown={markdown} annotations={[]} onAddAnnotation={() => {}} onSelectAnnotation={() => {}} selectedAnnotationId={null} mode="comment" inputMethod="drag" taterMode={false} stickyActions={false} disableCodePathValidation roundSnapshots={[{ version: 1, plan: before }, { version: 2, plan: markdown, round: 1 }]} roundFeedbackHistory={[{ id: 'f', version: 1, feedback: '', annotations: [{ id: 'a', type: 'DELETION', originalText: 'Remove first.' }, { id: 'b', type: 'DELETION', originalText: 'Remove second.' }] }]} />));
    expect([...host.querySelectorAll('[data-asis-round-filter-bar] button')].map(b => b.textContent?.trim())).toEqual(['Todas', 'R1', 'Limpia']);
    const chips = host.querySelectorAll<HTMLElement>('[data-asis-round-removed-chip]');
    expect(chips).toHaveLength(1);
    expect(chips[0].textContent).toContain('2 puntos retirados en R1');
    await act(async () => chips[0].click());
    expect(host.querySelector('[data-asis-round-why-card]')?.textContent).toContain('Remove first.');
    expect(host.querySelector('[data-asis-round-why-card]')?.textContent).toContain('Remove second.');
    await act(async () => host!.querySelector<HTMLElement>('[data-round-filter="clean"]')!.click());
    expect(host.querySelector('[data-asis-round-removed-chip]')).toBeNull();
  });

  test.skipIf(!hasDom)('a highlighted code block opens its exact feedback below the block only from its pill', async () => {
    const before = '```ts\nconst old = 1;\n```';
    const markdown = '```ts\nconst newer = 1;\n```';
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    await act(async () => root!.render(<Viewer blocks={parseMarkdownToBlocks(markdown)} markdown={markdown} annotations={[]} onAddAnnotation={() => {}} onSelectAnnotation={() => {}} selectedAnnotationId={null} mode="comment" inputMethod="drag" taterMode={false} stickyActions={false} disableCodePathValidation roundSnapshots={[{ version: 1, plan: before }, { version: 2, plan: markdown, round: 1 }]} roundFeedbackHistory={[{ id: 'code', version: 1, feedback: '', annotations: [{ id: 'c1', type: 'COMMENT', originalText: 'const old = 1;', text: 'Rename the variable' }] }]} />));
    const block = host.querySelector<HTMLElement>('.asis-round-block');
    expect(block).not.toBeNull();
    expect(block!.getAttribute('role')).toBeNull();
    await act(async () => block!.click());
    expect(host.querySelector('[data-asis-round-why-card]')).toBeNull();
    const pill = block!.querySelector<HTMLButtonElement>('button[data-asis-round-trigger="1"]')!;
    expect(pill).not.toBeNull();
    await act(async () => pill.click());
    expect(block!.nextElementSibling?.getAttribute('data-asis-round-why-card')).toBe('true');
    expect(block!.nextElementSibling?.textContent).toContain('Rename the variable');
  });

  test.skipIf(!hasDom)('unmatched highlighted blocks and global notes never open a massive round feedback card', async () => {
    const before = 'Keep this.\n\nOld sentence.\n\nUnmatched old text.';
    const markdown = 'Keep this.\n\nNew sentence.\n\nUnmatched new text.\n\nAdded paragraph in R1.';
    host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
    await act(async () => root!.render(
      <Viewer
        blocks={parseMarkdownToBlocks(markdown)}
        markdown={markdown}
        annotations={[]}
        onAddAnnotation={() => {}}
        onSelectAnnotation={() => {}}
        selectedAnnotationId={null}
        mode="comment"
        inputMethod="drag"
        taterMode={false}
        stickyActions={false}
        disableCodePathValidation
        roundSnapshots={[{ version: 1, plan: before }, { version: 2, plan: markdown, round: 1 }]}
        roundFeedbackHistory={[{
          id: 'f1',
          version: 1,
          feedback: 'Global summary across 15 notes',
          annotations: [
            { id: 'c1', type: 'COMMENT', originalText: 'Old sentence.', text: 'Clarify this line' },
            { id: 'g1', type: 'GLOBAL_COMMENT', text: 'Global comment for whole plan' },
          ],
        }]}
      />,
    ));
    const triggers = [...host.querySelectorAll<HTMLButtonElement>('button[data-asis-round-trigger]')];
    expect(triggers).toHaveLength(1);
    expect(triggers[0]!.closest('[data-block-id]')?.textContent).toContain('New');
    const unmatchedHighlight = [...host.querySelectorAll<HTMLElement>('.asis-round-hl')].find(el => el.textContent?.includes('new'));
    expect(unmatchedHighlight).toBeDefined();
    expect(unmatchedHighlight?.closest('[data-block-id]')?.querySelector('button[data-asis-round-trigger]')).toBeNull();
    const addedBlock = [...host.querySelectorAll<HTMLElement>('.asis-round-block')].find(el => el.textContent?.includes('Added paragraph in R1.'));
    expect(addedBlock).toBeDefined();
    expect(addedBlock?.querySelector('button[data-asis-round-trigger]')).toBeNull();
    await act(async () => unmatchedHighlight!.click());
    await act(async () => addedBlock!.click());
    expect(host.querySelector('[data-asis-round-why-card]')).toBeNull();
    await act(async () => triggers[0]!.click());
    const card = host.querySelector('[data-asis-round-why-card]');
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain('Ronda 1 · v1 -> v2');
    expect(card!.textContent).toContain('Clarify this line');
    expect(card!.textContent).not.toContain('Feedback de la ronda');
    expect(card!.textContent).not.toContain('Global comment for whole plan');
  });

  test.skipIf(!hasDom)(
    'mounts AsisIconSprite + AsisIcon with all symbols while rendering user-data emojis (🐙 Bloque 1, 🧬 feedcolors-) intact',
    async () => {
      const spriteAudit = parseAsisIconSprite(readFileSync(SPRITE_PATH, 'utf8'));
      const sampleIds: AsisIconId[] = ['iconoir-pine-tree', 'iconoir-check-circle', 'iconoir-folder'];

      host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);

      await act(async () => {
        root!.render(
          <div data-testid="block2-stage">
            <AsisIconSprite />
            <ul data-testid="plan-list">
              <li data-plan="alpha-1">
                <AsisIcon id={sampleIds[0]!} />
                <span className="plan-title">🐙 Bloque 1</span>
              </li>
              <li data-plan="alpha-2">
                <AsisIcon id={sampleIds[1]!} />
                <span className="plan-title">🧬 feedcolors-</span>
              </li>
              <li data-plan="beta-1">
                <AsisIcon id={sampleIds[2]!} />
                <span className="plan-title">Arquitectura Beta</span>
              </li>
            </ul>
          </div>,
        );
      });

      const renderedSymbols = [...host.querySelectorAll('svg.iconoir-sprite symbol')].map((el) => el.getAttribute('id'));
      expect(renderedSymbols.length).toBe(spriteAudit.symbolIds.size);
      for (const expectedId of spriteAudit.symbolIds) {
        expect(renderedSymbols).toContain(expectedId);
      }

      const useHrefs = [...host.querySelectorAll('ul[data-testid="plan-list"] svg use')].map((el) => el.getAttribute('href'));
      expect(useHrefs).toEqual(sampleIds.map((id) => `#${id}`));

      const titles = [...host.querySelectorAll('.plan-title')].map((el) => el.textContent);
      expect(titles).toEqual(['🐙 Bloque 1', '🧬 feedcolors-', 'Arquitectura Beta']);
    },
  );

  test.skipIf(!hasDom)(
    'validates Block 2 /api/planner/* contract: waiting vs approved separation, 409 version_conflict -> reload v2 -> approve 200, and SSE lifecycle',
    async () => {
      const api = createPlannerApiMock();
      definePlannerGlobal('fetch', api.fetch);
      definePlannerGlobal('EventSource', MockEventSource);

      const receivedEvents: Array<{ type: string; payload: any }> = [];
      const es = new EventSource('/api/planner/events');
      for (const name of ['ready', 'plan.upserted', 'gate.opened', 'gate.resolved']) {
        es.addEventListener(name, (evt) => {
          receivedEvents.push({ type: name, payload: JSON.parse((evt as MessageEvent).data) });
        });
      }

      // Emit SSE ready event
      api.emitSse('ready', { ok: true, plannerVersion: 1, timestamp: new Date().toISOString() });
      expect(receivedEvents.map((e) => e.type)).toEqual(['ready']);

      // Verify 2 projects and 3 plans with waiting vs approved separation
      const projectsRes = await fetch('/api/planner/projects');
      const { projects } = (await projectsRes.json()) as { projects: PlannerProject[] };
      expect(projects).toHaveLength(2);

      const waitingRes = await fetch('/api/planner/plans?status=waiting');
      const { plans: waitingPlans } = (await waitingRes.json()) as { plans: PlanRecord[] };
      expect(waitingPlans.map((p) => p.title)).toEqual(['🐙 Bloque 1', '🧬 feedcolors-']);

      const approvedRes = await fetch('/api/planner/plans?status=approved');
      const { plans: approvedPlans } = (await approvedRes.json()) as { plans: PlanRecord[] };
      expect(approvedPlans.map((p) => p.title)).toEqual(['Arquitectura Beta']);

      // Simulate agent pushing v2 on pln_alpha_bloque1 while UI still holds v1
      const { gate: gateV2 } = api.bumpPlanVersion('pln_alpha_bloque1', '# 🐙 Bloque 1 (v2)\n\nActualizado por agente.\n');
      expect(receivedEvents.map((e) => e.type)).toEqual(['ready', 'plan.upserted', 'gate.opened']);

      // Stale UI sends decision with expectedVersion: 1 -> 409 version_conflict
      const conflictRes = await fetch(`/api/planner/gates/${gateV2.gateId}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedVersion: 1, approved: true }),
      });
      expect(conflictRes.status).toBe(409);
      const conflictBody = (await conflictRes.json()) as {
        error: string;
        expectedVersion: number;
        currentVersion: number;
        plan: PlanRecord;
        currentRound: PlanRoundRecord;
      };
      expect(conflictBody.error).toBe('version_conflict');
      expect(conflictBody.expectedVersion).toBe(1);
      expect(conflictBody.currentVersion).toBe(2);
      expect(conflictBody.plan.id).toBe('pln_alpha_bloque1');
      expect(conflictBody.currentRound.version).toBe(2);

      // UI reloads plan v2
      const reloadRes = await fetch('/api/planner/plans/pln_alpha_bloque1');
      expect(reloadRes.status).toBe(200);
      const reloaded = (await reloadRes.json()) as { plan: PlanRecord; currentRound: PlanRoundRecord; rounds: Array<Omit<PlanRoundRecord, 'content'>> };
      expect(reloaded.plan.version).toBe(2);
      expect(reloaded.currentRound.content).toContain('Actualizado por agente.');
      expect(reloaded.rounds).toHaveLength(2);
      expect('content' in reloaded.rounds[0]!).toBe(false);

      // UI retries decision with expectedVersion: 2 -> 200 OK + SSE gate.resolved
      const approveRes = await fetch(`/api/planner/gates/${gateV2.gateId}/decision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedVersion: 2, approved: true }),
      });
      expect(approveRes.status).toBe(200);
      const approveBody = (await approveRes.json()) as { ok: boolean; approved: boolean; version: number; plan: PlanRecord };
      expect(approveBody.ok).toBe(true);
      expect(approveBody.approved).toBe(true);
      expect(approveBody.version).toBe(2);
      expect(approveBody.plan.status).toBe('approved');
      expect(receivedEvents.map((e) => e.type)).toEqual(['ready', 'plan.upserted', 'gate.opened', 'gate.resolved']);

      es.close();
    },
  );
});

// ============================================================================
// 4. Real F1 + F2 End-to-End DOM Integration Suite (DOM_TESTS=1)
// ============================================================================

const CHAPTER_BLOCKS: Block[] = [
  { id: 'sec-1', type: 'heading', level: 1, content: '🐙 Bloque 1 — Motor Unificado', order: 0, startLine: 1 },
  { id: 'sec-2', type: 'heading', level: 2, content: 'Arquitectura SSE', order: 1, startLine: 4 },
  { id: 'sec-3', type: 'heading', level: 3, content: 'Lease y 409', order: 2, startLine: 9 },
  { id: 'sec-4', type: 'heading', level: 2, content: 'Validación Canaria', order: 3, startLine: 15 },
];

async function settleDom(): Promise<void> {
  await act(async () => {
    await new Promise((resolveFn) => setTimeout(resolveFn, 0));
  });
}

async function waitForCondition(predicate: () => boolean, label: string, timeoutMs = 1500): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (predicate()) return;
    await settleDom();
  }
  throw new Error(`Timed out waiting for condition: ${label}`);
}

async function setInputText(input: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  const proto =
    input instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function dispatchPointerEvent(
  target: EventTarget,
  type: string,
  init: { clientX?: number; clientY?: number; button?: number; pointerId?: number },
): void {
  const EventCtor = typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
  const event = new EventCtor(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
  });
  Object.defineProperty(event, 'pointerId', {
    value: init.pointerId ?? 1,
    configurable: true,
  });
  target.dispatchEvent(event);
}

function collectChromeTextWithoutUserTitles(container: HTMLElement): string {
  const clone = container.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[data-asis-user-title="true"]').forEach((el) => el.remove());
  return clone.textContent ?? '';
}

interface UnifiedBlock2WorkbenchProps {
  onQuickComment?: (planId: string, text: string) => void;
  onChapterNavigate?: (blockId: string) => void;
  initialSettings?: Partial<AsisV2SettingsState>;
}

const UnifiedBlock2Workbench: React.FC<UnifiedBlock2WorkbenchProps> = ({
  onQuickComment,
  onChapterNavigate,
  initialSettings,
}) => {
  const planner = useAsisPlanner({ enabled: true });
  const [activeView, setActiveView] = useState<AsisV2ViewId>('plan');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settings, setSettings] = useState<AsisV2SettingsState>({
    ...DEFAULT_ASIS_V2_SETTINGS,
    ...initialSettings,
  });
  const [isEditingMarkdown, setIsEditingMarkdown] = useState(false);
  const [activeSection, setActiveSection] = useState<string>('sec-1');
  const [draftsByPlanId, setDraftsByPlanId] = useState<Record<string, string>>({});
  const [quickComments, setQuickComments] = useState<Array<{ planId: string; text: string }>>([]);

  const mainBoundsRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);

  const selectedPlan =
    planner.selectedPlanDetail?.plan ??
    planner.plans.find((p) => p.id === planner.selectedPlanId) ??
    null;

  const selectedPlanId = selectedPlan?.id ?? planner.selectedPlanId ?? '';
  const viewingVersion = planner.selectedPlanDetail?.currentRound.version ?? selectedPlan?.version ?? 1;

  const activeConflict = useMemo<AsisV2ConflictState | null>(() => {
    if (!selectedPlan) return null;
    if (planner.conflict409 && planner.conflict409.plan.id === selectedPlan.id) {
      return {
        expectedVersion: planner.conflict409.expectedVersion,
        currentVersion: planner.conflict409.currentVersion,
        planTitle: planner.conflict409.plan.title,
      };
    }
    if (
      settings.blockBlind409 &&
      planner.incomingUpdate &&
      planner.incomingUpdate.plan.id === selectedPlan.id &&
      planner.incomingUpdate.latestVersion > planner.incomingUpdate.viewingVersion
    ) {
      return {
        expectedVersion: planner.incomingUpdate.viewingVersion,
        currentVersion: planner.incomingUpdate.latestVersion,
        planTitle: planner.incomingUpdate.plan.title,
      };
    }
    return null;
  }, [planner.conflict409, planner.incomingUpdate, selectedPlan, settings.blockBlind409]);

  const toV2Branches = (planId: string, includeProjectSiblings: boolean): AsisV2BranchItem[] => {
    const plan = planner.plans.find((p) => p.id === planId) ?? null;
    const derived = derivePlanBranches(plan, includeProjectSiblings ? planner.plans : undefined);
    return derived.map((item) => ({
      name: item.name,
      base: item.isDefault ? null : 'main',
      agent: item.provider,
      status: item.isActive ? (plan?.status ?? 'active') : 'sibling',
      worktreePath: item.worktreePath,
    }));
  };

  const sidebarPlans = useMemo<AsisV2PlanSummary[]>(
    () =>
      planner.plans.map((p) => ({
        id: p.id,
        title: p.title,
        projectId: p.projectId,
        projectName: p.projectName,
        version: p.version,
        viewingVersion: p.id === selectedPlan?.id ? viewingVersion : p.version,
        status: p.status,
        pinned: p.pinned,
        hasConflict:
          (planner.conflict409?.plan.id === p.id) ||
          (planner.incomingUpdate?.plan.id === p.id &&
            planner.incomingUpdate.latestVersion > planner.incomingUpdate.viewingVersion),
        branches: toV2Branches(p.id, false),
      })),
    [planner.conflict409, planner.incomingUpdate, planner.plans, selectedPlan?.id, viewingVersion],
  );

  const activeBranches = useMemo<AsisV2BranchItem[]>(
    () => (selectedPlan ? toV2Branches(selectedPlan.id, true) : []),
    [planner.plans, selectedPlan],
  );

  const activeDraft = draftsByPlanId[selectedPlanId] ?? '';
  const handleDraftChange = (nextDraft: string) => {
    if (!selectedPlanId) return;
    setDraftsByPlanId((prev) => ({ ...prev, [selectedPlanId]: nextDraft }));
  };

  useAsisDesktopGateNotifications({
    notifications: planner.incomingNotifications,
    enabled: settings.desktopPushNotifications,
    onOpenPlan: (id) => {
      void planner.openNotificationPlan(id);
    },
  });

  const { chapters, currentIndex } = derivePlanChapters(CHAPTER_BLOCKS, [], activeSection);
  const displayedMarkdown = planner.selectedPlanDetail?.currentRound.content ?? '';

  return (
    <ThemeProvider defaultTheme="light" defaultColorTheme="papel-puro">
      <div data-testid="unified-block2-workbench" style={{ position: 'relative', width: '1000px', height: '640px' }}>
        <AsisIconSprite />

        <AsisFloatingSidebar
          activeView={activeView}
          onSelectView={setActiveView}
          plans={sidebarPlans}
          activePlanId={planner.selectedPlanId}
          onSelectPlan={(planId) => {
            void planner.selectPlan(planId);
          }}
          onOpenSettings={() => setSettingsOpen(true)}
          activeSkillCount={1}
          branchCount={activeBranches.length}
          isUnifiedMode={planner.isUnifiedMode}
          isConnectedSse={planner.isConnectedSse}
          onTogglePin={(planId, nextPinned) => {
            void planner.updatePlan(planId, { pinned: nextPinned });
          }}
          onToggleSettle={(planId, nextSettled) => {
            void planner.updatePlan(planId, { status: nextSettled ? 'settled' : 'active' });
          }}
        />

        <div ref={mainBoundsRef} data-testid="workbench-main" style={{ position: 'relative', width: '900px', height: '600px' }}>
          <AsisPlanHeaderBar
            headerRef={headerRef}
            title={selectedPlan?.title ?? 'Sin plan'}
            projectName={selectedPlan?.projectName ?? 'sin proyecto'}
            version={selectedPlan?.version ?? 1}
            viewingVersion={viewingVersion}
            status={selectedPlan?.status ?? 'active'}
            hasConflict={Boolean(activeConflict)}
            branches={activeBranches}
            canRename={Boolean(selectedPlan)}
            onRenameTitle={(nextTitle) => {
              if (selectedPlan) void planner.updatePlan(selectedPlan.id, { title: nextTitle });
            }}
            onToggleSettle={
              selectedPlan
                ? () =>
                    void planner.updatePlan(selectedPlan.id, {
                      status: selectedPlan.status === 'settled' ? 'active' : 'settled',
                    })
                : undefined
            }
            isSettled={selectedPlan?.status === 'settled'}
            onOpenGitView={() => setActiveView('git')}
            capsuleSlot={
              <AsisDecisionCapsule
                boundsRef={mainBoundsRef}
                headerRef={headerRef}
                planLabel={selectedPlan?.title}
                version={viewingVersion}
                status={selectedPlan?.status ?? 'active'}
                conflict={activeConflict}
                onAdoptLatestConflict={() => {
                  void planner.adoptLatestAfterConflict();
                }}
                canEditMarkdown
                isEditingMarkdown={isEditingMarkdown}
                onToggleEdit={() => {
                  setIsEditingMarkdown((prev) => !prev);
                }}
                activeSkillCount={1}
                isSkillsActive={activeView === 'skills'}
                onOpenSkills={() => setActiveView((prev) => (prev === 'skills' ? 'plan' : 'skills'))}
                annotationCount={quickComments.filter((c) => c.planId === selectedPlanId).length}
                onAddQuickComment={(text) => {
                  if (!selectedPlanId) return;
                  setQuickComments((prev) => [...prev, { planId: selectedPlanId, text }]);
                  onQuickComment?.(selectedPlanId, text);
                }}
                onSendWithComment={async (text) => {
                  const res = await planner.submitDecision({ approved: false, feedback: text });
                  return res.ok;
                }}
                onFeedback={() => {
                  void planner.submitDecision({ approved: false, feedback: activeDraft || 'Revisar plan' });
                }}
                onApprove={() => {
                  void planner.submitDecision({ approved: true });
                }}
                approveDisabled={!selectedPlan?.activeGateId}
                feedbackDisabled={!selectedPlan?.activeGateId}
                commentDraft={activeDraft}
                onCommentDraftChange={handleDraftChange}
              />
            }
          />

          <div data-testid="workbench-canvas" data-active-view={activeView}>
            {activeView === 'plan' && (
              <div data-testid="plan-view-shell">
                <ChapterScrubber
                  chapters={chapters}
                  currentIndex={currentIndex}
                  onSelect={chapter => {
                    setActiveSection(chapter.blockId);
                    onChapterNavigate?.(chapter.blockId);
                  }}
                />
                {isEditingMarkdown ? (
                  <textarea
                    data-testid="plan-markdown-editor"
                    aria-label="Editor Markdown"
                    value={displayedMarkdown}
                    readOnly
                  />
                ) : (
                  <article data-testid="plan-read-surface">{displayedMarkdown}</article>
                )}
              </div>
            )}
            {activeView === 'tree' && <div data-testid="tree-view-surface">Árbol de Contexto</div>}
            {activeView === 'skills' && (
              <AsisSkillsView
                planTitle={selectedPlan?.title ?? ''}
                markdown={displayedMarkdown}
                initialCatalog={[]}
              />
            )}
            {activeView === 'git' && (
              <AsisGitPanelView
                planTitle={selectedPlan?.title ?? ''}
                projectName={selectedPlan?.projectName ?? ''}
                branches={activeBranches}
                settings={settings}
                onOpenSettings={() => setSettingsOpen(true)}
              />
            )}
          </div>
        </div>

        <AsisGateNotificationToast
          notifications={planner.incomingNotifications}
          enabled={settings.inAppGateNotifications}
          onOpenPlan={(id) => {
            void planner.openNotificationPlan(id);
          }}
          onDismiss={planner.dismissNotification}
        />

        <AsisSettingsModal
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          settings={settings}
          onUpdateSettings={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
          isUnifiedMode={planner.isUnifiedMode}
          isConnectedSse={planner.isConnectedSse}
          activeProjectName={selectedPlan?.projectName}
          activePlanId={planner.selectedPlanId}
          onRefreshPlanner={() => {
            void planner.refresh();
          }}
        />
      </div>
    </ThemeProvider>
  );
};

describe('Asis Block 2 Real F1+F2 E2E DOM Integration (DOM_TESTS=1)', () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;
  let initialTitle = '';

  const mountWorkbench = async (props: UnifiedBlock2WorkbenchProps = {}) => {
    const api = createPlannerApiMock();
    definePlannerGlobal('fetch', api.fetch);
    definePlannerGlobal('EventSource', MockEventSource);
    initialTitle = document.title;
    window.history.replaceState(null, '', '/planner');

    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root!.render(<UnifiedBlock2Workbench {...props} />);
    });

    await waitForCondition(
      () => host?.querySelector('[data-asis-plan-row="pln_alpha_bloque1"]') !== null &&
        host?.querySelector('[data-asis-v2-header="true"] [data-asis-user-title="true"]')?.textContent === '🐙 Bloque 1',
      'initial planner workspace hydration',
    );

    await act(async () => {
      api.emitSse('ready', { ok: true, plannerVersion: 1, timestamp: new Date().toISOString() });
    });
    await settleDom();

    return { api, container: host };
  };

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    MockEventSource.reset();
    restorePlannerGlobals();
    if (hasDom) {
      document.title = initialTitle;
      window.history.replaceState(null, '', '/');
      clearUnifiedDraftStorage();
    }
  });

  afterAll(() => {
    restorePlannerGlobals();
    clearUnifiedDraftStorage();
  });

  test.skipIf(!hasDom)(
    'a) AsisFloatingSidebar: collapse/expand, live search, real project/plan switch, Waiting vs Settled separation, 4 views, Settings modal, and user-data emojis intact',
    async () => {
      const { container } = await mountWorkbench();

      const sidebar = container.querySelector('[data-asis-v2-sidebar="true"]')!;
      expect(sidebar.getAttribute('data-collapsed')).toBe('false');
      expect(container.querySelector('[data-asis-sse-status="connected"]')?.textContent).toContain('SSE');

      // User-data emojis render intact while UI chrome has 0 emojis
      const titles = [...sidebar.querySelectorAll('[data-asis-user-title="true"]')].map((el) => el.textContent);
      expect(titles).toContain('🐙 Bloque 1');
      expect(titles).toContain('🧬 feedcolors-');
      expect(titles).toContain('Arquitectura Beta');
      expect(/\p{Extended_Pictographic}/u.test(collectChromeTextWithoutUserTitles(sidebar as HTMLElement))).toBe(false);

      // Collapse & expand sidebar
      const toggleBtn = sidebar.querySelector<HTMLButtonElement>('[data-asis-sidebar-toggle="true"]')!;
      await act(async () => {
        toggleBtn.click();
      });
      expect(sidebar.getAttribute('data-collapsed')).toBe('true');
      await act(async () => {
        toggleBtn.click();
      });
      expect(sidebar.getAttribute('data-collapsed')).toBe('false');

      // Live search filters plans across projects/titles
      const searchInput = sidebar.querySelector<HTMLInputElement>('input[type="search"]')!;
      await setInputText(searchInput, 'feedcolors');
      expect(sidebar.querySelectorAll('[data-asis-active-plans="true"] [data-asis-plan-row]')).toHaveLength(1);
      expect(sidebar.querySelector('[data-asis-plan-row="pln_alpha_feedcolors"]')).not.toBeNull();
      await setInputText(searchInput, '');
      expect(sidebar.querySelectorAll('[data-asis-active-plans="true"] [data-asis-plan-row]')).toHaveLength(3);

      // Switch between real projects/plans via useAsisPlanner
      await act(async () => {
        sidebar.querySelector<HTMLButtonElement>('[data-asis-plan-row="pln_beta_arch"] button')!.click();
      });
      await waitForCondition(
        () => container.querySelector('[data-asis-v2-header="true"] [data-asis-user-title="true"]')?.textContent === 'Arquitectura Beta',
        'plan switch to Arquitectura Beta',
      );
      expect(container.querySelector('.asis-v2-project-row')).toBeNull();
      expect(container.querySelector('.asis-v2-branch-status')).toBeNull();
      expect(container.querySelector<HTMLElement>('.asis-v2-doc-title')?.getAttribute('title')).toBe(
        'Arquitectura Beta · repo-beta',
      );

      await act(async () => {
        sidebar.querySelector<HTMLButtonElement>('[data-asis-plan-row="pln_alpha_feedcolors"] button')!.click();
      });
      await waitForCondition(
        () => container.querySelector('[data-asis-v2-header="true"] [data-asis-user-title="true"]')?.textContent === '🧬 feedcolors-',
        'plan switch to feedcolors',
      );
      expect(container.querySelector<HTMLElement>('.asis-v2-doc-title')?.getAttribute('title')).toBe(
        '🧬 feedcolors- · repo-alpha',
      );

      // Separation Waiting vs Settled: initially 2 waiting, 0 settled -> archive pln_alpha_feedcolors via PATCH
      expect(sidebar.textContent).toContain('2 waiting');
      const archiveFeedcolorsBtn = sidebar.querySelector<HTMLButtonElement>(
        '[data-asis-plan-row="pln_alpha_feedcolors"] button[aria-label="Archivar 🧬 feedcolors-"]',
      )!;
      await act(async () => {
        archiveFeedcolorsBtn.click();
      });
      await waitForCondition(
        () => sidebar.querySelector('[data-asis-active-plans="true"] [data-asis-plan-row="pln_alpha_feedcolors"]') === null,
        'feedcolors moved out of active plans',
      );
      expect(sidebar.textContent).toContain('1 waiting');

      // Expand Settled fold and confirm plan is listed under Settled
      await act(async () => {
        sidebar.querySelector<HTMLButtonElement>('[data-asis-settled-toggle="true"]')!.click();
      });
      expect(
        sidebar.querySelector('[data-asis-settled-list="true"] [data-asis-plan-row="pln_alpha_feedcolors"]'),
      ).not.toBeNull();

      // Switch all 4 native views: Plan -> Árbol -> Skills -> Git -> Plan
      const canvas = container.querySelector('[data-testid="workbench-canvas"]')!;
      for (const viewId of ['tree', 'skills', 'git', 'plan'] as const) {
        await act(async () => {
          sidebar.querySelector<HTMLButtonElement>(`[data-asis-view="${viewId}"]`)!.click();
        });
        expect(canvas.getAttribute('data-active-view')).toBe(viewId);
        expect(sidebar.querySelector(`[data-asis-view="${viewId}"]`)?.getAttribute('aria-current')).toBe('page');
      }

      // Open and close AsisSettingsModal
      expect(container.querySelector('[data-asis-settings-modal="true"]')).toBeNull();
      await act(async () => {
        sidebar.querySelector<HTMLButtonElement>('[data-asis-open-settings="true"]')!.click();
      });
      expect(container.querySelector('[data-asis-settings-modal="true"]')).not.toBeNull();
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-asis-settings-close="true"]')!.click();
      });
      expect(container.querySelector('[data-asis-settings-modal="true"]')).toBeNull();
    },
  );

  test.skipIf(!hasDom)(
    'b) 3-zone header (AsisPlanHeaderBar + AsisDecisionCapsule): left title/project, center draggable capsule with undo re-anchor + General Comment, right plan-isolated branch popover',
    async () => {
      const quickComments: Array<{ planId: string; text: string }> = [];
      const { container } = await mountWorkbench({
        onQuickComment: (planId, text) => quickComments.push({ planId, text }),
      });

      const header = container.querySelector<HTMLElement>('[data-asis-v2-header="true"]')!;
      const mainBounds = container.querySelector<HTMLElement>('[data-testid="workbench-main"]')!;
      const capsuleWrap = header.querySelector<HTMLElement>('[data-asis-capsule-wrap="true"]')!;
      mainBounds.getBoundingClientRect = () => new DOMRect(0, 0, 900, 600);
      header.getBoundingClientRect = () => new DOMRect(0, 0, 900, 56);
      capsuleWrap.getBoundingClientRect = () =>
        new DOMRect(Number.parseFloat(capsuleWrap.style.left) || 260, Number.parseFloat(capsuleWrap.style.top) || 8, 360, 40);

      // Zone 1 (Left): single-line title + tooltip with project name (no second project row or branch status row)
      expect(header.querySelector('.asis-v2-doc-title')?.textContent).toBe('🐙 Bloque 1');
      expect(header.querySelector<HTMLElement>('.asis-v2-doc-title')?.getAttribute('title')).toBe(
        '🐙 Bloque 1 · repo-alpha',
      );
      expect(header.querySelector('.asis-v2-project-row')).toBeNull();
      expect(header.querySelector('.asis-v2-branch-status')).toBeNull();
      expect(header.querySelector('.asis-v2-capsule-sep')).not.toBeNull();

      // Zone 2 (Center-Top): Drag capsule past 4px threshold -> detaches -> undo re-anchors
      const dragHandle = header.querySelector<HTMLButtonElement>('[data-asis-capsule-drag="true"]')!;
      expect(capsuleWrap.getAttribute('data-detached')).toBe('false');
      await act(async () => {
        dispatchPointerEvent(dragHandle, 'pointerdown', { clientX: 300, clientY: 20, button: 0, pointerId: 11 });
        dispatchPointerEvent(dragHandle, 'pointermove', { clientX: 420, clientY: 160, button: 0, pointerId: 11 });
        dispatchPointerEvent(dragHandle, 'pointerup', { clientX: 420, clientY: 160, button: 0, pointerId: 11 });
      });
      expect(capsuleWrap.getAttribute('data-detached')).toBe('true');

      const dockBtn = header.querySelector<HTMLButtonElement>('[data-asis-capsule-dock="true"]')!;
      expect(dockBtn).not.toBeNull();
      expect(dockBtn.querySelector('svg use')?.getAttribute('href')).toBe('#iconoir-undo');

      await act(async () => {
        dockBtn.click();
      });
      expect(capsuleWrap.getAttribute('data-detached')).toBe('false');
      expect(header.querySelector('[data-asis-capsule-dock="true"]')).toBeNull();

      // General Comment drawer opens, accepts comment, and attaches it
      await act(async () => {
        header.querySelector<HTMLButtonElement>('[data-asis-capsule-comment="true"]')!.click();
      });
      const drawer = header.querySelector('[data-asis-comment-drawer="true"]')!;
      expect(drawer.classList.contains('is-open')).toBe(true);
      const ta = drawer.querySelector<HTMLTextAreaElement>('textarea[aria-label="Escribir comentario general"]')!;
      await setInputText(ta, 'Asegurar cobertura de SSE y rollback');
      await act(async () => {
        drawer.querySelector<HTMLButtonElement>('[data-asis-drawer-attach="true"]')!.click();
      });
      expect(quickComments).toEqual([
        { planId: 'pln_alpha_bloque1', text: 'Asegurar cobertura de SSE y rollback' },
      ]);
      expect(drawer.classList.contains('is-open')).toBe(false);

      // Zone 3 (Right): Branch pill & popover isolated per plan/project
      const branchPill = header.querySelector<HTMLButtonElement>('[data-asis-branch-pill="true"]')!;
      expect(branchPill.textContent).toContain('2 branches · v1');
      await act(async () => {
        branchPill.click();
      });
      const alphaPopover = header.querySelector('[data-asis-branch-popover="true"]')!;
      expect(alphaPopover).not.toBeNull();
      expect(alphaPopover.textContent).toContain('feat/bloque-1');
      expect(alphaPopover.textContent).toContain('feat/feedcolors');

      // Switch to repo-beta's plan and confirm popover is isolated to repo-beta branches
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-asis-plan-row="pln_beta_arch"] button')!.click();
      });
      await waitForCondition(
        () => header.querySelector('.asis-v2-doc-title')?.textContent === 'Arquitectura Beta',
        'switch to beta plan for branch popover isolation',
      );
      expect(header.querySelector('[data-asis-branch-pill="true"]')?.textContent).toContain('main · v2');
      const betaPopover = header.querySelector('[data-asis-branch-popover="true"]');
      if (!betaPopover) {
        await act(async () => {
          header.querySelector<HTMLButtonElement>('[data-asis-branch-pill="true"]')!.click();
        });
      }
      const openBetaPopover = header.querySelector('[data-asis-branch-popover="true"]')!;
      expect(openBetaPopover.textContent).toContain('main');
      expect(openBetaPopover.textContent).not.toContain('feat/bloque-1');
      expect(openBetaPopover.textContent).not.toContain('feat/feedcolors');
    },
  );

  test.skipIf(!hasDom)(
    'c) 409 Conflict shield in UI: displays 409 alert on version_conflict, preserves user draft, adopts v+1, and allows clean retry',
    async () => {
      const { api, container } = await mountWorkbench();

      // Open comment drawer and write user draft on v1
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-asis-capsule-comment="true"]')!.click();
      });
      const ta = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Escribir comentario general"]')!;
      const userDraft = 'Borrador crítico del usuario: no perder tras 409';
      await setInputText(ta, userDraft);
      expect(ta.value).toBe(userDraft);

      // Agent silently advances plan to v2 before SSE arrives -> triggers real HTTP 409 on Approve click
      api.bumpPlanVersion(
        'pln_alpha_bloque1',
        '# 🐙 Bloque 1 (v2)\n\nNueva ronda con rollback canario.\n',
        { silent: true },
      );

      // User clicks Approve while viewing v1 -> POST /decision returns 409 version_conflict
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-asis-capsule-approve="true"]')!.click();
      });
      await waitForCondition(
        () => container.querySelector('[data-asis-conflict-banner="true"]') !== null,
        '409 conflict banner rendered in capsule',
      );

      // Verify 409 shield state in capsule + sidebar + preserved user draft
      expect(container.querySelector('[data-asis-capsule="true"]')?.getAttribute('data-conflict')).toBe('true');
      expect(container.querySelector('[data-asis-conflict-banner="true"]')?.textContent).toContain('409 · v2');
      expect(container.querySelector('[data-asis-capsule-approve="true"]')).toBeNull();
      expect(container.querySelector<HTMLButtonElement>('[data-asis-capsule-feedback="true"]')?.disabled).toBe(true);
      expect(container.querySelector<HTMLButtonElement>('[data-asis-drawer-send="true"]')?.disabled).toBe(true);
      expect(container.querySelector('[data-asis-plan-row="pln_alpha_bloque1"]')?.textContent).toContain('409');
      expect(ta.value).toBe(userDraft);

      // Click "Cargar v2" -> adopts v2, clears conflict banner, and STILL preserves user draft
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-asis-conflict-adopt="true"]')!.click();
      });
      await waitForCondition(
        () => container.querySelector('[data-asis-conflict-banner="true"]') === null &&
          container.querySelector('[data-asis-capsule-approve="true"]')?.textContent?.includes('Approve v2') === true,
        'v2 adopted after 409 conflict',
      );

      expect(container.querySelector('[data-testid="plan-read-surface"]')?.textContent).toContain(
        'Nueva ronda con rollback canario.',
      );
      expect(ta.value).toBe(userDraft);

      // Retrying Approve now succeeds with expectedVersion: 2 -> 200 OK
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-asis-capsule-approve="true"]')!.click();
      });
      await waitForCondition(
        () => api.getPlanState('pln_alpha_bloque1')?.status === 'approved',
        'plan approved after adopting v2',
      );
      expect(container.querySelector('[data-asis-capsule-approve="true"]')?.textContent).toContain('Aprobado');
    },
  );

  test.skipIf(!hasDom)(
    'd) ChapterScrubber stays mounted across reading and editing',
    async () => {
      const navigated: string[] = [];
      const { container } = await mountWorkbench({
        onChapterNavigate: (blockId) => navigated.push(blockId),
      });

      const rail = container.querySelector('.asis-chapter-scrubber')!;
      expect(rail).not.toBeNull();

      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-asis-capsule-edit="true"]')!.click();
      });
      expect(container.querySelector('[data-testid="plan-markdown-editor"]')).not.toBeNull();
      expect(container.querySelector('.asis-chapter-scrubber')).toBe(rail);

      const target = rail.querySelectorAll<HTMLButtonElement>('[role="option"]')[3]!;
      await act(async () => target.click());
      expect(navigated).toEqual(['sec-4']);
      expect(target.getAttribute('aria-current')).toBe('location');
    },
  );

  test.skipIf(!hasDom)(
    'e) Cross-plan gate notifications (useAsisPlanner + AsisGateNotificationToast + AsisSettingsModal): SSE gate.opened on Plan B shows iconoir-bell toast, updates document.title to (N) Asis, toggles In-App & Push, and "Ir al plan" switches and clears',
    async () => {
      const originalNotificationDesc = Object.getOwnPropertyDescriptor(window, 'Notification');
      let permissionRequests = 0;

      class MockNotificationApi {
        static permission: NotificationPermission = 'default';
        static async requestPermission(): Promise<NotificationPermission> {
          permissionRequests += 1;
          MockNotificationApi.permission = 'granted';
          return 'granted';
        }
      }

      Object.defineProperty(window, 'Notification', {
        value: MockNotificationApi,
        configurable: true,
        writable: true,
      });

      try {
        const { api, container } = await mountWorkbench();

        // Initially viewing Plan A ("🐙 Bloque 1"), 2 plans are waiting -> "(2) Asis"
        expect(container.querySelector('[data-asis-v2-header="true"] [data-asis-user-title="true"]')?.textContent).toBe(
          '🐙 Bloque 1',
        );
        expect(document.title).toBe('(2) Asis');
        expect(container.querySelector('[data-asis-v2-gate-toasts="true"]')).toBeNull();

        // Plan B ("Arquitectura Beta", previously approved) opens a new waiting gate via SSE -> waiting becomes 3
        let betaGateId = '';
        await act(async () => {
          const bumpedBeta = api.bumpPlanVersion(
            'pln_beta_arch',
            '# Arquitectura Beta (v3)\n\nEsperando validación tras cambio de schema.\n',
          );
          betaGateId = bumpedBeta.gate.gateId;
        });
        await settleDom();

        // Plan C ("🧬 feedcolors-") also opens a new gate via SSE while user stays on Plan A
        let feedcolorsGateId = '';
        await act(async () => {
          const bumpedFeed = api.bumpPlanVersion(
            'pln_alpha_feedcolors',
            '# 🧬 feedcolors- (v2)\n\nTokens actualizados.\n',
          );
          feedcolorsGateId = bumpedFeed.gate.gateId;
        });
        await settleDom();

        // document.title updated to "(3) Asis"
        expect(document.title).toBe('(3) Asis');

        // Toast stack renders with iconoir-bell, user-data emoji intact, and ZERO emojis in chrome
        const toastStack = container.querySelector<HTMLElement>('[data-asis-v2-gate-toasts="true"]')!;
        expect(toastStack).not.toBeNull();
        expect(toastStack.querySelector(`[data-asis-gate-toast="${betaGateId}"]`)).not.toBeNull();
        expect(toastStack.querySelector(`[data-asis-gate-toast="${feedcolorsGateId}"]`)).not.toBeNull();

        const toastIconHrefs = [...toastStack.querySelectorAll('svg use')].map((el) => el.getAttribute('href'));
        expect(toastIconHrefs).toContain('#iconoir-bell');
        expect(toastIconHrefs).toContain('#iconoir-arrow-right');
        expect(toastIconHrefs).toContain('#iconoir-xmark');
        expect(toastStack.textContent).toContain('🧬 feedcolors-');
        expect(/\p{Extended_Pictographic}/u.test(collectChromeTextWithoutUserTitles(toastStack))).toBe(false);

        // Open AsisSettingsModal -> verify In-App & Desktop Push toggles work live
        await act(async () => {
          container.querySelector<HTMLButtonElement>('[data-asis-open-settings="true"]')!.click();
        });
        const inAppToggle = container.querySelector<HTMLButtonElement>(
          '[data-asis-setting-toggle="inAppGateNotifications"]',
        )!;
        const pushToggle = container.querySelector<HTMLButtonElement>(
          '[data-asis-setting-toggle="desktopPushNotifications"]',
        )!;
        expect(inAppToggle.getAttribute('aria-checked')).toBe('true');
        expect(pushToggle.getAttribute('aria-checked')).toBe('false');

        // Turning In-App OFF hides the toast stack immediately
        await act(async () => {
          inAppToggle.click();
        });
        expect(inAppToggle.getAttribute('aria-checked')).toBe('false');
        expect(container.querySelector('[data-asis-v2-gate-toasts="true"]')).toBeNull();

        // Turning In-App back ON restores the toast stack
        await act(async () => {
          inAppToggle.click();
        });
        expect(inAppToggle.getAttribute('aria-checked')).toBe('true');
        expect(container.querySelector('[data-asis-v2-gate-toasts="true"]')).not.toBeNull();

        // Turning Desktop Push ON requests Notification permission and activates toggle
        await act(async () => {
          pushToggle.click();
        });
        await settleDom();
        expect(permissionRequests).toBe(1);
        expect(pushToggle.getAttribute('aria-checked')).toBe('true');

        // Close Settings modal
        await act(async () => {
          container.querySelector<HTMLButtonElement>('[data-asis-settings-close="true"]')!.click();
        });

        // Click "Ir al plan" on feedcolors toast -> switches to Plan B ("🧬 feedcolors-") and clears its toast
        await act(async () => {
          container.querySelector<HTMLButtonElement>(`[data-asis-gate-toast-open="${feedcolorsGateId}"]`)!.click();
        });
        await waitForCondition(
          () =>
            container.querySelector('[data-asis-v2-header="true"] [data-asis-user-title="true"]')?.textContent ===
            '🧬 feedcolors-',
          'openNotificationPlan switched to feedcolors',
        );
        expect(container.querySelector(`[data-asis-gate-toast="${feedcolorsGateId}"]`)).toBeNull();
        expect(container.querySelector('[data-testid="plan-read-surface"]')?.textContent).toContain(
          'Tokens actualizados.',
        );
      } finally {
        if (originalNotificationDesc) {
          Object.defineProperty(window, 'Notification', originalNotificationDesc);
        } else {
          delete (window as unknown as Record<string, unknown>).Notification;
        }
      }
    },
  );

  test.skipIf(!hasDom)(
    'f) Single-line header, waiting-plan initial priority, and Feedback button behavior with active gate vs approved plan (clipboard fallback)',
    async () => {
      const api = createPlannerApiMock();
      // Make approved "Arquitectura Beta" strictly newer than the waiting plans so it sorts to plans[0]
      const betaPlan = api.getPlanState('pln_beta_arch')!;
      betaPlan.updatedAt = '2099-01-01T00:00:00.000Z';

      definePlannerGlobal('fetch', api.fetch);
      definePlannerGlobal('EventSource', MockEventSource);
      window.history.replaceState(null, '', '/planner');

      const copiedPayloads: string[] = [];
      let toastMessage = '';
      const FeedbackWorkbench: React.FC = () => {
        const planner = useAsisPlanner({ enabled: true });
        const [draftsByPlan, setDraftsByPlan] = useState<Record<string, string>>({});
        const [notesByPlan, setNotesByPlan] = useState<Record<string, string[]>>({
          pln_beta_arch: ['Nota 1 en Beta', 'Nota 2 en Beta'],
        });
        const [toast, setToast] = useState('');
        const plan = planner.selectedPlanDetail?.plan ?? null;
        const planId = plan?.id ?? '';
        const draft = draftsByPlan[planId] ?? '';
        const notes = notesByPlan[planId] ?? [];
        const hasActiveGate = Boolean(plan?.activeGateId);
        const conflict: AsisV2ConflictState | null =
          planner.conflict409 && plan && planner.conflict409.plan.id === plan.id
            ? {
                expectedVersion: planner.conflict409.expectedVersion,
                currentVersion: planner.conflict409.currentVersion,
              }
            : null;

        const handleFeedback = async (extra?: string): Promise<boolean> => {
          if (conflict || !plan) return false;
          const combined = [(extra ?? draft).trim(), ...notes].filter(Boolean).join('\n\n');
          if (!plan.activeGateId) {
            if (!combined) return false;
            copiedPayloads.push(combined);
            toastMessage = 'Feedback copiado al portapapeles (plan sin compuerta activa)';
            setToast(toastMessage);
            return true;
          }
          const res = await planner.submitDecision({
            approved: false,
            feedback: combined || 'Cambios solicitados desde Asis.',
          });
          if (res.ok) {
            setDraftsByPlan((prev) => ({ ...prev, [plan.id]: '' }));
            toastMessage = `Feedback enviado (v${res.plan.version})`;
            setToast(toastMessage);
          }
          return res.ok;
        };

        return (
          <div>
            <AsisIconSprite />
            <AsisFloatingSidebar
              activeView="plan"
              onSelectView={() => {}}
              plans={planner.plans.map((p) => ({
                id: p.id,
                title: p.title,
                projectId: p.projectId,
                projectName: p.projectName,
                version: p.version,
                viewingVersion: p.version,
                status: p.status,
                pinned: p.pinned,
                branches: [{ name: p.agentMeta?.branch ?? 'main', base: null, status: p.status }],
              }))}
              activePlanId={planner.selectedPlanId}
              onSelectPlan={(id) => {
                void planner.selectPlan(id);
              }}
              onOpenSettings={() => {}}
              isUnifiedMode
              isConnectedSse
            />
            <AsisPlanHeaderBar
              title={plan?.title ?? 'Sin plan'}
              projectName={plan?.projectName ?? ''}
              version={plan?.version ?? 1}
              viewingVersion={planner.selectedPlanDetail?.currentRound.version ?? 1}
              status={plan?.status ?? 'active'}
              hasConflict={Boolean(conflict)}
              branches={[{ name: plan?.agentMeta?.branch ?? 'main', base: null, status: plan?.status }]}
              onOpenGitView={() => {}}
              capsuleSlot={
                <AsisDecisionCapsule
                  planLabel={plan?.title}
                  version={planner.selectedPlanDetail?.currentRound.version ?? 1}
                  status={plan?.status ?? 'active'}
                  conflict={conflict}
                  hasActiveGate={hasActiveGate}
                  annotationCount={notes.length}
                  commentDraft={draft}
                  onCommentDraftChange={(next) => setDraftsByPlan((prev) => ({ ...prev, [planId]: next }))}
                  feedbackTitle={
                    hasActiveGate
                      ? 'Enviar feedback al agente'
                      : 'Copiar feedback (sin compuerta activa)'
                  }
                  feedbackDisabled={Boolean(conflict)}
                  onSendWithComment={(text) => handleFeedback(text)}
                  onFeedback={() => handleFeedback()}
                  approveDisabled={!hasActiveGate || Boolean(conflict)}
                  onApprove={() => {
                    void planner.submitDecision({ approved: true });
                  }}
                />
              }
            />
            {toast && <div data-testid="feedback-toast">{toast}</div>}
          </div>
        );
      };

      host = document.createElement('div');
      document.body.appendChild(host);
      root = createRoot(host);
      await act(async () => {
        root!.render(<FeedbackWorkbench />);
      });

      // 1. Even though Arquitectura Beta is newer, initial selection prioritizes waiting plan "🐙 Bloque 1"
      await waitForCondition(
        () => host?.querySelector('[data-asis-v2-header="true"] [data-asis-user-title="true"]')?.textContent === '🐙 Bloque 1',
        'initial selection prioritized waiting plan with active gate',
      );
      expect(host.querySelector('.asis-v2-project-row')).toBeNull();
      expect(host.querySelector('.asis-v2-branch-status')).toBeNull();
      expect(host.querySelector('[data-asis-capsule-feedback="true"]')?.getAttribute('title')).toBe(
        'Enviar feedback al agente',
      );

      // 2. Sending feedback on waiting plan calls POST /decision and resolves gate
      await act(async () => {
        host!.querySelector<HTMLButtonElement>('[data-asis-capsule-feedback="true"]')!.click();
      });
      await waitForCondition(
        () => host?.querySelector('[data-testid="feedback-toast"]')?.textContent === 'Feedback enviado (v1)',
        'waiting plan feedback sent via POST /decision',
      );
      expect(api.getPlanState('pln_alpha_bloque1')?.activeGateId).toBeNull();

      // 3. Switch to approved plan "Arquitectura Beta" (activeGateId: null) with 2 annotations
      await act(async () => {
        host!.querySelector<HTMLButtonElement>('[data-asis-plan-row="pln_beta_arch"] button')!.click();
      });
      await waitForCondition(
        () => host?.querySelector('[data-asis-v2-header="true"] [data-asis-user-title="true"]')?.textContent === 'Arquitectura Beta',
        'switched to approved Arquitectura Beta',
      );

      const betaFeedbackBtn = host.querySelector<HTMLButtonElement>('[data-asis-capsule-feedback="true"]')!;
      const betaDrawerSend = host.querySelector<HTMLButtonElement>('[data-asis-drawer-send="true"]')!;
      expect(betaFeedbackBtn.disabled).toBe(false);
      expect(betaDrawerSend.disabled).toBe(false);
      expect(betaFeedbackBtn.getAttribute('title')).toBe('Copiar feedback (sin compuerta activa)');

      await act(async () => {
        betaFeedbackBtn.click();
      });
      await settleDom();
      expect(copiedPayloads).toEqual(['Nota 1 en Beta\n\nNota 2 en Beta']);
      expect(host.querySelector('[data-testid="feedback-toast"]')?.textContent).toBe(
        'Feedback copiado al portapapeles (plan sin compuerta activa)',
      );
    },
  );
});

describe('Unified planner App regressions', () => {
  const planA = 'pln_alpha_bloque1';
  const planB = 'pln_alpha_feedcolors';
  const commentField = 'textarea[aria-label="Escribir comentario general"]';
  const approveButton = '[data-asis-capsule-approve="true"]';
  const feedbackButton = '[data-asis-capsule-feedback="true"]';
  const questionChoice = 'fieldset[data-question-key] [data-question-option] input[type="radio"]';
  let root: Root | null = null;
  let host: HTMLElement;
  let previousUrl: string;
  let savedSendBeaconDesc: PropertyDescriptor | undefined;
  let hasSavedSendBeacon = false;

  function setTestUrl(url: string) {
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(url);
  }

  async function mountApp(options: {
    delivery?: 't3_thread' | 'stored';
    linkedDoc?: boolean;
    referencedSkill?: boolean;
    question?: boolean;
    deferFeedback?: () => Promise<void>;
    t3Threads?: Record<string, { provider: string; threadId: string }>;
    roundFeedback?: boolean;
    readingTools?: boolean;
  } = {}) {
    if (!App) throw new Error('DOM required');
    const api = createPlannerApiMock(options.roundFeedback);
    const feedback: Array<{ feedback: string; annotations: unknown[]; idempotencyKey: string }> = [];
    const requests: string[] = [];
    previousUrl = window.location.href;
    setTestUrl(`http://localhost/planner?plan=${planA}`);
    const memory = new Map([
      ['plannotator-look-feel-announcement-seen', '2'],
      ['plannotator-announce-tui-herdr-seen', '1'],
      ['plannotator-announce-inbox-seen', '1'],
      ['plannotator-vim-mode-announcement-seen', '2'],
      ['plannotator-plan-ai-announcement-seen', '1'],
      ['plannotator-permission-mode-configured', 'true'],
    ]);
    setStorageBackend({
      getItem: (key) => memory.get(key) ?? null,
      setItem: (key, value) => { memory.set(key, value); },
      removeItem: (key) => { memory.delete(key); },
    });
    resetSkillCatalogCache();
    definePlannerGlobal('EventSource', MockEventSource);
    if (typeof navigator !== 'undefined') {
      if (!hasSavedSendBeacon) {
        savedSendBeaconDesc = Object.getOwnPropertyDescriptor(navigator, 'sendBeacon');
        hasSavedSendBeacon = true;
      }
      Object.defineProperty(navigator, 'sendBeacon', {
        value: (targetUrl: string | URL) => {
          const parsed = new URL(String(targetUrl), window.location.href);
          requests.push(parsed.pathname);
          return true;
        },
        writable: true,
        configurable: true,
      });
    }
    definePlannerGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), window.location.href);
      requests.push(url.pathname);
      if (url.pathname === '/api/planner/presence') {
        return Response.json({ ok: true });
      }
      if (url.pathname === '/api/planner/skills') {
        return Response.json({ skills: [{ name: 'audit-fixture', root: 'universal' }] });
      }
      if (url.pathname === `/api/planner/plans/${planA}/doc` && url.searchParams.get('path')?.endsWith('design.md')) {
        return Response.json({ resolvedPath: '/tmp/repo-alpha/design.md', content: '# Linked design' });
      }
      if (url.pathname === `/api/planner/plans/${planA}/feedback` && init?.method === 'POST') {
        feedback.push(JSON.parse(String(init.body)));
        if (options.deferFeedback) await options.deferFeedback();
        return Response.json({ ok: true, plan: api.getPlanState(planA), delivery: options.delivery });
      }
      const res = await api.fetch(input, init);
      const applyT3Override = (plan: PlanRecord): PlanRecord => {
        const override = options.t3Threads?.[plan.id];
        if (!override) return plan;
        return {
          ...plan,
          latestThreadBinding: `t3:${override.threadId}`,
          agentMeta: { ...plan.agentMeta, provider: override.provider, threadId: override.threadId },
        };
      };
      if (url.pathname === '/api/planner/plans' && (!init?.method || init.method === 'GET') && options.t3Threads) {
        const payload = await res.json() as { plans: PlanRecord[] };
        payload.plans = payload.plans.map(applyT3Override);
        const existingIds = new Set(payload.plans.map((p) => p.id));
        const template = payload.plans.find((p) => p.id === planA);
        if (template) {
          for (const [id, override] of Object.entries(options.t3Threads)) {
            if (existingIds.has(id)) continue;
            payload.plans.push({
              ...template,
              id,
              title: `Plan ${id}`,
              pinned: false,
              activeGateId: null,
              status: 'active',
              latestThreadBinding: `t3:${override.threadId}`,
              agentMeta: { ...template.agentMeta, provider: override.provider, threadId: override.threadId },
            });
          }
        }
        return Response.json(payload);
      }
      if (url.pathname.startsWith('/api/planner/plans/') && (!init?.method || init.method === 'GET') &&
          (options.linkedDoc || options.question || options.referencedSkill || options.t3Threads || options.readingTools)) {
        const detail = await res.json();
        if (detail.plan && options.t3Threads) detail.plan = applyT3Override(detail.plan);
        if (url.pathname === `/api/planner/plans/${planA}`) {
          if (options.referencedSkill) detail.currentRound.content += '\n\nUse $audit-fixture for this plan.\n';
          if (options.linkedDoc) detail.currentRound.content += '\n[Read design](./design.md)\n';
          if (options.readingTools) {
            detail.currentRound.content += '\n\nRead **these** words first.\n\n<details><summary>Open notes</summary>More context.</details>\n';
          }
          if (options.question) {
            detail.currentRound.content += '\n\n:::question\nWhich rollout?\n\n- [ ] Start with a pilot\n- [ ] Roll out to everyone\n:::\n';
          }
        }
        return Response.json(detail);
      }
      return res;
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<App />));
    await waitForCondition(() => !!host.querySelector(`[data-asis-plan-row="${planA}"] button[aria-current="page"]`),
      'the selected planner workspace');
    await waitForCondition(() => !!host.querySelector('h1')?.textContent?.includes('Bloque 1'), 'initial document');
    return {
      api,
      options,
      feedback,
      requests,
      approvals: () => api.calls.filter(({ method, path }) => method === 'POST' && path.endsWith('/decision')),
    };
  }

  async function click<T extends HTMLElement>(selector: string) {
    const element = host.querySelector<T>(selector);
    expect(element).not.toBeNull();
    await act(async () => element!.click());
  }

  async function openDrawer() {
    if (!host.querySelector(commentField)) await click('[data-asis-capsule-comment="true"]');
    const field = host.querySelector<HTMLTextAreaElement>(commentField);
    expect(field).not.toBeNull();
    return field!;
  }

  function approvalGuard() {
    return document.querySelector('[role="alertdialog"]');
  }

  async function chooseGuardAction(label: string) {
    const button = [...(approvalGuard()?.querySelectorAll('button') ?? [])]
      .find((candidate) => candidate.textContent?.trim() === label);
    expect(button).toBeDefined();
    await act(async () => button!.click());
  }

  async function pressKey(target: EventTarget, key: string, ctrlKey = false) {
    await act(async () => target.dispatchEvent(new KeyboardEvent('keydown', {
      key, ctrlKey, bubbles: true, cancelable: true,
    })));
  }

  async function attachAnnotation(text: string) {
    await setInputText(await openDrawer(), text);
    await click('[data-asis-drawer-attach="true"]');
  }

  async function switchPlan(id: string, heading: string) {
    await click(`[data-asis-plan-row="${id}"] button`);
    await waitForCondition(() => host.querySelector('h1')?.textContent?.includes(heading) === true, heading);
  }

  async function unmountApp() {
    if (root) await act(async () => root?.unmount());
    root = null;
  }

  afterEach(async () => {
    await unmountApp();
    host?.remove();
    if (previousUrl) setTestUrl(previousUrl);
    resetStorageBackend();
    resetSkillCatalogCache();
    MockEventSource.reset();
    if (hasSavedSendBeacon && typeof navigator !== 'undefined') {
      if (savedSendBeaconDesc) {
        Object.defineProperty(navigator, 'sendBeacon', savedSendBeaconDesc);
      } else {
        delete (navigator as unknown as Record<string, unknown>).sendBeacon;
      }
      hasSavedSendBeacon = false;
      savedSendBeaconDesc = undefined;
    }
    restorePlannerGlobals();
    clearUnifiedDraftStorage();
  });

  test.skipIf(!hasDom)('unified rounds arrive through SSE and preserve unsent feedback', async () => {
    const { api } = await mountApp({ roundFeedback: true });
    await act(async () => { api.bumpPlanVersion(planA, '# 🐙 Bloque 1\n\nMotor mejorado + SSE en vivo.\n'); });
    await waitForCondition(() => host.textContent?.includes('Motor mejorado') === true, 'automatic adoption');
    expect(host.querySelector('[data-asis-conflict-banner="true"]')).toBeNull();
    expect(host.querySelector('.asis-round-r1[data-asis-round-active="true"]')).not.toBeNull();
    expect(host.querySelector('[data-asis-round-why-card]')).toBeNull();
    await act(async () => { api.bumpPlanVersion(planA, '# 🐙 Bloque 1\n\nMotor mejorado + SSE claro en vivo.\n'); });
    await waitForCondition(() => host.textContent?.includes('SSE claro') === true, 'second adoption');
    expect(host.querySelector('.asis-round-r1[data-asis-round-active="true"]')).not.toBeNull();
    expect(host.querySelector('.asis-round-r2[data-asis-round-active="true"]')).not.toBeNull();
    expect([...host.querySelectorAll('[data-asis-round-filter-bar] button')].map(b => b.textContent?.trim())).toEqual(['Todas', 'R1', 'R2', 'Limpia']);
    expect(host.querySelector('del')).toBeNull();
    await attachAnnotation('Keep this draft');
    await act(async () => { api.bumpPlanVersion(planA, '# New version awaiting review'); });
    await waitForCondition(() => !!host.querySelector('[data-asis-conflict-adopt="true"]'), 'unsent feedback banner');
    expect(host.textContent).toContain('SSE claro');
    expect(host.textContent).toContain('Keep this draft');
  });

  test.skipIf(!hasDom)('the unified rail switches and deletes plans and the capsule opens the referenced skills', async () => {
    const { api } = await mountApp({ referencedSkill: true });
    const skillsButton = '[data-asis-capsule-skills="true"]';
    await waitForCondition(() => host.querySelector(skillsButton)?.textContent?.trim() === '1', 'one referenced skill');
    expect(host.querySelector('[data-asis-plan-skill-chips="true"]')).toBeNull();
    await click(skillsButton);
    expect(host.querySelector('[data-asis-skills-view="true"] [data-asis-active-skills-grid="true"]')?.textContent)
      .toContain('audit-fixture');
    await click(skillsButton);

    const rail = host.querySelector('[data-asis-v2-sidebar="true"]')!;
    if (rail.getAttribute('data-collapsed') !== 'true') await click('[data-asis-sidebar-toggle="true"]');
    const trigger = '[data-asis-active-plans-trigger="true"]';
    const cardSelector = '[data-asis-active-plans-card="true"]';
    await click(trigger);
    const card = host.querySelector(cardSelector)!;
    expect(card.getAttribute('data-state')).toBe('open');
    expect(card.querySelector('.asis-v2-workspace-name')?.textContent).toBe('repo-alpha');
    expect(card.textContent).not.toContain('Arquitectura Beta');
    expect(card.querySelector('[aria-selected="true"] [data-asis-user-title="true"]')?.textContent).toBe('🐙 Bloque 1');
    expect(card.querySelector('[aria-selected="true"]')?.textContent).toContain('codex · feat/bloque-1');
    const target = [...card.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((option) => option.textContent?.includes('feedcolors'))!;
    await act(async () => target.click());
    await waitForCondition(() => host.querySelector('h1')?.textContent?.includes('feedcolors') === true, 'switched plan');
    expect(card.getAttribute('data-state')).toBe('closed');

    await click(trigger);
    await click(`${cardSelector} [data-asis-delete-plan="${planB}"]`);
    await waitForCondition(() => host.querySelector('h1')?.textContent?.includes('Bloque 1') === true, 'fallback plan');
    expect(card.querySelector(`[data-asis-delete-plan="${planB}"]`)).toBeNull();
    expect(api.getPlanState(planB)).toBeUndefined();
    expect(api.calls.filter(({ method }) => method === 'DELETE')).toMatchObject([
      { path: `/api/planner/plans/${planB}` },
    ]);
    expect(host.textContent).toContain('Plan eliminado');
  });

  test.skipIf(!hasDom)('distinct T3 threads from the same provider keep globally unique session labels across multiple colliding suffix groups', async () => {
    const planC = 'pln_alpha_deploy_a';
    const planD = 'pln_alpha_deploy_b';
    await mountApp({
      t3Threads: {
        [planA]: { provider: 'codex', threadId: 'thread:mcp:ns:alpha-review:0' },
        [planB]: { provider: 'codex', threadId: 'thread:mcp:ns:beta-review:0' },
        [planC]: { provider: 'codex', threadId: 'thread:mcp:ns:alpha-deploy:0' },
        [planD]: { provider: 'codex', threadId: 'thread:mcp:ns:beta-deploy:0' },
      },
    });
    const rail = host.querySelector('[data-asis-v2-sidebar="true"]')!;
    if (rail.getAttribute('data-collapsed') !== 'true') await click('[data-asis-sidebar-toggle="true"]');
    await click('[data-asis-active-plans-trigger="true"]');
    const card = host.querySelector('[data-asis-active-plans-card="true"]')!;
    const options = [...card.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    const metaFor = (needle: string) =>
      options.find((el) => el.textContent?.includes(needle))?.querySelector('.asis-v2-active-plans-meta')?.textContent;
    const metas = [
      metaFor('Bloque 1'),
      metaFor('feedcolors'),
      metaFor(planC),
      metaFor(planD),
    ];
    expect(metas[0]).toContain('codex · T3 · …alpha-review:0');
    expect(metas[1]).toContain('codex · T3 · …beta-review:0');
    expect(metas[2]).toContain('codex · T3 · …alpha-deploy:0');
    expect(metas[3]).toContain('codex · T3 · …beta-deploy:0');
    expect(new Set(metas).size).toBe(4);
  });

  test.skipIf(!hasDom)('T3 label fallback iterates to a fixed point when full-ID expansion collides with a peer shortened label', async () => {
    const planC = 'pln_alpha_fallback_c';
    const planD = 'pln_alpha_fallback_d';
    await mountApp({
      t3Threads: {
        [planA]: { provider: 'codex', threadId: '…12345678901:a' },
        [planB]: { provider: 'codex', threadId: '…12345678901:12345678901:a' },
        [planC]: { provider: 'codex', threadId: '…98765432109:a' },
        [planD]: { provider: 'codex', threadId: '…98765432109:98765432109:a' },
      },
    });
    const rail = host.querySelector('[data-asis-v2-sidebar="true"]')!;
    if (rail.getAttribute('data-collapsed') !== 'true') await click('[data-asis-sidebar-toggle="true"]');
    await click('[data-asis-active-plans-trigger="true"]');
    const card = host.querySelector('[data-asis-active-plans-card="true"]')!;
    const options = [...card.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    const metaFor = (needle: string) =>
      options.find((el) => el.textContent?.includes(needle))?.querySelector('.asis-v2-active-plans-meta')?.textContent;
    const metas = [
      metaFor('Bloque 1'),
      metaFor('feedcolors'),
      metaFor(planC),
      metaFor(planD),
    ];
    expect(metas[0]).toContain('codex · T3 · …12345678901:a');
    expect(metas[1]).toContain('codex · T3 · …12345678901:12345678901:a');
    expect(metas[2]).toContain('codex · T3 · …98765432109:a');
    expect(metas[3]).toContain('codex · T3 · …98765432109:98765432109:a');
    expect(new Set(metas).size).toBe(4);
  });

  test.skipIf(!hasDom)('clean unified approval submits with one click, including a whitespace-only draft', async () => {
    const { approvals } = await mountApp({ question: true });
    await setInputText(await openDrawer(), '   ');
    await click(approveButton);
    expect(approvalGuard()).toBeNull();
    expect(approvals().map(({ body }) => body)).toEqual([{ approved: true, expectedVersion: 1 }]);
  });

  const modeKey = 'asis-planner-tool-mode';
  const marksKey = `asis-plan-study-marks:${planA}`;
  const tool = (mode: string) => `[data-asis-tool-switcher] [data-asis-tool-mode="${mode}"]`;
  const feedbackUi = '.annotation-toolbar, [data-comment-popover]';
  const studyParagraph = () => [...host.querySelectorAll('article p')].find((p) => p.textContent === 'Read these words first.')!;

  async function selectStudyText() {
    const paragraph = studyParagraph();
    await act(async () => {
      window.getSelection()!.setBaseAndExtent(paragraph.firstChild!, 0, paragraph.querySelector('strong')!.firstChild!, 5);
      paragraph.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
    });
  }

  test.skipIf(!hasDom)('Planner reading tools switch modes while native disclosures and question answers stay active', async () => {
    const previousMode = localStorage.getItem(modeKey);
    const unbridge = bridgeSanitizerDom();
    localStorage.setItem(modeKey, 'interact');
    try {
      await mountApp({ question: true, readingTools: true });
      // Never start stranded outside annotation mode even if an older session persisted Cursor/Resaltador.
      expect(host.querySelector(tool('feedback'))?.getAttribute('aria-pressed')).toBe('true');
      expect(localStorage.getItem(modeKey)).toBeNull();
      await selectStudyText();
      expect(document.querySelector('.annotation-toolbar')).not.toBeNull();

      await click(tool('interact'));
      expect(host.querySelector(tool('interact'))?.getAttribute('aria-pressed')).toBe('true');
      const paragraph = studyParagraph();
      const caret = spyOn(document, 'caretPositionFromPoint').mockReturnValue({ offsetNode: paragraph.firstChild!, offset: 1 } as CaretPosition);
      try {
        await act(async () => {
          paragraph.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerType: 'mouse', bubbles: true }));
          paragraph.dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
        });
        expect(caret).not.toHaveBeenCalled();
      } finally {
        caret.mockRestore();
      }
      expect(document.querySelector(feedbackUi)).toBeNull();
      await selectStudyText();
      expect(window.getSelection()?.toString()).toBe('Read these');
      expect(document.querySelector(feedbackUi)).toBeNull();
      const details = host.querySelector<HTMLDetailsElement>('article details')!;
      await click('article details summary');
      expect(details.open).toBe(true);
      await click('article details summary');
      expect(details.open).toBe(false);
      expect(document.querySelector(feedbackUi)).toBeNull();
      await click(questionChoice);
      expect(host.querySelector(feedbackButton)?.textContent?.trim()).toBe('Enviar respuestas');

      // Switching modes clears stale native selection so the next drag/click works immediately.
      await selectStudyText();
      expect(window.getSelection()?.toString()).toBe('Read these');
      await click(tool('highlight'));
      expect(host.querySelector(tool('highlight'))?.getAttribute('aria-pressed')).toBe('true');
      expect(window.getSelection()?.toString() ?? '').toBe('');
      await act(async () => root!.render(<App key="reloaded" />));
      await waitForCondition(() => !!host.querySelector(`${tool('feedback')}[aria-pressed="true"]`), 'default annotation tool on reload');
      await selectStudyText();
      expect(document.querySelector('.annotation-toolbar')).not.toBeNull();
    } finally {
      unbridge();
      window.getSelection()?.removeAllRanges();
      if (previousMode === null) localStorage.removeItem(modeKey);
      else localStorage.setItem(modeKey, previousMode);
    }
  });

  test.skipIf(!hasDom)('Planner reading tools paint, copy, restore and erase study marks without feedback', async () => {
    const previousMode = localStorage.getItem(modeKey);
    const previousMarks = localStorage.getItem(marksKey);
    const originalCss = Object.getOwnPropertyDescriptor(globalThis, 'CSS')!;
    const originalHighlight = Object.getOwnPropertyDescriptor(globalThis, 'Highlight');
    const highlights = new Map<string, Set<Range>>();
    // happy-dom provides real selections and ranges but no CSS Highlights renderer.
    const css = Object.create(CSS, { highlights: { value: highlights } });
    Object.defineProperty(globalThis, 'CSS', { configurable: true, value: css });
    Object.defineProperty(globalThis, 'Highlight', { configurable: true, value: Set });
    const copy = spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    localStorage.removeItem(marksKey);
    try {
      const { feedback } = await mountApp({ readingTools: true });
      await click(tool('highlight'));
      await selectStudyText();
      expect(host.querySelectorAll('[data-asis-study-color]')).toHaveLength(4);
      await click('[data-asis-study-tools] [aria-label="Copiar selección"]');
      expect(copy).toHaveBeenCalledWith('Read these');
      await click('[data-asis-study-color="blue"]');
      expect(JSON.parse(localStorage.getItem(marksKey)!)).toEqual([
        expect.objectContaining({ color: 'blue', text: 'Read these' }),
      ]);
      const paintedWords = () => [...(highlights.get('asis-study-blue') ?? [])].map((range) => range.toString());
      expect(paintedWords()).toEqual(['Read these']);
      expect(studyParagraph().querySelector('mark')).toBeNull();

      await switchPlan(planB, 'feedcolors');
      expect(paintedWords()).toEqual([]);
      await switchPlan(planA, 'Bloque 1');
      expect(paintedWords()).toEqual(['Read these']);
      await act(async () => root!.render(<App key="reloaded" />));
      await waitForCondition(() => paintedWords()[0] === 'Read these', 'restored local study mark');
      await click(tool('highlight'));
      await selectStudyText();
      await click('[data-asis-study-tools] [aria-label="Quitar marca"]');
      expect(paintedWords()).toEqual([]);
      expect(JSON.parse(localStorage.getItem(marksKey)!)).toEqual([]);
      expect(document.querySelector(feedbackUi)).toBeNull();
      expect(host.querySelector('[data-asis-capsule-comment]')?.textContent).toBe('0');
      expect(feedback).toEqual([]);
    } finally {
      window.getSelection()?.removeAllRanges();
      copy.mockRestore();
      Object.defineProperty(globalThis, 'CSS', originalCss);
      if (originalHighlight) Object.defineProperty(globalThis, 'Highlight', originalHighlight);
      else Reflect.deleteProperty(globalThis, 'Highlight');
      if (previousMode === null) localStorage.removeItem(modeKey);
      else localStorage.setItem(modeKey, previousMode);
      if (previousMarks === null) localStorage.removeItem(marksKey);
      else localStorage.setItem(marksKey, previousMarks);
    }
  });

  test.skipIf(!hasDom)('the approve shortcut submits a clean plan directly', async () => {
    const { approvals } = await mountApp();
    await pressKey(document.body, 'Enter', true);
    expect(approvalGuard()).toBeNull();
    expect(approvals().map(({ body }) => body)).toEqual([{ approved: true, expectedVersion: 1 }]);
  });

  test.skipIf(!hasDom)('the approve shortcut protects an answer and offers to send it', async () => {
    const { approvals, feedback } = await mountApp({ question: true, delivery: 't3_thread' });
    await click(questionChoice);
    expect(host.querySelector(feedbackButton)?.textContent?.trim()).toBe('Enviar respuestas');

    await pressKey(document.body, 'Enter', true);
    expect(approvalGuard()?.textContent).toContain('1 respuesta');
    expect(approvals()).toHaveLength(0);
    expect(feedback).toHaveLength(0);

    await chooseGuardAction('Enviar respuestas');
    expect(approvalGuard()).toBeNull();
    expect(approvals()).toHaveLength(0);
    expect(feedback).toHaveLength(1);
    expect(feedback[0]?.feedback).toContain('Start with a pilot');
    expect(feedback[0]?.annotations).toHaveLength(1);
  });

  test.skipIf(!hasDom)('an annotation alone requires explicit approval without sending', async () => {
    const { approvals, feedback } = await mountApp();
    await attachAnnotation('Keep the rollout gradual.');
    await click(approveButton);
    expect(approvalGuard()?.textContent).toContain('1 anotación');
    expect(approvals()).toHaveLength(0);
    expect(feedback).toHaveLength(0);

    await chooseGuardAction('Aprobar sin enviar');
    expect(approvalGuard()).toBeNull();
    expect(approvals().map(({ body }) => body)).toEqual([{ approved: true, expectedVersion: 1 }]);
    expect(feedback).toHaveLength(0);
  });

  test.skipIf(!hasDom)('Cancel and Escape keep a draft, and sending from the guard includes the draft, annotation and answer', async () => {
    const { approvals, feedback } = await mountApp({ question: true, delivery: 't3_thread' });
    const draft = 'Please also include a fallback.';
    await setInputText(await openDrawer(), draft);
    await click(approveButton);
    expect(approvalGuard()?.textContent).toContain('comentario en borrador');
    expect(approvals()).toHaveLength(0);
    await chooseGuardAction('Cancelar');
    expect(approvalGuard()).toBeNull();
    expect((await openDrawer()).value).toBe(draft);

    const annotation = 'Document the rollout criteria.';
    await attachAnnotation(annotation);
    await setInputText(await openDrawer(), draft);
    await click(questionChoice);
    await click(approveButton);
    expect(approvalGuard()?.textContent).toContain('1 respuesta');
    expect(approvalGuard()?.textContent).toContain('1 anotación');
    await pressKey(document.activeElement!, 'Escape');
    expect(approvalGuard()).toBeNull();
    expect(approvals()).toHaveLength(0);
    expect(feedback).toHaveLength(0);
    expect(host.querySelector<HTMLInputElement>(questionChoice)?.checked).toBe(true);
    expect((await openDrawer()).value).toBe(draft);

    await click(approveButton);
    await chooseGuardAction('Enviar feedback');
    expect(approvalGuard()).toBeNull();
    expect(approvals()).toHaveLength(0);
    expect(feedback).toHaveLength(1);
    for (const text of [draft, annotation, 'Start with a pilot']) {
      expect(feedback[0]?.feedback).toContain(text);
    }
    expect(feedback[0]?.annotations).toHaveLength(2);
  });

  test.skipIf(!hasDom)('switching plans or receiving a new round closes the approval guard and preserves unsent question answers by plan and round', async () => {
    const { api, approvals, feedback } = await mountApp({ question: true, delivery: 't3_thread' });
    const draft = 'Revisit the rollback steps.';
    await click(questionChoice);
    expect(host.querySelector<HTMLInputElement>(questionChoice)?.checked).toBe(true);
    await setInputText(await openDrawer(), draft);
    await click(approveButton);
    expect(approvalGuard()?.textContent).toContain('1 respuesta');

    await switchPlan(planB, 'feedcolors');
    expect(approvalGuard()).toBeNull();
    expect(host.querySelector<HTMLInputElement>(questionChoice)).toBeNull();

    await switchPlan(planA, 'Bloque 1');
    expect(approvalGuard()).toBeNull();
    expect(host.querySelector<HTMLInputElement>(questionChoice)?.checked).toBe(true);
    expect((await openDrawer()).value).toBe(draft);

    await click(approveButton);
    expect(approvalGuard()?.textContent).toContain('1 respuesta');
    await chooseGuardAction('Enviar feedback');
    expect(approvalGuard()).toBeNull();
    expect(feedback).toHaveLength(1);
    expect(feedback[0]?.feedback).toContain('Start with a pilot');
    expect(feedback[0]?.feedback).toContain(draft);
    expect(feedback[0]?.annotations).toHaveLength(1);
    expect(host.querySelector<HTMLInputElement>(questionChoice)?.checked).toBe(false);

    // Sent answers stay cleared after another switch away and back.
    await switchPlan(planB, 'feedcolors');
    await switchPlan(planA, 'Bloque 1');
    expect(host.querySelector<HTMLInputElement>(questionChoice)?.checked).toBe(false);

    // A new round closes the guard and does not carry over prior round answers.
    await click(questionChoice);
    await click(approveButton);
    expect(approvalGuard()).not.toBeNull();
    await act(async () => { api.bumpPlanVersion(planA, '# Revised plan'); });
    expect(approvalGuard()).toBeNull();
    expect(host.querySelector('[data-asis-conflict-adopt="true"]')).not.toBeNull();
    await click('[data-asis-conflict-adopt="true"]');
    await click('[data-asis-conflict-adopt="true"]');
    await waitForCondition(() => host.textContent?.includes('Revised plan') === true, 'adopted v2');
    expect(host.querySelector<HTMLInputElement>(questionChoice)?.checked).toBe(false);
    expect(approvals()).toHaveLength(0);
    expect(feedback).toHaveLength(1);
  });

  test.skipIf(!hasDom)('editing a question answer while feedback delivery is pending preserves the newer choice after completion', async () => {
    let releaseDelivery: (() => void) | null = null;
    const { approvals, feedback } = await mountApp({
      question: true,
      delivery: 't3_thread',
      deferFeedback: () => new Promise<void>((resolve) => { releaseDelivery = resolve; }),
    });
    const choices = () => [...host.querySelectorAll<HTMLInputElement>(questionChoice)];
    expect(choices()).toHaveLength(2);

    // Select the first choice and start feedback delivery.
    await act(async () => choices()[0]!.click());
    expect(choices()[0]?.checked).toBe(true);
    await click(feedbackButton);
    await waitForCondition(() => releaseDelivery !== null && feedback.length === 1, 'deferred feedback request');
    expect(feedback[0]?.feedback).toContain('Start with a pilot');

    // Change the choice while delivery is still in flight, then complete delivery.
    await act(async () => choices()[1]!.click());
    expect(choices()[1]?.checked).toBe(true);
    await act(async () => { releaseDelivery?.(); releaseDelivery = null; });
    await settleDom();

    // Completion must not erase the newer choice; it stays checked, guarded, and sendable across switches.
    expect(choices()[0]?.checked).toBe(false);
    expect(choices()[1]?.checked).toBe(true);
    await switchPlan(planB, 'feedcolors');
    await switchPlan(planA, 'Bloque 1');
    expect(choices()[1]?.checked).toBe(true);

    await click(approveButton);
    expect(approvalGuard()?.textContent).toContain('1 respuesta');
    expect(approvals()).toHaveLength(0);

    // Sending the edited choice clears it once delivery finishes without further edits.
    await chooseGuardAction('Enviar respuestas');
    await waitForCondition(() => releaseDelivery !== null && feedback.length === 2, 'second feedback request');
    expect(feedback[1]?.feedback).toContain('Roll out to everyone');
    await act(async () => { releaseDelivery?.(); releaseDelivery = null; });
    await settleDom();
    expect(choices()[1]?.checked).toBe(false);
  });

  test.skipIf(!hasDom)('a 409 on approval leaves the guard closed and keeps the draft for the conflict flow', async () => {
    const { api, approvals, feedback } = await mountApp();
    const draft = 'Verify the recovery steps.';
    await setInputText(await openDrawer(), draft);
    await click(approveButton);
    expect(approvalGuard()).not.toBeNull();
    api.bumpPlanVersion(planA, '# Revised plan', { silent: true });

    await chooseGuardAction('Aprobar sin enviar');
    await waitForCondition(() => host.querySelector('[data-asis-conflict-adopt="true"]')?.textContent?.includes('Cargar v2') === true,
      '409 conflict prompt');
    expect(approvalGuard()).toBeNull();
    expect(approvals().map(({ body }) => body)).toEqual([{ approved: true, expectedVersion: 1 }]);
    expect(feedback).toHaveLength(0);
    expect((await openDrawer()).value).toBe(draft);
  });

  test.skipIf(!hasDom)('drawer clears a padded draft on delivery and preserves a failed clipboard intent for retry', async () => {
    const clipboard = spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('Clipboard denied'));
    const fallback = Object.getOwnPropertyDescriptor(document, 'execCommand');
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
    try {
      const { options, feedback } = await mountApp({ delivery: 't3_thread' });
      const send = () => click('[data-asis-drawer-send="true"]');
      const draft = 'fix esto \n';
      await setInputText(await openDrawer(), draft);
      await send();
      expect(feedback[0]?.feedback).toBe('fix esto');
      expect((await openDrawer()).value).toBe('');

      await setInputText(await openDrawer(), 'Annotation that needs to survive');
      await click('[data-asis-drawer-attach="true"]');
      await setInputText(await openDrawer(), draft);
      options.delivery = 'stored';
      await send();
      expect(clipboard).toHaveBeenCalledTimes(1);
      expect(host.querySelector<HTMLTextAreaElement>(commentField)?.value).toBe(draft);
      expect(host.querySelector('[aria-label="Anotaciones existentes"]')?.textContent)
        .toContain('Annotation that needs to survive');
      expect(feedback[1]?.annotations).toHaveLength(1);

      await send();
      expect(clipboard).toHaveBeenCalledTimes(2);
      expect(feedback).toHaveLength(3);
      expect(feedback[1]?.idempotencyKey).toBeTruthy();
      expect(feedback[2]).toEqual(feedback[1]);
      expect(host.querySelector<HTMLTextAreaElement>(commentField)?.value).toBe(draft);
    } finally {
      clipboard.mockRestore();
      restoreDocumentMethod('execCommand', fallback);
    }
  });

  test.skipIf(!hasDom)('switching plans closes linked documents and resets annotation state without losing per-plan drafts', async () => {
    // Seed an existing global attachment through the Viewer host callback.
    // The unified chrome hides the global upload button.
    type ViewerRender = React.ForwardRefRenderFunction<unknown, React.ComponentPropsWithoutRef<typeof Viewer>>;
    const viewer = Viewer as typeof Viewer & { render: ViewerRender };
    const render = viewer.render;
    let viewerProps!: React.ComponentPropsWithoutRef<typeof Viewer>;
    const renderSpy = spyOn(viewer, 'render').mockImplementation((props, ref) => {
      viewerProps = props;
      return render(props, ref);
    });
    try {
      await mountApp({ linkedDoc: true });
      await setInputText(await openDrawer(), 'Annotation A');
      await click('[data-asis-drawer-attach="true"]');
      expect(viewerProps.annotations?.some((annotation) => annotation.text === 'Annotation A')).toBe(true);
      await act(async () => viewerProps.onAddGlobalAttachment?.({ path: '/assets/a.png', name: 'A' }));
      expect(viewerProps.globalAttachments).toEqual([{ path: '/assets/a.png', name: 'A' }]);
      const undo = async () => {
        const key = new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true });
        await act(async () => { document.body.dispatchEvent(key); });
        return key.defaultPrevented;
      };
      expect(await undo()).toBe(true);
      expect(viewerProps.annotations).toEqual([]);
      await setInputText(await openDrawer(), 'Another annotation A');
      await click('[data-asis-drawer-attach="true"]');
      await setInputText(await openDrawer(), 'Draft A');
      await click('[aria-label="Cerrar comentario"]');

      await switchPlan(planB, 'feedcolors');
      expect(await undo()).toBe(false);
      expect(viewerProps.annotations).toEqual([]);
      expect(viewerProps.globalAttachments).toEqual([]);
      expect((await openDrawer()).value).toBe('');
      await click('[aria-label="Cerrar comentario"]');
      await switchPlan(planA, 'Bloque 1');
      expect((await openDrawer()).value).toBe('Draft A');
      await click('[aria-label="Cerrar comentario"]');

      const linked = [...host.querySelectorAll('a')].find((link) => link.textContent === 'Read design');
      expect(linked).toBeDefined();
      await act(async () => linked!.click());
      await waitForCondition(() => host.querySelector('h1')?.textContent === 'Linked design', 'linked document');
      expect(viewerProps.linkedDocInfo?.filepath).toBe('/tmp/repo-alpha/design.md');
      await switchPlan(planB, 'feedcolors');
      expect(viewerProps.linkedDocInfo).toBeNull();
      expect(viewerProps.annotations).toEqual([]);
      expect(viewerProps.globalAttachments).toEqual([]);
      await switchPlan(planA, 'Bloque 1');
      expect((await openDrawer()).value).toBe('Draft A');
    } finally {
      renderSpy.mockRestore();
    }
  });

  test.skipIf(!hasDom)('unified skills, image upload and server-backed preferences avoid the legacy API routes', async () => {
    const defaultUpload = getUploadTransport();
    const oldName = configStore.get('displayName');
    const { requests } = await mountApp();
    try {
      expect(requests).toContain('/api/planner/skills');
      await expect(getUploadTransport().upload(new File(['fixture'], 'image.png', { type: 'image/png' })))
        .rejects.toThrow('La carga de imágenes no está disponible');
      await act(async () => {
        configStore.set('displayName', 'Unified test name');
        window.dispatchEvent(new Event('pagehide'));
        // This write is still queued when the App releases the transport.
        configStore.set('displayName', 'Unified test name after pagehide');
      });
      await unmountApp();
      window.dispatchEvent(new Event('pagehide'));
      expect(getUploadTransport()).toBe(defaultUpload);
      expect(requests.filter((path) => ['/api/skills', '/api/upload', '/api/config'].includes(path))).toEqual([]);
    } finally {
      await unmountApp();
      configStore.setLocal('displayName', oldName);
    }
  });

  test.skipIf(!hasDom)('Unified planner draft persistence restores annotations and comment draft across reload and clears on feedback', async () => {
    const draftKey = `asis-unified-draft:${planA}`;
    const previousDraft = localStorage.getItem(draftKey);
    localStorage.removeItem(draftKey);
    try {
      const { feedback } = await mountApp({ delivery: 't3_thread' });
      await attachAnnotation('Keep this rollout note.');
      await setInputText(await openDrawer(), 'General reload draft');
      await click('[aria-label="Cerrar comentario"]');

      await act(async () => root!.render(<App key="reloaded" />));
      await waitForCondition(
        () => host.querySelector('[data-asis-capsule-comment]')?.textContent === '1',
        'restored annotation count after reload',
      );
      expect((await openDrawer()).value).toBe('General reload draft');
      await click('[aria-label="Cerrar comentario"]');

      await click(feedbackButton);
      expect(feedback).toHaveLength(1);
      expect(feedback[0]?.feedback).toContain('General reload draft');
      expect(feedback[0]?.feedback).toContain('Keep this rollout note.');
      expect(localStorage.getItem(draftKey)).toBeNull();

      await act(async () => root!.render(<App key="reloaded-after-send" />));
      await waitForCondition(
        () => host.querySelector('[data-asis-capsule-comment]')?.textContent === '0',
        'clean annotation count after feedback reload',
      );
      expect((await openDrawer()).value).toBe('');
    } finally {
      if (previousDraft === null) localStorage.removeItem(draftKey);
      else localStorage.setItem(draftKey, previousDraft);
    }
  });

  test.skipIf(!hasDom)('Unified planner draft repaints text highlights after reload and survives plan switch with answers and linked docs', async () => {
    const draftKey = `asis-unified-draft:${planA}`;
    const previousDraft = localStorage.getItem(draftKey);
    localStorage.removeItem(draftKey);
    try {
      await mountApp({ readingTools: true, question: true, linkedDoc: true });
      await attachAnnotation('Keep this rollout note.');
      await click(questionChoice);
      await setInputText(await openDrawer(), 'Draft with highlight');
      await click('[aria-label="Cerrar comentario"]');

      // Wait for debounced draft persistence and inject a text-range highlight annotation
      // on the exact current roundKey to verify DOM highlight repaint on reload.
      await waitForCondition(() => localStorage.getItem(draftKey) !== null, 'saved unified draft');
      const stored = JSON.parse(localStorage.getItem(draftKey)!) as {
        version: number;
        roundKey: string;
        annotations: Array<Record<string, unknown>>;
        commentDraft: string;
        updatedAt: number;
      };
      const textHighlightId = 'ann-text-reload-1';
      stored.annotations.push({
        id: textHighlightId,
        blockId: 'block-study',
        startOffset: 0,
        endOffset: 10,
        type: 'COMMENT',
        text: 'Inline note on study text',
        originalText: 'Read these words first.',
        createdA: Date.now(),
      });
      localStorage.setItem(draftKey, JSON.stringify(stored));

      // 1. Reload (F5): text-range highlight must be repainted in the DOM.
      await act(async () => root!.render(<App key="reloaded-with-mark" />));
      await waitForCondition(
        () => Boolean(host.querySelector(`[data-highlight-id="${textHighlightId}"], [data-bind-id="${textHighlightId}"]`)),
        'repainted text highlight mark after reload',
      );

      // 2. Switch planA -> planB -> planA while a question answer is present:
      //    must merge and preserve all annotations (not drop them because answer count > 0).
      await switchPlan(planB, 'feedcolors');
      await switchPlan(planA, 'Bloque 1');
      await waitForCondition(
        () => host.querySelector('[data-asis-capsule-comment]')?.textContent === '3',
        'merged annotations preserved after plan switch with question answer',
      );
      await waitForCondition(
        () => Boolean(host.querySelector(`[data-highlight-id="${textHighlightId}"], [data-bind-id="${textHighlightId}"]`)),
        'repainted text highlight mark after switching back to planA',
      );

      // 3. Opening a linked doc must not overwrite or wipe planA's saved draft.
      const linkedAnchor = [...host.querySelectorAll<HTMLAnchorElement>('a')].find((a) =>
        a.textContent?.includes('Read design'),
      );
      expect(linkedAnchor).toBeDefined();
      await act(async () => linkedAnchor!.click());
      await waitForCondition(() => host.textContent?.includes('Design doc') === true || host.querySelector('[data-asis-linked-doc-back]') !== null || host.textContent?.includes('design.md') === true, 'linked doc opened');
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 220));
      });
      const draftAfterLinkedDoc = JSON.parse(localStorage.getItem(draftKey) ?? 'null') as {
        annotations: Array<{ id: string }>;
        commentDraft: string;
      } | null;
      expect(draftAfterLinkedDoc).not.toBeNull();
      expect(draftAfterLinkedDoc?.annotations.some((item) => item.id === textHighlightId)).toBe(true);
      expect(draftAfterLinkedDoc?.commentDraft).toBe('Draft with highlight');
    } finally {
      if (previousDraft === null) localStorage.removeItem(draftKey);
      else localStorage.setItem(draftKey, previousDraft);
    }
  });
});

function clearUnifiedDraftStorage() {
  if (typeof localStorage === 'undefined') return;
  for (let i = localStorage.length - 1; i >= 0; i -= 1) {
    const key = localStorage.key(i);
    if (key?.startsWith('asis-unified-draft:')) {
      localStorage.removeItem(key);
    }
  }
}

describe('AsisNotesPopover live SSE sync', () => {
  test.skipIf(!hasDom)('AsisNotesPopover reloads notes live on concept_notes.updated without overwriting dirty local edits', async () => {
    MockEventSource.reset();
    definePlannerGlobal('EventSource', MockEventSource);
    let serverRevision = 1;
    let serverNotes = [
      { id: 'n1', title: 'Nota inicial', runs: [{ text: 'Texto base', by: 'human' }], updatedAt: '2026-12-04T00:00:00.000Z' },
    ];
    let getCount = 0;

    definePlannerGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.endsWith('/api/planner/plans/pln_notes_live/concept-notes') && method === 'GET') {
        getCount++;
        return new Response(JSON.stringify({
          projectId: 'prj_notes_live',
          revision: serverRevision,
          notes: serverNotes,
          updatedAt: '2026-12-04T00:00:00.000Z',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/api/planner/plans/pln_notes_live/concept-notes') && method === 'PUT') {
        serverRevision += 1;
        return new Response(JSON.stringify({
          projectId: 'prj_notes_live',
          revision: serverRevision,
          notes: serverNotes,
          updatedAt: '2026-12-04T00:00:01.000Z',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(<AsisNotesPopover planId="pln_notes_live" projectId="prj_notes_live" />);
      });
      await waitForCondition(() => getCount >= 1, 'initial concept-notes GET');

      const trigger = container.querySelector<HTMLButtonElement>('button[data-asis-notes-trigger="true"]');
      expect(trigger).not.toBeNull();
      await act(async () => { trigger!.click(); });

      const titleInput = container.querySelector<HTMLInputElement>('input[aria-label="Título de la nota"]');
      expect(titleInput?.value).toBe('Nota inicial');

      // Server updates notes via CLI (`by: "ai"`) and emits concept_notes.updated SSE.
      serverRevision = 2;
      serverNotes = [
        { id: 'n1', title: 'Nota inicial', runs: [{ text: 'Texto base', by: 'human' }, { text: '\nAporte AI', by: 'ai' }], updatedAt: '2026-12-04T00:01:00.000Z' },
      ];
      const es = MockEventSource.instances.find((instance) => instance.readyState !== MockEventSource.CLOSED);
      expect(es).toBeDefined();

      await act(async () => {
        es!.emit('concept_notes.updated', {
          type: 'concept_notes.updated',
          projectId: 'prj_notes_live',
          planId: 'pln_notes_live',
          revision: 2,
          timestamp: '2026-12-04T00:01:00.000Z',
        });
      });

      await waitForCondition(
        () => container.querySelector<HTMLTextAreaElement>('textarea')?.value.includes('Aporte AI') ?? false,
        'live SSE reload of concept notes',
      );
      expect(getCount).toBe(2);

      // Now simulate a local unsaved edit (dirty debounce timer active).
      const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      await act(async () => {
        setter.call(textarea, 'Borrador local sin guardar');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      });

      // Another SSE arrives while local edit is dirty: must NOT overwrite local text.
      serverRevision = 3;
      serverNotes = [
        { id: 'n1', title: 'Nota inicial', runs: [{ text: 'Texto remoto', by: 'ai' }], updatedAt: '2026-12-04T00:02:00.000Z' },
      ];
      await act(async () => {
        es!.emit('concept_notes.updated', {
          type: 'concept_notes.updated',
          projectId: 'prj_notes_live',
          planId: 'pln_notes_live',
          revision: 3,
          timestamp: '2026-12-04T00:02:00.000Z',
        });
      });

      expect(getCount).toBe(2);
      expect(container.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Borrador local sin guardar');
    } finally {
      await act(async () => { root.unmount(); });
      container.remove();
      MockEventSource.reset();
    }
  });

  test.skipIf(!hasDom)('AsisNotesPopover merges AI notes on 409 conflict without losing either side and reloads on SSE catch-up', async () => {
    MockEventSource.reset();
    definePlannerGlobal('EventSource', MockEventSource);
    let serverRevision = 1;
    let serverNotes: Array<{ id: string; title: string; runs: Array<{ text: string; by: string }>; updatedAt: string }> = [
      { id: 'n1', title: 'Nota humana', runs: [{ text: 'Inicial', by: 'human' }], updatedAt: '2026-12-04T00:00:00.000Z' },
    ];
    let getCount = 0;
    let putCount = 0;

    definePlannerGlobal('fetch', (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.endsWith('/api/planner/plans/pln_notes_merge/concept-notes') && method === 'GET') {
        getCount++;
        return new Response(JSON.stringify({
          projectId: 'prj_notes_merge',
          revision: serverRevision,
          notes: serverNotes,
          updatedAt: '2026-12-04T00:00:00.000Z',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.endsWith('/api/planner/plans/pln_notes_merge/concept-notes') && method === 'PUT') {
        putCount++;
        const payload = JSON.parse(String(init?.body ?? '{}')) as {
          expectedRevision: number;
          notes: typeof serverNotes;
        };
        if (payload.expectedRevision !== serverRevision) {
          return new Response(JSON.stringify({
            error: 'revision_conflict',
            current: {
              projectId: 'prj_notes_merge',
              revision: serverRevision,
              notes: serverNotes,
              updatedAt: '2026-12-04T00:01:00.000Z',
            },
          }), { status: 409, headers: { 'Content-Type': 'application/json' } });
        }
        serverRevision += 1;
        serverNotes = payload.notes;
        return new Response(JSON.stringify({
          projectId: 'prj_notes_merge',
          revision: serverRevision,
          notes: serverNotes,
          updatedAt: '2026-12-04T00:02:00.000Z',
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(<AsisNotesPopover planId="pln_notes_merge" projectId="prj_notes_merge" />);
      });
      await waitForCondition(() => getCount >= 1, 'initial concept-notes GET');
      const trigger = container.querySelector<HTMLButtonElement>('button[data-asis-notes-trigger="true"]');
      expect(trigger).not.toBeNull();
      await act(async () => { trigger!.click(); });
      await waitForCondition(
        () => container.querySelector<HTMLInputElement>('input[aria-label="Título de la nota"]')?.value === 'Nota humana',
        'initial note loaded',
      );

      // User starts typing locally (debounce pending at revision 1).
      const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      await act(async () => {
        setter.call(textarea, 'Edición humana concurrente');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      });

      // Meanwhile, an AI agent writes a brand-new note on the server (revision -> 2) and emits SSE.
      serverRevision = 2;
      serverNotes = [
        { id: 'n1', title: 'Nota humana', runs: [{ text: 'Inicial', by: 'human' }], updatedAt: '2026-12-04T00:00:00.000Z' },
        { id: 'n-ai', title: 'Hallazgo IA', runs: [{ text: 'Descubrimiento del agente', by: 'ai' }], updatedAt: '2026-12-04T00:01:00.000Z' },
      ];
      const es = MockEventSource.instances.find((instance) => instance.readyState !== MockEventSource.CLOSED)!;
      await act(async () => {
        es.emit('concept_notes.updated', {
          type: 'concept_notes.updated',
          projectId: 'prj_notes_merge',
          planId: 'pln_notes_merge',
          revision: 2,
          timestamp: '2026-12-04T00:01:00.000Z',
        });
      });

      // Wait for debounced save to hit 409, merge, and retry successfully (putCount === 2, serverRevision === 3).
      await waitForCondition(() => putCount >= 2 && serverRevision === 3, '409 merge retry completed');
      expect(serverNotes.map((n) => n.id)).toEqual(['n1', 'n-ai']);
      expect(serverNotes.find((n) => n.id === 'n1')?.runs.map((r) => r.text).join('')).toBe('Edición humana concurrente');
      expect(serverNotes.find((n) => n.id === 'n-ai')?.runs[0]?.text).toBe('Descubrimiento del agente');

      // Simulate an SSE drop + reconnect (onCatchUp) after server advances to revision 4.
      serverRevision = 4;
      serverNotes = [
        ...serverNotes,
        { id: 'n-ai-2', title: 'Tras reconexión', runs: [{ text: 'Nota tras catch-up', by: 'ai' }], updatedAt: '2026-12-04T00:03:00.000Z' },
      ];
      await act(async () => {
        es.onerror?.(new Event('error'));
        es.emit('ready', {});
      });
      await waitForCondition(() => getCount >= 2, 'catch-up GET triggered');
      await waitForCondition(
        () => container.querySelector('.asis-notes-counter')?.textContent?.trim() === '1/3',
        'catch-up reload picked up third note',
      );
    } finally {
      await act(async () => { root.unmount(); });
      container.remove();
      MockEventSource.reset();
    }
  });
});

function restoreDocumentMethod(key: 'execCommand', descriptor: PropertyDescriptor | undefined) {
  if (descriptor) Object.defineProperty(document, key, descriptor);
  else Reflect.deleteProperty(document, key);
}
