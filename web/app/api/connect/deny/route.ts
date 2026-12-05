// POST /api/connect/deny  { appId, redirectUri, state }: send the user back with access_denied.
import { getApp, redirectAllowed } from "@/lib/gateway";

export async function POST(req: Request) {
  const { appId, redirectUri, state } = await req.json().catch(() => ({}));
  const app = getApp(appId);
  if (!app || !redirectAllowed(app, redirectUri)) return Response.json({ error: "Unknown app or return address." }, { status: 400 });
  const url = new URL(redirectUri);
  url.searchParams.set("error", "access_denied");
  if (typeof state === "string") url.searchParams.set("state", state);
  return Response.json({ redirect: url.toString() });
}
