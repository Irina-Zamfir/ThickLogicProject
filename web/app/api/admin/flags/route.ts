// GET /api/admin/flags[?all=1]: active flags with member and bridge names and the deadline.
// Also resolves any flag whose deadline has passed (lazy check, no scheduler).
import { errorResponse, requireAdmin } from "@/lib/admin";
import { resolveExpiredFlags } from "@/lib/defense";
import { getUsers } from "@/lib/db-shim";
import { displayName } from "@/lib/notifications";
import { supabaseAdmin } from "@/lib/supabase";
import type { Flag } from "@/lib/types";

export async function GET(req: Request) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  try {
    const resolved = await resolveExpiredFlags();
    const all = new URL(req.url).searchParams.get("all") === "1";
    let q = supabaseAdmin().from("flags").select("*").order("created_at", { ascending: false });
    if (!all) q = q.in("status", ["open", "reverifying"]);
    const { data, error } = await q;
    if (error) throw error;

    const flags = data as Flag[];
    const users = await getUsers([...new Set(flags.flatMap((f) => [...f.member_ids, ...f.bridge_ids]))]);
    const byId = new Map(users.map((u) => [u.id, u]));
    const person = (id: string) => {
      const u = byId.get(id);
      return { id, name: displayName(u?.name), public_id: u?.public_id, status: u?.status };
    };
    return Response.json({
      resolved_now: resolved,
      flags: flags.map((f) => ({ ...f, members: f.member_ids.map(person), bridges: f.bridge_ids.map(person) })),
    });
  } catch (e) {
    return errorResponse(e);
  }
}
