// POST /api/admin/trust/run[?open=0]: runs graph/sybilrank.py, then opens the new flags
// (freeze + reverification_required). Pass open=0 to only create the flags.
import { errorResponse, requireAdmin } from "@/lib/admin";
import { runTrust } from "@/lib/defense";

export async function POST(req: Request) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  try {
    const autoOpen = new URL(req.url).searchParams.get("open") !== "0";
    return Response.json(await runTrust({ autoOpen }));
  } catch (e) {
    return errorResponse(e);
  }
}
