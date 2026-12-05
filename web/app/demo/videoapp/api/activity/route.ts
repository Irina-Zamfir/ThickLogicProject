// VideoApp's backend tells ThickLogic what the user did, so it counts toward their trust.
// The browser can only name one of VideoApp's own events; the secret never leaves this server.
import { NextResponse, type NextRequest } from "next/server";

const ALLOWED = new Set(["active_day", "positive_contribution", "abuse_report_upheld", "spam_detected"]);

export async function POST(req: NextRequest) {
  const token = req.cookies.get("va_token")?.value;
  if (!token) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const { event } = await req.json().catch(() => ({}));
  if (!ALLOWED.has(event)) return NextResponse.json({ error: "Unknown event" }, { status: 400 });

  const res = await fetch(new URL("/api/v1/activity", req.url), {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "x-app-secret": process.env.VIDEOAPP_CLIENT_SECRET ?? "",
      "content-type": "application/json",
    },
    body: JSON.stringify({ event }),
    cache: "no-store",
  });
  return NextResponse.json(await res.json(), { status: res.status });
}
