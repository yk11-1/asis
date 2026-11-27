import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { installCommandFor, releaseUrlFor } from "../packages/shared/update-check";
import { stripComments } from "./helpers/real-inbox-scan";

const upstream = /backnotprop\/plannotator|plannotator\.ai\/install\.(?:sh|ps1)/i;
const perimeter = [
  "packages/ui/hooks/useUpdateCheck.ts",
  "packages/ui/components/MenuVersionSection.tsx",
  "packages/inbox/components/MachineUpdate.tsx",
  "packages/inbox/components/Updates.tsx",
  "packages/inbox/components/WhatsNewReleases.tsx",
  "packages/server/inbox-whats-new-images.ts",
  "packages/server/inbox-whats-new-releases.ts",
  "packages/shared/update-check.ts",
  "packages/server/auto-update.ts",
  "packages/server/update-prepare.ts",
  "packages/server/inbox-updates.ts",
  "apps/hook/server/update-command.ts",
  "apps/hook/hooks/mod/plan.ts",
  "apps/opencode-plugin/cli-bridge.ts",
];

test("update and recovery fallbacks never advertise the upstream repository or installers", async () => {
  const requireFromUi = createRequire(new URL("../packages/ui/package.json", import.meta.url));
  const { GlobalRegistrator } = requireFromUi("@happy-dom/global-registrator");
  const needsDom = typeof document === "undefined";
  if (needsDom) GlobalRegistrator.register();
  try {
    const { putBackCommands } = await import("../packages/inbox/components/MachineUpdate");
    const version = "0.28.46";
    const { sh, ps } = putBackCommands(version);
    for (const value of [sh, ps, releaseUrlFor(version), installCommandFor("linux"), installCommandFor("win32")]) {
      expect(value).not.toMatch(/backnotprop\/plannotator|plannotator\.ai\/install/i);
    }
  } finally {
    if (needsDom) await GlobalRegistrator.unregister();
  }
});

test("update and What's New source contains no upstream release or installer references in code", () => {
  const matches: string[] = [];
  for (const path of perimeter) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    stripComments(source).split("\n").forEach((line, index) => {
      if (upstream.test(line)) matches.push(`${path}:${index + 1}`);
    });
  }
  expect(matches).toEqual([]);
});
