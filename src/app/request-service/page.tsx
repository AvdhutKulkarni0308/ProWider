"use client";

import Link from "next/link";
import { FormEvent, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  Phone,
  Send,
  ShieldCheck,
  User,
} from "lucide-react";

const SERVICE_OPTIONS = [
  {
    id: 1,
    label: "Service 1 — Core Service 1 Enquiries",
    routingHint: "Mandatory: Provider 1 • Rotation Pool: Providers 2, 3, 4",
  },
  {
    id: 2,
    label: "Service 2 — Core Service 2 Enquiries",
    routingHint: "Mandatory: Provider 5 • Rotation Pool: Providers 6, 7, 8",
  },
  {
    id: 3,
    label: "Service 3 — Cross-Network Service 3 Enquiries",
    routingHint: "Mandatory: Providers 1 & 4 • Rotation Pool: Providers 2, 3, 5–8",
  },
] as const;

interface AssignedProviderView {
  providerId: number;
  providerName: string;
  isMandatory: boolean;
  notificationStatus?: string;
}

interface SubmissionSuccess {
  leadId: string;
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceId: number;
  status: "DISTRIBUTED" | "PENDING_ALLOCATION" | string;
  pendingReason?: string | null;
  assignedProviders: AssignedProviderView[];
  message?: string;
}

interface SubmissionError {
  statusCode: number;
  kind: "duplicate" | "validation" | "server";
  message: string;
  fieldErrors: Record<string, string[]>;
}

function normalizeFieldErrors(payload: Record<string, unknown>): Record<string, string[]> {
  const result: Record<string, string[]> = {};

  const rawFieldErrors =
    (payload.fieldErrors as Record<string, unknown> | undefined) ??
    ((payload.details as Record<string, unknown> | undefined)?.fieldErrors as
      | Record<string, unknown>
      | undefined);

  if (rawFieldErrors && typeof rawFieldErrors === "object") {
    for (const [key, value] of Object.entries(rawFieldErrors)) {
      if (Array.isArray(value)) {
        const msgs = value.filter((item): item is string => typeof item === "string");
        if (msgs.length > 0) result[key] = msgs;
      } else if (typeof value === "string") {
        result[key] = [value];
      }
    }
  }

  const rawIssues = (payload.issues ?? payload.errors) as unknown;
  if (Array.isArray(rawIssues)) {
    for (const issue of rawIssues) {
      if (issue && typeof issue === "object") {
        const item = issue as Record<string, unknown>;
        const msg = typeof item.message === "string" ? item.message : undefined;
        const pathArr = Array.isArray(item.path) ? item.path : [];
        const field =
          typeof item.field === "string"
            ? item.field
            : typeof pathArr[0] === "string"
              ? pathArr[0]
              : "_form";
        if (msg) {
          result[field] = [...(result[field] ?? []), msg];
        }
      }
    }
  }

  return result;
}

function normalizeSuccessPayload(
  payload: Record<string, unknown>,
  fallback: {
    customerName: string;
    mobileNumber: string;
    city: string;
    serviceId: number;
  }
): SubmissionSuccess {
  const leadObj =
    (payload.lead as Record<string, unknown> | undefined) ??
    (payload.data as Record<string, unknown> | undefined) ??
    payload;

  const rawAssignments =
    (payload.assignments as unknown[]) ??
    (payload.assignedProviders as unknown[]) ??
    (leadObj.assignments as unknown[]) ??
    [];

  const assignedProviders: AssignedProviderView[] = Array.isArray(rawAssignments)
    ? rawAssignments
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .map((item) => {
          const nestedProvider = item.provider as Record<string, unknown> | undefined;
          const nestedNotification = item.notification as Record<string, unknown> | undefined;
          const providerId = Number(item.providerId ?? nestedProvider?.id ?? item.id ?? 0);
          const providerName = String(
            item.providerName ??
              nestedProvider?.name ??
              item.name ??
              (providerId > 0 ? `Provider ${providerId}` : "Provider")
          );
          const notificationStatus =
            typeof item.notificationStatus === "string"
              ? item.notificationStatus
              : typeof nestedNotification?.status === "string"
                ? nestedNotification.status
                : undefined;

          return {
            providerId,
            providerName,
            isMandatory: Boolean(item.isMandatory),
            notificationStatus,
          };
        })
    : [];

  return {
    leadId: String(leadObj.id ?? payload.leadId ?? "created"),
    customerName: String(leadObj.customerName ?? fallback.customerName),
    mobileNumber: String(leadObj.mobileNumber ?? fallback.mobileNumber),
    city: String(leadObj.city ?? fallback.city),
    serviceId: Number(leadObj.serviceId ?? fallback.serviceId),
    status: String(leadObj.status ?? payload.status ?? "DISTRIBUTED"),
    pendingReason:
      typeof (leadObj.pendingReason ?? payload.pendingReason) === "string"
        ? String(leadObj.pendingReason ?? payload.pendingReason)
        : null,
    assignedProviders,
    message: typeof payload.message === "string" ? payload.message : undefined,
  };
}

export default function RequestServicePage() {
  const [customerName, setCustomerName] = useState("");
  const [mobileNumber, setMobileNumber] = useState("");
  const [city, setCity] = useState("");
  const [serviceId, setServiceId] = useState<number>(1);
  const [description, setDescription] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [successResult, setSuccessResult] = useState<SubmissionSuccess | null>(null);
  const [errorResult, setErrorResult] = useState<SubmissionError | null>(null);

  const selectedService =
    SERVICE_OPTIONS.find((s) => s.id === serviceId) ?? SERVICE_OPTIONS[0];

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSubmitting(true);
    setSuccessResult(null);
    setErrorResult(null);

    const trimmedPayload = {
      customerName: customerName.trim(),
      mobileNumber: mobileNumber.trim(),
      city: city.trim(),
      serviceId: Number(serviceId),
      description: description.trim(),
    };

    try {
      const res = await fetch("/api/leads", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(trimmedPayload),
      });

      let data: Record<string, unknown> = {};
      try {
        data = (await res.json()) as Record<string, unknown>;
      } catch {
        data = {};
      }

      if (res.status === 201 || res.ok) {
        const normalized = normalizeSuccessPayload(data, trimmedPayload);
        setSuccessResult(normalized);
        setCustomerName("");
        setMobileNumber("");
        setCity("");
        setDescription("");
        return;
      }

      const message =
        (typeof data.error === "string" && data.error) ||
        (typeof data.message === "string" && data.message) ||
        (res.status === 409
          ? "An enquiry with this mobile number already exists for the selected service."
          : res.status === 400
            ? "Please check the highlighted form fields and try again."
            : `Request failed with status ${res.status}.`);

      setErrorResult({
        statusCode: res.status,
        kind:
          res.status === 409
            ? "duplicate"
            : res.status === 400
              ? "validation"
              : "server",
        message,
        fieldErrors: normalizeFieldErrors(data),
      });
    } catch (err) {
      setErrorResult({
        statusCode: 0,
        kind: "server",
        message:
          err instanceof Error
            ? `Network error: ${err.message}`
            : "Network error while submitting enquiry.",
        fieldErrors: {},
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="space-y-2">
        <div className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800">
          <Send className="h-3.5 w-3.5" />
          <span>Public Customer Enquiry</span>
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-zinc-900 sm:text-3xl dark:text-zinc-50">
          Request a Service
        </h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Submit your service requirement below. Prowider automatically routes
          each enquiry to 3 eligible providers and dispatches instant notifications.
        </p>
      </div>

      {/* 201 Success Result Banner */}
      {successResult && (
        <div
          role="status"
          className={`rounded-xl border p-5 shadow-sm ${
            successResult.status === "DISTRIBUTED"
              ? "border-emerald-200 bg-emerald-50 text-emerald-950 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-100"
              : "border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-100"
          }`}
        >
          <div className="flex items-start gap-3">
            {successResult.status === "DISTRIBUTED" ? (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Clock className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
            )}
            <div className="flex-1 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-semibold">
                  {successResult.status === "DISTRIBUTED"
                    ? "Enquiry Submitted & Distributed"
                    : "Enquiry Recorded — Pending Allocation"}
                </h2>
                <span className="rounded-md bg-white/80 px-2.5 py-0.5 font-mono text-xs font-medium text-zinc-800 ring-1 ring-inset ring-black/10 dark:bg-zinc-900 dark:text-zinc-200 dark:ring-white/10">
                  Lead ID: {successResult.leadId}
                </span>
              </div>

              <p className="text-sm opacity-90">
                {successResult.customerName} ({successResult.mobileNumber}) •{" "}
                {successResult.city} • Service {successResult.serviceId}
              </p>

              {successResult.status === "PENDING_ALLOCATION" && (
                <div className="rounded-lg border border-amber-300/70 bg-white/70 p-3 text-sm dark:border-amber-800/70 dark:bg-zinc-900/60">
                  <span className="font-semibold">Allocation Reason: </span>
                  <span>
                    {successResult.pendingReason ||
                      "Insufficient eligible provider capacity at this time. No quotas were deducted."}
                  </span>
                </div>
              )}

              {successResult.assignedProviders.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-semibold uppercase tracking-wide opacity-80">
                    Assigned Providers ({successResult.assignedProviders.length})
                  </p>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {successResult.assignedProviders.map((provider) => (
                      <div
                        key={provider.providerId || provider.providerName}
                        className="rounded-lg border border-emerald-200/80 bg-white p-3 text-zinc-900 shadow-xs dark:border-emerald-800/60 dark:bg-zinc-900 dark:text-zinc-100"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold">
                            {provider.providerName}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                              provider.isMandatory
                                ? "bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300"
                                : "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                            }`}
                          >
                            {provider.isMandatory ? "Mandatory" : "Pool"}
                          </span>
                        </div>
                        {provider.notificationStatus && (
                          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                            Notification: {provider.notificationStatus}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="pt-1">
                <Link
                  href="/dashboard"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold underline underline-offset-4 hover:opacity-80"
                >
                  <span>View live updates on Provider Dashboard</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 409 Duplicate / 400 Validation Error Banner */}
      {errorResult && (
        <div
          role="alert"
          className={`rounded-xl border p-4 shadow-sm ${
            errorResult.kind === "duplicate"
              ? "border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
              : "border-red-300 bg-red-50 text-red-950 dark:border-red-800 dark:bg-red-950/40 dark:text-red-100"
          }`}
        >
          <div className="flex items-start gap-3">
            {errorResult.kind === "duplicate" ? (
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
            ) : (
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red-600 dark:text-red-400" />
            )}
            <div className="flex-1 space-y-1.5 text-sm">
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold">
                  {errorResult.kind === "duplicate"
                    ? "Duplicate Enquiry Rejected (409 Conflict)"
                    : errorResult.kind === "validation"
                      ? "Validation Error (400 Bad Request)"
                      : "Submission Failed"}
                </p>
                {errorResult.statusCode > 0 && (
                  <span className="font-mono text-xs opacity-75">
                    HTTP {errorResult.statusCode}
                  </span>
                )}
              </div>
              <p>{errorResult.message}</p>
              {errorResult.kind === "duplicate" && (
                <p className="text-xs opacity-85">
                  Each mobile number can only submit once per service type. You
                  may still submit an enquiry for a different service.
                </p>
              )}
              {Object.keys(errorResult.fieldErrors).length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">
                  {Object.entries(errorResult.fieldErrors).map(([field, msgs]) => (
                    <li key={field}>
                      <span className="font-semibold">{field}:</span>{" "}
                      {msgs.join(", ")}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Enquiry Form */}
      <form
        onSubmit={handleSubmit}
        className="space-y-5 rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm sm:p-8 dark:border-zinc-800 dark:bg-zinc-900"
      >
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="customerName"
              className="flex items-center gap-1.5 text-sm font-medium text-zinc-800 dark:text-zinc-200"
            >
              <User className="h-4 w-4 text-zinc-400" />
              <span>Customer Name</span>
              <span className="text-red-500">*</span>
            </label>
            <input
              id="customerName"
              name="customerName"
              type="text"
              required
              minLength={2}
              maxLength={100}
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="e.g., Aarav Sharma"
              className="w-full rounded-lg border border-zinc-300 bg-white px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
            {errorResult?.fieldErrors.customerName && (
              <p className="text-xs text-red-600 dark:text-red-400">
                {errorResult.fieldErrors.customerName.join(", ")}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="mobileNumber"
              className="flex items-center gap-1.5 text-sm font-medium text-zinc-800 dark:text-zinc-200"
            >
              <Phone className="h-4 w-4 text-zinc-400" />
              <span>Mobile Number</span>
              <span className="text-red-500">*</span>
            </label>
            <input
              id="mobileNumber"
              name="mobileNumber"
              type="tel"
              required
              value={mobileNumber}
              onChange={(e) => setMobileNumber(e.target.value)}
              placeholder="e.g., +91 98765 43210"
              className="w-full rounded-lg border border-zinc-300 bg-white px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              10–15 digits required (spaces, dashes, and + are stripped automatically).
            </p>
            {errorResult?.fieldErrors.mobileNumber && (
              <p className="text-xs text-red-600 dark:text-red-400">
                {errorResult.fieldErrors.mobileNumber.join(", ")}
              </p>
            )}
          </div>
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="city"
              className="flex items-center gap-1.5 text-sm font-medium text-zinc-800 dark:text-zinc-200"
            >
              <MapPin className="h-4 w-4 text-zinc-400" />
              <span>City</span>
              <span className="text-red-500">*</span>
            </label>
            <input
              id="city"
              name="city"
              type="text"
              required
              minLength={2}
              maxLength={80}
              value={city}
              onChange={(e) => setCity(e.target.value)}
              placeholder="e.g., Bengaluru"
              className="w-full rounded-lg border border-zinc-300 bg-white px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
            {errorResult?.fieldErrors.city && (
              <p className="text-xs text-red-600 dark:text-red-400">
                {errorResult.fieldErrors.city.join(", ")}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="serviceId"
              className="flex items-center gap-1.5 text-sm font-medium text-zinc-800 dark:text-zinc-200"
            >
              <ShieldCheck className="h-4 w-4 text-zinc-400" />
              <span>Service Type</span>
              <span className="text-red-500">*</span>
            </label>
            <select
              id="serviceId"
              name="serviceId"
              value={serviceId}
              onChange={(e) => setServiceId(Number(e.target.value))}
              className="w-full rounded-lg border border-zinc-300 bg-white px-3.5 py-2.5 text-sm text-zinc-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            >
              {SERVICE_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              {selectedService.routingHint}
            </p>
            {errorResult?.fieldErrors.serviceId && (
              <p className="text-xs text-red-600 dark:text-red-400">
                {errorResult.fieldErrors.serviceId.join(", ")}
              </p>
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="description"
            className="text-sm font-medium text-zinc-800 dark:text-zinc-200"
          >
            Description of the Requirement <span className="text-red-500">*</span>
          </label>
          <textarea
            id="description"
            name="description"
            required
            rows={4}
            minLength={5}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe your service requirement, timeline, and any specific preferences..."
            className="w-full rounded-lg border border-zinc-300 bg-white px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
          />
          {errorResult?.fieldErrors.description && (
            <p className="text-xs text-red-600 dark:text-red-400">
              {errorResult.fieldErrors.description.join(", ")}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-3 border-t border-zinc-100 pt-4 sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800">
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Enquiries are routed immediately to 3 eligible providers when capacity is available.
          </p>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Submitting...</span>
              </>
            ) : (
              <>
                <Send className="h-4 w-4" />
                <span>Submit Enquiry</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
