// Admin routes are protected by the `x-admin-token` header, matching ADMIN_TOKEN in web/.env.local.
import "server-only";
import { timingSafeEqual } from "node:crypto";
import { HttpError } from "./http";

/** Returns a 401 Response when the token is wrong, or null when the caller is the admin. */
export function requireAdmin(req: Request): Response | null {
  const expected = process.env.ADMIN_TOKEN;
  const given = req.headers.get("x-admin-token") ?? "";
  if (!expected) return Response.json({ error: "ADMIN_TOKEN is not set in web/.env.local" }, { status: 500 });
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return Response.json({ error: "Wrong or missing x-admin-token" }, { status: 401 });
  }
  return null;
}

export function errorResponse(e: unknown): Response {
  if (e instanceof HttpError) return Response.json({ error: e.message }, { status: e.status });
  const message = e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e);
  return Response.json({ error: message }, { status: 500 });
}
