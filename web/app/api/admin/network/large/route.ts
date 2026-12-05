// POST /api/admin/network/large: rebuild the large test network (new snapshot, scores, layout).
// Read it with GET /api/admin/network?db=large. Nothing is written to the database.
import { errorResponse, requireAdmin } from "@/lib/admin";
import { getLargeNetwork } from "@/lib/large-network";

export async function POST(req: Request) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  try {
    const net = await getLargeNetwork({ regenerate: true });
    return Response.json({
      log: `Rebuilt the large test network: ${net.users.length} accounts, ${net.edges.length} vouches, ${net.flags.length} flagged clusters`,
    });
  } catch (e) {
    return errorResponse(e);
  }
}
