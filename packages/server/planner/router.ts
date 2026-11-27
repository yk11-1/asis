import { timingSafeEqual } from "node:crypto";
import { resolve, sep } from "node:path";
import { hasCfEdgeHeaders } from "@plannotator/shared/inbox/cf-access";
import { isLoopbackForwardedFor, isLoopbackHostHeader } from "@plannotator/shared/loopback-host";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import type { GateRecord, PlanStatus, PlannerStoreLike, UpsertPlanRoundInput } from "./types.ts";
import type { createGateHub } from "./gate-hub";
import { PlanPathForbidden } from "./path-guard.ts";
import type { createPlannerSseHub } from "./sse";

const PREFIX = "/api/planner";
const BODY_LIMIT = 10 * 1024 * 1024;
const REMOTE_HEADERS = [
  "tailscale-headers-info", "tailscale-user-login", "forwarded",
];
const PLAN_STATUSES = new Set<unknown>(["waiting", "active", "approved", "settled"]);
const UPSERT_STRING_KEYS = ["filePath", "explicitPlanId", "title", "threadId", "provider", "branch"] as const;

export const isPlannerPath = (path: string) => path === PREFIX || path.startsWith(`${PREFIX}/`);
const isPlanStatus = (status: unknown): status is PlanStatus => PLAN_STATUSES.has(status);
const timestamp = () => new Date().toISOString();
const fail = (error: string, status: number) => Response.json({ error }, { status });

const INVALID_STORE_INPUT = new Set([
  "Invalid project cwd",
  "Project cwd must be a directory",
  "A filesystem root is not a project cwd",
  "Invalid plan id",
  "Invalid plan file path",
  "Invalid thread binding",
  "Cannot traverse the parent of a missing path component",
  "Path component is not a directory",
]);

function storeWriteError(error: unknown, cwd?: string): Response {
  if (!(error instanceof Error)) throw error;
  if (error instanceof PlanPathForbidden || error.message === "Plan path names a secret file") {
    return fail("forbidden_path", 403);
  }
  if (error.message === "project_mismatch") return fail("project_mismatch", 409);
  if (INVALID_STORE_INPUT.has(error.message)) return fail(error.message, 400);
  const { code, syscall, path } = error as NodeJS.ErrnoException;
  if (code === "ENOTDIR" || code === "ENAMETOOLONG") return fail("Invalid project cwd", 400);
  if (code === "EACCES" || code === "EPERM" || code === "ELOOP") return fail("forbidden_path", 403);
  if (cwd !== undefined) {
    if (code === "ENOENT" && (syscall === "lstat" || syscall === "stat" || syscall === "realpath") && path) {
      const projectPath = resolve(cwd);
      if (projectPath === path || projectPath.startsWith(path + sep)) return fail("Invalid project cwd", 400);
    }
  }
  throw error;
}

async function readBody(req: Request): Promise<Record<string, unknown> | Response> {
  if (Number(req.headers.get("content-length")) > BODY_LIMIT) return fail("body_too_large", 413);
  if (!req.body) return fail("invalid_json", 400);
  const reader = req.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > BODY_LIMIT) {
        void reader.cancel().catch(() => {});
        return fail("body_too_large", 413);
      }
      text += decoder.decode(value, { stream: true });
    }
    const body: unknown = JSON.parse(text + decoder.decode());
    if (body === null || typeof body !== "object" || Array.isArray(body)) return fail("invalid_json", 400);
    return body as Record<string, unknown>;
  } catch {
    return fail("invalid_json", 400);
  } finally {
    reader.releaseLock();
  }
}

function hasToken(req: Request, token: string): boolean {
  const supplied = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization")?.trim() ?? "")?.[1] ?? req.headers.get("x-asis-token");
  if (!supplied || !token) return false;
  const left = Buffer.from(supplied);
  const right = Buffer.from(token);
  return left.length === right.length && timingSafeEqual(left, right);
}

interface RouterOptions {
  store: PlannerStoreLike;
  gateHub: ReturnType<typeof createGateHub>;
  sse: ReturnType<typeof createPlannerSseHub>;
  getPort(): number;
  getToken(): string;
}

export function createPlannerRouter({ store, gateHub, sse, getPort, getToken }: RouterOptions) {
  // The frozen store API exposes separate read and active-gate writes. Serialize
  // changes to that pointer across requests so orphan cleanup cannot clobber a new gate.
  let writes: Promise<unknown> = Promise.resolve();
  function write<T>(action: () => Promise<T>): Promise<T> {
    const pending = writes.then(action);
    writes = pending.catch(() => {});
    return pending;
  }

  const onOrphaned = (gate: GateRecord) => write(async () => {
    const current = await store.getPlan(gate.planId);
    if (!current) return;
    const plan = current.plan.activeGateId === gate.gateId
      ? await store.setActiveGate(gate.planId, null, "active") ?? current.plan
      : current.plan;
    sse.publish({ type: "gate.orphaned", gate, plan, timestamp: timestamp() });
  });

  return {
    async handle(req: Request, url?: URL): Promise<Response> {
      const forwardedFor = req.headers.get("x-forwarded-for");
      if (REMOTE_HEADERS.some((header) => req.headers.has(header)) || hasCfEdgeHeaders(req.headers) ||
          (forwardedFor !== null && !isLoopbackForwardedFor(forwardedFor))) return fail("local_only", 403);
      const port = getPort();
      const host = req.headers.get("host");
      if (host !== null && (!isLoopbackHostHeader(host, port) || !/^(?:localhost|127\.0\.0\.1|\[::1\]):/i.test(host))) return fail("forbidden_host", 403);
      const origin = req.headers.get("origin");
      if (!isSameOriginOrNoOrigin(origin, host?.toLowerCase() ?? "", req.headers.get("sec-fetch-site"))) return fail("cross_origin", 403);

      try {
        url ??= new URL(req.url, `http://127.0.0.1:${port}`);
      } catch {
        return fail("bad_request", 400);
      }
      if (!isPlannerPath(url.pathname)) return fail("not_found", 404);
      let segments: string[];
      try {
        segments = url.pathname.slice(PREFIX.length + 1).split("/").map(decodeURIComponent);
      } catch {
        return fail("invalid_path", 400);
      }
      const [resource, id, action, argument] = segments;
      const { method } = req;
      const single = segments.length === 1;
      const item = segments.length === 2 && Boolean(id);
      const subroute = segments.length === 3 && Boolean(id);
      const opening = single && resource === "gates";
      const waiting = subroute && resource === "gates" && action === "wait";
      let allowed: string[];
      if (opening || (subroute && resource === "gates" && action === "decision")) allowed = ["POST"];
      else if (item && resource === "plans") allowed = ["GET", "PATCH"];
      else if (waiting || (single && ["health", "projects", "plans", "events"].includes(resource)) ||
          (subroute && resource === "plans" && action === "doc") ||
          (segments.length === 4 && resource === "plans" && id && action === "rounds")) allowed = ["GET"];
      else return fail("not_found", 404);
      if (!allowed.includes(method)) {
        return Response.json({ error: "method_not_allowed" }, { status: 405, headers: { Allow: allowed.join(", ") } });
      }
      if (opening || waiting) {
        if (origin !== null || req.headers.has("sec-fetch-site")) return fail("origin_not_allowed", 403);
        if (!hasToken(req, getToken())) return fail("unauthorized", 401);
      }

      if (method === "GET" && single) {
        if (resource === "health") return Response.json({
          ok: true, mode: "unified", port, pid: process.pid, plannerVersion: 1,
          sseClients: sse.clientCount(), openGates: gateHub.openCount(),
        });
        if (resource === "projects") return Response.json({ projects: await store.listProjects() });
        if (resource === "events") return sse.createResponse(req);
        if (resource === "plans") {
          const status = url.searchParams.get("status");
          if (status !== null && !isPlanStatus(status)) return fail("invalid_status", 400);
          return Response.json({ plans: await store.listPlans({
            projectId: url.searchParams.get("projectId") ?? undefined,
            status: status ?? undefined,
          }) });
        }
      }

      if (resource === "plans" && id) {
        if (method === "GET" && item) {
          const result = await store.getPlan(id);
          return result ? Response.json(result) : fail("plan_not_found", 404);
        }
        if (method === "GET" && segments.length === 4 && action === "rounds") {
          const version = Number(argument);
          if (!/^\d+$/.test(argument) || !Number.isSafeInteger(version) || version < 1) return fail("invalid_version", 400);
          const round = await store.getRound(id, version);
          return round ? Response.json({ round }) : fail("round_not_found", 404);
        }
        if (method === "GET" && subroute && action === "doc") {
          const requestedPath = url.searchParams.get("path");
          if (!requestedPath?.trim()) return fail("invalid_path", 400);
          const doc = await store.readPlanDoc(id, requestedPath);
          return doc.ok ? Response.json({ resolvedPath: doc.resolvedPath, content: doc.content }) : fail(doc.error, doc.status);
        }
        if (method === "PATCH" && item) {
          const body = await readBody(req);
          if (body instanceof Response) return body;
          const { title, pinned, status, bindThread } = body;
          if ((title !== undefined && typeof title !== "string") ||
              (pinned !== undefined && typeof pinned !== "boolean") ||
              (status !== undefined && !isPlanStatus(status)) ||
              (bindThread !== undefined && (typeof bindThread !== "string" || !bindThread.trim()))) return fail("invalid_patch", 400);
          if ([title, pinned, status, bindThread].every((value) => value === undefined)) return fail("empty_patch", 400);
          return write(async () => {
            const plan = await store.updatePlan(id, { title, pinned, status, bindThread })
              .catch((error: unknown) => storeWriteError(error));
            if (plan instanceof Response) return plan;
            if (!plan) return fail("plan_not_found", 404);
            sse.publish({ type: "plan.updated", plan, timestamp: timestamp() });
            return Response.json({ plan });
          });
        }
      }

      if (opening) {
        const body = await readBody(req);
        if (body instanceof Response) return body;
        const { markdown, cwd, appliedFeedbackRef } = body;
        if (typeof markdown !== "string" || typeof cwd !== "string" || !cwd.trim() ||
            (appliedFeedbackRef !== undefined && appliedFeedbackRef !== null && typeof appliedFeedbackRef !== "string")) return fail("invalid_plan", 400);
        // HTTP callers do not inherit the server starter's thread identity.
        const input: UpsertPlanRoundInput = { markdown, cwd, appliedFeedbackRef, threadId: "" };
        for (const key of UPSERT_STRING_KEYS) {
          const value = body[key];
          if (value === undefined) continue;
          if (typeof value !== "string" || (key === "explicitPlanId" && !value.trim())) return fail("invalid_plan", 400);
          input[key] = value;
        }
        return write(async () => {
          const result = await store.upsertPlanRound(input)
            .catch((error: unknown) => storeWriteError(error, input.cwd));
          if (result instanceof Response) return result;
          const { plan, isNewVersion } = result;
          const gate = gateHub.openGate({ planId: plan.id, version: plan.version, agentMeta: plan.agentMeta }, onOrphaned);
          let activePlan;
          try {
            activePlan = await store.setActiveGate(plan.id, gate.gateId, "waiting") ?? plan;
          } catch (error) {
            gateHub.cancelGate(gate.gateId);
            throw error;
          }
          sse.publish({ type: "plan.upserted", plan: activePlan, isNewVersion, timestamp: timestamp() });
          sse.publish({ type: "gate.opened", gate, plan: activePlan, timestamp: timestamp() });
          return Response.json({
            gateId: gate.gateId, planId: activePlan.id, projectId: activePlan.projectId,
            projectName: activePlan.projectName, version: activePlan.version, isNewVersion,
            url: `http://localhost:${port}/planner?plan=${encodeURIComponent(activePlan.id)}`,
          }, { status: 201 });
        });
      }

      if (waiting) {
        const answer = await gateHub.waitForGate(id, req.signal, onOrphaned);
        return answer.ok ? Response.json(answer.result) : Response.json({
          error: answer.error,
          ...("gateStatus" in answer ? { status: answer.gateStatus } : {}),
        }, { status: answer.status });
      }

      if (method === "POST" && subroute && resource === "gates" && action === "decision") {
        const body = await readBody(req);
        if (body instanceof Response) return body;
        const { approved, expectedVersion, feedback, annotations } = body;
        if (typeof approved !== "boolean" || typeof expectedVersion !== "number" ||
            !Number.isSafeInteger(expectedVersion) || expectedVersion < 1 ||
            (feedback !== undefined && typeof feedback !== "string") ||
            (annotations !== undefined && !Array.isArray(annotations))) return fail("invalid_decision", 400);
        const answer = await gateHub.resolveGate(id, { approved, expectedVersion, feedback, annotations }, store, write, (gate, plan) => {
          sse.publish({ type: "gate.resolved", gate, plan, timestamp: timestamp() });
        });
        if (!answer.ok) {
          if (answer.error === "version_conflict") {
            const { error, expectedVersion, currentVersion, plan, currentRound } = answer;
            return Response.json({ error, expectedVersion, currentVersion, plan, currentRound }, { status: 409 });
          }
          if ("gateStatus" in answer) return Response.json({ error: answer.error, status: answer.gateStatus }, { status: 409 });
          return fail(answer.error, answer.status);
        }
        return Response.json({ ok: true, gateId: id, planId: answer.plan.id, version: expectedVersion, approved, plan: answer.plan });
      }

      return fail("not_found", 404);
    },
  };
}
