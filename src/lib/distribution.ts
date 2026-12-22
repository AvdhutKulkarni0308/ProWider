import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { publishDashboardEvent } from "@/lib/event-bus";
import {
  dispatchNotificationsForLead,
  type NotificationBatchResult,
} from "@/lib/notifications";
import { normalizeMobileNumber } from "@/lib/validation";
import type {
  AssignmentDTO,
  LeadDTO,
  LeadStatus,
  LeadSubmissionResponseDTO,
  NotificationLogDTO,
  NotificationStatus,
  SubscriptionStatus,
} from "@/lib/types";

interface ServiceRecord {
  id: number;
  name: string;
  description: string | null;
  mandatoryProviderIds: number[];
  poolProviderIds: number[];
  requiredProviders: number;
}

interface ServiceAllocationStateRecord {
  serviceId: number;
  lastPoolProviderId: number | null;
  version: number;
  updatedAt: Date;
}

interface ProviderRecord {
  id: number;
  name: string;
  email: string;
  monthlyQuota: number;
  remainingQuota: number;
  isActive: boolean;
  subscriptionStatus: SubscriptionStatus;
  simulateEmailFail: boolean;
}

interface LeadRecord {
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

interface LeadAssignmentRecord {
  id: string;
  leadId: string;
  providerId: number;
  isMandatory: boolean;
  assignedAt: Date;
}

interface NotificationLogRecord {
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

export type MongoTxCallback<T> =
  | ((tx: Prisma.TransactionClient) => Promise<T>)
  | (() => Promise<T>);

export class DuplicateEnquiryError extends Error {
  readonly code = "DUPLICATE_ENQUIRY" as const;
  readonly statusCode = 409 as const;

  constructor(message = "A lead with this mobile number and service already exists") {
    super(message);
    this.name = "DuplicateEnquiryError";
    Object.setPrototypeOf(this, DuplicateEnquiryError.prototype);
  }
}

export class RetryableConflictError extends Error {
  readonly code = "RETRYABLE_CONFLICT" as const;

  constructor(message = "Concurrent modification conflict, retrying transaction") {
    super(message);
    this.name = "RetryableConflictError";
    Object.setPrototypeOf(this, RetryableConflictError.prototype);
  }
}

export class ServiceNotFoundError extends Error {
  readonly code = "SERVICE_NOT_FOUND" as const;
  readonly statusCode = 404 as const;

  constructor(serviceId: number) {
    super(`Service ${serviceId} was not found`);
    this.name = "ServiceNotFoundError";
    Object.setPrototypeOf(this, ServiceNotFoundError.prototype);
  }
}

export interface CreateLeadInput {
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceId: number;
  description: string;
}

export interface RetryAllocationsResult {
  checked: number;
  distributed: number;
  stillPending: number;
  skipped: number;
  results: Array<{
    leadId: string;
    serviceId: number;
    previousStatus: "PENDING_ALLOCATION";
    currentStatus: "DISTRIBUTED" | "PENDING_ALLOCATION" | "SKIPPED";
    pendingReason: string | null;
    assignedProviderIds: number[];
    notifications?: NotificationBatchResult;
  }>;
}

function getPrismaErrorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === "string" || typeof code === "number" ? String(code) : undefined;
  }
  return undefined;
}

export function isPrismaUniqueViolation(error: unknown): boolean {
  return getPrismaErrorCode(error) === "P2002";
}

function collectErrorText(error: unknown): string {
  if (!(error instanceof Error)) {
    return typeof error === "string" ? error : "";
  }
  const parts: string[] = [error.message];
  const record = error as unknown as Record<string, unknown>;
  if (Array.isArray(record.errorLabels)) {
    parts.push(record.errorLabels.map(String).join(" "));
  }
  if (record.meta && typeof record.meta === "object") {
    parts.push(JSON.stringify(record.meta));
  }
  if (record.cause) {
    parts.push(collectErrorText(record.cause));
  }
  return parts.join(" ");
}

export function isRetryableTxError(error: unknown): boolean {
  if (error instanceof DuplicateEnquiryError || isPrismaUniqueViolation(error)) {
    return false;
  }
  if (error instanceof RetryableConflictError) {
    return true;
  }

  const code = getPrismaErrorCode(error);
  if (code === "P2034" || code === "112") {
    return true;
  }

  const text = collectErrorText(error).toLowerCase();
  return (
    text.includes("writeconflict") ||
    text.includes("write conflict") ||
    text.includes("transienttransactionerror")
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes a transactional operation with exponential jittered backoff on
 * Prisma P2034, Mongo WriteConflict, TransientTransactionError, and
 * RetryableConflictError. Never retries P2002 unique constraint violations.
 *
 * Accepts either a zero-arg function (such as one calling `prisma.$transaction`)
 * or a `(tx) => Promise<T>` callback, which is automatically wrapped in a
 * Prisma interactive transaction.
 */
export async function withMongoTxRetry<T>(
  fn: MongoTxCallback<T>,
  maxRetries = 15,
): Promise<T> {
  let attempt = 0;

  while (true) {
    try {
      if (fn.length > 0) {
        return await prisma.$transaction(
          (tx: Prisma.TransactionClient) =>
            (fn as (tx: Prisma.TransactionClient) => Promise<T>)(tx),
          { maxWait: 10000, timeout: 20000 },
        );
      }
      return await (fn as () => Promise<T>)();
    } catch (error) {
      if (!isRetryableTxError(error) || attempt >= maxRetries) {
        throw error;
      }

      const expCap = Math.min(250, 15 * Math.pow(2, Math.min(attempt, 6)));
      const jitter = Math.floor(Math.random() * expCap);
      const delayMs = Math.max(10, Math.floor(expCap / 2) + jitter);
      attempt += 1;
      await sleep(delayMs);
    }
  }
}

type SelectionOutcome =
  | {
      ok: true;
      chosenProviders: Array<{ provider: ProviderRecord; isMandatory: boolean }>;
      newLastPoolProviderId: number | null;
    }
  | {
      ok: false;
      pendingReason: string;
    };

/**
 * Evaluates mandatory availability and circular pool rotation strictly after
 * `allocState.lastPoolProviderId`. Guarantees either a full set of
 * `service.requiredProviders` providers or an explicit pending reason.
 */
function selectProvidersForService(
  service: ServiceRecord,
  allocState: ServiceAllocationStateRecord,
  providers: ProviderRecord[],
): SelectionOutcome {
  const providerById = new Map<number, ProviderRecord>(
    providers.map((p) => [p.id, p]),
  );

  const mandatoryIds = Array.from(new Set<number>(service.mandatoryProviderIds));
  const mandatorySet = new Set<number>(mandatoryIds);
  const poolIds = Array.from(
    new Set<number>(service.poolProviderIds.filter((id: number) => !mandatorySet.has(id))),
  );

  const unavailableMandatory: string[] = [];
  const chosenMandatory: Array<{ provider: ProviderRecord; isMandatory: boolean }> = [];

  for (const id of mandatoryIds) {
    const provider = providerById.get(id);
    if (!provider) {
      unavailableMandatory.push(`Provider ${id} (not found)`);
    } else if (!provider.isActive) {
      unavailableMandatory.push(`${provider.name} (inactive)`);
    } else if (provider.remainingQuota <= 0) {
      unavailableMandatory.push(`${provider.name} (quota exhausted)`);
    } else {
      chosenMandatory.push({ provider, isMandatory: true });
    }
  }

  const neededPool = Math.max(0, service.requiredProviders - mandatoryIds.length);
  const poolLen = poolIds.length;

  let startIndex = 0;
  if (poolLen > 0 && allocState.lastPoolProviderId !== null) {
    const lastIdx = poolIds.indexOf(allocState.lastPoolProviderId);
    if (lastIdx !== -1) {
      startIndex = (lastIdx + 1) % poolLen;
    }
  }

  const chosenPool: Array<{ provider: ProviderRecord; isMandatory: boolean }> = [];
  for (let offset = 0; offset < poolLen && chosenPool.length < neededPool; offset++) {
    const candidateId = poolIds[(startIndex + offset) % poolLen];
    const candidate = providerById.get(candidateId);
    if (candidate && candidate.isActive && candidate.remainingQuota > 0) {
      chosenPool.push({ provider: candidate, isMandatory: false });
    }
  }

  const reasons: string[] = [];
  if (unavailableMandatory.length > 0) {
    reasons.push(`Mandatory provider unavailable: ${unavailableMandatory.join(", ")}`);
  }
  if (chosenPool.length < neededPool) {
    reasons.push(
      `Insufficient eligible pool providers for ${service.name}: needed ${neededPool}, available ${chosenPool.length}`,
    );
  }

  if (reasons.length > 0) {
    return {
      ok: false,
      pendingReason: reasons.join("; "),
    };
  }

  const newLastPoolProviderId =
    chosenPool.length > 0
      ? chosenPool[chosenPool.length - 1].provider.id
      : allocState.lastPoolProviderId;

  return {
    ok: true,
    chosenProviders: [...chosenMandatory, ...chosenPool],
    newLastPoolProviderId,
  };
}

async function readServiceAllocationContext(
  tx: Prisma.TransactionClient,
  serviceId: number,
): Promise<{
  service: ServiceRecord;
  allocState: ServiceAllocationStateRecord;
  providers: ProviderRecord[];
}> {
  const service = (await tx.service.findUnique({
    where: { id: serviceId },
  })) as ServiceRecord | null;

  if (!service) {
    throw new ServiceNotFoundError(serviceId);
  }

  let allocState = (await tx.serviceAllocationState.findUnique({
    where: { serviceId },
  })) as ServiceAllocationStateRecord | null;

  if (!allocState) {
    try {
      allocState = (await tx.serviceAllocationState.create({
        data: {
          serviceId,
          lastPoolProviderId: null,
          version: 0,
        },
      })) as ServiceAllocationStateRecord;
    } catch (error) {
      if (isPrismaUniqueViolation(error)) {
        throw new RetryableConflictError(
          `Allocation state initialized concurrently for service ${serviceId}`,
        );
      }
      throw error;
    }
  }

  const candidateIds = Array.from(
    new Set<number>([...service.mandatoryProviderIds, ...service.poolProviderIds]),
  );

  const providers = (await tx.provider.findMany({
    where: { id: { in: candidateIds } },
  })) as ProviderRecord[];

  return { service, allocState, providers };
}

/**
 * Performs optimistic CAS on ServiceAllocationState and conditional atomic
 * quota decrements for every chosen provider. Any mismatch throws
 * RetryableConflictError so the MongoDB transaction aborts cleanly.
 */
async function commitAllocationMutations(
  tx: Prisma.TransactionClient,
  serviceId: number,
  allocState: ServiceAllocationStateRecord,
  selection: Extract<SelectionOutcome, { ok: true }>,
): Promise<void> {
  const cas = (await tx.serviceAllocationState.updateMany({
    where: {
      serviceId,
      version: allocState.version,
    },
    data: {
      lastPoolProviderId: selection.newLastPoolProviderId,
      version: { increment: 1 },
    },
  })) as { count: number };

  if (cas.count !== 1) {
    throw new RetryableConflictError(
      `ServiceAllocationState CAS conflict for service ${serviceId} (expected version ${allocState.version})`,
    );
  }

  // Update providers in deterministic ascending id order to reduce lock contention.
  const sortedProviders = [...selection.chosenProviders].sort(
    (a, b) => a.provider.id - b.provider.id,
  );

  for (const { provider } of sortedProviders) {
    const dec = (await tx.provider.updateMany({
      where: {
        id: provider.id,
        isActive: true,
        remainingQuota: { gt: 0 },
      },
      data: {
        remainingQuota: { decrement: 1 },
      },
    })) as { count: number };

    if (dec.count !== 1) {
      throw new RetryableConflictError(
        `Provider ${provider.id} became inactive or exhausted quota during allocation`,
      );
    }
  }
}

async function createAssignmentsAndNotifications(
  tx: Prisma.TransactionClient,
  leadId: string,
  chosenProviders: Array<{ provider: ProviderRecord; isMandatory: boolean }>,
): Promise<{
  assignments: AssignmentDTO[];
  assignedProviders: LeadSubmissionResponseDTO["assignedProviders"];
}> {
  const assignments: AssignmentDTO[] = [];
  const assignedProviders: LeadSubmissionResponseDTO["assignedProviders"] = [];

  for (const { provider, isMandatory } of chosenProviders) {
    const assignment = (await tx.leadAssignment.create({
      data: {
        leadId,
        providerId: provider.id,
        isMandatory,
      },
    })) as LeadAssignmentRecord;

    const notification = (await tx.notificationLog.create({
      data: {
        leadAssignmentId: assignment.id,
        providerId: provider.id,
        recipientEmail: provider.email,
        status: "PENDING",
      },
    })) as NotificationLogRecord;

    const notificationDto: NotificationLogDTO = {
      id: notification.id,
      leadAssignmentId: notification.leadAssignmentId,
      providerId: notification.providerId,
      providerName: provider.name,
      recipientEmail: notification.recipientEmail,
      status: notification.status,
      attempts: notification.attempts,
      lastError: notification.lastError,
      lastAttemptAt: notification.lastAttemptAt
        ? notification.lastAttemptAt.toISOString()
        : null,
      sentAt: notification.sentAt ? notification.sentAt.toISOString() : null,
      createdAt: notification.createdAt.toISOString(),
      updatedAt: notification.updatedAt.toISOString(),
    };

    assignments.push({
      id: assignment.id,
      leadId: assignment.leadId,
      providerId: assignment.providerId,
      providerName: provider.name,
      isMandatory: assignment.isMandatory,
      assignedAt: assignment.assignedAt.toISOString(),
      notification: notificationDto,
    });

    assignedProviders.push({
      providerId: provider.id,
      providerName: provider.name,
      isMandatory,
      notificationStatus: notification.status,
    });
  }

  return { assignments, assignedProviders };
}

function applyDispatchedNotificationStatuses(
  response: LeadSubmissionResponseDTO,
  batch: NotificationBatchResult,
): LeadSubmissionResponseDTO {
  const statusByAssignmentId = new Map<string, NotificationBatchResult["results"][number]>(
    batch.results.map((item) => [item.leadAssignmentId, item]),
  );

  const updatedAssignments = (response.lead.assignments ?? []).map((assignment) => {
    const dispatched = statusByAssignmentId.get(assignment.id);
    if (!dispatched || !assignment.notification) {
      return assignment;
    }

    return {
      ...assignment,
      notification: {
        ...assignment.notification,
        status: dispatched.status as NotificationStatus,
        attempts: dispatched.attempts,
        lastError: dispatched.lastError,
        lastAttemptAt: dispatched.lastAttemptAt,
        sentAt: dispatched.sentAt,
      },
    };
  });

  const statusByProviderId = new Map<number, NotificationStatus>(
    batch.results.map((item) => [item.providerId, item.status]),
  );

  const updatedAssignedProviders = response.assignedProviders.map((provider) => ({
    ...provider,
    notificationStatus:
      statusByProviderId.get(provider.providerId) ?? provider.notificationStatus,
  }));

  return {
    ...response,
    lead: {
      ...response.lead,
      assignments: updatedAssignments,
    },
    assignedProviders: updatedAssignedProviders,
  };
}

/**
 * Atomically creates a lead and distributes it to 3 eligible providers using
 * optimistic CAS rotation and conditional quota decrements inside a MongoDB
 * Prisma transaction. On unavailability, creates a PENDING_ALLOCATION lead
 * with zero partial allocations.
 */
export async function createAndDistributeLead(
  input: CreateLeadInput,
): Promise<LeadSubmissionResponseDTO> {
  const normalizedMobile = normalizeMobileNumber(input.mobileNumber);
  const customerName = input.customerName.trim();
  const city = input.city.trim();
  const description = input.description.trim();

  const txResult = await withMongoTxRetry<LeadSubmissionResponseDTO>(
    async (tx: Prisma.TransactionClient) => {
      const { service, allocState, providers } = await readServiceAllocationContext(
        tx,
        input.serviceId,
      );

      const selection = selectProvidersForService(service, allocState, providers);

      if (!selection.ok) {
        let pendingLead: LeadRecord;
        try {
          pendingLead = (await tx.lead.create({
            data: {
              customerName,
              mobileNumber: normalizedMobile,
              city,
              serviceId: service.id,
              description,
              status: "PENDING_ALLOCATION",
              pendingReason: selection.pendingReason,
            },
          })) as LeadRecord;
        } catch (error) {
          if (isPrismaUniqueViolation(error)) {
            throw new DuplicateEnquiryError(
              `A lead for mobile ${normalizedMobile} and service ${service.id} already exists`,
            );
          }
          throw error;
        }

        const leadDto: LeadDTO = {
          id: pendingLead.id,
          customerName: pendingLead.customerName,
          mobileNumber: pendingLead.mobileNumber,
          city: pendingLead.city,
          serviceId: pendingLead.serviceId,
          serviceName: service.name,
          description: pendingLead.description,
          status: pendingLead.status,
          pendingReason: pendingLead.pendingReason,
          createdAt: pendingLead.createdAt.toISOString(),
          updatedAt: pendingLead.updatedAt.toISOString(),
          assignments: [],
        };

        return {
          lead: leadDto,
          assignedProviders: [],
          pendingReason: pendingLead.pendingReason,
        };
      }

      await commitAllocationMutations(tx, service.id, allocState, selection);

      let distributedLead: LeadRecord;
      try {
        distributedLead = (await tx.lead.create({
          data: {
            customerName,
            mobileNumber: normalizedMobile,
            city,
            serviceId: service.id,
            description,
            status: "DISTRIBUTED",
            pendingReason: null,
          },
        })) as LeadRecord;
      } catch (error) {
        if (isPrismaUniqueViolation(error)) {
          throw new DuplicateEnquiryError(
            `A lead for mobile ${normalizedMobile} and service ${service.id} already exists`,
          );
        }
        throw error;
      }

      const { assignments, assignedProviders } = await createAssignmentsAndNotifications(
        tx,
        distributedLead.id,
        selection.chosenProviders,
      );

      const leadDto: LeadDTO = {
        id: distributedLead.id,
        customerName: distributedLead.customerName,
        mobileNumber: distributedLead.mobileNumber,
        city: distributedLead.city,
        serviceId: distributedLead.serviceId,
        serviceName: service.name,
        description: distributedLead.description,
        status: distributedLead.status,
        pendingReason: distributedLead.pendingReason,
        createdAt: distributedLead.createdAt.toISOString(),
        updatedAt: distributedLead.updatedAt.toISOString(),
        assignments,
      };

      return {
        lead: leadDto,
        assignedProviders,
        pendingReason: null,
      };
    },
  );

  if (txResult.lead.status === "DISTRIBUTED") {
    const dispatchBatch = await dispatchNotificationsForLead(txResult.lead.id, {
      emitEvent: false,
    });
    const finalResult = applyDispatchedNotificationStatuses(txResult, dispatchBatch);

    publishDashboardEvent("lead_distributed", {
      leadId: finalResult.lead.id,
      serviceId: finalResult.lead.serviceId,
      providerIds: finalResult.assignedProviders.map((p) => p.providerId),
      message: `Distributed lead ${finalResult.lead.id} to providers ${finalResult.assignedProviders
        .map((p) => p.providerId)
        .join(", ")}`,
      meta: {
        notificationsSent: dispatchBatch.sent,
        notificationsFailed: dispatchBatch.failed,
      },
    });

    return finalResult;
  }

  publishDashboardEvent("lead_pending", {
    leadId: txResult.lead.id,
    serviceId: txResult.lead.serviceId,
    message: txResult.pendingReason ?? "Lead queued for pending allocation",
  });

  return txResult;
}

type RetryLeadTxOutcome =
  | { kind: "SKIPPED"; leadId: string; serviceId: number }
  | {
      kind: "STILL_PENDING";
      leadId: string;
      serviceId: number;
      pendingReason: string;
    }
  | {
      kind: "DISTRIBUTED";
      leadId: string;
      serviceId: number;
      assignedProviderIds: number[];
    };

/**
 * Retries all PENDING_ALLOCATION leads in FIFO (createdAt asc) order using
 * the same CAS + atomic quota-decrement transaction logic. Dispatches email
 * notifications outside the transaction for each newly distributed lead.
 */
export async function retryPendingAllocations(): Promise<RetryAllocationsResult> {
  const pendingLeads = (await prisma.lead.findMany({
    where: { status: "PENDING_ALLOCATION" },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      serviceId: true,
    },
  })) as Array<{ id: string; serviceId: number }>;

  const results: RetryAllocationsResult["results"] = [];
  let distributed = 0;
  let stillPending = 0;
  let skipped = 0;

  for (const pending of pendingLeads) {
    const outcome = await withMongoTxRetry<RetryLeadTxOutcome>(
      async (tx: Prisma.TransactionClient) => {
        const lead = (await tx.lead.findUnique({
          where: { id: pending.id },
        })) as LeadRecord | null;

        if (!lead || lead.status !== "PENDING_ALLOCATION") {
          return {
            kind: "SKIPPED",
            leadId: pending.id,
            serviceId: pending.serviceId,
          };
        }

        const { service, allocState, providers } = await readServiceAllocationContext(
          tx,
          lead.serviceId,
        );

        const selection = selectProvidersForService(service, allocState, providers);

        if (!selection.ok) {
          if (lead.pendingReason !== selection.pendingReason) {
            await tx.lead.update({
              where: { id: lead.id },
              data: { pendingReason: selection.pendingReason },
            });
          }

          return {
            kind: "STILL_PENDING",
            leadId: lead.id,
            serviceId: lead.serviceId,
            pendingReason: selection.pendingReason,
          };
        }

        await commitAllocationMutations(tx, service.id, allocState, selection);

        const updatedLead = (await tx.lead.updateMany({
          where: {
            id: lead.id,
            status: "PENDING_ALLOCATION",
          },
          data: {
            status: "DISTRIBUTED",
            pendingReason: null,
          },
        })) as { count: number };

        if (updatedLead.count !== 1) {
          throw new RetryableConflictError(
            `Pending lead ${lead.id} was modified concurrently during retry`,
          );
        }

        await createAssignmentsAndNotifications(
          tx,
          lead.id,
          selection.chosenProviders,
        );

        return {
          kind: "DISTRIBUTED",
          leadId: lead.id,
          serviceId: lead.serviceId,
          assignedProviderIds: selection.chosenProviders.map((c) => c.provider.id),
        };
      },
    );

    if (outcome.kind === "SKIPPED") {
      skipped += 1;
      results.push({
        leadId: outcome.leadId,
        serviceId: outcome.serviceId,
        previousStatus: "PENDING_ALLOCATION",
        currentStatus: "SKIPPED",
        pendingReason: null,
        assignedProviderIds: [],
      });
      continue;
    }

    if (outcome.kind === "STILL_PENDING") {
      stillPending += 1;
      results.push({
        leadId: outcome.leadId,
        serviceId: outcome.serviceId,
        previousStatus: "PENDING_ALLOCATION",
        currentStatus: "PENDING_ALLOCATION",
        pendingReason: outcome.pendingReason,
        assignedProviderIds: [],
      });
      continue;
    }

    distributed += 1;
    const notifications = await dispatchNotificationsForLead(outcome.leadId, {
      emitEvent: false,
    });

    publishDashboardEvent("lead_distributed", {
      leadId: outcome.leadId,
      serviceId: outcome.serviceId,
      providerIds: outcome.assignedProviderIds,
      message: `Retry distributed pending lead ${outcome.leadId} to providers ${outcome.assignedProviderIds.join(", ")}`,
      meta: {
        retriedFromPending: true,
        notificationsSent: notifications.sent,
        notificationsFailed: notifications.failed,
      },
    });

    results.push({
      leadId: outcome.leadId,
      serviceId: outcome.serviceId,
      previousStatus: "PENDING_ALLOCATION",
      currentStatus: "DISTRIBUTED",
      pendingReason: null,
      assignedProviderIds: outcome.assignedProviderIds,
      notifications,
    });
  }

  return {
    checked: pendingLeads.length,
    distributed,
    stillPending,
    skipped,
    results,
  };
}
