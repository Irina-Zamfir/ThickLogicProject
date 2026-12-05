// VideoApp: forget our token.
import { NextResponse } from "next/server";

export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.delete({ name: "va_token", path: "/demo/videoapp" });
  return res;
}
