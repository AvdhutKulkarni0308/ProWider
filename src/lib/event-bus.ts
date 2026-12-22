import { EventEmitter } from "node:events";

export type DashboardEventType =
  | "lead_distributed"
  | "lead_pending"
  | "quota_updated"
  | "provider_updated"
  | "notification_updated";

export interface DashboardEvent {
  type: DashboardEventType;
  timestamp: string;
  leadId?: string;
  providerId?: number;
  providerIds?: number[];
  serviceId?: number;
  message?: string;
  meta?: Record<string, unknown>;
}

export type DashboardEventPayload = Omit<DashboardEvent, "type" | "timestamp">;

export const DASHBOARD_EVENT_CHANNEL = "dashboard:event";

declare global {
  var __prowiderEmitter: EventEmitter | undefined;
}

/**
 * Returns the process-wide singleton EventEmitter stored on globalThis.__prowiderEmitter
 * so Next.js route handlers and SSE streams share a single pub/sub bus.
 */
export function getEventBus(): EventEmitter {
  if (!globalThis.__prowiderEmitter) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(100);
    globalThis.__prowiderEmitter = emitter;
  }
  return globalThis.__prowiderEmitter;
}

/**
 * Publishes a typed dashboard event to all active SSE subscribers.
 */
export function publishDashboardEvent(
  type: DashboardEventType,
  data: DashboardEventPayload = {},
): DashboardEvent {
  const event: DashboardEvent = {
    type,
    timestamp: new Date().toISOString(),
    ...data,
  };

  getEventBus().emit(DASHBOARD_EVENT_CHANNEL, event);
  return event;
}

/**
 * Subscribes a listener to dashboard events and returns an unsubscribe cleanup function.
 */
export function subscribeToDashboardEvents(
  listener: (event: DashboardEvent) => void,
): () => void {
  const bus = getEventBus();
  bus.on(DASHBOARD_EVENT_CHANNEL, listener);
  return () => {
    bus.off(DASHBOARD_EVENT_CHANNEL, listener);
  };
}
