/**
 * Daily telemetry ping client tests for local `asis` builds.
 * Upstream telemetry (`ping.plannotator.ai`) and `ping.json` / `ping.lock`
 * state creation are disabled unconditionally.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkDailyPing,
  cliDailyPingTool,
  DAILY_PING_URL,
  dailyPingAge,
  dailyPingEndpoint,
  dailyPingOff,
  isMarkedReleaseBuild,
  scheduleDailyPing,
  type DailyPingTool,
} from "./daily-ping";

const VERSION = "0.28.46";
const NOW = Date.parse("2026-11-04T10:00:00Z");

let dataDir: string;
let savedDataDir: string | undefined;
let server: ReturnType<typeof Bun.serve>;
let received: string[];

beforeEach(() => {
  savedDataDir = process.env.PLANNOTATOR_DATA_DIR;
  dataDir = mkdtempSync(join(tmpdir(), "asis-daily-ping-"));
  process.env.PLANNOTATOR_DATA_DIR = dataDir;
  received = [];
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      received.push(await req.text());
      return new Response(null, { status: 204 });
    },
  });
});

afterEach(() => {
  server.stop(true);
  if (savedDataDir === undefined) delete process.env.PLANNOTATOR_DATA_DIR;
  else process.env.PLANNOTATOR_DATA_DIR = savedDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

describe("daily telemetry disabled in asis", () => {
  test("DAILY_PING_URL is cleared, release mark is false, and endpoint is always null", () => {
    expect(DAILY_PING_URL).toBe("");
    expect(isMarkedReleaseBuild()).toBe(false);
    expect(dailyPingEndpoint(VERSION, {})).toBeNull();
    expect(dailyPingEndpoint(VERSION, {}, true)).toBeNull();
    expect(
      dailyPingEndpoint(VERSION, {
        PLANNOTATOR_TEST_SANDBOX: "1",
        PLANNOTATOR_TELEMETRY_URL: `http://127.0.0.1:${server.port}`,
      }),
    ).toBeNull();
    expect(dailyPingOff(VERSION, {})).toBe("dev");
  });

  test("checkDailyPing returns 'dev', sends no HTTP requests, and creates neither ping.json nor ping.lock", async () => {
    const tools: DailyPingTool[] = ["inbox", "plan", "review", "annotate", "last"];
    for (const tool of tools) {
      expect(
        await checkDailyPing({
          version: VERSION,
          tool,
          env: {
            PLANNOTATOR_TEST_SANDBOX: "1",
            PLANNOTATOR_TELEMETRY_URL: `http://127.0.0.1:${server.port}`,
          },
          now: NOW,
        }),
      ).toBe("dev");
    }
    expect(received).toEqual([]);
    expect(existsSync(join(dataDir, "ping.json"))).toBe(false);
    expect(existsSync(join(dataDir, "ping.lock"))).toBe(false);
  });

  test("scheduleDailyPing is a no-op and creates no files or requests", async () => {
    scheduleDailyPing({ version: VERSION, tool: "plan" });
    await Bun.sleep(50);
    expect(received).toEqual([]);
    expect(existsSync(join(dataDir, "ping.json"))).toBe(false);
  });
});

describe("pure daily ping helpers", () => {
  test("cliDailyPingTool maps session modes and commands cleanly", () => {
    expect(cliDailyPingTool("plan", undefined)).toBe("plan");
    expect(cliDailyPingTool("plan", "copilot-plan")).toBe("plan");
    expect(cliDailyPingTool("review", "review")).toBe("review");
    expect(cliDailyPingTool("annotate", "annotate")).toBe("annotate");
    for (const command of ["annotate-last", "last", "opencode-annotate-last", "copilot-last"]) {
      expect(cliDailyPingTool("annotate", command)).toBe("last");
    }
    expect(cliDailyPingTool("archive", "archive")).toBeNull();
    expect(cliDailyPingTool("goal-setup", "setup-goal")).toBeNull();
  });

  test("dailyPingAge computes ISO week age buckets", () => {
    const monday = "2026-11-02";
    expect(dailyPingAge(monday, "2026-11-08")).toBe(1);
    expect(dailyPingAge(monday, "2026-11-09")).toBe(2);
    expect(dailyPingAge(monday, "2026-11-29")).toBe(2);
    expect(dailyPingAge(monday, "2026-11-30")).toBe(3);
    expect(dailyPingAge(monday, "2027-04-18")).toBe(3);
    expect(dailyPingAge(monday, "2027-04-19")).toBe(4);
  });
});
