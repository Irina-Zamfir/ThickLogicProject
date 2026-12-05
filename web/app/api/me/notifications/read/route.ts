// POST /api/me/notifications/read  { ids?: string[] }  (no ids = mark all as read)
import { getCurrentUser } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/supabase";
import { errorResponse } from "@/lib/admin";

export async function POST(req: Request) {
  try {
    const me = await getCurrentUser(req);
    if (!me) return Response.json({ error: "Not logged in" }, { status: 401 });
    const body = await req.json().catch(() => ({}));
    const ids = Array.isArray(body?.ids) ? body.ids.filter((x: unknown) => typeof x === "string") : null;

    let q = supabaseAdmin().from("notifications").update({ read: true }).eq("user_id", me.id).eq("read", false);
    if (ids) q = q.in("id", ids);
    const { data, error } = await q.select("id");
    if (error) throw error;
    return Response.json({ marked: data?.length ?? 0 });
  } catch (e) {
    return errorResponse(e);
  }
}
