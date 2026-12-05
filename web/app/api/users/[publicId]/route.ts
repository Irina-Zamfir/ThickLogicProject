import { getUserWithTrust } from "@/lib/db";
import { HttpError, json, withErrors } from "@/lib/http";
import { toPublicProfile } from "@/lib/profile";

type Ctx = { params: Promise<{ publicId: string }> };

// GET /api/users/ANA-1001  -> { user: PublicProfile }
export const GET = withErrors(async (_req, ctx: Ctx) => {
  const { publicId } = await ctx.params;
  const user = await getUserWithTrust({ publicId });
  if (!user) throw new HttpError(404, `No user with ID ${publicId}`);
  return json({ user: toPublicProfile(user) });
});