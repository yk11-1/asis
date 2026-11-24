/**
 * `asis update [--check]` and `asis update-prepare` are disabled in local builds:
 * zero network calls, zero binary/filesystem side effects, clean exit codes.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runUpdateCommand, type UpdateCommandDeps } from "./update-command";
import type { FetchReleaseResult } from "@plannotator/shared/update-check";

let dataDir: string;
let out: string;
let err: string;
let installs: string[];

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "asis-update-cmd-"));
  out = "";
  err = "";
  installs = [];
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

const latest = (tag: string): (() => Promise<FetchReleaseResult>) => async () => ({ ok: true, release: { tag } });

function run(args: string[], overrides: Partial<UpdateCommandDeps> = {}) {
  return runUpdateCommand(args, {
    currentVersion: "0.28.10",
    dataDir,
    execPath: "/home/u/.local/bin/plannotator",
    platform: "linux",
    env: { HOME: "/home/u" },
    out: (t) => (out += t),
    err: (t) => (err += t),
    fetchRelease: latest("v0.28.11"),
    runInstaller: async (launch, write) => {
      installs.push(launch.version);
      write("  installer output\n");
      return 0;
    },
    ...overrides,
  });
}

describe("asis update (seams)", () => {
  test("update and update --check exit 0 without querying upstream or running an installer", async () => {
    let fetchCalls = 0;
    const countFetch = async (): Promise<FetchReleaseResult> => {
      fetchCalls++;
      return { ok: true, release: { tag: "v9.9.9" } };
    };
    expect(await run([], { fetchRelease: countFetch, fetchReleasePage: countFetch })).toBe(0);
    expect(out).toBe("Updates are disabled in this local asis build.\n");
    expect(err).toBe("");
    expect(fetchCalls).toBe(0);
    expect(installs).toEqual([]);

    out = "";
    expect(await run(["--check"], { fetchRelease: countFetch, fetchReleasePage: countFetch })).toBe(0);
    expect(out).toBe("Updates are disabled in this local asis build.\n");
    expect(err).toBe("");
    expect(fetchCalls).toBe(0);
    expect(installs).toEqual([]);
  });

  test("an unknown option is a usage error (exit 2)", async () => {
    expect(await run(["--force"])).toBe(2);
    expect(err).toContain("Usage:");
  });
});

describe.skipIf(process.platform === "win32")("asis update & update-prepare (process)", () => {
  const updateEntry = resolve(import.meta.dir, "update-command-entry.ts");
  const fullEntry = resolve(import.meta.dir, "index.ts");

  test("CLI process update and update --check exit 0 with zero network requests and zero lock/bin writes", async () => {
    const home = mkdtempSync(join(tmpdir(), "asis-update-proc-"));
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    symlinkSync(process.execPath, join(home, ".local", "bin", "plannotator"));
    let hits = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        hits++;
        return Response.json({ tag_name: "v9.9.9" });
      },
    });
    try {
      const cli = async (...args: string[]) => {
        const proc = Bun.spawn(["bun", "--define", '__CLI_VERSION__="0.1.0"', updateEntry, ...args], {
          env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            HOME: home,
            TMPDIR: home,
            PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
            PLANNOTATOR_DATA_DIR: dataDir,
            NO_ANON_PING: "1",
            PLANNOTATOR_UPDATE_API_URL: `http://127.0.0.1:${server.port}/releases/latest`,
            PLANNOTATOR_INSTALL_SCRIPT_URL: `http://127.0.0.1:${server.port}/install.sh`,
            PLANNOTATOR_RELEASE_DOWNLOAD_URL: `http://127.0.0.1:${server.port}/download`,
          },
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
        return { stdout, stderr, exitCode };
      };

      const checkRes = await cli("--check");
      expect(checkRes.exitCode).toBe(0);
      expect(checkRes.stdout).toBe("Updates are disabled in this local asis build.\n");
      expect(checkRes.stderr).toBe("");

      const runRes = await cli();
      expect(runRes.exitCode).toBe(0);
      expect(runRes.stdout).toBe("Updates are disabled in this local asis build.\n");
      expect(runRes.stderr).toBe("");

      expect(hits).toBe(0);
      expect(existsSync(join(dataDir, "update.lock"))).toBe(false);
      expect(readdirSync(home).filter((n) => n.startsWith("plannotator-update-"))).toEqual([]);
    } finally {
      server.stop(true);
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);

  test("update-prepare through full CLI entrypoint exits 75 with zero staging or network calls", async () => {
    const { removeStubbedHtml, stubHookDistHtml } = await import("../../../tests/helpers/hook-dist-stub");
    const stubbed = stubHookDistHtml();
    const work = mkdtempSync(join(tmpdir(), "asis-prepare-entry-"));
    let hits = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        hits++;
        return new Response("not found", { status: 404 });
      },
    });
    try {
      const proc = Bun.spawn(["bun", "run", fullEntry, "update-prepare", "v9.9.9"], {
        cwd: work,
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          HOME: work,
          TMPDIR: work,
          PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
          PLANNOTATOR_DATA_DIR: join(work, "data"),
          PLANNOTATOR_UPDATE_CHECK: "0",
          PLANNOTATOR_INSTALL_SCRIPT_URL: `http://127.0.0.1:${server.port}/install.sh`,
          PLANNOTATOR_RELEASE_DOWNLOAD_URL: `http://127.0.0.1:${server.port}/dl`,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
      expect(code).toBe(75);
      expect(stdout).toBe("");
      expect(stderr).toContain("updates are disabled in this local asis build");
      expect(hits).toBe(0);
      expect(readdirSync(work).filter((n) => n.startsWith("plannotator-update-"))).toEqual([]);
    } finally {
      server.stop(true);
      rmSync(work, { recursive: true, force: true });
      removeStubbedHtml(stubbed);
    }
  }, 30_000);
});
