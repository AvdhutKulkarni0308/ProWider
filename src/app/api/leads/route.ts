import { connection, NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import {
  createAndDistributeLead,
  DuplicateEnquiryError,
  ServiceNotFoundError,
} from "@/lib/distribution";
import { createLeadSchema, formatZodErrors } from "@/lib/validation";
import type {
  AssignmentDTO,
  LeadDTO,
  LeadStatus,
  NotificationStatus,
} from "@/lib/types";

interface LeadAssignmentRecord {
  id: string;
  leadId: string;
  providerId: number;
  isMandatory: boolean;
  assignedAt: Date;
  provider: { name: string };
  notification: {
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
  } | null;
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
  service: { name: string };
  assignments: LeadAssignmentRecord[];
}

const DEFAULT_LEADS_LIMIT = 25;
const MAX_LEADS_LIMIT = 100;

/**
 * POST /api/leads
 * Validates customer enquiry input, normalizes mobileNumber via createLeadSchema,
 * and atomically creates + distributes the lead (or stores PENDING_ALLOCATION).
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

  const parsed = createLeadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Validation failed",
        issues: formatZodErrors(parsed.error),
      },
      { status: 400 },
    );
  }

  try {
    const result = await createAndDistributeLead(parsed.data);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof DuplicateEnquiryError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 409 },
      );
    }
    if (err instanceof ServiceNotFoundError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 404 },
      );
    }
    console.error("[POST /api/leads] Unexpected error:", err);
    return NextResponse.json(
      { error: "Failed to create and distribute lead" },
      { status: 500 },
    );
  }
}

/**
 * GET /api/leads
 * Returns recent leads and optional filtered pending/distributed list.
 */
export async function GET(request: NextRequest) {
  await connection();

  try {
    const { searchParams } = request.nextUrl;
    const rawStatus = (searchParams.get("status") ?? "").trim();
    const rawServiceId = (searchParams.get("serviceId") ?? "").trim();
    const rawLimit = Number.parseInt(searchParams.get("limit") ?? "", 10);
    const limit =
      Number.isFinite(rawLimit) && rawLimit >= 1
        ? Math.min(MAX_LEADS_LIMIT, rawLimit)
        : DEFAULT_LEADS_LIMIT;

    const where: Record<string, unknown> = {};
    if (rawStatus.length > 0) {
      if (rawStatus !== "DISTRIBUTED" && rawStatus !== "PENDING_ALLOCATION") {
        return NextResponse.json(
          { error: "status must be DISTRIBUTED or PENDING_ALLOCATION" },
          { status: 400 },
        );
      }
      where.status = rawStatus as LeadStatus;
    }

    if (rawServiceId.length > 0) {
      const parsedServiceId = Number.parseInt(rawServiceId, 10);
      if (
        !Number.isInteger(parsedServiceId) ||
        parsedServiceId < 1 ||
        parsedServiceId > 3
      ) {
        return NextResponse.json(
          { error: "serviceId must be 1, 2, or 3" },
          { status: 400 },
        );
      }
      where.serviceId = parsedServiceId;
    }

    const [leads, pendingCount] = await Promise.all([
      prisma.lead.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: limit,
        include: {
          service: { select: { name: true } },
          assignments: {
            orderBy: [{ isMandatory: "desc" }, { providerId: "asc" }],
            include: {
              provider: { select: { name: true } },
              notification: true,
            },
          },
        },
      }),
      prisma.lead.count({ where: { status: "PENDING_ALLOCATION" } }),
    ]);

    const leadDtos: LeadDTO[] = leads.map((lead: LeadRecord) => {
      const assignments: AssignmentDTO[] = lead.assignments.map(
        (a: LeadAssignmentRecord) => ({
        id: a.id,
        leadId: a.leadId,
        providerId: a.providerId,
        providerName: a.provider.name,
        isMandatory: a.isMandatory,
        assignedAt: a.assignedAt.toISOString(),
        notification: a.notification
          ? {
              id: a.notification.id,
              leadAssignmentId: a.notification.leadAssignmentId,
              providerId: a.notification.providerId,
              providerName: a.provider.name,
              recipientEmail: a.notification.recipientEmail,
              status: a.notification.status,
              attempts: a.notification.attempts,
              lastError: a.notification.lastError,
              lastAttemptAt: a.notification.lastAttemptAt
                ? a.notification.lastAttemptAt.toISOString()
                : null,
              sentAt: a.notification.sentAt
                ? a.notification.sentAt.toISOString()
                : null,
              createdAt: a.notification.createdAt.toISOString(),
              updatedAt: a.notification.updatedAt.toISOString(),
            }
          : null,
      }));

      return {
        id: lead.id,
        customerName: lead.customerName,
        mobileNumber: lead.mobileNumber,
        city: lead.city,
        serviceId: lead.serviceId,
        serviceName: lead.service.name,
        description: lead.description,
        status: lead.status,
        pendingReason: lead.pendingReason,
        createdAt: lead.createdAt.toISOString(),
        updatedAt: lead.updatedAt.toISOString(),
        assignments,
      };
    });

    return NextResponse.json({
      leads: leadDtos,
      count: leadDtos.length,
      pendingCount,
    });
  } catch (err) {
    console.error("[GET /api/leads] Unexpected error:", err);
    return NextResponse.json(
      { error: "Failed to fetch leads" },
      { status: 500 },
    );
  }
}
