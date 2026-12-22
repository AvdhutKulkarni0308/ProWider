import { NextRequest, NextResponse } from "next/server";
import { retryFailedNotifications } from "@/lib/notifications";
import { isTestToolsAuthenticated } from "@/lib/test-auth";

export async function POST(request: NextRequest) {
  const authenticated = await isTestToolsAuthenticated(request);
  if (!authenticated) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const started = performance.now();
  try {
    const summary = await retryFailedNotifications();
    const durationMs = Math.round(performance.now() - started);

    return NextResponse.json(
      {
        attempted: summary.attempted,
        sent: summary.sent,
        failed: summary.failed,
        durationMs,
        results: summary.results,
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("Failed to retry failed notifications:", error);
    return NextResponse.json(
      { error: "Failed to retry failed notifications" },
      { status: 500 },
    );
  }
}
