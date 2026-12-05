import { requireUser } from "@/lib/auth";
import { listIncomingRequests } from "@/lib/challenges";
import { json, withErrors } from "@/lib/http";

// GET /api/join-requests/incoming  -> { requests: [...] } pending requests for me (as the member)
export const GET = withErrors(async (req) => {
  const me = await requireUser(req);
  const rows = await listIncomingRequests(me.id);
  return json({
    requests: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      relation: r.relation_type,
      newcomer: { publicId: r.newcomer.public_id, name: r.newcomer.name },
      createdAt: r.created_at,
      expiresAt: r.expires_at,
    })),
  });
});
