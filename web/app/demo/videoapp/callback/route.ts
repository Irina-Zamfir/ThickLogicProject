// VideoApp step 2: the gateway sent the user back with a code. Swap it for an access token,
// server to server with our app secret, and keep the token in an httpOnly cookie.
import { NextResponse, type NextRequest } from "next/server";

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const home = new URL("/demo/videoapp", url.origin);
  const fail = (reason: string) => {
    home.searchParams.set("error", reason);
    const res = NextResponse.redirect(home);
    res.cookies.delete({ name: "va_state", path: "/demo/videoapp" });
    return res;
  };

  if (url.searchParams.get("error")) return fail("You said no on ThickLogic, so you're not signed in.");
  const state = url.searchParams.get("state");
  if (!state || state !== req.cookies.get("va_state")?.value) return fail("Sign-in expired. Please try again.");
  const code = url.searchParams.get("code");
  if (!code) return fail("No code from ThickLogic.");

  const tokenRes = await fetch(new URL("/api/v1/token", url.origin), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      app_id: "videoapp",
      app_secret: process.env.VIDEOAPP_CLIENT_SECRET,
      redirect_uri: `${url.origin}/demo/videoapp/callback`,
    }),
    cache: "no-store",
  });
  if (!tokenRes.ok) return fail("ThickLogic didn't accept the sign-in. Please try again.");
  const { access_token, expires_in } = await tokenRes.json();

  const res = NextResponse.redirect(home);
  res.cookies.delete({ name: "va_state", path: "/demo/videoapp" });
  res.cookies.set("va_token", access_token, { httpOnly: true, sameSite: "lax", path: "/demo/videoapp", maxAge: expires_in });
  return res;
}
