import { connection, NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { normalizeMobileNumber } from "@/lib/validation";
import type {
  DashboardResponseDTO,
  NotificationStatus,
  ProviderDashboardDTO,
  ProviderLeadItemDTO,
  ServiceDTO,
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

interface ProviderRecord {
  id: number;
  name: string;
  email: string;
  monthlyQuota: number;
  remainingQuota: number;
  isActive: boolean;
  subscriptionStatus: SubscriptionStatus;
  simulateEmailFail: boolean;
  services: Array<{ serviceId: number }>;
  _count: { assignments: number };
}

interface AssignmentRecord {
  id: string;
  leadId: string;
  isMandatory: boolean;
  assignedAt: Date;
  lead: {
    customerName: string;
    mobileNumber: string;
    city: string;
    serviceId: number;
    description: string;
    createdAt: Date;
  };
  notification: {
    status: NotificationStatus;
    attempts: number;
    lastError: string | null;
  } | null;
}

const DEFAULT_PAGE_SIZE = 5;
const MAX_PAGE_SIZE = 50;

function parsePositiveInt(value: string | null, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return fallback;
  return parsed;
}

function parsePerProviderPages(searchParams: URLSearchParams): Map<number, number> {
  const pageMap = new Map<number, number>();
  const rawJson = searchParams.get("providerPages");
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      if (parsed && typeof parsed === "object") {
        for (const [key, val] of Object.entries(parsed)) {
          const pid = Number.parseInt(key, 10);
          const pnum = typeof val === "number" ? val : Number.parseInt(String(val), 10);
          if (Number.isInteger(pid) && pid >= 1 && pid <= 8 && Number.isInteger(pnum) && pnum >= 1) {
            pageMap.set(pid, pnum);
          }
        }
      }
    } catch {
      // Ignore malformed providerPages JSON
    }
  }

  for (let pid = 1; pid <= 8; pid += 1) {
    const paramVal = searchParams.get(`page_${pid}`);
    if (paramVal) {
      const pnum = parsePositiveInt(paramVal, 1);
      pageMap.set(pid, pnum);
    }
  }

  return pageMap;
}

/**
 * GET /api/dashboard
 * Returns system summary metrics, all 3 services, and all 8 providers ordered by id asc
 * with lifetime totalLeadsReceived, quota metrics, servicesOffered, and filtered/paginated leads.
 */
export async function GET(request: NextRequest) {
  await connection();

  try {
    const { searchParams } = request.nextUrl;
    const rawSearch = (searchParams.get("search") ?? "").trim();
    const rawServiceId = (searchParams.get("serviceId") ?? "").trim();
    const defaultPage = parsePositiveInt(searchParams.get("page"), 1);
    const pageSize = Math.min(
      MAX_PAGE_SIZE,
      parsePositiveInt(searchParams.get("pageSize"), DEFAULT_PAGE_SIZE),
    );

    const rawProviderId = (searchParams.get("providerId") ?? "").trim();
    const targetProviderId = rawProviderId
      ? Number.parseInt(rawProviderId, 10)
      : null;

    let filterServiceId: number | null = null;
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
      filterServiceId = parsedServiceId;
    }

    const perProviderPages = parsePerProviderPages(searchParams);

    // 1) Fetch summary counts, services, and all 8 providers in parallel
    const [
      totalLeads,
      distributedLeads,
      pendingAllocationLeads,
      failedNotifications,
      services,
      providers,
    ] = await Promise.all([
      prisma.lead.count(),
      prisma.lead.count({ where: { status: "DISTRIBUTED" } }),
      prisma.lead.count({ where: { status: "PENDING_ALLOCATION" } }),
      prisma.notificationLog.count({ where: { status: "FAILED" } }),
      prisma.service.findMany({ orderBy: { id: "asc" } }),
      prisma.provider.findMany({
        orderBy: { id: "asc" },
        include: {
          services: {
            select: { serviceId: true },
            orderBy: { serviceId: "asc" },
          },
          _count: {
            select: { assignments: true },
          },
        },
      }),
    ]);

    const serviceNameMap = new Map<number, string>(
      services.map((s: ServiceRecord) => [s.id, s.name]),
    );

    // 2) Pre-resolve matching lead IDs once when search or serviceId filters are active
    let matchingLeadIds: string[] | null = null;
    if (rawSearch.length > 0 || filterServiceId !== null) {
      const leadWhere: Record<string, unknown> = {};
      if (filterServiceId !== null) {
        leadWhere.serviceId = filterServiceId;
      }
      if (rawSearch.length > 0) {
        const orConditions: Array<Record<string, unknown>> = [
          { customerName: { contains: rawSearch, mode: "insensitive" } },
          { mobileNumber: { contains: rawSearch, mode: "insensitive" } },
          { city: { contains: rawSearch, mode: "insensitive" } },
          { description: { contains: rawSearch, mode: "insensitive" } },
        ];
        const digits = normalizeMobileNumber(rawSearch);
        if (digits.length >= 3 && digits !== rawSearch) {
          orConditions.push({ mobileNumber: { contains: digits } });
        }
        leadWhere.OR = orConditions;
      }

      const matchingLeads = await prisma.lead.findMany({
        where: leadWhere,
        select: { id: true },
      });
      matchingLeadIds = matchingLeads.map((l: { id: string }) => l.id);
    }

    // 3) Build per-provider paginated lead tables
    const providerDtos: ProviderDashboardDTO[] = await Promise.all(
      providers.map(async (provider: ProviderRecord) => {
        const requestedPage =
          perProviderPages.get(provider.id) ??
          (targetProviderId !== null
            ? targetProviderId === provider.id
              ? defaultPage
              : 1
            : defaultPage);

        let totalItems = 0;
        let totalPages = 1;
        let effectivePage = 1;
        let leads: ProviderLeadItemDTO[] = [];

        if (matchingLeadIds === null || matchingLeadIds.length > 0) {
          const assignmentWhere: Record<string, unknown> = {
            providerId: provider.id,
            ...(matchingLeadIds !== null
              ? { leadId: { in: matchingLeadIds } }
              : {}),
          };

          totalItems = await prisma.leadAssignment.count({
            where: assignmentWhere,
          });
          totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
          effectivePage = Math.min(Math.max(1, requestedPage), totalPages);

          if (totalItems > 0) {
            const assignments = await prisma.leadAssignment.findMany({
              where: assignmentWhere,
              orderBy: [{ assignedAt: "desc" }, { id: "desc" }],
              skip: (effectivePage - 1) * pageSize,
              take: pageSize,
              include: {
                lead: true,
                notification: true,
              },
            });

            leads = assignments.map((assignment: AssignmentRecord) => ({
              assignmentId: assignment.id,
              leadId: assignment.leadId,
              customerName: assignment.lead.customerName,
              mobileNumber: assignment.lead.mobileNumber,
              city: assignment.lead.city,
              serviceId: assignment.lead.serviceId,
              serviceName:
                serviceNameMap.get(assignment.lead.serviceId) ??
                `Service ${assignment.lead.serviceId}`,
              description: assignment.lead.description,
              isMandatory: assignment.isMandatory,
              assignedAt: assignment.assignedAt.toISOString(),
              createdAt: assignment.lead.createdAt.toISOString(),
              notificationStatus: assignment.notification?.status ?? "PENDING",
              notificationAttempts: assignment.notification?.attempts ?? 0,
              notificationError: assignment.notification?.lastError ?? null,
            }));
          }
        }

        return {
          id: provider.id,
          name: provider.name,
          email: provider.email,
          servicesOffered: provider.services.map(
            (ps: { serviceId: number }) => ps.serviceId,
          ),
          monthlyQuota: provider.monthlyQuota,
          remainingQuota: provider.remainingQuota,
          totalLeadsReceived: provider._count.assignments,
          isActive: provider.isActive,
          subscriptionStatus: provider.subscriptionStatus,
          simulateEmailFail: provider.simulateEmailFail,
          leads,
          pagination: {
            page: effectivePage,
            pageSize,
            totalItems,
            totalPages,
          },
        };
      }),
    );

    const serviceDtos: ServiceDTO[] = services.map((s: ServiceRecord) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      mandatoryProviderIds: s.mandatoryProviderIds,
      poolProviderIds: s.poolProviderIds,
      requiredProviders: s.requiredProviders,
    }));

    const payload: DashboardResponseDTO = {
      summary: {
        totalLeads,
        distributedLeads,
        pendingAllocationLeads,
        failedNotifications,
      },
      providers: providerDtos,
      services: serviceDtos,
      generatedAt: new Date().toISOString(),
    };

    return NextResponse.json(payload);
  } catch (err) {
    console.error("[GET /api/dashboard] Unexpected error:", err);
    return NextResponse.json(
      { error: "Failed to load dashboard data" },
      { status: 500 },
    );
  }
}
