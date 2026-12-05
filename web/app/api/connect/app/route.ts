// GET /api/connect/app?app_id&redirect_uri: which app is asking (for the consent screen).
// An unregistered redirect_uri is an error, and the consent page then refuses to redirect anywhere.
import { getApp, redirectAllowed } from "@/lib/gateway";

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const app = getApp(q.get("app_id"));
  if (!app) return Response.json({ error: "Unknown app." }, { status: 400 });
  if (!redirectAllowed(app, q.get("redirect_uri"))) {
    return Response.json({ error: `This return address isn't registered for ${app.name}.` }, { status: 400 });
  }
  return Response.json({ id: app.id, name: app.name, description: app.description });
}
