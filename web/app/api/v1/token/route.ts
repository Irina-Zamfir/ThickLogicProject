// POST /api/v1/token  { code, app_id, app_secret, redirect_uri? }  (app servers only)
// Swaps a one-minute code for an access token.
import { checkAppSecret, exchangeCode, getApp, TOKEN_TTL_SECONDS } from "@/lib/gateway";

export async function POST(req: Request) {
  const ct = req.headers.get("content-type") ?? "";
  const body: Record<string, string> = ct.includes("application/json")
    ? await req.json().catch(() => ({}))
    : Object.fromEntries((await req.formData().catch(() => new FormData())).entries()) as Record<string, string>;

  const app = getApp(body.app_id ?? null);
  if (!app || !body.app_secret || !checkAppSecret(app.id, body.app_secret)) {
    return Response.json({ error: "invalid_client" }, { status: 401 });
  }
  const out = body.code ? exchangeCode(body.code, app.id, body.redirect_uri) : null;
  if (!out) return Response.json({ error: "invalid_grant", detail: "Code is wrong, expired or for another app." }, { status: 400 });

  return Response.json(
    { access_token: out.token, token_type: "Bearer", expires_in: TOKEN_TTL_SECONDS, sub: out.sub },
    { headers: { "cache-control": "no-store" } },
  );
}
