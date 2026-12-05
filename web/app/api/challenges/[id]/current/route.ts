import { requireUser } from "@/lib/auth";
import { getCurrentState } from "@/lib/challenges";
import { json, withErrors } from "@/lib/http";
import { readUuid } from "@/lib/validate";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/challenges/:id/current  -> CurrentState
// phase: waiting | countdown | question (only the current one + secondsLeft) | scoring | done.
// Also finishes and scores the challenge lazily once the last window has closed.
export const GET = withErrors(async (req, ctx: Ctx) => {
  const me = await requireUser(req);
  const id = readUuid((await ctx.params).id, "Challenge");
  return json(await getCurrentState(id, me));
});
