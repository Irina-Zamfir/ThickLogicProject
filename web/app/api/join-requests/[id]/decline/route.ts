import { requireUser } from "@/lib/auth";
import { declineJoinRequest } from "@/lib/challenges";
import { json, withErrors } from "@/lib/http";
import { readUuid } from "@/lib/validate";

type Ctx = { params: Promise<{ id: string }> };

// POST /api/join-requests/:id/decline  -> { request }
export const POST = withErrors(async (req, ctx: Ctx) => {
  const me = await requireUser(req);
  const id = readUuid((await ctx.params).id, "Request");
  const request = await declineJoinRequest(id, me);
  return json({ request });
});
