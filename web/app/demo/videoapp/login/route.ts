// VideoApp (a pretend outside app). Step 1: send the user to the gateway's consent screen.
// `state` is a random value we check on the way back, so nobody can inject their own code.
import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";

export async function GET(req: Request) {
  const origin = new URL(req.url).origin;
  const state = randomBytes(16).toString("base64url");
  const connect = new URL("/connect", origin);
  connect.searchParams.set("app_id", "videoapp");
  connect.searchParams.set("redirect_uri", `${origin}/demo/videoapp/callback`);
  connect.searchParams.set("scope", "human name");
  connect.searchParams.set("state", state);

  const res = NextResponse.redirect(connect);
  res.cookies.set("va_state", state, { httpOnly: true, sameSite: "lax", path: "/demo/videoapp", maxAge: 600 });
  return res;
}
