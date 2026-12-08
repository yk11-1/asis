import { randomBytes, timingSafeEqual } from "node:crypto";
import { resolve, sep } from "node:path";
import { buildEmbedDocument, EMBED_ANNOTATABLE_MAX_BYTES, EMBED_MAX_BYTES } from "@plannotator/core/html-embed";
import { embedIdOf, inboxEmbedPageHeaders } from "../inbox-embeds";
import { createInboxPages } from "../inbox-pages";
import { listReferenceSkills } from "../review-skill-loader";
import { handleReferenceSkillContent } from "../shared-handlers";
import { hasCfEdgeHeaders } from "@plannotator/shared/inbox/cf-access";
import { isLoopbackForwardedFor, isLoopbackHostHeader } from "@plannotator/shared/loopback-host";
import { isSameOriginOrNoOrigin } from "@plannotator/shared/request-origin";
import type { ConceptNoteMark, ConceptNoteRecord, GateRecord, PlanFeedbackDeliveryNote, PlanFeedbackRecord, PlanRecord, PlanStatus, PlannerStoreLike, UpsertPlanRoundInput } from "./types.ts";
import {
  buildFeedbackResponsePayload,
  createPlannerT3Claims,
  createT3ReachabilityCache,
  deliverFeedbackViaT3,
  extractT3ThreadId,
  formatPlanApprovalMessage,
  formatPlanFeedbackMessage,
  formatT3ThreadLabel,
  makeFeedbackId,
  resolveFeedbackTarget,
  type PlannerInboxBridgeLike,
  type PlannerT3LocalLike,
} from "./feedback.ts";
import { effectiveLatestThreadBinding } from "./identity.ts";
import { MAX_GATE_WAIT_CHUNK_MS, type createGateHub } from "./gate-hub";
import { PlanPathForbidden } from "./path-guard.ts";
import type { createPlannerSseHub } from "./sse";
import { createPlannerTabPresence, isPlannerTabPresenceState, normalizePlannerTabId, normalizePositiveInt } from "./tab-presence.ts";

const PREFIX = "/api/planner";
const CONCEPT_NOTES_LIMIT = 1024 * 1024;
const MAX_CONCEPT_NOTES = 500;
const BODY_LIMIT = 10 * 1024 * 1024;
const CONCEPT_NOTE_AUTHORS = new Set<unknown>(["human", "ai", "paste"]);
const CONCEPT_NOTE_MARKS = new Set<unknown>(["yellow", "blue", "green", "rose"]);

function parseConceptNotesBody(body: Record<string, unknown>): { notes: ConceptNoteRecord[]; expectedRevision?: number } | Response {
  const { notes, expectedRevision } = body;
  if (expectedRevision !== undefined && (typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) {
    return fail("invalid_revision", 400);
  }
  if (!Array.isArray(notes) || notes.length > MAX_CONCEPT_NOTES) {
    return fail("invalid_notes", 400);
  }
  if (Buffer.byteLength(JSON.stringify(notes)) > CONCEPT_NOTES_LIMIT) {
    return fail("body_too_large", 413);
  }
  const parsed: ConceptNoteRecord[] = [];
  for (const entry of notes) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return fail("invalid_notes", 400);
    const record = entry as Record<string, unknown>;
    if (typeof record.id !== "string" || !record.id.trim() || typeof record.title !== "string" || !Array.isArray(record.runs)) {
      return fail("invalid_notes", 400);
    }
    if (record.updatedAt !== undefined && typeof record.updatedAt !== "string") {
      return fail("invalid_notes", 400);
    }
    const runs: ConceptNoteRecord["runs"] = [];
    for (const runEntry of record.runs) {
      if (!runEntry || typeof runEntry !== "object" || Array.isArray(runEntry)) return fail("invalid_notes", 400);
      const run = runEntry as Record<string, unknown>;
      if (typeof run.text !== "string" || !CONCEPT_NOTE_AUTHORS.has(run.by)) return fail("invalid_notes", 400);
      if (run.mark !== undefined && !CONCEPT_NOTE_MARKS.has(run.mark)) return fail("invalid_notes", 400);
      runs.push({
        text: run.text,
        by: run.by as ConceptNoteRecord["runs"][number]["by"],
        ...(run.mark ? { mark: run.mark as ConceptNoteMark } : {}),
      });
    }
    parsed.push({
      id: record.id.trim(),
      title: record.title,
      runs,
      updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
    });
  }
  return { notes: parsed, expectedRevision };
}
const REMOTE_HEADERS = [
  "tailscale-headers-info", "tailscale-user-login", "forwarded",
];
const PLAN_STATUSES = new Set<unknown>(["waiting", "active", "approved", "settled"]);
const UPSERT_STRING_KEYS = ["filePath", "explicitPlanId", "title", "threadId", "threadProvider", "provider", "branch"] as const;

function parseUpsertPlanBody(body: Record<string, unknown>): UpsertPlanRoundInput | Response {
  const { markdown, cwd, appliedFeedbackRef, baseVersion } = body;
  if (typeof markdown !== "string" || typeof cwd !== "string" || !cwd.trim() ||
      (appliedFeedbackRef !== undefined && appliedFeedbackRef !== null &&
        (typeof appliedFeedbackRef !== "string" || !appliedFeedbackRef.trim())) ||
      (baseVersion !== undefined && (typeof baseVersion !== "number" || !Number.isSafeInteger(baseVersion) || baseVersion < 1))) {
    return fail("invalid_plan", 400);
  }
  // HTTP callers do not inherit the server starter's thread identity.
  const input: UpsertPlanRoundInput = { markdown, cwd, appliedFeedbackRef, baseVersion, threadId: "" };
  for (const key of UPSERT_STRING_KEYS) {
    const value = body[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || (key === "explicitPlanId" && !value.trim())) return fail("invalid_plan", 400);
    input[key] = value;
  }
  return input;
}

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
  getLocalName?: () => string | null | undefined;
  serverSession?: string;
  version?: string;
  dataDir?: string;
  t3Local?: PlannerT3LocalLike;
  inboxBridge?: PlannerInboxBridgeLike;
  now?: () => number;
  browserOpenCooldownMs?: number;
  reconnectGraceMs?: number;
  reloadGraceMs?: number;
  suspendedGraceMs?: number;
  probeTimeoutMs?: number;
}

export function createPlannerRouter({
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
  now = Date.now,
  browserOpenCooldownMs,
  reconnectGraceMs,
  reloadGraceMs,
  suspendedGraceMs,
  probeTimeoutMs,
}: RouterOptions) {
  // The frozen store API exposes separate read and active-gate writes. Serialize
  // changes to that pointer across requests so orphan cleanup cannot clobber a new gate.
  const tabPresence = createPlannerTabPresence({
    dataDir,
    now,
    browserOpenCooldownMs,
    reconnectGraceMs,
    reloadGraceMs,
    suspendedGraceMs,
  });
  let writes: Promise<unknown> = Promise.resolve();
  function write<T>(action: () => Promise<T>): Promise<T> {
    const pending = writes.then(action);
    writes = pending.catch(() => {});
    return pending;
  }

  const embedKinds = {
    embeds: createEmbedStore("embeds", EMBED_MAX_BYTES, buildEmbedDocument),
    "embed-pages": createEmbedStore("embed-pages", EMBED_ANNOTATABLE_MAX_BYTES),
  };
  function createEmbedStore(kind: "embeds" | "embed-pages", maxPageBytes: number, buildDocument?: (html: string) => string) {
    const path = `${PREFIX}/${kind}`;
    return createInboxPages({
      readBody,
      json: (body, status) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } }),
      kind: {
        path,
        pattern: new RegExp(`^${path}/([^/]+)${buildDocument ? "/([a-f0-9]{32})" : ""}$`),
        headers: inboxEmbedPageHeaders,
        maxPageBytes,
        buildDocument,
        sourceId: buildDocument ? embedIdOf : undefined,
      },
    });
  }

  const t3Claims = createPlannerT3Claims(dataDir);
  const reachability = createT3ReachabilityCache(t3Local, probeTimeoutMs, now);
  const authoritativeTarget = (plan: PlanRecord) =>
    resolveFeedbackTarget(plan, { inboxBridge, isT3Reachable: (threadId) => reachability.read(threadId, true) });

  const onOrphaned = (gate: GateRecord) => write(async () => {
    const current = await store.getPlan(gate.planId);
    if (!current) return;
    const plan = current.plan.activeGateId === gate.gateId
      ? await store.setActiveGate(gate.planId, null, "active") ?? current.plan
      : current.plan;
    sse.publish({ type: "gate.orphaned", gate, plan, timestamp: timestamp() });
  });

  return {
    stop: reachability.stop,
    async handle(req: Request, url?: URL): Promise<Response> {
      const forwardedFor = req.headers.get("x-forwarded-for");
      if (REMOTE_HEADERS.some((header) => req.headers.has(header)) || hasCfEdgeHeaders(req.headers) ||
          (forwardedFor !== null && !isLoopbackForwardedFor(forwardedFor))) return fail("local_only", 403);
      const port = getPort();
      const host = req.headers.get("host");
      if (host !== null && !isLoopbackHostHeader(host, port, getLocalName?.() || "asis.localhost")) return fail("forbidden_host", 403);
      const origin = req.headers.get("origin");
      if (!isSameOriginOrNoOrigin(origin, host?.toLowerCase() ?? "", req.headers.get("sec-fetch-site"))) return fail("cross_origin", 403);

      try {
        url ??= new URL(req.url, `http://127.0.0.1:${port}`);
      } catch {
        return fail("bad_request", 400);
      }
      if (!isPlannerPath(url.pathname)) return fail("not_found", 404);
      const embedRoute = /^\/api\/planner\/(embeds|embed-pages)\/([^/]+)\/(\d+)(?:\/[^/]+){0,2}$/.exec(url.pathname);
      if (embedRoute) {
        // A Planner browser write must come from this origin. Native callers
        // can register an embed with the existing Planner bearer token.
        if (req.method === "POST" && req.headers.get("sec-fetch-site") !== "same-origin" &&
            !hasToken(req, getToken())) return fail("unauthorized", 401);
        if (req.method === "POST" && req.headers.has("content-encoding")) return fail("unsupported_encoding", 415);
        let planId: string;
        try {
          planId = decodeURIComponent(embedRoute[2]!);
        } catch {
          return fail("invalid_path", 400);
        }
        const version = normalizePositiveInt(embedRoute[3]);
        if (version === undefined) return fail("invalid_embed_scope", 400);
        if (!await store.getRound(planId, version)) return fail("round_not_found", 404);
        const scope = `/${encodeURIComponent(planId)}/${version}`;
        const embeds = embedRoute[1] === "embeds" ? embedKinds.embeds : embedKinds["embed-pages"];
        return await embeds.route(req, url, undefined, scope) ?? fail("not_found", 404);
      }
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
      const presenceRoute = single && resource === "presence";
      const releaseLaunchRoute = item && resource === "browser-launch" && id === "release";
      const publishing = single && resource === "plans";
      const waiting = subroute && resource === "gates" && action === "wait";
      const feedbackRoute = subroute && resource === "plans" && action === "feedback";
      const approveRoute = subroute && resource === "plans" && action === "approve";
      const conceptNotesRoute = subroute && resource === "plans" && action === "concept-notes";
      const skillsRoute = single && resource === "skills";
      const skillContentRoute = item && resource === "skills" && id === "content";
      let allowed: string[];
      if (opening || presenceRoute || releaseLaunchRoute || feedbackRoute || approveRoute || (subroute && resource === "gates" && action === "decision")) allowed = ["POST"];
      else if (conceptNotesRoute) allowed = ["GET", "PUT"];
      else if (publishing) allowed = ["GET", "POST"];
      else if (item && resource === "plans") allowed = ["GET", "PATCH", "DELETE"];
      else if (waiting || skillsRoute || skillContentRoute || (single && ["health", "projects", "events"].includes(resource)) ||
          (subroute && resource === "plans" && action === "doc") ||
          (segments.length === 4 && resource === "plans" && id && action === "rounds")) allowed = ["GET"];
      else return fail("not_found", 404);
      if (!allowed.includes(method)) {
        return Response.json({ error: "method_not_allowed" }, { status: 405, headers: { Allow: allowed.join(", ") } });
      }
      if (opening || waiting || releaseLaunchRoute || (publishing && method === "POST")) {
        if (origin !== null || req.headers.has("sec-fetch-site")) return fail("origin_not_allowed", 403);
        if (!hasToken(req, getToken())) return fail("unauthorized", 401);
      }

      if (method === "GET" && single) {
        if (resource === "health") return Response.json({
          ok: true, mode: "unified", port, pid: process.pid, plannerVersion: 1,
          sseClients: sse.clientCount(), openGates: gateHub.openCount(),
          ...(serverSession ? { serverSession } : {}),
          ...(version ? { version } : {}),
        });
        if (resource === "skills") {
          let skills: ReturnType<typeof listReferenceSkills> = [];
          try {
            skills = listReferenceSkills();
          } catch (err) {
            console.error(`[asis] Skill catalog failed: ${err instanceof Error ? err.message : String(err)}`);
          }
          return Response.json(
            { skills },
            { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
          );
        }
        if (resource === "projects") return Response.json({ projects: await store.listProjects() });
        if (resource === "events") {
          const tabId = normalizePlannerTabId(url.searchParams.get("tabId"));
          const docId = normalizePlannerTabId(url.searchParams.get("docId"));
          const gen = normalizePositiveInt(url.searchParams.get("gen"));
          return sse.createResponse(req, {
            onConnect: () => tabPresence.onSseConnect(docId, tabId, gen),
            onDisconnect: () => tabPresence.onSseDisconnect(docId, tabId),
          });
        }
        if (resource === "plans") {
          const status = url.searchParams.get("status");
          if (status !== null && !isPlanStatus(status)) return fail("invalid_status", 400);
          return Response.json({ plans: await store.listPlans({
            projectId: url.searchParams.get("projectId") ?? undefined,
            status: status ?? undefined,
          }) });
        }
      }

      if (method === "GET" && skillContentRoute) {
        const response = handleReferenceSkillContent(req);
        response.headers.set("Cache-Control", "no-store");
        response.headers.set("X-Content-Type-Options", "nosniff");
        return response;
      }

      if (method === "POST" && presenceRoute) {
        const body = await readBody(req);
        if (body instanceof Response) return body;
        const tabId = normalizePlannerTabId(body.tabId);
        const docId = body.docId === undefined ? undefined : normalizePlannerTabId(body.docId);
        const gen = body.gen === undefined ? undefined : normalizePositiveInt(body.gen);
        const seq = body.seq === undefined ? undefined : normalizePositiveInt(body.seq);
        if (
          !tabId ||
          (body.docId !== undefined && !docId) ||
          (body.gen !== undefined && gen === undefined) ||
          (body.seq !== undefined && seq === undefined) ||
          !isPlannerTabPresenceState(body.state)
        ) {
          return fail("invalid_presence", 400);
        }
        tabPresence.reportPresence(tabId, body.state, docId, gen, seq);
        return Response.json({ ok: true });
      }

      if (method === "POST" && releaseLaunchRoute) {
        const body = await readBody(req);
        if (body instanceof Response) return body;
        const launchId = normalizePlannerTabId(body.launchId);
        if (!launchId) return fail("invalid_launch_id", 400);
        return Response.json({ ok: true, released: tabPresence.releaseBrowserLaunch(launchId) });
      }

      if (resource === "plans" && id) {
        if (conceptNotesRoute) {
          if (method === "GET") {
            const record = await store.getRepositoryConceptNotes(id);
            if (!record) return fail("plan_not_found", 404);
            return Response.json(record, { headers: { "Cache-Control": "no-store" } });
          }
          const body = await readBody(req);
          if (body instanceof Response) return body;
          const parsed = parseConceptNotesBody(body);
          if (parsed instanceof Response) return parsed;
          return write(async () => {
            const result = await store.saveRepositoryConceptNotes(id, parsed.notes, parsed.expectedRevision)
              .catch((error: unknown) => storeWriteError(error));
            if (result instanceof Response) return result;
            if (!result.ok) {
              if (result.reason === "conflict") {
                return Response.json(
                  { error: "revision_conflict", current: result.current },
                  { status: 409, headers: { "Cache-Control": "no-store" } },
                );
              }
              return fail("plan_not_found", 404);
            }
            sse.publish({
              type: "concept_notes.updated",
              projectId: result.record.projectId,
              planId: id,
              revision: result.record.revision,
              timestamp: timestamp(),
            });
            return Response.json(result.record, { headers: { "Cache-Control": "no-store" } });
          });
        }
        if (method === "GET" && item) {
          const result = await store.getPlan(id);
          if (!result) return fail("plan_not_found", 404);
          const [feedbackTarget, feedbackHistory] = await Promise.all([
            resolveFeedbackTarget(result.plan, { inboxBridge, isT3Reachable: reachability.read }),
            store.listPlanFeedback(id).catch(() => []),
          ]);
          const pendingFeedback = feedbackHistory.filter((entry) => entry.delivery === "stored");
          return Response.json({
            ...result,
            feedbackTarget,
            ...(feedbackHistory.length > 0 ? { feedbackHistory } : {}),
            ...(pendingFeedback.length > 0 ? { pendingFeedback } : {}),
          });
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
          if (doc.ok) return Response.json({ resolvedPath: doc.resolvedPath, content: doc.content });
          if (doc.status === 404 && doc.error !== "Plan not found" && url.searchParams.get("optional") === "1") {
            return Response.json({ exists: false, content: null });
          }
          return fail(doc.error, doc.status);
        }
        if (method === "DELETE" && item) {
          return write(async () => {
            const plan = await store.deletePlan(id).catch((error: unknown) => storeWriteError(error));
            if (plan instanceof Response) return plan;
            if (!plan) return fail("plan_not_found", 404);
            gateHub.cancelGatesForPlan(id);
            sse.publish({ type: "plan.deleted", planId: id, plan, timestamp: timestamp() });
            return Response.json({ ok: true, planId: id, plan });
          });
        }
        if (method === "PATCH" && item) {
          const body = await readBody(req);
          if (body instanceof Response) return body;
          const { title, pinned, status, bindThread } = body;
          if (bindThread !== undefined && !hasToken(req, getToken())) return fail("unauthorized", 401);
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
        if (method === "POST" && feedbackRoute) {
          const body = await readBody(req);
          if (body instanceof Response) return body;
          if ("targetInboxThreadId" in body && body.targetInboxThreadId !== undefined) {
            return fail("client_target_forbidden", 400);
          }
          const { expectedVersion, feedback, annotations, idempotencyKey } = body;
          if (
            typeof expectedVersion !== "number" ||
            !Number.isSafeInteger(expectedVersion) ||
            expectedVersion < 1 ||
            typeof idempotencyKey !== "string" ||
            idempotencyKey.length < 1 ||
            idempotencyKey.length > 128 ||
            /\p{Cc}/u.test(idempotencyKey) ||
            (feedback !== undefined && typeof feedback !== "string") ||
            (annotations !== undefined && !Array.isArray(annotations))
          ) {
            return fail("invalid_feedback", 400);
          }
          const feedbackText = typeof feedback === "string" ? feedback : "";
          const hasAnnotations = Array.isArray(annotations) && annotations.length > 0;
          if (!feedbackText.trim() && !hasAnnotations) {
            return fail("empty_feedback", 400);
          }

          return write(async () => {
            const current = await store.getPlan(id);
            if (!current) return fail("plan_not_found", 404);
            const { plan, currentRound } = current;
            const history = await store.listPlanFeedback(id);
            const previous = history.find((entry) => entry.idempotencyKey === idempotencyKey);
            if (previous) return Response.json(buildFeedbackResponsePayload(previous, plan, await authoritativeTarget(plan), true));
            if (expectedVersion !== plan.version) {
              return Response.json({
                error: "version_conflict", expectedVersion, currentVersion: plan.version, plan, currentRound,
              }, { status: 409 });
            }
            const base = {
              id: makeFeedbackId(plan.id, idempotencyKey),
              planId: plan.id,
              version: expectedVersion,
              idempotencyKey,
              feedback: feedbackText,
              ...(annotations === undefined ? {} : { annotations }),
              createdAt: timestamp(),
            };
            let t3DeliveryNote: PlanFeedbackDeliveryNote | undefined;
            const save = async (record: PlanFeedbackRecord, updatedPlan = plan) => {
              const result = await store.recordPlanFeedback(plan.id, record, { finalize: true });
              t3Claims?.drop(record.id, plan.id);
              const feedbackTarget = t3DeliveryNote
                ? await resolveFeedbackTarget(updatedPlan, { inboxBridge, isT3Reachable: reachability.read })
                : await authoritativeTarget(updatedPlan);
              return Response.json(buildFeedbackResponsePayload(result.record, updatedPlan, feedbackTarget, false));
            };
            // Preserve the feedback before any irreversible delivery. A retry
            // after interruption can recover the text without sending it twice.
            const reserved = await store.recordPlanFeedback(plan.id, { ...base, delivery: "stored" });
            if (reserved.replayed) {
              return Response.json(buildFeedbackResponsePayload(reserved.record, plan, await authoritativeTarget(plan), true));
            }
            const formattedBody = formatPlanFeedbackMessage({
              plan, version: expectedVersion, feedback: feedbackText, annotations, marker: base.id,
            });
            if (plan.activeGateId !== null && gateHub.isOpen(plan.activeGateId)) {
              const gateId = plan.activeGateId;
              const answer = await gateHub.resolveGate(
                gateId,
                { approved: false, expectedVersion, feedback, annotations, feedbackRef: base.id, formattedFeedback: formattedBody },
                store,
                (action) => action(),
                (gate, updatedPlan) => {
                  sse.publish({ type: "gate.resolved", gate, plan: updatedPlan, timestamp: timestamp() });
                },
              );
              if (answer.ok) return save({ ...base, delivery: "gate", gateId }, answer.plan);
              const latestPlan = (await store.getPlan(plan.id))?.plan ?? plan;
              // A waiter can disconnect while persistence is in flight.
              return save({ ...base, delivery: "stored" }, latestPlan);
            }

            const binding = effectiveLatestThreadBinding(plan);
            const t3ThreadId = extractT3ThreadId(binding);
            if (t3ThreadId) {
              const outcome = await deliverFeedbackViaT3({
                t3Local, claims: t3Claims, planId: plan.id, idempotencyKey,
                threadId: t3ThreadId, marker: base.id, body: formattedBody,
              });
              if (outcome.delivered) {
                reachability.remember(t3ThreadId, true);
                return save({
                  ...base, delivery: "t3_thread", threadId: t3ThreadId, label: formatT3ThreadLabel(t3ThreadId),
                });
              }
              t3DeliveryNote = outcome.deliveryNote;
              reachability.remember(t3ThreadId, false);
              // A timed-out send may still land. Do not send a second copy through Inbox.
              if (outcome.mayHaveSent) return save({ ...base, delivery: "stored", deliveryNote: t3DeliveryNote });
            }

            if (binding && inboxBridge) {
              const match = await inboxBridge.findMatchingOpenThread(binding);
              if (match) {
                let sent: ReturnType<typeof inboxBridge.sendReply> | undefined;
                try {
                  sent = inboxBridge.sendReply(match, {
                    feedback: formattedBody, idempotencyKey: `planner-feedback:${plan.id}:${idempotencyKey}`,
                  });
                } catch {
                  // A closed or handed-off Inbox target cannot receive this feedback.
                }
                if (sent) return save({
                  ...base, delivery: "inbox", inboxThreadId: match.inboxThreadId,
                  messageId: sent.messageId, label: match.label, wakes: match.wakes,
                });
              }
            }

            return save({ ...base, delivery: "stored", ...(t3DeliveryNote ? { deliveryNote: t3DeliveryNote } : {}) });
          });
        }
        if (method === "POST" && approveRoute) {
          const body = await readBody(req);
          if (body instanceof Response) return body;
          const { expectedVersion } = body;
          if (
            typeof expectedVersion !== "number" ||
            !Number.isSafeInteger(expectedVersion) ||
            expectedVersion < 1
          ) {
            return fail("invalid_decision", 400);
          }

          return write(async () => {
            const current = await store.getPlan(id);
            if (!current) return fail("plan_not_found", 404);
            const { plan, currentRound } = current;

            if (plan.activeGateId !== null && gateHub.isOpen(plan.activeGateId)) {
              const gateId = plan.activeGateId;
              const answer = await gateHub.resolveGate(
                gateId,
                { approved: true, expectedVersion },
                store,
                (action) => action(),
                (gate, updatedPlan) => {
                  sse.publish({ type: "gate.resolved", gate, plan: updatedPlan, timestamp: timestamp() });
                },
              );
              if (!answer.ok) {
                if (answer.error === "version_conflict") {
                  return Response.json({
                    error: answer.error,
                    expectedVersion: answer.expectedVersion,
                    currentVersion: answer.currentVersion,
                    plan: answer.plan,
                    currentRound: answer.currentRound,
                  }, { status: 409 });
                }
                if (answer.error === "gate_superseded") {
                  return Response.json({
                    error: "gate_superseded",
                    status: "superseded",
                    expectedVersion: answer.expectedVersion,
                    ...(answer.currentVersion !== undefined
                      ? { currentVersion: answer.currentVersion, plan: answer.plan, currentRound: answer.currentRound }
                      : {}),
                  }, { status: 409 });
                }
                if ("gateStatus" in answer) return Response.json({ error: answer.error, status: answer.gateStatus }, { status: 409 });
                return fail(answer.error, answer.status);
              }
              return Response.json({
                ok: true,
                planId: answer.plan.id,
                version: expectedVersion,
                approved: true,
                delivery: "gate",
                gateId,
                plan: answer.plan,
                feedbackTarget: await authoritativeTarget(answer.plan),
              });
            }

            if (expectedVersion !== plan.version) {
              return Response.json({
                error: "version_conflict",
                expectedVersion,
                currentVersion: plan.version,
                plan,
                currentRound,
              }, { status: 409 });
            }
            if (plan.status === "settled") {
              return Response.json({
                error: "plan_settled",
                expectedVersion,
                currentVersion: plan.version,
                plan,
                currentRound,
              }, { status: 409 });
            }

            if (plan.activeGateId !== null) {
              // The gate was already closed or orphaned in gateHub; clear the stale
              // reference before applying the gate-less approval so we do not return
              // a false 409 gate_superseded for the current version.
              await store.setActiveGate(id, null);
            }

            const alreadyApproved = plan.status === "approved";
            const applied = await store.applyDecision({
              planId: id,
              expectedVersion,
              approved: true,
              gateId: null,
            });
            if (!applied.ok) {
              if (applied.reason === "not_found") return fail("plan_not_found", 404);
              return Response.json({
                error: applied.reason,
                expectedVersion,
                currentVersion: applied.currentVersion,
                plan: applied.plan,
                currentRound: applied.currentRound,
              }, { status: 409 });
            }

            const updatedPlan = applied.plan;
            if (!alreadyApproved) {
              sse.publish({ type: "plan.updated", plan: updatedPlan, timestamp: timestamp() });
            }

            let delivery: "t3_thread" | "inbox" | "stored" = "stored";
            let deliveryNote: PlanFeedbackDeliveryNote | undefined;
            if (!alreadyApproved) {
              const idempotencyKey = `approve:v${updatedPlan.version}`;
              const marker = makeFeedbackId(updatedPlan.id, idempotencyKey);
              const approvalBody = formatPlanApprovalMessage(updatedPlan, currentRound, marker);
              const binding = effectiveLatestThreadBinding(updatedPlan);
              const t3ThreadId = extractT3ThreadId(binding);
              let mayHaveSent = false;

              if (t3ThreadId) {
                const outcome = await deliverFeedbackViaT3({
                  t3Local,
                  claims: t3Claims,
                  planId: updatedPlan.id,
                  idempotencyKey,
                  threadId: t3ThreadId,
                  marker,
                  body: approvalBody,
                });
                if (outcome.delivered) {
                  delivery = "t3_thread";
                  reachability.remember(t3ThreadId, true);
                  t3Claims?.drop(marker, updatedPlan.id);
                } else {
                  deliveryNote = outcome.deliveryNote;
                  reachability.remember(t3ThreadId, false);
                  mayHaveSent = Boolean(outcome.mayHaveSent);
                }
              }

              if (delivery === "stored" && !mayHaveSent && binding && inboxBridge) {
                const match = await inboxBridge.findMatchingOpenThread(binding);
                if (match) {
                  try {
                    inboxBridge.sendReply(match, {
                      feedback: approvalBody,
                      idempotencyKey: `planner-approve:${updatedPlan.id}:v${updatedPlan.version}`,
                    });
                    delivery = "inbox";
                    deliveryNote = undefined;
                  } catch {
                    // A closed or handed-off Inbox target cannot receive this approval.
                  }
                }
              }
            }

            const feedbackTarget = deliveryNote
              ? await resolveFeedbackTarget(updatedPlan, { inboxBridge, isT3Reachable: reachability.read })
              : await authoritativeTarget(updatedPlan);

            return Response.json({
              ok: true,
              planId: updatedPlan.id,
              version: updatedPlan.version,
              approved: true,
              delivery,
              ...(deliveryNote ? { deliveryNote } : {}),
              plan: updatedPlan,
              feedbackTarget,
            });
          });
        }
      }

      if (method === "POST" && publishing) {
        const body = await readBody(req);
        if (body instanceof Response) return body;
        const input = parseUpsertPlanBody(body);
        if (input instanceof Response) return input;
        return write(async () => {
          const result = await store.publishPlanRound(input, { isGateOpen: (gateId) => gateHub.isOpen(gateId) })
            .catch((error: unknown) => storeWriteError(error, input.cwd));
          if (result instanceof Response) return result;
          if (!result.ok) {
            const { ok: _ok, status, ...failureBody } = result;
            return Response.json(failureBody, { status });
          }
          const { plan, round, isNewVersion, replayed } = result;
          const localHost = getLocalName?.() || "asis.localhost";
          const activeClients = sse.clientCount();
          if (isNewVersion) sse.publish({ type: "plan.upserted", plan, isNewVersion, timestamp: timestamp() });
          const { content: _content, ...roundMeta } = round;
          return Response.json({
            ok: true,
            planId: plan.id,
            projectId: plan.projectId,
            projectName: plan.projectName,
            version: round.version,
            isNewVersion,
            ...(replayed ? { replayed: true } : {}),
            appliedFeedbackRef: round.appliedFeedbackRef ?? null,
            feedbackRound: round.feedbackRound ?? null,
            activeClients,
            plan,
            round: roundMeta,
            url: `http://${localHost}:${port}/?plan=${encodeURIComponent(plan.id)}`,
          }, { status: isNewVersion ? 201 : 200 });
        });
      }

      if (opening) {
        const body = await readBody(req);
        if (body instanceof Response) return body;
        const input = parseUpsertPlanBody(body);
        if (input instanceof Response) return input;
        return write(async () => {
          const result = await store.upsertPlanRound(input)
            .catch((error: unknown) => storeWriteError(error, input.cwd));
          if (result instanceof Response) return result;
          const { plan, isNewVersion } = result;
          const gateId = randomBytes(16).toString("hex");
          const activePlan = await store.setActiveGate(plan.id, gateId, "waiting");
          if (!activePlan) return fail("plan_not_found", 404);
          const gate = gateHub.openGate({ planId: plan.id, version: plan.version, agentMeta: plan.agentMeta }, onOrphaned, gateId);
          const localHost = getLocalName?.() || "asis.localhost";
          const activeClients = sse.clientCount();
          const { shouldOpenBrowser, launchId } = tabPresence.claimBrowserLaunch(now());
          sse.publish({ type: "plan.upserted", plan: activePlan, isNewVersion, timestamp: timestamp() });
          sse.publish({ type: "gate.opened", gate, plan: activePlan, timestamp: timestamp() });
          return Response.json({
            gateId: gate.gateId, planId: activePlan.id, projectId: activePlan.projectId,
            projectName: activePlan.projectName, version: activePlan.version, isNewVersion, activeClients, shouldOpenBrowser,
            ...(launchId ? { launchId } : {}),
            url: `http://${localHost}:${port}/?plan=${encodeURIComponent(activePlan.id)}`,
          }, { status: 201 });
        });
      }

      if (waiting) {
        const rawWaitMs = url.searchParams.get("waitMs");
        let waitMs: number | undefined;
        if (rawWaitMs !== null) {
          const parsed = normalizePositiveInt(rawWaitMs);
          if (parsed === undefined) return fail("invalid_wait_ms", 400);
          waitMs = Math.min(parsed, MAX_GATE_WAIT_CHUNK_MS);
        }
        const answer = await gateHub.waitForGate(id, req.signal, onOrphaned, waitMs !== undefined ? { waitMs } : undefined);
        if (answer.ok && "pending" in answer) {
          return Response.json(
            { pending: true, gateId: answer.gateId, planId: answer.planId, version: answer.version },
            { headers: { "Cache-Control": "no-store" } },
          );
        }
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
        const answer = await write(() => gateHub.resolveGate(
          id, { approved, expectedVersion, feedback, annotations }, store, undefined,
          (gate, plan) => sse.publish({ type: "gate.resolved", gate, plan, timestamp: timestamp() }),
        ));
        if (!answer.ok) {
          if (answer.error === "version_conflict") {
            const { error, expectedVersion, currentVersion, plan, currentRound } = answer;
            return Response.json({ error, expectedVersion, currentVersion, plan, currentRound }, { status: 409 });
          }
          if (answer.error === "gate_superseded") {
            return Response.json({
              error: "gate_superseded",
              status: "superseded",
              expectedVersion: answer.expectedVersion,
              ...(answer.currentVersion !== undefined
                ? { currentVersion: answer.currentVersion, plan: answer.plan, currentRound: answer.currentRound }
                : {}),
            }, { status: 409 });
          }
          if ("gateStatus" in answer) return Response.json({ error: answer.error, status: answer.gateStatus }, { status: 409 });
          return fail(answer.error, answer.status);
        }
        return Response.json({ ok: true, gateId: id, planId: answer.plan.id, version: expectedVersion, approved, plan: answer.plan, feedbackTarget: await authoritativeTarget(answer.plan) });
      }

      return fail("not_found", 404);
    },
  };
}
