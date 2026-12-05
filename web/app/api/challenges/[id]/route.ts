import { requireUser } from "@/lib/auth";
import { getChallengeFor, toChallengeView } from "@/lib/challenges";
import { json, withErrors } from "@/lib/http";
import { readUuid } from "@/lib/validate";

type Ctx = { params: Promise<{ id: string }> };

// GET /api/challenges/:id  -> { challenge: ChallengeView }  (waiting room: who is ready)
export const GET = withErrors(async (req, ctx: Ctx) => {
  const me = await requireUser(req);
  const id = readUuid((await ctx.params).id, "Challenge");
  return json({ challenge: toChallengeView(await getChallengeFor(id, me)) });
});
