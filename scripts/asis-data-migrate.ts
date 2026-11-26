/** Explicit, copy-only migration. The destination must be absent or a verified prior copy.
 * Pause writers during cutover: path checks cannot prevent concurrent mutation.
 * SIGKILL can leave an orphaned private staging directory for manual inspection.
 * The receipt records this copy only; it does not establish ownership or library provenance.
 */
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { lstat, readdir, realpath, mkdir, mkdtemp, rm, open } from 'node:fs/promises';
import { dirname, basename, join, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

const ENTRIES = ['config.json', 'state.json', 'themes', 'history', 'drafts', 'plans', 'feedback', 'inbox', 'shapes'] as const;
const RECEIPT = '.asis-copy-receipt.json';
type Item = { path: string; type: 'directory' | 'file'; sha256?: string; identity?: string; mtimeNs: string };
const contents = (items: Item[]) => items.map(({ identity: _identity, ...item }) => item);
type Receipt = { version: 1; source: string; destination: string; sourceIdentity: string; items: Item[] };
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export async function noLinks(path: string) {
  const absolute = resolve(path);
  const parts = absolute.split(sep).filter(Boolean);
  let current: string = sep;
  for (const part of parts) {
    current = join(current, part);
    const stat = await lstat(current);
    if (stat.isSymbolicLink()) throw new Error(`Symbolic link rejected: ${current}`);
  }
}
export async function readRegular(path: string): Promise<{ bytes: Buffer; identity: string; mtimeNs: string }> {
  await noLinks(path);
  const before = await lstat(path, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink()) throw new Error(`Not a regular file: ${path}`);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await file.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw new Error(`File replaced: ${path}`);
    const bytes = await file.readFile();
    const after = await lstat(path, { bigint: true });
    if (!after.isFile() || after.dev !== opened.dev || after.ino !== opened.ino || after.mtimeNs !== opened.mtimeNs || after.ctimeNs !== opened.ctimeNs) throw new Error(`File replaced: ${path}`);
    return { bytes, identity: `${opened.dev}:${opened.ino}`, mtimeNs: String(opened.mtimeNs) };
  } finally { await file.close(); }
}
async function scan(root: string, destination = false): Promise<Item[]> {
  const items: Item[] = [];
  async function visit(relative: string) {
    const path = join(root, relative);
    await noLinks(path);
    const stat = await lstat(path, { bigint: true });
    const mtimeNs = String(stat.mtimeNs);
    if (destination && (Number(stat.mode) & 0o7777) !== (stat.isDirectory() ? 0o700 : 0o600)) {
      throw new Error('Unexpected destination permissions: ' + path);
    }
    if (stat.isDirectory()) {
      items.push({ path: relative, type: 'directory', identity: String(stat.dev) + ':' + String(stat.ino), mtimeNs });
      for (const name of (await readdir(path)).sort()) {
        const ephemeral = relative === 'inbox' && (name === 'inbox.json' || name === 'inbox.log') ||
          (relative === 'inbox' || relative.startsWith('inbox' + sep)) && /\.(lock|pid)$/.test(name);
        if (ephemeral && destination) throw new Error('Unexpected destination entry: ' + join(path, name));
        if (!ephemeral) await visit(join(relative, name));
      }
    } else {
      const file = await readRegular(path);
      items.push({ path: relative, type: 'file', sha256: hash(file.bytes), identity: file.identity, mtimeNs: file.mtimeNs });
    }
  }
  if (destination) {
    for (const entry of await readdir(root)) {
      if (!(ENTRIES as readonly string[]).includes(entry) && entry !== RECEIPT) {
        throw new Error('Destination contains unexpected entry: ' + entry);
      }
    }
  }
  for (const entry of ENTRIES) {
    try { await lstat(join(root, entry)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
    await visit(entry);
  }
  return items;
}

async function syncDirectory(path: string): Promise<void> {
  const dir = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await dir.sync(); } finally { await dir.close(); }
}

async function writePrivate(path: string, bytes: Uint8Array | string): Promise<void> {
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.chmod(0o600);
    await file.writeFile(bytes);
    await file.sync();
  } finally { await file.close(); }
}

function restoreTimes(stage: string, items: Item[]): void {
  // Node utimes takes floating-point seconds. Use nanosecond timestamps so
  // the migration preserves the exact persisted mtime of each source entry.
  const program = `import json, os, sys
for item in reversed(json.load(sys.stdin)):
 path = os.path.join(sys.argv[1], item["path"])
 mtime = int(item["mtimeNs"])
 fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
 try:
  os.utime(fd, ns=(mtime, mtime))
  os.fsync(fd)
 finally:
  os.close(fd)
`;
  const result = spawnSync('python3', ['-c', program, stage], { input: JSON.stringify(items), encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    throw new Error('Could not restore mtime: ' + (result.error?.message ?? result.stderr));
  }
}

export async function copyAsisData(sourcePath: string, destinationPath: string, hooks: { beforePublish?: (stage: string) => Promise<void> } = {}): Promise<Receipt> {
  const source = resolve(sourcePath), destination = resolve(destinationPath);
  await noLinks(source);
  await noLinks(dirname(destination));
  if ((await realpath(source)) !== source || (await realpath(dirname(destination))) !== dirname(destination)) throw new Error('Non-canonical root');
  if (source === sep || destination === sep || source === destination ||
      source.startsWith(destination + sep) || destination.startsWith(source + sep)) throw new Error('Overlapping roots');
  const parentStat = await lstat(dirname(destination));
  const rootStat = await lstat(source);
  if (!rootStat.isDirectory()) throw new Error('Source must be a directory');
  const sourceIdentity = `${rootStat.dev}:${rootStat.ino}`;
  const items = await scan(source);
  const receipt: Receipt = { version: 1, source, destination, sourceIdentity, items };
  try {
    await lstat(destination);
    await noLinks(destination);
    const receiptPath = join(destination, RECEIPT);
    if (((await lstat(destination)).mode & 0o7777) !== 0o700 ||
        ((await lstat(receiptPath)).mode & 0o7777) !== 0o600) {
      throw new Error('Destination has unexpected permissions');
    }
    const existing = JSON.parse((await readRegular(receiptPath)).bytes.toString('utf8'));
    if (!same(existing, receipt) || !same(contents(await scan(destination, true)), contents(items))) throw new Error('Destination conflicts with source or receipt');
    // Refuse extra top-level content, including a legacy plan library.
    const allowed = new Set([...ENTRIES, RECEIPT]);
    if ((await readdir(destination)).some(name => !allowed.has(name as any))) throw new Error('Destination contains unexpected entries');
    await syncDirectory(dirname(destination));
    return receipt;
  } catch (error: any) {
    if (error.code !== 'ENOENT') throw error;
    // An existing destination with a missing receipt is a conflict, never an empty destination.
    try { await lstat(destination); } catch (e: any) { if (e.code !== 'ENOENT') throw e; return publish(); }
    throw new Error('Destination exists without a valid receipt');
  }
  async function publish(): Promise<Receipt> {
    const stage = await mkdtemp(join(dirname(destination), `.${basename(destination)}-stage-`));
    try {
      for (const item of items) {
        const target = join(stage, item.path);
        if (item.type === 'directory') {
          await mkdir(target, { mode: 0o700 });
        } else {
          const file = await readRegular(join(source, item.path));
          if (file.identity !== item.identity || file.mtimeNs !== item.mtimeNs || hash(file.bytes) !== item.sha256) {
            throw new Error('Source changed during copy');
          }
          await writePrivate(target, file.bytes);
        }
      }
      restoreTimes(stage, items);
      const current = await lstat(source);
      if (String(current.dev) + ':' + String(current.ino) !== sourceIdentity ||
          !same(await scan(source), items) || !same(contents(await scan(stage, true)), contents(items))) {
        throw new Error('Source or staged content changed before publication');
      }
      await writePrivate(join(stage, RECEIPT), JSON.stringify(receipt, null, 2) + '\n');
      await syncDirectory(stage);
      const stageRoot = await lstat(stage);
      const stageItems = await scan(stage, true);
      const stageReceipt = await readRegular(join(stage, RECEIPT));
      const receiptBytes = Buffer.from(JSON.stringify(receipt, null, 2) + '\n');
      async function verifyStage() {
        await noLinks(stage);
        const root = await lstat(stage);
        const names = (await readdir(stage)).sort();
        const expectedNames = [...new Set([RECEIPT, ...stageItems.map(item => item.path.split(sep)[0])])].sort();
        const currentReceipt = await readRegular(join(stage, RECEIPT));
        if (!root.isDirectory() || root.dev !== stageRoot.dev || root.ino !== stageRoot.ino ||
            !same(names, expectedNames) || !same(await scan(stage, true), stageItems) ||
            !same(contents(stageItems), contents(items)) || currentReceipt.identity !== stageReceipt.identity ||
            !currentReceipt.bytes.equals(receiptBytes)) throw new Error('Staging verification failed');
      }
      await verifyStage();
      await hooks.beforePublish?.(stage);
      await noLinks(source);
      await noLinks(dirname(destination));
      const finalParent = await lstat(dirname(destination));
      if (finalParent.dev !== parentStat.dev || finalParent.ino !== parentStat.ino) throw new Error('Destination parent replaced');
      const finalRoot = await lstat(source);
      if (`${finalRoot.dev}:${finalRoot.ino}` !== sourceIdentity || !same(await scan(source), items)) throw new Error('Source changed before publication');
      await verifyStage();
      publishNoReplace(stage, destination);
      await syncDirectory(dirname(destination));
      return receipt;
    } finally { await rm(stage, { recursive: true, force: true }); }
  }
}

/** Atomically move a file or directory without replacing an existing path. */
export function publishNoReplace(source: string, destination: string): void {
  if (process.platform !== 'linux') throw new Error('Atomic no-replace publication requires Linux renameat2');
  const program = `import ctypes, os, sys
lib = ctypes.CDLL(None, use_errno=True)
f = getattr(lib, "renameat2", None)
if f is None: sys.exit(95)
f.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
f.restype = ctypes.c_int
def open_parent(path):
 fd = os.open("/", os.O_RDONLY | os.O_DIRECTORY)
 try:
  for segment in os.path.dirname(path).split("/"):
   if not segment:
    continue
   child = os.open(segment, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
   os.close(fd)
   fd = child
  return fd
 except:
  os.close(fd)
  raise

source = open_parent(sys.argv[1])
destination = open_parent(sys.argv[2])
if f(source, os.fsencode(os.path.basename(sys.argv[1])),
     destination, os.fsencode(os.path.basename(sys.argv[2])), 1) != 0:
 e = ctypes.get_errno()
 print(os.strerror(e), file=sys.stderr)
 sys.exit(1)
os.fsync(destination)
`;
  const result = spawnSync('python3', ['-c', program, source, destination], { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    throw new Error('Atomic publication failed: ' + (result.error?.message ?? result.stderr.trim()));
  }
}

if (import.meta.main) {
  const [source, destination, ...extra] = process.argv.slice(2);
  if (!source || !destination || extra.length) throw new Error('Usage: bun scripts/asis-data-migrate.ts <source> <new-destination>');
  console.log(JSON.stringify(await copyAsisData(source, destination), null, 2));
}
