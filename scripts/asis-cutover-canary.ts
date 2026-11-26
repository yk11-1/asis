import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { inboxStatus, stopInbox } from "../packages/shared/inbox/registry";
import { markInboxTurnedOn } from "../packages/shared/inbox/turned-on";
import { sha256Buffer, writeAtomicFile } from "../packages/server/install-ownership";
import { copyAsisData, noLinks, readRegular } from "./asis-data-migrate";

export const INBOX_TOOLS = [
  "send_message", "read_thread", "search", "resolve_message", "snooze_thread",
  "thread_pulls", "get_guide_brief", "submit_guide",
].sort();

type Runtime = { argv: string[]; env: Record<string, string>; cwd: string };
function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

function command(argv: string[], cwd: string, env?: Record<string, string>): string {
  const [executable, ...args] = argv;
  const result = spawnSync(executable, args, { cwd, env, encoding: "utf8", timeout: 20_000 });
  if (result.error || result.status !== 0) {
    throw new Error(argv.slice(0, 2).join(" ") + " failed: " + (result.error?.message ?? result.stderr));
  }
  return result.stdout.trim();
}

export function candidateArgv(path: string): string[] {
  const file = realpathSync(resolve(path));
  return /\.[cm]?[jt]s$/.test(file) ? [process.execPath, "run", "--no-env-file", file] : [file];
}

export function privateRuntime(argv: string[], home: string, cwd: string, state: string): Runtime {
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, USERPROFILE: home, TMPDIR: cwd,
    XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: dirname(state), ASIS_STATE_DIR: state,
    ASIS_BROWSER: "none", PLANNOTATOR_BROWSER: "none", ASIS_REMOTE: "0",
    PLANNOTATOR_INBOX_CONNECT: "0", PLANNOTATOR_INBOX_TAILSCALE: "0",
    NO_ANON_PING: "1", PLANNOTATOR_UPDATE_CHECK: "0", PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
  };
  return { argv, env, cwd };
}

function checkDaemon(pid: number, runtime: Runtime): void {
  if (process.platform !== "linux") return;
  const executable = readlinkSync("/proc/" + pid + "/exe");
  const args = readFileSync("/proc/" + pid + "/cmdline", "utf8").split("\0").filter(Boolean);
  check(executable === realpathSync(runtime.argv[0]), "Inbox daemon executable differs from candidate");
  if (runtime.argv.length > 1) check(args.includes(runtime.argv.at(-1)!), "Inbox daemon entrypoint differs from candidate");
  check(args.includes("inbox") && args.includes("--no-open"), "Unexpected detached Inbox arguments");
}

export async function probeInbox(runtime: Runtime, root: string) {
  check((await inboxStatus(root)).state !== "running", "MCP probe needs a stopped Inbox");
  check(markInboxTurnedOn(root), "Could not enable the private Inbox");
  const [executable, ...args] = runtime.argv;
  const client = new Client({ name: "asis-cutover-canary", version: "1" });
  const transport = new StdioClientTransport({
    command: executable, args: [...args, "inbox", "mcp"], cwd: runtime.cwd, env: runtime.env, stderr: "inherit",
  });
  try {
    await client.connect(transport, { timeout: 8_000 });
    const name = client.getServerVersion()?.name;
    check(name === "plannotator-inbox", "Unexpected MCP server name");
    const tools = (await client.listTools({}, { timeout: 8_000 })).tools.map((tool) => tool.name).sort();
    check(JSON.stringify(tools) === JSON.stringify(INBOX_TOOLS), "Unexpected Inbox MCP tools: " + tools.join(", "));
    const body = "Asis migration canary " + randomUUID();
    const sent = await client.callTool({ name: "send_message", arguments: { body, project_path: runtime.cwd } }, { timeout: 8_000 });
    const threadId = (sent.structuredContent as { thread_id?: string } | undefined)?.thread_id;
    check(!sent.isError && threadId, "Inbox did not send the canary message");
    const status = await inboxStatus(root);
    check(status.state === "running", "MCP did not start the Inbox under the effective root");
    checkDaemon(status.entry.pid, runtime);
    const read = await client.callTool({ name: "read_thread", arguments: { thread_id: threadId } }, { timeout: 8_000 });
    check(!read.isError && JSON.stringify(read).includes(body), "Inbox did not return the canary message");
    return { name, tools, threadId, pid: status.entry.pid };
  } finally {
    try { await client.close(); } finally {
      const stopped = await stopInbox(root, { escalate: false });
      check(stopped.state !== "still_running", "Canary Inbox did not stop");
    }
  }
}

function dbArtifactsAbsent(root: string): void {
  for (const path of ["ping.json", "update-state.json", "vendor/sem"]) {
    check(!existsSync(join(root, path)), "Unexpected canary artifact: " + path);
  }
}

async function serve<T>(runtime: Runtime, args: string[], exercise: (url: string) => Promise<T>): Promise<{ value: T; stdout: string }> {
  const ready = join(runtime.cwd, "ready-" + randomUUID());
  const child = Bun.spawn([...runtime.argv, "--browser", "none", ...args], {
    cwd: runtime.cwd, env: { ...runtime.env, ASIS_READY_FILE: ready }, stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  const stdout = new Response(child.stdout).text();
  const stderr = new Response(child.stderr).text();
  try {
    const deadline = Date.now() + 8_000;
    while (!existsSync(ready) && child.exitCode === null && Date.now() < deadline) await Bun.sleep(20);
    if (!existsSync(ready)) {
      child.kill();
      throw new Error("Candidate did not publish a ready URL: " + (await stderr));
    }
    const url = new URL(JSON.parse(readFileSync(ready, "utf8")).url);
    check(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname), "Candidate is not listening on loopback");
    const value = await exercise(url.origin);
    const finished = await Promise.race([child.exited, Bun.sleep(4_000).then(() => null)]);
    if (finished !== 0) {
      child.kill();
      throw new Error("Candidate did not complete review: " + (await stderr));
    }
    return { value, stdout: await stdout };
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    await child.exited;
    rmSync(ready, { force: true });
  }
}

async function endpoint(url: string, path: string, body?: unknown): Promise<Response> {
  const signal = AbortSignal.timeout(5_000);
  const res = await fetch(url + path, body === undefined ? { signal } : {
    signal, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  check(res.ok, path + " returned HTTP " + res.status);
  return res;
}

async function proveReviewRound(runtime: Runtime, sample: string, original: Buffer): Promise<void> {
  await serve(runtime, ["annotate", sample, "--gate", "--json"], async (url) => {
    const plan = await (await endpoint(url, "/api/plan")).json();
    check(plan.plan === original.toString("utf8"), "Candidate review could not read migrated sample bytes");
    await endpoint(url, "/api/approve", {});
  });
  const file = join(runtime.cwd, "round.md");
  writeFileSync(file, "# Canary round\n\nInitial text.\n", { mode: 0o600 });
  const { stdout } = await serve(runtime, ["annotate", file, "--gate", "--json"], async (url) => {
    await endpoint(url, "/api/feedback", { feedback: "Replace the initial text.", annotations: [{ id: "canary", text: "Replace the initial text." }] });
  });
  const decision = JSON.parse(stdout.trim());
  check(/^fb-\d+-[0-9a-f]{8}$/.test(decision.feedbackRef), "Candidate did not produce a feedback reference");
  writeFileSync(file, "# Canary round\n\nUpdated text.\n");
  await serve(runtime, ["annotate", file, "--gate", "--json", "--applied-feedback", decision.feedbackRef], async (url) => {
    const plan = await (await endpoint(url, "/api/plan")).json();
    check(plan.roundSnapshots?.at(-1)?.round === 1, "Candidate did not record applied feedback round");
    await endpoint(url, "/api/approve", {});
  });
}

async function proveSemanticDiff(runtime: Runtime): Promise<void> {
  const patch = join(runtime.cwd, "canary.diff");
  const before = "export function count() {\n  return 1;\n}\n";
  const after = "export function count() {\n  return 2;\n}\n";
  writeFileSync(patch, "diff --git a/count.ts b/count.ts\n--- a/count.ts\n+++ b/count.ts\n@@ -1,3 +1,3 @@\n export function count() {\n-  return 1;\n+  return 2;\n }\n");
  await serve(runtime, ["review", "--patch-file", patch, "--gate", "--json"], async (url) => {
    const diff = await (await endpoint(url, "/api/diff")).json();
    const advert = diff.semDiff;
    check(advert?.runtime?.startsWith("/assets/sem-diff/"), "Candidate did not serve its embedded semantic diff runtime");
    const runtimeFile = join(runtime.cwd, "web-tree-sitter.wasm");
    writeFileSync(runtimeFile, Buffer.from(await (await endpoint(url, advert.runtime)).arrayBuffer()));
    // Resolve the same pinned engine the review editor uses.
    const requireFromEditor = createRequire(new URL("../packages/review-editor/package.json", import.meta.url));
    const engine = await import(requireFromEditor.resolve("@plannotator/sem-jiff"));
    engine.configure({
      locateRuntime: () => runtimeFile,
      locateGrammar: async (file: string) => {
        const route = advert.grammars[file.split("/").at(-1)!];
        check(route?.startsWith("/assets/sem-diff/"), "Missing embedded grammar");
        return new Uint8Array(await (await endpoint(url, route)).arrayBuffer());
      },
    });
    const result = await engine.semanticDiffFile("typescript", before, after, "count.ts");
    check(result.patch?.includes("return 2"), "Semantic engine did not generate the canary diff");
    await endpoint(url, "/api/feedback", { approved: true, feedback: "", annotations: [] });
  });
}

export async function runCanary(input: { legacyRoot: string; sample: string; scratch: string; candidate: string; commit: string }) {
  const scratch = resolve(input.scratch);
  const legacyRoot = resolve(input.legacyRoot);
  const sample = resolve(input.sample);
  const relativeSample = relative(legacyRoot, sample);
  check(relativeSample.startsWith("history" + sep) && sample.endsWith(".md"), "Sample must be a Markdown file in legacy history");
  await noLinks(scratch);
  const scratchStat = lstatSync(scratch);
  check(scratchStat.isDirectory() && (scratchStat.mode & 0o077) === 0 && scratchStat.uid === process.getuid?.(), "Scratch must be a private directory owned by the caller");
  const back = relative(scratch, legacyRoot);
  const inside = (path: string) => path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep));
  check(!inside(back) && !inside(relative(legacyRoot, scratch)), "Scratch and real legacy roots must be disjoint");
  check(/^[0-9a-f]{40}$/.test(input.commit), "--commit must be a full SHA");
  const source = await readRegular(sample);
  const sha = sha256Buffer(source.bytes);
  const canary = join(scratch, "_canary");
  mkdirSync(canary, { recursive: true, mode: 0o700 });
  await noLinks(canary);
  const data = join(canary, "run-" + randomUUID());
  const box = mkdtempSync(join(scratch, "box-"));
  let published = false;
  try {
    const home = join(box, "home");
    const legacy = join(home, ".plannotator");
    const state = join(box, "state", "asis");
    const selector = join(state, "wave3", "active.json");
    const privateSample = join(legacy, relativeSample);
    mkdirSync(dirname(privateSample), { recursive: true, mode: 0o700 });
    writeFileSync(privateSample, source.bytes, { mode: 0o600, flag: "wx" });
    command(["python3", "-c", "import os,sys; t=int(sys.argv[2]); os.utime(sys.argv[1],ns=(t,t))", privateSample, source.mtimeNs], box);
    await copyAsisData(legacy, data);
    published = true;
    const copiedPath = join(data, relativeSample);
    const copied = await readRegular(copiedPath);
    check(sha256Buffer(copied.bytes) === sha && copied.mtimeNs === source.mtimeNs, "Migrated sample changed");
    writeAtomicFile(selector, JSON.stringify({ version: 1, mode: "asis-single-root", asisDataDir: data, legacyDataDir: legacy }));
    const runtime = privateRuntime(candidateArgv(input.candidate), home, box, state);
    check(command([...runtime.argv, "data-dir"], box, runtime.env) === data, "Candidate ignored private selector");
    const inbox = await probeInbox(runtime, data);
    await proveReviewRound(runtime, copiedPath, copied.bytes);
    await proveSemanticDiff(runtime);
    dbArtifactsAbsent(data);
    rmSync(selector);
    check(command([...runtime.argv, "data-dir"], box, runtime.env) === legacy, "Candidate ignored selector rollback");
    check(sha256Buffer((await readRegular(privateSample)).bytes) === sha, "Private legacy sample changed");
    dbArtifactsAbsent(legacy);
    return { commit: input.commit, sha256: sha, mtimeNs: source.mtimeNs, inbox: { name: inbox.name, tools: inbox.tools }, rolledBack: true };
  } finally {
    if (published) rmSync(data, { recursive: true, force: true });
    rmSync(box, { recursive: true, force: true });
    try { rmdirSync(canary); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw error;
    }
    const after = await readRegular(sample);
    check(after.identity === source.identity && after.mtimeNs === source.mtimeNs && sha256Buffer(after.bytes) === sha, "Real source sample changed during canary");
  }
}

export async function recordBuild(scratch: string, candidate: string, commit: string, cwd = process.cwd()) {
  check(/^[0-9a-f]{40}$/.test(commit), "--commit must be a full SHA");
  const path = resolve(scratch);
  await noLinks(path);
  const stat = lstatSync(path);
  check(stat.isDirectory() && (stat.mode & 0o077) === 0 && stat.uid === process.getuid?.(), "Build receipt directory must be private");
  const argv = candidateArgv(candidate);
  check(argv.length === 1, "Build receipt requires a compiled binary");
  const binary = await readRegular(argv[0]);
  const tree = command(["git", "rev-parse", commit + "^{tree}"], cwd);
  const lock = spawnSync("git", ["show", commit + ":bun.lock"], { cwd, timeout: 10_000, maxBuffer: 16 * 1024 * 1024 });
  check(lock.status === 0, "Could not read the committed lockfile");
  const lockfileSha256 = sha256Buffer(lock.stdout);
  check(lockfileSha256 === sha256Buffer(readFileSync(join(cwd, "bun.lock"))), "Worktree lockfile differs from committed lockfile");
  const env = privateRuntime(argv, path, path, join(path, "state")).env;
  const version = command([...argv, "--version"], path, env);
  const after = await readRegular(argv[0]);
  check(binary.identity === after.identity && sha256Buffer(binary.bytes) === sha256Buffer(after.bytes), "Candidate changed during inspection");
  const receipt = { commit, tree, lockfileSha256, bun: Bun.version, version, binarySha256: sha256Buffer(binary.bytes) };
  writeAtomicFile(join(path, "build-receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
  return receipt;
}

if (import.meta.main) {
  try {
    const { positionals, values } = parseArgs({ args: process.argv.slice(2), allowPositionals: true, options: {
      "legacy-root": { type: "string" }, sample: { type: "string" }, scratch: { type: "string" },
      candidate: { type: "string" }, commit: { type: "string" },
    } });
    const [action, ...extra] = positionals;
    const { scratch, candidate, commit, sample, "legacy-root": legacyRoot } = values;
    check(!extra.length && scratch && candidate && commit, "Expected run or record-build with --scratch, --candidate and --commit");
    if (action === "run" && legacyRoot && sample) console.log(JSON.stringify(await runCanary({ scratch, candidate, commit, legacyRoot, sample }), null, 2));
    else if (action === "record-build") console.log(JSON.stringify(await recordBuild(scratch, candidate, commit), null, 2));
    else throw new Error("run also requires --legacy-root and --sample");
  } catch (error) { console.error(String(error)); process.exitCode = 1; }
}
