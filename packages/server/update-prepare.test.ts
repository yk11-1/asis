/**
 * Safe updates, step 1: `update-prepare` (the running Plannotator downloads
 * the install script and both binaries' checksums with its own fetch) and the
 * POSIX update wrapper that runs it, then runs the saved script with
 * PLANNOTATOR_EXPECTED_SHA256.
 *
 * The rule these guard: an update either installs the genuine release or
 * changes nothing, and never leaves the install stuck. Offline, a refusing
 * proxy, a bad `.sha256`, Ctrl-C and a kill all end with the old binary in
 * place, the lock released and a result recorded.
 *
 * Everything is loopback or a stub: a fake release server, a stub `curl` for
 * install.sh's own binary download, a temp HOME and TMPDIR. Nothing reaches
 * the network and nothing downloaded is a real binary.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, X509Certificate } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import tls from "node:tls";
import { EMSIGN_ECC_G3_PEM } from "../../scripts/check-bun-runtime-trust";
import { makeSelfSignedTls, type SelfSignedTls } from "../../tests/helpers/self-signed-tls";
import { autoUpdatePaths, installerCommand } from "./auto-update";
import {
  UPDATE_CHECKSUM_MISMATCH,
  UPDATE_PREPARE_FAILED,
  UPDATE_STAGING_PREFIX,
  UPDATE_TLS_HINT,
  candidateAssets,
  curlBundleWithExtraCa,
  stagingFailureIn,
  curlCaCertificates,
  lastRunTlsFailure,
  nativeAsset,
  normalizeReleaseTag,
  prepareUpdate,
  releaseDownloadUrl,
  runUpdatePrepareCommand,
  sweepStaleUpdateDirs,
  systemTrustedCa,
  tlsFailureIn,
} from "./update-prepare";

const SCRIPT_HEAD = '#!/bin/bash\nREPO="backnotprop/plannotator"\n';
const OS = process.platform === "darwin" ? "darwin" : "linux";
const ARM = "a".repeat(64);
const X64 = "b".repeat(64);

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "plannotator-prep-test-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const staged = (dir: string = root) => readdirSync(dir).filter((n) => n.startsWith("plannotator-update-"));

type Route = (path: string) => Response | Promise<Response>;
/** A fetch over a route table, as the release server would answer. */
function fakeFetch(route: Route): typeof fetch {
  return (async (input: RequestInfo | URL) => route(new URL(String(input)).pathname)) as typeof fetch;
}
const genuine: Route = (path) => {
  if (path === "/install.sh") return new Response(`${SCRIPT_HEAD}echo ok\n# PLANNOTATOR_EXPECTED_SHA256\n`);
  const m = /\/v1\.2\.3\/(plannotator-[a-z]+-(arm64|x64))\.sha256$/.exec(path);
  if (m) return new Response(`${m[2] === "arm64" ? ARM : X64.toUpperCase()}  ${m[1]}\n`);
  return new Response("not found", { status: 404 });
};
const ENV = { PLANNOTATOR_INSTALL_SCRIPT_URL: "http://127.0.0.1:9/install.sh", PLANNOTATOR_RELEASE_DOWNLOAD_URL: "http://127.0.0.1:9/dl" };
const prepare = (route: Route, version = "1.2.3", platform: NodeJS.Platform = "linux", arch = "arm64") =>
  prepareUpdate({ version, platform, arch, env: ENV, tmpRoot: root, fetchImpl: fakeFetch(route) });

describe("prepareUpdate disabled in asis", () => {
  test("never downloads scripts or checksums and stages nothing", async () => {
    let calls = 0;
    const countingFetch = (async () => {
      calls++;
      return new Response("unexpected", { status: 200 });
    }) as unknown as typeof fetch;

    const r = await prepareUpdate({ version: "1.2.3", platform: "linux", arch: "arm64", env: ENV, tmpRoot: root, fetchImpl: countingFetch });
    expect(r).toEqual({ ok: false, error: "Updates are disabled in this local asis build." });
    expect(calls).toBe(0);
    expect(staged()).toEqual([]);
  });

  test("releaseDownloadUrl returns empty string regardless of override env", () => {
    expect(releaseDownloadUrl({})).toBe("");
    expect(releaseDownloadUrl({ PLANNOTATOR_RELEASE_DOWNLOAD_URL: "http://127.0.0.1:5/dl/" })).toBe("");
    expect(releaseDownloadUrl({ PLANNOTATOR_RELEASE_DOWNLOAD_URL: "https://mirror.example/dl" })).toBe("");
  });

  test("candidateAssets, nativeAsset and normalizeReleaseTag pure helpers work cleanly", () => {
    expect(candidateAssets("darwin")).toEqual(["plannotator-darwin-arm64", "plannotator-darwin-x64"]);
    expect(candidateAssets("linux")).toEqual(["plannotator-linux-arm64", "plannotator-linux-x64"]);
    expect(nativeAsset("darwin", "x64")).toBe("plannotator-darwin-x64");
    expect(nativeAsset("linux", "arm64")).toBe("plannotator-linux-arm64");
    expect(nativeAsset("linux", "ia32")).toBeNull();
    expect(normalizeReleaseTag("v1.2.3")).toBe("v1.2.3");
    expect(normalizeReleaseTag("01.2.3")).toBe("v1.2.3");
    for (const bad of ["1.2.3-rc.1", "1.2", "latest", "1.2.3; rm -rf /", "../1.2.3"]) {
      expect(normalizeReleaseTag(bad)).toBeNull();
    }
  });
});

describe("update-prepare command", () => {
  test("always exits 75 with disabled message and usage errors on bad args", async () => {
    let out = "";
    let err = "";
    const code = await runUpdatePrepareCommand(["1.2.3"], {
      platform: "linux",
      env: ENV,
      tmpRoot: root,
      fetchImpl: fakeFetch(genuine),
      out: (t) => (out += t),
      err: (t) => (err += t),
    });
    expect(code).toBe(UPDATE_PREPARE_FAILED);
    expect(out).toBe("");
    expect(err).toContain("updates are disabled in this local asis build");

    err = "";
    expect(
      await runUpdatePrepareCommand([], {
        platform: "linux",
        out: () => {},
        err: (t) => (err += t),
      }),
    ).toBe(UPDATE_PREPARE_FAILED);
    expect(err).toContain("usage: asis update-prepare");
  });

  test("leftovers of a killed run are swept once as old as a stale lock, never a live run's", () => {
    const old = join(root, "plannotator-update-old");
    const fresh = join(root, "plannotator-update-fresh");
    const other = join(root, "something-else");
    for (const d of [old, fresh, other]) mkdirSync(d);
    const hourAgo = (Date.now() - 2 * 60 * 60 * 1000) / 1000;
    utimesSync(old, hourAgo, hourAgo);
    utimesSync(other, hourAgo, hourAgo);
    expect(sweepStaleUpdateDirs(root)).toBe(1);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(other)).toBe(true);
  });
});

describe.skipIf(process.platform === "win32")("certificate CA helpers", () => {
  let tlsFiles: SelfSignedTls;
  beforeEach(() => {
    const dir = join(root, "certs");
    mkdirSync(dir);
    tlsFiles = makeSelfSignedTls(dir);
  });

  test("the retry never takes emSign ECC Root CA - G3 back from this computer's store", () => {
    const store = (system: string[]) => (kind: string) => (kind === "system" ? system : [...tls.rootCertificates]);
    expect(systemTrustedCa(store([EMSIGN_ECC_G3_PEM]), {})).toBeNull();
    const roots = systemTrustedCa(store([EMSIGN_ECC_G3_PEM, tlsFiles.caPem]), {})!;
    expect(roots).toContain(tlsFiles.caPem);
    expect(roots.some((pem) => new X509Certificate(pem).fingerprint256 === new X509Certificate(EMSIGN_ECC_G3_PEM).fingerprint256)).toBe(false);
    expect(systemTrustedCa(store([]), {})).toBeNull();
    // Nor from what only curl reads.
    const g3File = join(root, "g3.pem");
    writeFileSync(g3File, EMSIGN_ECC_G3_PEM);
    expect(systemTrustedCa(store([]), { CURL_CA_BUNDLE: g3File })).toBeNull();
  });

  // The NODE_EXTRA_CA_CERTS hint must be complete: Plannotator's fetch trusts
  // that root, so install.sh's curl (which downloads the binary) must too,
  // without losing any root it trusted before.
  test("NODE_EXTRA_CA_CERTS: a curl bundle of every root curl had plus that one, never G3; nothing without it", () => {
    const store = (kind: string) => (kind === "system" ? [] : [...tls.rootCertificates]);
    expect(curlBundleWithExtraCa({}, store)).toBeNull();
    expect(curlBundleWithExtraCa({ NODE_EXTRA_CA_CERTS: join(root, "missing.pem") }, store)).toBeNull();
    const bundle = curlBundleWithExtraCa({ NODE_EXTRA_CA_CERTS: tlsFiles.caFile }, store)!;
    expect(bundle).toContain(tlsFiles.caPem.trim());
    for (const pem of tls.rootCertificates) expect(bundle).toContain(pem.trim());
    const withG3 = join(root, "extra-with-g3.pem");
    writeFileSync(withG3, `${EMSIGN_ECC_G3_PEM}\n${tlsFiles.caPem}`);
    const filtered = curlBundleWithExtraCa({ NODE_EXTRA_CA_CERTS: withG3 }, (kind) => (kind === "system" ? [EMSIGN_ECC_G3_PEM] : [...tls.rootCertificates]))!;
    const g3 = new X509Certificate(EMSIGN_ECC_G3_PEM).fingerprint256;
    const pems = filtered.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)!;
    expect(pems.some((pem) => new X509Certificate(pem).fingerprint256 === g3)).toBe(false);
    expect(filtered).toContain(tlsFiles.caPem.trim());
  });

  // On main, curl also read $CURL_CA_BUNDLE and `cacert` / `capath` in
  // ~/.curlrc: a company root only there must still get the update through.
  // Every test here gives its own HOME; the real ~/.curlrc is never read.
  describe("a root only curl read", () => {
    const pem = () => tlsFiles.caPem.trim();
    const home = () => {
      const h = join(root, "home-curl");
      mkdirSync(h, { recursive: true });
      return h;
    };

    test("$CURL_CA_BUNDLE: read; missing, a directory or oversized: skipped without a word", () => {
      expect(curlCaCertificates({ CURL_CA_BUNDLE: tlsFiles.caFile })).toEqual([pem()]);
      expect(curlCaCertificates({ CURL_CA_BUNDLE: join(root, "missing.pem") })).toEqual([]);
      expect(curlCaCertificates({ CURL_CA_BUNDLE: root })).toEqual([]);
      const big = join(root, "big.pem");
      writeFileSync(big, `${tlsFiles.caPem}${"#".repeat(5 * 1024 * 1024)}\n`);
      expect(curlCaCertificates({ CURL_CA_BUNDLE: big })).toEqual([]);
    });

    test("~/.curlrc cacert and capath, in curl's spellings; relative paths and other options ignored", () => {
      const h = home();
      const dir = join(root, "capath");
      mkdirSync(dir);
      writeFileSync(join(dir, "corp.pem"), tlsFiles.caPem);
      writeFileSync(join(dir, "README"), "not a certificate\n");
      writeFileSync(join(h, ".curlrc"), `# company\nsilent\ncacert = "${tlsFiles.caFile}"\n--capath ${dir}\ncacert: relative.pem\n`);
      expect(curlCaCertificates({ HOME: h })).toEqual([pem(), pem()]);
      writeFileSync(join(h, ".curlrc"), `cacert=~/certs/ca.pem\n`);
      mkdirSync(join(h, "certs"));
      writeFileSync(join(h, "certs", "ca.pem"), tlsFiles.caPem);
      expect(curlCaCertificates({ HOME: h })).toEqual([pem()]);
      // curl reads the first .curlrc that exists: $CURL_HOME before $HOME.
      const curlHome = join(root, "curl-home");
      mkdirSync(curlHome);
      writeFileSync(join(curlHome, ".curlrc"), "verbose\n");
      expect(curlCaCertificates({ HOME: h, CURL_HOME: curlHome })).toEqual([]);
      // An unreadable or missing one: nothing, no error.
      expect(curlCaCertificates({ HOME: join(root, "no-such-home") })).toEqual([]);
    });

  });
});

describe("update.log: the last run's TLS failure", () => {
  const END = (code: number) => `[2026-10-27T00:00:00Z] update: install.sh exited ${code}\n`;
  test("only the last finished run counts", () => {
    const log = join(root, "update.log");
    writeFileSync(log, `${UPDATE_TLS_HINT.untrusted}\n${END(75)}update: could not download the update (offline)\n${END(75)}`);
    expect(lastRunTlsFailure(log)).toBeNull();
    writeFileSync(log, `${END(0)}update: x\n${UPDATE_TLS_HINT.revoked}\n${END(75)}`);
    expect(lastRunTlsFailure(log)).toBe("revoked");
    writeFileSync(log, `${UPDATE_TLS_HINT.untrusted}\n${END(75)}`);
    expect(lastRunTlsFailure(log)).toBe("untrusted");
    expect(lastRunTlsFailure(join(root, "missing.log"))).toBeNull();
  });
});
