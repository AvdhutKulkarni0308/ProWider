import { NextRequest, NextResponse } from "next/server";
import { retryPendingAllocations } from "@/lib/distribution";
import { isTestToolsAuthenticated } from "@/lib/test-auth";

export async function POST(request: NextRequest) {
  const authenticated = await isTestToolsAuthenticated(request);
  if (!authenticated) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const started = performance.now();
  try {
    const summary = await retryPendingAllocations();
    const durationMs = Math.round(performance.now() - started);

    return NextResponse.json(
      {
        attempted: summary.checked,
        checked: summary.checked,
        distributed: summary.distributed,
        stillPending: summary.stillPending,
        skipped: summary.skipped,
        durationMs,
        results: summary.results,
      },
      { status: 200 },
    );
  } catch (error) {
    console.error("Failed to retry pending allocations:", error);
    return NextResponse.json(
      { error: "Failed to retry pending allocations" },
      { status: 500 },
    );
  }
}
