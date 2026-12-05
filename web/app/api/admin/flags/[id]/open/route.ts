// POST /api/admin/flags/:id/open: freeze the flagged accounts and ask them to re-verify.
import { errorResponse, requireAdmin } from "@/lib/admin";
import { openFlag } from "@/lib/defense";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  try {
    const { id } = await ctx.params;
    return Response.json(await openFlag(id));
  } catch (e) {
    return errorResponse(e);
  }
}
