/**
 * What's New can serve images already stored alongside release notes in
 * update-notes/<version>/images.json. Image downloads are disabled.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { MAX_REVIEW_IMAGE_PREVIEW_BYTES } from "@plannotator/shared/diff-paths";
import { inboxMessageRemoteImageRefsInOrder } from "@plannotator/shared/inbox/message-images";
import { readImageDimensions, sniffImageContentType } from "@plannotator/shared/review-image";
import {
  hasReleaseNotesContent,
  normalizeStableVersion,
  readReleaseNotes,
  updateCheckPaths,
} from "@plannotator/shared/update-check";

/** The most images one release keeps. */
export const RELEASE_IMAGES_MAX = 12;
/** The longest `src` the route takes. */
const RELEASE_IMAGE_SRC_MAX = 2048;

/** A stored image's file name: content-addressed. */
export const RELEASE_IMAGE_FILE_RE = /^([0-9a-f]{64})\.(png|jpg|gif|webp|avif|bmp|ico|svg)$/;

/** Release image downloads are disabled for every origin. */
export function allowedReleaseImageUrl(_raw: string | URL, _env?: NodeJS.ProcessEnv): URL | null {
  return null;
}

function releaseImageSources(notes: string): string[] {
  return inboxMessageRemoteImageRefsInOrder(notes).filter((src) => src.length <= RELEASE_IMAGE_SRC_MAX);
}

export interface ReleaseImageEntry {
  file: string;
  content_type: string;
  bytes: number;
  width?: number;
  height?: number;
}

interface ReleaseImagesManifest {
  v: 1;
  images: Record<string, ReleaseImageEntry>;
}

export function releaseImagesDir(version: string, dataDir?: string): string | null {
  const v = normalizeStableVersion(version);
  return v ? join(updateCheckPaths(dataDir).notes, v) : null;
}

/** The stored images of one release, src → file (only entries whose file name is well formed). */
export function readReleaseImages(version: string, dataDir?: string): Record<string, ReleaseImageEntry> {
  const dir = releaseImagesDir(version, dataDir);
  if (!dir) return {};
  try {
    const raw = JSON.parse(readFileSync(join(dir, "images.json"), "utf-8")) as Partial<ReleaseImagesManifest>;
    const out: Record<string, ReleaseImageEntry> = Object.create(null);
    if (!raw || typeof raw.images !== "object" || raw.images === null) return out;
    for (const [src, entry] of Object.entries(raw.images)) {
      if (!entry || typeof entry.file !== "string" || !RELEASE_IMAGE_FILE_RE.test(entry.file)) continue;
      if (typeof entry.content_type !== "string" || typeof entry.bytes !== "number") continue;
      out[src] = {
        file: entry.file,
        content_type: entry.content_type,
        bytes: entry.bytes,
        ...(typeof entry.width === "number" && typeof entry.height === "number" ? { width: entry.width, height: entry.height } : {}),
      };
    }
    return out;
  } catch {
    return {};
  }
}

/** The srcs of `notes` that have a stored file: what the page may load. */
export function storedReleaseImageSources(version: string, notes: string, dataDir?: string): string[] {
  const dir = releaseImagesDir(version, dataDir);
  if (!dir) return [];
  const stored = readReleaseImages(version, dataDir);
  return releaseImageSources(notes).filter((src) => {
    const entry = stored[src];
    return !!entry && existsSync(join(dir, entry.file));
  }).slice(0, RELEASE_IMAGES_MAX);
}

// ---------------------------------------------------------------------------
// Fetching one image
// ---------------------------------------------------------------------------

export type FetchedReleaseImage =
  | { ok: true; bytes: Uint8Array; contentType: string; width?: number; height?: number }
  | { ok: false; error: string };

export interface FetchReleaseImageOptions {
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  maxBytes?: number;
  maxPixels?: number;
}

export async function fetchReleaseImage(_src: string, _options: FetchReleaseImageOptions = {}): Promise<FetchedReleaseImage> {
  return { ok: false, error: "disabled" };
}

export interface ReleaseImagesFetchDeps {
  version: string;
  dataDir?: string;
  now?: () => number;
  enabled: () => boolean;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export type ReleaseImagesFetchOutcome =
  | { outcome: "none" | "present" | "disabled" | "not-due" }
  | { outcome: "fetched"; stored: string[]; failed: { src: string; error: string }[] }
  | { outcome: "failed"; error: string };

export async function fetchReleaseImagesFor(_deps: ReleaseImagesFetchDeps): Promise<ReleaseImagesFetchOutcome> {
  return { outcome: "disabled" };
}

export const INBOX_WHATS_NEW_IMAGE_PATH = "/api/inbox/whats-new/image";
/** As the Inbox's other image routes: an SVG opened directly never runs. */
const IMAGE_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
const GUARD_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": IMAGE_CSP,
  "Cross-Origin-Resource-Policy": "same-origin",
};

function refuse(status: number, code: string, error: string): Response {
  return new Response(JSON.stringify({ error, code }), {
    status,
    headers: { ...GUARD_HEADERS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function ifNoneMatchHits(header: string | null, etag: string): boolean {
  if (!header) return false;
  const strip = (tag: string) => tag.trim().replace(/^W\//, "");
  return header.split(",").some((tag) => tag.trim() === "*" || strip(tag) === etag);
}

/**
 * `GET /api/inbox/whats-new/image?version=X&src=<as written>`: a stored image
 * the release's saved notes still show. Reads only the release's own folder,
 * by a content-addressed file name from its map; never fetches.
 */
export function whatsNewImageRoute(req: Request, url: URL, dataDir: string): Response {
  if (req.method !== "GET" && req.method !== "HEAD") return refuse(405, "method_not_allowed", "Use GET.");
  const site = req.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") return refuse(403, "cross_origin", "Cross-origin requests are not accepted.");
  const version = normalizeStableVersion(url.searchParams.get("version") ?? "");
  const src = url.searchParams.get("src") ?? "";
  if (!version) return refuse(422, "validation_error", "version: a release version (X.Y.Z).");
  if (!src || src.length > RELEASE_IMAGE_SRC_MAX) return refuse(422, "validation_error", "src: the image's source as the notes write it.");
  const notes = readReleaseNotes(version, dataDir);
  if (!hasReleaseNotesContent(notes) || !releaseImageSources(notes.notes).includes(src)) {
    return refuse(404, "image_not_referenced", "The release notes show no such image.");
  }
  const entry = readReleaseImages(version, dataDir)[src];
  const dir = releaseImagesDir(version, dataDir)!;
  const match = entry ? RELEASE_IMAGE_FILE_RE.exec(entry.file) : null;
  if (!entry || !match) return refuse(404, "image_not_stored", "That image is not saved on this computer.");
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    const path = join(dir, entry.file);
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_REVIEW_IMAGE_PREVIEW_BYTES) return refuse(404, "image_not_stored", "That image is not saved on this computer.");
    bytes = new Uint8Array(readFileSync(path));
  } catch {
    return refuse(404, "image_not_stored", "That image is not saved on this computer.");
  }
  // Content-addressed: the bytes must still be the ones the name says.
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (sha !== match[1]) return refuse(404, "image_not_stored", "That image is not saved on this computer.");
  const contentType = sniffImageContentType(bytes);
  if (!contentType) return refuse(415, "not_an_image", "That file is not a recognized image.");
  const dims = readImageDimensions(bytes, contentType);
  const etag = `"${sha}"`;
  const headers: Record<string, string> = {
    ...GUARD_HEADERS,
    "Content-Type": contentType,
    "Cache-Control": "private, no-cache",
    ETag: etag,
    ...(dims ? { "X-Image-Width": String(dims.width), "X-Image-Height": String(dims.height) } : {}),
  };
  if (ifNoneMatchHits(req.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
  return new Response(req.method === "HEAD" ? null : bytes, { headers: { ...headers, "Content-Length": String(bytes.byteLength) } });
}
