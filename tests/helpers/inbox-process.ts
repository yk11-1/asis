/**
 * Signalling an Inbox from a test, only once it is proven to be the Inbox that
 * test started. Every test and spec that stops, kills, pauses or resumes an
 * Inbox goes through here; `tests/never-touch-the-real-inbox.test.ts` fails on
 * a raw `process.kill(<registry pid>, <signal>)` anywhere else.
 *
 * A pid read from an `inbox/inbox.json` proves nothing: the file can outlive
 * its Inbox, the pid can be reused, and a test that read the wrong folder (or
 * ran without its data-dir sandbox) would name the person's own Inbox. So an
 * entry `{ pid, port, serverSession }` is proven for `root` when:
 *
 *  - `root` is a scratch folder (inside the OS temp dir or the test sandbox;
 *    never the person's data dir, default or relocated);
 *  - the process is alive and its command line runs the Inbox
 *    (`.../asis inbox ...`, `.../plannotator inbox ...` or `... index.ts inbox ...`, never
 *    `inbox mcp`);
 *  - `GET http://127.0.0.1:<port>/api/inbox/health` answers that entry's pid
 *    AND serverSession, or nothing answers on the port (stopped with SIGSTOP,
 *    still starting, or shutting down); and
 *  - its working directory is inside `root` (a detached Inbox runs in
 *    `<data dir>/inbox`). This must be readable when nothing answers; when
 *    health answered it is checked whenever `/proc` or `lsof` can read it.
 *
 * Anything else (a reused pid, another Inbox, the person's own) is never
 * signalled. Node-safe (no Bun APIs): the Playwright specs use it too.
 */
import "../setup/sandbox-data-dir";
import { spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { accountHome, isScratchDataDir } from "./real-data-dir";

/**
 * Throw unless `home` is a scratch folder, before a spec's agent starts an Inbox
 * with it. An env with no HOME, or an empty one, is the real home too. The servers
 * refuse this themselves only under PLANNOTATOR_TEST_SANDBOX (test-home-guard.ts),
 * and many specs' envs do not set it. Returns `home`.
 */
export function refuseRealHome(home: string | undefined, what: string): string {
  const value = home?.trim();
  if (!value || !isScratchDataDir(value) || resolve(value) === accountHome()) {
    throw new Error(`${what}: HOME must be a scratch folder, got ${value || "none (os.homedir() falls back to the account's home)"}`);
  }
  return value;
}

/** What an Inbox wrote about itself: enough to recognise it again. */
export interface InboxEntry {
  pid: number;
  port: number;
  serverSession: string;
}

/** The entry an `inbox.json` holds, or null when it is missing or malformed. */
export function readInboxEntry(file: string): InboxEntry | null {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as Partial<InboxEntry>;
    if (typeof value.pid !== "number" || !Number.isSafeInteger(value.pid) || value.pid <= 1) return null;
    if (typeof value.port !== "number" || typeof value.serverSession !== "string") return null;
    return { pid: value.pid, port: value.port, serverSession: value.serverSession };
  } catch {
    return null;
  }
}

/** The entry in `<dataDir>/inbox/inbox.json`. Refuses the real data directory outright. */
export function inboxEntryOf(dataDir: string): InboxEntry | null {
  if (!isScratchDataDir(dataDir)) throw new Error(`refusing to read ${dataDir}: not a scratch data dir (it may be a real Inbox)`);
  return readInboxEntry(join(dataDir, "inbox", "inbox.json"));
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Recognize server invocations only, never a command merely mentioning one. */
export function isInboxServerCommand(argv: string[]): boolean {
  if (!argv.length || argv[0]!.startsWith('-')) return false;
  const executable = basename(argv[0]!);
  let index = 1;
  if (/^bun(?:\.exe)?$/.test(executable)) {
    let sawRun = false;
    while (index < argv.length) {
      const option = argv[index]!;
      if (option === 'run' && !sawRun) { sawRun = true; index++; continue; }
      if (option === '--preload' || option === '--define' || option === '-r') {
        if (!argv[index + 1] || argv[index + 1]!.startsWith('-')) return false;
        index += 2;
      } else if (/^--(?:preload|define)=.+$/.test(option) || ['--bun', '--no-macros', '--no-env-file'].includes(option)) {
        index++;
      } else {
        break;
      }
    }
    const script = argv[index] ?? '';
    if (!script || script.startsWith('-') || basename(script) !== 'index.ts') return false;
    index++;
  } else if (/^(?:sh|bash|dash)$/.test(executable)) {
    const script = argv[index] ?? '';
    if (script.startsWith('-') || !script.includes('/') || !/^(?:asis|plannotator)(?:-[\w.-]+)?$/.test(basename(script))) return false;
    index++;
  } else if (!/^(?:asis|plannotator)(?:-[\w.-]+)?(?:\.exe)?$/.test(executable)) {
    return false;
  }
  if (argv[index] !== 'inbox') return false;
  return argv.slice(index + 1).every((arg) => ['--background', '--no-open', '--tailscale', '--phones'].includes(arg));
}

/** A ps command line can flatten several arguments into what looks like one path. */
function isRegularFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}

export function isInboxServerCommandLine(line: string, options: { comm?: string; fileExists?: (path: string) => boolean } = {}): boolean {
  const match = /^(.*?)\s+inbox((?:\s+--(?:background|no-open|tailscale|phones))*)$/.exec(line.trim());
  if (!match) return false;
  const prefix = match[1]!;
  const exists = options.fileExists ?? isRegularFile;
  const verifiedPath = (path: string, requireFile = false) => {
    if (!/\s/.test(path)) return !requireFile || exists(path);
    if (!exists(path)) return false;
    for (let i = 0; i < path.length; i++) {
      if (/\s/.test(path[i]!) && exists(path.slice(0, i))) return false;
    }
    return true;
  };
  const comm = options.comm?.trim();
  const direct = /^(?:asis|plannotator)(?:-[\w.-]+)?(?:\.exe)?$/;
  const shellName = /^(?:sh|bash|dash)$/;
  const bunName = /^bun(?:\.exe)?$/;
  let executable: string;
  let rest: string;
  if (comm) {
    const name = basename(comm);
    if (!direct.test(name) && !shellName.test(name) && !bunName.test(name)) return false;
    if (direct.test(name)) {
      return (prefix === comm && verifiedPath(prefix)) || (!comm.includes('/') && prefix.endsWith(`/${comm}`) && verifiedPath(prefix, true));
    }
    if (prefix.startsWith(`${comm} `)) {
      executable = comm;
      rest = prefix.slice(comm.length).trimStart();
    } else if (!comm.includes('/')) {
      const boundary = prefix.indexOf(`/${comm} `);
      if (boundary < 0) return false;
      executable = prefix.slice(0, boundary + comm.length + 1);
      if (!verifiedPath(executable, true)) return false;
      rest = prefix.slice(executable.length).trimStart();
    } else return false;
  } else {
    const shell = /^(?:\/[^\s]*\/)?(?:sh|bash|dash)\s+/.exec(prefix);
    const bun = /^(?:(?:\/[^\s]*\/)?bun(?:\.exe)?)\s+/.exec(prefix);
    const interpreter = shell ?? bun;
    if (!interpreter) {
      if (prefix.startsWith('-')) return false;
      if (direct.test(prefix)) return true;
      if (!/^(?=\/|\.\/|\.\.\/|[^\s/]+\/).*\/(?:asis|plannotator)(?:-[\w.-]+)?(?:\.exe)?$/.test(prefix)) return false;
      return verifiedPath(prefix);
    }
    executable = interpreter[0].trimEnd();
    rest = prefix.slice(interpreter[0].length);
  }
  if (!verifiedPath(executable)) return false;
  if (shellName.test(basename(executable))) {
    return !rest.startsWith('-') && rest.includes('/') && /\/(?:asis|plannotator)(?:-[\w.-]+)?$/.test(rest) && verifiedPath(rest);
  }
  if (!bunName.test(basename(executable))) return false;
  let sawRun = false;
  for (;;) {
    const run = /^run\s+/.exec(rest);
    if (run && !sawRun) { sawRun = true; rest = rest.slice(run[0].length); continue; }
    const flag = /^(?:(?:--preload|--define|-r)\s+(?!-)(?:\S+)\s+|--(?:preload|define)=\S+\s+|(?:--bun|--no-macros|--no-env-file)\s+)/.exec(rest);
    if (!flag) break;
    rest = rest.slice(flag[0].length);
  }
  return !rest.startsWith('-') && /(?:^|\/)index\.ts$/.test(rest) && verifiedPath(rest);
}

export function parseProcCmdline(raw: string): string[] {
  return raw ? (raw.endsWith('\0') ? raw.slice(0, -1) : raw).split('\0') : [];
}

function runsInbox(pid: number): boolean {
  try {
    return isInboxServerCommand(parseProcCmdline(readFileSync(`/proc/${pid}/cmdline`, 'utf8')));
  } catch {
    const comm = spawnSync('ps', ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf8' }).stdout?.trim();
    const args = spawnSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).stdout ?? '';
    // Without comm we cannot prove the executable boundary on this platform.
    return !!comm && isInboxServerCommandLine(args, { comm, fileExists: isRegularFile });
  }
}

/** Stop a child this test directly spawned, without reading or probing any registry. */
export async function stopOwnedInboxChild(child: ChildProcess, root: string): Promise<void> {
  if (!isScratchDataDir(root)) throw new Error('Refusing to stop an Inbox outside a scratch folder');
  const running = () => child.exitCode === null && child.signalCode === null && child.pid !== undefined;
  const wait = async (ms: number) => {
    const deadline = Date.now() + ms;
    while (running() && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50));
  };
  if (running()) child.kill('SIGTERM');
  await wait(5_000);
  if (running()) child.kill('SIGKILL');
  await wait(2_000);
  if (running()) throw new Error(`Owned scratch Inbox ${child.pid} survived termination`);
}

/** What the port says: the Inbox's own health answer, nothing (refused or no answer), or something else. */
async function health(port: number): Promise<{ pid: number; serverSession: string } | "nothing" | "other"> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/inbox/health`, { signal: AbortSignal.timeout(2000) });
    const body = (await response.json()) as { pid?: unknown; serverSession?: unknown };
    return typeof body.pid === "number" && typeof body.serverSession === "string" ? { pid: body.pid, serverSession: body.serverSession } : "other";
  } catch (error) {
    // A refused connection or a timeout is "nothing answers"; a page that is not JSON is someone else.
    return error instanceof SyntaxError ? "other" : "nothing";
  }
}

/** The process's working directory: /proc on Linux, `lsof` elsewhere; null when neither says. */
function cwdOf(pid: number): string | null {
  try {
    return readlinkSync(`/proc/${pid}/cwd`).replace(/ \(deleted\)$/, "");
  } catch {
    // Not Linux, or gone.
  }
  const out = spawnSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8" }).stdout ?? "";
  const line = out.split("\n").find((l) => l.startsWith("n"));
  return line ? line.slice(1).replace(/ \(deleted\)$/, "") : null;
}

function realOrResolved(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

const inside = (path: string, root: string) => path === root || path.startsWith(`${root}${sep}`);

/** This entry's process is the Inbox the scratch folder `root` started (see the header). */
export async function provenInbox(entry: InboxEntry, root: string): Promise<boolean> {
  // The test's own folder: a scratch folder, never the person's data dir or a folder holding it.
  if (!isScratchDataDir(root)) return false;
  // Never probe a user's reserved ports, even for a stale scratch registry.
  if ([19480, 45283, 59812].includes(entry.port)) return false;
  if (entry.pid === process.pid || !isAlive(entry.pid) || !runsInbox(entry.pid)) return false;
  const answer = await health(entry.port);
  if (answer === "other") return false;
  if (answer !== "nothing" && (answer.pid !== entry.pid || answer.serverSession !== entry.serverSession)) return false;
  // Its working directory, whenever it can be read, must be inside the test's folder; with nothing
  // answering on the port it is the only evidence left, so it must be readable then.
  const cwd = cwdOf(entry.pid);
  if (cwd === null) return answer !== "nothing";
  const realRoot = realOrResolved(root);
  return inside(cwd, realRoot) || inside(realOrResolved(cwd), realRoot);
}

/**
 * Send `signal` to the entry's Inbox when it is proven for `root`. Returns
 * whether it was sent; a process that is already gone, or cannot be proven,
 * is left alone.
 */
export async function signalProvenInbox(entry: InboxEntry | null, root: string, signal: NodeJS.Signals): Promise<boolean> {
  if (!entry || !(await provenInbox(entry, root))) return false;
  try {
    process.kill(entry.pid, signal);
    return true;
  } catch {
    return false;
  }
}

/** Like `signalProvenInbox`, but a test that means to signal its own Inbox fails when it cannot. */
export async function mustSignalInbox(entry: InboxEntry | null, root: string, signal: NodeJS.Signals): Promise<InboxEntry> {
  if (!entry) throw new Error(`no Inbox entry to ${signal}`);
  if (!(await signalProvenInbox(entry, root, signal))) {
    throw new Error(`pid ${entry.pid} is not provably the Inbox started under ${root}; not sending ${signal}`);
  }
  return entry;
}

export async function waitGone(pids: number[], ms: number): Promise<number[]> {
  const deadline = Date.now() + ms;
  let left = pids.filter(isAlive);
  while (left.length > 0 && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 100));
    left = left.filter(isAlive);
  }
  return left;
}

/**
 * Stop every proven Inbox among `targets`: SIGTERM (the clean stop takes a
 * tailnet mapping down), then SIGKILL what is still the same proven process
 * after `graceMs`. Signal `SIGKILL` straight away with `{ signal: "SIGKILL" }`.
 */
export async function stopProvenInboxes(
  targets: readonly { entry: InboxEntry; root: string }[],
  options: { graceMs?: number; signal?: "SIGTERM" | "SIGKILL" } = {},
): Promise<void> {
  const proven = new Map<number, { entry: InboxEntry; root: string }>();
  for (const target of targets) {
    if (!proven.has(target.entry.pid) && (await provenInbox(target.entry, target.root))) proven.set(target.entry.pid, target);
  }
  const pids = [...proven.keys()];
  const first = options.signal ?? "SIGTERM";
  for (const pid of pids) {
    try {
      process.kill(pid, first);
    } catch {
      // Already gone.
    }
  }
  if (first === "SIGTERM") {
    for (const pid of await waitGone(pids, options.graceMs ?? 5_000)) {
      // Proven again, so a pid reused meanwhile is never killed.
      const { entry, root } = proven.get(pid)!;
      if (!(await provenInbox(entry, root))) continue;
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone meanwhile.
      }
    }
  }
  await waitGone(pids, 2_000);
}
