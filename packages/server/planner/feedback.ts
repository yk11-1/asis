import { createHash } from "node:crypto";
import { join } from "node:path";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { createT3Claims, type T3Claims, type T3Local } from "../inbox-t3-local.ts";
import { effectiveLatestThreadBinding } from "./identity.ts";
import type {
  PlanFeedbackDeliveryNote,
  PlanFeedbackRecord,
  PlanFeedbackTarget,
  PlanRecord,
  PlanRoundRecord,
} from "./types.ts";

export type PlannerT3LocalLike = Pick<T3Local, "running" | "send"> &
  Partial<Pick<T3Local, "installed" | "read" | "has">>;

const T3_REACHABILITY_TTL_MS = 30_000;
const T3_REACHABILITY_MAX_ENTRIES = 256;

export function createT3ReachabilityCache(
  t3Local: PlannerT3LocalLike | undefined,
  probeTimeoutMs = 20,
  now = Date.now,
  maxEntries = T3_REACHABILITY_MAX_ENTRIES,
) {
  const cap = Math.max(1, maxEntries);
  const cache = new Map<string, { reachable: boolean; expiresAt: number }>();
  const inFlight = new Map<string, Promise<boolean>>();
  let stopped = false;

  const pruneExpired = (currentTime: number) => {
    for (const [id, entry] of cache) {
      if (currentTime >= entry.expiresAt) cache.delete(id);
    }
  };

  const remember = (threadId: string, reachable: boolean) => {
    if (stopped) return;
    const currentTime = now();
    pruneExpired(currentTime);
    cache.delete(threadId);
    cache.set(threadId, { reachable, expiresAt: currentTime + T3_REACHABILITY_TTL_MS });
    while (cache.size > cap) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  };

  return {
    async read(threadId: string, authoritative = false): Promise<boolean> {
      if (stopped) return false;
      const currentTime = now();
      const cached = cache.get(threadId);
      if (cached && currentTime >= cached.expiresAt) {
        cache.delete(threadId);
      } else if (!authoritative && cached) {
        cache.delete(threadId);
        cache.set(threadId, cached);
        return cached.reachable;
      }
      if (cache.size >= cap) pruneExpired(currentTime);
      if (!t3Local?.running()) return false;
      const has = t3Local.has;
      if (!has) return true;

      let probe = inFlight.get(threadId);
      if (!probe) {
        const entryBeforeProbe = cache.get(threadId);
        probe = Promise.resolve()
          .then(() => has.call(t3Local, threadId))
          .catch(() => false)
          .then((reachable) => {
            // An authoritative delivery failure can supersede an older probe.
            if (cache.get(threadId) === entryBeforeProbe) remember(threadId, reachable);
            inFlight.delete(threadId);
            return stopped ? false : cache.get(threadId)?.reachable ?? reachable;
          });
        inFlight.set(threadId, probe);
      }
      if (authoritative) return probe;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        // T3 is running. While the probe is pending, keep the destination usable.
        return await Promise.race([
          probe,
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => {
              const latest = cache.get(threadId);
              resolve(!stopped && (latest && now() < latest.expiresAt ? latest.reachable : true));
            }, probeTimeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    remember,
    size() {
      return cache.size;
    },
    stop() {
      stopped = true;
      cache.clear();
      inFlight.clear();
    },
  };
}

export interface PlannerInboxThreadMatch {
  inboxThreadId: string;
  targetMessageId: string;
  label: string;
  session: string | null;
  host: string | null;
  wakes: boolean;
}

export interface PlannerInboxBridgeLike {
  findMatchingOpenThread(binding: string): Promise<PlannerInboxThreadMatch | null>;
  sendReply(
    match: PlannerInboxThreadMatch,
    input: { feedback: string; idempotencyKey: string },
  ): { messageId: string; replayed: boolean };
}

const T3_THREAD_GONE_RE = /^Thread .+ (?:was not found|is no longer available)\.?$|\b(?:thread.+not found|no longer available)\b/i;

export function extractT3ThreadId(binding: string | null): string | null {
  if (!binding || !binding.startsWith("t3:")) return null;
  const threadId = binding.slice(3).trim();
  return threadId.length > 0 ? threadId : null;
}

export function formatT3ThreadLabel(threadId: string): string {
  const short = threadId.length > 32 ? `${threadId.slice(0, 32)}…` : threadId;
  return `T3 · ${short}`;
}

export function makeFeedbackId(planId: string, idempotencyKey: string): string {
  return `pfb_${createHash("sha256").update(`${planId}\0${idempotencyKey}`).digest("hex").slice(0, 20)}`;
}

function summarizeAnnotation(annotation: unknown, index: number): string {
  if (typeof annotation === "string") {
    const trimmed = annotation.trim();
    return `${index + 1}. ${trimmed || "(empty annotation)"}`;
  }
  if (annotation && typeof annotation === "object" && !Array.isArray(annotation)) {
    const record = annotation as Record<string, unknown>;
    const kind = typeof record.type === "string" && record.type.trim() ? `[${record.type.trim()}] ` : "";
    const comment = [record.text, record.comment, record.note, record.message]
      .find((value): value is string => typeof value === "string" && value.trim().length > 0)?.trim();
    const target = [record.originalText, record.selectedText, record.quote]
      .find((value): value is string => typeof value === "string" && value.trim().length > 0)?.trim();
    if (comment && target) {
      const clippedTarget = target.length > 120 ? `${target.slice(0, 120)}…` : target;
      return `${index + 1}. ${kind}"${clippedTarget.replace(/[\r\n]+/g, " ")}" — ${comment}`;
    }
    if (comment) return `${index + 1}. ${kind}${comment}`;
    if (target) {
      const clippedTarget = target.length > 160 ? `${target.slice(0, 160)}…` : target;
      return `${index + 1}. ${kind}"${clippedTarget.replace(/[\r\n]+/g, " ")}"`;
    }
  }
  try {
    const raw = JSON.stringify(annotation);
    return `${index + 1}. ${raw.length > 240 ? `${raw.slice(0, 240)}…` : raw}`;
  } catch {
    return `${index + 1}. [annotation]`;
  }
}

function quoteShellArg(arg: string): string {
  return /^[A-Za-z0-9._/:=-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function formatPlanApprovalMessage(
  plan: Pick<PlanRecord, "id" | "title"> & Partial<Pick<PlanRecord, "relativePath">>,
  round: Pick<PlanRoundRecord, "version">,
  marker?: string,
): string {
  const safeTitle = plan.title.replace(/[\r\n]+/g, " ").trim() || "Untitled plan";
  const pathInfo = plan.relativePath ? ` (${plan.relativePath})` : "";
  const markerSuffix = marker ? ` (${marker})` : "";
  return [
    `[Asis Approval · Plan "${safeTitle}" · ${plan.id} · v${round.version}]${markerSuffix}`,
    `Plan approved (v${round.version})${pathInfo}. Proceed with the implementation.`,
  ].join("\n\n");
}

export function formatPlanFeedbackMessage(input: {
  plan: Pick<PlanRecord, "id" | "title"> & Partial<Pick<PlanRecord, "relativePath">>;
  version: number;
  feedback?: string;
  annotations?: unknown[];
  marker: string;
}): string {
  const safeTitle = input.plan.title.replace(/[\r\n]+/g, " ").trim() || "Untitled plan";
  const header = `[Asis Feedback · Plan "${safeTitle}" · ${input.plan.id} · v${input.version}] (${input.marker})`;
  const sections = [header];
  const trimmed = input.feedback?.trim();
  if (trimmed) sections.push(trimmed);
  if (input.annotations && input.annotations.length > 0) {
    const lines = input.annotations.map((item, index) => summarizeAnnotation(item, index));
    sections.push(`Annotations (${input.annotations.length}):\n${lines.join("\n")}`);
  }
  sections.push(
    [
      "[Asis Response Contract]",
      `Unless the feedback explicitly requests only a chat reply, revise snapshot v${input.version} and publish it to the same plan. Preserve unchanged Markdown and do not edit the original file. Use a disposable copy, then send its contents through stdin so the original path and ownership stay intact:`,
      `  revision=$(mktemp)`,
      `  asis plan snapshot ${quoteShellArg(input.plan.id)} --version ${input.version} > "$revision"`,
      `Edit "$revision" to address the feedback, preserving all unaffected Markdown. Then run:`,
      `  asis plan publish - --plan ${quoteShellArg(input.plan.id)} --base-version ${input.version} --applied-feedback ${quoteShellArg(input.marker)} < "$revision"`,
      `  rm "$revision"`,
      `Publication is non-blocking. If the base is stale or a gate remains active, the command rejects the revision without changing the gate; inspect the current plan and resolve the conflict before retrying.`,
    ].join("\n"),
  );
  return sections.join("\n\n");
}

function normalizeHost(host: string): string {
  const lower = host.trim().toLowerCase();
  if (lower === "claude" || lower === "claude-code") return "claude-code";
  if (lower === "t3" || lower === "t3-code") return "t3";
  if (lower === "qwen" || lower === "qwen-code") return "qwen";
  return lower;
}

function ownsBinding(binding: string, owner: { host: string | null; session: string }): boolean {
  if (owner.session === binding) return true;
  const prefix = /^([a-z0-9][a-z0-9._-]{0,31}):(.+)$/i.exec(binding);
  return !!prefix && !!owner.host && normalizeHost(prefix[1]!) === normalizeHost(owner.host) &&
    owner.session === prefix[2];
}

export function createPlannerInboxBridge(
  inboxStore: Pick<InboxStore, "thread" | "listRows" | "threadOwner" | "sendReply">,
  sessionWakes: (host: string | null, session: string | null) => Promise<boolean>,
): PlannerInboxBridgeLike {
  const describe = async (thread: NonNullable<ReturnType<typeof inboxStore.thread>>) => {
    const owner = inboxStore.threadOwner(thread.thread_id);
    const target = thread.messages.slice().reverse().find((msg) => owner && (
      (msg.author.kind === "agent" && msg.author.session === owner.session &&
        (msg.author.host ?? null) === owner.host) ||
      (msg.author.kind === "person" && msg.to?.session === owner.session && msg.to.host === owner.host)
    ));
    if (owner && !owner.host && !target) return null;
    return {
      inboxThreadId: thread.thread_id,
      targetMessageId: (target ?? thread.messages[0])?.id ?? thread.thread_id,
      label: thread.subject || thread.thread_name || thread.thread_id,
      session: owner?.session ?? null,
      host: owner?.host ?? null,
      wakes: await sessionWakes(owner?.host ?? null, owner?.session ?? null),
    };
  };

  return {
    async findMatchingOpenThread(binding: string): Promise<PlannerInboxThreadMatch | null> {
      const direct = inboxStore.thread(binding.startsWith("inbox:") ? binding.slice(6) : binding);
      if (direct?.resolved_at === null) return describe(direct);
      const rows = inboxStore.listRows().filter((row) => {
        if (row.resolved_at !== null) return false;
        const owner = inboxStore.threadOwner(row.thread_id);
        return owner !== null && ownsBinding(binding, owner);
      });
      if (rows.length !== 1) return null;
      const thread = inboxStore.thread(rows[0]!.thread_id);
      return thread?.resolved_at === null ? describe(thread) : null;
    },

    sendReply(match, { feedback, idempotencyKey }) {
      const thread = inboxStore.thread(match.inboxThreadId);
      const owner = inboxStore.threadOwner(match.inboxThreadId);
      if (!thread || thread.resolved_at !== null ||
          (owner?.host ?? null) !== match.host || (owner?.session ?? null) !== match.session) {
        throw new Error("Inbox feedback target changed");
      }
      const key = idempotencyKey.trim();
      const previous = thread.messages.find((msg) => msg.author.kind === "person" && msg.idempotency_key === key);
      if (previous) {
        // Inbox trims its key. Distinct planner keys that collide there must
        // not report someone else's reply as their own.
        const marker = /\(pfb_[0-9a-f]+\)$/.exec(feedback.split("\n", 1)[0]!)?.[0];
        if (!marker || !previous.body.includes(marker)) throw new Error("Inbox feedback key collision");
        return { messageId: previous.id, replayed: true };
      }
      const result = inboxStore.sendReply(match.targetMessageId, {
        // Inbox replies with words also tag added sessions. Planner feedback is for this owner.
        feedback,
        ...(match.host && match.session ? { to: { host: match.host, session: match.session } } : {}),
        idempotency_key: idempotencyKey,
      });
      return {
        messageId: result.reply.id,
        replayed: result.replayed,
      };
    },
  };
}

export async function resolveFeedbackTarget(
  plan: PlanRecord,
  deps: {
    inboxBridge?: PlannerInboxBridgeLike;
    isT3Reachable: (threadId: string) => Promise<boolean>;
  },
): Promise<PlanFeedbackTarget> {
  if (plan.activeGateId !== null) {
    return { kind: "gate", gateId: plan.activeGateId, version: plan.version };
  }
  const binding = effectiveLatestThreadBinding(plan);
  const t3ThreadId = extractT3ThreadId(binding);
  if (t3ThreadId) {
    return {
      kind: "t3_thread",
      threadId: t3ThreadId,
      label: formatT3ThreadLabel(t3ThreadId),
      reachable: await deps.isT3Reachable(t3ThreadId),
    };
  }
  if (binding && deps.inboxBridge) {
    const match = await deps.inboxBridge.findMatchingOpenThread(binding);
    if (match) {
      return {
        kind: "inbox",
        inboxThreadId: match.inboxThreadId,
        label: match.label,
        session: match.session,
        host: match.host,
        wakes: match.wakes,
      };
    }
  }
  return { kind: "stored" };
}

export function createPlannerT3Claims(dataDir: string | undefined): T3Claims | null {
  if (!dataDir) return null;
  return createT3Claims(join(dataDir, "planner", "t3-claims"));
}

export async function deliverFeedbackViaT3(input: {
  t3Local?: PlannerT3LocalLike;
  claims: T3Claims | null;
  planId: string;
  idempotencyKey: string;
  threadId: string;
  marker: string;
  body: string;
}): Promise<{ delivered: true } | { delivered: false; deliveryNote: PlanFeedbackDeliveryNote; mayHaveSent?: true }> {
  const { t3Local, claims, planId, idempotencyKey, threadId, marker, body } = input;
  if (!t3Local) return { delivered: false, deliveryNote: "t3_unreachable" };
  const itemId = makeFeedbackId(planId, idempotencyKey);
  const uncertain = { delivered: false, deliveryNote: "t3_unreachable", mayHaveSent: true } as const;

  // The claim is for the plan and key even if its binding changes. A read
  // can confirm delivery, but a missing marker cannot exclude a late send.
  if (claims?.has(itemId, planId)) {
    const readBack = t3Local.running() ? await t3Local.read?.(threadId, marker) : undefined;
    return readBack === "present" ? { delivered: true } : uncertain;
  }

  if (!t3Local.running()) return { delivered: false, deliveryNote: "t3_unreachable" };
  if (claims && !claims.make(itemId, planId, threadId)) return uncertain;

  const sent = await t3Local.send(threadId, body).catch(() => null);
  if (!sent) return uncertain;
  if ("sent" in sent) return { delivered: true };
  if ("notRunning" in sent) {
    claims?.drop(itemId, planId);
    return { delivered: false, deliveryNote: "t3_unreachable" };
  }
  if (T3_THREAD_GONE_RE.test(sent.unknown)) {
    claims?.drop(itemId, planId);
    return { delivered: false, deliveryNote: "t3_thread_gone" };
  }
  return uncertain;
}

export function buildFeedbackResponsePayload(
  record: PlanFeedbackRecord,
  plan: PlanRecord,
  feedbackTarget: PlanFeedbackTarget,
  replayed: boolean,
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    ok: true,
    delivery: record.delivery,
    persistedFeedbackId: record.id,
    planId: plan.id,
    version: record.version,
    plan,
    feedbackTarget,
    ...(replayed ? { replayed: true } : {}),
  };
  if (record.delivery === "gate") {
    return { ...base, gateId: record.gateId };
  }
  if (record.delivery === "t3_thread") {
    return { ...base, threadId: record.threadId, label: record.label };
  }
  if (record.delivery === "inbox") {
    return {
      ...base,
      inboxThreadId: record.inboxThreadId,
      messageId: record.messageId,
      label: record.label,
      wakes: Boolean(record.wakes),
    };
  }
  return {
    ...base,
    ...(record.deliveryNote ? { deliveryNote: record.deliveryNote } : {}),
  };
}
