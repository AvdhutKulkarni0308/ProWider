import { connection, NextRequest } from "next/server";
import prisma from "@/lib/prisma";
import {
  subscribeToDashboardEvents,
  type DashboardEvent,
} from "@/lib/event-bus";

const DB_POLL_INTERVAL_MS = 2000;
const HEARTBEAT_INTERVAL_MS = 15000;

/**
 * Computes a lightweight change token from latest document timestamps and counts
 * so SSE clients receive live updates even across separate server processes or restarts.
 */
async function computeDbChangeToken(): Promise<string> {
  const [
    leadCount,
    assignmentCount,
    latestLead,
    latestProvider,
    latestNotif,
    latestPayment,
  ] = await Promise.all([
    prisma.lead.count(),
    prisma.leadAssignment.count(),
    prisma.lead.findFirst({
      orderBy: { updatedAt: "desc" },
      select: { id: true, updatedAt: true },
    }),
    prisma.provider.findFirst({
      orderBy: { updatedAt: "desc" },
      select: { id: true, updatedAt: true },
    }),
    prisma.notificationLog.findFirst({
      orderBy: { updatedAt: "desc" },
      select: { id: true, updatedAt: true },
    }),
    prisma.payment.findFirst({
      orderBy: { updatedAt: "desc" },
      select: { id: true, updatedAt: true },
    }),
  ]);

  return [
    leadCount,
    assignmentCount,
    latestLead?.id ?? "",
    latestLead?.updatedAt.getTime() ?? 0,
    latestProvider?.id ?? 0,
    latestProvider?.updatedAt.getTime() ?? 0,
    latestNotif?.id ?? "",
    latestNotif?.updatedAt.getTime() ?? 0,
    latestPayment?.id ?? "",
    latestPayment?.updatedAt.getTime() ?? 0,
  ].join(":");
}

function formatSseMessage(eventName: string, data: unknown): string {
  return `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * GET /api/events
 * Real-time Server-Sent Events stream combining the in-process EventEmitter bus
 * with a lightweight 2s DB change-token check for cross-process reliability.
 */
export async function GET(request: NextRequest) {
  await connection();

  const encoder = new TextEncoder();
  let lastToken = "";
  try {
    lastToken = await computeDbChangeToken();
  } catch (err) {
    console.error("[GET /api/events] Initial token check error:", err);
  }

  let closed = false;
  let unsubscribeBus: (() => void) | null = null;
  let dbPollTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let lastInProcessEventAt = 0;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (unsubscribeBus) {
          unsubscribeBus();
          unsubscribeBus = null;
        }
        if (dbPollTimer) {
          clearInterval(dbPollTimer);
          dbPollTimer = null;
        }
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
      };

      const send = (eventName: string, payload: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(formatSseMessage(eventName, payload)));
        } catch {
          cleanup();
        }
      };

      request.signal.addEventListener("abort", cleanup, { once: true });

      // Notify client that the SSE connection is established
      send("connected", {
        type: "connected",
        timestamp: new Date().toISOString(),
      });

      // 1) In-process immediate event bus
      unsubscribeBus = subscribeToDashboardEvents((event: DashboardEvent) => {
        lastInProcessEventAt = Date.now();
        send(event.type, event);
        // Sync DB token after an in-process event so the 2s poll does not echo it
        void computeDbChangeToken()
          .then((token) => {
            if (!closed) lastToken = token;
          })
          .catch(() => {});
      });

      // 2) Cross-process 2s lightweight DB change-token check
      let polling = false;
      dbPollTimer = setInterval(() => {
        if (closed || polling) return;
        polling = true;
        void computeDbChangeToken()
          .then((nextToken) => {
            if (closed) return;
            if (lastToken && nextToken !== lastToken) {
              lastToken = nextToken;
              // Skip if an in-process event was just pushed within the last 500ms
              if (Date.now() - lastInProcessEventAt > 500) {
                send("dashboard_update", {
                  type: "dashboard_update",
                  timestamp: new Date().toISOString(),
                  source: "db-sync",
                });
              }
            } else if (!lastToken) {
              lastToken = nextToken;
            }
          })
          .catch((err) => {
            console.error("[GET /api/events] DB poll error:", err);
          })
          .finally(() => {
            polling = false;
          });
      }, DB_POLL_INTERVAL_MS);

      // 3) Keepalive heartbeat
      heartbeatTimer = setInterval(() => {
        send("ping", {
          type: "ping",
          timestamp: new Date().toISOString(),
        });
      }, HEARTBEAT_INTERVAL_MS);
    },
    cancel() {
      closed = true;
      if (unsubscribeBus) {
        unsubscribeBus();
        unsubscribeBus = null;
      }
      if (dbPollTimer) {
        clearInterval(dbPollTimer);
        dbPollTimer = null;
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
