import crypto from "node:crypto";

export const TEST_SESSION_COOKIE_NAME = "prowider_test_session";
export const TEST_SESSION_TTL_SECONDS = 60 * 60 * 24;

export interface CookieValueLike {
  value: string;
}

export interface CookieStoreLike {
  get(name: string): CookieValueLike | undefined;
}

export interface RequestWithCookiesLike {
  cookies?: CookieStoreLike;
  headers?: {
    get(name: string): string | null;
  };
}

interface TestSessionPayload {
  sub: "test-tools";
  iat: number;
  exp: number;
}

function getConfiguredPasscode(): string | null {
  const passcode = process.env.TEST_TOOLS_PASSCODE;
  if (!passcode || passcode.trim().length === 0) {
    return null;
  }
  return passcode;
}

/**
 * Derives an HMAC signing key from WEBHOOK_SECRET and TEST_TOOLS_PASSCODE so
 * rotating either secret immediately invalidates active session cookies.
 */
function getSessionSigningKey(): Buffer {
  const passcode = getConfiguredPasscode();
  const webhookSecret = process.env.WEBHOOK_SECRET?.trim() ?? "";

  if (!passcode) {
    throw new Error("TEST_TOOLS_PASSCODE environment variable is not configured");
  }

  return crypto
    .createHash("sha256")
    .update(`${webhookSecret}:${passcode}`)
    .digest();
}

function signEncodedPayload(encodedPayload: string, key: Buffer): string {
  return crypto
    .createHmac("sha256", key)
    .update(encodedPayload)
    .digest("base64url");
}

/**
 * Constant-time verification of a candidate passcode against TEST_TOOLS_PASSCODE.
 */
export function verifyTestToolsPasscode(candidate: string): boolean {
  const expected = getConfiguredPasscode();
  if (!expected || typeof candidate !== "string" || candidate.length === 0) {
    return false;
  }

  const expectedDigest = crypto.createHash("sha256").update(expected).digest();
  const candidateDigest = crypto.createHash("sha256").update(candidate).digest();

  return crypto.timingSafeEqual(expectedDigest, candidateDigest);
}

/**
 * Creates a signed session token for the prowider_test_session HTTP-only cookie.
 */
export function createTestSessionToken(
  ttlSeconds: number = TEST_SESSION_TTL_SECONDS,
): string {
  const key = getSessionSigningKey();
  const now = Date.now();
  const payload: TestSessionPayload = {
    sub: "test-tools",
    iat: now,
    exp: now + ttlSeconds * 1000,
  };

  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const signature = signEncodedPayload(encodedPayload, key);

  return `${encodedPayload}.${signature}`;
}

/**
 * Verifies a signed prowider_test_session cookie token in constant time.
 */
export function verifyTestSessionToken(
  token: string | null | undefined,
): boolean {
  if (!token || typeof token !== "string") {
    return false;
  }

  const dotIndex = token.indexOf(".");
  if (dotIndex <= 0 || dotIndex === token.length - 1) {
    return false;
  }

  // Reject tokens containing extra dots to keep format canonical.
  if (token.indexOf(".", dotIndex + 1) !== -1) {
    return false;
  }

  const encodedPayload = token.slice(0, dotIndex);
  const providedSig = token.slice(dotIndex + 1);

  let key: Buffer;
  try {
    key = getSessionSigningKey();
  } catch {
    return false;
  }

  const expectedSig = signEncodedPayload(encodedPayload, key);
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  const providedBuf = Buffer.from(providedSig, "utf8");

  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }

  if (!crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return false;
  }

  try {
    const decoded = Buffer.from(encodedPayload, "base64url").toString("utf8");
    const payload = JSON.parse(decoded) as Partial<TestSessionPayload>;
    if (payload.sub !== "test-tools") {
      return false;
    }
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
      return false;
    }
    return Date.now() < payload.exp;
  } catch {
    return false;
  }
}

export function extractSessionTokenFromCookieHeader(
  cookieHeader: string | null | undefined,
): string | null {
  if (!cookieHeader) {
    return null;
  }

  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eqIndex = pair.indexOf("=");
    if (eqIndex === -1) continue;
    const name = pair.slice(0, eqIndex).trim();
    if (name === TEST_SESSION_COOKIE_NAME) {
      const rawValue = pair.slice(eqIndex + 1).trim();
      try {
        return decodeURIComponent(rawValue);
      } catch {
        return rawValue;
      }
    }
  }

  return null;
}

function isCookieStore(
  value: RequestWithCookiesLike | CookieStoreLike,
): value is CookieStoreLike {
  return typeof (value as CookieStoreLike).get === "function";
}

/**
 * Verifies whether the caller has a valid signed prowider_test_session cookie.
 * Accepts a NextRequest/Request, a Next.js cookie store, or falls back to
 * Next.js `cookies()` when called with no arguments.
 */
export async function isTestToolsAuthenticated(
  reqOrCookies?: RequestWithCookiesLike | CookieStoreLike | null,
): Promise<boolean> {
  let token: string | undefined | null;

  if (reqOrCookies) {
    if (isCookieStore(reqOrCookies)) {
      token = reqOrCookies.get(TEST_SESSION_COOKIE_NAME)?.value;
    } else if (reqOrCookies.cookies && isCookieStore(reqOrCookies.cookies)) {
      token = reqOrCookies.cookies.get(TEST_SESSION_COOKIE_NAME)?.value;
    } else if (reqOrCookies.headers) {
      token = extractSessionTokenFromCookieHeader(
        reqOrCookies.headers.get("cookie"),
      );
    }
  } else {
    const { cookies } = await import("next/headers");
    const cookieStore = await cookies();
    token = cookieStore.get(TEST_SESSION_COOKIE_NAME)?.value;
  }

  return verifyTestSessionToken(token);
}

export function getTestSessionCookieOptions(
  maxAgeSeconds: number = TEST_SESSION_TTL_SECONDS,
) {
  return {
    name: TEST_SESSION_COOKIE_NAME,
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: maxAgeSeconds,
  };
}
