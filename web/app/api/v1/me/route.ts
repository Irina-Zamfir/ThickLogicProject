// GET /api/v1/me  (Authorization: Bearer <access_token>)
// The verdict for this user, read fresh: human?, status, risk 0-100, risk band. Never the evidence.
import { profileFor, readAccessToken } from "@/lib/gateway";
import { errorResponse } from "@/lib/admin";

export async function GET(req: Request) {
  const token = readAccessToken(req.headers.get("authorization"));
  if (!token) return Response.json({ error: "invalid_token" }, { status: 401 });
  try {
    const profile = await profileFor(token.uid, token.app, token.scope);
    if (!profile) return Response.json({ error: "invalid_token" }, { status: 401 });
    return Response.json(profile, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return errorResponse(e);
  }
}
