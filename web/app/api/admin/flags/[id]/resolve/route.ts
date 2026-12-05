// POST /api/admin/flags/:id/resolve[?force=1]: remove everyone who didn't pass re-verification.
// Without force it only acts once the deadline has passed.
import { errorResponse, requireAdmin } from "@/lib/admin";
import { resolveFlag } from "@/lib/defense";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  try {
    const { id } = await ctx.params;
    const force = new URL(req.url).searchParams.get("force") === "1";
    return Response.json(await resolveFlag(id, { force }));
  } catch (e) {
    return errorResponse(e);
  }
}
