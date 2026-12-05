import { createUser } from "@/lib/db";
import { json, readJson, withErrors } from "@/lib/http";
import { toPublicProfile } from "@/lib/profile";
import { readCommunity, readName } from "@/lib/validate";

// POST /api/users  { name, community? }  -> 201 { user: PublicProfile }
export const POST = withErrors(async (req) => {
  const body = await readJson<{ name?: unknown; community?: unknown }>(req);
  const name = readName(body.name);
  const community = readCommunity(body.community);

  // New users start pending, trust 0, can_vouch false (createUser defaults).
  const user = await createUser({ name, community });
  return json({ user: toPublicProfile({ ...user, effective_trust: 0, displayed_trust: 0 }) }, 201);
});
