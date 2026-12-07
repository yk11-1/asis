import { INBOX_FORBIDDEN_PORT } from "../inbox-ports";
import { isDoorTailnetPort } from "../inbox-tailscale";
import type { PlannerStoreLike } from "./types.ts";
import type { PlannerInboxBridgeLike, PlannerT3LocalLike } from "./feedback.ts";
import { createGateHub } from "./gate-hub";
import { createPlannerRouter } from "./router";
import { createPlannerSseHub } from "./sse";
import { createPlannerStore } from "./store.ts";

export const DEFAULT_PLANNER_PORT = 19480;

function isPreferredPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535 && port !== INBOX_FORBIDDEN_PORT && !isDoorTailnetPort(port);
}

export function resolveUnifiedPreferredPort({
  explicitPort,
  previousPort,
  env = process.env,
}: {
  explicitPort?: number | null;
  previousPort?: number | null;
  env?: NodeJS.ProcessEnv;
} = {}): { preferredPort: number | null; isPreviousPort: boolean } {
  if (explicitPort === 0) return { preferredPort: null, isPreviousPort: false };
  if (explicitPort != null && isPreferredPort(explicitPort)) return { preferredPort: explicitPort, isPreviousPort: false };

  const value = env.ASIS_PLANNER_PORT?.trim();
  if (value === "0") return { preferredPort: null, isPreviousPort: false };
  if (value && /^\d+$/.test(value) && isPreferredPort(Number(value))) return { preferredPort: Number(value), isPreviousPort: false };

  if (typeof previousPort === "number" && isPreferredPort(previousPort)) return { preferredPort: previousPort, isPreviousPort: true };
  const testing = Boolean(env.PLANNOTATOR_TEST_SANDBOX || env.NODE_ENV === "test" || env.BUN_TEST);
  return { preferredPort: testing ? null : DEFAULT_PLANNER_PORT, isPreviousPort: false };
}

interface UnifiedPlannerHookOptions {
  dataDir: string;
  store?: PlannerStoreLike;
  getPort(): number;
  getToken(): string;
  getLocalName?: () => string | null | undefined;
  serverSession?: string;
  version?: string;
  t3Local?: PlannerT3LocalLike;
  inboxBridge?: PlannerInboxBridgeLike;
}

export function createUnifiedPlannerHook({
  dataDir,
  store = createPlannerStore({ dataDir, resetActiveGates: true }),
  getPort,
  getToken,
  getLocalName,
  serverSession,
  version,
  t3Local,
  inboxBridge,
}: UnifiedPlannerHookOptions) {
  const gateHub = createGateHub();
  const sse = createPlannerSseHub();
  const router = createPlannerRouter({
    store,
    gateHub,
    sse,
    getPort,
    getToken,
    getLocalName,
    serverSession,
    version,
    dataDir,
    t3Local,
    inboxBridge,
  });

  return {
    async handle(req: Request, url: URL): Promise<Response> {
      try {
        return await router.handle(req, url);
      } catch (error) {
        console.error("Asis planner request failed", error);
        return Response.json({ error: "planner_internal_error" }, { status: 500 });
      }
    },
    stop(): void {
      router.stop();
      gateHub.stop();
      sse.closeAll();
    },
  };
}
