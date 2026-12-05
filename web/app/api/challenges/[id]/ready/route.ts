import { requireUser } from "@/lib/auth";
import { markReady, toChallengeView } from "@/lib/challenges";
import { json, withErrors } from "@/lib/http";
import { readUuid } from "@/lib/validate";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/challenges/:id/ready  -> { challenge: ChallengeView }
// When both people are ready: status "running", started_at = now + 3s, and a "start"
// broadcast on the Realtime channel `challenge:<id>`.
export const POST = withErrors(async (req, ctx: Ctx) => {
  const me = await requireUser(req);
  const id = readUuid((await ctx.params).id, "Challenge");
  return json({ challenge: toChallengeView(await markReady(id, me)) });
});
