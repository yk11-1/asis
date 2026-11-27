/**
 * Server-side share URL generation for remote sessions
 *
 * Generates a share.plannotator.ai URL from plan content so remote users
 * can open the review in their local browser without port forwarding.
 */

import { compress } from "@plannotator/shared/compress";
import { encrypt } from "@plannotator/shared/crypto";
import { DEFAULT_PASTE_API, resolveShareConfig } from "@plannotator/shared/config";

export interface RemoteShareOptions {
  rawHtml?: string;
  pasteApiUrl?: string;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

/**
 * Generate a share URL from plan markdown content.
 *
 * Upstream sharing (share.plannotator.ai / workers.dev) is disabled by default
 * in asis unless ASIS_ALLOW_UPSTREAM_SHARE=1 or custom share/paste URLs are configured.
 */
export async function generateRemoteShareUrl(
  plan: string,
  shareBaseUrl?: string,
  options: RemoteShareOptions = {},
): Promise<string> {
  const { shareBaseUrl: base, pasteApiUrl } = resolveShareConfig({}, options.env, {
    shareBaseUrl,
    pasteApiUrl: options.pasteApiUrl,
  });
  if (!base) {
    throw new Error("Upstream sharing (share.plannotator.ai) is disabled in this local asis build. Set ASIS_ALLOW_UPSTREAM_SHARE=1 to opt in.");
  }
  if (options.rawHtml) {
    if (!pasteApiUrl) {
      throw new Error("Upstream paste sharing is disabled in this local asis build. Set ASIS_ALLOW_UPSTREAM_SHARE=1 to opt in.");
    }
    // Callers that start from a local file should pass self-contained HTML
    // so sibling assets keep working after the payload leaves the machine.
    return generateRemotePasteShareUrl(
      { p: plan, a: [], h: options.rawHtml, r: "html" },
      base,
      pasteApiUrl,
      options.fetchImpl,
    );
  }
  const hash = await compress({ p: plan, a: [] });
  return `${base}/#${hash}`;
}

async function generateRemotePasteShareUrl(
  payload: unknown,
  shareBaseUrl: string,
  pasteApiUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const compressed = await compress(payload);
  const { ciphertext, key } = await encrypt(compressed);

  const response = await fetchImpl(`${pasteApiUrl}/api/paste`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data: ciphertext }),
    signal: AbortSignal.timeout(5_000),
  });

  if (!response.ok) {
    throw new Error(await readPasteError(response, `Paste service returned ${response.status}`));
  }

  const result = (await response.json()) as { id?: unknown };
  if (typeof result.id !== "string" || !result.id) {
    throw new Error("Paste service response missing id");
  }

  const pasteParam =
    pasteApiUrl !== DEFAULT_PASTE_API
      ? `&paste=${base64UrlEncode(pasteApiUrl)}`
      : "";
  return `${shareBaseUrl}/p/${result.id}#key=${key}${pasteParam}`;
}

function base64UrlEncode(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}

async function readPasteError(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    return typeof body.error === "string" && body.error.trim() ? body.error : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Format byte size as human-readable string
 */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return kb < 100 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`;
}

/**
 * Generate a remote share URL and write it to stderr for the user.
 * Keeps the local server running, but warns when the fallback share link
 * cannot be created for remote sessions.
 */
export async function writeRemoteShareLink(
  content: string,
  shareBaseUrl: string | undefined,
  verb: string,
  noun: string,
  options: RemoteShareOptions = {},
): Promise<void> {
  try {
    const shareUrl = await generateRemoteShareUrl(content, shareBaseUrl, options);
    const size = formatSize(new TextEncoder().encode(shareUrl).length);
    process.stderr.write(
      `\n  Open this link on your local machine to ${verb}:\n` +
      `  ${shareUrl}\n\n` +
      `  (${size} — ${noun}, annotations added in browser)\n\n`
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const disabled = reason.includes("disabled in this local asis build");
    const pasteHint = !disabled && options.rawHtml
      ? " HTML sharing uses the paste service; check ASIS_PASTE_URL (or PLANNOTATOR_PASTE_URL) or try a smaller/self-contained HTML file."
      : "";
    process.stderr.write(
      `\n  Warning: could not create remote share link for ${noun}.\n` +
      `  ${reason}${reason.endsWith(".") ? "" : "."}${pasteHint}\n\n`
    );
  }
}
