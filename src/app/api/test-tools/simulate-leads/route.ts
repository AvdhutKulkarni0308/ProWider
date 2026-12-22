import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  createAndDistributeLead,
  DuplicateEnquiryError,
  ServiceNotFoundError,
} from "@/lib/distribution";
import { isTestToolsAuthenticated } from "@/lib/test-auth";
import { formatZodErrors, serviceIdSchema } from "@/lib/validation";

const simulateLeadsSchema = z.object({
  mode: z.enum(["single", "concurrent", "duplicate"]).default("single"),
  count: z.number().int().min(1).max(50).optional(),
  serviceId: serviceIdSchema.default(1),
});

interface LeadSimulationItemResult {
  index: number;
  mobileNumber: string;
  httpStatus: number;
  outcome: "distributed" | "pending_allocation" | "duplicate" | "error";
  leadId: string | null;
  status: string | null;
  assignedProviderIds: number[];
  pendingReason: string | null;
  error: string | null;
  durationMs: number;
}

const SAMPLE_CITIES = [
  "Pune",
  "Mumbai",
  "Bengaluru",
  "Hyderabad",
  "Delhi",
  "Chennai",
];

function generateUniqueMobile(index: number): string {
  const timePart = String(Date.now()).slice(-7);
  const randPart = String(crypto.randomInt(0, 100)).padStart(2, "0");
  const indexPart = String(index % 100).padStart(2, "0");
  return `9${timePart}${randPart}${indexPart}`;
}

async function executeSingleLeadSimulation(
  index: number,
  mobileNumber: string,
  serviceId: 1 | 2 | 3,
  mode: "single" | "concurrent" | "duplicate",
): Promise<LeadSimulationItemResult> {
  const started = performance.now();
  const city = SAMPLE_CITIES[index % SAMPLE_CITIES.length];

  try {
    const result = await createAndDistributeLead({
      customerName: `Test Customer ${mode.toUpperCase()} #${index + 1}`,
      mobileNumber,
      city,
      serviceId,
      description: `Automated ${mode} test lead #${index + 1} for Service ${serviceId}`,
    });

    const durationMs = Math.round(performance.now() - started);
    const isDistributed = result.lead.status === "DISTRIBUTED";

    return {
      index,
      mobileNumber: result.lead.mobileNumber,
      httpStatus: 201,
      outcome: isDistributed ? "distributed" : "pending_allocation",
      leadId: result.lead.id,
      status: result.lead.status,
      assignedProviderIds: result.assignedProviders.map((p) => p.providerId),
      pendingReason: result.pendingReason,
      error: null,
      durationMs,
    };
  } catch (error) {
    const durationMs = Math.round(performance.now() - started);

    if (error instanceof DuplicateEnquiryError) {
      return {
        index,
        mobileNumber,
        httpStatus: 409,
        outcome: "duplicate",
        leadId: null,
        status: null,
        assignedProviderIds: [],
        pendingReason: null,
        error: error.message,
        durationMs,
      };
    }

    if (error instanceof ServiceNotFoundError) {
      return {
        index,
        mobileNumber,
        httpStatus: 404,
        outcome: "error",
        leadId: null,
        status: null,
        assignedProviderIds: [],
        pendingReason: null,
        error: error.message,
        durationMs,
      };
    }

    return {
      index,
      mobileNumber,
      httpStatus: 500,
      outcome: "error",
      leadId: null,
      status: null,
      assignedProviderIds: [],
      pendingReason: null,
      error: error instanceof Error ? error.message : "Unknown distribution error",
      durationMs,
    };
  }
}

export async function POST(request: NextRequest) {
  const authenticated = await isTestToolsAuthenticated(request);
  if (!authenticated) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown = {};
  try {
    const text = await request.text();
    body = text.trim() ? JSON.parse(text) : {};
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body" },
      { status: 400 },
    );
  }

  const parsed = simulateLeadsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Validation failed",
        issues: formatZodErrors(parsed.error),
      },
      { status: 400 },
    );
  }

  const { mode, serviceId } = parsed.data;
  const effectiveCount =
    mode === "single"
      ? (parsed.data.count ?? 1)
      : mode === "duplicate"
        ? Math.max(2, parsed.data.count ?? 2)
        : (parsed.data.count ?? 10);

  const started = performance.now();

  try {
    let results: LeadSimulationItemResult[];

    if (mode === "duplicate") {
      const sharedMobile = generateUniqueMobile(0);
      results = await Promise.all(
        Array.from({ length: effectiveCount }, (_, index) =>
          executeSingleLeadSimulation(index, sharedMobile, serviceId, mode),
        ),
      );
    } else if (mode === "concurrent") {
      const mobiles = Array.from({ length: effectiveCount }, (_, index) =>
        generateUniqueMobile(index),
      );
      results = await Promise.all(
        mobiles.map((mobile, index) =>
          executeSingleLeadSimulation(index, mobile, serviceId, mode),
        ),
      );
    } else {
      results = [];
      for (let index = 0; index < effectiveCount; index += 1) {
        const mobile = generateUniqueMobile(index);
        results.push(
          await executeSingleLeadSimulation(index, mobile, serviceId, mode),
        );
      }
    }

    const durationMs = Math.round(performance.now() - started);

    const statusBreakdown: Record<string, number> = {};
    let distributedCount = 0;
    let pendingCount = 0;
    let duplicateCount = 0;
    let errorCount = 0;

    for (const item of results) {
      const statusKey = String(item.httpStatus);
      statusBreakdown[statusKey] = (statusBreakdown[statusKey] ?? 0) + 1;

      if (item.outcome === "distributed") distributedCount += 1;
      else if (item.outcome === "pending_allocation") pendingCount += 1;
      else if (item.outcome === "duplicate") duplicateCount += 1;
      else errorCount += 1;
    }

    return NextResponse.json(
      {
        mode,
        serviceId,
        totalAttempted: results.length,
        distributedCount,
        pendingCount,
        duplicateCount,
        errorCount,
        statusBreakdown,
        durationMs,
        results,
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("Lead simulation failed:", error);
    return NextResponse.json(
      { error: "Failed to run lead simulation" },
      { status: 500 },
    );
  }
}
