import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { isDotenvFileName, isSecretEnvPath, MAX_ANNOTATABLE_FILE_BYTES } from "@plannotator/shared/annotatable";

export function isSecretPlanPath(candidatePath: string): boolean {
  const name = basename(candidatePath);
  return isSecretEnvPath(candidatePath) || isDotenvFileName(name) || isDotenvFileName(name.replace(/[. ]+$/, ""));
}

function isInsideFolder(candidate: string, root: string): boolean {
  const remainder = relative(root, candidate);
  return remainder !== ".." && !remainder.startsWith(`..${sep}`) && !isAbsolute(remainder);
}

function missingPath(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

function permissionDenied(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "EACCES" || code === "EPERM";
}

export class PlanPathForbidden extends Error {}

function assertAllowed(path: string, root?: string, checkSecret = true): void {
  if ((root !== undefined && !isInsideFolder(path, root)) || (checkSecret && isSecretPlanPath(path))) {
    throw new PlanPathForbidden("Plan path is outside the allowed root or names a secret file");
  }
}

function splitPath(path: string): string[] {
  return path.split(process.platform === "win32" ? /[\\/]/ : "/").filter(Boolean);
}

function rawAbsolutePath(path: string, base: string): string {
  return isAbsolute(path) ? path : `${base}${sep}${path}`;
}

function nativeRealpath(path: string): string {
  return (realpathSync.native ?? realpathSync)(path);
}

function componentsInsideRoot(path: string, root: string): string[] {
  const volume = parse(path).root;
  const parts = splitPath(path.slice(volume.length));
  let prefix = volume;
  // Stop at the first prefix resolving to the root so the remaining components
  // cannot leave and reenter it, even when the prefix is an alias for the root.
  for (let index = 0; index <= parts.length; index++) {
    try {
      if (relative(root, nativeRealpath(prefix)) === "") return parts.slice(index);
    } catch (error) {
      if (missingPath(error)) break;
      throw error;
    }
    if (index < parts.length) prefix += `${index === 0 ? "" : sep}${parts[index]}`;
  }
  throw new PlanPathForbidden("Plan path is outside the allowed root");
}

/** Inspect links one at a time so a missing target still gets the path checks. */
function inspectPath(start: string, components: string[], allowedRoot?: string, allowMissing = true): string {
  let current = start;
  let pending = components;
  let links = 0;
  let missingDepth = 0;
  assertAllowed(current, allowedRoot, false);
  while (pending.length > 0) {
    const [component, ...rest] = pending;
    pending = rest;
    if (component === ".") continue;
    if (component === "..") {
      if (missingDepth > 0) {
        if (allowedRoot !== undefined) throw new Error("Cannot traverse the parent of a missing path component");
        missingDepth--;
      }
      current = dirname(current);
      assertAllowed(current, allowedRoot, false);
      continue;
    }

    const path = join(current, component);
    assertAllowed(path, allowedRoot, pending.length === 0);
    if (missingDepth > 0) {
      missingDepth++;
      current = path;
      continue;
    }
    let entry;
    try {
      entry = lstatSync(path);
    } catch (error) {
      if (!allowMissing || !missingPath(error)) throw error;
      missingDepth = 1;
      current = path;
      continue;
    }
    if (!entry.isSymbolicLink()) {
      if (!entry.isDirectory()) {
        assertAllowed(path, allowedRoot);
        if (pending.length > 0) {
          if (allowedRoot !== undefined) {
            throw Object.assign(new Error("Path component is not a directory"), { code: "ENOTDIR" });
          }
          missingDepth = 1;
        }
      }
      current = path;
      continue;
    }

    if (++links > 40) throw new PlanPathForbidden("Too many symbolic links");
    const target = readlinkSync(path);
    if (!isAbsolute(target)) {
      pending = [...splitPath(target), ...pending];
      continue;
    }

    const volume = parse(target).root;
    const targetParts = splitPath(target.slice(volume.length));
    const rootDepth = allowedRoot ? splitPath(allowedRoot.slice(parse(allowedRoot).root.length)).length : 0;
    const targetStart = join(volume, ...targetParts.slice(0, rootDepth));
    if (allowedRoot && (targetParts.slice(0, rootDepth).some((part) => part === "." || part === "..")
      || relative(allowedRoot, targetStart) !== "")) {
      throw new PlanPathForbidden("Symbolic link leaves the allowed root");
    }
    current = targetStart;
    pending = [...targetParts.slice(rootDepth), ...pending];
  }
  assertAllowed(current, allowedRoot);
  return current;
}

function inspectAbsolutePath(path: string): string {
  const volume = parse(path).root;
  return inspectPath(volume, splitPath(path.slice(volume.length)));
}

function checkNativePath(path: string, allowedRoot?: string): void {
  try {
    assertAllowed(nativeRealpath(path), allowedRoot);
  } catch (error) {
    if (!missingPath(error)) throw error;
  }
}

export function assertNotSecretFilePath(filePath: string, baseDir: string): void {
  if (filePath.includes("\0")) throw new Error("Invalid plan file path");
  assertAllowed(filePath);
  const candidates = new Set([rawAbsolutePath(filePath, resolve(baseDir))]);
  if (!isAbsolute(filePath)) candidates.add(rawAbsolutePath(filePath, rawAbsolutePath(baseDir, process.cwd())));
  try {
    if (!isAbsolute(filePath)) candidates.add(rawAbsolutePath(filePath, nativeRealpath(resolve(baseDir))));
  } catch (error) {
    if (!missingPath(error)) throw error;
  }
  for (const candidate of candidates) {
    assertAllowed(resolve(candidate));
    inspectAbsolutePath(candidate);
    checkNativePath(candidate);
  }
}

export function resolveExternalPlanPath(filePath: string, cwd: string): string {
  return inspectAbsolutePath(rawAbsolutePath(filePath, resolve(cwd)));
}

export function resolveRelativePathInsideRoot(filePath: string, cwd: string, allowedRoot: string): string | null {
  try {
    if (filePath.includes("\0")) return null;
    assertAllowed(filePath);
    const allowedReal = realpathSync(allowedRoot);
    const start = isAbsolute(filePath) ? allowedReal : nativeRealpath(resolve(cwd));
    const components = isAbsolute(filePath) ? componentsInsideRoot(filePath, allowedReal) : splitPath(filePath);
    const resolved = inspectPath(start, components, allowedReal);
    checkNativePath(rawAbsolutePath(filePath, start), allowedReal);
    // Keep the supplied name for aliases, but classify parent traversal by the
    // directory it actually reaches after expanding links.
    const identityPath = components.includes("..") ? resolved : join(start, ...components);
    const relativePath = relative(allowedReal, identityPath);
    return relativePath ? relativePath.split(sep).join("/") : null;
  } catch {
    return null;
  }
}

type GuardedPlanDoc =
  | { ok: true; resolvedPath: string; content: string }
  | { ok: false; status: 400 | 403 | 404; error: string };

export async function readGuardedPlanDoc(allowedRoot: string, requestedPath: string): Promise<GuardedPlanDoc> {
  if (!requestedPath.trim() || requestedPath.includes("\0")) {
    return { ok: false, status: 400, error: "Invalid document path" };
  }

  let allowedReal: string;
  try {
    allowedReal = realpathSync(allowedRoot);
    if (!statSync(allowedReal).isDirectory()) {
      return { ok: false, status: 404, error: "Document root not found" };
    }
  } catch (error) {
    if (permissionDenied(error)) return { ok: false, status: 403, error: "Document root is forbidden" };
    return { ok: false, status: 404, error: "Document root not found" };
  }

  try {
    assertAllowed(requestedPath);
    const inspectRequestedPath = () => {
      const components = isAbsolute(requestedPath)
        ? componentsInsideRoot(requestedPath, allowedReal)
        : splitPath(requestedPath);
      return inspectPath(allowedReal, components, allowedReal, false);
    };
    const resolvedPath = inspectRequestedPath();

    const before = statSync(resolvedPath);
    if (!before.isFile()) return { ok: false, status: 400, error: "Document must be a regular file" };
    if (before.size > MAX_ANNOTATABLE_FILE_BYTES) {
      return { ok: false, status: 400, error: "Document exceeds the size limit" };
    }

    const fd = openSync(resolvedPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const opened = fstatSync(fd);
      const after = inspectRequestedPath();
      if (after !== resolvedPath || opened.dev !== before.dev || opened.ino !== before.ino) {
        return { ok: false, status: 403, error: "Document path changed during the read" };
      }
      if (!opened.isFile()) return { ok: false, status: 400, error: "Document must be a regular file" };
      if (opened.size > MAX_ANNOTATABLE_FILE_BYTES) {
        return { ok: false, status: 400, error: "Document exceeds the size limit" };
      }

      const bytes = Buffer.allocUnsafe(opened.size + 1);
      let size = 0;
      while (size < bytes.length) {
        const count = readSync(fd, bytes, size, bytes.length - size, null);
        if (!count) break;
        size += count;
      }
      if (size > opened.size) return { ok: false, status: 400, error: "Document grew during the read" };
      return { ok: true, resolvedPath, content: bytes.toString("utf8", 0, size) };
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error instanceof PlanPathForbidden || permissionDenied(error) || (error as NodeJS.ErrnoException).code === "ELOOP") {
      return { ok: false, status: 403, error: "Document path is forbidden" };
    }
    return { ok: false, status: 404, error: "Document could not be read" };
  }
}
