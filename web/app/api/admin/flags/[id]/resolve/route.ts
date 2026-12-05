// POST /api/admin/flags/:id/resolve[?force=1]: remove everyone who didn't pass re-verification.
// Without force it only acts once the deadline has passed. The response lists every step.
import { errorResponse, requireAdmin } from "@/lib/admin";
import { resolveFlag } from "@/lib/defense";
import { describeSteps, stepsToLog } from "@/lib/defense-report";
import { supabaseAdmin } from "@/lib/supabase";
import type { Flag } from "@/lib/types";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  try {
    const { id } = await ctx.params;
    const force = new URL(req.url).searchParams.get("force") === "1";
    const result = await resolveFlag(id, { force });
    if (result.skipped) return Response.json({ ...result, log: `Not resolved: ${result.skipped}` });
    const { data, error } = await supabaseAdmin().from("flags").select("*").eq("id", id).single();
    if (error) throw error;
    const steps = await describeSteps(data as Flag, { report: result.report ?? null, byAdmin: false });
    return Response.json({ ...result, steps, log: stepsToLog(steps) });
  } catch (e) {
    return errorResponse(e);
  }
}
