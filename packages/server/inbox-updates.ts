/**
 * The Inbox's update control (design: .product/approved/plannotator-updates/,
 * §4.2-4.4 and the owner's answers): one sidebar button whose state the
 * server works out from what is on this machine.
 *
 *   available   a newer stable release is known (the shared release check, or
 *               Check now) and nothing newer is installed yet; not snoozed for
 *               that version. Shown whether or not update checks are on:
 *               PLANNOTATOR_UPDATE_CHECK=0 stops only the automatic checks,
 *               never the person's way to a release this machine knows of.
 *   updating    the install script runs (update.lock is held): the person
 *               pressed Update now, ran `plannotator update`, or auto-update
 *               started it.
 *   ready       the binary on disk is another version than this Inbox runs
 *               (the existing restart-to-update signal).
 *   failed      an install the PERSON started exited non-zero
 *               (update-result.json); a background failure stays out of the
 *               sidebar.
 *
 * The Inbox is long-lived and one per machine, so it also runs the release
 * check (never awaited by a request, never in a dev run, never on its own
 * while PLANNOTATOR_UPDATE_CHECK is off; Check now always asks): at start and on a page load when the
 * answer is over a minute old, and on its health tick when it is over 10
 * minutes old. It re-reads the cache on that tick, so a check another process
 * made reaches it without a second request.
 */

import { spawn } from "node:child_process";
import { homedir } from "node:os";
import type { InboxUpdate } from "@plannotator/core/inbox-types";
import { statSync } from "node:fs";
import { loadConfig, parseAutoUpdateEnv, parseUpdateCheckEnv, resolveAutoUpdate, resolveUpdateCheck } from "@plannotator/shared/config";
import {
  CLAUDE_PLUGIN_UPDATE_COMMANDS,
  compareStableVersions,
  fetchReleaseNotesFor,
  hasReleaseNotesContent,
  installCommandFor,
  installerFlagArgs,
  isNewerStableVersion,
  isNotesFetchDue,
  isSnoozed,
  knownLatestRelease,
  normalizeStableVersion,
  patchUpdateState,
  plainCheckError,
  readInstallFlags,
  readReleaseNotes,
  readUpdateState,
  releaseCheckFailing,
  releaseSummary,
  RELEASE_CHECK_ON_START_MS,
  releaseUrlFor,
  runReleaseCheck,
  UPDATE_SNOOZE_MS,
  type FetchReleaseListResult,
  type FetchReleaseResult,
  type InstallFlagId,
  type ReleaseHighlight,
  type TldrLine,
} from "@plannotator/shared/update-check";
import {
  autoUpdatePaths,
  isManagedBinary,
  isUpdateLockHeld,
  launchInstaller as defaultLaunchInstaller,
  readAutoUpdateResult,
  reapDeadUpdateLock,
  startManualUpdate,
  type InstallerLaunch,
  type ManualUpdateOutcome,
  UPDATE_PREPARE_FAILED,
} from "./auto-update";
import { listSessions as defaultListSessions, type SessionInfo } from "./sessions";
import { syncSection } from "./inbox-perf";
import { lastRunLog, stagingFailureIn, tlsFailureIn, type UpdateTlsFailure } from "./update-log";
import { storedReleaseImageSources } from "./inbox-whats-new-images";
import {
  readReleaseList,
  refreshReleaseList,
  releaseListFailing,
  releaseListNames,
  whatsNewReleases as buildWhatsNewReleases,
  type WhatsNewReleases,
} from "./inbox-whats-new-releases";

/** While an install runs, the binary is probed this often (the design's 2 s). */
export const INBOX_UPDATING_TICK_MS = 2_000;

/** The failure dialog's facts; a failed download also says whether it failed at TLS (update.log). */
export function failureDetails(
  exitCode: number,
  log: string,
  platform: NodeJS.Platform = process.platform,
): NonNullable<InboxUpdateDetails["failure"]> {
  const run = exitCode === UPDATE_PREPARE_FAILED ? lastRunLog(log) : "";
  const prepare = stagingFailureIn(run);
  if (prepare) return { exit_code: exitCode, log, prepare };
  const tls = tlsFailureIn(run);
  return { exit_code: exitCode, log, ...(tls && { tls }), ...(tls === "untrusted" && platform === "darwin" && { release_first: true as const }) };
}

export type { InboxUpdate };
export type InboxUpdateState = InboxUpdate["state"];

/** What the update dialog, the failure dialog and Settings → About read (GET /api/inbox/update). */
export interface InboxUpdateDetails {
  update: InboxUpdate | null;
  current: string;
  /**
   * This Inbox started on a newer version than the one before it: the "What's
   * new in X" link. Null while its notes are neither saved nor fetchable.
   */
  updated: string | null;
  latest: { version: string; fetched_at: string; published_at: string | null } | null;
  check: {
    on: boolean;
    env: boolean | null;
    last_attempt_at: string | null;
    error: string | null;
    /**
     * Checking has failed for hours (RELEASE_CHECK_FAILING_AFTER_MS) with no
     * success: since when and why. Settings → About says so with `command`.
     * Additive; null otherwise.
     */
    failing: { since: string; error: string } | null;
    /** When the latest attempt failed (null: it did not, or none was made). Additive. */
    last_failed_at: string | null;
  };
  auto_update: { on: boolean; env: boolean | null; supported: boolean };
  /** The first paragraph of the release notes. */
  summary: string;
  /** The remembered install flags as the installer spells them (`--skip-gemini`). */
  flags: string[];
  /** The install command a person runs by hand, with those flags. */
  command: string;
  /** The Claude Code plugin is the person's to update (`--skip-claude-plugin` was remembered). */
  plugin_command: string | null;
  /** Open Plannotator sessions, which keep their old binary. */
  sessions: { mode: SessionInfo["mode"]; project: string; label: string; started_at: string }[];
  /**
   * `tls` (additive, exit 75 only): the download failed at TLS, as
   * update-prepare reported in update.log. `untrusted`: point
   * NODE_EXTRA_CA_CERTS at the network's root. `revoked`: a blocked key, so
   * never the install command over this network. `release_first` (additive,
   * `untrusted` on macOS only): the release page comes before the install
   * command, since macOS curl still trusts emSign G3. `prepare` (additive,
   * exit 75 only): the update was downloaded but the temp folder could not
   * hold it; the plain reason ("the temp folder /tmp is full (ENOSPC)").
   */
  failure: { exit_code: number; log: string; tls?: UpdateTlsFailure; release_first?: true; prepare?: string } | null;
  log: string;
  snoozed_until: string | null;
}

export interface WhatsNew {
  version: string;
  current: string;
  published_at: string | null;
  release_url: string;
  notes: string;
  /**
   * The `### TL;DR` at the top of the release's notes (taken out of `notes`),
   * empty when it has none. Additive.
   */
  tldr: TldrLine[];
  /**
   * The version `skipped` counts from: the one this Inbox runs, or, for a
   * release it already runs, the one it ran before the update. Null for a
   * development build. Added after `current`, which stays the running version.
   */
  since: string | null;
  /** One-line highlights of the releases between `since` and this one, newest first. */
  skipped: ReleaseHighlight[];
  /**
   * The image sources (as the notes write them) saved on this computer, which
   * the page loads from /api/inbox/whats-new/image. Any other image in the
   * notes is drawn as its alt text, never fetched. Additive.
   */
  images: string[];
}

export interface InboxUpdatesOptions {
  dataDir: string;
  /** The running binary's version; `dev` or anything not X.Y.Z turns the whole control off. */
  version: string;
  /** The binary to probe for "ready"; null: no probe. */
  binaryPath: string | null;
  healthTickMs: number;
  /** Called on start and on every tick (the daily ping rides this timer: packages/server/inbox.ts). */
  onTick?: () => void;
  now?: () => number;
  /** The release check's primary source (the "latest release" redirect). Default: GitHub's. */
  fetchReleasePage?: () => Promise<FetchReleaseResult>;
  /** The release check's fallback, the API. */
  fetchRelease?: () => Promise<FetchReleaseResult>;
  /** One release by its tag, for notes a version needs and the release check never saved. */
  fetchReleaseTag?: (version: string) => Promise<FetchReleaseResult>;
  /** The newest releases (What's new's panel, once a day). Default: GitHub's releases API (fetchReleaseList). */
  fetchReleaseList?: () => Promise<FetchReleaseListResult>;
  /** How long the What's new route waits for those notes (WHATS_NEW_WAIT_MS). */
  whatsNewWaitMs?: number;
  /** The fetch the release notes' images go through (inbox-whats-new-images.ts). Default: global fetch. */
  fetchImage?: typeof fetch;
  launchInstaller?: (launch: InstallerLaunch) => void;
  /**
   * Folders the installer gets after this process's PATH (the last login
   * shell's, from the launcher), so an Inbox started without the person's
   * shell setup still finds `claude` and nvm's `node` on Update now.
   */
  installerPath?: () => readonly string[];
  isManaged?: () => boolean;
  listSessions?: () => SessionInfo[];
  probeVersion?: (binaryPath: string) => Promise<string | null>;
  /** The button's model changed. */
  onChange: () => void;
  /** A linked machine's Update is in and its install script has finished: restart onto the binary on disk. */
  onRestartWanted?: () => void;
  /** Tests: this user's home, which a path sent to a linked machine never names. */
  home?: string;
}

/**
 * What a linked machine's window reads about this machine's update (the door's `GET update`). Only what its small
 * dialog says: no log lines, no project names, no username.
 */
export interface MachineUpdateAnswer {
  current: string;
  update: InboxUpdate | null;
  platform: NodeJS.Platform;
  /** Where update.log is, as `~/…` (machinePath). */
  log: string;
  /** The install flags it remembers, as neutral ids: the other machine's own table spells its install command. */
  flags: readonly InstallFlagId[];
  /** Open reviews, counted: which projects they are in stays here. */
  open_reviews: number;
  /** `unchanged`: the install ended without an error and this machine still runs the same version. */
  failure: { exit_code: number; tls?: UpdateTlsFailure; release_first?: true; prepare?: string; unchanged?: true } | null;
}

/** What Update answers a linked machine. `joined`: an install was already running. `restarting`: the new binary was already on disk. */
export type MachineUpdateOutcome = ManualUpdateOutcome["outcome"] | "restarting" | "joined";

/**
 * A path of this machine, for another machine's window: its username stays here. Under the home folder it is
 * `~/…`; under the data folder it is named that way; anywhere else only the file's name goes.
 */
export function machinePath(path: string, home: string, dataDir?: string): string {
  const under = (root: string): string | null => {
    if (!root || !path.startsWith(root)) return null;
    const rest = path.slice(root.length);
    return /^[/\\]/.test(rest) ? rest : null;
  };
  const inHome = under(home);
  if (inHome) return `~${inHome}`;
  const inData = dataDir ? under(dataDir) : null;
  if (inData) return `$PLANNOTATOR_DATA_DIR${inData}`;
  return path.split(/[/\\]/).pop() ?? "";
}

/** How long GET /api/inbox/whats-new waits for a release's notes before answering "still fetching". */
export const WHATS_NEW_WAIT_MS = 3_000;

/**
 * Why a release's notes are not here: update checks are off (nothing is
 * asked), GitHub could not be reached (the last request for them, or for the
 * release list that would name them, failed), or no source has them.
 */
export type WhatsNewMissing = "checks_off" | "unreachable" | "not_found";

/** What the What's new route answers: the notes, still fetching, or nothing for that version. */
export type WhatsNewAnswer = { kind: "notes"; notes: WhatsNew } | { kind: "loading" } | { kind: "missing"; reason: WhatsNewMissing };

/** The installed binary's version (`plannotator X` on stdout), or null. */
export async function probeBinaryVersion(binaryPath: string): Promise<string | null> {
  return new Promise((resolve) => {
    let out = "";
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(binaryPath, ["--version"], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    } catch {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(null);
    }, 5000);
    child.stdout?.on("data", (chunk) => (out += chunk));
    child.on("error", () => finish(null));
    child.on("close", (code) => {
      const match = /^(?:asis|plannotator)\s+(\S+)/.exec(out.trim());
      finish(code === 0 && match ? match[1]! : null);
    });
  });
}

/**
 * The button's state from the facts on this machine. Pure, for the tests.
 * `onDisk` is the probed version of the installed binary (null: unknown or
 * the same file).
 */
export function deriveInboxUpdate(input: {
  current: string;
  onDisk: string | null;
  managed: boolean;
  lockHeld: boolean;
  state: ReturnType<typeof readUpdateState>;
  result: { version: string; exitCode: number } | null;
  now: number;
}): InboxUpdate | null {
  const current = normalizeStableVersion(input.current);
  if (!current) return null;
  const latest = knownLatestRelease(input.state);
  const base = (version: string, state: InboxUpdateState): InboxUpdate => ({
    available: true,
    state,
    version,
    current,
    action: input.managed ? "script" : "copy",
    releaseUrl: releaseUrlFor(version),
    ...(latest?.version === version && latest.publishedAt ? { publishedAt: latest.publishedAt } : {}),
  });
  // Ready: today's signal, a different binary on disk than this process runs.
  if (input.onDisk && input.onDisk !== input.current) {
    return base(normalizeStableVersion(input.onDisk) ?? input.onDisk, "ready");
  }
  const pending = input.state.pending;
  const pendingVersion = normalizeStableVersion(pending?.version);
  if (input.lockHeld) return base(pendingVersion ?? latest?.version ?? current, "updating");
  if (
    pending?.by === "person" &&
    pendingVersion &&
    isNewerStableVersion(pendingVersion, current) &&
    input.result &&
    normalizeStableVersion(input.result.version) === pendingVersion &&
    input.result.exitCode !== 0
  ) {
    return base(pendingVersion, "failed");
  }
  // Not gated on update checks: with them off the Inbox stops asking on its
  // own, but a release it knows of (Check now, or a check before they were
  // turned off) stays one click away. "X is available" with nothing to press
  // left a person no way to update from the Inbox.
  if (!latest || !isNewerStableVersion(latest.version, current)) return null;
  if (isSnoozed(input.state, latest.version, input.now)) return null;
  return base(latest.version, "available");
}

export function createInboxUpdates(options: InboxUpdatesOptions) {
  const release = normalizeStableVersion(options.version) !== null;
  const listSessions = options.listSessions ?? defaultListSessions;
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  if (release) {
    try {
      const state = readUpdateState(options.dataDir);
      if (state.inboxVersion !== options.version) {
        patchUpdateState((s) => ({ ...s, inboxVersion: options.version }), options.dataDir);
      }
    } catch {}
  }

  const details = (): InboxUpdateDetails => {
    const paths = autoUpdatePaths(options.dataDir);
    let sessions: SessionInfo[] = [];
    try {
      // An in-process server (OpenCode) keeps no binary open: not "running on" this version.
      sessions = listSessions().filter((s) => !s.host);
    } catch {}
    return {
      update: null,
      current: options.version,
      updated: null,
      latest: null,
      check: {
        on: false,
        env: false,
        last_attempt_at: null,
        error: null,
        failing: null,
        last_failed_at: null,
      },
      auto_update: { on: false, env: false, supported: false },
      summary: "",
      flags: [],
      command: "",
      plugin_command: null,
      sessions: sessions.map((s) => ({ mode: s.mode, project: s.project, label: s.label, started_at: s.startedAt })),
      failure: null,
      log: paths.log,
      snoozed_until: null,
    };
  };

  return {
    /** The button's model (null in local asis builds). */
    current: (): InboxUpdate | null => null,
    /** The "What's new in X" link (null in local asis builds). */
    updated: (): string | null => null,
    /** Checking has failed for hours (null in local asis builds). */
    checkFailing: (): { since: string; error: string } | null => null,
    /** No-op in local asis builds. */
    refresh: () => {},
    details,
    start() {
      if (!release && !options.binaryPath) return;
      try {
        options.onTick?.();
      } catch {}
      tickTimer = setInterval(() => {
        syncSection("timer:update", () => {
          if (stopped) return;
          try {
            options.onTick?.();
          } catch {}
        });
      }, options.healthTickMs);
    },
    /** No-op in local asis builds. */
    nudge() {},
    stop() {
      stopped = true;
      if (tickTimer) clearInterval(tickTimer);
    },
    /** Disabled in local asis builds. */
    async updateNow(): Promise<ManualUpdateOutcome> {
      return { outcome: "unmanaged" };
    },
    /** Disabled in local asis builds. */
    knownLatest: (): string | null => null,
    /** Disabled in local asis builds. */
    selfUpdates: (): boolean => false,
    /** Disabled in local asis builds. */
    noChange: (): string | null => null,
    /** Disabled in local asis builds: reports update as null with no failure. */
    machineRead(): MachineUpdateAnswer {
      const d = details();
      const home = options.home ?? homedir();
      return {
        current: d.current,
        update: null,
        platform: process.platform,
        log: machinePath(d.log, home, options.dataDir),
        flags: [],
        open_reviews: d.sessions.length,
        failure: null,
      };
    },
    /** Disabled in local asis builds. */
    async machineStart(): Promise<{ outcome: MachineUpdateOutcome }> {
      return { outcome: "unmanaged" };
    },
    /** Disabled in local asis builds. */
    snooze(): boolean {
      return false;
    },
    /** Disabled in local asis builds. */
    async checkNow(): Promise<{ ok: boolean; error?: string }> {
      return { ok: false, error: "Updates are disabled in this local asis build." };
    },
    /**
     * Reads locally cached release notes only; never triggers upstream fetches.
     */
    async whatsNew(
      version: string,
      _waitMs: number = options.whatsNewWaitMs ?? WHATS_NEW_WAIT_MS,
      _opts: { retry?: boolean } = {},
    ): Promise<WhatsNewAnswer> {
      const v = normalizeStableVersion(version);
      if (!v) return { kind: "missing", reason: "not_found" };
      const notes = readReleaseNotes(v, options.dataDir);
      if (!notes || !hasReleaseNotesContent(notes)) {
        return { kind: "missing", reason: "checks_off" };
      }
      return {
        kind: "notes",
        notes: {
          version: v,
          current: options.version,
          since: null,
          published_at: notes.publishedAt ?? null,
          release_url: releaseUrlFor(v),
          notes: notes.notes,
          tldr: notes.tldr ?? [],
          skipped: [],
          images: storedReleaseImageSources(v, notes.notes, options.dataDir),
        },
      };
    },
    /**
     * Reads locally cached releases only; never triggers upstream fetches.
     */
    async whatsNewReleases(_waitMs: number = options.whatsNewWaitMs ?? WHATS_NEW_WAIT_MS): Promise<WhatsNewReleases> {
      return buildWhatsNewReleases(options.dataDir, {
        current: options.version,
        refreshing: false,
        known: [],
      });
    },
  };
}

export type InboxUpdates = ReturnType<typeof createInboxUpdates>;
