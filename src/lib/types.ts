export type ServiceId = 1 | 2 | 3;

export type LeadStatus = "DISTRIBUTED" | "PENDING_ALLOCATION";

export type SubscriptionStatus = "ACTIVE" | "PENDING" | "INACTIVE";

export type NotificationStatus = "PENDING" | "SENT" | "FAILED";

export type PaymentStatus = "PENDING" | "SUCCEEDED" | "FAILED";

export type WebhookProcessStatus =
  | "PROCESSED"
  | "FAILED_PAYMENT"
  | "REJECTED_INVALID_SIG"
  | "REJECTED_DUPLICATE";

export interface ServiceDTO {
  id: number;
  name: string;
  description: string | null;
  mandatoryProviderIds: number[];
  poolProviderIds: number[];
  requiredProviders: number;
}

export interface NotificationLogDTO {
  id: string;
  leadAssignmentId: string;
  providerId: number;
  providerName?: string;
  recipientEmail: string;
  status: NotificationStatus;
  attempts: number;
  lastError: string | null;
  lastAttemptAt: string | null;
  sentAt: string | null;
  createdAt: string;
  updatedAt?: string;
}

export interface AssignmentDTO {
  id: string;
  leadId: string;
  providerId: number;
  providerName?: string;
  isMandatory: boolean;
  assignedAt: string;
  notification?: NotificationLogDTO | null;
}

export interface LeadDTO {
  id: string;
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceId: number;
  serviceName?: string;
  description: string;
  status: LeadStatus;
  pendingReason: string | null;
  createdAt: string;
  updatedAt: string;
  assignments?: AssignmentDTO[];
}

export interface ProviderLeadItemDTO {
  assignmentId: string;
  leadId: string;
  customerName: string;
  mobileNumber: string;
  city: string;
  serviceId: number;
  serviceName: string;
  description: string;
  isMandatory: boolean;
  assignedAt: string;
  createdAt: string;
  notificationStatus: NotificationStatus;
  notificationAttempts?: number;
  notificationError?: string | null;
}

export interface PaginationDTO {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

export interface ProviderDashboardDTO {
  id: number;
  name: string;
  email: string;
  servicesOffered: number[];
  monthlyQuota: number;
  remainingQuota: number;
  totalLeadsReceived: number;
  isActive: boolean;
  subscriptionStatus: SubscriptionStatus;
  simulateEmailFail: boolean;
  leads: ProviderLeadItemDTO[];
  pagination: PaginationDTO;
}

export interface DashboardSummaryDTO {
  totalLeads: number;
  distributedLeads: number;
  pendingAllocationLeads: number;
  failedNotifications: number;
}

export interface DashboardResponseDTO {
  summary: DashboardSummaryDTO;
  providers: ProviderDashboardDTO[];
  services: ServiceDTO[];
  generatedAt: string;
}

export interface PaymentDTO {
  id: string;
  orderId: string;
  providerId: number;
  providerName?: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookEventDTO {
  id: string;
  eventId: string;
  orderId: string | null;
  paymentId: string | null;
  eventType: string;
  status: WebhookProcessStatus;
  reason: string | null;
  payload: Record<string, unknown>;
  receivedAt: string;
}

export interface LeadSubmissionResponseDTO {
  lead: LeadDTO;
  assignedProviders: Array<{
    providerId: number;
    providerName: string;
    isMandatory: boolean;
    notificationStatus: NotificationStatus;
  }>;
  pendingReason: string | null;
}

export interface SubscribeResponseDTO {
  payment: PaymentDTO;
  message: string;
}
