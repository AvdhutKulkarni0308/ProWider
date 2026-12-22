import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { publishDashboardEvent } from "@/lib/event-bus";
import prisma from "@/lib/prisma";
import { isTestToolsAuthenticated } from "@/lib/test-auth";
import { formatZodErrors } from "@/lib/validation";

const providerToggleSchema = z
  .object({
    providerId: z
      .number({ message: "providerId must be a number between 1 and 8" })
      .int("providerId must be an integer")
      .min(1, "providerId must be between 1 and 8")
      .max(8, "providerId must be between 1 and 8"),
    isActive: z.boolean().optional(),
    simulateEmailFail: z.boolean().optional(),
  })
  .refine(
    (data) =>
      typeof data.isActive === "boolean" ||
      typeof data.simulateEmailFail === "boolean",
    {
      message:
        "At least one of isActive or simulateEmailFail must be provided",
    },
  );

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

  const parsed = providerToggleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Validation failed",
        issues: formatZodErrors(parsed.error),
      },
      { status: 400 },
    );
  }

  const { providerId, isActive, simulateEmailFail } = parsed.data;

  try {
    const existing = await prisma.provider.findUnique({
      where: { id: providerId },
      select: { id: true },
    });

    if (!existing) {
      return NextResponse.json(
        { error: `Provider ${providerId} not found` },
        { status: 404 },
      );
    }

    const updateData: {
      isActive?: boolean;
      simulateEmailFail?: boolean;
    } = {};

    if (typeof isActive === "boolean") {
      updateData.isActive = isActive;
    }
    if (typeof simulateEmailFail === "boolean") {
      updateData.simulateEmailFail = simulateEmailFail;
    }

    const updated = await prisma.provider.update({
      where: { id: providerId },
      data: updateData,
      include: {
        services: {
          select: { serviceId: true },
          orderBy: { serviceId: "asc" },
        },
        _count: {
          select: { assignments: true },
        },
      },
    });

    const provider = {
      id: updated.id,
      name: updated.name,
      email: updated.email,
      monthlyQuota: updated.monthlyQuota,
      remainingQuota: updated.remainingQuota,
      totalLeadsReceived: updated._count?.assignments ?? 0,
      servicesOffered: ((updated.services ?? []) as Array<{ serviceId: number }>).map(
        (s) => s.serviceId,
      ),
      isActive: updated.isActive,
      subscriptionStatus: updated.subscriptionStatus,
      simulateEmailFail: updated.simulateEmailFail,
    };

    publishDashboardEvent("provider_updated", {
      providerId: provider.id,
      message: `${provider.name} updated (isActive=${provider.isActive}, simulateEmailFail=${provider.simulateEmailFail})`,
      meta: {
        isActive: provider.isActive,
        simulateEmailFail: provider.simulateEmailFail,
      },
    });

    return NextResponse.json({ provider }, { status: 200 });
  } catch (error) {
    console.error("Failed to toggle provider:", error);
    return NextResponse.json(
      { error: "Failed to update provider settings" },
      { status: 500 },
    );
  }
}
