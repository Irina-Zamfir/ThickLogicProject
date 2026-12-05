import { getCurrentUser } from "@/lib/auth";
import { HttpError, json, withErrors } from "@/lib/http";
import { getMyStatus } from "@/lib/me";

// GET /api/me  -> MyStatus: my profile, trust (+ why), vouches X/required, who vouched for me
// and for whom I vouched, my open requests, and the challenge I'm in right now (if any).
// getCurrentUser (not requireUser) so a removed account can still see its own status.
export const GET = withErrors(async (req) => {
  const me = await getCurrentUser(req);
  if (!me) throw new HttpError(401, "Not logged in");
  return json(await getMyStatus(me));
});
