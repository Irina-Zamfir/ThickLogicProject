import { requireUser } from "@/lib/auth";
import { acceptJoinRequest, toChallengeView } from "@/lib/challenges";
import { json, withErrors } from "@/lib/http";
import { readUuid } from "@/lib/validate";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/join-requests/:id/accept  -> 201 { challenge: ChallengeView }
// Only the member the request was sent to. Questions are NOT returned here: they are
// revealed one at a time by /api/challenges/:id/current once both people are ready.
export const POST = withErrors(async (req, ctx: Ctx) => {
  const me = await requireUser(req);
  const id = readUuid((await ctx.params).id, "Request");
  const challenge = await acceptJoinRequest(id, me);
  return json({ challenge: toChallengeView(challenge) }, 201);
});
