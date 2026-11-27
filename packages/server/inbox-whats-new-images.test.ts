import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeReleaseNotes, writeUpdateState } from "@plannotator/shared/update-check";
import { startInboxServer, type InboxServer } from "./inbox";
import {
  allowedReleaseImageUrl,
  fetchReleaseImage,
  fetchReleaseImagesFor,
  readReleaseImages,
} from "./inbox-whats-new-images";

/** A PNG header naming its size (enough for the sniffer). */
function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  bytes.set([8, 6, 0, 0, 0], 24);
  return bytes;
}

let dataDir: string;
let savedDataDir: string | undefined;
let savedCheck: string | undefined;
let savedUrl: string | undefined;
let gh: ReturnType<typeof Bun.serve>;
let requests: string[];
const servers: InboxServer[] = [];

const origin = () => `http://127.0.0.1:${gh.port}`;
const asset = (name: string) => `https://raw.githubusercontent.com/backnotprop/plannotator/main/${name}.png`;

beforeEach(() => {
  dataDir = realpathSync(mkdtempSync(join(tmpdir(), "plannotator-whatsnew-images-")));
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  savedCheck = process.env.PLANNOTATOR_UPDATE_CHECK;
  savedUrl = process.env.PLANNOTATOR_UPDATE_API_URL;
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  delete process.env.PLANNOTATOR_UPDATE_CHECK;
  requests = [];
  gh = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      requests.push(req.url);
      return new Response("Unexpected release request", { status: 500 });
    },
  });
  process.env.PLANNOTATOR_UPDATE_API_URL = `${origin()}/releases/latest`;
});

afterEach(() => {
  for (const server of servers.splice(0)) server.stop();
  gh.stop(true);
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  restore("PLANNOTATOR_DATA_DIR", savedDataDir);
  restore("PLANNOTATOR_UPDATE_CHECK", savedCheck);
  restore("PLANNOTATOR_UPDATE_API_URL", savedUrl);
  rmSync(dataDir, { recursive: true, force: true });
});

const writeNotes = (notes: string, version = "0.28.12") => writeReleaseNotes({ version, notes, highlights: [] }, dataDir);

function seedImage(src: string, bytes: Uint8Array) {
  const dir = join(dataDir, "update-notes", "0.28.12");
  const file = `${createHash("sha256").update(bytes).digest("hex")}.png`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), bytes);
  const images = { [src]: { file, content_type: "image/png", bytes: bytes.length } };
  writeFileSync(join(dir, "images.json"), JSON.stringify({ v: 1, images }));
}

test("release image downloads reject GitHub URLs and make zero requests", async () => {
  const src = asset("a");
  expect(allowedReleaseImageUrl(src, {})).toBeNull();
  expect(allowedReleaseImageUrl("https://github.com/user-attachments/assets/a", {})).toBeNull();
  expect(allowedReleaseImageUrl("https://private-user-images.githubusercontent.com/a", {})).toBeNull();
  const loopback = `${origin()}/a.png`;
  expect(allowedReleaseImageUrl(loopback)).toBeNull();

  writeNotes(`![a](${loopback})`);
  const fetchImpl = spyOn(globalThis, "fetch").mockImplementation(() => {
    throw new Error("Unexpected release image request");
  });
  try {
    expect(await fetchReleaseImage(loopback, { fetchImpl })).toEqual({ ok: false, error: "disabled" });
    expect(await fetchReleaseImage(loopback)).toEqual({ ok: false, error: "disabled" });
    const deps = { version: "0.28.12", dataDir, enabled: () => true };
    expect(await fetchReleaseImagesFor({ ...deps, fetchImpl })).toEqual({ outcome: "disabled" });
    expect(await fetchReleaseImagesFor(deps)).toEqual({ outcome: "disabled" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(existsSync(join(dataDir, "update-notes", "0.28.12"))).toBe(false);
    expect(existsSync(join(dataDir, "update-state.json"))).toBe(false);
  } finally {
    fetchImpl.mockRestore();
  }
});

describe("the What's new page and its image route", () => {
  async function start(env: Record<string, string> = {}): Promise<InboxServer> {
    Object.assign(process.env, env);
    const server = await startInboxServer({
      dataDir,
      version: "0.28.12",
      binaryPath: null,
      healthTickMs: 60_000,
      updates: {
        fetchRelease: async () => ({ ok: false, error: "offline" }),
        isManaged: () => true,
        listSessions: () => [],
        launchInstaller: () => {},
      },
    });
    servers.push(server);
    return server;
  }
  const url = (server: InboxServer, src: string, version = "0.28.12") =>
    `http://127.0.0.1:${server.port}/api/inbox/whats-new/image?version=${version}&src=${encodeURIComponent(src)}`;

  test("the page lists the stored images and the route serves them with the image headers", async () => {
    writeNotes(`Notes.\n\n![a](${asset("a")})\n\n![gone](${asset("gone")})\n\n![traversal](${asset("traversal")})`);
    seedImage(asset("a"), png(4, 5));
    const manifest = join(dataDir, "update-notes", "0.28.12", "images.json");
    const saved = JSON.parse(readFileSync(manifest, "utf8"));
    saved.images[asset("traversal")] = { ...saved.images[asset("a")], file: "../outside.png" };
    writeFileSync(manifest, JSON.stringify(saved));
    const server = await start();
    const page = (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/whats-new?version=0.28.12`)).json()) as { images: string[] };
    expect(page.images).toEqual([asset("a")]);
    expect(requests).toEqual([]);

    const res = await fetch(url(server, asset("a")));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(res.headers.get("cache-control")).toBe("private, no-cache");
    expect(res.headers.get("x-image-width")).toBe("4");
    const etag = res.headers.get("etag")!;
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(png(4, 5));
    expect((await fetch(url(server, asset("a")), { headers: { "if-none-match": etag } })).status).toBe(304);
    expect((await fetch(url(server, asset("a")), { method: "HEAD" })).status).toBe(200);

    const code = async (r: Response) => [r.status, ((await r.json()) as { code: string }).code];
    expect(await code(await fetch(url(server, asset("a")), { headers: { "sec-fetch-site": "cross-site" } }))).toEqual([403, "cross_origin"]);
    expect(await code(await fetch(url(server, asset("a")), { headers: { "sec-fetch-site": "same-site" } }))).toEqual([403, "cross_origin"]);
    expect(await code(await fetch(url(server, asset("traversal"))))).toEqual([404, "image_not_stored"]);
    expect(await code(await fetch(url(server, asset("gone"))))).toEqual([404, "image_not_stored"]);
    expect(await code(await fetch(url(server, asset("never-in-notes"))))).toEqual([404, "image_not_referenced"]);
    expect(await code(await fetch(url(server, asset("a"), "../x")))).toEqual([422, "validation_error"]);
    expect(await code(await fetch(url(server, asset("a")), { method: "POST" }))).toEqual([405, "method_not_allowed"]);
  });

  test("a stored file that no longer matches its name is not served", async () => {
    writeNotes(`![a](${asset("a")})`);
    seedImage(asset("a"), png(4, 5));
    const server = await start();
    await fetch(`http://127.0.0.1:${server.port}/api/inbox/whats-new?version=0.28.12`);
    const entry = readReleaseImages("0.28.12", dataDir)[asset("a")]!;
    writeFileSync(join(dataDir, "update-notes", "0.28.12", entry.file), png(9, 9));
    expect((await fetch(url(server, asset("a")))).status).toBe(404);
  });

  test("update checks off: the page fetches no image and lists none", async () => {
    writeNotes(`![a](${asset("a")})`);
    const server = await start({ PLANNOTATOR_UPDATE_CHECK: "0" });
    const page = (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/whats-new?version=0.28.12`)).json()) as { images: string[] };
    expect(page.images).toEqual([]);
    expect(requests).toEqual([]);
    expect(existsSync(join(dataDir, "update-notes", "0.28.12"))).toBe(false);
  });

  test("a version this Inbox has no reason to show fetches nothing", async () => {
    writeNotes(`![a](${asset("a")})`, "0.20.1");
    writeUpdateState({}, dataDir);
    const server = await start();
    const page = (await (await fetch(`http://127.0.0.1:${server.port}/api/inbox/whats-new?version=0.20.1`)).json()) as { images: string[] };
    expect(page.images).toEqual([]);
    expect(requests).toEqual([]);
  });
});
