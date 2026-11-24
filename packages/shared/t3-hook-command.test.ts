import { describe, expect, test } from "bun:test";
import { parseT3HookCommand, quoteHookWord, t3HookCommand } from "./t3-hook-command";

describe("parseT3HookCommand", () => {
  test("accepts both asis and plannotator bare commands case-insensitively", () => {
    expect(parseT3HookCommand("asis t3-hook")).toEqual({ executable: "asis" });
    expect(parseT3HookCommand("ASIS.EXE t3-hook")).toEqual({ executable: "ASIS.EXE" });
    expect(parseT3HookCommand("plannotator t3-hook")).toEqual({ executable: "plannotator" });
    expect(parseT3HookCommand("PLANNOTATOR.EXE t3-hook")).toEqual({ executable: "PLANNOTATOR.EXE" });
  });

  test("accepts absolute paths for asis and plannotator binaries (including .exe)", () => {
    for (const executable of [
      "/usr/local/bin/asis",
      "/usr/local/bin/plannotator",
      "/opt/bin/asis.exe",
      "/opt/bin/plannotator.exe",
    ]) {
      expect(parseT3HookCommand(`${quoteHookWord(executable)} t3-hook`)).toEqual({ executable });
    }
  });

  test("accepts gated and ungated forms with ASIS_DATA_DIR or PLANNOTATOR_DATA_DIR", () => {
    const asisExec = "/tmp/my's dir/asis";
    const dataDir = "/tmp/data's home/asis-dev";

    expect(parseT3HookCommand(t3HookCommand(asisExec, dataDir))).toEqual({ executable: asisExec });
    expect(
      parseT3HookCommand(
        `case "$CLAUDE_CODE_ENTRYPOINT" in sdk*) ASIS_DATA_DIR=${quoteHookWord(dataDir)} ${quoteHookWord(asisExec)} t3-hook;; esac`,
      ),
    ).toEqual({ executable: asisExec });
    expect(
      parseT3HookCommand(`ASIS_DATA_DIR=${quoteHookWord(dataDir)} 'asis' t3-hook`),
    ).toEqual({ executable: "asis" });
    expect(
      parseT3HookCommand(`PLANNOTATOR_DATA_DIR=${quoteHookWord(dataDir)} '/bin/plannotator' t3-hook`),
    ).toEqual({ executable: "/bin/plannotator" });
  });

  test("rejects unrelated binaries, relative paths, extra args, and shell chaining", () => {
    for (const bad of [
      "other t3-hook",
      "./asis t3-hook",
      "./plannotator t3-hook",
      "/usr/local/bin/other t3-hook",
      "asis",
      "asis review",
      "asis t3-hook --extra",
      `${t3HookCommand("/bin/asis", "/tmp/d")} && echo nope`,
      'case "$CLAUDE_CODE_ENTRYPOINT" in sdk*) /other/bin t3-hook;; esac',
    ]) {
      expect(parseT3HookCommand(bad)).toBeUndefined();
    }
  });
});
