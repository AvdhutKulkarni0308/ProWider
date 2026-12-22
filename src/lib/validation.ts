import { z } from "zod";

/**
 * Strips all non-digit characters from a phone/mobile string.
 */
export function normalizeMobileNumber(value: string): string {
  return value.replace(/\D/g, "");
}

export const mobileNumberSchema = z
  .string({ message: "Mobile number is required" })
  .trim()
  .transform((val) => normalizeMobileNumber(val))
  .refine((digits) => digits.length >= 10 && digits.length <= 15, {
    message: "Mobile number must contain between 10 and 15 digits",
  });

export const serviceIdSchema = z
  .number({ message: "serviceId must be a number (1, 2, or 3)" })
  .int("serviceId must be an integer")
  .refine((val): val is 1 | 2 | 3 => val === 1 || val === 2 || val === 3, {
    message: "serviceId must be 1, 2, or 3",
  });

export const createLeadSchema = z.object({
  customerName: z
    .string({ message: "Customer name is required" })
    .trim()
    .min(2, "Customer name must be at least 2 characters")
    .max(120, "Customer name must be at most 120 characters"),
  mobileNumber: mobileNumberSchema,
  city: z
    .string({ message: "City is required" })
    .trim()
    .min(2, "City must be at least 2 characters")
    .max(100, "City must be at most 100 characters"),
  serviceId: serviceIdSchema,
  description: z
    .string({ message: "Description is required" })
    .trim()
    .min(3, "Description must be at least 3 characters")
    .max(2000, "Description must be at most 2000 characters"),
});

export const subscribeSchema = z.object({
  providerId: z
    .number({ message: "providerId must be a number between 1 and 8" })
    .int("providerId must be an integer")
    .min(1, "providerId must be between 1 and 8")
    .max(8, "providerId must be between 1 and 8"),
});

export const webhookEventTypeSchema = z.enum([
  "payment.succeeded",
  "payment.failed",
]);

export const paymentWebhookSchema = z
  .object({
    eventId: z
      .string({ message: "eventId is required" })
      .trim()
      .min(1, "eventId cannot be empty")
      .max(128, "eventId is too long"),
    eventType: webhookEventTypeSchema,
    orderId: z
      .string({ message: "orderId is required" })
      .trim()
      .min(1, "orderId cannot be empty")
      .max(128, "orderId is too long"),
    providerId: z
      .number()
      .int("providerId must be an integer")
      .min(1, "providerId must be between 1 and 8")
      .max(8, "providerId must be between 1 and 8")
      .optional(),
    amount: z.number().int().positive("amount must be positive").optional(),
    currency: z.string().trim().min(3).max(10).optional(),
    reason: z.string().trim().max(500).optional(),
    timestamp: z.string().trim().optional(),
  })
  .passthrough();

export type CreateLeadInput = z.infer<typeof createLeadSchema>;
export type SubscribeInput = z.infer<typeof subscribeSchema>;
export type PaymentWebhookInput = z.infer<typeof paymentWebhookSchema>;

export interface ValidationIssue {
  field: string;
  message: string;
}

export function formatZodErrors(error: z.ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({
    field: issue.path.length > 0 ? issue.path.join(".") : "body",
    message: issue.message,
  }));
}
