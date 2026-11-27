import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cookieHostState,
  getAsisEnv,
  parseAgentToolEnv,
  parseAutoUpdateEnv,
  parseExperimentalEnv,
  parseInboxTailscaleEnv,
  parseInboxToolEnv,
  parsePackageLookupEnv,
  parsePlanReviewEnv,
  parseUpdateCheckEnv,
  resolveAIEnabled,
  resolveAgentTool,
  resolveAnnotateHistory,
  resolveAutoReload,
  resolveAutoUpdate,
  resolveBitbucketApiUrl,
  resolveBitbucketCredentials,
  resolveBitbucketTokenCommand,
  resolveClaudeCodeMod,
  resolveClaudeSandbox,
  resolveCursorSandbox,
  resolveExperimental,
  resolveFeedbackHistory,
  resolveForgejoToken,
  resolveGitRemoteCheck,
  resolveGuideHistory,
  resolveGuideShareUrl,
  resolveInboxPhones,
  resolveInboxTailscale,
  resolvePackageLookup,
  resolvePlanReview,
  resolvePublicUrl,
  resolveReviewProgress,
  resolveSessionTailscale,
  resolveShareConfig,
  resolveSharingEnabled,
  resolveTodoProviderEnabled,
  resolveUpdateCheck,
  resolveUrlHost,
  resolveUseGlimpse,
  resolveUseJina,
  saveCookieHost,
} from "./config";
import { resolveAdvertisedSessionUrl } from "./advertised-url";
import { explicitFileBrowserMaxFiles } from "./file-browser-files";
import { parseCfAccessEnv } from "./inbox/cf-access";
import { resolveInboxDebug } from "./inbox/debug-log";
import { getFileBrowserMaxFiles } from "./resolve-file";
import { resolveSpacesUrl } from "./spaces/url";
import { isThisMachineReader } from "./this-machine-reader";
import { isAgentTerminalRemoteEnabled, shouldSkipAgentTerminalRuntimeInstall } from "../server/agent-terminal-runtime";
import { getServerPort, isRemoteSession } from "../server/remote";
import { createRequestHostGuard } from "../server/request-host-guard";
import { isSameOriginRequest } from "../server/request-origin-guard";

const TRACKED_ENV_KEYS = [
  "ASIS_DATA_DIR",
  "PLANNOTATOR_DATA_DIR",
  "ASIS_PORT",
  "PLANNOTATOR_PORT",
  "ASIS_REMOTE",
  "PLANNOTATOR_REMOTE",
  "ASIS_GLIMPSE",
  "PLANNOTATOR_GLIMPSE",
  "ASIS_JINA",
  "PLANNOTATOR_JINA",
  "ASIS_ANNOTATE_HISTORY",
  "PLANNOTATOR_ANNOTATE_HISTORY",
  "ASIS_FEEDBACK_HISTORY",
  "PLANNOTATOR_FEEDBACK_HISTORY",
  "ASIS_GUIDE_HISTORY",
  "PLANNOTATOR_GUIDE_HISTORY",
  "ASIS_PUBLIC_URL",
  "PLANNOTATOR_PUBLIC_URL",
  "ASIS_URL_HOST",
  "PLANNOTATOR_URL_HOST",
  "ASIS_CURSOR_SANDBOX",
  "PLANNOTATOR_CURSOR_SANDBOX",
  "ASIS_CLAUDE_SANDBOX",
  "PLANNOTATOR_CLAUDE_SANDBOX",
  "ASIS_TODO_PROVIDER",
  "PLANNOTATOR_TODO_PROVIDER",
  "ASIS_ALLOWED_HOSTS",
  "PLANNOTATOR_ALLOWED_HOSTS",
  "ASIS_FILE_BROWSER_MAX_FILES",
  "PLANNOTATOR_FILE_BROWSER_MAX_FILES",
] as const;

const savedEnv = Object.fromEntries(TRACKED_ENV_KEYS.map((key) => [key, process.env[key]]));
const tempDirs: string[] = [];

afterEach(() => {
  for (const key of TRACKED_ENV_KEYS) {
    const val = savedEnv[key];
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeSandboxDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "asis-env-test-"));
  tempDirs.push(dir);
  return dir;
}

describe("getAsisEnv", () => {
  test("prefers ASIS_* over PLANNOTATOR_* and falls back when unset", () => {
    expect(getAsisEnv("PORT", { ASIS_PORT: "9001", PLANNOTATOR_PORT: "8000" })).toBe("9001");
    expect(getAsisEnv("PORT", { PLANNOTATOR_PORT: "8000" })).toBe("8000");
    expect(getAsisEnv("PORT", {})).toBeUndefined();
    // Explicit empty ASIS_* shadows PLANNOTATOR_* (important for URL_HOST suppression).
    expect(getAsisEnv("URL_HOST", { ASIS_URL_HOST: "", PLANNOTATOR_URL_HOST: "plannotator.localhost" })).toBe("");
  });
});

describe("config.ts ASIS_* > PLANNOTATOR_* precedence (pure env params)", () => {
  test("user switches: SHARE, AI, GIT_REMOTE_CHECK, UPDATE_CHECK, AUTO_UPDATE, REVIEW_PROGRESS", () => {
    expect(resolveSharingEnabled({ share: "disabled" }, { ASIS_SHARE: "enabled", PLANNOTATOR_SHARE: "disabled" })).toBe(true);
    expect(resolveSharingEnabled({}, { ASIS_SHARE: "disabled", PLANNOTATOR_SHARE: "enabled" })).toBe(false);
    expect(resolveSharingEnabled({}, { PLANNOTATOR_SHARE: "disabled" })).toBe(false);

    expect(resolveAIEnabled({ ASIS_AI: "enabled", PLANNOTATOR_AI: "disabled" })).toBe(true);
    expect(resolveAIEnabled({ ASIS_AI: "disabled", PLANNOTATOR_AI: "enabled" })).toBe(false);
    expect(resolveAIEnabled({ PLANNOTATOR_AI: "disabled" })).toBe(false);

    expect(resolveGitRemoteCheck(false, { gitRemoteCheck: false }, { ASIS_GIT_REMOTE_CHECK: "1", PLANNOTATOR_GIT_REMOTE_CHECK: "0" })).toBe(true);
    expect(resolveGitRemoteCheck(false, { gitRemoteCheck: true }, { ASIS_GIT_REMOTE_CHECK: "0", PLANNOTATOR_GIT_REMOTE_CHECK: "1" })).toBe(false);
    expect(resolveGitRemoteCheck(false, { gitRemoteCheck: true }, { PLANNOTATOR_GIT_REMOTE_CHECK: "0" })).toBe(false);
    expect(resolveGitRemoteCheck(true, { gitRemoteCheck: true }, { ASIS_GIT_REMOTE_CHECK: "1" })).toBe(false);

    expect(parseUpdateCheckEnv({ ASIS_UPDATE_CHECK: "0", PLANNOTATOR_UPDATE_CHECK: "1" })).toBe(false);
    expect(resolveUpdateCheck({ updateCheck: true }, { ASIS_UPDATE_CHECK: "0", PLANNOTATOR_UPDATE_CHECK: "1" })).toBe(false);
    expect(resolveUpdateCheck({ updateCheck: false }, { PLANNOTATOR_UPDATE_CHECK: "1" })).toBe(true);

    expect(parseAutoUpdateEnv({ ASIS_AUTO_UPDATE: "1", PLANNOTATOR_AUTO_UPDATE: "0" })).toBe(true);
    expect(resolveAutoUpdate({ autoUpdate: true }, { ASIS_AUTO_UPDATE: "0", PLANNOTATOR_AUTO_UPDATE: "1" })).toBe(false);
    expect(resolveAutoUpdate({ autoUpdate: false }, { PLANNOTATOR_AUTO_UPDATE: "1" })).toBe(true);

    expect(resolveReviewProgress({ reviewProgress: true }, { ASIS_REVIEW_PROGRESS: "0", PLANNOTATOR_REVIEW_PROGRESS: "1" })).toBe(false);
    expect(resolveReviewProgress({ reviewProgress: false }, { PLANNOTATOR_REVIEW_PROGRESS: "1" })).toBe(true);
  });

  test("agent/inbox/tailscale/experimental/package switches", () => {
    expect(resolveClaudeCodeMod({ claudeCodeMod: true }, { ASIS_CLAUDE_MOD: "0", PLANNOTATOR_CLAUDE_MOD: "1" })).toBe(false);
    expect(resolveClaudeCodeMod({ claudeCodeMod: false }, { PLANNOTATOR_CLAUDE_MOD: "1" })).toBe(true);

    expect(parseAgentToolEnv({ ASIS_AGENT_TOOL: "1", PLANNOTATOR_AGENT_TOOL: "0" })).toBe(true);
    expect(resolveAgentTool({ agentTool: true }, { ASIS_AGENT_TOOL: "0", PLANNOTATOR_AGENT_TOOL: "1" }, "claude-code")).toBe(false);

    expect(resolveAutoReload({ autoReload: true }, { ASIS_AUTO_RELOAD: "0", PLANNOTATOR_AUTO_RELOAD: "1" })).toBe(false);
    expect(resolveAutoReload({ autoReload: false }, { PLANNOTATOR_AUTO_RELOAD: "1" })).toBe(true);

    expect(parsePlanReviewEnv({ ASIS_PLAN_REVIEW: "0", PLANNOTATOR_PLAN_REVIEW: "1" })).toBe(false);
    expect(resolvePlanReview({ planReview: true }, { ASIS_PLAN_REVIEW: "0", PLANNOTATOR_PLAN_REVIEW: "1" })).toBe(false);

    expect(parseInboxToolEnv({ ASIS_INBOX_TOOL: "1", PLANNOTATOR_INBOX_TOOL: "0" })).toBe(true);
    expect(resolveInboxPhones({ inboxPhones: false }, { ASIS_INBOX_PHONES: "1", PLANNOTATOR_INBOX_PHONES: "0" })).toBe(true);

    expect(parseExperimentalEnv("decision-mode", { ASIS_EXPERIMENTAL: "decision-mode", PLANNOTATOR_EXPERIMENTAL: "-decision-mode" })).toBe(true);
    expect(resolveExperimental({ experimental: { decisionMode: true } }, "decision-mode", { ASIS_EXPERIMENTAL: "-decision-mode", PLANNOTATOR_EXPERIMENTAL: "decision-mode" })).toBe(false);

    expect(parseInboxTailscaleEnv({ ASIS_INBOX_TAILSCALE: "1", PLANNOTATOR_INBOX_TAILSCALE: "0" })).toBe(true);
    expect(resolveInboxTailscale({}, { ASIS_INBOX_TAILSCALE: "0", PLANNOTATOR_INBOX_TAILSCALE: "1" })).toEqual({ on: false, source: "env" });

    expect(resolveSessionTailscale({ tailscale: false }, { ASIS_TAILSCALE: "1", PLANNOTATOR_TAILSCALE: "0" })).toEqual({ on: true, source: "env" });
    expect(resolveSessionTailscale({ tailscale: true }, { PLANNOTATOR_TAILSCALE: "0" })).toEqual({ on: false, source: "env" });

    expect(parsePackageLookupEnv({ ASIS_PACKAGE_LOOKUP: "0", PLANNOTATOR_PACKAGE_LOOKUP: "1" })).toBe(false);
    expect(resolvePackageLookup({ packageChanges: { lookup: true } }, { ASIS_PACKAGE_LOOKUP: "0" })).toBe(false);
  });

  test("urls, cookie host, bitbucket and forgejo", () => {
    expect(resolveGuideShareUrl({ guideShareUrl: "https://cfg.example" }, { ASIS_GUIDE_SHARE_URL: "https://asis.example", PLANNOTATOR_GUIDE_SHARE_URL: "https://plan.example" })).toBe("https://asis.example");
    expect(resolveGuideShareUrl({}, { PLANNOTATOR_GUIDE_SHARE_URL: "https://plan.example" })).toBe("https://plan.example");

    expect(cookieHostState({}, { ASIS_URL_HOST: "plannotator.localhost", PLANNOTATOR_URL_HOST: "other.localhost" })).toEqual({ on: true, env: "plannotator.localhost" });
    expect(saveCookieHost(true, { ASIS_URL_HOST: "" }).outcome).toBe("env");

    expect(resolveBitbucketCredentials({}, {
      ASIS_BITBUCKET_TOKEN: "asis-tok",
      ASIS_BITBUCKET_EMAIL: "asis@example.com",
      PLANNOTATOR_BITBUCKET_TOKEN: "plan-tok",
      PLANNOTATOR_BITBUCKET_EMAIL: "plan@example.com",
    })).toEqual({ token: "asis-tok", email: "asis@example.com" });
    expect(resolveBitbucketTokenCommand({ bitbucketTokenCommand: ["echo", "x"] }, { ASIS_BITBUCKET_TOKEN: "tok" })).toBeNull();
    expect(resolveBitbucketApiUrl({ ASIS_BITBUCKET_API_URL: "http://127.0.0.1:9999/2.0", PLANNOTATOR_BITBUCKET_API_URL: "http://127.0.0.1:8888/2.0" })).toBe("http://127.0.0.1:9999/2.0");

    expect(resolveForgejoToken({}, "https://forgejo.example.com", {
      ASIS_FORGEJO_TOKEN: "asis-fg",
      ASIS_FORGEJO_URL: "https://forgejo.example.com",
      PLANNOTATOR_FORGEJO_TOKEN: "plan-fg",
      PLANNOTATOR_FORGEJO_URL: "https://other.example.com",
    })).toBe("asis-fg");
  });
});

describe("process.env-based helpers ASIS_* > PLANNOTATOR_* precedence", () => {
  test("config.ts process.env readers (GLIMPSE, JINA, histories, URL_HOST, PUBLIC_URL, sandboxes, TODO_PROVIDER)", () => {
    process.env.ASIS_GLIMPSE = "0";
    process.env.PLANNOTATOR_GLIMPSE = "1";
    expect(resolveUseGlimpse({ glimpse: true })).toBe(false);

    process.env.ASIS_JINA = "0";
    process.env.PLANNOTATOR_JINA = "1";
    expect(resolveUseJina(false, { jina: true })).toBe(false);

    process.env.ASIS_ANNOTATE_HISTORY = "0";
    process.env.PLANNOTATOR_ANNOTATE_HISTORY = "1";
    expect(resolveAnnotateHistory({ annotateHistory: true })).toBe(false);

    process.env.ASIS_FEEDBACK_HISTORY = "0";
    process.env.PLANNOTATOR_FEEDBACK_HISTORY = "1";
    expect(resolveFeedbackHistory({ feedbackHistory: true })).toBe(false);

    process.env.ASIS_GUIDE_HISTORY = "0";
    process.env.PLANNOTATOR_GUIDE_HISTORY = "1";
    expect(resolveGuideHistory({ guideHistory: true })).toBe(false);

    process.env.ASIS_PUBLIC_URL = "https://asis.example.com";
    process.env.PLANNOTATOR_PUBLIC_URL = "https://plan.example.com";
    expect(resolvePublicUrl({})).toBe("https://asis.example.com");

    process.env.ASIS_URL_HOST = "asis.tailnet.ts.net";
    process.env.PLANNOTATOR_URL_HOST = "plan.tailnet.ts.net";
    expect(resolveUrlHost({})).toBe("asis.tailnet.ts.net");

    process.env.ASIS_CURSOR_SANDBOX = "0";
    process.env.PLANNOTATOR_CURSOR_SANDBOX = "1";
    expect(resolveCursorSandbox({ cursorSandbox: true })).toBe(false);

    process.env.ASIS_CLAUDE_SANDBOX = "0";
    process.env.PLANNOTATOR_CLAUDE_SANDBOX = "1";
    expect(resolveClaudeSandbox({ claudeSandbox: true })).toBe(false);

    process.env.ASIS_TODO_PROVIDER = "off";
    process.env.PLANNOTATOR_TODO_PROVIDER = "auto";
    expect(resolveTodoProviderEnabled({ todoProvider: "auto" })).toBe(false);
  });

  test("PORT, REMOTE, ALLOWED_HOSTS, FILE_BROWSER_MAX_FILES, SPACES_URL, INBOX_*, AGENT_TERMINAL_*", () => {
    process.env.ASIS_DATA_DIR = makeSandboxDataDir();
    delete process.env.PLANNOTATOR_DATA_DIR;

    process.env.ASIS_REMOTE = "1";
    process.env.PLANNOTATOR_REMOTE = "0";
    expect(isRemoteSession()).toBe(true);

    process.env.ASIS_PORT = "19450";
    process.env.PLANNOTATOR_PORT = "19432";
    expect(getServerPort()).toBe(19450);

    process.env.ASIS_PORT = "19450-19455";
    process.env.ASIS_PUBLIC_URL = "https://asis.example.com";
    process.env.ASIS_URL_HOST = "asis.tailnet.ts.net";
    expect(resolveAdvertisedSessionUrl(19450, true)).toBe("https://asis.example.com");
    expect(resolveAdvertisedSessionUrl(19451, true)).toBe("http://asis.tailnet.ts.net:19451");

    process.env.ASIS_REMOTE = "0";
    process.env.ASIS_ALLOWED_HOSTS = "asis.example.com";
    delete process.env.PLANNOTATOR_ALLOWED_HOSTS;
    expect(isThisMachineReader(false, new Headers({ host: "localhost:1234" }))).toBe(false);
    expect(createRequestHostGuard().check(new Request("http://asis.example.com:1234/api/plan"))).toBeNull();
    expect(isSameOriginRequest(new Request("http://127.0.0.1:1234/api/plan", { method: "POST", headers: { host: "127.0.0.1:1234", origin: "http://asis.example.com" } }))).toBe(true);

    process.env.ASIS_FILE_BROWSER_MAX_FILES = "42";
    process.env.PLANNOTATOR_FILE_BROWSER_MAX_FILES = "99";
    expect(getFileBrowserMaxFiles()).toBe(42);
    expect(explicitFileBrowserMaxFiles()).toBe(42);

    expect(resolveSpacesUrl({}, { ASIS_SPACES_URL: "http://127.0.0.1:4100", PLANNOTATOR_SPACES_URL: "http://127.0.0.1:9" })).toBe("http://127.0.0.1:4100");
    expect(parseCfAccessEnv({ ASIS_INBOX_CF_ACCESS: "1", PLANNOTATOR_INBOX_CF_ACCESS: "0" })).toBe(true);
    expect(resolveInboxDebug({}, { ASIS_INBOX_DEBUG: "1", PLANNOTATOR_INBOX_DEBUG: "0" })).toBe(true);
    expect(isAgentTerminalRemoteEnabled({ ASIS_AGENT_TERMINAL_REMOTE: "1", PLANNOTATOR_AGENT_TERMINAL_REMOTE: "0" })).toBe(true);
    expect(shouldSkipAgentTerminalRuntimeInstall({ ASIS_SKIP_AGENT_TERMINAL_INSTALL: "1", PLANNOTATOR_SKIP_AGENT_TERMINAL_INSTALL: "0" })).toBe(true);
  });
});


describe("resolveShareConfig", () => {
  const disabled = { sharingEnabled: false, shareBaseUrl: undefined, pasteApiUrl: undefined };
  const shareBaseUrl = "https://share.internal.test";
  const pasteApiUrl = "https://paste.internal.test";

  test("requires a share portal while preserving the default sharing preference", () => {
    expect(resolveSharingEnabled({}, {})).toBe(true);
    expect(resolveShareConfig({}, {})).toEqual(disabled);
    expect(resolveShareConfig({}, { ASIS_PASTE_URL: pasteApiUrl })).toEqual(disabled);
  });

  test("allows a custom portal with or without a custom paste service", () => {
    expect(resolveShareConfig({}, { ASIS_SHARE_URL: shareBaseUrl })).toEqual({
      sharingEnabled: true, shareBaseUrl, pasteApiUrl: undefined,
    });
    expect(resolveShareConfig({}, { ASIS_SHARE_URL: shareBaseUrl, ASIS_PASTE_URL: pasteApiUrl })).toEqual({
      sharingEnabled: true, shareBaseUrl, pasteApiUrl,
    });
  });

  test("rejects upstream endpoints under both env prefixes without opt-in", () => {
    expect(resolveShareConfig({}, { PLANNOTATOR_SHARE_URL: "https://share.plannotator.ai" })).toEqual(disabled);
    expect(resolveShareConfig({}, {
      ASIS_SHARE_URL: shareBaseUrl,
      PLANNOTATOR_PASTE_URL: "https://PLANNOTATOR-PASTE.plannotator.workers.dev./api",
    })).toEqual({ sharingEnabled: true, shareBaseUrl, pasteApiUrl: undefined });
  });

  test("opts into explicit upstream defaults and still honors the disabled preference", () => {
    const env = { ASIS_ALLOW_UPSTREAM_SHARE: "1" };
    expect(resolveShareConfig({}, env)).toEqual({
      sharingEnabled: true,
      shareBaseUrl: "https://share.plannotator.ai",
      pasteApiUrl: "https://plannotator-paste.plannotator.workers.dev",
    });
    expect(resolveShareConfig({ share: "disabled" }, env)).toEqual(disabled);
    expect(resolveShareConfig({}, { ...env, ASIS_SHARE_URL: shareBaseUrl, ASIS_PASTE_URL: pasteApiUrl })).toEqual({
      sharingEnabled: true, shareBaseUrl, pasteApiUrl,
    });
  });
});
