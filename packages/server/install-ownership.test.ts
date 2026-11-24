import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PURGE_OWNED_TOP_LEVEL } from "./uninstall";
import {
  buildEntryFromDisk,
  canonicalizePath,
  executeWithJournal,
  getJournalPath,
  getLockPath,
  getManifestPath,
  inspectJournalRecovery,
  readManifest,
  recoverOwnershipJournal,
  resolveAsisOwnershipDir,
  revertOwnedTarget,
  sha256Buffer,
  snapshotSkillDirectory,
  verifyTargetForInstall,
  verifyTargetForUninstall,
  withOwnershipLock,
  writeAtomicFile,
  type OwnershipJournalRecord,
} from "./install-ownership";

const createdRoots: string[] = [];

function createTempDir(prefix = "asis-ownership-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdRoots.push(dir);
  return dir;
}

afterEach(() => {
  while (createdRoots.length > 0) {
    const dir = createdRoots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Asis install ownership manifest and journal", () => {
  test("resolves Asis ownership dir outside ~/.plannotator and PURGE_OWNED_TOP_LEVEL", () => {
    const linuxDefault = resolveAsisOwnershipDir({
      platform: "linux",
      homeDir: "/home/tester",
      env: {},
    });
    expect(linuxDefault).toBe("/home/tester/.local/state/asis");
    expect(linuxDefault).not.toContain(".plannotator");

    const xdgState = resolveAsisOwnershipDir({
      platform: "linux",
      homeDir: "/home/tester",
      env: { XDG_STATE_HOME: "/custom/state" },
    });
    expect(xdgState).toBe("/custom/state/asis");

    const winDir = resolveAsisOwnershipDir({
      platform: "win32",
      homeDir: "C:\\Users\\tester",
      env: { LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local" },
    });
    expect(winDir).toBe("C:\\Users\\tester\\AppData\\Local\\asis");

    expect(PURGE_OWNED_TOP_LEVEL).not.toContain("install-manifest.json");
    expect(PURGE_OWNED_TOP_LEVEL).not.toContain("install-journal.json");
  });

  test("executes atomic install via journal and recovers mid-write interruption cleanly", () => {
    const root = createTempDir();
    const ownershipDir = join(root, "state", "asis");
    const targetBin = join(root, "bin", "asis");
    mkdirSync(join(root, "bin"), { recursive: true });

    const payload = "#!/bin/sh\necho asis\n";
    const expectedSha = sha256Buffer(payload);

    // 1. Normal atomic execution commits manifest and removes journal
    const done = executeWithJournal(
      ownershipDir,
      {
        op: "install",
        entryKey: `binary:${targetBin}`,
        kind: "binary",
        origin: "created",
        targetPath: targetBin,
        computePlannedEntry: (preState, now) => ({
          key: `binary:${targetBin}`,
          product: "asis",
          kind: "binary",
          path: targetBin,
          canonicalPath: canonicalizePath(targetBin),
          origin: "created",
          sha256: expectedSha,
          mode: 0o755,
          previousState: preState,
          installedAt: now,
          updatedAt: now,
        }),
      },
      () => {
        writeFileSync(targetBin, payload);
        chmodSync(targetBin, 0o755);
      },
    );
    expect(done.status).toBe("none");
    expect(done.manifestState.status).toBe("valid");
    expect(existsSync(getJournalPath(ownershipDir))).toBe(false);
    expect(existsSync(getManifestPath(ownershipDir))).toBe(true);

    // 2. Crash AFTER target write, BEFORE manifest update -> recovery commits planned entry
    const targetConfig = join(root, ".gemini", "policies", "asis.toml");
    mkdirSync(join(root, ".gemini", "policies"), { recursive: true });
    const policyText = "decision = 'allow'\n";
    writeFileSync(targetConfig, policyText);
    const interruptedJournal: OwnershipJournalRecord = {
      version: 1,
      id: "interrupt-1",
      op: "install",
      entryKey: `hook-file:${targetConfig}`,
      targetPath: targetConfig,
      canonicalPath: canonicalizePath(targetConfig),
      kind: "hook-file",
      origin: "created",
      preState: { existed: false },
      plannedEntry: buildEntryFromDisk({
        key: `hook-file:${targetConfig}`,
        kind: "hook-file",
        path: targetConfig,
        origin: "created",
        now: "2026-01-01T00:00:00.000Z",
      }),
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    writeAtomicFile(getJournalPath(ownershipDir), JSON.stringify(interruptedJournal, null, 2), 0o600);

    expect(inspectJournalRecovery(ownershipDir).status).toBe("commit-planned");
    const recovered = recoverOwnershipJournal(ownershipDir);
    expect(recovered.status).toBe("commit-planned");
    expect(existsSync(getJournalPath(ownershipDir))).toBe(false);

    const manifestAfter = readManifest(ownershipDir);
    expect(manifestAfter.status).toBe("valid");
    if (manifestAfter.status === "valid") {
      expect(manifestAfter.manifest.entries[`hook-file:${targetConfig}`]?.sha256).toBe(
        sha256Buffer(policyText),
      );
    }

    // 3. Crash BEFORE target write -> recovery discards journal cleanly
    const missingTarget = join(root, "never-written.toml");
    const unwrittenJournal: OwnershipJournalRecord = {
      version: 1,
      id: "interrupt-2",
      op: "install",
      entryKey: `hook-file:${missingTarget}`,
      targetPath: missingTarget,
      canonicalPath: canonicalizePath(missingTarget),
      kind: "hook-file",
      origin: "created",
      preState: { existed: false },
      plannedEntry: {
        key: `hook-file:${missingTarget}`,
        product: "asis",
        kind: "hook-file",
        path: missingTarget,
        canonicalPath: canonicalizePath(missingTarget),
        origin: "created",
        sha256: sha256Buffer("never"),
        installedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    writeAtomicFile(getJournalPath(ownershipDir), JSON.stringify(unwrittenJournal, null, 2), 0o600);
    const recoveredEmpty = recoverOwnershipJournal(ownershipDir);
    expect(recoveredEmpty.status).toBe("discard-unwritten");
    expect(existsSync(getJournalPath(ownershipDir))).toBe(false);
  });

  test("preserves unrecorded files, user edits, unexpected symlinks, reappeared files, and corrupt manifests", () => {
    const root = createTempDir();
    const ownershipDir = join(root, "state", "asis");
    const binPath = join(root, "bin", "asis");
    const symlinkPath = join(root, "bin", "asis-link");
    const foreignPath = join(root, "bin", "custom");
    mkdirSync(join(root, "bin"), { recursive: true });
    writeFileSync(binPath, "#!/bin/sh\necho v1\n");
    writeFileSync(foreignPath, "#!/bin/sh\necho user-owned\n");
    symlinkSync(foreignPath, symlinkPath);

    // Missing manifest -> ambiguous existing file is preserved for both install & uninstall
    const missingState = readManifest(ownershipDir);
    expect(missingState.status).toBe("missing");
    expect(verifyTargetForInstall(binPath, `binary:${binPath}`, "binary", missingState).allowed).toBe(false);
    expect(verifyTargetForUninstall(binPath, `binary:${binPath}`, "binary", missingState).decision).toBe("preserve");

    // Record binPath in manifest, then verify dry-run & uninstall agree
    const recordedTarget = join(root, "bin", "asis-owned");
    writeFileSync(recordedTarget, "#!/bin/sh\necho owned\n");
    executeWithJournal(
      ownershipDir,
      {
        op: "install",
        entryKey: `binary:${recordedTarget}`,
        kind: "binary",
        origin: "created",
        targetPath: recordedTarget,
        computePlannedEntry: (pre, now) =>
          buildEntryFromDisk({
            key: `binary:${recordedTarget}`,
            kind: "binary",
            path: recordedTarget,
            origin: "created",
            previousState: pre,
            now,
          }),
      },
      () => {},
    );

    const validState = readManifest(ownershipDir);
    expect(verifyTargetForUninstall(recordedTarget, `binary:${recordedTarget}`, "binary", validState).decision).toBe("remove");

    // User modifies recorded file -> preserve on both install and uninstall
    writeFileSync(recordedTarget, "#!/bin/sh\necho edited-by-user\n");
    expect(verifyTargetForInstall(recordedTarget, `binary:${recordedTarget}`, "binary", validState).allowed).toBe(false);
    expect(verifyTargetForUninstall(recordedTarget, `binary:${recordedTarget}`, "binary", validState).decision).toBe("preserve");

    // Unexpected symlink -> preserve
    expect(verifyTargetForInstall(symlinkPath, `binary:${symlinkPath}`, "binary", validState).allowed).toBe(false);
    expect(verifyTargetForUninstall(symlinkPath, `binary:${symlinkPath}`, "binary", validState).decision).toBe("preserve");

    // File reappeared without a manifest entry (e.g. old backup restored) -> preserve
    const reappearedPath = join(root, "bin", "reappeared");
    writeFileSync(reappearedPath, "restored-from-old-copy");
    expect(verifyTargetForInstall(reappearedPath, `binary:${reappearedPath}`, "binary", validState).allowed).toBe(false);
    expect(verifyTargetForUninstall(reappearedPath, `binary:${reappearedPath}`, "binary", validState).decision).toBe("preserve");

    // Skill directory check including symlink inside dir
    const skillDir = join(root, "skills", "asis-review");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "# Asis Review\n");
    expect(snapshotSkillDirectory(skillDir).hasSymlink).toBe(false);
    executeWithJournal(
      ownershipDir,
      {
        op: "install",
        entryKey: `skill:${skillDir}`,
        kind: "skill",
        origin: "created",
        targetPath: skillDir,
        computePlannedEntry: (pre, now) =>
          buildEntryFromDisk({
            key: `skill:${skillDir}`,
            kind: "skill",
            path: skillDir,
            origin: "created",
            previousState: pre,
            now,
          }),
      },
      () => {},
    );
    const skillState = readManifest(ownershipDir);
    expect(verifyTargetForUninstall(skillDir, `skill:${skillDir}`, "skill", skillState).decision).toBe("remove");
    symlinkSync(foreignPath, join(skillDir, "extra-link"));
    expect(verifyTargetForUninstall(skillDir, `skill:${skillDir}`, "skill", skillState).decision).toBe("preserve");

    // Corrupt manifest -> preserve
    writeFileSync(getManifestPath(ownershipDir), "{not valid json");
    const corruptState = readManifest(ownershipDir);
    expect(corruptState.status).toBe("corrupt");
    expect(verifyTargetForInstall(recordedTarget, `binary:${recordedTarget}`, "binary", corruptState).allowed).toBe(false);
    expect(verifyTargetForUninstall(recordedTarget, `binary:${recordedTarget}`, "binary", corruptState).decision).toBe("preserve");
    // Corrupt manifest content remains untouched on disk
    expect(readFileSync(recordedTarget, "utf8")).toContain("edited-by-user");
  });

  test("enforces mode drift, mandatory sha256, empty subdirs in skills, dangling symlink remove recovery, safe revert, and exclusive lock", () => {
    const root = createTempDir();
    const ownershipDir = join(root, "state", "asis");

    // 1. Permission drift (chmod) on regular file preserves it on both install & uninstall
    const bin = join(root, "bin", "asis");
    const binBody = "#!/bin/sh\necho asis\n";
    mkdirSync(join(root, "bin"), { recursive: true });
    executeWithJournal(
      ownershipDir,
      {
        op: "install",
        entryKey: `binary:${bin}`,
        kind: "binary",
        origin: "created",
        targetPath: bin,
        computePlannedEntry: (pre, now) => ({
          key: `binary:${bin}`,
          product: "asis",
          kind: "binary",
          path: bin,
          canonicalPath: canonicalizePath(bin),
          origin: "created",
          sha256: sha256Buffer(binBody),
          mode: 0o755,
          previousState: pre,
          installedAt: now,
          updatedAt: now,
        }),
      },
      () => {
        writeAtomicFile(bin, binBody, 0o755);
      },
    );
    const validAfterBin = readManifest(ownershipDir);
    expect(verifyTargetForUninstall(bin, `binary:${bin}`, "binary", validAfterBin, "linux").decision).toBe("remove");
    chmodSync(bin, 0o600);
    expect(verifyTargetForInstall(bin, `binary:${bin}`, "binary", validAfterBin, "linux").allowed).toBe(false);
    expect(verifyTargetForUninstall(bin, `binary:${bin}`, "binary", validAfterBin, "linux").decision).toBe("preserve");
    chmodSync(bin, 0o755);

    // 2. Empty subdirectory added inside skill directory changes snapshot sha256 and triggers preserve
    const skillDir = join(root, "skills", "asis-review");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "# Review\n", { mode: 0o644 });
    executeWithJournal(
      ownershipDir,
      {
        op: "install",
        entryKey: `skill:${skillDir}`,
        kind: "skill",
        origin: "created",
        targetPath: skillDir,
        computePlannedEntry: (pre, now) =>
          buildEntryFromDisk({
            key: `skill:${skillDir}`,
            kind: "skill",
            path: skillDir,
            origin: "created",
            previousState: pre,
            now,
          }),
      },
      () => {},
    );
    const skillState = readManifest(ownershipDir);
    mkdirSync(join(skillDir, "user-empty-subdir"));
    expect(verifyTargetForUninstall(skillDir, `skill:${skillDir}`, "skill", skillState, "linux").decision).toBe("preserve");
    rmSync(join(skillDir, "user-empty-subdir"), { recursive: true, force: true });
    chmodSync(join(skillDir, "SKILL.md"), 0o600);
    expect(verifyTargetForUninstall(skillDir, `skill:${skillDir}`, "skill", skillState, "linux").decision).toBe("preserve");
    chmodSync(join(skillDir, "SKILL.md"), 0o644);

    // 3. Broken symlink on op: "remove" must count as STILL present on disk (never committed as removed)
    const danglingLink = join(root, "dangling-asis");
    symlinkSync(join(root, "does-not-exist"), danglingLink);
    const removeDanglingJournal: OwnershipJournalRecord = {
      version: 1,
      id: "remove-dangling",
      op: "remove",
      entryKey: `hook-file:${danglingLink}`,
      targetPath: danglingLink,
      canonicalPath: canonicalizePath(danglingLink),
      kind: "hook-file",
      origin: "created",
      preState: { existed: true, isSymlink: false, sha256: sha256Buffer("old") },
      plannedEntry: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    writeAtomicFile(getJournalPath(ownershipDir), JSON.stringify(removeDanglingJournal, null, 2), 0o600);
    expect(inspectJournalRecovery(ownershipDir, "linux").status).toBe("discard-unwritten");
    recoverOwnershipJournal(ownershipDir, "linux");
    expect(readFileSync(bin, "utf8")).toContain("echo asis");

    // 4. Mandatory sha256: manifest entry missing sha256 is rejected as corrupt
    const manifestNoSha = JSON.parse(readFileSync(getManifestPath(ownershipDir), "utf8"));
    delete manifestNoSha.entries[`binary:${bin}`].sha256;
    const savedValidManifest = readFileSync(getManifestPath(ownershipDir), "utf8");
    writeFileSync(getManifestPath(ownershipDir), JSON.stringify(manifestNoSha, null, 2));
    expect(readManifest(ownershipDir).status).toBe("corrupt");
    writeFileSync(getManifestPath(ownershipDir), savedValidManifest);

    // 5. revertOwnedTarget: refuses to overwrite file that reappeared on disk with foreign content
    const revertTarget = join(root, "revert.json");
    const origContent = '{"user":"keep"}\n';
    const asisContent = '{"user":"asis"}\n';
    writeFileSync(revertTarget, origContent, { mode: 0o640 });
    chmodSync(revertTarget, 0o640);
    executeWithJournal(
      ownershipDir,
      {
        op: "install",
        entryKey: `hook-file:${revertTarget}`,
        kind: "hook-file",
        origin: "created",
        targetPath: revertTarget,
        computePlannedEntry: (pre, now) => ({
          key: `hook-file:${revertTarget}`,
          product: "asis",
          kind: "hook-file",
          path: revertTarget,
          canonicalPath: canonicalizePath(revertTarget),
          origin: "created",
          sha256: sha256Buffer(asisContent),
          mode: 0o640,
          previousState: { ...pre, content: origContent },
          installedAt: now,
          updatedAt: now,
        }),
      },
      () => {
        writeAtomicFile(revertTarget, asisContent, 0o640);
      },
    );
    // Simulate target reappearing with foreign bytes when expected absent
    writeFileSync(revertTarget, '{"foreign":true}\n');
    const refusedForeign = revertOwnedTarget(ownershipDir, `hook-file:${revertTarget}`, {
      expectedCurrentState: "absent",
    });
    expect(refusedForeign.reverted).toBe(false);
    expect(readFileSync(revertTarget, "utf8")).toBe('{"foreign":true}\n');

    // Restore expected Asis content -> revert cleanly restores original content & mode
    writeAtomicFile(revertTarget, asisContent, 0o640);
    const reverted = revertOwnedTarget(ownershipDir, `hook-file:${revertTarget}`);
    expect(reverted.reverted).toBe(true);
    expect(readFileSync(revertTarget, "utf8")).toBe(origContent);

    // 6. Exclusive lock rejects concurrent lock holder after bounded timeout and unlocks cleanly afterwards
    writeAtomicFile(getLockPath(ownershipDir), '{"pid":999999}\n', 0o600);
    expect(() => withOwnershipLock(ownershipDir, () => "never", 40)).toThrow(/ownership lock/);
    rmSync(getLockPath(ownershipDir), { force: true });
    expect(withOwnershipLock(ownershipDir, () => "acquired", 100)).toBe("acquired");
    expect(existsSync(getLockPath(ownershipDir))).toBe(false);
  });
});
