"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  Filter,
  Loader2,
  MailWarning,
  RefreshCw,
  Search,
  Users,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import ProviderCard, {
  NotificationStatusType,
  ProviderCardData,
  ProviderLeadRow,
  SubscriptionStatusType,
} from "@/components/ProviderCard";
import type { DashboardSummaryDTO } from "@/lib/types";

type DashboardSummary = DashboardSummaryDTO;

type SseStatus = "connecting" | "connected" | "reconnecting";

const PAGE_SIZE = 5;

const SSE_EVENT_NAMES = [
  "dashboard_update",
  "update",
  "lead_distributed",
  "lead_pending",
  "quota_updated",
  "provider_updated",
  "notification_updated",
] as const;

function normalizeNotificationStatus(value: unknown): NotificationStatusType {
  if (value === "SENT" || value === "FAILED" || value === "PENDING") {
    return value;
  }
  return "PENDING";
}

function normalizeSubscriptionStatus(value: unknown): SubscriptionStatusType {
  if (value === "ACTIVE" || value === "PENDING" || value === "INACTIVE") {
    return value;
  }
  return "INACTIVE";
}

function normalizeLeadRow(raw: Record<string, unknown>, index: number): ProviderLeadRow {
  const nestedLead =
    raw.lead && typeof raw.lead === "object" ? (raw.lead as Record<string, unknown>) : null;
  const nestedNotification =
    raw.notification && typeof raw.notification === "object"
      ? (raw.notification as Record<string, unknown>)
      : null;

  const serviceIdRaw = raw.serviceId ?? nestedLead?.serviceId ?? 1;
  const serviceId = typeof serviceIdRaw === "number" ? serviceIdRaw : Number(serviceIdRaw) || 1;

  const assignmentId = String(raw.assignmentId ?? raw.id ?? raw.leadId ?? `lead-row-${index}`);
  const leadId = String(raw.leadId ?? nestedLead?.id ?? assignmentId);
  const customerName = String(raw.customerName ?? nestedLead?.customerName ?? "Unknown");
  const mobileNumber = String(raw.mobileNumber ?? nestedLead?.mobileNumber ?? "—");
  const city = String(raw.city ?? nestedLead?.city ?? "—");
  const description = String(raw.description ?? nestedLead?.description ?? "");
  const assignedAt = String(
    raw.assignedAt ?? raw.dateReceived ?? raw.createdAt ?? nestedLead?.createdAt ?? ""
  );
  const createdAt = String(raw.createdAt ?? nestedLead?.createdAt ?? assignedAt);
  const serviceName =
    typeof raw.serviceName === "string"
      ? raw.serviceName
      : typeof (raw.service as Record<string, unknown> | undefined)?.name === "string"
        ? String((raw.service as Record<string, unknown>).name)
        : `Service ${serviceId}`;

  const notificationStatus = normalizeNotificationStatus(
    raw.notificationStatus ?? nestedNotification?.status
  );
  const notificationAttemptsRaw = raw.notificationAttempts ?? nestedNotification?.attempts;
  const notificationAttempts =
    typeof notificationAttemptsRaw === "number" ? notificationAttemptsRaw : undefined;
  const notificationErrorRaw = raw.notificationError ?? nestedNotification?.lastError;
  const notificationError =
    typeof notificationErrorRaw === "string" ? notificationErrorRaw : null;

  return {
    assignmentId,
    leadId,
    customerName,
    mobileNumber,
    city,
    serviceId,
    serviceName,
    description,
    assignedAt,
    createdAt,
    isMandatory: Boolean(raw.isMandatory),
    notificationStatus,
    notificationAttempts,
    notificationError,
  };
}

function normalizeProvider(raw: Record<string, unknown>): ProviderCardData {
  const rawServices = Array.isArray(raw.servicesOffered)
    ? raw.servicesOffered
    : Array.isArray(raw.services)
      ? raw.services
      : [];

  const servicesOffered = rawServices
    .map((item) => {
      if (typeof item === "number") return item;
      if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        return Number(obj.serviceId ?? obj.id);
      }
      return Number(item);
    })
    .filter((id) => Number.isFinite(id) && id > 0);

  const rawLeads = Array.isArray(raw.leads) ? raw.leads : [];
  const leads = rawLeads.map((lead, idx) =>
    normalizeLeadRow(
      lead && typeof lead === "object" ? (lead as Record<string, unknown>) : {},
      idx
    )
  );

  const rawPagination =
    raw.pagination && typeof raw.pagination === "object"
      ? (raw.pagination as Record<string, unknown>)
      : {};

  const totalItems = Number(rawPagination.totalItems ?? rawPagination.total ?? leads.length) || 0;
  const pageSize = Number(rawPagination.pageSize ?? PAGE_SIZE) || PAGE_SIZE;
  const page = Number(rawPagination.page ?? 1) || 1;
  const totalPages =
    Number(rawPagination.totalPages ?? Math.max(1, Math.ceil(totalItems / pageSize))) || 1;

  return {
    id: Number(raw.id),
    name: String(raw.name ?? `Provider ${raw.id}`),
    email: String(raw.email ?? ""),
    servicesOffered,
    monthlyQuota: Number(raw.monthlyQuota ?? 10),
    remainingQuota: Number(raw.remainingQuota ?? 0),
    totalLeadsReceived: Number(raw.totalLeadsReceived ?? totalItems),
    isActive: Boolean(raw.isActive ?? true),
    subscriptionStatus: normalizeSubscriptionStatus(raw.subscriptionStatus),
    simulateEmailFail: Boolean(raw.simulateEmailFail),
    leads,
    pagination: {
      page,
      pageSize,
      totalItems,
      totalPages,
    },
  };
}

function normalizeDashboardPayload(payload: Record<string, unknown>): {
  summary: DashboardSummary;
  providers: ProviderCardData[];
} {
  const rawSummary =
    payload.summary && typeof payload.summary === "object"
      ? (payload.summary as Record<string, unknown>)
      : payload;

  const summary: DashboardSummary = {
    totalLeads: Number(rawSummary.totalLeads ?? 0),
    distributedLeads: Number(rawSummary.distributedLeads ?? rawSummary.distributed ?? 0),
    pendingAllocationLeads: Number(
      rawSummary.pendingAllocationLeads ??
        rawSummary.pendingAllocation ??
        rawSummary.pendingLeads ??
        rawSummary.pending ??
        0
    ),
    failedNotifications: Number(rawSummary.failedNotifications ?? 0),
  };

  const rawProviders = Array.isArray(payload.providers) ? payload.providers : [];
  const providers = rawProviders
    .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === "object"))
    .map(normalizeProvider)
    .sort((a, b) => a.id - b.id);

  return { summary, providers };
}

function formatLastUpdated(date: Date | null): string {
  if (!date) return "Not yet synced";
  return date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export default function DashboardPage() {
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [serviceId, setServiceId] = useState<string>("");

  const [summary, setSummary] = useState<DashboardSummary>({
    totalLeads: 0,
    distributedLeads: 0,
    pendingAllocationLeads: 0,
    failedNotifications: 0,
  });
  const [providers, setProviders] = useState<ProviderCardData[]>([]);
  const [providerPages, setProviderPages] = useState<Record<number, number>>({});
  const [loadingProviderIds, setLoadingProviderIds] = useState<Record<number, boolean>>({});

  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [sseStatus, setSseStatus] = useState<SseStatus>("connecting");
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [lastEventLabel, setLastEventLabel] = useState<string | null>(null);

  const providerPagesRef = useRef<Record<number, number>>({});
  const searchRef = useRef(debouncedSearch);
  const serviceIdRef = useRef(serviceId);
  const requestSeqRef = useRef(0);
  const hasConnectedOnceRef = useRef(false);

  useEffect(() => {
    providerPagesRef.current = providerPages;
  }, [providerPages]);

  useEffect(() => {
    searchRef.current = debouncedSearch;
  }, [debouncedSearch]);

  useEffect(() => {
    serviceIdRef.current = serviceId;
  }, [serviceId]);

  // Debounce global search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const buildDashboardUrl = useCallback(
    (page: number, search: string, svcId: string, providerId?: number) => {
      const params = new URLSearchParams();
      params.set("search", search);
      params.set("serviceId", svcId);
      params.set("page", String(page));
      params.set("pageSize", String(PAGE_SIZE));
      if (typeof providerId === "number") {
        params.set("providerId", String(providerId));
      }
      return `/api/dashboard?${params.toString()}`;
    },
    []
  );

  const fetchDashboard = useCallback(
    async (options?: {
      search?: string;
      serviceId?: string;
      resetPages?: boolean;
      silent?: boolean;
    }) => {
      const seq = ++requestSeqRef.current;
      const activeSearch = options?.search ?? searchRef.current;
      const activeServiceId = options?.serviceId ?? serviceIdRef.current;

      try {
        const res = await fetch(buildDashboardUrl(1, activeSearch, activeServiceId), {
          cache: "no-store",
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || data.message || `Dashboard fetch failed (${res.status})`);
        }
        if (seq !== requestSeqRef.current) return;

        const normalized = normalizeDashboardPayload(data as Record<string, unknown>);
        let mergedProviders = normalized.providers;

        // Preserve any per-provider page > 1 across live SSE refreshes
        const currentPages = options?.resetPages ? {} : providerPagesRef.current;
        const extraPagesMap = new Map<number, number[]>();
        for (const p of mergedProviders) {
          const desiredPage = currentPages[p.id] ?? 1;
          if (desiredPage > 1) {
            const clampedPage = Math.min(desiredPage, Math.max(1, p.pagination.totalPages));
            if (clampedPage > 1) {
              const list = extraPagesMap.get(clampedPage) ?? [];
              list.push(p.id);
              extraPagesMap.set(clampedPage, list);
            }
          }
        }

        if (extraPagesMap.size > 0) {
          const extraResults = await Promise.all(
            Array.from(extraPagesMap.entries()).map(async ([pageNum]) => {
              const pageRes = await fetch(
                buildDashboardUrl(pageNum, activeSearch, activeServiceId),
                { cache: "no-store" }
              );
              if (!pageRes.ok) return null;
              const pageJson = await pageRes.json().catch(() => null);
              if (!pageJson || typeof pageJson !== "object") return null;
              return normalizeDashboardPayload(pageJson as Record<string, unknown>);
            })
          );

          if (seq !== requestSeqRef.current) return;

          const updatedByProviderId = new Map<number, ProviderCardData>();
          let idx = 0;
          for (const [, targetIds] of extraPagesMap.entries()) {
            const resPayload = extraResults[idx++];
            if (!resPayload) continue;
            for (const targetId of targetIds) {
              const match = resPayload.providers.find((item) => item.id === targetId);
              if (match) {
                updatedByProviderId.set(targetId, match);
              }
            }
          }

          mergedProviders = mergedProviders.map(
            (provider) => updatedByProviderId.get(provider.id) ?? provider
          );
        }

        if (options?.resetPages) {
          setProviderPages({});
          providerPagesRef.current = {};
        }
        setSummary(normalized.summary);
        setProviders(mergedProviders);
        setError(null);
        setLastUpdated(new Date());
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        setError(err instanceof Error ? err.message : "Failed to load dashboard data");
      } finally {
        if (seq === requestSeqRef.current) {
          setIsInitialLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [buildDashboardUrl]
  );

  // Refetch whenever debounced search or service filter changes (reset pagination to page 1)
  useEffect(() => {
    let active = true;
    providerPagesRef.current = {};
    void Promise.resolve().then(() => {
      if (!active) return;
      return fetchDashboard({
        search: debouncedSearch,
        serviceId,
        resetPages: true,
      });
    });
    return () => {
      active = false;
    };
  }, [debouncedSearch, serviceId, fetchDashboard]);

  // Connect to GET /api/events via EventSource for real-time updates
  useEffect(() => {
    let eventSource: EventSource | null = null;
    let isDisposed = false;

    const handleLiveEvent = (eventName: string, rawData?: string) => {
      if (isDisposed) return;

      let parsedType = eventName;
      if (rawData) {
        try {
          const parsed = JSON.parse(rawData) as Record<string, unknown>;
          if (typeof parsed.type === "string") {
            parsedType = parsed.type;
          }
        } catch {
          // Non-JSON payload still triggers refresh for non-heartbeat events
        }
      }

      if (parsedType === "ping" || parsedType === "heartbeat" || parsedType === "connected") {
        return;
      }

      setLastEventLabel(parsedType);
      void fetchDashboard({ silent: true });
    };

    try {
      eventSource = new EventSource("/api/events");

      eventSource.onopen = () => {
        if (isDisposed) return;
        setSseStatus("connected");
        // On reconnect, automatically re-fetch /api/dashboard
        if (hasConnectedOnceRef.current) {
          setLastEventLabel("reconnected");
          void fetchDashboard({ silent: true });
        }
        hasConnectedOnceRef.current = true;
      };

      eventSource.onerror = () => {
        if (isDisposed) return;
        setSseStatus("reconnecting");
      };

      eventSource.onmessage = (event) => {
        handleLiveEvent("message", event.data);
      };

      for (const evtName of SSE_EVENT_NAMES) {
        eventSource.addEventListener(evtName, (event) => {
          const msgEvent = event as MessageEvent<string>;
          handleLiveEvent(evtName, msgEvent.data);
        });
      }
    } catch {
      queueMicrotask(() => {
        if (!isDisposed) {
          setSseStatus("reconnecting");
        }
      });
    }

    return () => {
      isDisposed = true;
      if (eventSource) {
        eventSource.close();
      }
    };
  }, [fetchDashboard]);

  const handleProviderPageChange = useCallback(
    async (providerId: number, newPage: number) => {
      setProviderPages((prev) => ({ ...prev, [providerId]: newPage }));
      setLoadingProviderIds((prev) => ({ ...prev, [providerId]: true }));

      try {
        const res = await fetch(
          buildDashboardUrl(newPage, searchRef.current, serviceIdRef.current, providerId),
          { cache: "no-store" }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || data.message || `Failed to load page ${newPage}`);
        }
        const normalized = normalizeDashboardPayload(data as Record<string, unknown>);
        const updatedProvider = normalized.providers.find((p) => p.id === providerId);
        if (updatedProvider) {
          setProviders((prev) =>
            prev.map((item) => (item.id === providerId ? updatedProvider : item))
          );
          setSummary(normalized.summary);
          setLastUpdated(new Date());
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to paginate provider leads");
      } finally {
        setLoadingProviderIds((prev) => ({ ...prev, [providerId]: false }));
      }
    },
    [buildDashboardUrl]
  );

  const hasActiveFilters = Boolean(searchInput.trim() || serviceId);

  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      {/* Page Header & Real-Time SSE Status */}
      <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-900 sm:text-3xl dark:text-zinc-100">
            Unified Provider Dashboard
          </h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Live lead distribution, monthly quotas, subscription states, and delivery notifications
            across all 8 providers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Live SSE Status Badge */}
          <div
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-semibold ${
              sseStatus === "connected"
                ? "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                : sseStatus === "reconnecting"
                  ? "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                  : "border-zinc-200 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
            }`}
          >
            {sseStatus === "connected" ? (
              <>
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
                </span>
                <Wifi className="h-3.5 w-3.5" />
                <span>Live SSE Connected</span>
              </>
            ) : sseStatus === "reconnecting" ? (
              <>
                <WifiOff className="h-3.5 w-3.5" />
                <span>SSE Reconnecting...</span>
              </>
            ) : (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>SSE Connecting...</span>
              </>
            )}
          </div>

          {/* Last Updated Timestamp */}
          <div className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
            <Clock className="h-3.5 w-3.5 text-zinc-400" />
            <span>Updated: {formatLastUpdated(lastUpdated)}</span>
            {lastEventLabel ? (
              <span className="ml-1 rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                {lastEventLabel}
              </span>
            ) : null}
          </div>

          {/* Manual Refresh Button */}
          <button
            type="button"
            onClick={() => {
              setIsRefreshing(true);
              void fetchDashboard();
            }}
            disabled={isRefreshing}
            className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-xs font-semibold text-zinc-700 shadow-sm transition-colors hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* Top Summary Metrics */}
      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Total Leads
            </span>
            <div className="rounded-lg bg-indigo-50 p-2 text-indigo-600 dark:bg-indigo-950/50 dark:text-indigo-400">
              <Users className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 text-3xl font-bold text-zinc-900 dark:text-zinc-100">
            {summary.totalLeads}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            All enquiries captured
          </p>
        </div>

        <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Distributed
            </span>
            <div className="rounded-lg bg-emerald-50 p-2 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400">
              <CheckCircle2 className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 text-3xl font-bold text-emerald-600 dark:text-emerald-400">
            {summary.distributedLeads}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Allocated to 3 providers
          </p>
        </div>

        <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Pending Allocation
            </span>
            <div className="rounded-lg bg-amber-50 p-2 text-amber-600 dark:bg-amber-950/50 dark:text-amber-400">
              <Activity className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 text-3xl font-bold text-amber-600 dark:text-amber-400">
            {summary.pendingAllocationLeads}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Awaiting eligible provider quota
          </p>
        </div>

        <div className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Failed Notifications
            </span>
            <div className="rounded-lg bg-rose-50 p-2 text-rose-600 dark:bg-rose-950/50 dark:text-rose-400">
              <MailWarning className="h-4 w-4" />
            </div>
          </div>
          <p className="mt-2 text-3xl font-bold text-rose-600 dark:text-rose-400">
            {summary.failedNotifications}
          </p>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Delivery errors pending retry
          </p>
        </div>
      </div>

      {/* Global Search & Service Filter Bar */}
      <div className="mb-6 flex flex-col gap-3 rounded-2xl border border-zinc-200 bg-white p-4 shadow-sm sm:flex-row sm:items-center dark:border-zinc-800 dark:bg-zinc-900">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search leads by customer name, mobile number, city, or description..."
            aria-label="Global lead search"
            className="w-full rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pl-10 pr-9 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:bg-zinc-900"
          />
          {searchInput ? (
            <button
              type="button"
              onClick={() => setSearchInput("")}
              aria-label="Clear search"
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>

        <div className="flex items-center gap-2 sm:w-56">
          <div className="relative w-full">
            <Filter className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
            <select
              value={serviceId}
              onChange={(e) => setServiceId(e.target.value)}
              aria-label="Filter by service"
              className="w-full appearance-none rounded-xl border border-zinc-200 bg-zinc-50 py-2.5 pl-9 pr-8 text-sm font-medium text-zinc-800 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:bg-zinc-900"
            >
              <option value="">All Services</option>
              <option value="1">Service 1</option>
              <option value="2">Service 2</option>
              <option value="3">Service 3</option>
            </select>
          </div>
        </div>

        {hasActiveFilters ? (
          <button
            type="button"
            onClick={() => {
              setSearchInput("");
              setDebouncedSearch("");
              setServiceId("");
            }}
            className="inline-flex items-center justify-center gap-1 rounded-xl border border-zinc-200 px-3 py-2.5 text-xs font-medium text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <X className="h-3.5 w-3.5" />
            Reset
          </button>
        ) : null}
      </div>

      {/* Error State */}
      {error ? (
        <div className="mb-6 flex flex-col items-start justify-between gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 sm:flex-row sm:items-center dark:border-rose-900/70 dark:bg-rose-950/40 dark:text-rose-200">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="h-5 w-5 shrink-0 text-rose-600 dark:text-rose-400" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setIsRefreshing(true);
              void fetchDashboard();
            }}
            className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700"
          >
            Retry
          </button>
        </div>
      ) : null}

      {/* Providers List */}
      {isInitialLoading ? (
        <div className="space-y-6">
          {[1, 2, 3].map((skeleton) => (
            <div
              key={skeleton}
              className="h-64 animate-pulse rounded-2xl border border-zinc-200 bg-white p-6 dark:border-zinc-800 dark:bg-zinc-900"
            >
              <div className="h-6 w-48 rounded bg-zinc-200 dark:bg-zinc-800" />
              <div className="mt-4 h-4 w-72 rounded bg-zinc-100 dark:bg-zinc-800/70" />
              <div className="mt-6 h-28 rounded-xl bg-zinc-100 dark:bg-zinc-800/60" />
            </div>
          ))}
        </div>
      ) : providers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-zinc-300 bg-white p-12 text-center dark:border-zinc-700 dark:bg-zinc-900">
          <p className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            No provider records available
          </p>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Ensure the database is seeded and <code className="font-mono">/api/dashboard</code> is
            running.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {providers.map((provider) => (
            <ProviderCard
              key={provider.id}
              provider={provider}
              onPageChange={handleProviderPageChange}
              onSubscriptionRequested={() => void fetchDashboard({ silent: true })}
              isPageLoading={Boolean(loadingProviderIds[provider.id])}
            />
          ))}
        </div>
      )}
    </div>
  );
}
