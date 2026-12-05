import { requireUser } from "@/lib/auth";
import { createJoinRequest } from "@/lib/challenges";
import { HttpError, json, readJson, withErrors } from "@/lib/http";
import { readRelation } from "@/lib/validate";

// POST /api/join-requests  { memberPublicId, relation }  -> 201 { request }
// relation = what the member is to me ("she is my mother").
// A flagged user automatically makes a "reverify" request; everyone else a "join" request.
export const POST = withErrors(async (req) => {
  const me = await requireUser(req);
  const body = await readJson<{ memberPublicId?: unknown; relation?: unknown }>(req);
  if (typeof body.memberPublicId !== "string" || !body.memberPublicId.trim()) {
    throw new HttpError(400, "memberPublicId is required");
  }
  const relation = readRelation(body.relation);

  const request = await createJoinRequest({
    kind: me.status === "flagged" ? "reverify" : "join",
    newcomerId: me.id,
    memberPublicId: body.memberPublicId,
    relation,
  });
  return json({ request }, 201);
});
