# Prowider Architecture & Technical Reference

This document details the system architecture, MongoDB Atlas + Prisma schema, concurrency-safe lead distribution algorithm, webhook security & idempotency model, notification error recovery, real-time SSE event bus, deployment topology, and API specifications for **Prowider**.

> [!NOTE]
> **Database & Driver Setup Notice:** Sections covering database collections, unique indexes, and persistence endpoints assume a MongoDB Atlas replica-set cluster (M0 or higher) configured via `DATABASE_URL` and finalized Prisma client generation (`npm run db:generate` / `npm run db:push` / `npm run db:seed`). See [README.md](file:///d:/VII/New%20folder/README.md#local-setup-instructions) for setup steps.

---

## 1. System Overview

```mermaid
flowchart LR
    Customer["Customer (/request-service)"] -->|"POST /api/leads"| LeadsAPI["Lead Distribution Engine"]
    LeadsAPI -->|"M0 Replica-Set $transaction\n+ P2034 Retry"| MongoDB[("MongoDB Atlas (Prisma)")]
    LeadsAPI -->|"NotificationLog"| Notifier["Notification Service"]
    LeadsAPI -->|"emit event"| EventBus["globalThis.__prowiderEmitter"]

    Dashboard["Provider Dashboard (/dashboard)"] -->|"GET /api/dashboard"| DashAPI["Dashboard Query API"]
    Dashboard <-->|"SSE GET /api/events"| EventBus
    Dashboard -->|"POST /api/subscribe"| SubAPI["Subscription API (PENDING)"]

    Gateway["Payment Gateway / Test Simulator"] -->|"POST /api/webhook/payment-success\n(HMAC-SHA256)"| WebhookAPI["Webhook Handler"]
    WebhookAPI -->|"timingSafeEqual + eventId unique index"| MongoDB
    WebhookAPI -->|"emit provider_updated / quota_updated"| EventBus

    Ops["Evaluator (/test-tools)"] -->|"POST /api/test-tools/auth"| TestAuth["HMAC Cookie Gate"]
    Ops -->|"POST /api/test-tools/*"| TestAPIs["Test & Recovery Endpoints"]
```

---

## 2. Database Schema & ER Diagram (MongoDB + Prisma)

Defined in [prisma/schema.prisma](file:///d:/VII/New%20folder/prisma/schema.prisma) using `provider = "mongodb"`.

Every Prisma MongoDB model maps its primary key to `_id` via `@map("_id")`:
- Numeric-ID catalog/state models (`Service`, `ServiceAllocationState`, `Provider`) use integer `_id` values (`1..3`, `1..8`).
- Transactional/event models (`ProviderService`, `Lead`, `LeadAssignment`, `NotificationLog`, `Payment`, `WebhookEvent`) use MongoDB ObjectIds (`@id @default(auto()) @map("_id") @db.ObjectId`) and explicit `@@unique` indexes instead of SQL composite primary keys.

```mermaid
erDiagram
    Service ||--|| ServiceAllocationState : "has cursor"
    Service ||--o{ ProviderService : "offered by"
    Provider ||--o{ ProviderService : "offers"
    Service ||--o{ Lead : "receives"
    Lead ||--o{ LeadAssignment : "distributed via"
    Provider ||--o{ LeadAssignment : "assigned"
    LeadAssignment ||--o| NotificationLog : "triggers"
    Provider ||--o{ NotificationLog : "notified"
    Provider ||--o{ Payment : "initiates"
    Payment ||--o{ WebhookEvent : "updated by"

    Service {
        int id PK "_id"
        string name UK
        string description
        int[] mandatoryProviderIds
        int[] poolProviderIds
        int requiredProviders
    }

    ServiceAllocationState {
        int serviceId PK,FK "_id"
        int lastPoolProviderId
        int version
        datetime updatedAt
    }

    Provider {
        int id PK "_id"
        string name UK
        string email UK
        int monthlyQuota
        int remainingQuota
        boolean isActive
        SubscriptionStatus subscriptionStatus
        boolean simulateEmailFail
        datetime createdAt
        datetime updatedAt
    }

    ProviderService {
        string id PK "_id ObjectId"
        int providerId "UK with serviceId"
        int serviceId "UK with providerId"
    }

    Lead {
        string id PK "_id ObjectId"
        string customerName
        string mobileNumber "UK with serviceId"
        string city
        int serviceId "UK with mobileNumber"
        string description
        LeadStatus status
        string pendingReason
        datetime createdAt
        datetime updatedAt
    }

    LeadAssignment {
        string id PK "_id ObjectId"
        string leadId FK "ObjectId, UK with providerId"
        int providerId FK "UK with leadId"
        boolean isMandatory
        datetime assignedAt
    }

    NotificationLog {
        string id PK "_id ObjectId"
        string leadAssignmentId UK,FK "ObjectId"
        int providerId FK
        string recipientEmail
        NotificationStatus status
        int attempts
        string lastError
        datetime lastAttemptAt
        datetime sentAt
        datetime createdAt
        datetime updatedAt
    }

    Payment {
        string id PK "_id ObjectId"
        string orderId UK
        int providerId FK
        int amount
        string currency
        PaymentStatus status
        datetime createdAt
        datetime updatedAt
    }

    WebhookEvent {
        string id PK "_id ObjectId"
        string eventId UK
        string orderId
        string paymentId FK "ObjectId"
        string eventType
        WebhookProcessStatus status
        string reason
        json payload
        datetime receivedAt
    }
```

### Unique Indexes & Enums

| Index / Enum | Definition | Purpose |
| :--- | :--- | :--- |
| `LeadStatus` | `DISTRIBUTED`, `PENDING_ALLOCATION` | Tracks whether all 3 required providers were assigned or the lead is awaiting quota/availability. |
| `SubscriptionStatus` | `ACTIVE`, `PENDING`, `INACTIVE` | Tracks provider subscription state. Only `ACTIVE` providers receive leads. |
| `NotificationStatus` | `PENDING`, `SENT`, `FAILED` | Tracks email notification lifecycle per `LeadAssignment`. |
| `PaymentStatus` | `PENDING`, `SUCCEEDED`, `FAILED` | Tracks subscription order payment state. |
| `WebhookProcessStatus` | `PROCESSED`, `FAILED_PAYMENT`, `REJECTED_INVALID_SIG`, `REJECTED_DUPLICATE` | Audit trail for every incoming webhook attempt. |
| `Lead` Unique Index | `@@unique([mobileNumber, serviceId])` | Enforces database-level duplicate lead prevention per normalized mobile number + service (`P2002` -> `409 Conflict`). |
| `LeadAssignment` Unique Index | `@@unique([leadId, providerId])` | Guarantees a lead cannot be assigned to the same provider twice. |
| `WebhookEvent` Unique Index | `eventId @unique` | Guarantees strict idempotency for webhook processing. |
| `ProviderService` Unique Index | `@@unique([providerId, serviceId])` | Enforces unique provider-to-service capability mappings without SQL composite `@@id`. |

---

## 3. Automatic Lead Distribution & Concurrency Control (MongoDB Replica Set)

### 3.1 Distribution Rules

Each `Service` specifies `mandatoryProviderIds`, `poolProviderIds`, and `requiredProviders` (default `3`):

1. **Eligibility Criteria**: A provider is eligible only if:
   - `isActive === true`
   - `subscriptionStatus === "ACTIVE"`
   - `remainingQuota > 0`
2. **Mandatory Selection**: All mandatory providers for the requested `serviceId` must be eligible.
   - Service 1: Mandatory `[1]`, Pool `[2, 3, 4]`
   - Service 2: Mandatory `[5]`, Pool `[6, 7, 8]`
   - Service 3: Mandatory `[1, 4]`, Pool `[2, 3, 5, 6, 7, 8]`
3. **Round-Robin Pool Selection**: Remaining slots (`requiredProviders - mandatoryCount`) are filled by scanning `poolProviderIds` circularly starting immediately after `ServiceAllocationState.lastPoolProviderId`.
4. **All-or-Nothing Allocation**: If mandatory providers are unavailable/exhausted or fewer than `requiredProviders` total eligible providers exist, **no partial quota is deducted**; the lead is persisted with `status = PENDING_ALLOCATION` and a descriptive `pendingReason`.

### 3.2 MongoDB Atlas M0 Replica-Set `$transaction`, `P2034` Retries & Atomic Quota Decrements

Under burst load (e.g., 10 or 20 simultaneous `POST /api/leads` requests from `/test-tools`), naive read-then-update logic risks race conditions (over-decrementing `remainingQuota` below `0` or colliding on the round-robin cursor).

Prowider prevents race conditions and write skew using MongoDB Atlas M0's replica-set ACID transactions (`prisma.$transaction`) with optimistic concurrency & atomic conditional updates:

1. **Multi-Document ACID Transaction (`prisma.$transaction`)**:
   - Because MongoDB Atlas M0 runs as a 3-node replica set, Prisma executes the lead creation, `ServiceAllocationState` cursor update, `Provider` quota decrements, `LeadAssignment` inserts, and `NotificationLog` creation inside a single ACID transaction.
   - If any step fails or aborts, **all** writes in the transaction roll back atomically—no partial assignments or orphaned quota deductions occur.
2. **`P2034` Write-Conflict Retry Loop**:
   - Under WiredTiger optimistic concurrency control, when two simultaneous transactions modify the same `ServiceAllocationState` or `Provider` document, MongoDB aborts the conflicting transaction and Prisma raises error code **`P2034`** (*"Transaction failed due to a write conflict or a deadlock"*).
   - The lead distributor wraps `prisma.$transaction(...)` in a bounded retry loop (e.g., up to 5–8 attempts with randomized exponential backoff/jitter) specifically catching `P2034` so concurrent bursts serialize cleanly and succeed without dropping requests.
   - Duplicate `(mobileNumber, serviceId)` errors (`P2002`) are **not** retried—they fail fast and return `409 Conflict`.
3. **Persistent Rotation Cursor with Version Guard (`ServiceAllocationState`)**:
   - `ServiceAllocationState` stores `lastPoolProviderId` and an incrementing `version` integer.
   - Inside `$transaction`, updating `ServiceAllocationState` conditionally on `{ serviceId, version }` (`version: { increment: 1 }`) detects any concurrent cursor movement immediately (triggering a clean `P2034` / conflict retry) and persists round-robin progress across requests and server restarts.
4. **Atomic Conditional `remainingQuota > 0` Decrement**:
   - Each selected provider's quota is decremented inside the transaction using a conditional atomic filter:
     ```ts
     const updated = await tx.provider.updateMany({
       where: {
         id: providerId,
         isActive: true,
         subscriptionStatus: "ACTIVE",
         remainingQuota: { gt: 0 },
       },
       data: {
         remainingQuota: { decrement: 1 },
       },
     });
     ```
   - If `updated.count !== 1` (e.g., another concurrent transaction consumed the last remaining lead), the transaction throws/aborts and retries against fresh provider state—or transitions the lead to `PENDING_ALLOCATION` if no eligible replacement exists. This guarantees `remainingQuota` can **never** drop below `0`.

---

## 4. Webhook Security & Idempotency

Subscriptions are **never** activated directly by `POST /api/subscribe`. Instead, activation requires an asynchronous, cryptographically verified webhook at `POST /api/webhook/payment-success`.

### 4.1 HMAC-SHA256 Signing & Constant-Time Verification

Implemented in [src/lib/webhook-security.ts](file:///d:/VII/New%20folder/src/lib/webhook-security.ts) (server-only, using `process.env.WEBHOOK_SECRET`):

1. **Raw Body Hashing**: The signature is computed over the **exact raw UTF-8 request body** (before `JSON.parse`) using HMAC-SHA256 (`crypto.createHmac("sha256", secret).update(rawBody).digest("hex")`). Incoming `x-prowider-signature` headers (`WEBHOOK_SIGNATURE_HEADER`; handlers may also accept `x-webhook-signature` as a fallback alias) accept either raw 64-character hex or `sha256=<hex>` format.
2. **Constant-Time Comparison**: `verifyWebhookSignature(rawBody, signatureHeader)` validates the hex format, converts both expected and provided hex digests to `Buffer`s, checks equal byte length first (avoiding `RangeError`), and compares them with `crypto.timingSafeEqual(expectedBuf, providedBuf)` to prevent timing side-channel attacks.
3. **Invalid Signature Handling**: Requests missing or failing signature verification are rejected (`401 Unauthorized`) and logged in `WebhookEvent` with `status = REJECTED_INVALID_SIG` without altering `Payment` or `Provider` state.

### 4.2 Unique `eventId` Idempotency

Payment providers frequently retry webhooks on network timeouts. Prowider guarantees at-most-once state application via the unique index on `WebhookEvent.eventId`:

1. Every processed webhook stores a document in `WebhookEvent` keyed by `eventId @unique`.
2. If an incoming verified webhook presents an `eventId` that already exists in `WebhookEvent` (either detected upfront or via `P2002` unique constraint violation), the handler treats it as a duplicate replay:
   - No `Payment` status transition or `Provider` quota replenishment is re-applied.
   - The response clearly indicates duplicate/idempotent handling (`duplicate: true`, `status: "REJECTED_DUPLICATE"`).
3. For a fresh verified `eventId` inside a `$transaction`:
   - **`payment.succeeded`**: Atomically updates `Payment.status = SUCCEEDED`, sets `Provider.subscriptionStatus = ACTIVE`, sets `Provider.isActive = true`, resets/replenishes `Provider.remainingQuota` to `Provider.monthlyQuota`, logs `WebhookEvent` as `PROCESSED`, and emits `provider_updated` / `quota_updated` SSE events.
   - **`payment.failed`**: Updates `Payment.status = FAILED`, keeps provider subscription inactive/pending, logs `WebhookEvent` as `FAILED_PAYMENT`, and emits `provider_updated`.

---

## 5. Notification Error Recovery

Each `LeadAssignment` creates a corresponding `NotificationLog` document (`leadAssignmentId @unique`):

- **Transport & Simulation**: If `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` are configured, notifications attempt SMTP delivery; otherwise Prowider uses an in-process simulated email transport so local evaluation works out of the box.
- **Fault Injection**: Setting `Provider.simulateEmailFail = true` (via `/test-tools` -> `POST /api/test-tools/provider-toggle`) deterministically triggers a simulated delivery failure for that provider.
- **Failure Isolation**: Notification delivery runs **without rolling back** the lead assignment or quota decrement. On failure:
  - `NotificationLog.status` is set to `FAILED`
  - `attempts` is incremented
  - `lastError` and `lastAttemptAt` are persisted
  - `notification_updated` is emitted over the SSE bus so `/dashboard` immediately reflects the `FAILED` badge.
- **Idempotent Retry (`POST /api/test-tools/retry-notifications`)**: Queries `NotificationLog` documents with `status = FAILED` (or `PENDING`), re-attempts delivery using current provider/SMTP configuration, increments `attempts`, and transitions successful deliveries to `SENT` with `sentAt` populated (or updates `lastError` if still failing).

---

## 6. Real-Time SSE Event Bus

Implemented in [src/lib/event-bus.ts](file:///d:/VII/New%20folder/src/lib/event-bus.ts) using a global singleton `EventEmitter` attached to `globalThis.__prowiderEmitter` (`DASHBOARD_EVENT_CHANNEL = "dashboard:event"`, max listeners `100`) so listeners survive Next.js module reloads in development.

- **Published Event Types**:
  - `lead_distributed` — A lead was allocated to 3 providers.
  - `lead_pending` — A lead was saved with `PENDING_ALLOCATION`.
  - `quota_updated` — Provider remaining quota changed (allocation or webhook top-up).
  - `provider_updated` — Provider `isActive`, `subscriptionStatus`, or `simulateEmailFail` changed.
  - `notification_updated` — A `NotificationLog` transitioned to `SENT` or `FAILED`.
- **Client Behavior (`/dashboard`)**: Subscribes to `GET /api/events` via `EventSource`. Any incoming domain event (or stream reconnect) triggers a fresh `GET /api/dashboard` fetch, updating metrics, provider cards, and lead tables in real time.

---

## 7. Complete API Documentation

All JSON endpoints accept and return `application/json` unless noted otherwise.

> [!NOTE]
> **Implementation Alignment:** Endpoint contracts below document the platform API surface across public enquiry, dashboard, SSE, subscription/webhook, and `/test-tools` operations. Database-backed persistence requires MongoDB Atlas (`DATABASE_URL`) and Prisma (`provider = "mongodb"`) setup to be finalized.

### 7.1 `POST /api/leads` — Submit & Distribute Customer Enquiry

Validates customer input, normalizes `mobileNumber`, enforces `(mobileNumber, serviceId)` uniqueness, and runs the transactional lead distributor.

**Request Body**
```json
{
  "customerName": "Aarav Sharma",
  "mobileNumber": "+91 98765-43210",
  "city": "Pune",
  "serviceId": 1,
  "description": "Need an urgent site inspection and quote."
}
```
- `customerName`: string (`2–120` characters, trimmed)
- `mobileNumber`: string; non-digits stripped via `normalizeMobileNumber`, must yield `10–15` digits
- `city`: string (`2–100` characters, trimmed)
- `serviceId`: integer `1 | 2 | 3`
- `description`: string (`3–2000` characters, trimmed)

**Responses**
- **`201 Created`** (`LeadSubmissionResponseDTO`, distributed or pending allocation):
```json
{
  "lead": {
    "id": "676700000000000000000001",
    "customerName": "Aarav Sharma",
    "mobileNumber": "919876543210",
    "city": "Pune",
    "serviceId": 1,
    "description": "Need an urgent site inspection and quote.",
    "status": "DISTRIBUTED",
    "pendingReason": null,
    "createdAt": "2026-12-21T21:10:00.000Z",
    "updatedAt": "2026-12-21T21:10:00.000Z"
  },
  "assignedProviders": [
    { "providerId": 1, "providerName": "Provider 1", "isMandatory": true, "notificationStatus": "SENT" },
    { "providerId": 2, "providerName": "Provider 2", "isMandatory": false, "notificationStatus": "SENT" },
    { "providerId": 3, "providerName": "Provider 3", "isMandatory": false, "notificationStatus": "SENT" }
  ],
  "pendingReason": null
}
```
  *(When `lead.status === "PENDING_ALLOCATION"`, `assignedProviders` is `[]` and `pendingReason` explains which mandatory or pool constraint prevented full 3-provider allocation.)*
- **`400 Bad Request`**: Zod validation errors formatted via `formatZodErrors` (`{ "error": "Validation failed", "issues": [{ "field": "...", "message": "..." }] }`).
- **`409 Conflict`**: Duplicate `(mobileNumber, serviceId)` enquiry (`{ "error": "Duplicate enquiry for this mobile number and service" }`).

---

### 7.2 `GET /api/dashboard` — Unified Provider Dashboard Data

Returns aggregate metrics and all 8 providers with filtered, paginated lead assignments.

**Query Parameters**
- `search` *(optional)*: Case-insensitive filter across `customerName`, `mobileNumber`, `city`, and `description`.
- `serviceId` *(optional)*: `1 | 2 | 3` (omit or `all` for all services).
- `page` *(optional, default `1`)*: 1-based page number for each provider's lead table.
- `pageSize` *(optional, default `5`)*: Number of leads per page per provider.

**Response `200 OK`** (`DashboardResponseDTO`)
```json
{
  "summary": {
    "totalLeads": 12,
    "distributedLeads": 10,
    "pendingAllocationLeads": 2,
    "failedNotifications": 1
  },
  "providers": [
    {
      "id": 1,
      "name": "Provider 1",
      "email": "provider1@prowider.local",
      "servicesOffered": [1, 3],
      "monthlyQuota": 10,
      "remainingQuota": 7,
      "totalLeadsReceived": 3,
      "isActive": true,
      "subscriptionStatus": "ACTIVE",
      "simulateEmailFail": false,
      "leads": [
        {
          "assignmentId": "676700000000000000000010",
          "leadId": "676700000000000000000001",
          "customerName": "Aarav Sharma",
          "mobileNumber": "919876543210",
          "city": "Pune",
          "serviceId": 1,
          "serviceName": "Service 1",
          "description": "Need an urgent site inspection and quote.",
          "isMandatory": true,
          "assignedAt": "2026-12-21T21:10:00.000Z",
          "createdAt": "2026-12-21T21:10:00.000Z",
          "notificationStatus": "SENT",
          "notificationAttempts": 1,
          "notificationError": null
        }
      ],
      "pagination": {
        "page": 1,
        "pageSize": 5,
        "totalItems": 3,
        "totalPages": 1
      }
    }
  ],
  "services": [
    {
      "id": 1,
      "name": "Service 1",
      "description": "Core Service 1 Enquiries",
      "mandatoryProviderIds": [1],
      "poolProviderIds": [2, 3, 4],
      "requiredProviders": 3
    }
  ],
  "generatedAt": "2026-12-21T21:10:05.000Z"
}
```

---

### 7.3 `GET /api/events` — Real-Time SSE Stream

Establishes a `text/event-stream` connection backed by `globalThis.__prowiderEmitter`.

**Headers**
- `Content-Type: text/event-stream`
- `Cache-Control: no-cache, no-transform`
- `Connection: keep-alive`

**Event Payloads**
```text
event: lead_distributed
data: {"type":"lead_distributed","leadId":"676700000000000000000001","serviceId":1,"timestamp":"2026-12-21T21:10:00.000Z"}

event: quota_updated
data: {"type":"quota_updated","providerIds":[1,2,3],"timestamp":"2026-12-21T21:10:00.000Z"}
```
*(Supported event types: `lead_distributed`, `lead_pending`, `quota_updated`, `provider_updated`, `notification_updated`, plus periodic keepalive comments/heartbeats.)*

---

### 7.4 `POST /api/subscribe` — Create Pending Subscription Payment

Creates a `PENDING` payment order for a provider. **Does not** activate subscription or grant quota until verified via `/api/webhook/payment-success`.

**Request Body**
```json
{
  "providerId": 2
}
```
- `providerId`: integer `1..8`

**Response `201 Created`** (or `200 OK`)
```json
{
  "payment": {
    "id": "676700000000000000000020",
    "orderId": "ord_...",
    "providerId": 2,
    "amount": 999,
    "currency": "INR",
    "status": "PENDING",
    "createdAt": "2026-12-21T21:12:00.000Z",
    "updatedAt": "2026-12-21T21:12:00.000Z"
  },
  "message": "Subscription payment initiated; activation awaits verified payment webhook."
}
```
- **`400 Bad Request`**: Invalid `providerId`.
- **`404 Not Found`**: Provider not found.

---

### 7.5 `POST /api/webhook/payment-success` — Verified Payment Webhook

Verifies the HMAC-SHA256 signature header against the raw body using `WEBHOOK_SECRET` and `crypto.timingSafeEqual`, checks `eventId` uniqueness, and transitions the associated `Payment` & `Provider`.

**Headers**
- `Content-Type: application/json`
- `x-prowider-signature`: Hex HMAC-SHA256 digest of the raw request body (or `sha256=<hex>`), defined as `WEBHOOK_SIGNATURE_HEADER` in [src/lib/webhook-security.ts](file:///d:/VII/New%20folder/src/lib/webhook-security.ts) (route handlers may also accept `x-webhook-signature` as a fallback alias).

**Request Body** (`paymentWebhookSchema`)
```json
{
  "eventId": "evt_1234567890",
  "eventType": "payment.succeeded",
  "orderId": "ord_...",
  "providerId": 2,
  "amount": 999,
  "currency": "INR"
}
```
- `eventType`: `"payment.succeeded" | "payment.failed"` (validated via `webhookEventTypeSchema`; optional `reason` and `timestamp` also supported).

**Responses**
- **`200 OK` (Processed)**:
```json
{
  "received": true,
  "status": "PROCESSED",
  "eventId": "evt_1234567890",
  "orderId": "ord_...",
  "providerId": 2,
  "subscriptionStatus": "ACTIVE",
  "remainingQuota": 10
}
```
- **`200 OK` (Idempotent Duplicate)**:
```json
{
  "received": true,
  "duplicate": true,
  "status": "REJECTED_DUPLICATE",
  "eventId": "evt_1234567890"
}
```
- **`401 Unauthorized`**: Missing or invalid HMAC signature (`status: "REJECTED_INVALID_SIG"`).
- **`400 Bad Request`**: Malformed payload or missing `orderId` / `eventId`.
- **`404 Not Found`**: Referenced `orderId` does not exist.

---

### 7.6 `/api/test-tools/*` — Passcode-Gated Testing & Operations APIs

All `/api/test-tools/*` endpoints (except `GET`/`POST` on `/api/test-tools/auth`) require a valid `prowider_test_session` HTTP-only cookie (`24h` TTL) signed with a SHA-256 key derived from `WEBHOOK_SECRET:TEST_TOOLS_PASSCODE` ([src/lib/test-auth.ts](file:///d:/VII/New%20folder/src/lib/test-auth.ts)). Unauthenticated requests return `401 Unauthorized`.

#### `GET | POST | DELETE /api/test-tools/auth`
- **`GET`**: Checks cookie validity. Returns `200 OK` `{ "authenticated": true }` or `{ "authenticated": false }`.
- **`POST`**: Body `{ "passcode": "..." }`. Compares against `process.env.TEST_TOOLS_PASSCODE` in constant time. On match, sets `HttpOnly`, `SameSite=Lax`, `Path=/` signed cookie `prowider_test_session` and returns `200 OK` `{ "authenticated": true }`; otherwise returns `401 Unauthorized`.
- **`DELETE`**: Clears `prowider_test_session` cookie and returns `200 OK` `{ "authenticated": false }`.

#### `GET /api/test-tools/state`
Returns operational snapshot for `/test-tools`:
```json
{
  "providers": [ /* all 8 providers with quotas, isActive, simulateEmailFail, subscriptionStatus */ ],
  "pendingLeads": [ /* leads with status === PENDING_ALLOCATION and pendingReason */ ],
  "failedNotifications": [ /* NotificationLog docs with status === FAILED, attempts, lastError */ ],
  "payments": [ /* recent Payment records */ ],
  "webhookEvents": [ /* recent WebhookEvent audit logs */ ]
}
```

#### `POST /api/test-tools/simulate-leads`
Runs controlled concurrency or duplicate-submission tests against the real distribution engine.
- **Request Body**:
  ```json
  {
    "mode": "concurrent",
    "count": 10,
    "serviceId": 1
  }
  ```
  - `mode`: `"single" | "concurrent" | "duplicate"` (with `count: 1 | 10 | 20`)
  - `serviceId` *(optional)*: `1 | 2 | 3`
- **Response `200 OK`**: Summary of total attempted, distributed count, pending count, duplicate/error counts, and per-request HTTP status/outcomes.

#### `POST /api/test-tools/simulate-webhook`
Server-side helper for `/test-tools` that signs (or intentionally mis-signs) and dispatches a webhook payload to `/api/webhook/payment-success` without exposing `WEBHOOK_SECRET` to the browser.
- **Request Body**:
  ```json
  {
    "orderId": "ord_...",
    "scenario": "success",
    "eventId": "evt_optional_reuse"
  }
  ```
  - `scenario`: `"success" | "failed" | "duplicate" | "invalid_signature"`
- **Response `200 OK`**: `{ "statusCode": 200, "durationMs": 14, "eventId": "evt_...", "response": { ... } }`.

#### `POST /api/test-tools/provider-toggle`
Updates a provider's operational or fault-injection flags and emits `provider_updated`.
- **Request Body**:
  ```json
  {
    "providerId": 2,
    "isActive": true,
    "simulateEmailFail": true
  }
  ```
- **Response `200 OK`**: `{ "provider": { ... } }`.

#### `POST /api/test-tools/retry-allocations`
Re-evaluates all `Lead` documents currently in `PENDING_ALLOCATION` status inside the concurrency-safe distributor.
- **Request Body**: `{}` (or `{ "leadId": "<ObjectId>" }` to retry a single lead)
- **Response `200 OK`**: `{ "attempted": 3, "distributed": 2, "stillPending": 1, "results": [ ... ] }`.

#### `POST /api/test-tools/retry-notifications`
Re-attempts email delivery for `NotificationLog` documents in `FAILED` (or `PENDING`) state.
- **Request Body**: `{}` (or `{ "notificationId": "<ObjectId>" }` to retry a single log)
- **Response `200 OK`**: `{ "attempted": 2, "sent": 2, "failed": 0, "results": [ ... ] }`.

---

## 8. Deployment Topology (MongoDB Atlas + Vercel / Render)

- **MongoDB Atlas M0+**: Provides the replica set required by Prisma `provider = "mongodb"` for multi-document `$transaction` support, plus unique index enforcement (`db push`).
- **Render (Single-Process Node.js)**: Ideal for real-time SSE (`GET /api/events`), because `globalThis.__prowiderEmitter` lives in-process and broadcasts immediately to all connected `/dashboard` tabs without external message brokers.
- **Vercel (Serverless)**: Supported via `npm run build` (`prisma generate && next build`) and MongoDB Atlas SRV connections; note that warm serverless instances share `globalThis.__prowiderEmitter` locally, while multi-instance serverless fan-out across separate lambdas would require an external pub/sub layer if horizontal scaling is enabled.
