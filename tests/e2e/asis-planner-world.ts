/** A real Planner server with all persistent state confined to an Inbox scratch folder. */
import { spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, delimiter } from 'node:path';
import { inboxScratch, scratchEnv, rememberInboxOf, removeInboxScratch } from './inbox-scratch';
import { stopOwnedInboxChild } from '../helpers/inbox-process';
import { NO_BROWSER } from '../helpers/no-browser';

const repo = resolve(__dirname, '../..');
const forbidden = [19480, 45283, 59812];

export interface PlannerGateInput {
  cwd: string;
  markdown: string;
  filePath: string;
  threadId?: string;
}

export interface PlannerGateReceipt {
  planId: string;
  gateId: string;
  projectId: string;
  version: number;
  isNewVersion: boolean;
  url: string;
}

export function resolveBinaryOverride(env: NodeJS.ProcessEnv): string | undefined {
  const key = env.ASIS_E2E_BINARY !== undefined ? 'ASIS_E2E_BINARY'
    : env.PLANNOTATOR_E2E_BINARY !== undefined ? 'PLANNOTATOR_E2E_BINARY' : undefined;
  if (!key) return undefined;
  const value = env[key]!;
  if (!value.trim()) throw new Error(`${key} is set but empty; pass an executable path or unset it`);
  return resolve(value);
}

export async function startAsisPlannerWorld(prefix = 'asis-planner-e2e-') {
  for (const key of ['ASIS_PORT', 'PLANNOTATOR_PORT', 'PLANNOTATOR_LIVE_PORT', 'ASIS_LIVE_PORT', 'ASIS_PLANNER_PORT']) {
    if (forbidden.includes(Number(process.env[key]))) throw new Error(`Refusing forbidden ${key}`);
  }
  const binary = resolveBinaryOverride(process.env);
  if (binary) {
    try {
      accessSync(binary, constants.X_OK);
      if (!statSync(binary).isFile()) throw new Error('not a file');
    } catch { throw new Error(`E2E binary is missing or not executable: ${binary}`); }
  } else {
    for (const name of ['index.html', 'inbox.html']) {
      if (!existsSync(join(repo, 'apps/hook/dist', name))) throw new Error(`Missing apps/hook/dist/${name}; run bun run build first`);
    }
  }
  const root = inboxScratch(prefix);
  const dataDir = join(root, 'data');
  const ghLog = join(root, 'gh-calls');
  let child: ChildProcess | undefined;
  let stderr = '';
  let spawnError: Error | undefined;
  let closed: Promise<void> | undefined;
  const close = () => closed ??= (async () => {
    if (child) await stopOwnedInboxChild(child, root);
    const ghCalled = existsSync(ghLog);
    await removeInboxScratch(root);
    if (ghCalled) throw new Error('Scratch Planner unexpectedly invoked gh');
  })();
  try {
    const binDir = join(root, 'bin');
    mkdirSync(binDir, { recursive: true });
    // The path is passed through the environment, never interpolated into shell code.
    writeFileSync(join(binDir, 'gh'), '#!/bin/sh\nprintf "called\\n" >> "$ASIS_E2E_GH_LOG"\nexit 1\n', { mode: 0o755 });
    const command = binary ?? 'bun';
    const args = binary ? ['inbox', '--no-open'] : [resolve(repo, 'apps/hook/server/index.ts'), 'inbox', '--no-open'];
    child = spawn(command, args, {
      cwd: root,
      env: {
        PATH: `${binDir}${delimiter}${process.env.PATH ?? '/usr/bin:/bin'}`,
        ...scratchEnv(root),
        ASIS_DATA_DIR: dataDir,
        ASIS_STATE_DIR: join(root, 'state'),
        ASIS_BROWSER: NO_BROWSER,
        ASIS_PLANNER_PORT: '0',
        PLANNOTATOR_TEST_SANDBOX: '1',
        PLANNOTATOR_INBOX_CONNECT: '0',
        PLANNOTATOR_UPDATE_CHECK: '0',
        ASIS_UPDATE_CHECK: '0',
        PLANNOTATOR_INBOX_TAILSCALE: '0',
        ASIS_INBOX_TAILSCALE: '0',
        PLANNOTATOR_TAILSCALE: '0',
        ASIS_TAILSCALE: '0',
        PLANNOTATOR_INBOX_CF_ACCESS: '0',
        ASIS_INBOX_CF_ACCESS: '0',
        ASIS_E2E_GH_LOG: ghLog,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
      },
      stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true,
    });
    child.on('error', (error) => { spawnError = error; });
    child.stderr?.on('data', (chunk) => { stderr += String(chunk); });
    const registryPath = join(dataDir, 'inbox', 'inbox.json');
    const deadline = Date.now() + 20_000;
    while (!existsSync(registryPath)) {
      if (spawnError || child.exitCode !== null || child.signalCode !== null) throw new Error(`Inbox startup failed: ${spawnError ?? stderr}`);
      if (Date.now() >= deadline) throw new Error(`Inbox registry timed out: ${stderr}`);
      await new Promise((done) => setTimeout(done, 50));
    }
    rememberInboxOf(dataDir);
    const registry = JSON.parse(readFileSync(registryPath, 'utf8')) as { pid: number; port: number; token: string };
    if (registry.pid !== child.pid) throw new Error('Scratch Inbox registry does not belong to its child');
    if (!Number.isInteger(registry.port) || registry.port < 1 || registry.port > 65535 || forbidden.includes(registry.port)) {
      throw new Error(`Refusing bound Planner port ${registry.port}`);
    }
    if (!registry.token) throw new Error('Scratch Inbox registry has no token');
    const { port, token } = registry;
    const origin = `http://127.0.0.1:${port}`;
    async function request(path: string, init?: RequestInit) {
      const response = await fetch(`${origin}${path}`, init);
      if (!response.ok) throw new Error(`${path}: HTTP ${response.status}: ${await response.text()}`);
      return response.json();
    }
    const health = await request('/api/inbox/health') as { pid?: number };
    if (health.pid !== child.pid) throw new Error('Scratch Inbox health did not identify the owned child');
    return {
      root, dataDir, origin, plannerUrl: `${origin}/planner`, port, token,
      createProject(name: string) {
        if (!/^[\w-]+$/.test(name)) throw new Error('Invalid scratch project name');
        const path = join(root, 'projects', name);
        mkdirSync(path, { recursive: true });
        return path;
      },
      async pushPlan(input: PlannerGateInput): Promise<PlannerGateReceipt> {
        return await request('/api/planner/gates', {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input),
        }) as PlannerGateReceipt;
      },
      async listPlans() { return await request('/api/planner/plans'); },
      close,
    };
  } catch (error) {
    try { await close(); } catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Planner startup and cleanup failed'); }
    throw error;
  }
}
