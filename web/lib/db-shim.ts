// TEMPORARY: stand-ins for Irina's helpers in /web/lib/db.ts (backend-contract.md, "Functions each
// person provides"). Same names and signatures, so when db.ts lands on main, delete this file and
// change the imports in notifications.ts / defense.ts / the API routes from "./db-shim" to "./db".
import "server-only";
import { supabaseAdmin } from "./supabase";
import { VOUCHES_REQUIRED } from "./constants";
import type { User, Vouch } from "./types";

export async function getUser(id: string): Promise<User | null> {
  const { data, error } = await supabaseAdmin().from("users").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  return data as User | null;
}

export async function getUserByPublicId(publicId: string): Promise<User | null> {
  const { data, error } = await supabaseAdmin().from("users").select("*").eq("public_id", publicId).maybeSingle();
  if (error) throw error;
  return data as User | null;
}

/** Not in the contract: bulk read, used by the defense code. */
export async function getUsers(ids: string[]): Promise<User[]> {
  if (ids.length === 0) return [];
  const { data, error } = await supabaseAdmin().from("users").select("*").in("id", ids);
  if (error) throw error;
  return data as User[];
}

export async function updateUser(id: string, patch: Partial<User>): Promise<User> {
  const { data, error } = await supabaseAdmin().from("users").update(patch).eq("id", id).select().single();
  if (error) throw error;
  return data as User;
}

/** Active vouches TO this user. */
export async function getVouchers(userId: string): Promise<Vouch[]> {
  const { data, error } = await supabaseAdmin().from("vouches").select("*").eq("vouchee_id", userId).eq("revoked", false);
  if (error) throw error;
  return data as Vouch[];
}

/** Active vouches FROM this user. */
export async function getVouchees(userId: string): Promise<Vouch[]> {
  const { data, error } = await supabaseAdmin().from("vouches").select("*").eq("voucher_id", userId).eq("revoked", false);
  if (error) throw error;
  return data as Vouch[];
}

/** Revokes the matching active vouches and returns them (so callers know who was affected). */
export async function revokeVouches(filter: { voucherId?: string; voucheeId?: string }, reason: string): Promise<Vouch[]> {
  if (!filter.voucherId && !filter.voucheeId) throw new Error("revokeVouches needs voucherId or voucheeId");
  let q = supabaseAdmin().from("vouches").update({ revoked: true, revoked_reason: reason }).eq("revoked", false);
  if (filter.voucherId) q = q.eq("voucher_id", filter.voucherId);
  if (filter.voucheeId) q = q.eq("vouchee_id", filter.voucheeId);
  const { data, error } = await q.select();
  if (error) throw error;
  return data as Vouch[];
}

/** Recompute vouch_count; a member who drops below VOUCHES_REQUIRED goes back to pending. */
export async function recountVouches(userId: string): Promise<number> {
  const sb = supabaseAdmin();
  const { count, error } = await sb.from("vouches").select("id", { count: "exact", head: true })
    .eq("vouchee_id", userId).eq("revoked", false);
  if (error) throw error;
  const n = count ?? 0;
  const user = await getUser(userId);
  if (!user) return n;
  const patch: Partial<User> = { vouch_count: n };
  if (user.status === "member" && !user.is_root && n < VOUCHES_REQUIRED) {
    patch.status = "pending";
    patch.can_vouch = false;
  }
  await updateUser(userId, patch);
  return n;
}

/** Logged-in user. Dev only for now: `x-demo-user: <public_id>` (irina.md step 2.5). */
export async function currentUser(req: Request): Promise<User | null> {
  if (process.env.NODE_ENV === "production") return null; // real auth comes with Irina's login
  const publicId = req.headers.get("x-demo-user");
  return publicId ? getUserByPublicId(publicId) : null;
}
