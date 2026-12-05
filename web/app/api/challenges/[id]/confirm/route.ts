import { requireUser } from "@/lib/auth";
import { confirmVouch } from "@/lib/challenges";
import { json, withErrors } from "@/lib/http";
import { readUuid } from "@/lib/validate";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/challenges/:id/confirm  -> { vouchCount, required, becameMember }
// Only the member, only after a passed join challenge. Not confirming = refusing (no vouch).
export const POST = withErrors(async (req, ctx: Ctx) => {
  const me = await requireUser(req);
  const id = readUuid((await ctx.params).id, "Challenge");
  return json(await confirmVouch(id, me));
});
