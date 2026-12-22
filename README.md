# Prowider — Lead Generation & Automated Distribution Platform

Prowider is a full-stack lead generation, automated service-provider distribution, quota & subscription management, and operational testing platform built with **Next.js 16 (App Router)**, **MongoDB Atlas**, and **Prisma ORM** (`provider = "mongodb"`).

---

## Project Overview

Customers submit service enquiries for one of three services (`Service 1`, `Service 2`, or `Service 3`). Each incoming enquiry is validated, deduplicated per `(mobileNumber, serviceId)`, and automatically distributed in a single MongoDB replica-set ACID transaction to **3 distinct eligible providers** out of 8 registered providers according to deterministic mandatory + round-robin pool rules.

When eligible providers do not have remaining quota (or enough providers cannot be matched), the lead is safely recorded with `PENDING_ALLOCATION` status and a clear `pendingReason` so it can be retried once provider quotas or statuses recover.

### Distribution Rules (Seeded Topology)

| Service | Mandatory Providers | Round-Robin Pool | Total Assigned per Lead |
| :--- | :--- | :--- | :--- |
| **Service 1** | Provider 1 | Providers 2, 3, 4 | 3 |
| **Service 2** | Provider 5 | Providers 6, 7, 8 | 3 |
| **Service 3** | Providers 1, 4 | Providers 2, 3, 5, 6, 7, 8 | 3 |

- **Providers 1–4** serve `Service 1` and `Service 3`.
- **Providers 5–8** serve `Service 2` and `Service 3`.
- Each provider starts with a `monthlyQuota` of `10` and `remainingQuota` of `10` (`isActive: true`, `subscriptionStatus: ACTIVE`).

---

## Key Features

- **Public Customer Enquiry Portal (`/request-service`)**:
  - Validates `customerName`, `mobileNumber` (normalizes by stripping non-digits; requires 10–15 digits), `city`, `serviceId` (`1 | 2 | 3`), and `description` via Zod.
  - Prevents duplicate submissions for the same normalized `(mobileNumber, serviceId)` pair via a MongoDB unique index (`409 Conflict`).
  - Immediately displays assigned providers or the `PENDING_ALLOCATION` reason.
- **Concurrency-Safe Lead Distribution**:
  - Uses **MongoDB Atlas replica-set ACID transactions (`prisma.$transaction`)**, **Prisma `P2034` write-conflict retry handling**, a persistent round-robin cursor (`ServiceAllocationState.lastPoolProviderId` + `version`), and **atomic conditional `remainingQuota > 0` decrements** so simultaneous enquiries never over-allocate quota or deadlock.
- **Unified Real-Time Provider Dashboard (`/dashboard`)**:
  - Connects to `GET /api/events` via `EventSource` (Server-Sent Events) to auto-refresh live metrics and provider tables without manual browser reloads.
  - Supports global search (customer name, mobile, city, description), service filtering, per-provider pagination, quota progress bars, and `Request Subscription` actions.
- **HMAC-Signed Payment Webhooks & Idempotency**:
  - `POST /api/subscribe` creates a `PENDING` payment (`orderId`); subscriptions **only** activate when `POST /api/webhook/payment-success` receives a valid HMAC-SHA256 signature (`crypto.timingSafeEqual`) and a fresh `eventId` (enforced via unique index on `WebhookEvent.eventId`).
- **Resilient Notification Tracking & Recovery**:
  - Every `LeadAssignment` generates a `NotificationLog` (`PENDING` → `SENT` or `FAILED` with `attempts` and `lastError`). Supports optional SMTP delivery with automatic simulated fallback and fault-injection testing (`simulateEmailFail`).
- **Passcode-Gated Testing & Operations Panel (`/test-tools`)**:
  - Protected by an HTTP-only HMAC-SHA256 signed session cookie (`prowider_test_session`) validated against `TEST_TOOLS_PASSCODE`.
  - Includes simultaneous lead stress testing (1 / 10 / 20 concurrent leads), duplicate lead testing, payment webhook simulation (success, failure, duplicate `eventId`, invalid signature), provider toggles, and retry controls for pending allocations and failed notifications.

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Framework** | Next.js `16.5.3` (App Router, Turbopack), React `19.3.1`, TypeScript `^5` |
| **Styling & UI** | Tailwind CSS `4.3.3` (`@tailwindcss/turbopack`), `lucide-react` `^1.94.0` |
| **Database & ORM** | MongoDB Atlas (M0+ Replica Set), Prisma ORM (`@prisma/client` / `prisma` `^6.19.3`, `provider = "mongodb"`) |
| **Validation** | Zod `^4.6.7` |
| **Testing & Tooling** | Vitest `^5.1.2`, ESLint `^10`, `tsx` `^4.23.16` |

---

## Local Setup Instructions

> [!NOTE]
> **Database & Driver Setup Notice:** Ensure a MongoDB Atlas replica-set cluster is provisioned and your `DATABASE_URL` / Prisma MongoDB client configuration is finalized in `.env` before executing the schema push or seed commands below. Multi-document `prisma.$transaction(...)` requires a MongoDB replica set (which MongoDB Atlas M0 provides out of the box).

### 1. Prerequisites

- **Node.js** 20+ and **npm**
- **MongoDB Atlas** cluster (M0 Free Tier or higher — replica set enabled by default)

### 2. Install Dependencies

```bash
npm install
```

### 3. Configure Environment Variables

Copy `.env.example` to `.env` and fill in your MongoDB Atlas connection string and secrets:

```bash
cp .env.example .env
```

| Variable | Required | Default / Format in `.env.example` | Purpose |
| :--- | :--- | :--- | :--- |
| `DATABASE_URL` | Yes | `mongodb+srv://<username>:<password>@<cluster>.mongodb.net/prowider?retryWrites=true&w=majority` | MongoDB Atlas SRV connection string used by Prisma (`provider = "mongodb"`). |
| `WEBHOOK_SECRET` | Yes | `prowider_webhook_secret_change_in_production` | Server-only secret used to sign & verify HMAC-SHA256 payment webhooks (and session cookie key derivation). |
| `TEST_TOOLS_PASSCODE` | Yes | `prowider-eval-2026` | Server-only passcode required to unlock `/test-tools` and `/api/test-tools/*`. |
| `SMTP_HOST` | No | *(commented out)* | Optional SMTP hostname for real email notifications (falls back to simulated transport when omitted). |
| `SMTP_PORT` | No | *(commented out)* | Optional SMTP port (e.g., `587`). |
| `SMTP_USER` | No | *(commented out)* | Optional SMTP username. |
| `SMTP_PASS` | No | *(commented out)* | Optional SMTP password. |
| `SMTP_FROM` | No | *(commented out)* | Optional sender address (e.g., `notifications@prowider.local`). |

### 4. Initialize MongoDB Atlas Schema, Indexes & Seed Data

> [!IMPORTANT]
> **Database Finalization:** With `provider = "mongodb"`, Prisma uses `prisma db push` (not `prisma migrate`) to synchronize collections and unique indexes (`Lead`, `LeadAssignment`, `WebhookEvent`, `ProviderService`, `Payment`, `NotificationLog`).

Generate the Prisma client, push the schema and unique indexes to MongoDB Atlas, and run [prisma/seed.ts](file:///d:/VII/New%20folder/prisma/seed.ts):

```bash
npm run db:generate
npm run db:push
npm run db:seed
```

`npm run db:seed` executes `tsx prisma/seed.ts` and idempotently upserts:
- **3 Services** (`Service 1`, `Service 2`, `Service 3`)
- **3 `ServiceAllocationState` documents** (initial `lastPoolProviderId: null`, `version: 0`)
- **8 Providers** (`Provider 1`–`Provider 8`), each with `monthlyQuota: 10`, `remainingQuota: 10`, `isActive: true`, and `subscriptionStatus: "ACTIVE"`, linked via `ProviderService`.

### 5. Development, Build & Test Commands

```bash
# Start local development server (http://localhost:3000)
npm run dev

# Run ESLint checks
npm run lint

# Run automated test suite (Vitest)
npm run test

# Generate Prisma client and create production build
npm run build

# Start production server (after build)
npm run start
```

---

## Deployment Instructions (MongoDB Atlas + Vercel / Render)

### 1. MongoDB Atlas Configuration

1. Create an **M0 (or higher) Cluster** in MongoDB Atlas (replica set is automatic, enabling Prisma ACID `$transaction`).
2. Under **Database Access**, create a user with `readWrite` privileges on the `prowider` database.
3. Under **Network Access**, allow your hosting provider's outbound IPs (for serverless platforms like **Vercel** without static IPs, add `0.0.0.0/0` paired with strong credentials).
4. Use the SRV URI with `?retryWrites=true&w=majority` as `DATABASE_URL` and run `npm run db:push` and `npm run db:seed` once against the production cluster.

### 2. Deploying to Render (Recommended for Persistent SSE)

Render runs Next.js as a single long-lived Node.js process, keeping `globalThis.__prowiderEmitter` active in memory across all `/api/events` SSE subscribers:

- **Build Command:** `npm install && npm run build`
- **Start Command:** `npm run start`
- **Environment Variables:** `DATABASE_URL`, `WEBHOOK_SECRET`, `TEST_TOOLS_PASSCODE` (plus optional `SMTP_*`).

### 3. Deploying to Vercel

- **Framework Preset:** Next.js (`build` script already runs `prisma generate && next build`).
- **Environment Variables:** Set `DATABASE_URL`, `WEBHOOK_SECRET`, `TEST_TOOLS_PASSCODE` (plus optional `SMTP_*`) in Project Settings.
- **SSE Note:** Because Vercel Serverless Functions can scale across isolated instances, `GET /api/events` shares `globalThis.__prowiderEmitter` within warm function instances; for cross-instance real-time fan-out in multi-instance serverless deployments, pair the event bus with an external pub/sub adapter (e.g., Redis) or deploy on a single-process Node host such as Render.

---

## Evaluator Quickstart

1. **Open the Overview (`/`)**: Review the platform topology, distribution rules, and quick navigation links.
2. **Watch Real-Time Updates (`/dashboard`)**: Open the Unified Provider Dashboard in a second tab. Verify the **Live SSE** status indicator is connected (`GET /api/events`).
3. **Submit a Customer Enquiry (`/request-service`)**:
   - Fill out Customer Name, Mobile Number (10–15 digits), City, Service (`Service 1`, `Service 2`, or `Service 3`), and Description.
   - Verify the `201` response lists the 3 assigned providers (e.g., for Service 1: mandatory Provider 1 plus two round-robin providers from `[2, 3, 4]`), and confirm the `/dashboard` tab updates automatically.
   - Re-submit the same mobile number and service to confirm `409 Conflict` duplicate protection.
4. **Unlock the Testing & Operations Panel (`/test-tools`)**:
   - **Passcode Note:** `/test-tools` and all `/api/test-tools/*` endpoints are gated by the server-side `TEST_TOOLS_PASSCODE` environment variable (never hardcoded in client-side code). Check your `.env` file for the active passcode (`.env.example` provides `prowider-eval-2026` for local evaluation).
   - Once unlocked, you can:
     - Trigger **1 / 10 / 20 simultaneous leads** to verify MongoDB `$transaction` + `P2034` retry concurrency, round-robin rotation, and quota enforcement (`PENDING_ALLOCATION` once quotas hit `0`).
     - Toggle `simulateEmailFail` on a provider, submit a lead, inspect the failed `NotificationLog`, disable the fault flag, and click **Retry Failed Notifications**.
     - Create a pending subscription (`POST /api/subscribe`) and test **Valid Webhook**, **Failed Payment Webhook**, **Duplicate Event ID**, and **Invalid Signature** verification.
     - Re-process pending leads via **Retry Pending Allocations** after quotas are replenished.

---

## API Reference

For full JSON request/response schemas, status codes, MongoDB ER diagram, and concurrency/security details, see [docs/ARCHITECTURE.md](file:///d:/VII/New%20folder/docs/ARCHITECTURE.md).

| Endpoint | Method | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `/api/leads` | `POST` | Public | Validate, deduplicate, and distribute a new customer enquiry to 3 providers (or mark `PENDING_ALLOCATION`). |
| `/api/dashboard` | `GET` | Public | Fetch summary metrics and all 8 providers with filtered, paginated assigned leads. |
| `/api/events` | `GET` | Public | Server-Sent Events (SSE) stream pushing real-time dashboard state updates. |
| `/api/subscribe` | `POST` | Public | Create a `PENDING` subscription payment (`orderId`) for a provider (does not activate until webhook). |
| `/api/webhook/payment-success` | `POST` | HMAC-SHA256 | Verify webhook signature & `eventId` idempotency, then activate subscription & replenish quota on success. |
| `/api/test-tools/auth` | `GET`, `POST`, `DELETE` | Passcode / Cookie | Check session status, unlock via `TEST_TOOLS_PASSCODE` (sets `prowider_test_session`), or log out. |
| `/api/test-tools/state` | `GET` | Test Session | Inspect providers, pending allocations, failed notifications, payments, and webhook logs. |
| `/api/test-tools/simulate-leads` | `POST` | Test Session | Generate 1, 10, or 20 simultaneous leads or run a duplicate `(mobileNumber, serviceId)` test. |
| `/api/test-tools/simulate-webhook` | `POST` | Test Session | Simulate signed success/failure webhooks, duplicate `eventId` replay, or invalid signature rejection. |
| `/api/test-tools/provider-toggle` | `POST` | Test Session | Toggle provider `isActive` or `simulateEmailFail` flags for operational/fault testing. |
| `/api/test-tools/retry-allocations` | `POST` | Test Session | Re-attempt distribution for leads currently in `PENDING_ALLOCATION`. |
| `/api/test-tools/retry-notifications` | `POST` | Test Session | Re-attempt email delivery for `NotificationLog` entries in `FAILED` (or `PENDING`) state. |
#   P r o W i d e r  
 