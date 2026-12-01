import type { PlannerEvent } from "./types.ts";

interface SseClient {
  send(frame: Uint8Array): void;
  close(): void;
}

export interface SseResponseOptions {
  onConnect?: () => void;
  onDisconnect?: () => void;
}

export function createPlannerSseHub({ heartbeatMs = 15_000 } = {}) {
  const clients = new Set<SseClient>();
  const encoder = new TextEncoder();
  const frame = (type: string, payload: unknown) => encoder.encode(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`);

  return {
    createResponse(req: Request, options?: SseResponseOptions): Response {
      let close = () => {};
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          if (req.signal.aborted) {
            controller.close();
            return;
          }

          let closed = false;
          let registered = false;
          let timer: ReturnType<typeof setInterval> | undefined;
          close = () => {
            if (closed) return;
            closed = true;
            clearInterval(timer);
            clients.delete(client);
            req.signal.removeEventListener("abort", close);
            if (registered) {
              registered = false;
              options?.onDisconnect?.();
            }
            try { controller.close(); } catch { /* The reader already cancelled. */ }
          };
          const client: SseClient = {
            close,
            send(bytes) {
              if (closed) return;
              // Bound the queue for a reader that stopped consuming.
              if (controller.desiredSize !== null && controller.desiredSize <= 0) {
                close();
                return;
              }
              try { controller.enqueue(bytes); } catch { close(); }
            },
          };
          client.send(frame("ready", { ok: true, plannerVersion: 1, timestamp: new Date().toISOString() }));
          if (closed) return;
          clients.add(client);
          registered = true;
          options?.onConnect?.();
          timer = setInterval(() => {
            client.send(frame("heartbeat", { type: "heartbeat", timestamp: new Date().toISOString() }));
          }, heartbeatMs);
          timer.unref?.();
          req.signal.addEventListener("abort", close, { once: true });
        },
        cancel() { close(); },
      }, new ByteLengthQueuingStrategy({ highWaterMark: 1024 * 1024 }));
      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        },
      });
    },

    publish(event: PlannerEvent): void {
      const bytes = frame(event.type, event);
      for (const client of clients) client.send(bytes);
    },

    clientCount: () => clients.size,

    closeAll(): void {
      for (const client of [...clients]) client.close();
    },
  };
}
