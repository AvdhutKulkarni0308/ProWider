import { NextRequest, NextResponse, connection } from "next/server";
import {
  createTestSessionToken,
  getTestSessionCookieOptions,
  isTestToolsAuthenticated,
  verifyTestToolsPasscode,
} from "@/lib/test-auth";

export async function GET(request: NextRequest) {
  await connection();
  const authenticated = await isTestToolsAuthenticated(request);
  return NextResponse.json({ authenticated }, { status: 200 });
}

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { authenticated: false, error: "Invalid JSON request body" },
      { status: 400 },
    );
  }

  const passcode =
    body && typeof body === "object" && "passcode" in body
      ? (body as { passcode?: unknown }).passcode
      : undefined;

  if (typeof passcode !== "string" || passcode.trim().length === 0) {
    return NextResponse.json(
      { authenticated: false, error: "Passcode is required" },
      { status: 400 },
    );
  }

  if (!process.env.TEST_TOOLS_PASSCODE || !process.env.TEST_TOOLS_PASSCODE.trim()) {
    return NextResponse.json(
      {
        authenticated: false,
        error: "TEST_TOOLS_PASSCODE is not configured on the server",
      },
      { status: 500 },
    );
  }

  if (!verifyTestToolsPasscode(passcode)) {
    return NextResponse.json(
      { authenticated: false, error: "Invalid passcode" },
      { status: 401 },
    );
  }

  const token = createTestSessionToken();
  const cookieOptions = getTestSessionCookieOptions();
  const response = NextResponse.json({ authenticated: true }, { status: 200 });
  response.cookies.set({
    ...cookieOptions,
    value: token,
  });

  return response;
}

export async function DELETE() {
  const cookieOptions = getTestSessionCookieOptions(0);
  const response = NextResponse.json({ authenticated: false }, { status: 200 });
  response.cookies.set({
    ...cookieOptions,
    value: "",
    maxAge: 0,
  });

  return response;
}
