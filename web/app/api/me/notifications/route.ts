// GET /api/me/notifications: newest first, max 50, each with its rendered text.
import { currentUser } from "@/lib/db-shim";
import { renderNotification } from "@/lib/notifications";
import { supabaseAdmin } from "@/lib/supabase";
import { errorResponse } from "@/lib/admin";
import type { Notification } from "@/lib/types";

export async function GET(req: Request) {
  try {
    const me = await currentUser(req);
    if (!me) return Response.json({ error: "Not logged in" }, { status: 401 });
    const { data, error } = await supabaseAdmin().from("notifications").select("*")
      .eq("user_id", me.id).order("created_at", { ascending: false }).limit(50);
    if (error) throw error;
    const notifications = (data as Notification[]).map((n) => ({ ...n, ...renderNotification(n) }));
    return Response.json({ notifications, unread: notifications.filter((n) => !n.read).length });
  } catch (e) {
    return errorResponse(e);
  }
}
