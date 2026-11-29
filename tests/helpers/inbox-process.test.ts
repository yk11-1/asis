import { describe, expect, test } from 'bun:test';
import { isInboxServerCommand, isInboxServerCommandLine, parseProcCmdline } from './inbox-process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentConnectFindings, agentHomeFindings, homePathFindings, inboxServerFindings, signalFindings } from './real-inbox-scan';
import { resolveBinaryOverride } from '../e2e/asis-planner-world';

describe('Inbox server command identity', () => {
  test('accepts server executables and source entry, rejects unrelated and client commands', () => {
    for (const args of [
      ['/tmp/asis', 'inbox', '--no-open'], ['/tmp/asis-debug', 'inbox'],
      ['/tmp/plannotator', 'inbox'], ['/tmp/plannotator-test', 'inbox', '--background', '--tailscale'],
      ['bun', '/tmp/index.ts', 'inbox', '--no-open', '--phones'],
      ['bun', '--preload', '/tmp/preload.ts', '/tmp/index.ts', 'inbox', '--no-open'],
      ['bun', '--define', '__CLI_VERSION__="0.28.10"', '/repo/apps/hook/server/index.ts', 'inbox', '--no-open'],
      ['bun', '--define=KEY=value', '-r', '/tmp/preload.ts', '/tmp/index.ts', 'inbox'],
      ['bun', '--preload=/tmp/preload.ts', '--bun', '--no-macros', '/tmp/index.ts', 'inbox'],
      ['bun', 'run', '/tmp/index.ts', 'inbox', '--no-open'],
      ['/bin/sh', '/tmp/scratch/bin/plannotator', 'inbox'],
      ['/bin/sh', '/tmp/scratch/bin/asis', 'inbox', '--no-open'],
    ]) expect(isInboxServerCommand(args)).toBe(true);
    for (const args of [
      ['grep', 'asis', 'inbox'], ['/tmp/asis', 'inbox', 'mcp'], ['/tmp/asis', 'inbox', 'call'],
      ['/tmp/plannotator', 'inbox', 'status'], ['/tmp/asis', 'inbox', 'stop'], ['/tmp/asis', 'inbox', 'restart'],
      ['bash', '-c', 'asis', 'inbox'], ['/bin/sh', '-c', 'plannotator inbox'], ['sh', 'asis', 'inbox'],
      ['bun', '-e', 'index.ts', 'inbox'], ['bun', '--eval', 'index.ts', 'inbox'],
      ['bun', '--eval=0//index.ts', 'inbox'], ['bun', '--print=0//index.ts', 'inbox'],
      ['-bun', '/tmp/index.ts', 'inbox'],
      ['bun', '-p', 'index.ts', 'inbox'], ['bun', '--unknown', 'index.ts', 'inbox'],
      ['node', '-e', 'index.ts', 'inbox'], ['bun', '/tmp/asis', 'inbox'], ['/tmp/index.ts', 'inbox'],
      ['bun', '/tmp/other.ts', 'inbox'], ['/tmp/not-asis', 'inbox'],
    ]) expect(isInboxServerCommand(args)).toBe(false);
  });
});

test('proc command lines preserve empty arguments', () => {
  const empty = parseProcCmdline('/tmp/asis\0\0inbox\0');
  expect(empty).toEqual(['/tmp/asis', '', 'inbox']);
  expect(isInboxServerCommand(empty)).toBe(false);
  expect(isInboxServerCommand(parseProcCmdline('/tmp/asis\0inbox\0'))).toBe(true);
  expect(parseProcCmdline('')).toEqual([]);
});

test('ps command lines preserve spaces without accepting shell commands or clients', () => {
  for (const line of [
    '/Users/test/My Worktree/plannotator inbox',
    '/Users/test/My Worktree/asis inbox --no-open',
    '/bin/sh /Users/test/My Worktree/plannotator inbox',
    'bun --define __CLI_VERSION__="0.28.10" /Users/test/My Worktree/index.ts inbox --no-open',
    './dist/asis-debug inbox --tailscale',
    'dist/asis inbox', '/asis inbox',
  ]) expect(isInboxServerCommandLine(line, { fileExists: (path) => path.startsWith('/Users/test/My Worktree/') })).toBe(true);
  for (const line of [
    'bash -c /tmp/asis inbox', 'bash -c asis inbox', 'grep asis inbox', 'grep /tmp/asis inbox',
    'bun --eval=0//index.ts inbox', 'bun --print=0//index.ts inbox',
    '/Users/test/My Worktree/plannotator inbox mcp', '/Users/test/My Worktree/asis inbox call',
  ]) expect(isInboxServerCommandLine(line)).toBe(false);
  for (const comm of [undefined, '/usr/bin/grep']) {
    expect(isInboxServerCommandLine('/usr/bin/grep /tmp/asis inbox', { comm })).toBe(false);
  }
  for (const comm of [undefined, 'bun']) {
    expect(isInboxServerCommandLine('bun /tmp/non-planner /tmp/index.ts inbox', { comm })).toBe(false);
  }
  expect(isInboxServerCommandLine('/bin/sh /tmp/non-planner /tmp/plannotator inbox', { comm: '/bin/sh' })).toBe(false);
  expect(isInboxServerCommandLine('/Users/test/My Worktree/plannotator inbox', { comm: '/Users/test/My Worktree/plannotator', fileExists: (path) => path === '/Users/test/My Worktree/plannotator' })).toBe(true);
  expect(isInboxServerCommandLine('/bin/sh /Users/test/My Worktree/plannotator inbox', { comm: '/bin/sh', fileExists: (path) => path === '/Users/test/My Worktree/plannotator' })).toBe(true);
  expect(isInboxServerCommandLine('/bin/sh /Users/test/My Worktree/plannotator inbox', { comm: '/bin/sh', fileExists: (path) => path === '/Users/test/My' || path === '/Users/test/My Worktree/plannotator' })).toBe(false);
  expect(isInboxServerCommandLine('bun --define __CLI_VERSION__="0.28.10" /Users/test/My Worktree/index.ts inbox --no-open', { comm: 'bun', fileExists: (path) => path === '/Users/test/My Worktree/index.ts' })).toBe(true);
});

test('empty explicit binary overrides fail before any fallback', () => {
  expect(() => resolveBinaryOverride({ ASIS_E2E_BINARY: '' })).toThrow('ASIS_E2E_BINARY is set but empty');
  expect(() => resolveBinaryOverride({ ASIS_E2E_BINARY: '', PLANNOTATOR_E2E_BINARY: '/tmp/example' })).toThrow('ASIS_E2E_BINARY is set but empty');
  expect(() => resolveBinaryOverride({ ASIS_E2E_BINARY: '   ' })).toThrow('ASIS_E2E_BINARY is set but empty');
  expect(() => resolveBinaryOverride({ PLANNOTATOR_E2E_BINARY: '' })).toThrow('PLANNOTATOR_E2E_BINARY is set but empty');
  expect(() => resolveBinaryOverride({ PLANNOTATOR_E2E_BINARY: '   ' })).toThrow('PLANNOTATOR_E2E_BINARY is set but empty');
  expect(resolveBinaryOverride({})).toBeUndefined();
  expect(resolveBinaryOverride({ ASIS_E2E_BINARY: '/tmp/a', PLANNOTATOR_E2E_BINARY: '/tmp/b' })).toBe('/tmp/a');
});

test('Planner E2E files obey the real-Inbox source guards', () => {
  for (const file of ['asis-planner-world.ts', 'asis-planner-smoke.spec.ts']) {
    const source = readFileSync(join(import.meta.dir, '../e2e', file), 'utf8');
    expect(signalFindings(source)).toEqual([]);
    expect(homePathFindings(source)).toEqual([]);
    expect(agentHomeFindings(source)).toEqual([]);
    expect(agentConnectFindings(source)).toEqual([]);
    expect(inboxServerFindings(source, !file.endsWith('.spec.ts'))).toEqual([]);
  }
});
