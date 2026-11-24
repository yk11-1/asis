import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { t3HookCommand } from "@plannotator/shared/t3-hook-command";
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

    // 7. B3-b: op="update" journal on shared-config with command & missing sha256 rebuilds complete valid manifest entry on recovery
    const claudeSettings = join(root, "claude-t3", "settings.json");
    const beforeT3 = '{"hooks":{}}\n';
    const command = t3HookCommand(join(root, "custom bin", "asis"), join(root, "Asis's data"));
    const hook = { type: "command", command };
    const bashEntry = { matcher: "Bash", hooks: [hook] };
    const afterT3 = JSON.stringify({ hooks: { PreToolUse: [bashEntry] } }) + "\n";
    mkdirSync(dirname(claudeSettings), { recursive: true });
    const sharedUpdateJournal: OwnershipJournalRecord = {
      version: 1,
      id: "t3-shared-crash",
      op: "update",
      entryKey: `claude-settings:${claudeSettings}`,
      targetPath: claudeSettings,
      canonicalPath: canonicalizePath(claudeSettings),
      kind: "shared-config",
      origin: "shared",
      preState: { existed: true, isSymlink: false, sha256: sha256Buffer(beforeT3), mode: 0o644 },
      plannedEntry: {
        key: `claude-settings:${claudeSettings}`,
        product: "asis",
        kind: "shared-config",
        path: claudeSettings,
        canonicalPath: canonicalizePath(claudeSettings),
        origin: "shared",
        command,
        matcher: "Bash",
        sha256: "",
        mode: 0o644,
        installedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
      createdAt: "2026-01-02T00:00:00.000Z",
    };
    const t3Key = sharedUpdateJournal.entryKey;
    const t3JournalPath = getJournalPath(ownershipDir);
    for (const [config, plannedEntry] of [
      [{ description: "mentions t3-hook" }, { ...sharedUpdateJournal.plannedEntry, command: "t3-hook", matcher: undefined }],
      [{ description: command }, sharedUpdateJournal.plannedEntry],
      [{ hooks: { PostToolUse: [bashEntry] } }, sharedUpdateJournal.plannedEntry],
      [{ hooks: { PreToolUse: [{ ...bashEntry, matcher: "Read" }] } }, sharedUpdateJournal.plannedEntry],
      [{ hooks: { PreToolUse: [{ ...bashEntry, hooks: [{ ...hook, command: command.replace("custom bin", "other bin") }] }] } }, sharedUpdateJournal.plannedEntry],
    ] as const) {
      const content = JSON.stringify(config);
      writeAtomicFile(claudeSettings, content, 0o644);
      writeAtomicFile(t3JournalPath, JSON.stringify({ ...sharedUpdateJournal, plannedEntry }), 0o600);
      const rejected = recoverOwnershipJournal(ownershipDir, "linux");
      expect(rejected.status).toBe("preserve-ambiguous");
      expect(rejected.manifestState.status === "valid" && rejected.manifestState.manifest.entries[t3Key]).toBeUndefined();
      expect(readFileSync(claudeSettings, "utf8")).toBe(content);
      expect(existsSync(t3JournalPath)).toBe(true);
    }
    writeAtomicFile(claudeSettings, afterT3, 0o644);
    writeAtomicFile(t3JournalPath, JSON.stringify(sharedUpdateJournal), 0o600);
    expect(inspectJournalRecovery(ownershipDir, "linux").status).toBe("commit-planned");
    recoverOwnershipJournal(ownershipDir, "linux");
    const afterT3Manifest = readManifest(ownershipDir);
    expect(afterT3Manifest.status).toBe("valid");
    if (afterT3Manifest.status === "valid") {
      const entry = afterT3Manifest.manifest.entries[`claude-settings:${claudeSettings}`];
      expect(entry?.sha256).toBe(sha256Buffer(afterT3));
      expect(entry?.mode).toBe(0o644);
      expect(entry?.command).toBe(command);
      expect(entry?.matcher).toBe("Bash");
      expect(entry?.installedAt).toBe("2026-01-01T00:00:00.000Z");
    }

    // 8. B3-c: op="revert" with plannedEntry: null commits manifest deletion when reverted on disk and discards when still pre-revert
    const revertRecoverTarget = join(root, "revert-recover.json");
    const preAsisBytes = '{"prev":1}\n';
    const asisInstalledBytes = '{"asis":2}\n';
    writeAtomicFile(revertRecoverTarget, asisInstalledBytes, 0o644);
    executeWithJournal(
      ownershipDir,
      {
        op: "install",
        entryKey: `hook-file:${revertRecoverTarget}`,
        kind: "hook-file",
        origin: "created",
        targetPath: revertRecoverTarget,
        computePlannedEntry: (_pre, now) => ({
          key: `hook-file:${revertRecoverTarget}`,
          product: "asis",
          kind: "hook-file",
          path: revertRecoverTarget,
          canonicalPath: canonicalizePath(revertRecoverTarget),
          origin: "created",
          sha256: sha256Buffer(asisInstalledBytes),
          mode: 0o644,
          previousState: { existed: true, isSymlink: false, sha256: sha256Buffer(preAsisBytes), mode: 0o644 },
          installedAt: now,
          updatedAt: now,
        }),
      },
      () => {},
    );
    const revertJournalBase: OwnershipJournalRecord = {
      version: 1,
      id: "revert-crash-1",
      op: "revert",
      entryKey: `hook-file:${revertRecoverTarget}`,
      targetPath: revertRecoverTarget,
      canonicalPath: canonicalizePath(revertRecoverTarget),
      kind: "hook-file",
      origin: "created",
      preState: { existed: true, isSymlink: false, sha256: sha256Buffer(asisInstalledBytes), mode: 0o644 },
      plannedEntry: null,
      createdAt: "2026-01-03T00:00:00.000Z",
    };
    // Crashed BEFORE writing restored bytes -> discard-unwritten
    writeAtomicFile(getJournalPath(ownershipDir), JSON.stringify(revertJournalBase, null, 2), 0o600);
    expect(inspectJournalRecovery(ownershipDir, "linux").status).toBe("discard-unwritten");
    recoverOwnershipJournal(ownershipDir, "linux");
    expect(readManifest(ownershipDir)).toMatchObject({ status: "valid" });
    // Crashed AFTER writing restored pre-Asis bytes -> commit-planned (deletes entry from manifest)
    writeAtomicFile(revertRecoverTarget, preAsisBytes, 0o644);
    writeAtomicFile(getJournalPath(ownershipDir), JSON.stringify(revertJournalBase, null, 2), 0o600);
    expect(inspectJournalRecovery(ownershipDir, "linux").status).toBe("commit-planned");
    recoverOwnershipJournal(ownershipDir, "linux");
    const afterRevertManifest = readManifest(ownershipDir);
    expect(afterRevertManifest.status).toBe("valid");
    if (afterRevertManifest.status === "valid") {
      expect(afterRevertManifest.manifest.entries[`hook-file:${revertRecoverTarget}`]).toBeUndefined();
    }

    // Manifest already committed; recovery removes only the leftover journal.
    const manifestBytes = readFileSync(getManifestPath(ownershipDir), "utf8");
    const journalPath = getJournalPath(ownershipDir);
    for (const currentBytes of [preAsisBytes, '{"foreign":true}\n']) {
      writeAtomicFile(revertRecoverTarget, currentBytes, 0o644);
      writeAtomicFile(journalPath, JSON.stringify(revertJournalBase), 0o600);
      expect(inspectJournalRecovery(ownershipDir, "linux").status).toBe("already-committed");
      expect(existsSync(journalPath)).toBe(true);
      expect(recoverOwnershipJournal(ownershipDir, "linux").status).toBe("already-committed");
      expect(existsSync(journalPath)).toBe(false);
      expect(readFileSync(getManifestPath(ownershipDir), "utf8")).toBe(manifestBytes);
      expect(readFileSync(revertRecoverTarget, "utf8")).toBe(currentBytes);
    }

    // 9. B3-c: revertOwnedTarget refuses canonical mismatch under expectedCurrentState="absent" and refuses missing prev.sha256
    const realParent = join(root, "real-parent");
    const swappedParent = join(root, "swapped-parent");
    const redirectDest = join(root, "elsewhere");
    mkdirSync(realParent, { recursive: true });
    mkdirSync(redirectDest, { recursive: true });
    const symlinkTargetPath = join(swappedParent, "file.json");
    symlinkSync(realParent, swappedParent);
    const canSymlinkTarget = canonicalizePath(symlinkTargetPath);
    writeAtomicFile(join(realParent, "file.json"), '{"asis":true}\n', 0o644);
    executeWithJournal(
      ownershipDir,
      {
        op: "install",
        entryKey: `hook-file:${symlinkTargetPath}`,
        kind: "hook-file",
        origin: "created",
        targetPath: symlinkTargetPath,
        computePlannedEntry: (_pre, now) => ({
          key: `hook-file:${symlinkTargetPath}`,
          product: "asis",
          kind: "hook-file",
          path: symlinkTargetPath,
          canonicalPath: canSymlinkTarget,
          origin: "created",
          sha256: sha256Buffer('{"asis":true}\n'),
          mode: 0o644,
          previousState: { existed: true, isSymlink: false, sha256: sha256Buffer('{"prev":1}\n'), mode: 0o644, content: '{"prev":1}\n' },
          installedAt: now,
          updatedAt: now,
        }),
      },
      () => {},
    );
    rmSync(join(realParent, "file.json"));
    rmSync(swappedParent);
    symlinkSync(redirectDest, swappedParent);
    const refusedCanonical = revertOwnedTarget(ownershipDir, `hook-file:${symlinkTargetPath}`, {
      expectedCurrentState: "absent",
    });
    expect(refusedCanonical.reverted).toBe(false);
    expect(refusedCanonical.reason).toContain("canonical path mismatch");

    const noPrevShaPath = join(root, "no-prev-sha.json");
    writeAtomicFile(noPrevShaPath, '{"asis":1}\n', 0o644);
    executeWithJournal(
      ownershipDir,
      {
        op: "install",
        entryKey: `hook-file:${noPrevShaPath}`,
        kind: "hook-file",
        origin: "created",
        targetPath: noPrevShaPath,
        computePlannedEntry: (_pre, now) => ({
          key: `hook-file:${noPrevShaPath}`,
          product: "asis",
          kind: "hook-file",
          path: noPrevShaPath,
          canonicalPath: canonicalizePath(noPrevShaPath),
          origin: "created",
          sha256: sha256Buffer('{"asis":1}\n'),
          mode: 0o644,
          previousState: { existed: true, isSymlink: false, content: '{"orig":1}\n' },
          installedAt: now,
          updatedAt: now,
        }),
      },
      () => {},
    );
    const refusedNoSha = revertOwnedTarget(ownershipDir, `hook-file:${noPrevShaPath}`, {
      platform: "linux",
    });
    expect(refusedNoSha.reverted).toBe(false);
    expect(refusedNoSha.reason).toContain("sha256");

    // 10. writeAtomicFile applies exact mode via fchmodSync regardless of restrictive umask
    if (process.platform !== "win32") {
      const umaskFile = join(root, "umask-test.txt");
      const oldMask = process.umask(0o027);
      try {
        writeAtomicFile(umaskFile, "umask-check\n", 0o644);
      } finally {
        process.umask(oldMask);
      }
      expect(statSync(umaskFile).mode & 0o777).toBe(0o644);
    }
  });
});
