import { requireUser } from "@/lib/auth";
import { getUserWithTrust, rootAddMember } from "@/lib/db";
import { HttpError, json, readJson, withErrors } from "@/lib/http";
import { toPublicProfile } from "@/lib/profile";
import { readCommunity, readName, readRelation } from "@/lib/validate";

// POST /api/roots/add  { name, relation, community? }  -> 201 { user: PublicProfile }
// relation = what the root is to the new person ("I am her teacher").
export const POST = withErrors(async (req) => {
  const root = await requireUser(req);
  if (!root.is_root || !root.can_add_directly) {
    throw new HttpError(403, "Only roots with direct-add rights can add people directly");
  }

  const body = await readJson<{ name?: unknown; relation?: unknown; community?: unknown }>(req);
  const name = readName(body.name);
  const relation = readRelation(body.relation);
  const community = readCommunity(body.community) ?? root.community;

  const user = await rootAddMember({ rootId: root.id, name, relation, community });
  const withTrust = await getUserWithTrust({ id: user.id });
  return json(
    { user: toPublicProfile(withTrust ?? { ...user, effective_trust: 0, displayed_trust: 0 }) },
    201
  );
});