// POST /api/v1/activity   (app servers only)
//   Authorization: Bearer <the user's access token for this app>
//   x-app-secret:  <the app's secret>
//   { "event": "active_day" | "positive_contribution" | "abuse_report_upheld" | "spam_detected" }
// The app says WHAT happened; the gateway decides what it's worth, with daily caps (lib/activity.ts).
import { checkAppSecret, readAccessToken } from "@/lib/gateway";
import { ACTIVITY_EVENTS, isAppReportableEvent, reportActivity } from "@/lib/activity";
import { errorResponse } from "@/lib/admin";

export async function POST(req: Request) {
  const token = readAccessToken(req.headers.get("authorization"));
  if (!token) return Response.json({ error: "invalid_token" }, { status: 401 });
  if (!checkAppSecret(token.app, req.headers.get("x-app-secret") ?? "")) {
    return Response.json({ error: "invalid_client" }, { status: 401 });
  }
  const { event } = await req.json().catch(() => ({}));
  if (!isAppReportableEvent(event)) {
    const allowed = Object.entries(ACTIVITY_EVENTS).filter(([, v]) => v.byApps).map(([k]) => k);
    return Response.json({ error: "unknown_event", allowed }, { status: 400 });
  }
  try {
    const delta = await reportActivity(token.uid, token.app, event);
    return Response.json({ accepted: delta !== 0, delta, note: delta === 0 ? "Daily limit for this event reached." : undefined });
  } catch (e) {
    return errorResponse(e);
  }
}
