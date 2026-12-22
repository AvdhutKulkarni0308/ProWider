import Link from "next/link";
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  GitBranch,
  LayoutDashboard,
  Layers,
  MailCheck,
  Send,
  ShieldCheck,
  Users,
  Wrench,
} from "lucide-react";

const SERVICES = [
  {
    id: 1,
    name: "Service 1",
    subtitle: "Core Service 1 Enquiries",
    mandatory: "Provider 1",
    pool: "Providers 2, 3, 4 (2 selected via rotation)",
    accent: "indigo",
  },
  {
    id: 2,
    name: "Service 2",
    subtitle: "Core Service 2 Enquiries",
    mandatory: "Provider 5",
    pool: "Providers 6, 7, 8 (2 selected via rotation)",
    accent: "emerald",
  },
  {
    id: 3,
    name: "Service 3",
    subtitle: "Cross-Network Service 3 Enquiries",
    mandatory: "Providers 1 & 4",
    pool: "Providers 2, 3, 5, 6, 7, 8 (1 selected via rotation)",
    accent: "amber",
  },
] as const;

const PROVIDER_GROUPS = [
  {
    range: "Providers 1 – 4",
    services: "Service 1 & Service 3",
    mandatoryRole: "Provider 1 (S1 & S3), Provider 4 (S3)",
    quota: "10 leads / month each",
  },
  {
    range: "Providers 5 – 8",
    services: "Service 2 & Service 3",
    mandatoryRole: "Provider 5 (S2), Pool rotation (S3)",
    quota: "10 leads / month each",
  },
] as const;

const DISTRIBUTION_RULES = [
  {
    title: "3-Provider Allocation",
    description:
      "Every qualified lead is routed to 3 active providers: mandatory provider(s) for the chosen service first, plus remaining slots from the rotation pool.",
    icon: GitBranch,
  },
  {
    title: "Deadlock-Free Concurrency",
    description:
      "Row-level database locking, persistent per-service rotation cursors, and atomic quota decrements prevent over-allocation under simultaneous bursts.",
    icon: ShieldCheck,
  },
  {
    title: "Pending Allocation Fallback",
    description:
      "If a mandatory provider is inactive/exhausted or fewer than 3 eligible providers have quota, the lead is saved as PENDING_ALLOCATION with zero partial quota loss.",
    icon: Clock,
  },
  {
    title: "Duplicate & Webhook Safety",
    description:
      "Duplicate mobile + service submissions return 409 Conflict. Subscription renewals activate only upon HMAC-SHA256 verified payment webhooks.",
    icon: MailCheck,
  },
] as const;

export default function HomePage() {
  return (
    <div className="space-y-10">
      {/* Hero */}
      <section className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm sm:p-10 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="max-w-3xl space-y-4">
          <div className="inline-flex items-center gap-2 rounded-full bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700 ring-1 ring-inset ring-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:ring-indigo-800">
            <Layers className="h-3.5 w-3.5" />
            <span>Automated Lead Routing Engine</span>
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-zinc-900 sm:text-4xl dark:text-zinc-50">
            Prowider Lead Generation &amp; Distribution
          </h1>
          <p className="text-base leading-relaxed text-zinc-600 sm:text-lg dark:text-zinc-300">
            Capture customer service enquiries and automatically distribute each
            lead to 3 eligible providers across 3 services and 8 providers—with
            mandatory routing rules, persistent round-robin rotation, atomic
            monthly quotas, and live dashboard updates.
          </p>
        </div>

        <div className="mt-8 grid gap-4 sm:grid-cols-3">
          <Link
            href="/request-service"
            className="group flex flex-col justify-between rounded-xl border border-indigo-200 bg-indigo-600 p-5 text-white shadow-sm transition hover:bg-indigo-700 dark:border-indigo-700"
          >
            <div className="flex items-center justify-between">
              <Send className="h-5 w-5" />
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </div>
            <div className="mt-4">
              <h2 className="text-base font-semibold">Submit Enquiry</h2>
              <p className="mt-1 text-xs text-indigo-100">
                Public customer form to create a new lead and view instant allocation.
              </p>
            </div>
          </Link>

          <Link
            href="/dashboard"
            className="group flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50 p-5 transition hover:border-indigo-300 hover:bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-indigo-700 dark:hover:bg-zinc-900"
          >
            <div className="flex items-center justify-between text-indigo-600 dark:text-indigo-400">
              <LayoutDashboard className="h-5 w-5" />
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </div>
            <div className="mt-4">
              <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
                Provider Dashboard
              </h2>
              <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                Live SSE-powered view of all 8 providers, quotas, subscriptions, and leads.
              </p>
            </div>
          </Link>

          <Link
            href="/test-tools"
            className="group flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50 p-5 transition hover:border-indigo-300 hover:bg-white dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-indigo-700 dark:hover:bg-zinc-900"
          >
            <div className="flex items-center justify-between text-zinc-700 dark:text-zinc-300">
              <Wrench className="h-5 w-5" />
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
            </div>
            <div className="mt-4">
              <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-50">
                Test Tools
              </h2>
              <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                Passcode-gated concurrency tester, webhook simulator, and retry controls.
              </p>
            </div>
          </Link>
        </div>
      </section>

      {/* 3 Services Matrix */}
      <section className="space-y-4">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
              3 Configured Services
            </h2>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">
              Every service routes each lead to 3 providers combining mandatory
              assignments and round-robin pool selection.
            </p>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          {SERVICES.map((svc) => (
            <div
              key={svc.id}
              className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
            >
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center rounded-md bg-zinc-100 px-2.5 py-1 text-xs font-semibold text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
                  ID #{svc.id}
                </span>
                <span className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                  3 Providers / Lead
                </span>
              </div>
              <h3 className="mt-3 text-lg font-semibold text-zinc-900 dark:text-zinc-50">
                {svc.name}
              </h3>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                {svc.subtitle}
              </p>
              <dl className="mt-4 space-y-2 border-t border-zinc-100 pt-4 text-xs dark:border-zinc-800">
                <div className="flex justify-between gap-2">
                  <dt className="font-medium text-zinc-500 dark:text-zinc-400">
                    Mandatory:
                  </dt>
                  <dd className="text-right font-semibold text-zinc-900 dark:text-zinc-100">
                    {svc.mandatory}
                  </dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="font-medium text-zinc-500 dark:text-zinc-400">
                    Rotation Pool:
                  </dt>
                  <dd className="text-right text-zinc-700 dark:text-zinc-300">
                    {svc.pool}
                  </dd>
                </div>
              </dl>
            </div>
          ))}
        </div>
      </section>

      {/* 8 Providers + Distribution Rules */}
      <section className="grid gap-6 lg:grid-cols-5">
        <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm lg:col-span-2 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center gap-2.5">
            <Users className="h-5 w-5 text-indigo-600 dark:text-indigo-400" />
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">
              8 Service Providers
            </h2>
          </div>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            Providers begin active with a monthly capacity of 10 leads each and
            automated email notification delivery.
          </p>

          <div className="mt-5 space-y-3">
            {PROVIDER_GROUPS.map((group) => (
              <div
                key={group.range}
                className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-950"
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
                    {group.range}
                  </span>
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {group.quota}
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-zinc-600 dark:text-zinc-400">
                  <span className="font-medium text-zinc-800 dark:text-zinc-200">
                    Services:
                  </span>{" "}
                  {group.services}
                </p>
                <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                  <span className="font-medium text-zinc-800 dark:text-zinc-200">
                    Roles:
                  </span>{" "}
                  {group.mandatoryRole}
                </p>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm lg:col-span-3 dark:border-zinc-800 dark:bg-zinc-900">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">
            Automatic Distribution Rules
          </h2>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Transactional guarantees enforced on every enquiry submission.
          </p>

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            {DISTRIBUTION_RULES.map(({ title, description, icon: Icon }) => (
              <div
                key={title}
                className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800"
              >
                <div className="flex items-center gap-2 text-indigo-600 dark:text-indigo-400">
                  <Icon className="h-4 w-4 shrink-0" />
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
                    {title}
                  </h3>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  {description}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
