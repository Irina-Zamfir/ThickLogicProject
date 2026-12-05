// POST /api/admin/mark-ai  { userIds: string[], confirm?: boolean }
// Admin marks accounts as AI. Always: a flag is created and opened (frozen, can't vouch, asked to
// re-verify), exactly as if SybilRank had found them. With confirm: the admin is sure, so the
// re-verification window is skipped and the flag is resolved now: removal, revoked vouches,
// cascade to the people they vouched for, penalties for the people who vouched for them, and a
// SybilRank re-run. The response lists every step with names.
import { errorResponse, requireAdmin } from "@/lib/admin";
import { flagAsAI, resolveFlag } from "@/lib/defense";
import { describeSteps, stepsToLog } from "@/lib/defense-report";
import { HttpError } from "@/lib/http";

export async function POST(req: Request) {
  const denied = requireAdmin(req);
  if (denied) return denied;
  try {
    const body = await req.json().catch(() => ({}));
    const userIds: string[] = Array.isArray(body?.userIds) ? body.userIds.filter((x: unknown) => typeof x === "string") : [];
    if (userIds.length === 0) throw new HttpError(400, "userIds is required");
    const confirm = body?.confirm === true;

    const flag = await flagAsAI(userIds);
    const resolved = confirm ? await resolveFlag(flag.id, { force: true }) : null;
    const steps = await describeSteps(flag, resolved ? { report: resolved.report ?? null, byAdmin: true } : null);
    return Response.json({ flag, resolved, steps, log: stepsToLog(steps) });
  } catch (e) {
    return errorResponse(e);
  }
}
