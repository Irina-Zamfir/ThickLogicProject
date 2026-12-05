// Who is calling? Dev/demo: the x-demo-user header. Real login: a Supabase Auth bearer token.
import "server-only";
import { supabaseAdmin } from "./supabase";
import { getUserByAuthId, getUserByPublicId } from "./db";
import { HttpError } from "./http";
import type { User } from "./types";

export const DEMO_USER_HEADER = "x-demo-user";

// On in `npm run dev`. For a production build (e.g. a deployed demo), set ALLOW_DEMO_USER=1.
const demoAllowed =
  process.env.NODE_ENV !== "production" || process.env.ALLOW_DEMO_USER === "1";

/** The logged-in user, or null if the request carries no identity. */
export async function getCurrentUser(req: Request): Promise<User | null> {
  // 1. Demo/dev shortcut: x-demo-user: ANA-1001
  const demoId = req.headers.get(DEMO_USER_HEADER);
  if (demoId) {
    if (!demoAllowed) throw new HttpError(400, `${DEMO_USER_HEADER} is disabled in production`);
    const user = await getUserByPublicId(demoId);
    if (!user) throw new HttpError(401, `Demo user ${demoId} not found`);
    return user;
  }

  // 2. Real login: Authorization: Bearer <supabase access token>
  const token = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!token) return null;

  const { data, error } = await supabaseAdmin().auth.getUser(token);
  if (error || !data.user) throw new HttpError(401, "Invalid or expired session");
  return getUserByAuthId(data.user.id);
}

/** Like getCurrentUser, but fails with 401/403. Use this in almost every route. */
export async function requireUser(req: Request): Promise<User> {
  const user = await getCurrentUser(req);
  if (!user) throw new HttpError(401, "Not logged in");
  if (user.status === "removed") throw new HttpError(403, "This account has been removed");
  return user;
}