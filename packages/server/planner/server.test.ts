import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packApp } from "@plannotator/shared/packed-app";
import { NO_BROWSER } from "../../../tests/helpers/no-browser";
import {
  daemonRegistryPath,
  daemonStatus,
  readDaemonRegistry,
  stopDaemon,
} from "./registry.ts";
import {
  startPlannerDaemonServer,
  type PlannerDaemonServer,
} from "./server.ts";

const PLANNER_HTML =
  '<!doctype html><html><head><title>Asis Planner</title></head><body><div id="planner-root">ASIS_PLANNER_UI</div></body></html>';
const PLANNER_BUNDLE = packApp(PLANNER_HTML, {
  "/assets/planner-entry-test.js": {
    type: "application/javascript; charset=utf-8",
    text: "export const app = 'asis-planner';",
  },
});

const servers: PlannerDaemonServer[] = [];
const dirs: string[] = [];

const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = [
  "PLANNOTATOR_BROWSER",
  "PLANNOTATOR_DATA_DIR",
  "ASIS_DATA_DIR",
  "ASIS_URL_HOST",
  "PLANNOTATOR_URL_HOST",
  "HOME",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "XDG_CONFIG_HOME",
] as const;

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
  }
  process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
  delete process.env.ASIS_URL_HOST;
  delete process.env.PLANNOTATOR_URL_HOST;
});

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.stop();
  }
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const key of ENV_KEYS) {
    const prev = savedEnv[key];
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  }
});

describe("standalone Asis daemon server", () => {
  test("boots on a free port, writes 0600 daemon.json, serves Asis UI + assets + themes + favicon, and redirects /planner", async () => {
    const dataDir = makeTempDir("asis-daemon-server-");
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    delete process.env.ASIS_DATA_DIR;

    const server = await startPlannerDaemonServer({
      dataDir,
      port: 0,
      version: "0.2.0-test",
      plannerHtmlContent: PLANNER_BUNDLE,
    });
    servers.push(server);

    // Registry written with 0600 permissions and no Inbox SQLite DB created.
    const registryPath = daemonRegistryPath(dataDir);
    expect(existsSync(registryPath)).toBe(true);
    expect(existsSync(join(dataDir, "inbox", "inbox.db"))).toBe(false);
    if (process.platform !== "win32") {
      expect(statSync(registryPath).mode & 0o777).toBe(0o600);
    }
    const registry = readDaemonRegistry(dataDir);
    expect(registry).not.toBeNull();
    expect(registry!.port).toBe(server.port);
    expect(registry!.url).toBe(`http://asis.localhost:${server.port}/`);
    expect(registry!.version).toBe("0.2.0-test");
    expect(registry!.token).toBe(server.token);
    expect(registry!.serverSession).toBe(server.serverSession);

    const origin = `http://127.0.0.1:${server.port}`;

    // Health endpoint includes mode: "unified", serverSession, and version.
    const healthRes = await fetch(`${origin}/api/planner/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    expect(health).toMatchObject({
      ok: true,
      mode: "unified",
      port: server.port,
      pid: process.pid,
      plannerVersion: 1,
      serverSession: server.serverSession,
      version: "0.2.0-test",
    });

    // `/` serves Asis UI with unified meta tag, security headers, and ETag/304.
    const rootRes = await fetch(`${origin}/`);
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get("content-type")).toContain("text/html");
    expect(rootRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(rootRes.headers.get("x-frame-options")).toBe("DENY");
    expect(rootRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(rootRes.headers.get("content-security-policy")).toContain("default-src 'self'");
    const etag = rootRes.headers.get("etag");
    expect(etag).toBeTruthy();
    const html = await rootRes.text();
    expect(html).toContain('<meta name="asis-planner" content="unified">');
    expect(html).toContain("ASIS_PLANNER_UI");
    expect(html).not.toContain("Plannotator Inbox");

    const notModified = await fetch(`${origin}/`, { headers: { "If-None-Match": etag! } });
    expect(notModified.status).toBe(304);

    // Packed asset served under /assets/*.
    const assetRes = await fetch(`${origin}/assets/planner-entry-test.js`);
    expect(assetRes.status).toBe(200);
    expect(await assetRes.text()).toBe("export const app = 'asis-planner';");

    // `/planner?plan=x` redirects 307 to canonical `http://asis.localhost:<port>/?plan=x`.
    const legacyRedirect = await fetch(`${origin}/planner?plan=x`, { redirect: "manual" });
    expect(legacyRedirect.status).toBe(307);
    expect(legacyRedirect.headers.get("location")).toBe(`http://asis.localhost:${server.port}/?plan=x`);
    expect(legacyRedirect.headers.get("cache-control")).toBe("no-store");
    expect(legacyRedirect.headers.get("referrer-policy")).toBe("no-referrer");

    // Browser navigation to `/` on 127.0.0.1 canonicalizes to `asis.localhost`.
    const canonicalNav = await fetch(`${origin}/?plan=y`, {
      redirect: "manual",
      headers: { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" },
    });
    expect(canonicalNav.status).toBe(307);
    expect(canonicalNav.headers.get("location")).toBe(`http://asis.localhost:${server.port}/?plan=y`);

    // `/plannotator-themes.js` and `/favicon.png` return 200.
    const themesRes = await fetch(`${origin}/plannotator-themes.js`);
    expect(themesRes.status).toBe(200);
    const faviconRes = await fetch(`${origin}/favicon.png`);
    expect(faviconRes.status).toBe(200);
  });

  test("serves /api/planner/skills and /api/planner/skills/content from global skill roots with no-store", async () => {
    const dataDir = makeTempDir("asis-daemon-skills-");
    const fakeHome = makeTempDir("asis-daemon-home-");
    const skillDir = join(fakeHome, ".claude", "skills", "sample-review");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "---\ndescription: Sample review skill\n---\n\nCheck edge cases carefully.\n",
      "utf8",
    );

    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    process.env.HOME = fakeHome;
    process.env.CLAUDE_CONFIG_DIR = join(fakeHome, ".claude");
    process.env.CODEX_HOME = join(fakeHome, ".codex");
    process.env.XDG_CONFIG_HOME = join(fakeHome, ".config");

    const server = await startPlannerDaemonServer({
      dataDir,
      port: 0,
      plannerHtmlContent: PLANNER_BUNDLE,
    });
    servers.push(server);

    const origin = `http://127.0.0.1:${server.port}`;

    const listRes = await fetch(`${origin}/api/planner/skills`);
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("cache-control")).toBe("no-store");
    expect(listRes.headers.get("x-content-type-options")).toBe("nosniff");
    const listBody = (await listRes.json()) as { skills: Array<{ name: string; description?: string }> };
    expect(Array.isArray(listBody.skills)).toBe(true);
    expect(listBody.skills.some((s) => s.name === "sample-review" && s.description === "Sample review skill")).toBe(
      true,
    );

    const contentRes = await fetch(`${origin}/api/planner/skills/content?name=sample-review`);
    expect(contentRes.status).toBe(200);
    expect(contentRes.headers.get("cache-control")).toBe("no-store");
    expect(contentRes.headers.get("x-content-type-options")).toBe("nosniff");
    const contentBody = (await contentRes.json()) as { skill: { name: string; content: string } };
    expect(contentBody.skill.name).toBe("sample-review");
    expect(contentBody.skill.content).toContain("Check edge cases carefully.");

    // Traversal / nonexistent skill names are rejected with 404.
    const invalidRes = await fetch(`${origin}/api/planner/skills/content?name=../../etc/passwd`);
    expect(invalidRes.status).toBe(404);
    const missingRes = await fetch(`${origin}/api/planner/skills/content?name=does-not-exist`);
    expect(missingRes.status).toBe(404);
  });

  test("enforces Host, forwarded-header, Origin, and Bearer token security guards and integrates with daemonStatus/stopDaemon", async () => {
    const dataDir = makeTempDir("asis-daemon-sec-");
    process.env.PLANNOTATOR_DATA_DIR = dataDir;
    let stopHookCalled = false;

    const server = await startPlannerDaemonServer({
      dataDir,
      port: 0,
      plannerHtmlContent: PLANNER_BUNDLE,
      onStopRequested: () => {
        stopHookCalled = true;
      },
    });
    servers.push(server);

    const origin = `http://127.0.0.1:${server.port}`;

    // Foreign Host header rejected.
    const badHost = await fetch(`${origin}/api/planner/health`, {
      headers: { Host: `evil.example:${server.port}` },
    });
    expect(badHost.status).toBe(403);

    // Non-loopback X-Forwarded-For rejected.
    const badForwarded = await fetch(`${origin}/api/planner/health`, {
      headers: { "x-forwarded-for": "1.2.3.4" },
    });
    expect(badForwarded.status).toBe(403);

    // POST /api/planner/control/stop without token -> 401.
    const noToken = await fetch(`${origin}/api/planner/control/stop`, { method: "POST" });
    expect(noToken.status).toBe(401);

    // POST /api/planner/control/stop with Origin header -> 403 even with valid token.
    const withOrigin = await fetch(`${origin}/api/planner/control/stop`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${server.token}`,
        Origin: `http://asis.localhost:${server.port}`,
      },
    });
    expect(withOrigin.status).toBe(403);

    // daemonStatus reports running.
    const running = await daemonStatus(dataDir);
    expect(running.state).toBe("running");

    // stopDaemon cleanly stops via POST /api/planner/control/stop with valid Bearer token.
    const stopped = await stopDaemon(dataDir, { timeoutMs: 1_500 });
    expect(stopped).toEqual({ state: "stopped", pid: process.pid, by: "stop_route" });
    expect(stopHookCalled).toBe(true);

    // After stopDaemon, daemonStatus reports stopped and daemon.json stays on disk.
    const after = await daemonStatus(dataDir);
    expect(after.state).toBe("stopped");
    expect(existsSync(daemonRegistryPath(dataDir))).toBe(true);
  });
});
