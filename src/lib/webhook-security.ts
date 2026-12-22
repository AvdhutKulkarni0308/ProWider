import crypto from "node:crypto";

export const WEBHOOK_SIGNATURE_HEADER = "x-prowider-signature";

function getWebhookSecret(): string {
  const secret = process.env.WEBHOOK_SECRET;
  if (!secret || secret.trim().length === 0) {
    throw new Error("WEBHOOK_SECRET environment variable is not configured");
  }
  return secret;
}

/**
 * Signs a raw webhook request body using HMAC-SHA256 and process.env.WEBHOOK_SECRET.
 * Strictly server-only.
 */
export function signWebhookPayload(rawBody: string | Buffer): string {
  const secret = getWebhookSecret();
  return crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex");
}

function normalizeSignatureHex(signatureHeader: string): string | null {
  const trimmed = signatureHeader.trim();
  const withoutPrefix = trimmed.toLowerCase().startsWith("sha256=")
    ? trimmed.slice(7).trim()
    : trimmed;

  if (!/^[0-9a-fA-F]{64}$/.test(withoutPrefix)) {
    return null;
  }

  return withoutPrefix.toLowerCase();
}

/**
 * Verifies an incoming webhook signature against the raw request body using
 * HMAC-SHA256 and constant-time comparison (crypto.timingSafeEqual).
 * Strictly server-only.
 */
export function verifyWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader: string | null | undefined,
): boolean {
  if (!signatureHeader || typeof signatureHeader !== "string") {
    return false;
  }

  const normalizedHex = normalizeSignatureHex(signatureHeader);
  if (!normalizedHex) {
    return false;
  }

  const expectedHex = signWebhookPayload(rawBody);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const providedBuf = Buffer.from(normalizedHex, "hex");

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}
