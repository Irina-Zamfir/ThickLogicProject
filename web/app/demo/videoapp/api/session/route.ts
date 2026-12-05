// VideoApp's own backend: ask the gateway for a fresh verdict on every page load / refresh.
// We never cache it, so when ThickLogic flags or removes someone, VideoApp reacts right away.
import { NextResponse, type NextRequest } from "next/server";

export async function GET(req: NextRequest) {
  const token = req.cookies.get("va_token")?.value;
  if (!token) return NextResponse.json({ signedIn: false });

  const me = await fetch(new URL("/api/v1/me", req.url), {
    headers: { authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  if (me.status === 401) {
    const res = NextResponse.json({ signedIn: false, reason: "Your ThickLogic sign-in ended. Please sign in again." });
    res.cookies.delete({ name: "va_token", path: "/demo/videoapp" });
    return res;
  }
  if (!me.ok) return NextResponse.json({ signedIn: true, error: "ThickLogic is unreachable right now." }, { status: 502 });
  return NextResponse.json({ signedIn: true, profile: await me.json() });
}
