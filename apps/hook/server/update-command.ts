/**
 * `asis update [--check]`: disabled in local `asis` builds.
 *
 * Returns immediately with zero network requests and exit code 0 (or 2 on unknown options).
 */

import { type FetchReleaseResult } from "@plannotator/shared/update-check";
import { type InstallerLaunch } from "@plannotator/server/auto-update";
import { UPDATE_COMMAND_USAGE } from "./cli";

export interface UpdateCommandDeps {
  currentVersion: string | undefined;
  dataDir?: string;
  execPath?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  out?: (text: string) => void;
  err?: (text: string) => void;
  fetchReleasePage?: () => Promise<FetchReleaseResult>;
  fetchRelease?: () => Promise<FetchReleaseResult>;
  runInstaller?: (launch: InstallerLaunch, write: (chunk: string) => void) => Promise<number>;
}

export async function runUpdateCommand(args: string[], deps: UpdateCommandDeps): Promise<number> {
  const out = deps.out ?? ((t: string) => process.stdout.write(t));
  const err = deps.err ?? ((t: string) => process.stderr.write(t));

  for (const arg of args) {
    if (arg !== "--check") {
      err(`Unknown option: ${arg}\n\n${UPDATE_COMMAND_USAGE}\n`);
      return 2;
    }
  }

  out("Updates are disabled in this local asis build.\n");
  return 0;
}
