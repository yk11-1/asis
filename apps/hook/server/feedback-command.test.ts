/**
 * `asis feedback` is disabled in local builds: returns clear message on stderr
 * with exit code 1 and sends zero HTTP requests (while `--help` exits 0).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { removeStubbedHtml, stubHookDistHtml } from "../../../tests/helpers/hook-dist-stub";
import { NO_BROWSER } from "../../../tests/helpers/no-browser";
import { formatTopLevelHelp } from "./cli";
import { FEEDBACK_DISABLED_MESSAGE, FEEDBACK_HEREDOC_END } from "@plannotator/core/product-feedback";
import { parseFeedbackCommand, runFeedbackCommand } from "./feedback-command";

const entry = resolve(import.meta.dir, "index.ts");
const roots: string[] = [];
const fakes: ReturnType<typeof Bun.serve>[] = [];
let stubs: string[] = [];

beforeAll(() => {
  stubs = stubHookDistHtml();
});
afterAll(() => {
  removeStubbedHtml(stubs);
});
afterEach(() => {
  for (const fake of fakes.splice(0)) fake.stop(true);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fakeEndpoint() {
  const received: { method: string; path: string; body: unknown }[] = [];
  const fake = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      received.push({ method: req.method, path: new URL(req.url).pathname, body: await req.json().catch(() => null) });
      return Response.json({ ok: true }, { status: 201 });
    },
  });
  fakes.push(fake);
  return { url: `http://127.0.0.1:${fake.port}/feedback`, received };
}

function sandbox(feedbackUrl: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "asis-feedback-cli-")));
  roots.push(root);
  const home = join(root, "home");
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    TMPDIR: tmpdir(),
    PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
    PLANNOTATOR_DATA_DIR: join(home, ".plannotator"),
    PLANNOTATOR_BROWSER: NO_BROWSER,
    BROWSER: NO_BROWSER,
    NO_BROWSER,
    PLANNOTATOR_INBOX_CONNECT: "0",
    PLANNOTATOR_UPDATE_CHECK: "0",
    PLANNOTATOR_FEEDBACK_URL: feedbackUrl,
  };
  return { root, home, env };
}

async function run(args: string[], feedbackUrl: string, stdin?: string) {
  const { root, env } = sandbox(feedbackUrl);
  const proc = Bun.spawn([process.execPath, entry, "feedback", ...args], {
    cwd: root,
    env,
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { stdout, stderr, code };
}

describe("asis feedback (processes)", () => {
  test("refuses to send upstream with clear stderr message and zero HTTP requests", async () => {
    const endpoint = fakeEndpoint();
    const result = await run(["The sidebar jumps on reload", "--category", "bug", "--contact=me@example.com"], endpoint.url);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).toBe(FEEDBACK_DISABLED_MESSAGE);
    expect(endpoint.received).toHaveLength(0);
  }, 30_000);

  test("--stdin and - also refuse cleanly without HTTP calls", async () => {
    const endpoint = fakeEndpoint();
    const piped = await run(["-"], endpoint.url, "Piped in\n");
    expect(piped.code).toBe(1);
    expect(piped.stderr.trim()).toBe(FEEDBACK_DISABLED_MESSAGE);
    expect(endpoint.received).toHaveLength(0);
  }, 30_000);

  test("--help prints usage and exits 0 without HTTP requests", async () => {
    const endpoint = fakeEndpoint();
    const help = await run(["--help"], endpoint.url);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("feedback --stdin");
    expect(help.stdout).toContain(`<<'${FEEDBACK_HEREDOC_END}'`);
    expect(endpoint.received).toHaveLength(0);
  }, 30_000);
});

describe("runFeedbackCommand", () => {
  test("never calls fetch and reports disabled message on stderr", async () => {
    let called = 0;
    const out: string[] = [];
    const err: string[] = [];
    const code = await runFeedbackCommand(["hi"], {
      env: { PLANNOTATOR_FEEDBACK_URL: "http://127.0.0.1:9/feedback" },
      version: "dev",
      fetch: (async () => {
        called += 1;
        return Response.json({ ok: true });
      }) as unknown as typeof fetch,
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    });
    expect(code).toBe(1);
    expect(called).toBe(0);
    expect(out).toEqual([]);
    expect(err).toEqual([FEEDBACK_DISABLED_MESSAGE]);
  });
});

describe("parseFeedbackCommand", () => {
  test("joins loose words into one message and reads both flag forms", () => {
    expect(parseFeedbackCommand(["two", "words", "--category=idea"])).toEqual({ ok: true, help: false, stdin: false, message: "two words", category: "idea", contact: null });
    expect(parseFeedbackCommand(["--contact", "@me", "hi"])).toEqual({ ok: true, help: false, stdin: false, message: "hi", category: null, contact: "@me" });
    expect(parseFeedbackCommand(["--stdin", "--category", "bug"])).toEqual({ ok: true, help: false, stdin: true, message: "", category: "bug", contact: null });
    expect(parseFeedbackCommand(["-"])).toMatchObject({ ok: true, stdin: true });
  });

  test("after --, a flag-looking word is part of the message", () => {
    expect(parseFeedbackCommand(["--", "--help", "is", "confusing"])).toEqual({ ok: true, help: false, stdin: false, message: "--help is confusing", category: null, contact: null });
  });

  test("refuses an empty or over-long message and a flag with no value", () => {
    expect(parseFeedbackCommand(["   "]).ok).toBe(false);
    expect(parseFeedbackCommand(["x".repeat(4001)]).ok).toBe(false);
    expect(parseFeedbackCommand(["hi", "--category"]).ok).toBe(false);
    expect(parseFeedbackCommand(["hi", "--contact"]).ok).toBe(false);
  });

  test("is listed in the top-level help", () => {
    expect(formatTopLevelHelp()).toContain("plannotator feedback");
  });
});
