import { NextRequest, NextResponse } from "next/server";
import { processPaymentWebhook } from "@/lib/webhook-processor";
import { WEBHOOK_SIGNATURE_HEADER } from "@/lib/webhook-security";

/**
 * POST /api/webhook/payment-success
 * Reads raw request body text for HMAC-SHA256 verification and delegates to processPaymentWebhook.
 */
export async function POST(request: NextRequest) {
  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return NextResponse.json(
      { ok: false, status: "INVALID_PAYLOAD", message: "Unable to read request body" },
      { status: 400 },
    );
  }

  const signatureHeader =
    request.headers.get(WEBHOOK_SIGNATURE_HEADER) ??
    request.headers.get("x-webhook-signature");

  const result = await processPaymentWebhook(rawBody, signatureHeader);
  return NextResponse.json(result.body, { status: result.httpStatus });
}
