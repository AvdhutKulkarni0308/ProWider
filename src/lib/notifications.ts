import net from "node:net";
import tls from "node:tls";
import prisma from "@/lib/prisma";
import { publishDashboardEvent } from "@/lib/event-bus";
import type { NotificationStatus } from "@/lib/types";

export interface NotificationDispatchItem {
  notificationId: string;
  leadAssignmentId: string;
  leadId: string;
  providerId: number;
  providerName: string;
  recipientEmail: string;
  status: Extract<NotificationStatus, "SENT" | "FAILED">;
  attempts: number;
  lastError: string | null;
  lastAttemptAt: string;
  sentAt: string | null;
}

export interface NotificationBatchResult {
  attempted: number;
  sent: number;
  failed: number;
  results: NotificationDispatchItem[];
}

export interface DispatchNotificationsOptions {
  /**
   * Whether to publish a `notification_updated` SSE event after processing.
   * Defaults to true; callers such as createAndDistributeLead may set false
   * when they immediately emit `lead_distributed`.
   */
  emitEvent?: boolean;
}

interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  providerId: number;
  providerName: string;
  simulateEmailFail: boolean;
}

interface NotificationLogWithRelations {
  id: string;
  leadAssignmentId: string;
  providerId: number;
  recipientEmail: string;
  attempts: number;
  provider: {
    id: number;
    name: string;
    email: string;
    simulateEmailFail: boolean;
  };
  leadAssignment: {
    id: string;
    leadId: string;
    isMandatory: boolean;
    lead: {
      id: string;
      customerName: string;
      mobileNumber: string;
      city: string;
      serviceId: number;
      description: string;
      service: {
        id: number;
        name: string;
      } | null;
    };
  };
}

function readSmtpReply(socket: net.Socket | tls.TLSSocket, timeoutMs = 8000): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("SMTP response timeout"));
    }, timeoutMs);

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/).filter((line) => line.length > 0);
      const lastLine = lines[lines.length - 1];
      if (lastLine && /^\d{3} /.test(lastLine)) {
        cleanup();
        resolve(buffer);
      }
    };

    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };

    const onClose = () => {
      cleanup();
      reject(new Error("SMTP connection closed unexpectedly"));
    };

    const cleanup = () => {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };

    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
  });
}

async function sendSmtpCommand(
  socket: net.Socket | tls.TLSSocket,
  command: string,
  expectedPrefix: string,
): Promise<string> {
  socket.write(`${command}\r\n`);
  const reply = await readSmtpReply(socket);
  if (!reply.trimStart().startsWith(expectedPrefix)) {
    throw new Error(`SMTP command failed (${command.split(" ")[0]}): ${reply.trim()}`);
  }
  return reply;
}

/**
 * Minimal zero-dependency SMTP sender used only when SMTP_HOST is configured.
 * Supports plain TCP (port 25/587/1025) and implicit TLS (port 465).
 */
async function sendViaSmtp(message: EmailMessage): Promise<void> {
  const host = process.env.SMTP_HOST?.trim();
  if (!host) {
    throw new Error("SMTP_HOST is not configured");
  }

  const port = Number(process.env.SMTP_PORT || "587");
  const from = process.env.SMTP_FROM?.trim() || "notifications@prowider.local";
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();

  const socket: net.Socket | tls.TLSSocket =
    port === 465
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });

  try {
    await new Promise<void>((resolve, reject) => {
      const onConnect = () => {
        socket.off("error", onError);
        resolve();
      };
      const onError = (err: Error) => {
        socket.off("connect", onConnect);
        reject(err);
      };
      socket.once("connect", onConnect);
      socket.once("error", onError);
    });

    const greeting = await readSmtpReply(socket);
    if (!greeting.trimStart().startsWith("220")) {
      throw new Error(`SMTP greeting rejected: ${greeting.trim()}`);
    }

    await sendSmtpCommand(socket, "EHLO prowider.local", "250");

    if (user && pass) {
      await sendSmtpCommand(socket, "AUTH LOGIN", "334");
      await sendSmtpCommand(socket, Buffer.from(user).toString("base64"), "334");
      await sendSmtpCommand(socket, Buffer.from(pass).toString("base64"), "235");
    }

    await sendSmtpCommand(socket, `MAIL FROM:<${from}>`, "250");
    await sendSmtpCommand(socket, `RCPT TO:<${message.to}>`, "250");
    await sendSmtpCommand(socket, "DATA", "354");

    const sanitizedBody = message.text.replace(/^\./gm, "..");
    const payload = [
      `From: ${from}`,
      `To: ${message.to}`,
      `Subject: ${message.subject}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "",
      sanitizedBody,
      ".",
    ].join("\r\n");

    await sendSmtpCommand(socket, payload, "250");
    socket.write("QUIT\r\n");
  } finally {
    socket.end();
    socket.destroy();
  }
}

/**
 * Delivers a lead notification email via SMTP when SMTP_HOST is configured,
 * or via deterministic in-process simulated transport otherwise.
 * Fault injection (`provider.simulateEmailFail === true`) always fails first.
 */
async function deliverEmail(message: EmailMessage): Promise<void> {
  if (message.simulateEmailFail) {
    throw new Error(
      `Simulated email delivery failure for ${message.providerName} (${message.to})`,
    );
  }

  if (process.env.SMTP_HOST?.trim()) {
    await sendViaSmtp(message);
    return;
  }

  // Simulated transport succeeds cleanly when SMTP_HOST is not configured.
}

function buildLeadEmailMessage(log: NotificationLogWithRelations): EmailMessage {
  const { lead } = log.leadAssignment;
  const serviceName = lead.service?.name ?? `Service ${lead.serviceId}`;
  const roleLabel = log.leadAssignment.isMandatory ? "Mandatory" : "Rotation Pool";

  return {
    to: log.recipientEmail,
    subject: `[Prowider] New ${serviceName} Lead (${roleLabel}): ${lead.customerName}`,
    text: [
      `Hello ${log.provider.name},`,
      "",
      `You have received a new ${serviceName} lead (${roleLabel} allocation):`,
      `- Customer: ${lead.customerName}`,
      `- Mobile: ${lead.mobileNumber}`,
      `- City: ${lead.city}`,
      `- Description: ${lead.description}`,
      "",
      `Lead ID: ${lead.id}`,
    ].join("\n"),
    providerId: log.provider.id,
    providerName: log.provider.name,
    simulateEmailFail: log.provider.simulateEmailFail,
  };
}

async function processNotificationBatch(
  logs: NotificationLogWithRelations[],
): Promise<NotificationBatchResult> {
  const results: NotificationDispatchItem[] = [];
  let sent = 0;
  let failed = 0;

  for (const log of logs) {
    const attemptAt = new Date();
    const message = buildLeadEmailMessage(log);

    try {
      await deliverEmail(message);

      const updated = await prisma.notificationLog.update({
        where: { id: log.id },
        data: {
          status: "SENT",
          sentAt: attemptAt,
          lastAttemptAt: attemptAt,
          lastError: null,
          attempts: { increment: 1 },
        },
      });

      sent += 1;
      results.push({
        notificationId: updated.id,
        leadAssignmentId: updated.leadAssignmentId,
        leadId: log.leadAssignment.leadId,
        providerId: updated.providerId,
        providerName: log.provider.name,
        recipientEmail: updated.recipientEmail,
        status: "SENT",
        attempts: updated.attempts,
        lastError: updated.lastError,
        lastAttemptAt: (updated.lastAttemptAt ?? attemptAt).toISOString(),
        sentAt: updated.sentAt ? updated.sentAt.toISOString() : attemptAt.toISOString(),
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown email delivery error";

      const updated = await prisma.notificationLog.update({
        where: { id: log.id },
        data: {
          status: "FAILED",
          lastError: errorMessage,
          lastAttemptAt: attemptAt,
          attempts: { increment: 1 },
        },
      });

      failed += 1;
      results.push({
        notificationId: updated.id,
        leadAssignmentId: updated.leadAssignmentId,
        leadId: log.leadAssignment.leadId,
        providerId: updated.providerId,
        providerName: log.provider.name,
        recipientEmail: updated.recipientEmail,
        status: "FAILED",
        attempts: updated.attempts,
        lastError: updated.lastError,
        lastAttemptAt: (updated.lastAttemptAt ?? attemptAt).toISOString(),
        sentAt: updated.sentAt ? updated.sentAt.toISOString() : null,
      });
    }
  }

  return {
    attempted: logs.length,
    sent,
    failed,
    results,
  };
}

const notificationInclude = {
  provider: {
    select: {
      id: true,
      name: true,
      email: true,
      simulateEmailFail: true,
    },
  },
  leadAssignment: {
    select: {
      id: true,
      leadId: true,
      isMandatory: true,
      lead: {
        select: {
          id: true,
          customerName: true,
          mobileNumber: true,
          city: true,
          serviceId: true,
          description: true,
          service: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      },
    },
  },
} as const;

/**
 * Dispatches all PENDING email notifications for a distributed lead outside
 * the database transaction so external transport failures never roll back
 * lead allocation or quota updates.
 */
export async function dispatchNotificationsForLead(
  leadId: string,
  options: DispatchNotificationsOptions = {},
): Promise<NotificationBatchResult> {
  const { emitEvent = true } = options;

  const pendingLogs = await prisma.notificationLog.findMany({
    where: {
      status: "PENDING",
      leadAssignment: {
        leadId,
      },
    },
    include: notificationInclude,
    orderBy: {
      createdAt: "asc",
    },
  });

  const batch = await processNotificationBatch(pendingLogs);

  if (emitEvent && batch.attempted > 0) {
    publishDashboardEvent("notification_updated", {
      leadId,
      providerIds: batch.results.map((item) => item.providerId),
      message: `Dispatched ${batch.sent}/${batch.attempted} notifications for lead ${leadId}`,
      meta: {
        attempted: batch.attempted,
        sent: batch.sent,
        failed: batch.failed,
      },
    });
  }

  return batch;
}

/**
 * Retries all FAILED email notifications without creating any LeadAssignment rows.
 * Publishes a `notification_updated` SSE event when done.
 */
export async function retryFailedNotifications(): Promise<NotificationBatchResult> {
  const failedLogs = await prisma.notificationLog.findMany({
    where: {
      status: "FAILED",
    },
    include: notificationInclude,
    orderBy: {
      createdAt: "asc",
    },
  });

  const batch = await processNotificationBatch(failedLogs);

  publishDashboardEvent("notification_updated", {
    providerIds: Array.from(new Set(batch.results.map((item) => item.providerId))),
    message:
      batch.attempted === 0
        ? "No failed notifications to retry"
        : `Retried ${batch.attempted} failed notifications (${batch.sent} sent, ${batch.failed} failed)`,
    meta: {
      attempted: batch.attempted,
      sent: batch.sent,
      failed: batch.failed,
    },
  });

  return batch;
}
