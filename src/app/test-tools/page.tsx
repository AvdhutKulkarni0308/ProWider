"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  Ban,
  Check,
  CircleCheck,
  CircleX,
  Clock,
  CreditCard,
  Info,
  KeyRound,
  LoaderCircle,
  Lock,
  LockOpen,
  LogOut,
  Mail,
  Power,
  PowerOff,
  RefreshCw,
  Server,
  ShieldCheck,
  ShieldExclamationPoint,
  Terminal,
  Users,
  Webhook,
  Zap,
} from "lucide-react";

type SubscriptionStatus = "ACTIVE" | "PENDING" | "INACTIVE";
type PaymentStatus = "PENDING" | "SUCCEEDED" | "FAILED";
type WebhookProcessStatus =
  | "PROCESSED"
  | "FAILED_PAYMENT"
  | "REJECTED_INVALID_SIG"
  | "REJECTED_DUPLICATE";

interface ProviderRow {
  id: number;
  name: string;
  email: string;
  monthlyQuota: number;
  remainingQuota: number;
  isActive: boolean;
  subscriptionStatus: SubscriptionStatus;
  simulateEmailFail: boolean;
  servicesOffered?: number[];
  services?: Array<{ serviceId: number }>;
}

interface PendingLeadRow {
  id: string;
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceId: number;
  description: string;
  pendingReason: string | null;
  createdAt: string;
  serviceName?: string;
  service?: { name: string } | null;
}

interface FailedNotificationRow {
  id: string;
  leadAssignmentId: string;
  providerId: number;
  recipientEmail: string;
  status: string;
  attempts: number;
  lastError: string | null;
  lastAttemptAt: string | null;
  createdAt: string;
  providerName?: string;
  provider?: { name: string } | null;
  leadAssignment?: {
    lead?: {
      customerName: string;
      serviceId: number;
    } | null;
  } | null;
}

interface PaymentRow {
  id: string;
  orderId: string;
  providerId: number;
  amount: number;
  currency: string;
  status: PaymentStatus;
  createdAt: string;
  updatedAt: string;
  providerName?: string;
  provider?: { name: string } | null;
}

interface WebhookEventRow {
  id: string;
  eventId: string;
  orderId: string | null;
  paymentId: string | null;
  eventType: string;
  status: WebhookProcessStatus;
  reason: string | null;
  payload: unknown;
  receivedAt: string;
}

interface TestToolsState {
  providers: ProviderRow[];
  pendingLeads: PendingLeadRow[];
  failedNotifications: FailedNotificationRow[];
  payments: PaymentRow[];
  webhookEvents: WebhookEventRow[];
}

interface ExecutionResult {
  id: string;
  action: string;
  method: string;
  endpoint: string;
  status: number;
  ok: boolean;
  durationMs: number;
  timestamp: string;
  data: unknown;
}

const EMPTY_STATE: TestToolsState = {
  providers: [],
  pendingLeads: [],
  failedNotifications: [],
  payments: [],
  webhookEvents: [],
};

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function normalizeStateResponse(raw: unknown): TestToolsState {
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const providers = Array.isArray(obj.providers)
    ? (obj.providers as ProviderRow[])
    : [];
  const pendingLeads = Array.isArray(obj.pendingLeads)
    ? (obj.pendingLeads as PendingLeadRow[])
    : Array.isArray(obj.pendingAllocations)
      ? (obj.pendingAllocations as PendingLeadRow[])
      : [];
  const failedNotifications = Array.isArray(obj.failedNotifications)
    ? (obj.failedNotifications as FailedNotificationRow[])
    : [];
  const payments = Array.isArray(obj.payments)
    ? (obj.payments as PaymentRow[])
    : Array.isArray(obj.paymentHistory)
      ? (obj.paymentHistory as PaymentRow[])
      : [];
  const webhookEvents = Array.isArray(obj.webhookEvents)
    ? (obj.webhookEvents as WebhookEventRow[])
    : Array.isArray(obj.webhooks)
      ? (obj.webhooks as WebhookEventRow[])
      : [];

  return {
    providers,
    pendingLeads,
    failedNotifications,
    payments,
    webhookEvents,
  };
}

function extractOrderId(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.orderId === "string" && obj.orderId.trim()) {
    return obj.orderId;
  }
  if (obj.payment && typeof obj.payment === "object") {
    const payment = obj.payment as Record<string, unknown>;
    if (typeof payment.orderId === "string" && payment.orderId.trim()) {
      return payment.orderId;
    }
  }
  return null;
}

function extractEventId(raw: unknown): string | null {
  if (!raw || typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.eventId === "string" && obj.eventId.trim()) {
      return obj.eventId;
    }
    if (obj.webhookEvent && typeof obj.webhookEvent === "object") {
      const evt = obj.webhookEvent as Record<string, unknown>;
      if (typeof evt.eventId === "string" && evt.eventId.trim()) {
        return evt.eventId;
      }
    }
    if (obj.response && typeof obj.response === "object") {
      const resp = obj.response as Record<string, unknown>;
      if (typeof resp.eventId === "string" && resp.eventId.trim()) {
        return resp.eventId;
      }
    }
    if (obj.payload && typeof obj.payload === "object") {
      const payload = obj.payload as Record<string, unknown>;
      if (typeof payload.eventId === "string" && payload.eventId.trim()) {
        return payload.eventId;
      }
    }
  }
  return null;
}

function subscriptionBadgeClasses(status: SubscriptionStatus): string {
  switch (status) {
    case "ACTIVE":
      return "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70";
    case "PENDING":
      return "bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70";
    default:
      return "bg-zinc-100 text-zinc-700 ring-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-700";
  }
}

function paymentBadgeClasses(status: PaymentStatus): string {
  switch (status) {
    case "SUCCEEDED":
      return "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70";
    case "PENDING":
      return "bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70";
    case "FAILED":
      return "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/70";
  }
}

function webhookStatusBadgeClasses(status: WebhookProcessStatus): string {
  switch (status) {
    case "PROCESSED":
      return "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70";
    case "FAILED_PAYMENT":
      return "bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70";
    case "REJECTED_DUPLICATE":
      return "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:ring-sky-800/70";
    case "REJECTED_INVALID_SIG":
      return "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/70";
  }
}

function httpStatusBadgeClasses(status: number): string {
  if (status >= 200 && status < 300) {
    return "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70";
  }
  if (status >= 400 && status < 500) {
    return "bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800/70";
  }
  return "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/70";
}

export default function TestToolsPage() {
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);

  const [passcode, setPasscode] = useState("");
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [state, setState] = useState<TestToolsState>(EMPTY_STATE);
  const [loadingState, setLoadingState] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);

  const [leadServiceId, setLeadServiceId] = useState<number>(1);
  const [selectedProviderId, setSelectedProviderId] = useState<number>(1);
  const [activeOrderId, setActiveOrderId] = useState<string>("");
  const [lastEventId, setLastEventId] = useState<string>("");

  const [results, setResults] = useState<ExecutionResult[]>([]);
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);

  const recordResult = useCallback((result: Omit<ExecutionResult, "id">) => {
    const entry: ExecutionResult = {
      ...result,
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    };
    setResults((prev) => [entry, ...prev].slice(0, 20));
    setSelectedResultId(entry.id);
  }, []);

  const fetchState = useCallback(
    async (recordInPanel = false) => {
      setLoadingState(true);
      const started = performance.now();
      try {
        const res = await fetch("/api/test-tools/state", {
          method: "GET",
          cache: "no-store",
        });
        const durationMs = Math.round(performance.now() - started);
        const text = await res.text();
        let data: unknown = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = { raw: text };
        }

        if (res.status === 401) {
          setAuthenticated(false);
          setState(EMPTY_STATE);
          return;
        }

        if (res.ok) {
          const normalized = normalizeStateResponse(data);
          setState(normalized);
          setLastUpdated(new Date().toLocaleTimeString());

          if (!activeOrderId) {
            const latestPending = normalized.payments.find(
              (p) => p.status === "PENDING",
            );
            if (latestPending) {
              setActiveOrderId(latestPending.orderId);
            }
          }
          if (!lastEventId && normalized.webhookEvents.length > 0) {
            setLastEventId(normalized.webhookEvents[0].eventId);
          }
        }

        if (recordInPanel) {
          recordResult({
            action: "Refresh State",
            method: "GET",
            endpoint: "/api/test-tools/state",
            status: res.status,
            ok: res.ok,
            durationMs,
            timestamp: new Date().toLocaleTimeString(),
            data,
          });
        }
      } catch (err) {
        if (recordInPanel) {
          recordResult({
            action: "Refresh State",
            method: "GET",
            endpoint: "/api/test-tools/state",
            status: 0,
            ok: false,
            durationMs: Math.round(performance.now() - started),
            timestamp: new Date().toLocaleTimeString(),
            data: {
              error: err instanceof Error ? err.message : "Network error",
            },
          });
        }
      } finally {
        setLoadingState(false);
      }
    },
    [activeOrderId, lastEventId, recordResult],
  );

  useEffect(() => {
    let cancelled = false;
    async function checkAuth() {
      try {
        const res = await fetch("/api/test-tools/auth", {
          method: "GET",
          cache: "no-store",
        });
        const data = (await res.json().catch(() => ({}))) as {
          authenticated?: boolean;
        };
        if (cancelled) return;
        const isAuthed = res.ok && Boolean(data.authenticated);
        setAuthenticated(isAuthed);
        setAuthChecked(true);
        if (isAuthed) {
          void fetchState(false);
        }
      } catch {
        if (!cancelled) {
          setAuthenticated(false);
          setAuthChecked(true);
        }
      }
    }
    void checkAuth();
    return () => {
      cancelled = true;
    };
  }, [fetchState]);

  const executeAction = useCallback(
    async ({
      key,
      action,
      endpoint,
      method = "POST",
      body,
      refreshAfter = true,
    }: {
      key: string;
      action: string;
      endpoint: string;
      method?: string;
      body?: unknown;
      refreshAfter?: boolean;
    }): Promise<{ status: number; ok: boolean; data: unknown } | null> => {
      setBusyKey(key);
      const started = performance.now();
      try {
        const res = await fetch(endpoint, {
          method,
          headers:
            body !== undefined
              ? { "Content-Type": "application/json" }
              : undefined,
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const durationMs = Math.round(performance.now() - started);
        const text = await res.text();
        let data: unknown = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = { raw: text };
        }

        recordResult({
          action,
          method,
          endpoint,
          status: res.status,
          ok: res.ok,
          durationMs,
          timestamp: new Date().toLocaleTimeString(),
          data,
        });

        if (res.status === 401) {
          setAuthenticated(false);
          setState(EMPTY_STATE);
          return { status: res.status, ok: false, data };
        }

        if (refreshAfter) {
          await fetchState(false);
        }

        return { status: res.status, ok: res.ok, data };
      } catch (err) {
        const durationMs = Math.round(performance.now() - started);
        const errorData = {
          error: err instanceof Error ? err.message : "Request failed",
        };
        recordResult({
          action,
          method,
          endpoint,
          status: 0,
          ok: false,
          durationMs,
          timestamp: new Date().toLocaleTimeString(),
          data: errorData,
        });
        return null;
      } finally {
        setBusyKey(null);
      }
    },
    [fetchState, recordResult],
  );

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passcode.trim()) {
      setAuthError("Please enter the passcode.");
      return;
    }
    setAuthSubmitting(true);
    setAuthError(null);
    try {
      const res = await fetch("/api/test-tools/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        authenticated?: boolean;
        error?: string;
        message?: string;
      };
      if (!res.ok || data.authenticated === false) {
        setAuthError(
          data.error || data.message || "Invalid passcode. Access denied.",
        );
        return;
      }
      setPasscode("");
      setAuthenticated(true);
      await fetchState(false);
    } catch {
      setAuthError("Unable to reach authentication endpoint.");
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    setBusyKey("logout");
    try {
      await fetch("/api/test-tools/auth", { method: "DELETE" });
    } finally {
      setAuthenticated(false);
      setState(EMPTY_STATE);
      setResults([]);
      setSelectedResultId(null);
      setBusyKey(null);
    }
  };

  const handleSimulateLeads = async (
    mode: "single" | "concurrent" | "duplicate",
    count: number,
    label: string,
  ) => {
    await executeAction({
      key: `leads-${mode}-${count}`,
      action: label,
      endpoint: "/api/test-tools/simulate-leads",
      body: {
        mode,
        count,
        serviceId: leadServiceId,
      },
    });
  };

  const handleCreatePendingSubscription = async () => {
    const res = await executeAction({
      key: "create-sub",
      action: `Create Pending Subscription (Provider ${selectedProviderId})`,
      endpoint: "/api/subscribe",
      body: {
        providerId: selectedProviderId,
      },
    });
    if (res?.ok) {
      const oid = extractOrderId(res.data);
      if (oid) {
        setActiveOrderId(oid);
      }
    }
  };

  const handleSimulateWebhook = async (
    scenario: "success" | "failed" | "duplicate" | "invalid_signature",
    label: string,
  ) => {
    const payload: Record<string, unknown> = {
      scenario,
      providerId: selectedProviderId,
      orderId: activeOrderId || undefined,
    };
    if (scenario === "duplicate" && lastEventId) {
      payload.eventId = lastEventId;
    }
    const res = await executeAction({
      key: `webhook-${scenario}`,
      action: label,
      endpoint: "/api/test-tools/simulate-webhook",
      body: payload,
    });
    if (res) {
      const evtId = extractEventId(res.data);
      if (evtId) {
        setLastEventId(evtId);
      }
    }
  };

  const handleProviderToggle = async (
    provider: ProviderRow,
    field: "isActive" | "simulateEmailFail",
  ) => {
    const nextVal = !provider[field];
    await executeAction({
      key: `toggle-${provider.id}-${field}`,
      action: `Toggle ${provider.name} ${field} → ${String(nextVal)}`,
      endpoint: "/api/test-tools/provider-toggle",
      body: {
        providerId: provider.id,
        [field]: nextVal,
      },
    });
  };

  const selectedResult = useMemo(
    () => results.find((r) => r.id === selectedResultId) ?? results[0] ?? null,
    [results, selectedResultId],
  );

  const providerOptions = useMemo(() => {
    if (state.providers.length > 0) {
      return [...state.providers].sort((a, b) => a.id - b.id);
    }
    return Array.from({ length: 8 }, (_, idx) => ({
      id: idx + 1,
      name: `Provider ${idx + 1}`,
      email: `provider${idx + 1}@prowider.local`,
      monthlyQuota: 10,
      remainingQuota: 10,
      isActive: true,
      subscriptionStatus: "ACTIVE" as SubscriptionStatus,
      simulateEmailFail: false,
    }));
  }, [state.providers]);

  if (!authChecked) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="flex items-center gap-3 rounded-xl border border-zinc-200 bg-white px-6 py-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <LoaderCircle className="h-5 w-5 animate-spin text-indigo-600" />
          <span className="text-sm font-medium text-zinc-700 dark:text-zinc-200">
            Verifying operations session...
          </span>
        </div>
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="mx-auto flex min-h-[65vh] max-w-md items-center justify-center">
        <div className="w-full rounded-2xl border border-zinc-200 bg-white p-8 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <div className="mb-6 flex flex-col items-center text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 ring-1 ring-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-400 dark:ring-indigo-800/70">
              <Lock className="h-6 w-6" />
            </div>
            <h1 className="text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">
              Operations &amp; Test Tools
            </h1>
            <p className="mt-1.5 text-sm text-zinc-500 dark:text-zinc-400">
              Enter your administrator passcode to unlock lead concurrency tests,
              webhook simulation, and fault-injection controls. PASSWORD = prowider-eval-2026
            </p>
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label
                htmlFor="test-tools-passcode"
                className="mb-1.5 block text-sm font-medium text-zinc-700 dark:text-zinc-300"
              >
                Passcode
              </label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-zinc-400" />
                <input
                  id="test-tools-passcode"
                  type="password"
                  autoComplete="current-password"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="Enter operations passcode"
                  disabled={authSubmitting}
                  className="w-full rounded-lg border border-zinc-300 bg-white py-2.5 pr-3 pl-9 text-sm text-zinc-900 placeholder-zinc-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </div>
            </div>

            {authError && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-300"
              >
                <CircleX className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{authError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={authSubmitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {authSubmitting ? (
                <>
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                  <span>Verifying...</span>
                </>
              ) : (
                <>
                  <LockOpen className="h-4 w-4" />
                  <span>Unlock Test Tools</span>
                </>
              )}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Header Bar */}
      <div className="flex flex-col gap-4 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800 dark:bg-zinc-900">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70">
              <ShieldCheck className="h-3.5 w-3.5" />
              Session Authenticated
            </span>
            {lastUpdated && (
              <span className="inline-flex items-center gap-1 text-xs text-zinc-500 dark:text-zinc-400">
                <Clock className="h-3.5 w-3.5" />
                Synced {lastUpdated}
              </span>
            )}
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">
            Testing &amp; Operations Panel
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Simulate concurrent lead ingestion, test HMAC-SHA256 payment
            webhooks, inject provider/email faults, and recover pending items.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void fetchState(true)}
            disabled={loadingState}
            className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3.5 py-2 text-sm font-medium text-zinc-700 shadow-xs transition-colors hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
          >
            <RefreshCw
              className={`h-4 w-4 ${loadingState ? "animate-spin" : ""}`}
            />
            <span>Refresh State</span>
          </button>

          <button
            type="button"
            onClick={handleLogout}
            disabled={busyKey === "logout"}
            className="inline-flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-sm font-medium text-rose-700 transition-colors hover:bg-rose-100 disabled:opacity-60 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-300 dark:hover:bg-rose-950"
          >
            <LogOut className="h-4 w-4" />
            <span>Logout</span>
          </button>
        </div>
      </div>

      {/* Top Testers Grid: Lead Concurrency + Webhook Simulator */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* 1. Lead & Concurrency Tester */}
        <section className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
                  <Zap className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
                    Lead &amp; Concurrency Tester
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Verify round-robin distribution, row locking &amp; duplicate
                    constraints
                  </p>
                </div>
              </div>
            </div>

            <div className="mt-5">
              <label
                htmlFor="lead-service-select"
                className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400"
              >
                Target Service Type
              </label>
              <select
                id="lead-service-select"
                value={leadServiceId}
                onChange={(e) => setLeadServiceId(Number(e.target.value))}
                className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value={1}>
                  Service 1 (Mandatory: P1 | Pool: P2, P3, P4)
                </option>
                <option value={2}>
                  Service 2 (Mandatory: P5 | Pool: P6, P7, P8)
                </option>
                <option value={3}>
                  Service 3 (Mandatory: P1, P4 | Pool: P2, P3, P5–P8)
                </option>
              </select>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() =>
                  void handleSimulateLeads(
                    "single",
                    1,
                    "Generate 1 Test Lead",
                  )
                }
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {busyKey === "leads-single-1" ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : (
                  <Users className="h-4 w-4" />
                )}
                <span>Generate 1 Test Lead</span>
              </button>

              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() =>
                  void handleSimulateLeads(
                    "concurrent",
                    10,
                    "Generate 10 Simultaneous Leads",
                  )
                }
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-sm font-medium text-indigo-700 transition-colors hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-indigo-800/70 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-950"
              >
                {busyKey === "leads-concurrent-10" ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : (
                  <Activity className="h-4 w-4" />
                )}
                <span>Generate 10 Simultaneous Leads</span>
              </button>

              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() =>
                  void handleSimulateLeads(
                    "concurrent",
                    20,
                    "Generate 20 Simultaneous Leads",
                  )
                }
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2.5 text-sm font-medium text-indigo-700 transition-colors hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-indigo-800/70 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-950"
              >
                {busyKey === "leads-concurrent-20" ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : (
                  <Activity className="h-4 w-4" />
                )}
                <span>Generate 20 Simultaneous Leads</span>
              </button>

              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() =>
                  void handleSimulateLeads(
                    "duplicate",
                    2,
                    "Test Duplicate Mobile + Same Service",
                  )
                }
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm font-medium text-amber-800 transition-colors hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-300 dark:hover:bg-amber-950"
              >
                {busyKey === "leads-duplicate-2" ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : (
                  <Ban className="h-4 w-4" />
                )}
                <span>Test Duplicate Mobile + Same Service</span>
              </button>
            </div>
          </div>

          <p className="mt-4 flex items-start gap-2 rounded-lg bg-zinc-50 p-3 text-xs text-zinc-600 dark:bg-zinc-950 dark:text-zinc-400">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-400" />
            <span>
              Simultaneous batches fire parallel requests against{" "}
              <code className="font-mono">POST /api/test-tools/simulate-leads</code>{" "}
              to verify atomic quota decrements and deadlock-free cursor updates.
            </span>
          </p>
        </section>

        {/* 2. Subscription & Payment Webhook Simulator */}
        <section className="flex flex-col justify-between rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400">
                <Webhook className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
                  Subscription &amp; Payment Webhook Simulator
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Create pending orders and dispatch signed / tampered webhooks
                </p>
              </div>
            </div>

            <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="webhook-provider-select"
                  className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400"
                >
                  Provider (1..8)
                </label>
                <select
                  id="webhook-provider-select"
                  value={selectedProviderId}
                  onChange={(e) =>
                    setSelectedProviderId(Number(e.target.value))
                  }
                  className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                >
                  {providerOptions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.remainingQuota}/{p.monthlyQuota} quota ·{" "}
                      {p.subscriptionStatus})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="active-order-id"
                  className="mb-1.5 block text-xs font-medium uppercase tracking-wider text-zinc-500 dark:text-zinc-400"
                >
                  Active Order ID
                </label>
                <input
                  id="active-order-id"
                  type="text"
                  value={activeOrderId}
                  onChange={(e) => setActiveOrderId(e.target.value)}
                  placeholder="Create or enter orderId..."
                  className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 font-mono text-xs text-zinc-900 placeholder-zinc-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </div>
            </div>

            <div className="mt-3">
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => void handleCreatePendingSubscription()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-zinc-900 px-3.5 py-2.5 text-sm font-medium text-white shadow-xs transition-colors hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
              >
                {busyKey === "create-sub" ? (
                  <LoaderCircle className="h-4 w-4 animate-spin" />
                ) : (
                  <CreditCard className="h-4 w-4" />
                )}
                <span>Create Pending Subscription</span>
              </button>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() =>
                  void handleSimulateWebhook(
                    "success",
                    "Simulate Successful Payment Webhook",
                  )
                }
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:hover:bg-emerald-950"
              >
                {busyKey === "webhook-success" ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CircleCheck className="h-3.5 w-3.5" />
                )}
                <span>Simulate Successful Payment Webhook</span>
              </button>

              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() =>
                  void handleSimulateWebhook(
                    "failed",
                    "Simulate Failed Payment Webhook",
                  )
                }
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 transition-colors hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-300 dark:hover:bg-amber-950"
              >
                {busyKey === "webhook-failed" ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CircleX className="h-3.5 w-3.5" />
                )}
                <span>Simulate Failed Payment Webhook</span>
              </button>

              <button
                type="button"
                disabled={busyKey !== null || !lastEventId}
                title={
                  lastEventId
                    ? `Reuses eventId: ${lastEventId}`
                    : "Trigger at least one webhook first to capture an eventId"
                }
                onClick={() =>
                  void handleSimulateWebhook(
                    "duplicate",
                    "Trigger Duplicate Webhook Event",
                  )
                }
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-700 transition-colors hover:bg-sky-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-sky-800/70 dark:bg-sky-950/60 dark:text-sky-300 dark:hover:bg-sky-950"
              >
                {busyKey === "webhook-duplicate" ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                <span>Trigger Duplicate Webhook Event</span>
              </button>

              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() =>
                  void handleSimulateWebhook(
                    "invalid_signature",
                    "Test Invalid Webhook Signature",
                  )
                }
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 transition-colors hover:bg-rose-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-rose-800/70 dark:bg-rose-950/60 dark:text-rose-300 dark:hover:bg-rose-950"
              >
                {busyKey === "webhook-invalid_signature" ? (
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <ShieldExclamationPoint className="h-3.5 w-3.5" />
                )}
                <span>Test Invalid Webhook Signature</span>
              </button>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-50 px-3 py-2 text-xs text-zinc-600 dark:bg-zinc-950 dark:text-zinc-400">
            <span>
              Last Event ID:{" "}
              <code className="font-mono text-zinc-800 dark:text-zinc-200">
                {lastEventId || "None yet"}
              </code>
            </span>
          </div>
        </section>
      </div>

      {/* 3. Execution Results Panel */}
      <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
              <Terminal className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
                Execution Results
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                HTTP status, response latency, and raw JSON details for every
                action
              </p>
            </div>
          </div>

          {results.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setResults([]);
                setSelectedResultId(null);
              }}
              className="text-xs font-medium text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
            >
              Clear Log
            </button>
          )}
        </div>

        {selectedResult ? (
          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="space-y-2 lg:col-span-4">
              {results.map((item) => {
                const isSelected = item.id === selectedResult.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedResultId(item.id)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                      isSelected
                        ? "border-indigo-300 bg-indigo-50/70 dark:border-indigo-700 dark:bg-indigo-950/50"
                        : "border-zinc-200 bg-zinc-50/60 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950/60 dark:hover:bg-zinc-800/70"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                        {item.action}
                      </div>
                      <div className="truncate font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                        {item.method} {item.endpoint}
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <span
                        className={`inline-flex rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold ring-1 ring-inset ${httpStatusBadgeClasses(item.status)}`}
                      >
                        {item.status || "ERR"}
                      </span>
                      <span className="font-mono text-[10px] text-zinc-500">
                        {item.durationMs}ms
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="lg:col-span-8">
              <div className="rounded-xl border border-zinc-200 bg-zinc-950 p-4 text-zinc-100 dark:border-zinc-800">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono font-semibold ring-1 ring-inset ${httpStatusBadgeClasses(selectedResult.status)}`}
                    >
                      HTTP {selectedResult.status || "ERR"}
                    </span>
                    <span className="font-mono text-zinc-300">
                      {selectedResult.method} {selectedResult.endpoint}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 font-mono text-zinc-400">
                    <span>{selectedResult.durationMs} ms</span>
                    <span>{selectedResult.timestamp}</span>
                  </div>
                </div>
                <pre className="max-h-72 overflow-auto font-mono text-xs leading-relaxed text-emerald-300">
                  {JSON.stringify(selectedResult.data, null, 2)}
                </pre>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-4 rounded-xl border border-dashed border-zinc-200 p-6 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
            Run any test action above to inspect HTTP status, execution timing,
            and full JSON payload details.
          </div>
        )}
      </section>

      {/* 4. Provider Quotas & Fault Injection Table */}
      <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-violet-50 text-violet-600 dark:bg-violet-950/60 dark:text-violet-400">
              <Server className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
                Provider Quotas &amp; Fault Injection
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Inspect remaining quotas, toggle provider availability, or
                inject email delivery failures
              </p>
            </div>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-zinc-200 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                <th className="py-3 pr-4">Provider</th>
                <th className="px-4 py-3">Subscription</th>
                <th className="px-4 py-3">Quota Remaining</th>
                <th className="px-4 py-3 text-center">isActive</th>
                <th className="py-3 pl-4 text-center">simulateEmailFail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {providerOptions.map((provider) => {
                const pct =
                  provider.monthlyQuota > 0
                    ? Math.max(
                        0,
                        Math.min(
                          100,
                          Math.round(
                            (provider.remainingQuota / provider.monthlyQuota) *
                              100,
                          ),
                        ),
                      )
                    : 0;
                const activeBusy =
                  busyKey === `toggle-${provider.id}-isActive`;
                const emailBusy =
                  busyKey === `toggle-${provider.id}-simulateEmailFail`;

                return (
                  <tr
                    key={provider.id}
                    className="hover:bg-zinc-50/70 dark:hover:bg-zinc-800/40"
                  >
                    <td className="py-3.5 pr-4">
                      <div className="font-medium text-zinc-900 dark:text-zinc-100">
                        {provider.name}
                      </div>
                      <div className="text-xs text-zinc-500 dark:text-zinc-400">
                        {provider.email}
                      </div>
                    </td>

                    <td className="px-4 py-3.5">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${subscriptionBadgeClasses(provider.subscriptionStatus)}`}
                      >
                        {provider.subscriptionStatus}
                      </span>
                    </td>

                    <td className="px-4 py-3.5">
                      <div className="flex items-center gap-3">
                        <div className="h-2 w-28 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                          <div
                            className={`h-full transition-all ${
                              provider.remainingQuota === 0
                                ? "bg-rose-500"
                                : provider.remainingQuota <= 3
                                  ? "bg-amber-500"
                                  : "bg-indigo-600"
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="font-mono text-xs font-medium text-zinc-700 dark:text-zinc-300">
                          {provider.remainingQuota}/{provider.monthlyQuota}
                        </span>
                      </div>
                    </td>

                    <td className="px-4 py-3.5 text-center">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={provider.isActive}
                        aria-label={`Toggle ${provider.name} active status`}
                        disabled={busyKey !== null || state.providers.length === 0}
                        onClick={() =>
                          void handleProviderToggle(provider, "isActive")
                        }
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ring-1 ring-inset transition-colors disabled:opacity-60 ${
                          provider.isActive
                            ? "bg-emerald-50 text-emerald-700 ring-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800/70"
                            : "bg-zinc-100 text-zinc-600 ring-zinc-300 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-700"
                        }`}
                      >
                        {activeBusy ? (
                          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                        ) : provider.isActive ? (
                          <Power className="h-3.5 w-3.5" />
                        ) : (
                          <PowerOff className="h-3.5 w-3.5" />
                        )}
                        <span>{provider.isActive ? "Active" : "Inactive"}</span>
                      </button>
                    </td>

                    <td className="py-3.5 pl-4 text-center">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={provider.simulateEmailFail}
                        aria-label={`Toggle ${provider.name} email failure simulation`}
                        disabled={busyKey !== null || state.providers.length === 0}
                        onClick={() =>
                          void handleProviderToggle(
                            provider,
                            "simulateEmailFail",
                          )
                        }
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold ring-1 ring-inset transition-colors disabled:opacity-60 ${
                          provider.simulateEmailFail
                            ? "bg-rose-50 text-rose-700 ring-rose-200 hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-300 dark:ring-rose-800/70"
                            : "bg-zinc-100 text-zinc-600 ring-zinc-300 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:ring-zinc-700"
                        }`}
                      >
                        {emailBusy ? (
                          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Mail className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {provider.simulateEmailFail
                            ? "Failing (ON)"
                            : "Normal (OFF)"}
                        </span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* 5. Pending Allocations & Failed Notifications */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Pending Lead Allocations */}
        <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
                  Pending Lead Allocations
                </h2>
                <span className="rounded-full bg-amber-100 px-2 py-0.5 font-mono text-xs font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                  {state.pendingLeads.length}
                </span>
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Leads queued due to exhausted quota or inactive mandatory
                providers
              </p>
            </div>

            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() =>
                void executeAction({
                  key: "retry-allocations",
                  action: "Retry Pending Allocations",
                  endpoint: "/api/test-tools/retry-allocations",
                  body: {},
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busyKey === "retry-allocations" ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span>Retry Pending Allocations</span>
            </button>
          </div>

          <div className="mt-4 space-y-2.5">
            {state.pendingLeads.length === 0 ? (
              <div className="flex items-center gap-2 rounded-xl border border-dashed border-zinc-200 p-4 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                <Check className="h-4 w-4 text-emerald-500" />
                <span>No pending lead allocations right now.</span>
              </div>
            ) : (
              state.pendingLeads.map((lead) => (
                <div
                  key={lead.id}
                  className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 text-xs dark:border-zinc-800 dark:bg-zinc-950/70"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                      {lead.customerName} · {lead.mobileNumber}
                    </span>
                    <span className="rounded-md bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                      {lead.serviceName ?? lead.service?.name ?? `Service ${lead.serviceId}`}
                    </span>
                  </div>
                  <div className="mt-1 text-zinc-500 dark:text-zinc-400">
                    {lead.city} · {formatDateTime(lead.createdAt)}
                  </div>
                  <div className="mt-2 rounded-md bg-amber-50 px-2.5 py-1.5 font-medium text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
                    Reason: {lead.pendingReason || "Awaiting eligible providers"}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Failed Notifications */}
        <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
                  Failed Notifications
                </h2>
                <span className="rounded-full bg-rose-100 px-2 py-0.5 font-mono text-xs font-semibold text-rose-800 dark:bg-rose-950/70 dark:text-rose-300">
                  {state.failedNotifications.length}
                </span>
              </div>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Email dispatches that failed due to SMTP errors or fault
                injection
              </p>
            </div>

            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() =>
                void executeAction({
                  key: "retry-notifications",
                  action: "Retry Failed Notifications",
                  endpoint: "/api/test-tools/retry-notifications",
                  body: {},
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {busyKey === "retry-notifications" ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Mail className="h-3.5 w-3.5" />
              )}
              <span>Retry Failed Notifications</span>
            </button>
          </div>

          <div className="mt-4 space-y-2.5">
            {state.failedNotifications.length === 0 ? (
              <div className="flex items-center gap-2 rounded-xl border border-dashed border-zinc-200 p-4 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                <Check className="h-4 w-4 text-emerald-500" />
                <span>No failed notifications pending retry.</span>
              </div>
            ) : (
              state.failedNotifications.map((notif) => (
                <div
                  key={notif.id}
                  className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 text-xs dark:border-zinc-800 dark:bg-zinc-950/70"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                      {notif.providerName ?? notif.provider?.name ?? `Provider ${notif.providerId}`} (
                      {notif.recipientEmail})
                    </span>
                    <span className="rounded-md bg-rose-50 px-2 py-0.5 font-mono font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                      {notif.attempts} attempt{notif.attempts === 1 ? "" : "s"}
                    </span>
                  </div>
                  <div className="mt-1 text-zinc-500 dark:text-zinc-400">
                    {notif.leadAssignment?.lead
                      ? `Lead: ${notif.leadAssignment.lead.customerName} (Service ${notif.leadAssignment.lead.serviceId}) · `
                      : ""}
                    Last attempt:{" "}
                    {formatDateTime(notif.lastAttemptAt ?? notif.createdAt)}
                  </div>
                  <div className="mt-2 rounded-md bg-rose-50 px-2.5 py-1.5 font-mono text-[11px] text-rose-700 dark:bg-rose-950/50 dark:text-rose-300">
                    Error: {notif.lastError || "Unknown delivery error"}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* 6. Payment & Webhook Event History */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Payment History */}
        <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
              Payment History
            </h2>
            <span className="font-mono text-xs text-zinc-500 dark:text-zinc-400">
              {state.payments.length} record
              {state.payments.length === 1 ? "" : "s"}
            </span>
          </div>

          <div className="mt-4 overflow-x-auto">
            {state.payments.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-200 p-4 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                No payment records yet.
              </div>
            ) : (
              <table className="w-full min-w-[460px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-200 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                    <th className="py-2 pr-3">Order ID</th>
                    <th className="px-3 py-2">Provider</th>
                    <th className="px-3 py-2">Amount</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="py-2 pl-3">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {state.payments.map((payment) => (
                    <tr key={payment.id}>
                      <td className="py-2.5 pr-3 font-mono text-[11px] text-zinc-800 dark:text-zinc-200">
                        <button
                          type="button"
                          onClick={() => setActiveOrderId(payment.orderId)}
                          title="Click to load into Active Order ID"
                          className="underline decoration-dotted underline-offset-2 hover:text-indigo-600 dark:hover:text-indigo-400"
                        >
                          {payment.orderId}
                        </button>
                      </td>
                      <td className="px-3 py-2.5 text-zinc-700 dark:text-zinc-300">
                        {payment.providerName ??
                          payment.provider?.name ??
                          `Provider ${payment.providerId}`}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-zinc-700 dark:text-zinc-300">
                        {payment.amount} {payment.currency}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${paymentBadgeClasses(payment.status)}`}
                        >
                          {payment.status}
                        </span>
                      </td>
                      <td className="py-2.5 pl-3 text-zinc-500 dark:text-zinc-400">
                        {formatDateTime(payment.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>

        {/* Webhook Event History */}
        <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
              Webhook Event History
            </h2>
            <span className="font-mono text-xs text-zinc-500 dark:text-zinc-400">
              {state.webhookEvents.length} event
              {state.webhookEvents.length === 1 ? "" : "s"}
            </span>
          </div>

          <div className="mt-4 overflow-x-auto">
            {state.webhookEvents.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-200 p-4 text-center text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                No webhook events logged yet.
              </div>
            ) : (
              <table className="w-full min-w-[500px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-200 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                    <th className="py-2 pr-3">Event ID</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Reason</th>
                    <th className="py-2 pl-3">Received</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {state.webhookEvents.map((evt) => (
                    <tr key={evt.id}>
                      <td className="py-2.5 pr-3 font-mono text-[11px] text-zinc-800 dark:text-zinc-200">
                        <button
                          type="button"
                          onClick={() => setLastEventId(evt.eventId)}
                          title="Click to set as Last Event ID for duplicate replay"
                          className="underline decoration-dotted underline-offset-2 hover:text-indigo-600 dark:hover:text-indigo-400"
                        >
                          {evt.eventId}
                        </button>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-zinc-700 dark:text-zinc-300">
                        {evt.eventType}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${webhookStatusBadgeClasses(evt.status)}`}
                        >
                          {evt.status}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-zinc-600 dark:text-zinc-400">
                        {evt.reason || "—"}
                      </td>
                      <td className="py-2.5 pl-3 text-zinc-500 dark:text-zinc-400">
                        {formatDateTime(evt.receivedAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
