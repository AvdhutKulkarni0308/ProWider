import { NextRequest, NextResponse, connection } from "next/server";
import prisma from "@/lib/prisma";
import { isTestToolsAuthenticated } from "@/lib/test-auth";
import type {
  NotificationStatus,
  PaymentStatus,
  SubscriptionStatus,
  WebhookProcessStatus,
} from "@/lib/types";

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

interface PendingLeadRecord {
  id: string;
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceId: number;
  description: string;
  status: string;
  pendingReason: string | null;
  createdAt: Date;
  updatedAt: Date;
  service: { name: string } | null;
}

interface FailedNotificationRecord {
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
  provider: { name: string } | null;
  leadAssignment: {
    lead: {
      customerName: string;
      serviceId: number;
    } | null;
  } | null;
}

interface PaymentRecord {
  id: string;
  orderId: string;
  providerId: number;
  amount: number;
  currency: string;
  status: PaymentStatus;
  createdAt: Date;
  updatedAt: Date;
  provider: { name: string } | null;
}

interface WebhookEventRecord {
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

export async function GET(request: NextRequest) {
  await connection();

  const authenticated = await isTestToolsAuthenticated(request);
  if (!authenticated) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const [
      rawProviders,
      rawPendingLeads,
      rawFailedNotifications,
      rawPayments,
      rawWebhookEvents,
    ] = await Promise.all([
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
      }) as Promise<ProviderRecord[]>,
      prisma.lead.findMany({
        where: { status: "PENDING_ALLOCATION" },
        orderBy: { createdAt: "asc" },
        include: {
          service: { select: { name: true } },
        },
      }) as Promise<PendingLeadRecord[]>,
      prisma.notificationLog.findMany({
        where: { status: "FAILED" },
        orderBy: [{ lastAttemptAt: "desc" }, { createdAt: "desc" }],
        include: {
          provider: { select: { name: true } },
          leadAssignment: {
            include: {
              lead: {
                select: {
                  customerName: true,
                  serviceId: true,
                },
              },
            },
          },
        },
      }) as Promise<FailedNotificationRecord[]>,
      prisma.payment.findMany({
        orderBy: { createdAt: "desc" },
        take: 25,
        include: {
          provider: { select: { name: true } },
        },
      }) as Promise<PaymentRecord[]>,
      prisma.webhookEvent.findMany({
        orderBy: { receivedAt: "desc" },
        take: 25,
      }) as Promise<WebhookEventRecord[]>,
    ]);

    const providers = rawProviders.map((provider) => ({
      id: provider.id,
      name: provider.name,
      email: provider.email,
      monthlyQuota: provider.monthlyQuota,
      remainingQuota: provider.remainingQuota,
      totalLeadsReceived: provider._count?.assignments ?? 0,
      servicesOffered: (provider.services ?? []).map((s) => s.serviceId),
      isActive: provider.isActive,
      subscriptionStatus: provider.subscriptionStatus,
      simulateEmailFail: provider.simulateEmailFail,
    }));

    const pendingLeads = rawPendingLeads.map((lead) => ({
      id: lead.id,
      customerName: lead.customerName,
      mobileNumber: lead.mobileNumber,
      city: lead.city,
      serviceId: lead.serviceId,
      serviceName: lead.service?.name ?? `Service ${lead.serviceId}`,
      service: lead.service,
      description: lead.description,
      status: lead.status,
      pendingReason: lead.pendingReason,
      createdAt: lead.createdAt.toISOString(),
      updatedAt: lead.updatedAt.toISOString(),
    }));

    const failedNotifications = rawFailedNotifications.map((notif) => ({
      id: notif.id,
      leadAssignmentId: notif.leadAssignmentId,
      providerId: notif.providerId,
      providerName: notif.provider?.name ?? `Provider ${notif.providerId}`,
      provider: notif.provider,
      recipientEmail: notif.recipientEmail,
      status: notif.status,
      attempts: notif.attempts,
      lastError: notif.lastError,
      lastAttemptAt: notif.lastAttemptAt
        ? notif.lastAttemptAt.toISOString()
        : null,
      sentAt: notif.sentAt ? notif.sentAt.toISOString() : null,
      createdAt: notif.createdAt.toISOString(),
      updatedAt: notif.updatedAt.toISOString(),
      leadAssignment: notif.leadAssignment,
    }));

    const payments = rawPayments.map((payment) => ({
      id: payment.id,
      orderId: payment.orderId,
      providerId: payment.providerId,
      providerName: payment.provider?.name ?? `Provider ${payment.providerId}`,
      provider: payment.provider,
      amount: payment.amount,
      currency: payment.currency,
      status: payment.status,
      createdAt: payment.createdAt.toISOString(),
      updatedAt: payment.updatedAt.toISOString(),
    }));

    const webhookEvents = rawWebhookEvents.map((evt) => ({
      id: evt.id,
      eventId: evt.eventId,
      orderId: evt.orderId,
      paymentId: evt.paymentId,
      eventType: evt.eventType,
      status: evt.status,
      reason: evt.reason,
      payload: evt.payload,
      receivedAt: evt.receivedAt.toISOString(),
    }));

    return NextResponse.json(
      {
        providers,
        pendingLeads,
        failedNotifications,
        payments,
        webhookEvents,
        generatedAt: new Date().toISOString(),
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("Failed to fetch test-tools state:", error);
    return NextResponse.json(
      { error: "Failed to load operational state" },
      { status: 500 },
    );
  }
}
