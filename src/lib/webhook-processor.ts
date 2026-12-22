import crypto from "node:crypto";
import prisma from "@/lib/prisma";
import { withMongoTxRetry } from "@/lib/distribution";
import { publishDashboardEvent } from "@/lib/event-bus";
import {
  formatZodErrors,
  paymentWebhookSchema,
  type ValidationIssue,
} from "@/lib/validation";
import { verifyWebhookSignature } from "@/lib/webhook-security";
import type {
  PaymentDTO,
  SubscriptionStatus,
  WebhookEventDTO,
  WebhookProcessStatus,
} from "@/lib/types";

export interface WebhookProcessResult {
  ok: boolean;
  httpStatus: number;
  body: {
    ok: boolean;
    status: WebhookProcessStatus | "INVALID_PAYLOAD" | "NOT_FOUND" | "ERROR";
    eventId?: string;
    orderId?: string | null;
    paymentId?: string | null;
    message: string;
    webhookEvent?: WebhookEventDTO;
    payment?: PaymentDTO;
    provider?: {
      id: number;
      name: string;
      isActive: boolean;
      subscriptionStatus: SubscriptionStatus;
      remainingQuota: number;
      monthlyQuota: number;
    };
    issues?: ValidationIssue[];
  };
}

type TxClient = Omit<
  typeof prisma,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$use" | "$extends"
>;

function toPrismaJson(value: unknown) {
  if (value === null || value === undefined) {
    return {};
  }
  return JSON.parse(JSON.stringify(value));
}

function toWebhookEventDto(record: {
  id: string;
  eventId: string;
  orderId: string | null;
  paymentId: string | null;
  eventType: string;
  status: WebhookProcessStatus;
  reason: string | null;
  payload: unknown;
  receivedAt: Date;
}): WebhookEventDTO {
  const payloadObj =
    record.payload &&
    typeof record.payload === "object" &&
    !Array.isArray(record.payload)
      ? (record.payload as Record<string, unknown>)
      : { raw: record.payload };

  return {
    id: record.id,
    eventId: record.eventId,
    orderId: record.orderId,
    paymentId: record.paymentId,
    eventType: record.eventType,
    status: record.status,
    reason: record.reason,
    payload: payloadObj,
    receivedAt: record.receivedAt.toISOString(),
  };
}

function toPaymentDto(
  record: {
    id: string;
    orderId: string;
    providerId: number;
    amount: number;
    currency: string;
    status: "PENDING" | "SUCCEEDED" | "FAILED";
    createdAt: Date;
    updatedAt: Date;
  },
  providerName?: string,
): PaymentDTO {
  return {
    id: record.id,
    orderId: record.orderId,
    providerId: record.providerId,
    providerName,
    amount: record.amount,
    currency: record.currency,
    status: record.status,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

/**
 * Verifies, validates, and idempotently processes a payment webhook payload.
 * Used by both POST /api/webhook/payment-success and POST /api/test-tools/simulate-webhook.
 */
export async function processPaymentWebhook(
  rawBody: string,
  signatureHeader: string | null,
): Promise<WebhookProcessResult> {
  let parsedJson: unknown = null;
  let validJson = false;
  try {
    parsedJson = JSON.parse(rawBody);
    validJson = parsedJson !== null && typeof parsedJson === "object";
  } catch {
    validJson = false;
  }

  const parsedObj = validJson ? (parsedJson as Record<string, unknown>) : null;
  const bestEffortEventId =
    typeof parsedObj?.eventId === "string" && parsedObj.eventId.trim().length > 0
      ? parsedObj.eventId.trim()
      : null;
  const bestEffortOrderId =
    typeof parsedObj?.orderId === "string" && parsedObj.orderId.trim().length > 0
      ? parsedObj.orderId.trim()
      : null;
  const bestEffortEventType =
    typeof parsedObj?.eventType === "string" &&
    parsedObj.eventType.trim().length > 0
      ? parsedObj.eventType.trim()
      : "unknown";

  // 1) Verify HMAC-SHA256 signature against exact raw body
  let signatureValid = false;
  try {
    signatureValid = verifyWebhookSignature(rawBody, signatureHeader);
  } catch (err) {
    console.error("[processPaymentWebhook] Signature verification error:", err);
    return {
      ok: false,
      httpStatus: 500,
      body: {
        ok: false,
        status: "ERROR",
        message: "Webhook signature verification configuration error",
      },
    };
  }

  if (!signatureValid) {
    // Suffix with a random UUID so replayed invalid-sig payloads never collide on unique eventId
    const rejectedEventId = bestEffortEventId
      ? `${bestEffortEventId}:invalid-sig:${crypto.randomUUID().slice(0, 8)}`
      : `invalid-sig:${crypto.randomUUID()}`;
    const rejectReason = signatureHeader
      ? "Invalid HMAC-SHA256 webhook signature"
      : "Missing webhook signature header";

    try {
      const loggedEvent = await prisma.webhookEvent.create({
        data: {
          eventId: rejectedEventId,
          orderId: bestEffortOrderId,
          eventType: bestEffortEventType,
          status: "REJECTED_INVALID_SIG",
          reason: rejectReason,
          payload: toPrismaJson(validJson ? parsedJson : { rawBody }),
        },
      });

      return {
        ok: false,
        httpStatus: 401,
        body: {
          ok: false,
          status: "REJECTED_INVALID_SIG",
          eventId: loggedEvent.eventId,
          orderId: loggedEvent.orderId,
          message: rejectReason,
          webhookEvent: toWebhookEventDto(loggedEvent),
        },
      };
    } catch (err) {
      console.error(
        "[processPaymentWebhook] Failed to log invalid signature event:",
        err,
      );
      return {
        ok: false,
        httpStatus: 401,
        body: {
          ok: false,
          status: "REJECTED_INVALID_SIG",
          eventId: rejectedEventId,
          orderId: bestEffortOrderId,
          message: rejectReason,
        },
      };
    }
  }

  // 2) Validate JSON & schema
  if (!validJson) {
    return {
      ok: false,
      httpStatus: 400,
      body: {
        ok: false,
        status: "INVALID_PAYLOAD",
        message: "Invalid JSON webhook payload",
      },
    };
  }

  const validated = paymentWebhookSchema.safeParse(parsedJson);
  if (!validated.success) {
    return {
      ok: false,
      httpStatus: 400,
      body: {
        ok: false,
        status: "INVALID_PAYLOAD",
        message: "Webhook payload validation failed",
        issues: formatZodErrors(validated.error),
      },
    };
  }

  const { eventId, eventType, orderId, reason } = validated.data;

  // 3) Transactional idempotency check, atomic Payment transition, Provider activation/quota reset, and audit log
  try {
    type TxOutcome =
      | {
          kind: "DUPLICATE_EVENT";
          webhookEvent: Awaited<ReturnType<typeof prisma.webhookEvent.create>>;
        }
      | {
          kind: "ALREADY_PROCESSED";
          payment: NonNullable<
            Awaited<ReturnType<typeof prisma.payment.findUnique>>
          >;
          webhookEvent: Awaited<
            ReturnType<typeof prisma.webhookEvent.create>
          > | null;
        }
      | { kind: "PAYMENT_NOT_FOUND" }
      | {
          kind: "PROCESSED";
          payment: NonNullable<
            Awaited<ReturnType<typeof prisma.payment.findUnique>>
          >;
          provider: NonNullable<
            Awaited<ReturnType<typeof prisma.provider.findUnique>>
          >;
          webhookEvent: Awaited<ReturnType<typeof prisma.webhookEvent.create>>;
        }
      | {
          kind: "FAILED_PAYMENT";
          payment: NonNullable<
            Awaited<ReturnType<typeof prisma.payment.findUnique>>
          >;
          provider: NonNullable<
            Awaited<ReturnType<typeof prisma.provider.findUnique>>
          >;
          webhookEvent: Awaited<ReturnType<typeof prisma.webhookEvent.create>>;
        };

    const outcome = await withMongoTxRetry<TxOutcome>(() =>
      prisma.$transaction<TxOutcome>(
        async (tx: TxClient): Promise<TxOutcome> => {
          // Check idempotency by unique eventId first
          const existingEvent = await tx.webhookEvent.findUnique({
            where: { eventId },
          });
          if (existingEvent) {
            return {
              kind: "DUPLICATE_EVENT",
              webhookEvent: existingEvent,
            };
          }

          const nextPaymentStatus =
            eventType === "payment.succeeded" ? "SUCCEEDED" : "FAILED";

          // Atomic PENDING -> SUCCEEDED/FAILED guard
          const transition = await tx.payment.updateMany({
            where: {
              orderId,
              status: "PENDING",
            },
            data: {
              status: nextPaymentStatus,
            },
          });

          if (transition.count === 0) {
            const existingPayment = await tx.payment.findUnique({
              where: { orderId },
            });
            if (!existingPayment) {
              return { kind: "PAYMENT_NOT_FOUND" };
            }

            let dupLog: Awaited<
              ReturnType<typeof prisma.webhookEvent.create>
            > | null = null;
            try {
              dupLog = await tx.webhookEvent.create({
                data: {
                  eventId,
                  orderId,
                  paymentId: existingPayment.id,
                  eventType,
                  status: "REJECTED_DUPLICATE",
                  reason: `Payment order ${orderId} already processed (${existingPayment.status})`,
                  payload: toPrismaJson(parsedJson),
                },
              });
            } catch (err) {
              if (!isUniqueConstraintError(err)) throw err;
            }

            return {
              kind: "ALREADY_PROCESSED",
              payment: existingPayment,
              webhookEvent: dupLog,
            };
          }

          const updatedPayment = await tx.payment.findUniqueOrThrow({
            where: { orderId },
          });

          const currentProvider = await tx.provider.findUniqueOrThrow({
            where: { id: updatedPayment.providerId },
          });

          if (eventType === "payment.succeeded") {
            const updatedProvider = await tx.provider.update({
              where: { id: currentProvider.id },
              data: {
                subscriptionStatus: "ACTIVE",
                isActive: true,
                remainingQuota: currentProvider.monthlyQuota,
              },
            });

            const webhookEvent = await tx.webhookEvent.create({
              data: {
                eventId,
                orderId,
                paymentId: updatedPayment.id,
                eventType,
                status: "PROCESSED",
                reason:
                  reason ??
                  `Payment succeeded; ${updatedProvider.name} activated with quota ${updatedProvider.monthlyQuota}`,
                payload: toPrismaJson(parsedJson),
              },
            });

            return {
              kind: "PROCESSED",
              payment: updatedPayment,
              provider: updatedProvider,
              webhookEvent,
            };
          }

          // payment.failed: record FAILED payment without changing provider quota or isActive
          const webhookEvent = await tx.webhookEvent.create({
            data: {
              eventId,
              orderId,
              paymentId: updatedPayment.id,
              eventType,
              status: "FAILED_PAYMENT",
              reason:
                reason ??
                `Payment failed for order ${orderId}; provider quota unchanged`,
              payload: toPrismaJson(parsedJson),
            },
          });

          return {
            kind: "FAILED_PAYMENT",
            payment: updatedPayment,
            provider: currentProvider,
            webhookEvent,
          };
        },
        {
          maxWait: 10000,
          timeout: 20000,
        },
      ),
    );

    if (outcome.kind === "DUPLICATE_EVENT") {
      return {
        ok: false,
        httpStatus: 409,
        body: {
          ok: false,
          status: "REJECTED_DUPLICATE",
          eventId,
          orderId,
          paymentId: outcome.webhookEvent.paymentId,
          message: `Duplicate webhook eventId '${eventId}' already processed`,
          webhookEvent: toWebhookEventDto(outcome.webhookEvent),
        },
      };
    }

    if (outcome.kind === "PAYMENT_NOT_FOUND") {
      return {
        ok: false,
        httpStatus: 404,
        body: {
          ok: false,
          status: "NOT_FOUND",
          eventId,
          orderId,
          message: `Payment order '${orderId}' not found`,
        },
      };
    }

    if (outcome.kind === "ALREADY_PROCESSED") {
      return {
        ok: false,
        httpStatus: 409,
        body: {
          ok: false,
          status: "REJECTED_DUPLICATE",
          eventId,
          orderId,
          paymentId: outcome.payment.id,
          message: `Payment order '${orderId}' already has status ${outcome.payment.status}`,
          payment: toPaymentDto(outcome.payment),
          webhookEvent: outcome.webhookEvent
            ? toWebhookEventDto(outcome.webhookEvent)
            : undefined,
        },
      };
    }

    if (outcome.kind === "PROCESSED") {
      publishDashboardEvent("quota_updated", {
        providerId: outcome.provider.id,
        message: `${outcome.provider.name} subscription activated and quota reset to ${outcome.provider.remainingQuota}`,
        meta: {
          orderId,
          eventId,
          remainingQuota: outcome.provider.remainingQuota,
        },
      });
      publishDashboardEvent("provider_updated", {
        providerId: outcome.provider.id,
        message: `${outcome.provider.name} activated via payment webhook`,
      });

      return {
        ok: true,
        httpStatus: 200,
        body: {
          ok: true,
          status: "PROCESSED",
          eventId,
          orderId,
          paymentId: outcome.payment.id,
          message: `Payment succeeded; ${outcome.provider.name} activated with ${outcome.provider.remainingQuota} monthly quota`,
          payment: toPaymentDto(outcome.payment, outcome.provider.name),
          provider: {
            id: outcome.provider.id,
            name: outcome.provider.name,
            isActive: outcome.provider.isActive,
            subscriptionStatus: outcome.provider.subscriptionStatus,
            remainingQuota: outcome.provider.remainingQuota,
            monthlyQuota: outcome.provider.monthlyQuota,
          },
          webhookEvent: toWebhookEventDto(outcome.webhookEvent),
        },
      };
    }

    // FAILED_PAYMENT
    publishDashboardEvent("provider_updated", {
      providerId: outcome.provider.id,
      message: `Payment failed for order ${orderId}; quota unchanged`,
      meta: { orderId, eventId, status: "FAILED_PAYMENT" },
    });

    return {
      ok: true,
      httpStatus: 200,
      body: {
        ok: true,
        status: "FAILED_PAYMENT",
        eventId,
        orderId,
        paymentId: outcome.payment.id,
        message: `Payment failed recorded for order ${orderId}; provider quota unchanged`,
        payment: toPaymentDto(outcome.payment, outcome.provider.name),
        provider: {
          id: outcome.provider.id,
          name: outcome.provider.name,
          isActive: outcome.provider.isActive,
          subscriptionStatus: outcome.provider.subscriptionStatus,
          remainingQuota: outcome.provider.remainingQuota,
          monthlyQuota: outcome.provider.monthlyQuota,
        },
        webhookEvent: toWebhookEventDto(outcome.webhookEvent),
      },
    };
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return {
        ok: false,
        httpStatus: 409,
        body: {
          ok: false,
          status: "REJECTED_DUPLICATE",
          eventId,
          orderId,
          message: `Duplicate webhook eventId '${eventId}' detected`,
        },
      };
    }

    console.error("[processPaymentWebhook] Transaction error:", err);
    return {
      ok: false,
      httpStatus: 500,
      body: {
        ok: false,
        status: "ERROR",
        eventId,
        orderId,
        message: "Failed to process payment webhook",
      },
    };
  }
}
