import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import prisma from "@/lib/prisma";
import { isTestToolsAuthenticated } from "@/lib/test-auth";
import { formatZodErrors } from "@/lib/validation";
import { processPaymentWebhook } from "@/lib/webhook-processor";
import { signWebhookPayload } from "@/lib/webhook-security";

const scenarioEnum = z.enum([
  "success",
  "failed",
  "duplicate",
  "invalid_signature",
]);

const simulateWebhookSchema = z
  .object({
    scenario: scenarioEnum.optional(),
    mode: scenarioEnum.optional(),
    providerId: z
      .number()
      .int("providerId must be an integer")
      .min(1, "providerId must be between 1 and 8")
      .max(8, "providerId must be between 1 and 8")
      .optional(),
    orderId: z.string().trim().min(1).optional(),
    eventId: z.string().trim().min(1).optional(),
  })
  .refine((data) => Boolean(data.scenario ?? data.mode), {
    message: "scenario is required (success | failed | duplicate | invalid_signature)",
  });

export async function POST(request: NextRequest) {
  const authenticated = await isTestToolsAuthenticated(request);
  if (!authenticated) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body" },
      { status: 400 },
    );
  }

  const parsed = simulateWebhookSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Validation failed",
        issues: formatZodErrors(parsed.error),
      },
      { status: 400 },
    );
  }

  const scenario = (parsed.data.scenario ?? parsed.data.mode)!;
  const { providerId } = parsed.data;

  if (scenario !== "invalid_signature" && !process.env.WEBHOOK_SECRET?.trim()) {
    return NextResponse.json(
      { error: "WEBHOOK_SECRET is not configured on the server" },
      { status: 500 },
    );
  }

  try {
    let resolvedEventId = parsed.data.eventId;
    let resolvedOrderId = parsed.data.orderId;

    if (scenario === "duplicate") {
      if (resolvedEventId) {
        if (!resolvedOrderId) {
          const matchingEvent = await prisma.webhookEvent.findUnique({
            where: { eventId: resolvedEventId },
            select: { orderId: true },
          });
          resolvedOrderId = matchingEvent?.orderId ?? undefined;
        }
      } else {
        const latestEvent = await prisma.webhookEvent.findFirst({
          where: {
            status: {
              in: ["PROCESSED", "FAILED_PAYMENT", "REJECTED_DUPLICATE"],
            },
          },
          orderBy: { receivedAt: "desc" },
          select: { eventId: true, orderId: true },
        });

        if (!latestEvent) {
          return NextResponse.json(
            {
              error:
                "No prior webhook event found to replay. Trigger a payment webhook first or supply eventId.",
            },
            { status: 400 },
          );
        }

        resolvedEventId = latestEvent.eventId;
        resolvedOrderId = resolvedOrderId ?? latestEvent.orderId ?? undefined;
      }

      if (!resolvedOrderId) {
        resolvedOrderId = "ord_simulated_duplicate";
      }
    } else {
      resolvedEventId = `evt_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;

      if (!resolvedOrderId) {
        const pendingPayment = await prisma.payment.findFirst({
          where: {
            status: "PENDING",
            ...(typeof providerId === "number" ? { providerId } : {}),
          },
          orderBy: { createdAt: "desc" },
          select: { orderId: true },
        });

        if (pendingPayment) {
          resolvedOrderId = pendingPayment.orderId;
        } else if (scenario === "invalid_signature") {
          const anyPayment = await prisma.payment.findFirst({
            where: typeof providerId === "number" ? { providerId } : undefined,
            orderBy: { createdAt: "desc" },
            select: { orderId: true },
          });
          resolvedOrderId = anyPayment?.orderId ?? "ord_sim_invalid_sig";
        } else {
          return NextResponse.json(
            {
              error:
                "No pending payment orderId found. Create a pending subscription first or enter an Order ID.",
            },
            { status: 400 },
          );
        }
      }
    }

    const eventType =
      scenario === "failed" ? "payment.failed" : "payment.succeeded";

    const webhookPayload: Record<string, unknown> = {
      eventId: resolvedEventId,
      eventType,
      orderId: resolvedOrderId,
      timestamp: new Date().toISOString(),
    };

    if (typeof providerId === "number") {
      webhookPayload.providerId = providerId;
    }

    if (scenario === "failed") {
      webhookPayload.reason = "Simulated payment failure via test-tools";
    }

    const rawBody = JSON.stringify(webhookPayload);
    const signature =
      scenario === "invalid_signature"
        ? "0".repeat(64)
        : signWebhookPayload(rawBody);

    const started = performance.now();
    const processed = await processPaymentWebhook(rawBody, signature);
    const durationMs = Math.round(performance.now() - started);

    return NextResponse.json(
      {
        scenario,
        statusCode: processed.httpStatus,
        durationMs,
        eventId: processed.body.eventId ?? resolvedEventId,
        orderId: processed.body.orderId ?? resolvedOrderId,
        signatureValid: scenario !== "invalid_signature",
        webhookEvent: processed.body.webhookEvent,
        response: processed.body,
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("Webhook simulation failed:", error);
    return NextResponse.json(
      { error: "Failed to simulate payment webhook" },
      { status: 500 },
    );
  }
}
