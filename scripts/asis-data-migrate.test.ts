import { afterEach, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyAsisData } from "./asis-data-migrate";

const scratch: string[] = [];
afterEach(async () => {
  for (const path of scratch.splice(0)) await rm(path, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "asis-copy-"));
  scratch.push(root);
  const source = join(root, "legacy");
  await mkdir(join(source, "inbox"), { recursive: true });
  return { root, source, destination: join(root, "asis") };
}

test("preserves data, timestamps and private modes, excludes daemon artifacts, and verifies retries", async () => {
  const { source, destination } = await fixture();
  await writeFile(join(source, "state.json"), "state");
  for (const name of ["message.json", "inbox.json", "inbox.log", "daemon.lock", "daemon.pid"]) {
    await writeFile(join(source, "inbox", name), name);
  }
  await writeFile(join(source, "ping.json"), "ping");
  const receipt = await copyAsisData(source, destination);
  expect(await copyAsisData(source, destination)).toEqual(receipt);
  for (const name of ["state.json", "inbox/message.json", "inbox"]) {
    const original = await lstat(join(source, name), { bigint: true });
    const copied = await lstat(join(destination, name), { bigint: true });
    expect(copied.mtimeNs).toBe(original.mtimeNs);
    expect(Number(copied.mode) & 0o777).toBe(original.isDirectory() ? 0o700 : 0o600);
  }
  expect(await readFile(join(destination, "inbox/message.json"), "utf8")).toBe("message.json");
  for (const name of ["ping.json", "inbox/inbox.json", "inbox/inbox.log", "inbox/daemon.lock", "inbox/daemon.pid"]) {
    expect(await Bun.file(join(destination, name)).exists()).toBe(false);
  }
  await writeFile(join(destination, "state.json"), "changed");
  await expect(copyAsisData(source, destination)).rejects.toThrow("conflict");
});

test("rejects symlinks and preserves a destination created during staging", async () => {
  const { root, source, destination } = await fixture();
  const state = join(source, "state.json");
  await writeFile(join(root, "secret"), "secret");
  await symlink(join(root, "secret"), state);
  await expect(copyAsisData(source, destination)).rejects.toThrow("Symbolic link");
  await rm(state);
  await writeFile(state, "state");
  await expect(copyAsisData(source, destination, {
    beforePublish: async () => { await mkdir(destination); },
  })).rejects.toThrow("Atomic publication failed");
  expect((await lstat(destination)).isDirectory()).toBe(true);
  expect(await Bun.file(join(destination, "state.json")).exists()).toBe(false);
});
