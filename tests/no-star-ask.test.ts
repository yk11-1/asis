import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { INBOX_REVEALS } from "../packages/shared/inbox/reveals";
import { startAnnotateServer as startBunAnnotate } from "../packages/server/annotate";
import { startPlannotatorServer as startBunPlan } from "../packages/server/index";
import { startInboxServer } from "../packages/server/inbox";
import { startReviewServer as startBunReview } from "../packages/server/review";
import { startAnnotateServer as startPiAnnotate } from "../apps/pi-extension/server/serverAnnotate";
import { startPlanReviewServer as startPiPlan } from "../apps/pi-extension/server/serverPlan";
import { startReviewServer as startPiReview } from "../apps/pi-extension/server/serverReview";
import { createAgentEnvironmentFor } from "../packages/server/inbox-agents";
import { createTestEnvironment } from "./helpers/environment";
import { NO_BROWSER } from "./helpers/no-browser";

const repo = resolve(import.meta.dir, "..");
const routes = ["/api/star-ask/claim", "/api/star-ask/shown", "/api/star-ask/answer", "/api/inbox/star-ask"];
const removedReferences = /\/api\/star-ask|\/api\/inbox\/star-ask|user\/starred\/backnotprop\/plannotator/;
const executable = /\.(?:[cm]?[jt]sx?|sh|html|swift|rs|json)$/;

test("the removed modules, executable references and Inbox reveal stay absent", async () => {
  const listed = Bun.spawnSync(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "packages", "apps"], { cwd: repo });
  expect(listed.exitCode).toBe(0);
  const files = new Set(listed.stdout.toString().split("\0").filter(Boolean));
  for (const file of new Bun.Glob("apps/pi-extension/generated/**/*").scanSync({ cwd: repo })) {
    files.add(file);
  }

  const references: string[] = [];
  for (const path of files) {
    const file = Bun.file(join(repo, path));
    if (!(await file.exists())) continue;
    if (/(?:^|\/)(?:star-ask|inbox-star-ask|StarAsk|starReveal)/.test(path) ||
        (executable.test(path) && removedReferences.test(await file.text()))) {
      references.push(path);
    }
  }
  expect(references).toEqual([]);
  expect(INBOX_REVEALS.map(({ id }) => id)).not.toContain("star");
});

interface Server {
  url: string;
  stop: () => void;
}

interface Fixture {
  root: string;
  htmlContent: string;
  docPath: string;
}

const plan = "# Plan\n\nSteps";
const rawPatch = "diff --git a/notes.md b/notes.md\n--- a/notes.md\n+++ b/notes.md\n@@ -1 +1 @@\n-a\n+# Notes\n";
const starts: Record<string, (fixture: Fixture) => Promise<Server>> = {
  "Bun plan": ({ htmlContent }) => startBunPlan({ plan, htmlContent, origin: "claude-code" }),
  "Bun review": ({ htmlContent, root }) => startBunReview({ rawPatch, gitRef: "HEAD", htmlContent, agentCwd: root }),
  "Bun annotate": ({ htmlContent, docPath }) => startBunAnnotate({ markdown: "# Notes", filePath: docPath, htmlContent }),
  "Pi plan": ({ htmlContent }) => startPiPlan({ plan, htmlContent, origin: "pi" }),
  "Pi review": ({ htmlContent, root }) => startPiReview({ rawPatch, gitRef: "HEAD", htmlContent, agentCwd: root }),
  "Pi annotate": ({ htmlContent, docPath }) => startPiAnnotate({ markdown: "# Notes", filePath: docPath, htmlContent }),
  "Bun Inbox": async ({ root }) => {
    const server = await startInboxServer({
      dataDir: root,
      binaryPath: null,
      phones: false,
      agentEnvironment: createAgentEnvironmentFor({ platform: "linux", homeDir: root, env: {} }),
    });
    return { url: `http://127.0.0.1:${server.port}`, stop: server.stop };
  },
};

for (const [name, start] of Object.entries(starts)) {
  test(`${name} returns 404 for the removed POST routes`, async () => {
    const environment = createTestEnvironment([
      "ASIS_DATA_DIR", "ASIS_STATE_DIR", "ASIS_BROWSER",
      "PLANNOTATOR_DATA_DIR", "PLANNOTATOR_BROWSER", "PLANNOTATOR_PORT",
      "PLANNOTATOR_REMOTE", "SSH_TTY", "SSH_CONNECTION",
    ], "removed-star-routes-");
    environment.reset();
    let server: Server | undefined;
    try {
      const root = environment.makeTempDir();
      const docPath = join(root, "notes.md");
      writeFileSync(docPath, "# Notes");
      process.env.PLANNOTATOR_DATA_DIR = root;
      process.env.PLANNOTATOR_BROWSER = NO_BROWSER;
      server = await start({ root, docPath, htmlContent: "<html><body>Notes</body></html>" });
      const origin = new URL(server.url).origin;
      for (const route of routes) {
        const response = await fetch(new URL(route, origin), {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: "{}",
        });
        await response.text();
        expect(response.status).toBe(404);
      }
    } finally {
      server?.stop();
      environment.restore();
    }
  });
}
