import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { publishDashboardEvent } from "@/lib/event-bus";
import { formatZodErrors, subscribeSchema } from "@/lib/validation";
import type { PaymentDTO, SubscribeResponseDTO } from "@/lib/types";

const DEFAULT_SUBSCRIPTION_AMOUNT = 999;
const DEFAULT_SUBSCRIPTION_CURRENCY = "INR";

/**
 * POST /api/subscribe
 * Creates a PENDING subscription payment order for a provider.
 * Never activates the provider or resets remainingQuota here — activation
 * happens strictly via verified payment webhook (/api/webhook/payment-success).
 */
export async function POST(request: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body" },
      { status: 400 },
    );
  }

  const parsed = subscribeSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Validation failed",
        issues: formatZodErrors(parsed.error),
      },
      { status: 400 },
    );
  }

  const { providerId } = parsed.data;

  try {
    const provider = await prisma.provider.findUnique({
      where: { id: providerId },
      select: {
        id: true,
        name: true,
        subscriptionStatus: true,
      },
    });

    if (!provider) {
      return NextResponse.json(
        { error: `Provider ${providerId} not found` },
        { status: 404 },
      );
    }

    const orderId = `ord_${providerId}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;

    const [payment] = await prisma.$transaction([
      prisma.payment.create({
        data: {
          orderId,
          providerId,
          amount: DEFAULT_SUBSCRIPTION_AMOUNT,
          currency: DEFAULT_SUBSCRIPTION_CURRENCY,
          status: "PENDING",
        },
      }),
      // Mark subscriptionStatus as PENDING without ever altering isActive or remainingQuota
      prisma.provider.update({
        where: { id: providerId },
        data: {
          subscriptionStatus: "PENDING",
        },
      }),
    ]);

    publishDashboardEvent("provider_updated", {
      providerId,
      message: `Pending subscription order ${orderId} created for ${provider.name}`,
      meta: { orderId, status: "PENDING" },
    });

    const paymentDto: PaymentDTO = {
      id: payment.id,
      orderId: payment.orderId,
      providerId: payment.providerId,
      providerName: provider.name,
      amount: payment.amount,
      currency: payment.currency,
      status: payment.status,
      createdAt: payment.createdAt.toISOString(),
      updatedAt: payment.updatedAt.toISOString(),
    };

    const response: SubscribeResponseDTO = {
      payment: paymentDto,
      message:
        "Pending subscription created. Provider remains inactive/unchanged until payment webhook confirmation.",
    };

    return NextResponse.json(response, { status: 201 });
  } catch (err) {
    console.error("[POST /api/subscribe] Unexpected error:", err);
    return NextResponse.json(
      { error: "Failed to create pending subscription" },
      { status: 500 },
    );
  }
}
