import crypto from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeToDashboardEvents, type DashboardEvent } from "@/lib/event-bus";
import {
  createTestSessionToken,
  extractSessionTokenFromCookieHeader,
  getTestSessionCookieOptions,
  isTestToolsAuthenticated,
  TEST_SESSION_COOKIE_NAME,
  verifyTestSessionToken,
  verifyTestToolsPasscode,
} from "@/lib/test-auth";
import {
  signWebhookPayload,
  verifyWebhookSignature,
  WEBHOOK_SIGNATURE_HEADER,
} from "@/lib/webhook-security";

type SubscriptionStatus = "ACTIVE" | "PENDING" | "INACTIVE";
type PaymentStatus = "PENDING" | "SUCCEEDED" | "FAILED";
type WebhookProcessStatus =
  | "PROCESSED"
  | "FAILED_PAYMENT"
  | "REJECTED_INVALID_SIG"
  | "REJECTED_DUPLICATE";

interface MockProvider {
  id: number;
  name: string;
  email: string;
  monthlyQuota: number;
  remainingQuota: number;
  isActive: boolean;
  subscriptionStatus: SubscriptionStatus;
  simulateEmailFail: boolean;
  createdAt: Date;
  updatedAt: Date;
}

interface MockPayment {
  id: string;
  orderId: string;
  providerId: number;
  amount: number;
  currency: string;
  status: PaymentStatus;
  createdAt: Date;
  updatedAt: Date;
}

interface MockWebhookEvent {
  id: string;
  eventId: string;
  orderId: string | null;
  paymentId: string | null;
  eventType: string;
  status: WebhookProcessStatus;
  reason: string | null;
  payload: unknown;
  receivedAt: Date;
}

interface WebhookMockStore {
  seq: number;
  providers: MockProvider[];
  payments: MockPayment[];
  webhookEvents: MockWebhookEvent[];
}

function makeUniqueError(target: string): Error & { code: string } {
  const err = new Error(`Unique constraint failed on ${target}`) as Error & { code: string };
  err.code = "P2002";
  return err;
}

function cloneWebhookStore(src: WebhookMockStore): WebhookMockStore {
  return {
    seq: src.seq,
    providers: src.providers.map((p) => ({
      ...p,
      createdAt: new Date(p.createdAt.getTime()),
      updatedAt: new Date(p.updatedAt.getTime()),
    })),
    payments: src.payments.map((pay) => ({
      ...pay,
      createdAt: new Date(pay.createdAt.getTime()),
      updatedAt: new Date(pay.updatedAt.getTime()),
    })),
    webhookEvents: src.webhookEvents.map((evt) => ({
      ...evt,
      payload: JSON.parse(JSON.stringify(evt.payload)),
      receivedAt: new Date(evt.receivedAt.getTime()),
    })),
  };
}

function createInitialWebhookStore(): WebhookMockStore {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    seq: 0,
    providers: [
      {
        id: 1,
        name: "Provider 1",
        email: "provider1@prowider.local",
        monthlyQuota: 10,
        remainingQuota: 0,
        isActive: false,
        subscriptionStatus: "INACTIVE",
        simulateEmailFail: false,
        createdAt: new Date(now),
        updatedAt: new Date(now),
      },
      {
        id: 2,
        name: "Provider 2",
        email: "provider2@prowider.local",
        monthlyQuota: 10,
        remainingQuota: 3,
        isActive: true,
        subscriptionStatus: "ACTIVE",
        simulateEmailFail: false,
        createdAt: new Date(now),
        updatedAt: new Date(now),
      },
    ],
    payments: [
      {
        id: "pay_000001",
        orderId: "ord_p1_001",
        providerId: 1,
        amount: 999,
        currency: "INR",
        status: "PENDING",
        createdAt: new Date(now),
        updatedAt: new Date(now),
      },
      {
        id: "pay_000002",
        orderId: "ord_p2_002",
        providerId: 2,
        amount: 999,
        currency: "INR",
        status: "PENDING",
        createdAt: new Date(now),
        updatedAt: new Date(now),
      },
    ],
    webhookEvents: [],
  };
}

function buildWebhookTxClient(store: WebhookMockStore) {
  const nextId = (prefix: string) => {
    store.seq += 1;
    return `${prefix}_${String(store.seq).padStart(6, "0")}`;
  };

  return {
    provider: {
      findUnique: async ({ where }: { where: { id: number } }) => {
        return store.providers.find((p) => p.id === where.id) ?? null;
      },
      findUniqueOrThrow: async ({ where }: { where: { id: number } }) => {
        const found = store.providers.find((p) => p.id === where.id);
        if (!found) throw new Error(`Provider ${where.id} not found`);
        return { ...found };
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: number };
        data: Partial<Pick<MockProvider, "subscriptionStatus" | "isActive" | "remainingQuota">>;
      }) => {
        const provider = store.providers.find((p) => p.id === where.id);
        if (!provider) throw new Error(`Provider ${where.id} not found`);
        if (data.subscriptionStatus !== undefined) {
          provider.subscriptionStatus = data.subscriptionStatus;
        }
        if (data.isActive !== undefined) {
          provider.isActive = data.isActive;
        }
        if (data.remainingQuota !== undefined) {
          provider.remainingQuota = data.remainingQuota;
        }
        provider.updatedAt = new Date();
        return { ...provider };
      },
    },
    payment: {
      findUnique: async ({ where }: { where: { orderId: string } }) => {
        const found = store.payments.find((p) => p.orderId === where.orderId);
        return found ? { ...found } : null;
      },
      findUniqueOrThrow: async ({ where }: { where: { orderId: string } }) => {
        const found = store.payments.find((p) => p.orderId === where.orderId);
        if (!found) throw new Error(`Payment ${where.orderId} not found`);
        return { ...found };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { orderId: string; status: PaymentStatus };
        data: { status: PaymentStatus };
      }) => {
        let count = 0;
        for (const payment of store.payments) {
          if (payment.orderId === where.orderId && payment.status === where.status) {
            payment.status = data.status;
            payment.updatedAt = new Date();
            count += 1;
          }
        }
        return { count };
      },
    },
    webhookEvent: {
      findUnique: async ({ where }: { where: { eventId: string } }) => {
        const found = store.webhookEvents.find((e) => e.eventId === where.eventId);
        return found ? { ...found } : null;
      },
      create: async ({
        data,
      }: {
        data: {
          eventId: string;
          orderId?: string | null;
          paymentId?: string | null;
          eventType: string;
          status: WebhookProcessStatus;
          reason?: string | null;
          payload: unknown;
        };
      }) => {
        if (store.webhookEvents.some((e) => e.eventId === data.eventId)) {
          throw makeUniqueError("WebhookEvent_eventId_key");
        }
        const record: MockWebhookEvent = {
          id: nextId("whe"),
          eventId: data.eventId,
          orderId: data.orderId ?? null,
          paymentId: data.paymentId ?? null,
          eventType: data.eventType,
          status: data.status,
          reason: data.reason ?? null,
          payload: data.payload,
          receivedAt: new Date(),
        };
        store.webhookEvents.push(record);
        return { ...record };
      },
    },
  };
}

const webhookHarness = vi.hoisted(() => {
  let store: WebhookMockStore | null = null;

  return {
    getStore(): WebhookMockStore {
      if (!store) {
        store = createInitialWebhookStore();
      }
      return store;
    },
    resetStore(): WebhookMockStore {
      store = createInitialWebhookStore();
      return store;
    },
  };
});

let delegateToRealPrisma: unknown = null;

vi.mock("@/lib/prisma", () => {
  const inMemoryProxy = {
    get provider() {
      return buildWebhookTxClient(webhookHarness.getStore()).provider;
    },
    get payment() {
      return buildWebhookTxClient(webhookHarness.getStore()).payment;
    },
    get webhookEvent() {
      return buildWebhookTxClient(webhookHarness.getStore()).webhookEvent;
    },
    $transaction: async <T>(cb: (tx: unknown) => Promise<T>) => {
      const current = webhookHarness.getStore();
      const txStore = cloneWebhookStore(current);
      const txClient = buildWebhookTxClient(txStore);
      const result = await cb(txClient);
      current.seq = txStore.seq;
      current.providers = txStore.providers;
      current.payments = txStore.payments;
      current.webhookEvents = txStore.webhookEvents;
      return result;
    },
  };

  const proxy = new Proxy(inMemoryProxy, {
    get(target, prop, receiver) {
      if (delegateToRealPrisma) {
        return Reflect.get(delegateToRealPrisma as object, prop, delegateToRealPrisma);
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  return {
    prisma: proxy,
    default: proxy,
  };
});

import { processPaymentWebhook } from "@/lib/webhook-processor";

const ORIGINAL_WEBHOOK_SECRET = process.env.WEBHOOK_SECRET;
const ORIGINAL_TEST_PASSCODE = process.env.TEST_TOOLS_PASSCODE;

describe("2a) HMAC-SHA256 Webhook Security (src/lib/webhook-security.ts)", () => {
  beforeEach(() => {
    process.env.WEBHOOK_SECRET = "test-webhook-secret-2026";
  });

  afterEach(() => {
    if (ORIGINAL_WEBHOOK_SECRET === undefined) {
      delete process.env.WEBHOOK_SECRET;
    } else {
      process.env.WEBHOOK_SECRET = ORIGINAL_WEBHOOK_SECRET;
    }
  });

  it("signs raw payloads deterministically and verifies using constant-time HMAC-SHA256", () => {
    const rawBody = JSON.stringify({
      eventId: "evt_001",
      eventType: "payment.succeeded",
      orderId: "ord_p1_001",
    });

    const expected = crypto
      .createHmac("sha256", "test-webhook-secret-2026")
      .update(rawBody)
      .digest("hex");

    const sig = signWebhookPayload(rawBody);
    expect(sig).toBe(expected);
    expect(sig).toHaveLength(64);
    expect(WEBHOOK_SIGNATURE_HEADER).toBe("x-prowider-signature");

    expect(verifyWebhookSignature(rawBody, sig)).toBe(true);
    expect(verifyWebhookSignature(rawBody, `sha256=${sig.toUpperCase()}`)).toBe(true);
    expect(verifyWebhookSignature(Buffer.from(rawBody, "utf8"), sig)).toBe(true);
  });

  it("rejects tampered payloads, malformed signatures, and missing secrets", () => {
    const rawBody = '{"eventId":"evt_1","orderId":"ord_1"}';
    const sig = signWebhookPayload(rawBody);

    expect(verifyWebhookSignature(`${rawBody} `, sig)).toBe(false);
    expect(verifyWebhookSignature(rawBody, sig.replace(/^./, sig[0] === "a" ? "b" : "a"))).toBe(
      false,
    );
    expect(verifyWebhookSignature(rawBody, "not-valid-hex")).toBe(false);
    expect(verifyWebhookSignature(rawBody, "abcd")).toBe(false);
    expect(verifyWebhookSignature(rawBody, null)).toBe(false);
    expect(verifyWebhookSignature(rawBody, "")).toBe(false);

    delete process.env.WEBHOOK_SECRET;
    expect(() => signWebhookPayload(rawBody)).toThrow(/WEBHOOK_SECRET/);
  });
});

describe("2b) Test-Tools Session Cookie Auth (src/lib/test-auth.ts)", () => {
  beforeEach(() => {
    process.env.WEBHOOK_SECRET = "test-webhook-secret-2026";
    process.env.TEST_TOOLS_PASSCODE = "super-secret-passcode";
  });

  afterEach(() => {
    vi.useRealTimers();
    if (ORIGINAL_WEBHOOK_SECRET === undefined) {
      delete process.env.WEBHOOK_SECRET;
    } else {
      process.env.WEBHOOK_SECRET = ORIGINAL_WEBHOOK_SECRET;
    }
    if (ORIGINAL_TEST_PASSCODE === undefined) {
      delete process.env.TEST_TOOLS_PASSCODE;
    } else {
      process.env.TEST_TOOLS_PASSCODE = ORIGINAL_TEST_PASSCODE;
    }
  });

  it("verifies passcodes in constant time and issues signed session tokens", () => {
    expect(verifyTestToolsPasscode("super-secret-passcode")).toBe(true);
    expect(verifyTestToolsPasscode("wrong-passcode")).toBe(false);
    expect(verifyTestToolsPasscode("")).toBe(false);

    const token = createTestSessionToken(3600);
    expect(verifyTestSessionToken(token)).toBe(true);

    // Tampered payload or signature must fail
    const [payload, sig] = token.split(".");
    expect(verifyTestSessionToken(`${payload}x.${sig}`)).toBe(false);
    expect(verifyTestSessionToken(`${payload}.${sig}x`)).toBe(false);
    expect(verifyTestSessionToken("no-dot-token")).toBe(false);
    expect(verifyTestSessionToken(`${payload}.${sig}.extra`)).toBe(false);
    expect(verifyTestSessionToken(null)).toBe(false);

    // Secret rotation invalidates previously issued tokens
    process.env.TEST_TOOLS_PASSCODE = "rotated-passcode";
    expect(verifyTestSessionToken(token)).toBe(false);
  });

  it("rejects expired tokens and authenticates request cookies/headers properly", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T00:00:00.000Z"));

    const token = createTestSessionToken(60);
    expect(verifyTestSessionToken(token)).toBe(true);

    // Cookie store interface
    await expect(
      isTestToolsAuthenticated({
        get: (name: string) =>
          name === TEST_SESSION_COOKIE_NAME ? { value: token } : undefined,
      }),
    ).resolves.toBe(true);

    // Request cookies interface
    await expect(
      isTestToolsAuthenticated({
        cookies: {
          get: (name: string) =>
            name === TEST_SESSION_COOKIE_NAME ? { value: token } : undefined,
        },
      }),
    ).resolves.toBe(true);

    // Raw Cookie header interface
    const cookieHeader = `foo=bar; ${TEST_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; theme=light`;
    expect(extractSessionTokenFromCookieHeader(cookieHeader)).toBe(token);
    await expect(
      isTestToolsAuthenticated({
        headers: {
          get: (name: string) => (name.toLowerCase() === "cookie" ? cookieHeader : null),
        },
      }),
    ).resolves.toBe(true);

    await expect(
      isTestToolsAuthenticated({
        headers: { get: () => "other=value" },
      }),
    ).resolves.toBe(false);

    // Advance past 60s TTL -> expired
    vi.advanceTimersByTime(61_000);
    expect(verifyTestSessionToken(token)).toBe(false);
    await expect(
      isTestToolsAuthenticated({
        get: () => ({ value: token }),
      }),
    ).resolves.toBe(false);

    expect(getTestSessionCookieOptions(120)).toMatchObject({
      name: TEST_SESSION_COOKIE_NAME,
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 120,
    });
  });
});

describe("4) Payment Webhook Processor (src/lib/webhook-processor.ts)", () => {
  beforeEach(() => {
    webhookHarness.resetStore();
    process.env.WEBHOOK_SECRET = "test-webhook-secret-2026";
  });

  afterEach(() => {
    if (ORIGINAL_WEBHOOK_SECRET === undefined) {
      delete process.env.WEBHOOK_SECRET;
    } else {
      process.env.WEBHOOK_SECRET = ORIGINAL_WEBHOOK_SECRET;
    }
  });

  it("returns 401 REJECTED_INVALID_SIG on missing or invalid signature and leaves quota/payment untouched", async () => {
    const rawBody = JSON.stringify({
      eventId: "evt_invalid_1",
      eventType: "payment.succeeded",
      orderId: "ord_p1_001",
    });

    const missingSig = await processPaymentWebhook(rawBody, null);
    expect(missingSig.httpStatus).toBe(401);
    expect(missingSig.body.status).toBe("REJECTED_INVALID_SIG");

    const badSig = await processPaymentWebhook(rawBody, "0".repeat(64));
    expect(badSig.httpStatus).toBe(401);
    expect(badSig.body.status).toBe("REJECTED_INVALID_SIG");

    const store = webhookHarness.getStore();
    expect(store.payments[0].status).toBe("PENDING");
    expect(store.providers[0].remainingQuota).toBe(0);
    expect(store.providers[0].isActive).toBe(false);
    expect(store.webhookEvents).toHaveLength(2);
    expect(store.webhookEvents.every((e) => e.status === "REJECTED_INVALID_SIG")).toBe(true);
  });

  it("processes payment.failed (200) without changing provider quota or active status", async () => {
    const rawBody = JSON.stringify({
      eventId: "evt_fail_001",
      eventType: "payment.failed",
      orderId: "ord_p1_001",
      reason: "Insufficient funds",
    });
    const sig = signWebhookPayload(rawBody);

    const res = await processPaymentWebhook(rawBody, sig);
    expect(res.httpStatus).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.status).toBe("FAILED_PAYMENT");

    const store = webhookHarness.getStore();
    const p1 = store.providers.find((p) => p.id === 1)!;
    const pay1 = store.payments.find((p) => p.orderId === "ord_p1_001")!;
    expect(pay1.status).toBe("FAILED");
    expect(p1.remainingQuota).toBe(0);
    expect(p1.isActive).toBe(false);
    expect(p1.subscriptionStatus).toBe("INACTIVE");
  });

  it("processes payment.succeeded (200), resets quota to 10, activates provider, and emits SSE events", async () => {
    const events: DashboardEvent[] = [];
    const unsubscribe = subscribeToDashboardEvents((evt) => events.push(evt));

    try {
      const rawBody = JSON.stringify({
        eventId: "evt_ok_001",
        eventType: "payment.succeeded",
        orderId: "ord_p1_001",
        providerId: 1,
        amount: 999,
      });
      const sig = signWebhookPayload(rawBody);

      const res = await processPaymentWebhook(rawBody, sig);
      expect(res.httpStatus).toBe(200);
      expect(res.body.ok).toBe(true);
      expect(res.body.status).toBe("PROCESSED");
      expect(res.body.provider).toMatchObject({
        id: 1,
        isActive: true,
        subscriptionStatus: "ACTIVE",
        remainingQuota: 10,
        monthlyQuota: 10,
      });

      const store = webhookHarness.getStore();
      expect(store.payments[0].status).toBe("SUCCEEDED");
      expect(store.providers[0].remainingQuota).toBe(10);
      expect(store.providers[0].isActive).toBe(true);
      expect(store.providers[0].subscriptionStatus).toBe("ACTIVE");
      expect(events.map((e) => e.type)).toEqual(["quota_updated", "provider_updated"]);
    } finally {
      unsubscribe();
    }
  });

  it("returns 409 REJECTED_DUPLICATE for duplicate eventId and already-processed orderId", async () => {
    const rawBody = JSON.stringify({
      eventId: "evt_dup_001",
      eventType: "payment.succeeded",
      orderId: "ord_p2_002",
    });
    const sig = signWebhookPayload(rawBody);

    const first = await processPaymentWebhook(rawBody, sig);
    expect(first.httpStatus).toBe(200);
    expect(webhookHarness.getStore().providers[1].remainingQuota).toBe(10);

    // Simulate quota usage after activation
    webhookHarness.getStore().providers[1].remainingQuota = 7;

    // Replay exact same eventId -> 409
    const duplicateEvent = await processPaymentWebhook(rawBody, sig);
    expect(duplicateEvent.httpStatus).toBe(409);
    expect(duplicateEvent.body.ok).toBe(false);
    expect(duplicateEvent.body.status).toBe("REJECTED_DUPLICATE");
    expect(webhookHarness.getStore().providers[1].remainingQuota).toBe(7);

    // New eventId on same already-succeeded orderId -> 409
    const newEventSameOrder = JSON.stringify({
      eventId: "evt_dup_002",
      eventType: "payment.succeeded",
      orderId: "ord_p2_002",
    });
    const newEventSig = signWebhookPayload(newEventSameOrder);
    const duplicateOrder = await processPaymentWebhook(newEventSameOrder, newEventSig);
    expect(duplicateOrder.httpStatus).toBe(409);
    expect(duplicateOrder.body.status).toBe("REJECTED_DUPLICATE");
    expect(webhookHarness.getStore().providers[1].remainingQuota).toBe(7);
  });

  it("returns 400 on malformed payload and 404 on unknown orderId when signature is valid", async () => {
    const invalidJson = "{bad json";
    const invalidJsonRes = await processPaymentWebhook(
      invalidJson,
      signWebhookPayload(invalidJson),
    );
    expect(invalidJsonRes.httpStatus).toBe(400);
    expect(invalidJsonRes.body.status).toBe("INVALID_PAYLOAD");

    const unknownOrder = JSON.stringify({
      eventId: "evt_missing_order",
      eventType: "payment.succeeded",
      orderId: "ord_does_not_exist",
    });
    const unknownOrderRes = await processPaymentWebhook(
      unknownOrder,
      signWebhookPayload(unknownOrder),
    );
    expect(unknownOrderRes.httpStatus).toBe(404);
    expect(unknownOrderRes.body.status).toBe("NOT_FOUND");
  });
});

const isLiveIntegrationEnabled = Boolean(
  process.env.DATABASE_URL &&
    !process.env.DATABASE_URL.includes("<username>") &&
    process.env.RUN_INTEGRATION_TESTS === "1",
);

describe.skipIf(!isLiveIntegrationEnabled)(
  "Webhook Integration Hooks (live DATABASE_URL)",
  () => {
    type RealPrismaClient = typeof import("@/lib/prisma").default;
    const testEventId = `evt_integration_${Date.now()}`;
    let realPrisma: RealPrismaClient | null = null;

    beforeAll(async () => {
      const actual = await vi.importActual<typeof import("@/lib/prisma")>("@/lib/prisma");
      realPrisma = actual.default;
      delegateToRealPrisma = actual.default;
    });

    afterAll(async () => {
      if (realPrisma) {
        try {
          await realPrisma.webhookEvent.deleteMany({
            where: { eventId: { startsWith: testEventId } },
          });
        } finally {
          delegateToRealPrisma = null;
          await realPrisma.$disconnect();
        }
      } else {
        delegateToRealPrisma = null;
      }
    });

    it("rejects invalid webhook signatures cleanly against live MongoDB", async () => {
      const body = JSON.stringify({
        eventId: testEventId,
        eventType: "payment.succeeded",
        orderId: "ord_nonexistent_live",
      });
      const res = await processPaymentWebhook(body, "f".repeat(64));
      expect(res.httpStatus).toBe(401);
      expect(res.body.status).toBe("REJECTED_INVALID_SIG");
    });
  },
);
