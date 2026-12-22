"use client";

import React, { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Inbox,
  Loader2,
  Mail,
  MailWarning,
  ShieldCheck,
  XCircle,
} from "lucide-react";

import type {
  NotificationStatus,
  PaginationDTO,
  ProviderDashboardDTO,
  ProviderLeadItemDTO,
  SubscribeResponseDTO,
  SubscriptionStatus,
} from "@/lib/types";

export type NotificationStatusType = NotificationStatus;
export type SubscriptionStatusType = SubscriptionStatus;
export type ProviderLeadRow = ProviderLeadItemDTO;
export type ProviderPagination = PaginationDTO;
export type ProviderCardData = ProviderDashboardDTO;

interface ProviderCardProps {
  provider: ProviderCardData;
  onPageChange: (providerId: number, newPage: number) => void;
  onSubscriptionRequested?: () => void;
  isPageLoading?: boolean;
}

interface SubscribeResult {
  orderId: string;
  status?: string;
  message?: string;
}

const SERVICE_BADGE_STYLES: Record<number, string> = {
  1: "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800",
  2: "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/50 dark:text-violet-300 dark:border-violet-800",
  3: "bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800",
};

function formatDateTime(value: string): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function renderNotificationBadge(
  status: NotificationStatusType,
  attempts?: number,
  lastError?: string | null
) {
  if (status === "SENT") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
        <CheckCircle2 className="h-3.5 w-3.5" />
        Sent
      </span>
    );
  }
  if (status === "FAILED") {
    return (
      <div className="flex flex-col gap-0.5">
        <span
          title={lastError || "Notification delivery failed"}
          className="inline-flex w-fit items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-xs font-medium text-rose-700 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
        >
          <XCircle className="h-3.5 w-3.5" />
          Failed{typeof attempts === "number" && attempts > 0 ? ` (${attempts})` : ""}
        </span>
        {lastError ? (
          <span className="max-w-[180px] truncate text-[11px] text-rose-600 dark:text-rose-400" title={lastError}>
            {lastError}
          </span>
        ) : null}
      </div>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-700 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
      <Clock className="h-3.5 w-3.5" />
      Pending
    </span>
  );
}

function renderSubscriptionBadge(status: SubscriptionStatusType) {
  if (status === "ACTIVE") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
        <ShieldCheck className="h-3.5 w-3.5" />
        Subscription: ACTIVE
      </span>
    );
  }
  if (status === "PENDING") {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-700 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
        <Clock className="h-3.5 w-3.5" />
        Subscription: PENDING
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-zinc-300 bg-zinc-100 px-2.5 py-0.5 text-xs font-semibold text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
      <XCircle className="h-3.5 w-3.5" />
      Subscription: INACTIVE
    </span>
  );
}

export default function ProviderCard({
  provider,
  onPageChange,
  onSubscriptionRequested,
  isPageLoading = false,
}: ProviderCardProps) {
  const [subscribing, setSubscribing] = useState(false);
  const [subscribeResult, setSubscribeResult] = useState<SubscribeResult | null>(null);
  const [subscribeError, setSubscribeError] = useState<string | null>(null);

  const monthlyQuota = provider.monthlyQuota > 0 ? provider.monthlyQuota : 10;
  const remainingQuota = Math.max(0, provider.remainingQuota);
  const quotaRatio = Math.min(100, Math.round((remainingQuota / monthlyQuota) * 100));
  const isExhausted = remainingQuota <= 0;
  const isLowQuota = remainingQuota > 0 && remainingQuota <= 3;

  const progressColor = isExhausted
    ? "bg-rose-500"
    : isLowQuota
      ? "bg-amber-500"
      : "bg-emerald-500";

  const { page, totalItems, totalPages } = provider.pagination;
  const safeTotalPages = Math.max(1, totalPages || 1);

  async function handleRequestSubscription() {
    setSubscribing(true);
    setSubscribeError(null);
    try {
      const res = await fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId: provider.id }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<SubscribeResponseDTO> & {
        error?: string;
        orderId?: string;
        status?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || data.message || `Subscription request failed (${res.status})`);
      }
      const orderId = data.payment?.orderId ?? data.orderId;
      if (!orderId) {
        throw new Error("Server did not return a pending orderId.");
      }
      setSubscribeResult({
        orderId,
        status: data.payment?.status ?? data.status ?? "PENDING",
        message: data.message,
      });
      onSubscriptionRequested?.();
    } catch (err) {
      setSubscribeError(err instanceof Error ? err.message : "Failed to request subscription");
    } finally {
      setSubscribing(false);
    }
  }

  return (
    <section className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-sm transition-shadow hover:shadow-md dark:border-zinc-800 dark:bg-zinc-900">
      {/* Provider Header */}
      <div className="border-b border-zinc-200 bg-zinc-50/70 p-5 dark:border-zinc-800 dark:bg-zinc-900/80">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          {/* Left: Identity & Badges */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-sm font-bold text-white shadow-sm">
                P{provider.id}
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                    {provider.name}
                  </h2>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      provider.isActive
                        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                        : "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        provider.isActive ? "bg-emerald-500" : "bg-rose-500"
                      }`}
                    />
                    {provider.isActive ? "Active" : "Inactive"}
                  </span>
                  {renderSubscriptionBadge(provider.subscriptionStatus)}
                  {provider.simulateEmailFail ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-orange-200 bg-orange-50 px-2.5 py-0.5 text-xs font-medium text-orange-700 dark:border-orange-800 dark:bg-orange-950/50 dark:text-orange-300">
                      <MailWarning className="h-3.5 w-3.5" />
                      Email Fail Sim On
                    </span>
                  ) : null}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-xs text-zinc-500 dark:text-zinc-400">
                  <Mail className="h-3.5 w-3.5" />
                  <span>{provider.email}</span>
                </div>
              </div>
            </div>

            {/* Services Offered Badges */}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Services Offered:
              </span>
              {provider.servicesOffered.length > 0 ? (
                provider.servicesOffered.map((serviceId) => (
                  <span
                    key={serviceId}
                    className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${
                      SERVICE_BADGE_STYLES[serviceId] ??
                      "border-zinc-200 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                    }`}
                  >
                    Service {serviceId}
                  </span>
                ))
              ) : (
                <span className="text-xs text-zinc-400">None configured</span>
              )}
            </div>
          </div>

          {/* Right: Quota Stats + Request Subscription */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center lg:flex-col lg:items-end xl:flex-row xl:items-center">
            {/* Quota Metrics Box */}
            <div className="min-w-[260px] rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950/60">
              <div className="grid grid-cols-3 gap-3 text-center">
                <div>
                  <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                    Monthly Quota
                  </p>
                  <p className="mt-0.5 text-base font-bold text-zinc-900 dark:text-zinc-100">
                    {monthlyQuota}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                    Leads Received
                  </p>
                  <p className="mt-0.5 text-base font-bold text-zinc-900 dark:text-zinc-100">
                    {provider.totalLeadsReceived}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                    Remaining
                  </p>
                  <p
                    className={`mt-0.5 text-base font-bold ${
                      isExhausted
                        ? "text-rose-600 dark:text-rose-400"
                        : isLowQuota
                          ? "text-amber-600 dark:text-amber-400"
                          : "text-emerald-600 dark:text-emerald-400"
                    }`}
                  >
                    {remainingQuota}
                  </p>
                </div>
              </div>

              {/* Progress Bar */}
              <div className="mt-2.5">
                <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${progressColor}`}
                    style={{ width: `${quotaRatio}%` }}
                  />
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
                  <span>{quotaRatio}% quota left</span>
                  <span>
                    {remainingQuota} / {monthlyQuota}
                  </span>
                </div>
              </div>
            </div>

            {/* Request Subscription Button */}
            <div className="flex flex-col items-stretch sm:items-end">
              <button
                type="button"
                onClick={handleRequestSubscription}
                disabled={subscribing}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 dark:focus:ring-offset-zinc-900"
              >
                {subscribing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CreditCard className="h-4 w-4" />
                )}
                {subscribing ? "Creating Order..." : "Request Subscription"}
              </button>
              <span className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                Activates only after payment webhook
              </span>
            </div>
          </div>
        </div>

        {/* Exhausted Quota Warning */}
        {isExhausted ? (
          <div className="mt-3.5 flex items-start gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-900/70 dark:bg-rose-950/40 dark:text-rose-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
            <div>
              <span className="font-semibold">Quota Exhausted:</span> This provider has 0 remaining
              monthly lead quota and will be skipped during automatic lead allocation until
              subscription renewal via verified payment webhook.
            </div>
          </div>
        ) : null}

        {/* Pending Subscription Order Banner */}
        {subscribeResult ? (
          <div className="mt-3.5 flex flex-col gap-1 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-200">
            <div className="flex flex-wrap items-center gap-2 font-semibold">
              <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              <span>Pending Subscription Created</span>
              <code className="rounded bg-amber-100 px-2 py-0.5 font-mono text-xs text-amber-950 dark:bg-amber-900/60 dark:text-amber-100">
                orderId: {subscribeResult.orderId}
              </code>
            </div>
            <p className="text-amber-800 dark:text-amber-300">
              Subscription status remains <strong>PENDING</strong> and quota is{" "}
              <strong>NOT</strong> replenished yet. Subscription activates{" "}
              <strong>ONLY</strong> upon verified payment webhook confirmation (
              <code className="font-mono">/api/webhook/payment-success</code>).
            </p>
          </div>
        ) : null}

        {/* Subscription Error Banner */}
        {subscribeError ? (
          <div className="mt-3.5 flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300">
            <XCircle className="h-4 w-4 shrink-0" />
            <span>{subscribeError}</span>
          </div>
        ) : null}
      </div>

      {/* Received Leads Table */}
      <div className="relative">
        {isPageLoading ? (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/60 backdrop-blur-[1px] dark:bg-zinc-900/60">
            <div className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 shadow-sm dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-600" />
              Updating leads...
            </div>
          </div>
        ) : null}

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-zinc-200 text-left text-sm dark:divide-zinc-800">
            <thead className="bg-zinc-50 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:bg-zinc-950/50 dark:text-zinc-400">
              <tr>
                <th scope="col" className="px-4 py-3">
                  Customer Name
                </th>
                <th scope="col" className="px-4 py-3">
                  Mobile Number
                </th>
                <th scope="col" className="px-4 py-3">
                  City
                </th>
                <th scope="col" className="px-4 py-3">
                  Service Type
                </th>
                <th scope="col" className="px-4 py-3">
                  Description
                </th>
                <th scope="col" className="px-4 py-3">
                  Date Received
                </th>
                <th scope="col" className="px-4 py-3">
                  Notification Status
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 bg-white dark:divide-zinc-800/80 dark:bg-zinc-900">
              {provider.leads.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
                    <div className="flex flex-col items-center justify-center gap-1.5">
                      <Inbox className="h-6 w-6 text-zinc-400" />
                      <span>No matching leads received for this provider yet.</span>
                    </div>
                  </td>
                </tr>
              ) : (
                provider.leads.map((lead) => (
                  <tr
                    key={lead.assignmentId || lead.leadId}
                    className="transition-colors hover:bg-zinc-50/80 dark:hover:bg-zinc-800/40"
                  >
                    <td className="whitespace-nowrap px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">
                      <div className="flex items-center gap-2">
                        <span>{lead.customerName}</span>
                        {lead.isMandatory ? (
                          <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                            Mandatory
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-zinc-700 dark:text-zinc-300">
                      {lead.mobileNumber}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-zinc-700 dark:text-zinc-300">
                      {lead.city}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <span
                        className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${
                          SERVICE_BADGE_STYLES[lead.serviceId] ??
                          "border-zinc-200 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                        }`}
                      >
                        {lead.serviceName || `Service ${lead.serviceId}`}
                      </span>
                    </td>
                    <td className="max-w-xs px-4 py-3 text-zinc-600 dark:text-zinc-300">
                      <p className="line-clamp-2 text-xs leading-relaxed" title={lead.description}>
                        {lead.description}
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-zinc-500 dark:text-zinc-400">
                      {formatDateTime(lead.assignedAt || lead.createdAt)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3">
                      {renderNotificationBadge(
                        lead.notificationStatus,
                        lead.notificationAttempts,
                        lead.notificationError
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Per-Provider Pagination Footer */}
        <div className="flex flex-col items-center justify-between gap-2 border-t border-zinc-200 bg-zinc-50/50 px-4 py-2.5 text-xs text-zinc-600 sm:flex-row dark:border-zinc-800 dark:bg-zinc-950/30 dark:text-zinc-400">
          <div>
            Showing <span className="font-semibold text-zinc-900 dark:text-zinc-100">{provider.leads.length}</span>{" "}
            of <span className="font-semibold text-zinc-900 dark:text-zinc-100">{totalItems}</span>{" "}
            matching leads (Page {page} of {safeTotalPages})
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onPageChange(provider.id, Math.max(1, page - 1))}
              disabled={page <= 1 || isPageLoading}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </button>
            <span className="px-2 font-medium text-zinc-700 dark:text-zinc-300">
              {page} / {safeTotalPages}
            </span>
            <button
              type="button"
              onClick={() => onPageChange(provider.id, Math.min(safeTotalPages, page + 1))}
              disabled={page >= safeTotalPages || isPageLoading}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
