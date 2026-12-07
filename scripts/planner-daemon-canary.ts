/**
 * Standalone real-process canary for `asis daemon`.
 *
 * Verifies the entire `asis daemon` lifecycle in an isolated temp sandbox:
 * boot (`daemon --background`), registry (`0o600`, no `inbox/`), health &
 * skills endpoints, `plan publish` byte-for-byte SHA-256 preservation, HTML
 * embed round-trip, `daemon status --json`, `daemon restart` (same port,
 * rotated token/session, plan content preserved), `daemon stop`, and full
 * sandbox cleanup.
 *
 * Usage:
 *   bun run scripts/planner-daemon-canary.ts [--source <file>]
 */

import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  daemonRegistryPath,
  isDaemonPidAlive,
  readDaemonRegistry,
  stopDaemon,
} from "../packages/server/planner";
import {
  HOOK_DIST_DIR,
  removeStubbedHtml,
  stubHookDistHtml,
} from "../tests/helpers/hook-dist-stub";
import { NO_BROWSER } from "../tests/helpers/no-browser";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const CLI_ENTRY = resolve(REPO_ROOT, "apps", "hook", "server", "index.ts");

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Canary assertion failed: ${message}`);
  }
}

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function parseSourceArg(argv: readonly string[]): string {
  let source = "README.md";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--source") {
      const next = argv[++i];
      if (!next) throw new Error("--source requires a file path");
      source = next;
    } else if (arg.startsWith("--source=")) {
      source = arg.slice("--source=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return resolve(process.cwd(), source);
}

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runCli(
  args: readonly string[],
  options: {
    cwd: string;
    env: Record<string, string | undefined>;
    stdin?: string | Uint8Array;
  },
): Promise<CliResult> {
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(options.env)) {
    if (v !== undefined) cleanEnv[k] = v;
  }
  const proc = Bun.spawn([process.execPath, "run", CLI_ENTRY, ...args], {
    cwd: options.cwd,
    env: cleanEnv,
    stdin: options.stdin !== undefined ? new Blob([options.stdin]) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

function runGit(args: readonly string[], cwd: string): void {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`);
  }
}

async function main(): Promise<void> {
  const sourcePath = parseSourceArg(process.argv.slice(2));
  const sourceBytes = readFileSync(sourcePath);
  const digest = sha256(sourceBytes);

  const runId = randomBytes(6).toString("hex");
  const sandboxRoot = realpathSync(mkdtempSync(join(tmpdir(), `asis-daemon-canary-${runId}-`)));
  const home = join(sandboxRoot, "home");
  const canaryBase = join(sandboxRoot, "_canary", runId);
  const dataDir = join(canaryBase, "data");
  const repoDir = join(canaryBase, "repo");
  const stateDir = join(sandboxRoot, "state");

  let stubs: string[] = [];

  try {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    mkdirSync(repoDir, { recursive: true });
    chmodSync(home, 0o700);

    // 2. Real git repo holding a copy of the source Markdown file.
    const repoDocName = basename(sourcePath);
    copyFileSync(sourcePath, join(repoDir, repoDocName));
    runGit(["init", "-q"], repoDir);
    runGit(["config", "user.name", "Canary"], repoDir);
    runGit(["config", "user.email", "canary@example.test"], repoDir);
    runGit(["add", repoDocName], repoDir);
    runGit(["commit", "-q", "-m", "canary fixture"], repoDir);

    // 3. Stub hook dist HTML only if apps/hook/dist/index.html is missing.
    if (!existsSync(join(HOOK_DIST_DIR, "index.html"))) {
      stubs = stubHookDistHtml();
    }

    const baseEnv: Record<string, string | undefined> = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: home,
      USERPROFILE: home,
      TMPDIR: tmpdir(),
      ASIS_DATA_DIR: dataDir,
      PLANNOTATOR_DATA_DIR: dataDir,
      ASIS_STATE_DIR: stateDir,
      ASIS_BROWSER: NO_BROWSER,
      PLANNOTATOR_BROWSER: NO_BROWSER,
      BROWSER: NO_BROWSER,
      ASIS_PLANNER_PORT: "0",
      PLANNOTATOR_TEST_SANDBOX: sandboxRoot,
      PLANNOTATOR_UPDATE_CHECK: "0",
    };

    // 4. Boot standalone daemon via real CLI.
    const boot = await runCli(["daemon", "--background"], { cwd: repoDir, env: baseEnv });
    assert(boot.code === 0, `daemon --background exited ${boot.code}: ${boot.stderr}`);
    const bootUrl = boot.stdout.trim();
    assert(bootUrl.startsWith("http://asis.localhost:"), `unexpected URL: ${bootUrl}`);

    // 5. Verify registry, permissions, zero inbox/, health, and skills.
    const regPath = daemonRegistryPath(dataDir);
    assert(existsSync(regPath), "planner/daemon.json missing");
    assert((statSync(regPath).mode & 0o777) === 0o600, "planner/daemon.json mode is not 0600");
    const reg = readDaemonRegistry(dataDir);
    assert(reg !== null, "planner/daemon.json unreadable");
    assert(Number.isInteger(reg.pid) && reg.pid > 0 && isDaemonPidAlive(reg.pid), "invalid or dead pid");
    assert(Number.isInteger(reg.port) && reg.port > 0, "invalid port");
    assert(reg.port !== 45283 && reg.port !== 19432, `forbidden port ${reg.port}`);
    assert(typeof reg.token === "string" && reg.token.length > 0, "missing token");
    assert(typeof reg.serverSession === "string" && reg.serverSession.length > 0, "missing serverSession");
    assert(!existsSync(join(dataDir, "inbox")), "inbox/ directory must not exist in dataDir");

    const baseHttp = `http://127.0.0.1:${reg.port}`;
    const healthRes = await fetch(`${baseHttp}/api/planner/health`);
    assert(healthRes.status === 200, `health returned ${healthRes.status}`);
    const health = (await healthRes.json()) as Record<string, unknown>;
    assert(health.ok === true, "health.ok !== true");
    assert(health.mode === "unified", `health.mode !== unified (${String(health.mode)})`);
    assert(health.pid === reg.pid, "health.pid mismatch");
    assert(health.port === reg.port, "health.port mismatch");
    assert(health.serverSession === reg.serverSession, "health.serverSession mismatch");

    const skillsRes = await fetch(`${baseHttp}/api/planner/skills`);
    assert(skillsRes.status === 200, `skills returned ${skillsRes.status}`);
    const skillsBody = (await skillsRes.json()) as { skills?: unknown };
    assert(Array.isArray(skillsBody.skills), "skills response missing skills array");

    // 6. Publish real Markdown bytes via real CLI.
    const publish = await runCli(["plan", "publish", "-", "--json"], {
      cwd: repoDir,
      env: baseEnv,
      stdin: sourceBytes,
    });
    assert(publish.code === 0, `plan publish exited ${publish.code}: ${publish.stderr}`);
    const published = JSON.parse(publish.stdout) as { planId?: unknown; version?: unknown };
    assert(typeof published.planId === "string" && published.planId.length > 0, "missing planId");
    assert(published.version === 1, `expected version 1, got ${String(published.version)}`);
    const planId = published.planId;

    // 7. Fetch plan and round 1, verify exact SHA-256 match.
    const planRes = await fetch(`${baseHttp}/api/planner/plans/${encodeURIComponent(planId)}`);
    assert(planRes.status === 200, `GET plan returned ${planRes.status}`);
    const planJson = (await planRes.json()) as {
      currentRound?: { contentSha256?: string; content?: string };
    };
    assert(planJson.currentRound?.contentSha256 === digest, "plan currentRound.contentSha256 mismatch");
    assert(
      typeof planJson.currentRound?.content === "string" && sha256(planJson.currentRound.content) === digest,
      "plan currentRound.content SHA-256 mismatch",
    );

    const roundRes = await fetch(`${baseHttp}/api/planner/plans/${encodeURIComponent(planId)}/rounds/1`);
    assert(roundRes.status === 200, `GET round 1 returned ${roundRes.status}`);
    const roundJson = (await roundRes.json()) as {
      round?: { contentSha256?: string; content?: string };
    };
    assert(roundJson.round?.contentSha256 === digest, "round 1 contentSha256 mismatch");
    assert(
      typeof roundJson.round?.content === "string" && sha256(roundJson.round.content) === digest,
      "round 1 content SHA-256 mismatch",
    );

    // 8. Round-trip an HTML embed.
    const embedPost = await fetch(`${baseHttp}/api/planner/embeds/${encodeURIComponent(planId)}/1`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${reg.token}`,
      },
      body: JSON.stringify({ html: "<div>canary-embed</div>" }),
    });
    assert(embedPost.status === 200 || embedPost.status === 201, `POST embed returned ${embedPost.status}`);
    const embedBody = (await embedPost.json()) as { url?: unknown };
    assert(typeof embedBody.url === "string" && embedBody.url.length > 0, "embed POST missing url");
    const embedTarget = new URL(embedBody.url, baseHttp);
    const embedGet = await fetch(`${baseHttp}${embedTarget.pathname}${embedTarget.search}`);
    assert(embedGet.status === 200, `GET embed returned ${embedGet.status}`);
    const embedHtml = await embedGet.text();
    assert(embedHtml.includes("canary-embed"), "embed HTML missing canary-embed");

    // 9. Check `daemon status --json`.
    const statusRunning = await runCli(["daemon", "status", "--json"], { cwd: repoDir, env: baseEnv });
    assert(statusRunning.code === 0, `daemon status --json exited ${statusRunning.code}: ${statusRunning.stderr}`);
    const statusJson = JSON.parse(statusRunning.stdout) as { running?: unknown; pid?: unknown; port?: unknown };
    assert(statusJson.running === true, "status.running !== true");
    assert(statusJson.pid === reg.pid, "status.pid mismatch");
    assert(statusJson.port === reg.port, "status.port mismatch");

    // 10. Restart daemon (unset ASIS_PLANNER_PORT=0 so previousPort is preserved).
    const restartEnv = { ...baseEnv, ASIS_PLANNER_PORT: undefined };
    const restarted = await runCli(["daemon", "restart"], { cwd: repoDir, env: restartEnv });
    assert(restarted.code === 0, `daemon restart exited ${restarted.code}: ${restarted.stderr}`);
    const regAfter = readDaemonRegistry(dataDir);
    assert(regAfter !== null, "registry missing after restart");
    assert(regAfter.pid !== reg.pid, "pid did not change on restart");
    assert(regAfter.port === reg.port, `port changed on restart: ${reg.port} -> ${regAfter.port}`);
    assert(regAfter.token !== reg.token, "token did not rotate on restart");
    assert(regAfter.serverSession !== reg.serverSession, "serverSession did not rotate on restart");

    const afterPlanRes = await fetch(
      `http://127.0.0.1:${regAfter.port}/api/planner/plans/${encodeURIComponent(planId)}`,
    );
    assert(afterPlanRes.status === 200, `GET plan after restart returned ${afterPlanRes.status}`);
    const afterPlanJson = (await afterPlanRes.json()) as {
      currentRound?: { contentSha256?: string; content?: string };
    };
    assert(afterPlanJson.currentRound?.contentSha256 === digest, "post-restart contentSha256 mismatch");
    assert(
      typeof afterPlanJson.currentRound?.content === "string" &&
        sha256(afterPlanJson.currentRound.content) === digest,
      "post-restart content SHA-256 mismatch",
    );

    // 11. Stop daemon and verify status exits 1.
    const stopped = await runCli(["daemon", "stop"], { cwd: repoDir, env: baseEnv });
    assert(stopped.code === 0, `daemon stop exited ${stopped.code}: ${stopped.stderr}`);
    const statusAfterStop = await runCli(["daemon", "status"], { cwd: repoDir, env: baseEnv });
    assert(statusAfterStop.code === 1, `expected status exit 1 after stop, got ${statusAfterStop.code}`);
    assert(statusAfterStop.stdout.includes("not running"), "expected 'not running' in status output");

    const inboxDirCreated = existsSync(join(dataDir, "inbox"));
    assert(!inboxDirCreated, "inbox/ directory was created");

    // 12. Clean up inside finally, then emit receipt.
    // Perform sandbox cleanup before emitting receipt so cleanedUp: true is verified.
    await stopDaemon(dataDir, { escalate: true, timeoutMs: 2_000 }).catch(() => undefined);
    removeStubbedHtml(stubs);
    stubs = [];
    rmSync(sandboxRoot, { recursive: true, force: true });
    const cleanedUp = !existsSync(sandboxRoot);
    assert(cleanedUp, "sandboxRoot still exists after cleanup");

    process.stdout.write(
      `${JSON.stringify({
        ok: true,
        runId,
        sha256: digest,
        port: reg.port,
        restartPreservedPort: true,
        rotatedToken: true,
        inboxDirCreated: false,
        cleanedUp: true,
      })}\n`,
    );
  } finally {
    try {
      await stopDaemon(dataDir, { escalate: true, timeoutMs: 2_000 });
    } catch {
      // Best-effort safety stop.
    }
    removeStubbedHtml(stubs);
    rmSync(sandboxRoot, { recursive: true, force: true });
    assert(!existsSync(sandboxRoot), `sandboxRoot not cleaned up: ${sandboxRoot}`);
  }
}

await main();
