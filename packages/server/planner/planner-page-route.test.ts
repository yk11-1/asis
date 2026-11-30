import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packApp } from "@plannotator/shared/packed-app";
import { NO_BROWSER } from "../../../tests/helpers/no-browser";
import { scriptedTailscale, TAILNET_MAGIC, TAILNET_OWNER } from "../../../tests/helpers/scripted-tailscale";
import { startInboxServer, type InboxServer } from "../inbox";

const INBOX_HTML = "<!doctype html><html><head><title>Inbox Test</title></head><body><div id=\"inbox-root\">INBOX_APP</div></body></html>";
const PLANNER_HTML = "<!doctype html><html><head><title>Planner Test</title></head><body><div id=\"planner-root\">PLANNER_APP</div></body></html>";
const INBOX_BUNDLE = packApp(INBOX_HTML, {
  "/assets/inbox-entry-test.js": { type: "application/javascript; charset=utf-8", text: "export const app = 'inbox';" },
});
const PLANNER_BUNDLE = packApp(PLANNER_HTML, {
  "/assets/planner-entry-test.js": { type: "application/javascript; charset=utf-8", text: "export const app = 'planner';" },
});

const servers: InboxServer[] = [];
const dirs: string[] = [];
let prevBrowser: string | undefined;
let prevTailscale: string | undefined;

beforeEach(() => {
  prevBrowser = process.env.PLANNOTATOR_BROWSER;
  prevTailscale = process.env.PLANNOTATOR_INBOX_TAILSCALE;
  process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
  delete process.env.PLANNOTATOR_INBOX_TAILSCALE;
});

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.stop();
  }
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
  if (prevBrowser === undefined) delete process.env.PLANNOTATOR_BROWSER;
  else process.env.PLANNOTATOR_BROWSER = prevBrowser;
  if (prevTailscale === undefined) delete process.env.PLANNOTATOR_INBOX_TAILSCALE;
  else process.env.PLANNOTATOR_INBOX_TAILSCALE = prevTailscale;
});

async function startServer(options: { includePlanner: boolean; publishTailnet?: boolean }) {
  const dir = await mkdtemp(join(tmpdir(), "asis-planner-page-route-"));
  dirs.push(dir);
  const server = await startInboxServer({
    dataDir: dir,
    port: 0,
    binaryPath: null,
    phones: false,
    htmlContent: INBOX_BUNDLE,
    ...(options.includePlanner ? { plannerHtmlContent: PLANNER_BUNDLE } : {}),
    ...(options.publishTailnet ? { tailscale: scriptedTailscale(), publishTailnet: true } : {}),
  });
  servers.push(server);
  return { server, origin: `http://127.0.0.1:${server.port}`, localhostOrigin: `http://localhost:${server.port}` };
}

describe("unified planner page routes and dual PackedApp assets", () => {
  test("serves planner UI on /planner, /planner/, and /?plan= without regressing / or /assets/*", async () => {
    const { origin, localhostOrigin } = await startServer({ includePlanner: true });

    const plannerRes = await fetch(`${origin}/planner`);
    expect(plannerRes.status).toBe(200);
    expect(plannerRes.headers.get("content-type")).toContain("text/html");
    expect(plannerRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(plannerRes.headers.get("x-frame-options")).toBe("DENY");
    expect(plannerRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(plannerRes.headers.get("content-security-policy")).toBeTruthy();
    const plannerEtag = plannerRes.headers.get("etag");
    expect(plannerEtag).toBeTruthy();
    expect(await plannerRes.text()).toContain("PLANNER_APP");

    const plannerSlashRes = await fetch(`${origin}/planner/`);
    expect(plannerSlashRes.status).toBe(200);
    expect(await plannerSlashRes.text()).toContain("PLANNER_APP");

    const headPlannerRes = await fetch(`${origin}/planner`, { method: "HEAD" });
    expect(headPlannerRes.status).toBe(200);
    expect(await headPlannerRes.text()).toBe("");
    expect(headPlannerRes.headers.get("etag")).toBe(plannerEtag);

    const notModifiedPlanner = await fetch(`${origin}/planner`, {
      headers: { "If-None-Match": plannerEtag! },
    });
    expect(notModifiedPlanner.status).toBe(304);

    // Requests without browser navigation metadata can read Planner on loopback.
    const queryPlanRes = await fetch(`${localhostOrigin}/?plan=plan-123`, { redirect: "manual" });
    expect(queryPlanRes.status).toBe(200);
    const queryPlanBody = await queryPlanRes.text();
    expect(queryPlanBody).toContain("PLANNER_APP");
    expect(queryPlanBody).not.toContain("INBOX_APP");

    // Plain / still serves Inbox HTML with its own stable ETag (no thrashing with planner ETag).
    const inboxRes = await fetch(`${origin}/`);
    expect(inboxRes.status).toBe(200);
    const inboxEtag = inboxRes.headers.get("etag");
    expect(inboxEtag).toBeTruthy();
    expect(inboxEtag).not.toBe(plannerEtag);
    expect(await inboxRes.text()).toContain("INBOX_APP");
    expect(await (await fetch(`${localhostOrigin}/`)).text()).toContain("INBOX_APP");

    const recheckPlanner = await fetch(`${origin}/planner`, {
      headers: { "If-None-Match": plannerEtag! },
    });
    expect(recheckPlanner.status).toBe(304);
    const recheckInbox = await fetch(`${origin}/`, {
      headers: { "If-None-Match": inboxEtag! },
    });
    expect(recheckInbox.status).toBe(304);

    // Dual PackedApp: /assets/* serves both windowApp and plannerApp chunks without 404.
    const plannerAsset = await fetch(`${origin}/assets/planner-entry-test.js`);
    expect(plannerAsset.status).toBe(200);
    expect(plannerAsset.headers.get("content-type")).toContain("javascript");
    expect(await plannerAsset.text()).toBe("export const app = 'planner';");

    const inboxAsset = await fetch(`${origin}/assets/inbox-entry-test.js`);
    expect(inboxAsset.status).toBe(200);
    expect(inboxAsset.headers.get("content-type")).toContain("javascript");
    expect(await inboxAsset.text()).toBe("export const app = 'inbox';");

    const missingAsset = await fetch(`${origin}/assets/does-not-exist.js`);
    expect(missingAsset.status).toBe(404);
  });

  test("without plannerHtmlContent, /planner returns 404 with security headers and /?plan= falls back to Inbox", async () => {
    const { origin, server } = await startServer({ includePlanner: false });

    const plannerRes = await fetch(`${origin}/planner`);
    expect(plannerRes.status).toBe(404);
    expect(plannerRes.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(plannerRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(plannerRes.headers.get("x-frame-options")).toBe("DENY");
    expect(plannerRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(plannerRes.headers.get("content-security-policy")).toBeTruthy();

    const headMissing = await fetch(`${origin}/planner`, { method: "HEAD" });
    expect(headMissing.status).toBe(404);
    expect(await headMissing.text()).toBe("");

    const dedicatedRoot = await fetch(`${origin}/`, { headers: { Host: `asis.localhost:${server.port}` } });
    expect(dedicatedRoot.status).toBe(404);

    const fallbackRes = await fetch(`${origin}/?plan=abc`);
    expect(fallbackRes.status).toBe(200);
    expect(await fallbackRes.text()).toContain("INBOX_APP");
  });

  test("enforces local_only policy on /planner, /?plan=, and planner /assets/* for non-local callers", async () => {
    const { server, origin } = await startServer({ includePlanner: true, publishTailnet: true });
    const tailnetPort = server.tailscale.listenerPort();
    expect(tailnetPort).toBeTruthy();

    const tailnetOrigin = `http://127.0.0.1:${tailnetPort}`;
    const tailnetHeaders = {
      Host: `${TAILNET_MAGIC}:${server.port}`,
      "Tailscale-User-Login": TAILNET_OWNER,
    };

    // Tailnet caller (via === "tailnet") is rejected on /planner and /planner/.
    const tailnetPlanner = await fetch(`${tailnetOrigin}/planner`, { headers: tailnetHeaders });
    expect(tailnetPlanner.status).toBe(403);
    expect((await tailnetPlanner.json()) as { code?: string }).toMatchObject({ code: "local_only" });

    const tailnetPlannerSlash = await fetch(`${tailnetOrigin}/planner/`, { headers: tailnetHeaders });
    expect(tailnetPlannerSlash.status).toBe(403);
    expect((await tailnetPlannerSlash.json()) as { code?: string }).toMatchObject({ code: "local_only" });

    const tailnetPlannerHead = await fetch(`${tailnetOrigin}/planner`, {
      method: "HEAD",
      headers: tailnetHeaders,
    });
    expect(tailnetPlannerHead.status).toBe(403);

    // Tailnet caller hitting /?plan= still gets Inbox, never hijacked by plannerApp.
    const tailnetRootWithPlan = await fetch(`${tailnetOrigin}/?plan=plan-123`, {
      headers: tailnetHeaders,
      redirect: "manual",
    });
    expect(tailnetRootWithPlan.status).toBe(200);
    const tailnetRootBody = await tailnetRootWithPlan.text();
    expect(tailnetRootBody).toContain("INBOX_APP");
    expect(tailnetRootBody).not.toContain("PLANNER_APP");

    // Tailnet caller cannot fetch plannerApp assets, while windowApp assets remain served.
    const tailnetPlannerAsset = await fetch(`${tailnetOrigin}/assets/planner-entry-test.js`, {
      headers: tailnetHeaders,
    });
    expect(tailnetPlannerAsset.status).toBe(404);

    const tailnetInboxAsset = await fetch(`${tailnetOrigin}/assets/inbox-entry-test.js`, {
      headers: tailnetHeaders,
    });
    expect(tailnetInboxAsset.status).toBe(200);
    expect(await tailnetInboxAsset.text()).toBe("export const app = 'inbox';");

    // Edge/proxy headers on loopback (CF Access, CF IP, external X-Forwarded-For) are also rejected with 403.
    for (const headers of [
      { "cf-access-jwt-assertion": "jwt-token" },
      { "cf-connecting-ip": "203.0.113.10" },
      { "x-forwarded-for": "100.64.0.1" },
    ]) {
      const proxiedPlanner = await fetch(`${origin}/planner`, { headers });
      expect(proxiedPlanner.status).toBe(403);
      expect((await proxiedPlanner.json()) as { code?: string }).toMatchObject({ code: "local_only" });

      const proxiedAsset = await fetch(`${origin}/assets/planner-entry-test.js`, { headers });
      expect(proxiedAsset.status).toBe(403);
      expect((await proxiedAsset.json()) as { code?: string }).toMatchObject({ code: "local_only" });
    }
  });
});

test("the canonical Planner origin lazily serves first-request assets after a daemon restart", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "asis-planner-page-route-"));
  dirs.push(dataDir);
  const previousHost = process.env.ASIS_URL_HOST;
  process.env.ASIS_URL_HOST = "plannotator.localhost";
  let loads = 0;
  try {
    const server = await startInboxServer({
      dataDir, port: 0, binaryPath: null, phones: false, htmlContent: INBOX_BUNDLE,
      plannerHtmlContent: () => { loads++; return PLANNER_BUNDLE; },
    });
    servers.push(server);
    const address = `http://127.0.0.1:${server.port}`;
    const host = `plannotator.localhost:${server.port}`;
    expect((await fetch(`${address}/api/planner/health`, { headers: { Host: host } })).status).toBe(200);
    expect((await fetch(`${address}/assets/inbox-entry-test.js`)).status).toBe(200);
    const redirected = await fetch(`${address}/planner?plan=selected`, {
      redirect: "manual", headers: { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" },
    });
    expect(redirected.status).toBe(307);
    expect(redirected.headers.get("Location")).toBe(`http://${host}/?plan=selected`);
    expect(loads).toBe(0);
    // A tab that survived a daemon restart can request its chunks before requesting HTML.
    const asset = await fetch(`${address}/assets/planner-entry-test.js`, { headers: { Host: host } });
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain("export const app = 'planner';");
    expect((await fetch(`${address}/assets/missing.js`)).status).toBe(404);
    for (const path of ["/", "/?plan=selected"]) {
      const page = await fetch(address + path, { headers: { Host: host } });
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("PLANNER_APP");
    }
    const inbox = await fetch(address + "/", { redirect: "manual", headers: {
      "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document",
    } });
    expect(inbox.headers.get("Location")).toBe(`http://localhost:${server.port}/`);
    expect(loads).toBe(1);
  } finally {
    if (previousHost === undefined) delete process.env.ASIS_URL_HOST;
    else process.env.ASIS_URL_HOST = previousHost;
  }
});


test("dedicated Planner host accepts pages and assets but rejects other subdomains", async () => {
  const { server, origin } = await startServer({ includePlanner: true });
  for (const path of ["/", "/planner", "/planner/", "/?plan=missing", "/assets/planner-entry-test.js", "/api/planner/health"]) {
    expect((await fetch(origin + path, { headers: { Host: `asis.localhost:${server.port}` }, redirect: "manual" })).status).toBe(200);
    expect((await fetch(origin + path, { headers: { Host: `sub.localhost:${server.port}` }, redirect: "manual" })).status).toBe(403);
  }
});

test("allowlisted proxy serves Inbox and themes while Planner remains loopback-only", async () => {
  const prior = process.env.ASIS_ALLOWED_HOSTS;
  process.env.ASIS_ALLOWED_HOSTS = 'proxy.example.test';
  try {
    const { origin, server } = await startServer({ includePlanner: true });
    const headers = { Host: `proxy.example.test:${server.port}` };
    for (const path of ['/', '/assets/inbox-entry-test.js', '/plannotator-themes.js']) {
      expect((await fetch(origin + path, { headers, redirect: 'manual' })).status).toBe(200);
    }
    for (const path of ['/planner', '/?plan=missing', '/assets/planner-entry-test.js', '/api/planner/health']) {
      expect((await fetch(origin + path, { headers, redirect: 'manual' })).status).toBe(403);
    }
  } finally {
    if (prior === undefined) delete process.env.ASIS_ALLOWED_HOSTS; else process.env.ASIS_ALLOWED_HOSTS = prior;
  }
});

for (const [override, expected] of [['auto', 'asis.localhost'], ['foreign.example', 'asis.localhost'], ['[::1]', 'asis.localhost'], ['127.0.0.2', 'asis.localhost'], ['a.b.localhost', 'asis.localhost'], ['127.0.0.1', '127.0.0.1']] as const) {
  test(`Planner resolves ${override} to ${expected} consistently`, async () => {
    const prior = process.env.ASIS_URL_HOST;
    process.env.ASIS_URL_HOST = override;
    try {
      const { origin, server } = await startServer({ includePlanner: true });
      const response = await fetch(origin + '/api/planner/gates', {
        method: 'POST', headers: { Authorization: `Bearer ${server.registry.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ cwd: dirs[dirs.length - 1], markdown: '# Host override' }),
      });
      expect(response.status).toBe(201);
      const gate = await response.json() as { url: string };
      expect(new URL(gate.url).hostname).toBe(expected);
      const host = `${expected}:${server.port}`;
      expect((await fetch(origin + '/api/planner/health', { headers: { Host: host, Origin: `http://${host}` } })).status).toBe(200);
      const page = await fetch(origin + '/?plan=test', { headers: { Host: host, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }, redirect: 'manual' });
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('PLANNER_APP');
    } finally {
      if (prior === undefined) delete process.env.ASIS_URL_HOST; else process.env.ASIS_URL_HOST = prior;
    }
  });
}


test('browser Planner entry points converge on the configured origin', async () => {
  const prior = process.env.ASIS_URL_HOST;
  process.env.ASIS_URL_HOST = '127.0.0.1';
  try {
    const { origin, server } = await startServer({ includePlanner: true });
    for (const path of ['/planner?plan=selected', '/?plan=selected']) {
      for (const host of ['localhost', '127.0.0.1', 'asis.localhost']) {
        const response = await fetch(origin + path, { redirect: 'manual', headers: {
          Host: `${host}:${server.port}`, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document',
        } });
        if (host === 'asis.localhost') {
          expect(response.status).toBe(403);
        } else if (host === '127.0.0.1' && path.startsWith('/?')) {
          expect(response.status).toBe(200);
        } else {
          expect(response.status).toBe(307);
          expect(response.headers.get('Location')).toBe(`http://127.0.0.1:${server.port}/?plan=selected`);
        }
      }
    }
  } finally {
    if (prior === undefined) delete process.env.ASIS_URL_HOST; else process.env.ASIS_URL_HOST = prior;
  }
});

test('default Planner origin canonicalizes both navigation entry points', async () => {
  const prior = process.env.ASIS_URL_HOST;
  delete process.env.ASIS_URL_HOST;
  try {
    const { origin, server } = await startServer({ includePlanner: true });
    for (const path of ['/planner', '/planner/?plan=selected%2Fid&other=1', '/?plan=selected']) {
      for (const host of ['localhost', '127.0.0.1', 'asis.localhost']) {
        const response = await fetch(origin + path, { redirect: 'manual', headers: {
          Host: `${host}:${server.port}`, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document',
        } });
        if (host === 'asis.localhost' && path.startsWith('/?')) {
          expect(response.status).toBe(200);
          expect(await response.text()).toContain('PLANNER_APP');
        } else {
          expect(response.status).toBe(307);
          const query = new URL(path, origin).search;
          expect(response.headers.get('Location')).toBe(`http://asis.localhost:${server.port}/${query}`);
          expect(response.headers.get('Cache-Control')).toBe('no-store');
          expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
        }
      }
    }
  } finally {
    if (prior === undefined) delete process.env.ASIS_URL_HOST; else process.env.ASIS_URL_HOST = prior;
  }
});

test('Planner iframe navigations canonicalize to the Planner origin', async () => {
  const previous = process.env.ASIS_URL_HOST;
  delete process.env.ASIS_URL_HOST;
  try {
    const { server, origin } = await startServer({ includePlanner: true });
    for (const path of ['/planner?plan=selected', '/?plan=selected']) {
      for (const host of ['localhost', '127.0.0.1']) {
        const response = await fetch(origin + path, { redirect: 'manual', headers: {
          Host: `${host}:${server.port}`, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe',
        } });
        expect(response.status).toBe(307);
        expect(response.headers.get('Location')).toBe(`http://asis.localhost:${server.port}/?plan=selected`);
      }
    }
  } finally {
    if (previous === undefined) delete process.env.ASIS_URL_HOST; else process.env.ASIS_URL_HOST = previous;
  }
});

test('Inbox iframe navigation retains its existing origin', async () => {
  const { origin } = await startServer({ includePlanner: true });
  const response = await fetch(origin + '/', { redirect: 'manual', headers: {
    'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe',
  } });
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('INBOX_APP');
});
