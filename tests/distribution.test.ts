import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeToDashboardEvents, type DashboardEvent } from "@/lib/event-bus";
import {
  createLeadSchema,
  formatZodErrors,
  mobileNumberSchema,
  normalizeMobileNumber,
  paymentWebhookSchema,
  serviceIdSchema,
  subscribeSchema,
} from "@/lib/validation";

type SubscriptionStatus = "ACTIVE" | "PENDING" | "INACTIVE";
type LeadStatus = "DISTRIBUTED" | "PENDING_ALLOCATION";
type NotificationStatus = "PENDING" | "SENT" | "FAILED";

interface MockService {
  id: number;
  name: string;
  description: string | null;
  mandatoryProviderIds: number[];
  poolProviderIds: number[];
  requiredProviders: number;
}

interface MockAllocationState {
  serviceId: number;
  lastPoolProviderId: number | null;
  version: number;
  updatedAt: Date;
}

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

interface MockLead {
  id: string;
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceId: number;
  description: string;
  status: LeadStatus;
  pendingReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockLeadAssignment {
  id: string;
  leadId: string;
  providerId: number;
  isMandatory: boolean;
  assignedAt: Date;
}

interface MockNotificationLog {
  id: string;
  leadAssignmentId: string;
  providerId: number;
  recipientEmail: string;
  status: NotificationStatus;
  attempts: number;
  lastError: string | null;
  lastAttemptAt: Date | null;
  sentAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface MockStore {
  seq: number;
  services: MockService[];
  allocationStates: MockAllocationState[];
  providers: MockProvider[];
  leads: MockLead[];
  leadAssignments: MockLeadAssignment[];
  notificationLogs: MockNotificationLog[];
}

function makePrismaUniqueError(target: string): Error & { code: string; meta: { target: string } } {
  const err = new Error(`Unique constraint failed on ${target}`) as Error & {
    code: string;
    meta: { target: string };
  };
  err.code = "P2002";
  err.meta = { target };
  return err;
}

function makePrismaWriteConflictError(): Error & { code: string } {
  const err = new Error("Transaction failed due to a write conflict or a deadlock") as Error & {
    code: string;
  };
  err.code = "P2034";
  return err;
}

function cloneStore(src: MockStore): MockStore {
  return {
    seq: src.seq,
    services: src.services.map((s) => ({
      ...s,
      mandatoryProviderIds: [...s.mandatoryProviderIds],
      poolProviderIds: [...s.poolProviderIds],
    })),
    allocationStates: src.allocationStates.map((a) => ({
      ...a,
      updatedAt: new Date(a.updatedAt.getTime()),
    })),
    providers: src.providers.map((p) => ({
      ...p,
      createdAt: new Date(p.createdAt.getTime()),
      updatedAt: new Date(p.updatedAt.getTime()),
    })),
    leads: src.leads.map((l) => ({
      ...l,
      createdAt: new Date(l.createdAt.getTime()),
      updatedAt: new Date(l.updatedAt.getTime()),
    })),
    leadAssignments: src.leadAssignments.map((a) => ({
      ...a,
      assignedAt: new Date(a.assignedAt.getTime()),
    })),
    notificationLogs: src.notificationLogs.map((n) => ({
      ...n,
      lastAttemptAt: n.lastAttemptAt ? new Date(n.lastAttemptAt.getTime()) : null,
      sentAt: n.sentAt ? new Date(n.sentAt.getTime()) : null,
      createdAt: new Date(n.createdAt.getTime()),
      updatedAt: new Date(n.updatedAt.getTime()),
    })),
  };
}

function createSeededStore(): MockStore {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    seq: 0,
    services: [
      {
        id: 1,
        name: "Service 1",
        description: "Core Service 1 Enquiries",
        mandatoryProviderIds: [1],
        poolProviderIds: [2, 3, 4],
        requiredProviders: 3,
      },
      {
        id: 2,
        name: "Service 2",
        description: "Core Service 2 Enquiries",
        mandatoryProviderIds: [5],
        poolProviderIds: [6, 7, 8],
        requiredProviders: 3,
      },
      {
        id: 3,
        name: "Service 3",
        description: "Cross-Network Service 3 Enquiries",
        mandatoryProviderIds: [1, 4],
        poolProviderIds: [2, 3, 5, 6, 7, 8],
        requiredProviders: 3,
      },
    ],
    allocationStates: [
      { serviceId: 1, lastPoolProviderId: null, version: 0, updatedAt: new Date(now) },
      { serviceId: 2, lastPoolProviderId: null, version: 0, updatedAt: new Date(now) },
      { serviceId: 3, lastPoolProviderId: null, version: 0, updatedAt: new Date(now) },
    ],
    providers: Array.from({ length: 8 }, (_, idx) => {
      const id = idx + 1;
      return {
        id,
        name: `Provider ${id}`,
        email: `provider${id}@prowider.local`,
        monthlyQuota: 10,
        remainingQuota: 10,
        isActive: true,
        subscriptionStatus: "ACTIVE" as SubscriptionStatus,
        simulateEmailFail: false,
        createdAt: new Date(now),
        updatedAt: new Date(now),
      };
    }),
    leads: [],
    leadAssignments: [],
    notificationLogs: [],
  };
}

function buildTxClient(store: MockStore) {
  const nextId = (prefix: string) => {
    store.seq += 1;
    return `${prefix}_${String(store.seq).padStart(6, "0")}`;
  };

  return {
    service: {
      findUnique: async ({ where }: { where: { id: number } }) => {
        return store.services.find((s) => s.id === where.id) ?? null;
      },
    },
    serviceAllocationState: {
      findUnique: async ({ where }: { where: { serviceId: number } }) => {
        return store.allocationStates.find((a) => a.serviceId === where.serviceId) ?? null;
      },
      create: async ({
        data,
      }: {
        data: { serviceId: number; lastPoolProviderId: number | null; version: number };
      }) => {
        if (store.allocationStates.some((a) => a.serviceId === data.serviceId)) {
          throw makePrismaUniqueError("ServiceAllocationState_serviceId");
        }
        const created: MockAllocationState = {
          serviceId: data.serviceId,
          lastPoolProviderId: data.lastPoolProviderId,
          version: data.version,
          updatedAt: new Date(),
        };
        store.allocationStates.push(created);
        return created;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { serviceId: number; version: number };
        data: { lastPoolProviderId: number | null; version: { increment: number } };
      }) => {
        let count = 0;
        for (const state of store.allocationStates) {
          if (state.serviceId === where.serviceId && state.version === where.version) {
            state.lastPoolProviderId = data.lastPoolProviderId;
            state.version += data.version.increment;
            state.updatedAt = new Date();
            count += 1;
          }
        }
        return { count };
      },
    },
    provider: {
      findMany: async ({ where }: { where?: { id?: { in?: number[] } } }) => {
        const ids = where?.id?.in;
        if (!ids) return [...store.providers];
        const idSet = new Set(ids);
        return store.providers.filter((p) => idSet.has(p.id));
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: number; isActive?: boolean; remainingQuota?: { gt: number } };
        data: { remainingQuota?: { decrement: number } };
      }) => {
        let count = 0;
        for (const provider of store.providers) {
          const matchesId = provider.id === where.id;
          const matchesActive = where.isActive === undefined || provider.isActive === where.isActive;
          const matchesQuota =
            where.remainingQuota?.gt === undefined ||
            provider.remainingQuota > where.remainingQuota.gt;
          if (matchesId && matchesActive && matchesQuota) {
            if (data.remainingQuota?.decrement !== undefined) {
              provider.remainingQuota -= data.remainingQuota.decrement;
            }
            provider.updatedAt = new Date();
            count += 1;
          }
        }
        return { count };
      },
    },
    lead: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        return store.leads.find((l) => l.id === where.id) ?? null;
      },
      findMany: async ({
        where,
        orderBy,
      }: {
        where?: { status?: LeadStatus };
        orderBy?: { createdAt?: "asc" | "desc" };
      } = {}) => {
        let items = [...store.leads];
        if (where?.status) {
          items = items.filter((l) => l.status === where.status);
        }
        if (orderBy?.createdAt) {
          const dir = orderBy.createdAt === "asc" ? 1 : -1;
          items.sort((a, b) => (a.createdAt.getTime() - b.createdAt.getTime()) * dir);
        }
        return items;
      },
      create: async ({
        data,
      }: {
        data: {
          customerName: string;
          mobileNumber: string;
          city: string;
          serviceId: number;
          description: string;
          status: LeadStatus;
          pendingReason: string | null;
        };
      }) => {
        if (
          store.leads.some(
            (l) => l.mobileNumber === data.mobileNumber && l.serviceId === data.serviceId,
          )
        ) {
          throw makePrismaUniqueError("Lead_mobileNumber_serviceId_key");
        }
        const now = new Date(Date.now() + store.seq);
        const lead: MockLead = {
          id: nextId("lead"),
          customerName: data.customerName,
          mobileNumber: data.mobileNumber,
          city: data.city,
          serviceId: data.serviceId,
          description: data.description,
          status: data.status,
          pendingReason: data.pendingReason,
          createdAt: now,
          updatedAt: now,
        };
        store.leads.push(lead);
        return lead;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { pendingReason?: string | null };
      }) => {
        const lead = store.leads.find((l) => l.id === where.id);
        if (!lead) throw new Error(`Lead ${where.id} not found`);
        if (data.pendingReason !== undefined) {
          lead.pendingReason = data.pendingReason;
        }
        lead.updatedAt = new Date();
        return lead;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string; status: LeadStatus };
        data: { status: LeadStatus; pendingReason: string | null };
      }) => {
        let count = 0;
        for (const lead of store.leads) {
          if (lead.id === where.id && lead.status === where.status) {
            lead.status = data.status;
            lead.pendingReason = data.pendingReason;
            lead.updatedAt = new Date();
            count += 1;
          }
        }
        return { count };
      },
    },
    leadAssignment: {
      create: async ({
        data,
      }: {
        data: { leadId: string; providerId: number; isMandatory: boolean };
      }) => {
        if (
          store.leadAssignments.some(
            (a) => a.leadId === data.leadId && a.providerId === data.providerId,
          )
        ) {
          throw makePrismaUniqueError("LeadAssignment_leadId_providerId_key");
        }
        const assignment: MockLeadAssignment = {
          id: nextId("assign"),
          leadId: data.leadId,
          providerId: data.providerId,
          isMandatory: data.isMandatory,
          assignedAt: new Date(),
        };
        store.leadAssignments.push(assignment);
        return assignment;
      },
    },
    notificationLog: {
      create: async ({
        data,
      }: {
        data: {
          leadAssignmentId: string;
          providerId: number;
          recipientEmail: string;
          status: NotificationStatus;
        };
      }) => {
        const now = new Date();
        const log: MockNotificationLog = {
          id: nextId("notif"),
          leadAssignmentId: data.leadAssignmentId,
          providerId: data.providerId,
          recipientEmail: data.recipientEmail,
          status: data.status,
          attempts: 0,
          lastError: null,
          lastAttemptAt: null,
          sentAt: null,
          createdAt: now,
          updatedAt: now,
        };
        store.notificationLogs.push(log);
        return log;
      },
      findMany: async ({
        where,
        orderBy,
      }: {
        where?: { status?: NotificationStatus; leadAssignment?: { leadId?: string } };
        orderBy?: { createdAt?: "asc" | "desc" };
      }) => {
        let items = store.notificationLogs.filter((n) => {
          if (where?.status && n.status !== where.status) return false;
          if (where?.leadAssignment?.leadId) {
            const assignment = store.leadAssignments.find(
              (a) => a.id === n.leadAssignmentId,
            );
            if (!assignment || assignment.leadId !== where.leadAssignment.leadId) {
              return false;
            }
          }
          return true;
        });

        if (orderBy?.createdAt) {
          const dir = orderBy.createdAt === "asc" ? 1 : -1;
          items = [...items].sort(
            (a, b) => (a.createdAt.getTime() - b.createdAt.getTime()) * dir,
          );
        }

        return items.map((n) => {
          const provider = store.providers.find((p) => p.id === n.providerId)!;
          const assignment = store.leadAssignments.find(
            (a) => a.id === n.leadAssignmentId,
          )!;
          const lead = store.leads.find((l) => l.id === assignment.leadId)!;
          const service = store.services.find((s) => s.id === lead.serviceId) ?? null;

          return {
            ...n,
            provider: {
              id: provider.id,
              name: provider.name,
              email: provider.email,
              simulateEmailFail: provider.simulateEmailFail,
            },
            leadAssignment: {
              id: assignment.id,
              leadId: assignment.leadId,
              isMandatory: assignment.isMandatory,
              lead: {
                id: lead.id,
                customerName: lead.customerName,
                mobileNumber: lead.mobileNumber,
                city: lead.city,
                serviceId: lead.serviceId,
                description: lead.description,
                service: service ? { id: service.id, name: service.name } : null,
              },
            },
          };
        });
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: {
          status?: NotificationStatus;
          sentAt?: Date | null;
          lastAttemptAt?: Date | null;
          lastError?: string | null;
          attempts?: { increment: number };
        };
      }) => {
        const log = store.notificationLogs.find((n) => n.id === where.id);
        if (!log) throw new Error(`NotificationLog ${where.id} not found`);
        if (data.status !== undefined) log.status = data.status;
        if (data.sentAt !== undefined) log.sentAt = data.sentAt;
        if (data.lastAttemptAt !== undefined) log.lastAttemptAt = data.lastAttemptAt;
        if (data.lastError !== undefined) log.lastError = data.lastError;
        if (data.attempts?.increment !== undefined) log.attempts += data.attempts.increment;
        log.updatedAt = new Date();
        return { ...log };
      },
    },
  };
}

const mockHarness = vi.hoisted(() => {
  let activeStore: MockStore | null = null;
  let txQueue: Promise<unknown> = Promise.resolve();
  let remainingInjectedConflicts = 0;

  return {
    getStore(): MockStore {
      if (!activeStore) {
        activeStore = createSeededStore();
      }
      return activeStore;
    },
    resetStore(custom?: Partial<MockStore>) {
      const fresh = createSeededStore();
      if (custom?.providers) fresh.providers = custom.providers;
      if (custom?.services) fresh.services = custom.services;
      if (custom?.allocationStates) fresh.allocationStates = custom.allocationStates;
      activeStore = fresh;
      txQueue = Promise.resolve();
      remainingInjectedConflicts = 0;
      return fresh;
    },
    injectWriteConflicts(count: number) {
      remainingInjectedConflicts = count;
    },
    consumeInjectedConflict(): boolean {
      if (remainingInjectedConflicts > 0) {
        remainingInjectedConflicts -= 1;
        return true;
      }
      return false;
    },
    runSerializedTx<T>(fn: () => Promise<T>): Promise<T> {
      const run = txQueue.then(fn, fn);
      txQueue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  };
});

let delegateToRealPrisma: unknown = null;

vi.mock("@/lib/prisma", () => {
  const inMemoryProxy = {
    get service() {
      return buildTxClient(mockHarness.getStore()).service;
    },
    get serviceAllocationState() {
      return buildTxClient(mockHarness.getStore()).serviceAllocationState;
    },
    get provider() {
      return buildTxClient(mockHarness.getStore()).provider;
    },
    get lead() {
      return buildTxClient(mockHarness.getStore()).lead;
    },
    get leadAssignment() {
      return buildTxClient(mockHarness.getStore()).leadAssignment;
    },
    get notificationLog() {
      return buildTxClient(mockHarness.getStore()).notificationLog;
    },
    $transaction: async <T>(cb: (tx: unknown) => Promise<T>) => {
      return mockHarness.runSerializedTx(async () => {
        if (mockHarness.consumeInjectedConflict()) {
          throw makePrismaWriteConflictError();
        }
        const current = mockHarness.getStore();
        const txStore = cloneStore(current);
        const txClient = buildTxClient(txStore);
        const result = await cb(txClient);
        // Commit snapshot back to activeStore atomically only on success.
        current.seq = txStore.seq;
        current.services = txStore.services;
        current.allocationStates = txStore.allocationStates;
        current.providers = txStore.providers;
        current.leads = txStore.leads;
        current.leadAssignments = txStore.leadAssignments;
        current.notificationLogs = txStore.notificationLogs;
        return result;
      });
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

import {
  createAndDistributeLead,
  DuplicateEnquiryError,
  RetryableConflictError,
  retryPendingAllocations,
  ServiceNotFoundError,
  withMongoTxRetry,
} from "@/lib/distribution";
import { retryFailedNotifications } from "@/lib/notifications";

describe("1) Validation & Mobile Normalization (src/lib/validation.ts)", () => {
  it("normalizes formatted mobile numbers by stripping non-digits", () => {
    expect(normalizeMobileNumber("+91 98765-43210")).toBe("919876543210");
    expect(normalizeMobileNumber("(555) 123.4567")).toBe("5551234567");
    expect(normalizeMobileNumber("  +1 (800) 555-0199 ext. 2 ")).toBe("180055501992");
  });

  it("enforces 10-15 normalized digits in mobileNumberSchema", () => {
    expect(mobileNumberSchema.parse("+91 98765 43210")).toBe("919876543210");
    expect(mobileNumberSchema.parse("9876543210")).toBe("9876543210");
    expect(mobileNumberSchema.parse("123456789012345")).toBe("123456789012345");

    expect(mobileNumberSchema.safeParse("123456789").success).toBe(false);
    expect(mobileNumberSchema.safeParse("1234567890123456").success).toBe(false);
    expect(mobileNumberSchema.safeParse("abc-123-def").success).toBe(false);
  });

  it("validates serviceId, createLeadSchema, subscribeSchema, and paymentWebhookSchema", () => {
    expect(serviceIdSchema.parse(1)).toBe(1);
    expect(serviceIdSchema.parse(3)).toBe(3);
    expect(serviceIdSchema.safeParse(0).success).toBe(false);
    expect(serviceIdSchema.safeParse(4).success).toBe(false);
    expect(serviceIdSchema.safeParse("1").success).toBe(false);

    const validLead = createLeadSchema.safeParse({
      customerName: "  Aarav Mehta  ",
      mobileNumber: "+91-98765-43210",
      city: "  Bengaluru  ",
      serviceId: 2,
      description: "  Need consultation for Service 2  ",
    });
    expect(validLead.success).toBe(true);
    if (validLead.success) {
      expect(validLead.data).toEqual({
        customerName: "Aarav Mehta",
        mobileNumber: "919876543210",
        city: "Bengaluru",
        serviceId: 2,
        description: "Need consultation for Service 2",
      });
    }

    const invalidLead = createLeadSchema.safeParse({
      customerName: "A",
      mobileNumber: "123",
      city: "B",
      serviceId: 9,
      description: "Hi",
    });
    expect(invalidLead.success).toBe(false);
    if (!invalidLead.success) {
      const issues = formatZodErrors(invalidLead.error);
      expect(issues.map((i) => i.field)).toEqual(
        expect.arrayContaining([
          "customerName",
          "mobileNumber",
          "city",
          "serviceId",
          "description",
        ]),
      );
    }

    expect(subscribeSchema.safeParse({ providerId: 1 }).success).toBe(true);
    expect(subscribeSchema.safeParse({ providerId: 8 }).success).toBe(true);
    expect(subscribeSchema.safeParse({ providerId: 0 }).success).toBe(false);
    expect(subscribeSchema.safeParse({ providerId: 9 }).success).toBe(false);

    expect(
      paymentWebhookSchema.safeParse({
        eventId: "evt_123",
        eventType: "payment.succeeded",
        orderId: "ord_123",
        providerId: 1,
        amount: 999,
        extraField: "allowed-by-passthrough",
      }).success,
    ).toBe(true);
    expect(
      paymentWebhookSchema.safeParse({
        eventId: "evt_123",
        eventType: "payment.refunded",
        orderId: "ord_123",
      }).success,
    ).toBe(false);
  });
});

describe("3) Automatic Lead Distribution Rules (src/lib/distribution.ts)", () => {
  beforeEach(() => {
    mockHarness.resetStore();
    delete process.env.SMTP_HOST;
  });

  it("distributes Service 1 to P1 (mandatory) + fair circular rotation of {2, 3, 4}", async () => {
    const rotations: number[][] = [];
    for (let i = 1; i <= 4; i++) {
      const res = await createAndDistributeLead({
        customerName: `Customer S1-${i}`,
        mobileNumber: `980000000${i}`,
        city: "Mumbai",
        serviceId: 1,
        description: "Service 1 enquiry",
      });
      expect(res.lead.status).toBe("DISTRIBUTED");
      expect(res.assignedProviders).toHaveLength(3);
      expect(res.assignedProviders[0]).toMatchObject({
        providerId: 1,
        isMandatory: true,
        notificationStatus: "SENT",
      });
      rotations.push(res.assignedProviders.map((p) => p.providerId));
    }

    expect(rotations).toEqual([
      [1, 2, 3],
      [1, 4, 2],
      [1, 3, 4],
      [1, 2, 3],
    ]);

    const store = mockHarness.getStore();
    expect(store.providers.find((p) => p.id === 1)?.remainingQuota).toBe(6);
    expect(store.providers.find((p) => p.id === 2)?.remainingQuota).toBe(7);
    expect(store.providers.find((p) => p.id === 3)?.remainingQuota).toBe(7);
    expect(store.providers.find((p) => p.id === 4)?.remainingQuota).toBe(8);
  });

  it("distributes Service 2 to P5 (mandatory) + fair circular rotation of {6, 7, 8}", async () => {
    const rotations: number[][] = [];
    for (let i = 1; i <= 3; i++) {
      const res = await createAndDistributeLead({
        customerName: `Customer S2-${i}`,
        mobileNumber: `981000000${i}`,
        city: "Delhi",
        serviceId: 2,
        description: "Service 2 enquiry",
      });
      expect(res.lead.status).toBe("DISTRIBUTED");
      expect(res.assignedProviders[0]).toMatchObject({
        providerId: 5,
        isMandatory: true,
      });
      rotations.push(res.assignedProviders.map((p) => p.providerId));
    }

    expect(rotations).toEqual([
      [5, 6, 7],
      [5, 8, 6],
      [5, 7, 8],
    ]);
  });

  it("distributes Service 3 to P1, P4 (mandatory) + fair circular rotation of {2, 3, 5, 6, 7, 8}", async () => {
    const poolOrder: number[] = [];
    for (let i = 1; i <= 7; i++) {
      const res = await createAndDistributeLead({
        customerName: `Customer S3-${i}`,
        mobileNumber: `982000000${i}`,
        city: "Pune",
        serviceId: 3,
        description: "Service 3 enquiry",
      });
      expect(res.lead.status).toBe("DISTRIBUTED");
      expect(res.assignedProviders).toHaveLength(3);
      expect(res.assignedProviders[0]).toMatchObject({ providerId: 1, isMandatory: true });
      expect(res.assignedProviders[1]).toMatchObject({ providerId: 4, isMandatory: true });
      expect(res.assignedProviders[2].isMandatory).toBe(false);
      poolOrder.push(res.assignedProviders[2].providerId);
    }

    expect(poolOrder).toEqual([2, 3, 5, 6, 7, 8, 2]);
  });

  it("throws DuplicateEnquiryError (409) on duplicate (mobileNumber, serviceId) without touching quotas, while allowing same mobile on a different service", async () => {
    const first = await createAndDistributeLead({
      customerName: "Priya Sharma",
      mobileNumber: "+91 99887-76655",
      city: "Hyderabad",
      serviceId: 1,
      description: "First enquiry on Service 1",
    });
    expect(first.lead.status).toBe("DISTRIBUTED");

    const store = mockHarness.getStore();
    const quotasBeforeDup = store.providers.map((p) => p.remainingQuota);
    const allocVersionBeforeDup = store.allocationStates.find(
      (a) => a.serviceId === 1,
    )?.version;

    await expect(
      createAndDistributeLead({
        customerName: "Priya Sharma",
        mobileNumber: "919988776655",
        city: "Hyderabad",
        serviceId: 1,
        description: "Duplicate normalized mobile on same service",
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DuplicateEnquiryError &&
        err.statusCode === 409 &&
        err.code === "DUPLICATE_ENQUIRY",
    );

    // Transaction rollback must leave quotas and rotation state unchanged
    expect(store.providers.map((p) => p.remainingQuota)).toEqual(quotasBeforeDup);
    expect(store.allocationStates.find((a) => a.serviceId === 1)?.version).toBe(
      allocVersionBeforeDup,
    );

    // Same mobile on Service 2 must succeed
    const diffService = await createAndDistributeLead({
      customerName: "Priya Sharma",
      mobileNumber: "919988776655",
      city: "Hyderabad",
      serviceId: 2,
      description: "Same mobile on Service 2",
    });
    expect(diffService.lead.status).toBe("DISTRIBUTED");
    expect(diffService.assignedProviders.map((p) => p.providerId)).toEqual([5, 6, 7]);
  });

  it("creates PENDING_ALLOCATION with 0 assignments when mandatory provider is exhausted or inactive, and retries cleanly when restored", async () => {
    const store = mockHarness.getStore();
    store.providers.find((p) => p.id === 1)!.remainingQuota = 0;

    const exhaustedRes = await createAndDistributeLead({
      customerName: "Pending Customer 1",
      mobileNumber: "9830000001",
      city: "Chennai",
      serviceId: 1,
      description: "Mandatory P1 exhausted",
    });
    expect(exhaustedRes.lead.status).toBe("PENDING_ALLOCATION");
    expect(exhaustedRes.assignedProviders).toEqual([]);
    expect(exhaustedRes.lead.assignments).toEqual([]);
    expect(exhaustedRes.pendingReason).toContain("Provider 1 (quota exhausted)");
    expect(store.leadAssignments).toHaveLength(0);

    // Inactive mandatory provider on Service 2
    store.providers.find((p) => p.id === 5)!.isActive = false;

    const inactiveRes = await createAndDistributeLead({
      customerName: "Pending Customer 2",
      mobileNumber: "9830000002",
      city: "Kolkata",
      serviceId: 2,
      description: "Mandatory P5 inactive",
    });
    expect(inactiveRes.lead.status).toBe("PENDING_ALLOCATION");
    expect(inactiveRes.assignedProviders).toEqual([]);
    expect(inactiveRes.pendingReason).toContain("Provider 5 (inactive)");

    // Insufficient pool providers (only 1 pool provider left active for Service 1)
    store.providers.find((p) => p.id === 1)!.remainingQuota = 5;
    store.providers.find((p) => p.id === 2)!.remainingQuota = 0;
    store.providers.find((p) => p.id === 3)!.isActive = false;

    const poolShortRes = await createAndDistributeLead({
      customerName: "Pending Customer 3",
      mobileNumber: "9830000003",
      city: "Jaipur",
      serviceId: 1,
      description: "Pool providers unavailable",
    });
    expect(poolShortRes.lead.status).toBe("PENDING_ALLOCATION");
    expect(poolShortRes.pendingReason).toContain("Insufficient eligible pool providers");
    // P1 and P4 quotas must remain completely untouched
    expect(store.providers.find((p) => p.id === 1)!.remainingQuota).toBe(5);
    expect(store.providers.find((p) => p.id === 4)!.remainingQuota).toBe(10);

    // Restore availability on current store records and retry pending allocations in FIFO order
    store.providers.find((p) => p.id === 5)!.isActive = true;
    store.providers.find((p) => p.id === 2)!.remainingQuota = 10;
    store.providers.find((p) => p.id === 3)!.isActive = true;

    const retrySummary = await retryPendingAllocations();
    expect(retrySummary.checked).toBe(3);
    expect(retrySummary.distributed).toBe(3);
    expect(retrySummary.stillPending).toBe(0);
    expect(retrySummary.results.map((r) => r.currentStatus)).toEqual([
      "DISTRIBUTED",
      "DISTRIBUTED",
      "DISTRIBUTED",
    ]);
  });

  it("handles 20 simultaneous Promise.all requests on Service 1 with zero quota overruns and zero duplicate assignments", async () => {
    const requests = Array.from({ length: 20 }, (_, i) =>
      createAndDistributeLead({
        customerName: `Concurrent S1 #${i + 1}`,
        mobileNumber: `98400000${String(i + 1).padStart(2, "0")}`,
        city: "Pune",
        serviceId: 1,
        description: `Concurrent load test ${i + 1}`,
      }),
    );

    const results = await Promise.all(requests);
    const distributed = results.filter((r) => r.lead.status === "DISTRIBUTED");
    const pending = results.filter((r) => r.lead.status === "PENDING_ALLOCATION");

    expect(distributed).toHaveLength(10);
    expect(pending).toHaveLength(10);

    const store = mockHarness.getStore();
    for (const provider of store.providers) {
      expect(provider.remainingQuota).toBeGreaterThanOrEqual(0);
    }

    const p1 = store.providers.find((p) => p.id === 1)!;
    expect(p1.remainingQuota).toBe(0);

    // Verify 30 total assignments, zero duplicate (leadId, providerId) pairs
    expect(store.leadAssignments).toHaveLength(30);
    const assignmentKeys = new Set(
      store.leadAssignments.map((a) => `${a.leadId}:${a.providerId}`),
    );
    expect(assignmentKeys.size).toBe(30);

    // Exact quota conservation: sum(consumed) === total assignments
    const totalConsumed = store.providers.reduce(
      (acc, p) => acc + (p.monthlyQuota - p.remainingQuota),
      0,
    );
    expect(totalConsumed).toBe(30);

    // Pool providers {2, 3, 4} consumed 20 slots fairly: [7, 7, 6]
    const poolConsumed = [2, 3, 4]
      .map((id) => {
        const p = store.providers.find((prov) => prov.id === id)!;
        return p.monthlyQuota - p.remainingQuota;
      })
      .sort((a, b) => a - b);
    expect(poolConsumed).toEqual([6, 7, 7]);
  });

  it("handles 20 simultaneous Promise.all requests with injected P2034 write conflicts without quota overruns or lost updates", async () => {
    const store = mockHarness.getStore();
    for (const p of store.providers) {
      p.monthlyQuota = 25;
      p.remainingQuota = 25;
    }
    // Inject transient P2034 conflicts on initial transaction attempts
    mockHarness.injectWriteConflicts(6);

    const requests = Array.from({ length: 20 }, (_, i) =>
      createAndDistributeLead({
        customerName: `Retry Concurrent #${i + 1}`,
        mobileNumber: `98500000${String(i + 1).padStart(2, "0")}`,
        city: "Ahmedabad",
        serviceId: 3,
        description: `Concurrent Service 3 load ${i + 1}`,
      }),
    );

    const results = await Promise.all(requests);
    expect(results.every((r) => r.lead.status === "DISTRIBUTED")).toBe(true);
    expect(store.leadAssignments).toHaveLength(60);

    const uniqueKeys = new Set(
      store.leadAssignments.map((a) => `${a.leadId}:${a.providerId}`),
    );
    expect(uniqueKeys.size).toBe(60);

    expect(store.providers.find((p) => p.id === 1)?.remainingQuota).toBe(5);
    expect(store.providers.find((p) => p.id === 4)?.remainingQuota).toBe(5);
    expect(store.allocationStates.find((a) => a.serviceId === 3)?.version).toBe(20);
  });

  it("retries RetryableConflictError and never retries P2002 in withMongoTxRetry, and throws ServiceNotFoundError for unknown service", async () => {
    let attempts = 0;
    const recovered = await withMongoTxRetry(async () => {
      attempts += 1;
      if (attempts < 3) {
        throw new RetryableConflictError("simulated CAS conflict");
      }
      return "ok";
    });
    expect(recovered).toBe("ok");
    expect(attempts).toBe(3);

    let p2002Attempts = 0;
    await expect(
      withMongoTxRetry(async () => {
        p2002Attempts += 1;
        throw makePrismaUniqueError("Lead_mobileNumber_serviceId_key");
      }),
    ).rejects.toMatchObject({ code: "P2002" });
    expect(p2002Attempts).toBe(1);

    await expect(
      createAndDistributeLead({
        customerName: "Unknown Service",
        mobileNumber: "9860000001",
        city: "Surat",
        serviceId: 99,
        description: "Invalid service",
      }),
    ).rejects.toBeInstanceOf(ServiceNotFoundError);
  });
});

describe("5) Notification Dispatch & Retry (src/lib/notifications.ts)", () => {
  beforeEach(() => {
    mockHarness.resetStore();
    delete process.env.SMTP_HOST;
  });

  it("records FAILED status on simulateEmailFail without blocking allocation, and retries cleanly without creating duplicate assignments", async () => {
    const store = mockHarness.getStore();
    const p2 = store.providers.find((p) => p.id === 2)!;
    p2.simulateEmailFail = true;

    const events: DashboardEvent[] = [];
    const unsubscribe = subscribeToDashboardEvents((evt) => events.push(evt));

    try {
      const distributed = await createAndDistributeLead({
        customerName: "Vikram Rao",
        mobileNumber: "9870000001",
        city: "Kochi",
        serviceId: 1,
        description: "Test notification fault injection",
      });

      expect(distributed.lead.status).toBe("DISTRIBUTED");
      expect(distributed.assignedProviders).toEqual([
        {
          providerId: 1,
          providerName: "Provider 1",
          isMandatory: true,
          notificationStatus: "SENT",
        },
        {
          providerId: 2,
          providerName: "Provider 2",
          isMandatory: false,
          notificationStatus: "FAILED",
        },
        {
          providerId: 3,
          providerName: "Provider 3",
          isMandatory: false,
          notificationStatus: "SENT",
        },
      ]);

      expect(store.leadAssignments).toHaveLength(3);
      const p2NotifBefore = store.notificationLogs.find((n) => n.providerId === 2)!;
      expect(p2NotifBefore.status).toBe("FAILED");
      expect(p2NotifBefore.attempts).toBe(1);
      expect(p2NotifBefore.sentAt).toBeNull();
      expect(p2NotifBefore.lastError).toContain("Simulated email delivery failure");

      // Clear fault flag on current store record and retry failed notifications
      store.providers.find((p) => p.id === 2)!.simulateEmailFail = false;
      const retryResult = await retryFailedNotifications();

      expect(retryResult).toMatchObject({
        attempted: 1,
        sent: 1,
        failed: 0,
      });
      expect(retryResult.results[0]).toMatchObject({
        providerId: 2,
        status: "SENT",
        attempts: 2,
        lastError: null,
      });
      expect(retryResult.results[0].sentAt).toBeTruthy();

      // Must NOT create duplicate LeadAssignment rows or re-send already SENT notifications
      expect(store.leadAssignments).toHaveLength(3);
      expect(store.notificationLogs.find((n) => n.providerId === 1)?.attempts).toBe(1);
      expect(store.notificationLogs.find((n) => n.providerId === 3)?.attempts).toBe(1);
      expect(events.some((e) => e.type === "notification_updated")).toBe(true);
    } finally {
      unsubscribe();
    }
  });
});

const isLiveIntegrationEnabled = Boolean(
  process.env.DATABASE_URL &&
    !process.env.DATABASE_URL.includes("<username>") &&
    process.env.RUN_INTEGRATION_TESTS === "1",
);

describe.skipIf(!isLiveIntegrationEnabled)(
  "Integration Hooks (live DATABASE_URL)",
  () => {
    type RealPrismaClient = typeof import("@/lib/prisma").default;
    let realPrisma: RealPrismaClient | null = null;
    const testMobile = "919999888877";

    beforeAll(async () => {
      const actual = await vi.importActual<typeof import("@/lib/prisma")>("@/lib/prisma");
      realPrisma = actual.default;
      delegateToRealPrisma = actual.default;
      const seedMod = await import("../prisma/seed");
      await seedMod.seedDatabase(actual.default);
    });

    afterAll(async () => {
      if (realPrisma) {
        try {
          const testLeads = await realPrisma.lead.findMany({
            where: { mobileNumber: testMobile },
            select: { id: true },
          });
          const leadIds = testLeads.map((l) => l.id);
          if (leadIds.length > 0) {
            await realPrisma.notificationLog.deleteMany({
              where: { leadAssignment: { leadId: { in: leadIds } } },
            });
            await realPrisma.leadAssignment.deleteMany({
              where: { leadId: { in: leadIds } },
            });
          }
          await realPrisma.lead.deleteMany({ where: { mobileNumber: testMobile } });
          await realPrisma.serviceAllocationState.updateMany({
            data: { lastPoolProviderId: null, version: 0 },
          });
          await realPrisma.provider.updateMany({
            data: {
              remainingQuota: 10,
              isActive: true,
              subscriptionStatus: "ACTIVE",
              simulateEmailFail: false,
            },
          });
        } finally {
          delegateToRealPrisma = null;
          await realPrisma.$disconnect();
        }
      } else {
        delegateToRealPrisma = null;
      }
    });

    it("distributes and enforces unique constraint against live MongoDB", async () => {
      const created = await createAndDistributeLead({
        customerName: "Live Integration Lead",
        mobileNumber: testMobile,
        city: "Bengaluru",
        serviceId: 1,
        description: "Integration verification lead",
      });
      expect(created.lead.status).toBe("DISTRIBUTED");
      expect(created.assignedProviders).toHaveLength(3);

      await expect(
        createAndDistributeLead({
          customerName: "Live Integration Lead Dup",
          mobileNumber: testMobile,
          city: "Bengaluru",
          serviceId: 1,
          description: "Duplicate integration verification",
        }),
      ).rejects.toBeInstanceOf(DuplicateEnquiryError);
    });
  },
);
