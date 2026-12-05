// POST /api/connect/approve  { appId, redirectUri, state, publicId, scopes }
// The user allowed the app: issue a one-minute code and send them back to the app.
// DEMO LOGIN: until Irina's login exists, the consent page says who you are by public ID.
// Disabled in production.
import { getApp, issueCode, parseScopes, redirectAllowed } from "@/lib/gateway";
import { getUserByPublicId } from "@/lib/db-shim";
import { errorResponse } from "@/lib/admin";

export async function POST(req: Request) {
  if (process.env.NODE_ENV === "production") {
    return Response.json({ error: "Demo login is disabled in production." }, { status: 403 });
  }
  try {
    const { appId, redirectUri, state, publicId, scopes } = await req.json();
    const app = getApp(appId);
    if (!app || !redirectAllowed(app, redirectUri)) return Response.json({ error: "Unknown app or return address." }, { status: 400 });
    const user = typeof publicId === "string" ? await getUserByPublicId(publicId.trim().toUpperCase()) : null;
    if (!user) return Response.json({ error: "No account with that ID." }, { status: 404 });

    const url = new URL(redirectUri);
    url.searchParams.set("code", issueCode(user.id, app, redirectUri, parseScopes(scopes)));
    if (typeof state === "string") url.searchParams.set("state", state);
    return Response.json({ redirect: url.toString() });
  } catch (e) {
    return errorResponse(e);
  }
}
